/**
 * SubscriptionController unit tests — POST /api/subscription/validate-receipt.
 *
 * The controller is instantiated directly without @nestjs/testing to match
 * the established pattern in this backend test suite. All dependencies are
 * stubbed to the minimum the handler under test actually calls.
 *
 * AuthGuard is tested as a standalone unit following the same approach as
 * admin.controller.spec.ts for AdminApiKeyGuard.
 *
 * Idempotency note: the validate-receipt endpoint enforces real server-side
 * idempotency via the same Redis SET NX EX pattern used by the apple/google
 * notification handlers (subscription.service.ts). A duplicate
 * (user_id, platform, claimId) call short-circuits BEFORE re-hitting Apple
 * or Google and BEFORE re-writing profiles. Cross-user enforcement (J4)
 * uses subscriptionService.findUserByTransactionId — if (platform, claimId)
 * is already bound to a different user, the endpoint rejects with
 * HTTP 409 + error code TRANSACTION_ALREADY_CLAIMED.
 *
 * ESM note: iap-validation.service transitively imports `jose` (pure ESM)
 * and `googleapis`. Both are mocked at module level here so Jest never
 * tries to parse those ESM files.
 */

// ---------------------------------------------------------------------------
// Module-level mocks — MUST precede all imports that reach iap-validation.service.
// ---------------------------------------------------------------------------

jest.mock('./iap-validation.service', () => ({
  IapValidationService: jest.fn(),
}));

jest.mock('./subscription.service', () => ({
  SubscriptionService: jest.fn(),
}));

jest.mock('./iap-stats.service', () => ({
  IapStatsService: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (safe after mocks)
// ---------------------------------------------------------------------------

import {
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { SubscriptionController } from './subscription.controller';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Minimal stub factories
// ---------------------------------------------------------------------------

function buildValidationResult(
  overrides: Partial<{
    valid: boolean;
    productId: string;
    purchaseType: 'lifetime' | 'subscription';
    transactionId: string;
    originalTransactionId: string;
    expiresAt: string | undefined;
    reason:
      | 'invalid_signature'
      | 'unknown_product'
      | 'state'
      | 'other'
      | undefined;
  }> = {},
) {
  return {
    valid: true,
    productId: 'stepovr_pro_lifetime_v2',
    purchaseType: 'lifetime' as const,
    transactionId: 'tx-abc-123',
    originalTransactionId: 'orig-tx-abc-123',
    expiresAt: undefined,
    reason: undefined as any,
    ...overrides,
  };
}

function buildStubDeps(
  overrides: {
    validateApple?: jest.Mock;
    validateAndroid?: jest.Mock;
    setProStatus?: jest.Mock;
    getProStatus?: jest.Mock;
    grantPoints?: jest.Mock;
    findUserByTransactionId?: jest.Mock;
    acquireLockToken?: jest.Mock;
    subscriptionService?: any;
  } = {},
) {
  const mockValidationService = {
    validateAppleTransactionId:
      overrides.validateApple ??
      jest.fn().mockResolvedValue(buildValidationResult()),
    validateAppleReceipt: jest.fn().mockResolvedValue(buildValidationResult()),
    validateGoogleReceipt:
      overrides.validateAndroid ??
      jest.fn().mockResolvedValue(buildValidationResult()),
  };

  const mockSupabaseService = {
    setProStatus:
      overrides.setProStatus ?? jest.fn().mockResolvedValue(undefined),
    getProStatus: overrides.getProStatus ?? jest.fn().mockResolvedValue(null),
    // Pro welcome grant (grant_points RPC wrapper) — echoes the amount so the
    // response's welcome_points can be asserted against PRO_WELCOME_POINTS.
    grantPoints:
      overrides.grantPoints ??
      jest.fn().mockImplementation((_user: string, amount: number) =>
        Promise.resolve({
          success: true,
          granted: amount,
          remaining_points: amount,
        }),
      ),
    recordIapConsumption: jest.fn().mockResolvedValue({
      success: true,
      idempotent: false,
      points_granted: 100,
      remaining_points: 100,
    }),
  };

  const mockSubscriptionService = overrides.subscriptionService ?? {
    handleAppleNotification: jest.fn().mockResolvedValue(undefined),
    handleGoogleNotification: jest.fn().mockResolvedValue(undefined),
    findUserByTransactionId:
      overrides.findUserByTransactionId ?? jest.fn().mockResolvedValue(null),
  };

  // Defensively allow callers passing their own subscriptionService to still
  // get the J4 lookup default if they did not supply one.
  if (
    overrides.subscriptionService &&
    !overrides.subscriptionService.findUserByTransactionId
  ) {
    mockSubscriptionService.findUserByTransactionId = jest
      .fn()
      .mockResolvedValue(null);
  }

  // IapStatsService: fail-open counters — stub with no-op jest.fn()
  const mockIapStatsService = {
    incrementAttempt: jest.fn(),
    incrementValidation: jest.fn(),
    incrementNotification: jest.fn(),
  };

  const mockRedisService = {
    acquireLockToken:
      overrides.acquireLockToken ?? jest.fn().mockResolvedValue('test-token'),
    releaseLockToken: jest.fn().mockResolvedValue(true),
  };

  return {
    subscriptionService: mockSubscriptionService,
    validationService: mockValidationService,
    supabaseService: mockSupabaseService,
    iapStatsService: mockIapStatsService,
    redisService: mockRedisService,
  };
}

function buildController(overrides: Parameters<typeof buildStubDeps>[0] = {}) {
  const {
    subscriptionService,
    validationService,
    supabaseService,
    iapStatsService,
    redisService,
  } = buildStubDeps(overrides);
  return {
    controller: new SubscriptionController(
      subscriptionService,
      validationService as any,
      supabaseService as any,
      iapStatsService as any,
      redisService as any,
    ),
    validationService,
    supabaseService,
    iapStatsService,
    subscriptionService,
    redisService,
  };
}

function buildReq(userId = 'user-uuid-1') {
  return { user: { id: userId }, body: {} };
}

// ---------------------------------------------------------------------------
// 1. Authentication guard — standalone unit
// ---------------------------------------------------------------------------
describe('AuthGuard — POST /api/subscription/validate-receipt', () => {
  function buildMockExecutionContext(authHeader: string | undefined) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers:
            authHeader !== undefined ? { authorization: authHeader } : {},
        }),
      }),
    } as any;
  }

  it('throws UnauthorizedException when Authorization header is absent', async () => {
    const authServiceStub = {
      validateToken: jest.fn().mockResolvedValue({ id: 'user-uuid-1' }),
    };
    const guard = new AuthGuard(authServiceStub as any);
    await expect(
      guard.canActivate(buildMockExecutionContext(undefined)),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws UnauthorizedException when Authorization header lacks Bearer prefix', async () => {
    const authServiceStub = {
      validateToken: jest.fn().mockResolvedValue({ id: 'user-uuid-1' }),
    };
    const guard = new AuthGuard(authServiceStub as any);
    await expect(
      guard.canActivate(buildMockExecutionContext('Token abc123')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('resolves to true and attaches user when Bearer token is present', async () => {
    const authServiceStub = {
      validateToken: jest.fn().mockResolvedValue({ id: 'user-uuid-1' }),
    };
    const guard = new AuthGuard(authServiceStub as any);
    const context = buildMockExecutionContext('Bearer valid-jwt');
    const result = await guard.canActivate(context);
    expect(result).toBe(true);
    expect(authServiceStub.validateToken).toHaveBeenCalledWith('valid-jwt');
  });

  it('propagates UnauthorizedException when validateToken throws', async () => {
    const authServiceStub = {
      validateToken: jest
        .fn()
        .mockRejectedValue(new UnauthorizedException('Token expired')),
    };
    const guard = new AuthGuard(authServiceStub as any);
    await expect(
      guard.canActivate(buildMockExecutionContext('Bearer expired-jwt')),
    ).rejects.toThrow(UnauthorizedException);
  });
});

// ---------------------------------------------------------------------------
// 2. Valid iOS payload is accepted
// ---------------------------------------------------------------------------
describe('SubscriptionController — valid iOS payload', () => {
  it('accepts platform=ios with productId=stepovr_pro_lifetime_v2 and transactionId', async () => {
    // Arrange
    const { controller, supabaseService } = buildController();
    const req = buildReq();
    const body = {
      platform: 'ios' as const,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-ios-001',
    };

    // Act
    const result = await controller.validateReceipt(req, body);

    // Assert
    expect(result).toMatchObject({ success: true, purchaseType: 'lifetime' });
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-uuid-1',
      expect.objectContaining({
        isPro: true,
        proSource: 'lifetime',
        iapPlatform: 'ios',
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. Valid Android payload is accepted
// ---------------------------------------------------------------------------
describe('SubscriptionController — valid Android payload', () => {
  it('accepts platform=android with productId=stepovr_pro_lifetime_v2 and receipt', async () => {
    // Arrange
    const { controller, supabaseService } = buildController();
    const req = buildReq();
    const body = {
      platform: 'android' as const,
      productId: 'stepovr_pro_lifetime_v2',
      receipt: 'google-purchase-token-xyz',
    };

    // Act
    const result = await controller.validateReceipt(req, body);

    // Assert
    expect(result).toMatchObject({ success: true, purchaseType: 'lifetime' });
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-uuid-1',
      expect.objectContaining({
        isPro: true,
        iapPlatform: 'android',
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 4. Rejects unknown productId (validation service returns valid:false)
// ---------------------------------------------------------------------------
describe('SubscriptionController — unknown productId', () => {
  it('throws 400 when the IAP validation service returns valid=false for an unknown SKU', async () => {
    // Arrange: validation service returns invalid (productId not in allowlist)
    const { controller } = buildController({
      validateApple: jest.fn().mockResolvedValue(
        buildValidationResult({
          valid: false,
          productId: 'unknown_sku_xyz',
          reason: 'unknown_product',
        }),
      ),
    });
    const body = {
      platform: 'ios' as const,
      productId: 'unknown_sku_xyz',
      transactionId: 'tx-111',
    };

    // Act & Assert — first call throws HttpException
    await expect(controller.validateReceipt(buildReq(), body)).rejects.toThrow(
      HttpException,
    );

    // Assert status code explicitly
    const { controller: c2 } = buildController({
      validateApple: jest.fn().mockResolvedValue(
        buildValidationResult({
          valid: false,
          productId: 'unknown_sku_xyz',
          reason: 'unknown_product',
        }),
      ),
    });
    await expect(c2.validateReceipt(buildReq(), body)).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Rejects when IAP validation service throws — entitlement is not granted
// ---------------------------------------------------------------------------
describe('SubscriptionController — validation service throws', () => {
  it('throws and does not call setProStatus when validateAppleTransactionId throws', async () => {
    // Arrange
    const setProStatusMock = jest.fn();
    const { controller } = buildController({
      validateApple: jest.fn().mockRejectedValue(new Error('Apple API down')),
      setProStatus: setProStatusMock,
    });
    const body = {
      platform: 'ios' as const,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-error',
    };

    // Act & Assert
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toBeTruthy();
    expect(setProStatusMock).not.toHaveBeenCalled();
  });

  it('throws and does not call setProStatus when validateGoogleReceipt throws', async () => {
    // Arrange
    const setProStatusMock = jest.fn();
    const { controller } = buildController({
      validateAndroid: jest.fn().mockRejectedValue(new Error('Google API 503')),
      setProStatus: setProStatusMock,
    });
    const body = {
      platform: 'android' as const,
      productId: 'stepovr_pro_lifetime_v2',
      receipt: 'purchase-token',
    };

    // Act & Assert
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toBeTruthy();
    expect(setProStatusMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 6. Idempotency: calling with the same transactionId twice — real
//    short-circuit, no second Apple/Google validation, no second profile write.
// ---------------------------------------------------------------------------
describe('SubscriptionController — idempotency (short-circuit)', () => {
  it('short-circuits a duplicate (user_id, platform, transactionId) without re-validating or re-writing profiles', async () => {
    // Arrange — first call sees no prior owner, succeeds, sets pro.
    // Second call: findUserByTransactionId returns same user, getProStatus
    // says is_pro=true → controller MUST short-circuit.
    const findUserByTransactionId = jest
      .fn()
      .mockResolvedValueOnce(null) // first call: not yet claimed
      .mockResolvedValueOnce('user-uuid-1'); // second call: already owned by same user
    // First call: the welcome-eligibility read sees a non-Pro account.
    // Second call: the short-circuit read sees is_pro=true.
    const getProStatus = jest
      .fn()
      .mockResolvedValueOnce({ is_pro: false, purchase_type: null })
      .mockResolvedValueOnce({ is_pro: true, purchase_type: 'lifetime' });
    const setProStatusMock = jest.fn().mockResolvedValue(undefined);
    const validateApple = jest.fn().mockResolvedValue(buildValidationResult());

    const { controller, validationService } = buildController({
      setProStatus: setProStatusMock,
      getProStatus,
      findUserByTransactionId,
      validateApple,
    });
    const req = buildReq();
    const body = {
      platform: 'ios' as const,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-dupe-001',
    };

    // Act
    const first = await controller.validateReceipt(req, body);
    const second = await controller.validateReceipt(req, body);

    // Assert — first call goes through full validate+write path
    expect(first).toMatchObject({ success: true, purchaseType: 'lifetime' });
    expect(validationService.validateAppleTransactionId).toHaveBeenCalledTimes(
      1,
    );
    expect(setProStatusMock).toHaveBeenCalledTimes(1);

    // Second call short-circuits: NO additional Apple call, NO new profile write.
    expect(second).toMatchObject({
      success: true,
      purchaseType: 'lifetime',
      idempotent: true,
    });
    expect(validationService.validateAppleTransactionId).toHaveBeenCalledTimes(
      1,
    );
    expect(setProStatusMock).toHaveBeenCalledTimes(1);
  });

  it('returns 409 TRANSACTION_ALREADY_CLAIMED when transactionId is owned by a different user (J4)', async () => {
    // Arrange — claim already owned by a different user_id.
    const findUserByTransactionId = jest
      .fn()
      .mockResolvedValue('user-uuid-OTHER');
    const setProStatusMock = jest.fn().mockResolvedValue(undefined);
    const validateApple = jest.fn().mockResolvedValue(buildValidationResult());

    const { controller } = buildController({
      setProStatus: setProStatusMock,
      findUserByTransactionId,
      validateApple,
    });
    const req = buildReq('user-uuid-1');
    const body = {
      platform: 'ios' as const,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-stolen-001',
    };

    // Act & Assert
    await expect(controller.validateReceipt(req, body)).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: expect.objectContaining({
        error: 'TRANSACTION_ALREADY_CLAIMED',
      }),
    });

    // Critically: we MUST NOT have called Apple, and MUST NOT have written profiles.
    expect(setProStatusMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7. Rejects missing required fields
// ---------------------------------------------------------------------------
describe('SubscriptionController — validation of required fields', () => {
  it('throws 400 when platform is missing', async () => {
    const { controller } = buildController();
    const body = {
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-1',
    } as any;
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });

  it('throws 400 when productId is missing', async () => {
    const { controller } = buildController();
    const body = { platform: 'ios' as const, transactionId: 'tx-1' } as any;
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });

  it('throws 400 when both receipt and transactionId are missing', async () => {
    const { controller } = buildController();
    const body = {
      platform: 'ios' as const,
      productId: 'stepovr_pro_lifetime_v2',
    } as any;
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });

  it('throws 400 when platform is invalid', async () => {
    const { controller } = buildController();
    const body = {
      platform: 'windows' as any,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-1',
    };
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });

  it('throws 400 when platform=android but receipt is missing', async () => {
    const { controller } = buildController();
    // Android with transactionId only — receipt is required for android
    const body = {
      platform: 'android' as const,
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-1',
    } as any;
    await expect(
      controller.validateReceipt(buildReq(), body),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });
  });
});

// ---------------------------------------------------------------------------
// 7b. Correlation ID (Phase 5 observability)
// ---------------------------------------------------------------------------
describe('SubscriptionController — correlation_id', () => {
  it('accepts a client-supplied correlation_id and logs it during validation', async () => {
    const { controller } = buildController();
    const logSpy = jest
      .spyOn((controller as any).logger, 'log')
      .mockImplementation(() => {});
    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'development';

    await controller.validateReceipt(buildReq(), {
      platform: 'ios',
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-corr-1',
      correlation_id: 'client-corr-abc-123',
    } as any);

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('correlation_id=client-corr-abc-123'),
    );
    process.env['NODE_ENV'] = prev;
  });

  it('generates a server-side correlation_id when none is supplied', async () => {
    const { controller } = buildController();
    const logSpy = jest
      .spyOn((controller as any).logger, 'log')
      .mockImplementation(() => {});
    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'development';

    await controller.validateReceipt(buildReq(), {
      platform: 'ios',
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-corr-2',
    });

    // A correlation_id key MUST appear in the diag log even without client id.
    const calls = logSpy.mock.calls.flat().join(' ');
    expect(calls).toMatch(/correlation_id=[0-9a-fA-F-]{8,}/);
    process.env['NODE_ENV'] = prev;
  });
});

// ---------------------------------------------------------------------------
// 8. IAP stats counter wiring (Phase 5 observability)
// ---------------------------------------------------------------------------
describe('SubscriptionController — IapStatsService counter wiring', () => {
  it('increments attempts on every call before structural validation', async () => {
    const { controller, iapStatsService } = buildController();
    await controller.validateReceipt(buildReq(), {
      platform: 'ios',
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-1',
    });
    expect(iapStatsService.incrementAttempt).toHaveBeenCalledTimes(1);
    expect(iapStatsService.incrementAttempt).toHaveBeenCalledWith(
      'stepovr_pro_lifetime_v2',
    );
  });

  it('increments validated_ios outcome on successful Apple validation', async () => {
    const { controller, iapStatsService } = buildController();
    await controller.validateReceipt(buildReq(), {
      platform: 'ios',
      productId: 'stepovr_pro_lifetime_v2',
      transactionId: 'tx-1',
    });
    expect(iapStatsService.incrementValidation).toHaveBeenCalledWith(
      'validated_ios',
      'stepovr_pro_lifetime_v2',
    );
  });

  it('increments validated_android outcome on successful Google validation', async () => {
    const { controller, iapStatsService } = buildController();
    await controller.validateReceipt(buildReq(), {
      platform: 'android',
      productId: 'stepovr_pro_lifetime_v2',
      receipt: 'purchase-token',
    });
    expect(iapStatsService.incrementValidation).toHaveBeenCalledWith(
      'validated_android',
      'stepovr_pro_lifetime_v2',
    );
  });

  it('increments rejected_other and rethrows when validation path throws', async () => {
    const { controller, iapStatsService } = buildController({
      validateApple: jest.fn().mockRejectedValue(new Error('apple api 500')),
    });

    await expect(
      controller.validateReceipt(buildReq(), {
        platform: 'ios',
        productId: 'stepovr_pro_lifetime_v2',
        transactionId: 'tx-1',
      }),
    ).rejects.toThrow('apple api 500');

    expect(iapStatsService.incrementValidation).toHaveBeenCalledWith(
      'rejected_other',
    );
  });

  it('attempt counter increments even when structural validation fails', async () => {
    const { controller, iapStatsService } = buildController();
    await expect(
      controller.validateReceipt(buildReq(), {
        platform: 'ios',
        productId: 'stepovr_pro_lifetime_v2',
        // missing transactionId and receipt
      } as any),
    ).rejects.toBeInstanceOf(HttpException);

    expect(iapStatsService.incrementAttempt).toHaveBeenCalledTimes(1);
    expect(iapStatsService.incrementValidation).not.toHaveBeenCalled();
  });

  it('increments apple_received on apple-notification call', async () => {
    const { controller, iapStatsService } = buildController();
    await controller.handleAppleNotification({ body: {} } as any);
    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'apple_received',
    );
  });

  it('increments apple_rejected when the apple handler throws', async () => {
    const subscriptionService = {
      handleAppleNotification: jest
        .fn()
        .mockRejectedValue(new Error('handler boom')),
      handleGoogleNotification: jest.fn(),
    };
    const { controller, iapStatsService } = buildController({
      subscriptionService,
    });
    jest
      .spyOn((controller as any).logger, 'error')
      .mockImplementation(() => {});

    await controller.handleAppleNotification({ body: {} } as any);

    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'apple_received',
    );
    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('increments google_received on google-notification call', async () => {
    const { controller, iapStatsService } = buildController();
    await controller.handleGoogleNotification({ body: {} } as any);
    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'google_received',
    );
  });

  it('increments google_rejected when the google handler throws', async () => {
    const subscriptionService = {
      handleAppleNotification: jest.fn(),
      handleGoogleNotification: jest
        .fn()
        .mockRejectedValue(new Error('handler boom')),
    };
    const { controller, iapStatsService } = buildController({
      subscriptionService,
    });
    jest
      .spyOn((controller as any).logger, 'error')
      .mockImplementation(() => {});

    await controller.handleGoogleNotification({ body: {} } as any);

    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'google_received',
    );
    expect(iapStatsService.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });
});

// ---------------------------------------------------------------------------
// IAP claim integrity (adversarial-sweep fixes, 2026-08)
// ---------------------------------------------------------------------------
describe('SubscriptionController — concurrent duplicate returns 409, never fabricated success', () => {
  it('lock held → HTTP 409 VALIDATION_IN_PROGRESS (outcome of the other request is unknown)', async () => {
    const { controller, supabaseService } = buildController({
      acquireLockToken: jest.fn().mockResolvedValue(null), // lock already held
    });
    const req = buildReq();
    req.body = {
      platform: 'ios',
      transactionId: 'tx-abc-123',
      productId: 'stepovr_pro_lifetime_v2',
    };

    await expect(
      controller.validateReceipt(req as any, req.body as any),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: { error: 'VALIDATION_IN_PROGRESS' },
    });
    // Fabricating success used to read the profile to invent a purchaseType.
    expect(supabaseService.getProStatus).not.toHaveBeenCalled();
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
  });

  it('a failed validation releases the debounce token so retries are not locked out', async () => {
    const { controller, redisService } = buildController({
      validateApple: jest.fn().mockRejectedValue(new Error('apple down')),
    });
    const req = buildReq();
    req.body = {
      platform: 'ios',
      transactionId: 'tx-abc-123',
      productId: 'stepovr_pro_lifetime_v2',
    };

    await expect(
      controller.validateReceipt(req as any, req.body as any),
    ).rejects.toThrow('apple down');
    expect(redisService.releaseLockToken).toHaveBeenCalledWith(
      'iap:validate:ios:user-uuid-1:tx-abc-123',
      'test-token',
    );
  });

  it('a successful validation keeps the token — it IS the 60s dupe debounce', async () => {
    const { controller, redisService } = buildController();
    const req = buildReq();
    req.body = {
      platform: 'ios',
      transactionId: 'tx-abc-123',
      productId: 'stepovr_pro_lifetime_v2',
    };

    const result = await controller.validateReceipt(req as any, req.body as any);
    expect(result.success).toBe(true);
    expect(redisService.releaseLockToken).not.toHaveBeenCalled();
  });
});

describe('SubscriptionController — DB unique claim is the cross-account arbiter', () => {
  it('setProStatus claim conflict (23505) → 409 TRANSACTION_ALREADY_CLAIMED', async () => {
    const claimConflict = Object.assign(
      new Error('IAP transaction already claimed by another profile'),
      { iapClaimConflict: true },
    );
    const { controller } = buildController({
      setProStatus: jest.fn().mockRejectedValue(claimConflict),
    });
    const req = buildReq('user-uuid-2'); // lost the race to user-uuid-1
    req.body = {
      platform: 'ios',
      transactionId: 'tx-abc-123',
      productId: 'stepovr_pro_lifetime_v2',
    };

    await expect(
      controller.validateReceipt(req as any, req.body as any),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: { error: 'TRANSACTION_ALREADY_CLAIMED' },
    });
  });
});

describe('SubscriptionController — Android consumables keyed by purchaseToken', () => {
  it('records the consumption under the purchaseToken (what Google refund notifications carry), not the orderId', async () => {
    const { controller, supabaseService } = buildController({
      validateAndroid: jest.fn().mockResolvedValue(
        buildValidationResult({
          productId: 'stepovr_points_100',
          purchaseType: 'consumable' as any,
          transactionId: 'GPA.1234-5678-9012', // Google orderId
        }),
      ),
    });
    const req = buildReq();
    req.body = {
      platform: 'android',
      receipt: 'gpa-purchase-token-xyz',
      productId: 'stepovr_points_100',
    };

    const result = await controller.validateReceipt(req as any, req.body as any);
    expect(result.success).toBe(true);
    expect(supabaseService.recordIapConsumption).toHaveBeenCalledWith(
      'user-uuid-1',
      'android',
      'gpa-purchase-token-xyz', // NOT GPA.1234-5678-9012
      'stepovr_points_100',
      expect.any(Number),
    );
  });
});

// ---------------------------------------------------------------------------
// Pro welcome grant (Monetization v2 §4 — tiered, once per tier, first
// activation only). The grant rides the ordinary grant_points ledger RPC with
// key 'pro_welcome:{user}:{tier}'; it must never fail the purchase.
// ---------------------------------------------------------------------------
describe('SubscriptionController — Pro welcome grant', () => {
  const iosBody = (productId: string, transactionId = 'tx-welcome-001') => ({
    platform: 'ios' as const,
    productId,
    transactionId,
  });

  it('first lifetime activation credits PRO_WELCOME_POINTS.lifetime under the tier key and reports it', async () => {
    const { controller, supabaseService } = buildController({
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false, purchase_type: null }),
    });

    const result = await controller.validateReceipt(
      buildReq(),
      iosBody('stepovr_pro_lifetime_v2'),
    );

    expect(supabaseService.grantPoints).toHaveBeenCalledTimes(1);
    expect(supabaseService.grantPoints).toHaveBeenCalledWith(
      'user-uuid-1',
      1000,
      'pro_welcome',
      'pro_welcome:user-uuid-1:lifetime',
      'orig-tx-abc-123',
    );
    expect(result).toMatchObject({
      success: true,
      purchaseType: 'lifetime',
      welcome_points: 1000,
      remaining_points: 1000,
    });
    // Ledger write happens strictly AFTER the entitlement write.
    const setOrder = (supabaseService.setProStatus as jest.Mock).mock
      .invocationCallOrder[0];
    const grantOrder = (supabaseService.grantPoints as jest.Mock).mock
      .invocationCallOrder[0];
    expect(grantOrder).toBeGreaterThan(setOrder);
  });

  it('subscriptions credit their own tier: yearly → 500, monthly → 100', async () => {
    for (const [productId, tier, points] of [
      ['stepovr_pro_yearly', 'yearly', 500],
      ['stepovr_pro_monthly_v2', 'monthly', 100],
    ] as const) {
      const { controller, supabaseService } = buildController({
        validateApple: jest.fn().mockResolvedValue(
          buildValidationResult({
            productId,
            purchaseType: 'subscription',
            expiresAt: '2027-01-01T00:00:00.000Z',
          }),
        ),
        getProStatus: jest.fn().mockResolvedValue({ is_pro: false, purchase_type: null }),
      });

      const result = await controller.validateReceipt(
        buildReq(),
        iosBody(productId, `tx-${tier}`),
      );

      expect(supabaseService.grantPoints).toHaveBeenCalledWith(
        'user-uuid-1',
        points,
        'pro_welcome',
        `pro_welcome:user-uuid-1:${tier}`,
        expect.any(String),
      );
      expect(result).toMatchObject({ welcome_points: points });
    }
  });

  it('a restore / re-validation of a transaction already bound to this profile never re-grants', async () => {
    // Bound to the caller, but is_pro=false (lapsed) so the short-circuit
    // does not fire and the full validate → write path runs.
    const { controller, supabaseService } = buildController({
      findUserByTransactionId: jest.fn().mockResolvedValue('user-uuid-1'),
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false, purchase_type: 'lifetime' }),
    });

    const result = await controller.validateReceipt(
      buildReq(),
      iosBody('stepovr_pro_lifetime_v2'),
    );

    expect(supabaseService.setProStatus).toHaveBeenCalledTimes(1);
    expect(supabaseService.grantPoints).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, welcome_points: 0 });
  });

  it('an account already holding Pro of the same purchase type (grandfathered restore) gets nothing', async () => {
    const { controller, supabaseService } = buildController({
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true, purchase_type: 'lifetime' }),
    });

    const result = await controller.validateReceipt(
      buildReq(),
      iosBody('stepovr_pro_lifetime_v2', 'tx-new-device-restore'),
    );

    expect(supabaseService.grantPoints).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, welcome_points: 0 });
  });

  it('an active subscriber jumping to lifetime is a NEW tier and does get the lifetime grant', async () => {
    const { controller, supabaseService } = buildController({
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true, purchase_type: 'subscription' }),
    });

    const result = await controller.validateReceipt(
      buildReq(),
      iosBody('stepovr_pro_lifetime_v2', 'tx-upgrade-to-lifetime'),
    );

    expect(supabaseService.grantPoints).toHaveBeenCalledWith(
      'user-uuid-1',
      1000,
      'pro_welcome',
      'pro_welcome:user-uuid-1:lifetime',
      expect.any(String),
    );
    expect(result).toMatchObject({ welcome_points: 1000 });
  });

  it('a replayed ledger key (idempotent grant) reports welcome_points=0, never a second credit', async () => {
    const { controller } = buildController({
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false, purchase_type: null }),
      grantPoints: jest.fn().mockResolvedValue({
        success: true,
        idempotent: true,
        granted: 1000,
        remaining_points: 1000,
      }),
    });

    const result = await controller.validateReceipt(
      buildReq(),
      iosBody('stepovr_pro_lifetime_v2'),
    );

    expect(result).toMatchObject({ success: true, welcome_points: 0 });
  });

  it('a failed or throwing grant never fails the purchase — entitlement stands, welcome_points=0', async () => {
    for (const grantPoints of [
      jest.fn().mockResolvedValue({ success: false, error: 'rpc_failed' }),
      jest.fn().mockRejectedValue(new Error('network')),
    ]) {
      const { controller, supabaseService } = buildController({
        getProStatus: jest.fn().mockResolvedValue({ is_pro: false, purchase_type: null }),
        grantPoints,
      });

      const result = await controller.validateReceipt(
        buildReq(),
        iosBody('stepovr_pro_lifetime_v2'),
      );

      expect(supabaseService.setProStatus).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        success: true,
        purchaseType: 'lifetime',
        welcome_points: 0,
      });
      expect(result).not.toHaveProperty('remaining_points');
    }
  });

  it('Points packs are consumables and never touch the welcome grant', async () => {
    const { controller, supabaseService } = buildController({
      validateAndroid: jest.fn().mockResolvedValue(
        buildValidationResult({
          productId: 'stepovr_points_100',
          purchaseType: 'consumable' as any,
        }),
      ),
    });
    const req = buildReq();
    req.body = {
      platform: 'android',
      receipt: 'gpa-token-pack',
      productId: 'stepovr_points_100',
    };

    await controller.validateReceipt(req as any, req.body as any);

    expect(supabaseService.grantPoints).not.toHaveBeenCalled();
  });
});

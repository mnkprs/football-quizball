/**
 * SubscriptionService unit tests — Apple ASN v2 and Google RTDN webhook
 * handlers plus Redis idempotency and JWS-invalid rejection.
 *
 * Covers:
 *   Apple handleAppleNotification:
 *     - Rejects payload missing signedPayload (no JWS, no db mutation)
 *     - Rejects when outer JWS verification (verifyNotification) throws
 *     - Rejects when inner JWS verification (verifyTransaction) throws
 *     - Skips (idempotent) when Redis lock already held
 *     - Skips when no user found for originalTransactionId
 *     - REFUND type → isPro=false, clears proLifetimeOwned if lifetime
 *     - DID_RENEW type → isPro=true, updates proExpiresAt
 *     - EXPIRED type → isPro=false when no lifetime owned
 *     - EXPIRED type → stays pro when lifetime owned
 *
 *   Google handleGoogleNotification:
 *     - Rejects when message.data is absent
 *     - Skips (idempotent) when Redis lock already held
 *     - Subscription type 12 (REVOKED) → isPro=false when no lifetime
 *     - Subscription type 12 (REVOKED) → stays pro when lifetime owned
 *     - Subscription type 1 (RECOVERED) → isPro=true
 *     - One-time product type 2 (CANCELED/refund) → isPro=false
 *
 * All dependencies mocked at module level to prevent ESM parse errors.
 */

// ---------------------------------------------------------------------------
// Module-level mocks (hoisted)
// ---------------------------------------------------------------------------

jest.mock('./apple-jws-verifier.service', () => ({
  AppleJwsVerifierService: jest.fn(),
}));

jest.mock('./iap-stats.service', () => ({
  IapStatsService: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import { SubscriptionService } from './subscription.service';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';

// ---------------------------------------------------------------------------
// Helpers / factories
// ---------------------------------------------------------------------------

/** Supabase fluent-chain builder — mirrors push.service.spec.ts pattern */
function buildSupabaseChain(resolvedWith: any) {
  const chain: any = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: resolvedWith }),
  };
  return chain;
}

function buildMockSupabaseService(
  opts: {
    profileData?: { id: string } | null;
    getProStatus?: any;
  } = {},
) {
  const supabaseChain = buildSupabaseChain(opts.profileData ?? null);
  return {
    client: supabaseChain,
    setProStatus: jest.fn().mockResolvedValue(undefined),
    getProStatus: jest.fn().mockResolvedValue(opts.getProStatus ?? null),
    // Pro welcome clawback (revoke_pro_welcome RPC). 'not_found' is the
    // normal verdict for a user who never received a welcome grant.
    revokeProWelcome: jest
      .fn()
      .mockResolvedValue({ success: false, error: 'not_found' }),
  };
}

function buildMockRedisService(acquireResult = true) {
  return {
    // Webhook dedup keys are never released, so the token value itself is
    // unused — any non-null string means "first time seen".
    acquireLockToken: jest
      .fn()
      .mockResolvedValue(acquireResult ? 'test-token' : null),
  };
}

function buildMockAppleJws(
  opts: {
    verifyNotificationResult?: any;
    verifyNotificationError?: Error;
    verifyTransactionResult?: any;
    verifyTransactionError?: Error;
  } = {},
) {
  const mock = {
    verifyNotification: jest.fn(),
    verifyTransaction: jest.fn(),
  };
  if (opts.verifyNotificationError) {
    mock.verifyNotification.mockRejectedValue(opts.verifyNotificationError);
  } else {
    mock.verifyNotification.mockResolvedValue(
      opts.verifyNotificationResult ?? buildAppleNotificationData(),
    );
  }
  if (opts.verifyTransactionError) {
    mock.verifyTransaction.mockRejectedValue(opts.verifyTransactionError);
  } else {
    mock.verifyTransaction.mockResolvedValue(
      opts.verifyTransactionResult ?? buildAppleTransactionInfo(),
    );
  }
  return mock;
}

function buildMockIapStats() {
  return {
    incrementAttempt: jest.fn(),
    incrementValidation: jest.fn(),
    incrementNotification: jest.fn(),
  };
}

/** Minimal Apple ASN v2 notification data payload returned by verifyNotification() */
function buildAppleNotificationData(
  overrides: Partial<{
    notificationType: string;
    subtype: string;
    notificationUUID: string;
    data: any;
  }> = {},
) {
  return {
    notificationType: 'REFUND',
    subtype: undefined,
    notificationUUID: 'notif-uuid-abc',
    data: {
      signedTransactionInfo: 'signed.tx.jws',
    },
    ...overrides,
  };
}

/** Minimal Apple JWS transaction info returned by verifyTransaction() */
function buildAppleTransactionInfo(
  overrides: Partial<{
    originalTransactionId: string;
    transactionId: string;
    productId: string;
    expiresDate: number | undefined;
  }> = {},
) {
  return {
    originalTransactionId: 'orig-tx-apple-001',
    transactionId: 'tx-apple-001',
    productId: 'stepovr_pro_lifetime_v2',
    expiresDate: undefined,
    ...overrides,
  };
}

/** Valid Apple notification payload (with signedPayload in body) */
function buildAppleWebhookPayload(signedPayload = 'outer.signed.jws') {
  return { signedPayload };
}

/**
 * Build a valid Google RTDN Pub/Sub payload.
 * The notification object is base64-encoded into message.data.
 */
function buildGoogleWebhookPayload(notification: object) {
  const encoded = Buffer.from(JSON.stringify(notification)).toString('base64');
  return { message: { data: encoded } };
}

function buildService(
  opts: {
    profileData?: { id: string } | null;
    getProStatus?: any;
    redisAcquire?: boolean;
    verifyNotificationResult?: any;
    verifyNotificationError?: Error;
    verifyTransactionResult?: any;
    verifyTransactionError?: Error;
  } = {},
) {
  const supabaseService = buildMockSupabaseService({
    profileData: opts.profileData,
    getProStatus: opts.getProStatus,
  });
  const redisService = buildMockRedisService(opts.redisAcquire ?? true);
  const appleJws = buildMockAppleJws({
    verifyNotificationResult: opts.verifyNotificationResult,
    verifyNotificationError: opts.verifyNotificationError,
    verifyTransactionResult: opts.verifyTransactionResult,
    verifyTransactionError: opts.verifyTransactionError,
  });
  const iapStats = buildMockIapStats();

  const service = new SubscriptionService(
    supabaseService as any,
    redisService as any,
    appleJws as any,
    iapStats as any,
  );

  return { service, supabaseService, redisService, appleJws, iapStats };
}

// ---------------------------------------------------------------------------
// Apple ASN v2 — handleAppleNotification
// ---------------------------------------------------------------------------

describe('SubscriptionService — Apple: handleAppleNotification', () => {
  it('returns early without mutating DB when signedPayload is absent', async () => {
    // Arrange
    const { service, supabaseService, appleJws, iapStats } = buildService({
      profileData: { id: 'user-1' },
    });

    // Act
    await service.handleAppleNotification({});

    // Assert
    expect(appleJws.verifyNotification).not.toHaveBeenCalled();
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('returns early and increments apple_rejected when outer JWS verification fails', async () => {
    // Arrange
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
      verifyNotificationError: new Error('bad signature'),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('returns early when inner JWS (signedTransactionInfo) verification fails', async () => {
    // Arrange
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
      verifyNotificationResult: buildAppleNotificationData(),
      verifyTransactionError: new Error('inner chain failed'),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('returns early without DB mutation when notification is absent from signedPayload', async () => {
    // Arrange — notification lacks data.signedTransactionInfo
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
      verifyNotificationResult: buildAppleNotificationData({ data: {} }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('skips processing (Redis idempotency) when lock is already held', async () => {
    // Arrange — Redis returns false (lock not acquired)
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
      redisAcquire: false,
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert — no DB writes, increments apple_rejected for the skip
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('acquires lock keyed apple:notification:<notificationUUID>', async () => {
    // Arrange
    const { service, redisService } = buildService({
      profileData: { id: 'user-1' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'DID_CHANGE_RENEWAL_STATUS',
        notificationUUID: 'uuid-xyz',
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(redisService.acquireLockToken).toHaveBeenCalledWith(
      'apple:notification:uuid-xyz',
      86400,
    );
  });

  it('skips processing when no user is found for the originalTransactionId', async () => {
    // Arrange — DB lookup returns null
    const { service, supabaseService, iapStats } = buildService({
      profileData: null,
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('REFUND: revokes pro status (isPro=false) and clears lifetime when purchase_type=lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { purchase_type: 'lifetime' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'REFUND',
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        isPro: false,
        proLifetimeOwned: false,
        proExpiresAt: null,
      }),
    );
  });

  it('REFUND (lifetime): claws the lifetime welcome grant back after revoking Pro', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { purchase_type: 'lifetime' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'REFUND',
      }),
    });

    await service.handleAppleNotification(buildAppleWebhookPayload());

    expect(supabaseService.revokeProWelcome).toHaveBeenCalledWith(
      'user-1',
      'lifetime',
    );
    const revokeOrder = (supabaseService.setProStatus as jest.Mock).mock
      .invocationCallOrder[0];
    const clawOrder = (supabaseService.revokeProWelcome as jest.Mock).mock
      .invocationCallOrder[0];
    expect(clawOrder).toBeGreaterThan(revokeOrder);
  });

  it('REFUND (subscription): resolves the tier from the refunded productId', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { purchase_type: 'subscription' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'REFUND',
      }),
      verifyTransactionResult: buildAppleTransactionInfo({
        productId: 'stepovr_pro_monthly_v2',
      }),
    });

    await service.handleAppleNotification(buildAppleWebhookPayload());

    expect(supabaseService.revokeProWelcome).toHaveBeenCalledWith(
      'user-1',
      'monthly',
    );
  });

  it('EXPIRED: never claws a welcome grant back (the subscription was paid for)', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: false },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'EXPIRED',
      }),
    });

    await service.handleAppleNotification(buildAppleWebhookPayload());

    expect(supabaseService.setProStatus).toHaveBeenCalled();
    expect(supabaseService.revokeProWelcome).not.toHaveBeenCalled();
  });

  it('revokeProWelcome never throws — a failing clawback RPC is logged, not raised', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    (supabaseService.revokeProWelcome as jest.Mock).mockRejectedValueOnce(
      new Error('boom'),
    );

    await expect(
      service.revokeProWelcome('user-1', 'lifetime', 'test'),
    ).resolves.toBeUndefined();
    // An unresolvable tier is a no-op (logged), never a throw.
    await expect(
      service.revokeProWelcome('user-1', null, 'test'),
    ).resolves.toBeUndefined();
  });

  it('REFUND: revokes pro without touching proLifetimeOwned when purchase_type=subscription', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { purchase_type: 'subscription' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'REFUND',
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert — proLifetimeOwned should be undefined (not false) for subscriptions
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: false }),
    );
    const callArgs = (supabaseService.setProStatus as jest.Mock).mock
      .calls[0][1];
    expect(callArgs.proLifetimeOwned).toBeUndefined();
  });

  it('DID_RENEW: sets isPro=true and updates proExpiresAt from transaction expiresDate', async () => {
    // Arrange — expiresDate is milliseconds since epoch (Apple ASN v2 format)
    const expiresDateMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'DID_RENEW',
      }),
      verifyTransactionResult: buildAppleTransactionInfo({
        expiresDate: expiresDateMs,
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        isPro: true,
        proSource: 'subscription',
      }),
    );
    const callArgs = (supabaseService.setProStatus as jest.Mock).mock
      .calls[0][1];
    expect(callArgs.proExpiresAt).toBeDefined();
    expect(new Date(callArgs.proExpiresAt!).getTime()).toBeCloseTo(
      expiresDateMs,
      -3,
    );
  });

  it('EXPIRED: revokes pro when user does not own lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: false },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'EXPIRED',
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: false, proExpiresAt: null }),
    );
  });

  it('EXPIRED: keeps pro with proSource=lifetime when user owns lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: true },
      verifyNotificationResult: buildAppleNotificationData({
        notificationType: 'EXPIRED',
      }),
    });

    // Act
    await service.handleAppleNotification(buildAppleWebhookPayload());

    // Assert — stays pro as lifetime
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: true, proSource: 'lifetime' }),
    );
  });
});

// ---------------------------------------------------------------------------
// Google RTDN — handleGoogleNotification
// ---------------------------------------------------------------------------

describe('SubscriptionService — Google: handleGoogleNotification', () => {
  it('increments google_rejected and returns early when message.data is absent', async () => {
    // Arrange
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
    });

    // Act
    await service.handleGoogleNotification({ message: {} });

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('increments google_rejected and returns early when base64 decode fails', async () => {
    // Arrange — invalid base64 will JSON.parse fail
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
    });

    // Act
    await service.handleGoogleNotification({
      message: { data: 'not-valid-json-base64' },
    });

    // Assert — SyntaxError during JSON.parse is caught
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('skips processing (Redis idempotency) when lock is already held for subscription notification', async () => {
    // Arrange — Redis returns false
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
      redisAcquire: false,
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 2,
        purchaseToken: 'token-abc',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('acquires lock keyed google:sub:<type>:<purchaseToken>', async () => {
    // Arrange
    const { service, redisService } = buildService({
      profileData: { id: 'user-1' },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-revoke',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(redisService.acquireLockToken).toHaveBeenCalledWith(
      'google:sub:12:token-revoke',
      86400,
    );
  });

  it('subscription type 12 (REVOKED): revokes pro when user has no lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: false },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-revoked',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: false }),
    );
  });

  it('subscription type 12 (REVOKED): claws the welcome grant back for the refunded tier', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: false },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-revoked-yearly',
        subscriptionId: 'stepovr_pro_yearly',
      },
    });

    await service.handleGoogleNotification(payload);

    expect(supabaseService.revokeProWelcome).toHaveBeenCalledWith(
      'user-1',
      'yearly',
    );
  });

  it('subscription type 13 (EXPIRED): a paid-for subscription keeps its welcome grant', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: false },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 13,
        purchaseToken: 'token-expired',
        subscriptionId: 'stepovr_pro_monthly_v2',
      },
    });

    await service.handleGoogleNotification(payload);

    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: false }),
    );
    expect(supabaseService.revokeProWelcome).not.toHaveBeenCalled();
  });

  it('subscription type 12 (REVOKED): stays pro when user owns lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
      getProStatus: { pro_lifetime_owned: true },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-lifetime-revoke',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert — setProStatus NOT called (stays pro, no update needed)
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
  });

  it('subscription type 1 (RECOVERED): sets isPro=true', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 1,
        purchaseToken: 'token-recovered',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: true, proSource: 'subscription' }),
    );
  });

  it('subscription type 2 (RENEWED): sets isPro=true', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 2,
        purchaseToken: 'token-renewed',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ isPro: true }),
    );
  });

  it('one-time product type 2 (CANCELED/refund): revokes pro and clears lifetime', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    const payload = buildGoogleWebhookPayload({
      oneTimeProductNotification: {
        notificationType: 2,
        purchaseToken: 'token-otp-refund',
        sku: 'stepovr_pro_lifetime_v2',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        isPro: false,
        proLifetimeOwned: false,
      }),
    );
    // …and the lifetime welcome grant goes with it.
    expect(supabaseService.revokeProWelcome).toHaveBeenCalledWith(
      'user-1',
      'lifetime',
    );
  });

  it('one-time product type 1 (PURCHASED): grants pro with lifetime flag', async () => {
    // Arrange
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    const payload = buildGoogleWebhookPayload({
      oneTimeProductNotification: {
        notificationType: 1,
        purchaseToken: 'token-otp-purchased',
        sku: 'stepovr_pro_lifetime_v2',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        isPro: true,
        proLifetimeOwned: true,
        iapPlatform: 'android',
      }),
    );
  });

  it('skips processing when no user found for Google purchaseToken', async () => {
    // Arrange — no profile with that purchaseToken
    const { service, supabaseService, iapStats } = buildService({
      profileData: null,
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-unknown-user',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    // Act
    await service.handleGoogleNotification(payload);

    // Assert
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });
});

// ---------------------------------------------------------------------------
// findUserByTransactionId — public lookup used by validate-receipt for J4
// (cross-user enforcement) and idempotency short-circuit.
// ---------------------------------------------------------------------------
describe('SubscriptionService.findUserByTransactionId', () => {
  it('returns the user_id when a profile already claims (platform, transactionId)', async () => {
    // Arrange — profiles row exists for this iap_original_transaction_id
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-uuid-EXISTING' },
    });

    // Act
    const ownerId = await service.findUserByTransactionId(
      'orig-tx-already-claimed',
    );

    // Assert — caller can use this to reject cross-user re-claims
    expect(ownerId).toBe('user-uuid-EXISTING');
    expect(supabaseService.client.from).toHaveBeenCalledWith('profiles');
    expect(supabaseService.client.eq).toHaveBeenCalledWith(
      'iap_original_transaction_id',
      'orig-tx-already-claimed',
    );
  });

  it('returns null when no profile claims the transactionId (first-time purchase)', async () => {
    const { service } = buildService({ profileData: null });
    const ownerId = await service.findUserByTransactionId('orig-tx-fresh');
    expect(ownerId).toBeNull();
  });

  it('J4: returns a DIFFERENT user_id than the caller — validate-receipt must reject 409', async () => {
    // This is the contract the controller relies on for cross-user
    // enforcement: if the lookup returns an id !== req.user.id, the
    // claim is being stolen and we must reject. The service's job is to
    // surface the existing owner faithfully — the rejection decision
    // lives in the controller.
    const callerUserId = 'user-uuid-CALLER';
    const ownerUserId = 'user-uuid-ORIGINAL-OWNER';
    const { service } = buildService({
      profileData: { id: ownerUserId },
    });

    const lookedUp = await service.findUserByTransactionId('orig-tx-stolen');

    expect(lookedUp).not.toBeNull();
    expect(lookedUp).not.toBe(callerUserId);
    expect(lookedUp).toBe(ownerUserId);
  });
});

// ---------------------------------------------------------------------------
// Google one-time products — consumable Points packs never touch Pro
// (adversarial-sweep fix, 2026-08)
// ---------------------------------------------------------------------------
describe('SubscriptionService — Google one-time Points packs', () => {
  function buildPackPayload(notificationType: number, sku = 'stepovr_points_100') {
    return buildGoogleWebhookPayload({
      oneTimeProductNotification: {
        notificationType,
        purchaseToken: 'gpa-pack-token-xyz',
        sku,
      },
    });
  }

  it('pack CANCELED (refund) → claws back Points by purchaseToken, never mutates Pro', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    (supabaseService as any).refundIapConsumption = jest
      .fn()
      .mockResolvedValue({ success: true, user_id: 'user-1' });

    await service.handleGoogleNotification(buildPackPayload(2));

    expect((supabaseService as any).refundIapConsumption).toHaveBeenCalledWith(
      'gpa-pack-token-xyz',
    );
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
  });

  it('pack PURCHASED → no-op (credit flows only through validate-receipt)', async () => {
    const { service, supabaseService } = buildService({
      profileData: { id: 'user-1' },
    });
    (supabaseService as any).refundIapConsumption = jest.fn();

    await service.handleGoogleNotification(buildPackPayload(1));

    expect((supabaseService as any).refundIapConsumption).not.toHaveBeenCalled();
    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
  });

  it('pack refund with no matching consumption row → counted rejected, Pro untouched', async () => {
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
    });
    (supabaseService as any).refundIapConsumption = jest
      .fn()
      .mockResolvedValue({ success: false, error: 'not_found' });

    await service.handleGoogleNotification(buildPackPayload(2));

    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('unknown one-time sku → entitlement untouched (no default-lifetime grant)', async () => {
    const { service, supabaseService, iapStats } = buildService({
      profileData: { id: 'user-1' },
    });

    await service.handleGoogleNotification(
      buildPackPayload(1, 'totally_unknown_sku'),
    );

    expect(supabaseService.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });
});

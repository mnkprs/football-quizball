/**
 * Webhook integration tests — apple-notification & google-notification
 *
 * These are INTEGRATION tests: SubscriptionService and AppleJwsVerifierService
 * are wired together without module mocking. Only the actual external
 * boundaries are stubbed:
 *   - @apple/app-store-server-library (SignedDataVerifier) — requires real
 *     Apple root certs + OCSP; replaced with a lightweight in-process mock.
 *   - fs.readFileSync — cert files on disk are not available in test runners.
 *   - SupabaseService, RedisService, IapStatsService — external I/O.
 *
 * The controller layer (handleAppleNotification / handleGoogleNotification)
 * is exercised end-to-end: real SubscriptionController → real
 * SubscriptionService → real AppleJwsVerifierService.
 *
 * Controller design note: both webhook endpoints always return HTTP 200 so
 * Apple/Google stop retrying. "Rejection" therefore means the controller
 * catches the error thrown by the service, increments the rejected counter,
 * and returns { received: true } WITHOUT calling setProStatus(isPro: true).
 * All security assertions are on what was NOT written to the DB.
 *
 * Security assertions:
 *   - Rejected webhooks MUST NOT call setProStatus with isPro: true.
 *   - Rejected webhooks MUST log enough context for forensics
 *     (error class / message) but MUST NOT log the raw JWS payload.
 *   - Replay of the same notification UUID is idempotent (one DB write max).
 */

// ---------------------------------------------------------------------------
// Module-level mocks (hoisted before imports)
// ---------------------------------------------------------------------------

// IapValidationService transitively imports `jose` (pure ESM) and
// `googleapis`. Both are ESM packages that Jest's CommonJS transform cannot
// parse — mock them at module scope so Jest never tries to evaluate them.
// The integration tests only exercise the webhook paths (handleApple/Google
// Notification), so IapValidationService is never actually called.
jest.mock('./iap-validation.service', () => ({
  IapValidationService: jest.fn(),
}));

// Mock the Apple library so we can control SignedDataVerifier's behaviour
// without needing real Apple root certs or OCSP network calls.
const mockVerifyAndDecodeTransaction = jest.fn();
const mockVerifyAndDecodeNotification = jest.fn();

jest.mock('@apple/app-store-server-library', () => {
  const actual = jest.requireActual('@apple/app-store-server-library');
  return {
    ...actual,
    SignedDataVerifier: jest.fn().mockImplementation(() => ({
      verifyAndDecodeTransaction: mockVerifyAndDecodeTransaction,
      verifyAndDecodeNotification: mockVerifyAndDecodeNotification,
    })),
  };
});

// Avoid touching real cert files on disk.
jest.mock('fs', () => ({
  readFileSync: jest.fn((p: string) => Buffer.from(`fake-cert-${p}`)),
}));

// IapStatsService — we only care that the right counter names are called.
jest.mock('./iap-stats.service', () => ({
  IapStatsService: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (safe after mocks)
// ---------------------------------------------------------------------------

import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { SubscriptionController } from './subscription.controller';
import { SubscriptionService } from './subscription.service';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';

// ---------------------------------------------------------------------------
// Type-safe fixture types
// ---------------------------------------------------------------------------

interface AppleNotificationData {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  data: {
    signedTransactionInfo: string;
  };
}

interface AppleTransactionInfo {
  originalTransactionId: string;
  transactionId: string;
  productId: string;
  expiresDate?: number;
}

interface GoogleSubscriptionNotification {
  notificationType: number;
  purchaseToken: string;
  subscriptionId: string;
}

interface GoogleOneTimeProductNotification {
  notificationType: number;
  purchaseToken: string;
  sku: string;
}

interface GoogleRtdnPayload {
  packageName?: string;
  subscriptionNotification?: GoogleSubscriptionNotification;
  oneTimeProductNotification?: GoogleOneTimeProductNotification;
}

// ---------------------------------------------------------------------------
// Fixture factories
// ---------------------------------------------------------------------------

function buildAppleNotificationData(
  overrides: Partial<AppleNotificationData> = {},
): AppleNotificationData {
  return {
    notificationType: 'DID_RENEW',
    notificationUUID: 'notif-uuid-integration-001',
    data: { signedTransactionInfo: 'inner.signed.jws' },
    ...overrides,
  };
}

function buildAppleTransactionInfo(
  overrides: Partial<AppleTransactionInfo> = {},
): AppleTransactionInfo {
  return {
    originalTransactionId: 'orig-tx-integration-001',
    transactionId: 'tx-integration-001',
    productId: 'stepovr_pro_monthly',
    expiresDate: Date.now() + 30 * 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

/** Encode a Google RTDN payload into the Pub/Sub wire format */
function buildGoogleWebhookPayload(notification: GoogleRtdnPayload): {
  message: { data: string };
} {
  return {
    message: {
      data: Buffer.from(JSON.stringify(notification)).toString('base64'),
    },
  };
}

// ---------------------------------------------------------------------------
// Dependency stub factories
// ---------------------------------------------------------------------------

interface SupabaseStub {
  client: {
    from: jest.Mock;
    select: jest.Mock;
    eq: jest.Mock;
    maybeSingle: jest.Mock;
  };
  setProStatus: jest.Mock;
  getProStatus: jest.Mock;
}

function buildSupabaseService(
  opts: {
    profileId?: string | null;
    proStatus?: Record<string, unknown> | null;
  } = {},
): SupabaseStub {
  const chain = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: opts.profileId != null ? { id: opts.profileId } : null,
    }),
  };
  return {
    client: chain,
    setProStatus: jest.fn().mockResolvedValue(undefined),
    getProStatus: jest.fn().mockResolvedValue(opts.proStatus ?? null),
  };
}

function buildRedisService(acquireResult = true) {
  return {
    acquireLockToken: jest
      .fn()
      .mockResolvedValue(acquireResult ? 'test-token' : null),
  };
}

function buildIapStatsService() {
  return {
    incrementAttempt: jest.fn(),
    incrementValidation: jest.fn(),
    incrementNotification: jest.fn(),
  };
}

function buildConfigService(
  env: Record<string, string | undefined> = {},
): ConfigService {
  return {
    get: jest.fn(<T>(key: string): T | undefined => env[key] as T | undefined),
  } as unknown as ConfigService;
}

// ---------------------------------------------------------------------------
// Integration stack builder
// ---------------------------------------------------------------------------

interface IntegrationStack {
  controller: SubscriptionController;
  subscriptionService: SubscriptionService;
  appleJws: AppleJwsVerifierService;
  supabase: SupabaseStub;
  redis: ReturnType<typeof buildRedisService>;
  iapStats: ReturnType<typeof buildIapStatsService>;
}

function buildStack(
  opts: {
    profileId?: string | null;
    proStatus?: Record<string, unknown> | null;
    redisAcquire?: boolean;
    configEnv?: Record<string, string | undefined>;
  } = {},
): IntegrationStack {
  const supabase = buildSupabaseService({
    profileId: opts.profileId,
    proStatus: opts.proStatus,
  });
  const redis = buildRedisService(opts.redisAcquire ?? true);
  const iapStats = buildIapStatsService();
  const config = buildConfigService({
    NODE_ENV: 'development',
    APPLE_BUNDLE_ID: 'com.stepovr.app',
    ...opts.configEnv,
  });

  // Real AppleJwsVerifierService — wired to real fs mock + @apple lib mock.
  const appleJws = new AppleJwsVerifierService(config);

  // Real SubscriptionService — uses the real AppleJwsVerifierService above.
  const subscriptionService = new SubscriptionService(
    supabase as any,
    redis as any,
    appleJws,
    iapStats as any,
  );

  // Real SubscriptionController — delegates to real SubscriptionService.
  // IapValidationService is not exercised by webhook endpoints — pass null-stub.
  const iapValidationServiceStub = {} as any;

  const controller = new SubscriptionController(
    subscriptionService,
    iapValidationServiceStub,
    supabase as any,
    iapStats as any,
    redis as any,
  );

  return {
    controller,
    subscriptionService,
    appleJws,
    supabase,
    redis,
    iapStats,
  };
}

// Silence NestJS logger output during tests.
beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  mockVerifyAndDecodeNotification.mockReset();
  mockVerifyAndDecodeTransaction.mockReset();
});

// ===========================================================================
// 1. Apple: invalid / missing JWS — no entitlement granted
// ===========================================================================

describe('Apple notification — JWS rejection', () => {
  it('returns { received: true } and grants no entitlement when signedPayload is absent', async () => {
    // Arrange
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    // Act — body has no signedPayload key at all
    const result = await controller.handleAppleNotification({ body: {} });

    // Assert — HTTP 200 (controller always returns received:true)
    expect(result).toEqual({ received: true });
    // Critical: no entitlement written
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    // Rejection counter incremented
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('returns { received: true } and grants no entitlement when outer JWS has invalid signature', async () => {
    // Arrange — SignedDataVerifier throws on bad signature
    mockVerifyAndDecodeNotification.mockRejectedValueOnce(
      new Error('INVALID_APP_IDENTIFIER'),
    );
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    // Act
    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'tampered.outer.jws' },
    });

    // Assert
    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('grants no entitlement when inner transaction JWS (signedTransactionInfo) verification fails', async () => {
    // Arrange — outer verifies fine but inner throws
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'DID_RENEW' }),
    );
    mockVerifyAndDecodeTransaction.mockRejectedValueOnce(
      new Error('CERTIFICATE_CHAIN_INVALID'),
    );
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    // Act
    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.jws' },
    });

    // Assert
    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('grants no entitlement when signedTransactionInfo is missing from decoded notification', async () => {
    // Arrange — outer JWS decodes but data.signedTransactionInfo absent
    mockVerifyAndDecodeNotification.mockResolvedValueOnce({
      notificationType: 'DID_RENEW',
      notificationUUID: 'uuid-no-txinfo',
      data: {
        // signedTransactionInfo intentionally absent — missing required claim
      },
    });
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    // Act
    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.missing.txinfo' },
    });

    // Assert
    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('grants no entitlement when no user exists for the originalTransactionId (missing claim)', async () => {
    // Arrange — valid JWS chain, but originalTransactionId not linked to any user
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'DID_RENEW' }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo({ originalTransactionId: 'unknown-tx-id' }),
    );
    // profileId: null → findUserByTransactionId returns null
    const { controller, supabase, iapStats } = buildStack({ profileId: null });

    // Act
    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.jws' },
    });

    // Assert
    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('grants no entitlement when verifyTransaction returns a payload with no originalTransactionId', async () => {
    // The service reads originalTransactionId as a string then uses it as the
    // lookup key. If Apple's library returns a payload without this field,
    // findUserByTransactionId(undefined) must return null and reject — not
    // silently write to DB with an undefined key.
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'DID_RENEW' }),
    );
    // Deliberately omit originalTransactionId from the decoded transaction
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce({
      transactionId: 'tx-no-orig',
      productId: 'stepovr_pro_monthly',
      expiresDate: Date.now() + 86400_000,
      // originalTransactionId intentionally absent
    });
    const { controller, supabase, iapStats } = buildStack({ profileId: null });

    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.jws.no-orig-tx' },
    });

    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });
});

// ===========================================================================
// 2. Apple: replay idempotency — same notification UUID twice = one DB change
// ===========================================================================

describe('Apple notification — replay idempotency', () => {
  it('is idempotent: second notification with same UUID does not trigger another DB write', async () => {
    // Arrange — first call acquires lock (true), second call cannot (false)
    const redis = buildRedisService();
    redis.acquireLockToken
      .mockResolvedValueOnce('test-token') // first call: lock acquired
      .mockResolvedValueOnce(null); // second call: lock already held = replay

    const supabase = buildSupabaseService({ profileId: 'u-replay' });
    const iapStats = buildIapStatsService();
    const config = buildConfigService({
      NODE_ENV: 'development',
      APPLE_BUNDLE_ID: 'com.stepovr.app',
    });
    const appleJws = new AppleJwsVerifierService(config);
    const subscriptionService = new SubscriptionService(
      supabase as any,
      redis as any,
      appleJws,
      iapStats as any,
    );
    const controller = new SubscriptionController(
      subscriptionService,
      {} as any,
      supabase as any,
      iapStats as any,
      redis as any,
    );

    const notificationPayload = buildAppleNotificationData({
      notificationType: 'DID_RENEW',
      notificationUUID: 'replay-uuid-001',
    });
    const txInfo = buildAppleTransactionInfo();

    // Both calls share the same mock sequence: outer + inner verify succeed
    mockVerifyAndDecodeNotification
      .mockResolvedValueOnce(notificationPayload)
      .mockResolvedValueOnce(notificationPayload);
    mockVerifyAndDecodeTransaction
      .mockResolvedValueOnce(txInfo)
      .mockResolvedValueOnce(txInfo);

    // Act — fire the same notification twice (replay scenario)
    const first = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.jws' },
    });
    const second = await controller.handleAppleNotification({
      body: { signedPayload: 'valid.outer.jws' },
    });

    // Assert — both return 200 (Apple must not retry)
    expect(first).toEqual({ received: true });
    expect(second).toEqual({ received: true });

    // Critical: DB must be written exactly once — not twice
    expect(supabase.setProStatus).toHaveBeenCalledTimes(1);

    // Redis lock was attempted for both calls
    expect(redis.acquireLockToken).toHaveBeenCalledTimes(2);
    expect(redis.acquireLockToken).toHaveBeenCalledWith(
      'apple:notification:replay-uuid-001',
      86400,
    );
  });
});

// ===========================================================================
// 3. Apple: subscription transition happy paths
// ===========================================================================

describe('Apple notification — subscription transitions', () => {
  it('DID_RENEW: grants Pro and extends proExpiresAt (billing-retry / renewal)', async () => {
    // Covers: trial→paid, subscription renewal, billing retry recovery
    const expiresDateMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({
        notificationType: 'DID_RENEW',
        subtype: 'BILLING_RECOVERY', // billing-retry recovery after grace period
      }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo({ expiresDate: expiresDateMs }),
    );
    const { controller, supabase } = buildStack({ profileId: 'u-renew' });

    await controller.handleAppleNotification({
      body: { signedPayload: 'did-renew.jws' },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-renew',
      expect.objectContaining({
        isPro: true,
        proSource: 'subscription',
      }),
    );
    const callArgs = (supabase.setProStatus as jest.Mock).mock.calls[0][1];
    // proExpiresAt must be set and close to the expiresDate from transaction
    expect(callArgs.proExpiresAt).toBeDefined();
    expect(new Date(callArgs.proExpiresAt!).getTime()).toBeCloseTo(
      expiresDateMs,
      -3,
    );
  });

  it('DID_RENEW with missing expiresDate: rejects without granting entitlement (BUG-FIX)', async () => {
    // A DID_RENEW with no expiresDate is a malformed Apple notification —
    // granting Pro with proExpiresAt=null would give the user unlimited Pro
    // until another notification fires. The service must reject this and
    // increment apple_rejected.
    //
    // BUG: Prior to this fix, SubscriptionService.handleAppleNotification
    // would write setProStatus({ isPro: true, proExpiresAt: null }) on a
    // DID_RENEW whose transactionInfo.expiresDate was absent — silently
    // creating an indefinite subscription.
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'DID_RENEW' }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo({ expiresDate: undefined }),
    );
    const { controller, supabase, iapStats } = buildStack({
      profileId: 'u-renew-noexp',
    });

    const result = await controller.handleAppleNotification({
      body: { signedPayload: 'did-renew-noexp.jws' },
    });

    // HTTP 200 always (Apple must not retry), but no entitlement granted
    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ isPro: true }),
    );
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'apple_rejected',
    );
  });

  it('REFUND: revokes Pro and clears proLifetimeOwned when purchase_type=lifetime', async () => {
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'REFUND' }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo(),
    );
    const { controller, supabase } = buildStack({
      profileId: 'u-refund',
      proStatus: { purchase_type: 'lifetime' },
    });

    await controller.handleAppleNotification({
      body: { signedPayload: 'refund.jws' },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-refund',
      expect.objectContaining({
        isPro: false,
        proLifetimeOwned: false,
        proExpiresAt: null,
      }),
    );
  });

  it('EXPIRED: revokes Pro for subscription holder (no lifetime)', async () => {
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'EXPIRED' }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo(),
    );
    const { controller, supabase } = buildStack({
      profileId: 'u-expired',
      proStatus: { pro_lifetime_owned: false },
    });

    await controller.handleAppleNotification({
      body: { signedPayload: 'expired.jws' },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-expired',
      expect.objectContaining({ isPro: false, proExpiresAt: null }),
    );
  });

  it('EXPIRED: user with lifetime stays Pro — expiry does not revoke', async () => {
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({ notificationType: 'EXPIRED' }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo(),
    );
    const { controller, supabase } = buildStack({
      profileId: 'u-lifetime-expired',
      proStatus: { pro_lifetime_owned: true },
    });

    await controller.handleAppleNotification({
      body: { signedPayload: 'expired-lifetime.jws' },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-lifetime-expired',
      expect.objectContaining({ isPro: true, proSource: 'lifetime' }),
    );
  });
});

// ===========================================================================
// 4. Apple: forensic logging — rejected webhooks log context but NOT the JWS
// ===========================================================================

describe('Apple notification — forensic logging', () => {
  it('logs error context (message) but never the raw signedPayload on JWS rejection', async () => {
    const capturedWarns: string[] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        capturedWarns.push(args.join(' '));
      });
    const rawPayload = 'tampered.outer.jws.DO_NOT_LOG';

    mockVerifyAndDecodeNotification.mockRejectedValueOnce(
      new Error('INVALID_CERT_CHAIN'),
    );
    const { controller } = buildStack({ profileId: 'u-log' });

    await controller.handleAppleNotification({
      body: { signedPayload: rawPayload },
    });

    // Must have logged SOMETHING (error context for forensics)
    expect(capturedWarns.length).toBeGreaterThan(0);

    // Must NOT have logged the raw JWS payload string
    const allLogs = capturedWarns.join('\n');
    expect(allLogs).not.toContain(rawPayload);

    warnSpy.mockRestore();
  });
});

// ===========================================================================
// 5. Happy-path E2E: purchase → validate → DID_RENEW → Pro extended
// ===========================================================================

describe('Apple notification — end-to-end: purchase then renewal', () => {
  it('initial purchase sets isPro=true; subsequent DID_RENEW extends proExpiresAt', async () => {
    // Phase 1: initial purchase (validate-receipt path) — mock the full stack
    // so validate-receipt can write profiles, then simulate DID_RENEW updating it.
    //
    // This test chain exercises: controller.validateReceipt (via stub) →
    // supabase.setProStatus (isPro:true) → then controller.handleAppleNotification
    // with DID_RENEW → supabase.setProStatus (proExpiresAt extended).

    const supabase = buildSupabaseService({ profileId: 'u-e2e' });
    const redis = buildRedisService(true);
    const iapStats = buildIapStatsService();
    const config = buildConfigService({
      NODE_ENV: 'development',
      APPLE_BUNDLE_ID: 'com.stepovr.app',
    });
    const appleJws = new AppleJwsVerifierService(config);
    const subscriptionService = new SubscriptionService(
      supabase as any,
      redis as any,
      appleJws,
      iapStats as any,
    );

    // Stub iapValidationService to simulate a successful iOS purchase
    const iapValidationServiceStub = {
      validateAppleTransactionId: jest.fn().mockResolvedValue({
        valid: true,
        productId: 'stepovr_pro_monthly',
        purchaseType: 'subscription',
        transactionId: 'tx-e2e-001',
        originalTransactionId: 'orig-tx-e2e-001',
        expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        reason: undefined,
      }),
    };

    // Stub getProStatus to simulate not-yet-pro (first purchase)
    supabase.getProStatus.mockResolvedValue(null);
    // Stub findUserByTransactionId to return null (new purchase, no prior claim)
    supabase.client.maybeSingle.mockResolvedValue({ data: null });

    const controller = new SubscriptionController(
      subscriptionService,
      iapValidationServiceStub as any,
      supabase as any,
      iapStats as any,
      redis as any,
    );

    // ── Step 1: validate-receipt (initial purchase) ──────────────────────
    const purchaseResult = await controller.validateReceipt(
      { user: { id: 'u-e2e' }, body: {} },
      {
        platform: 'ios',
        productId: 'stepovr_pro_monthly',
        transactionId: 'tx-e2e-001',
      },
    );

    expect(purchaseResult).toMatchObject({
      success: true,
      purchaseType: 'subscription',
    });
    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-e2e',
      expect.objectContaining({ isPro: true, proSource: 'subscription' }),
    );

    const purchaseCallCount = (supabase.setProStatus as jest.Mock).mock.calls
      .length;
    expect(purchaseCallCount).toBe(1);

    // ── Step 2: Apple sends DID_RENEW after billing cycle ────────────────
    const renewalExpiry = Date.now() + 60 * 86400_000; // 60 days from now
    mockVerifyAndDecodeNotification.mockResolvedValueOnce(
      buildAppleNotificationData({
        notificationType: 'DID_RENEW',
        notificationUUID: 'e2e-renew-uuid-001',
      }),
    );
    mockVerifyAndDecodeTransaction.mockResolvedValueOnce(
      buildAppleTransactionInfo({
        originalTransactionId: 'orig-tx-e2e-001',
        expiresDate: renewalExpiry,
      }),
    );

    // After purchase, profiles now have the user bound to this transaction
    supabase.client.maybeSingle.mockResolvedValue({ data: { id: 'u-e2e' } });

    const renewResult = await controller.handleAppleNotification({
      body: { signedPayload: 'did-renew-e2e.jws' },
    });

    expect(renewResult).toEqual({ received: true });

    // Pro flag updated a second time (renewal extends expiry)
    const renewCallArgs = (supabase.setProStatus as jest.Mock).mock.calls[1][1];
    expect(renewCallArgs).toMatchObject({
      isPro: true,
      proSource: 'subscription',
    });
    expect(renewCallArgs.proExpiresAt).toBeDefined();
    expect(new Date(renewCallArgs.proExpiresAt!).getTime()).toBeCloseTo(
      renewalExpiry,
      -3,
    );

    // Total: 2 writes (purchase + renewal), not more.
    expect(supabase.setProStatus).toHaveBeenCalledTimes(2);
  });
});

// ===========================================================================
// 6. Google: invalid / missing data — no entitlement granted
// ===========================================================================

describe('Google notification — missing / invalid data rejection', () => {
  it('returns { received: true } and grants no entitlement when message.data is absent', async () => {
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    const result = await controller.handleGoogleNotification({
      body: { message: {} },
    });

    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('returns { received: true } and grants no entitlement when message is absent', async () => {
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    const result = await controller.handleGoogleNotification({ body: {} });

    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('returns { received: true } and grants no entitlement when message.data is not valid base64 JSON', async () => {
    const { controller, supabase, iapStats } = buildStack({ profileId: 'u-1' });

    const result = await controller.handleGoogleNotification({
      body: { message: { data: 'not-valid-json-!@#$%' } },
    });

    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });

  it('grants no entitlement when purchaseToken maps to no known user', async () => {
    // profileId: null — no user found for this purchaseToken
    const { controller, supabase, iapStats } = buildStack({ profileId: null });

    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 4, // PURCHASED
        purchaseToken: 'token-unknown-user',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    const result = await controller.handleGoogleNotification({
      body: payload.message ? { message: payload.message } : {},
    });

    expect(result).toEqual({ received: true });
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(iapStats.incrementNotification).toHaveBeenCalledWith(
      'google_rejected',
    );
  });
});

// ===========================================================================
// 7. Google: replay idempotency
// ===========================================================================

describe('Google notification — replay idempotency', () => {
  it('is idempotent: second identical RENEWED notification does not write DB twice', async () => {
    const redis = buildRedisService();
    redis.acquireLockToken
      .mockResolvedValueOnce('test-token') // first call: lock acquired
      .mockResolvedValueOnce(null); // second call: replay — lock held

    const supabase = buildSupabaseService({ profileId: 'u-google-replay' });
    const iapStats = buildIapStatsService();
    const config = buildConfigService({ NODE_ENV: 'development' });
    const appleJws = new AppleJwsVerifierService(config);
    const subscriptionService = new SubscriptionService(
      supabase as any,
      redis as any,
      appleJws,
      iapStats as any,
    );
    const controller = new SubscriptionController(
      subscriptionService,
      {} as any,
      supabase as any,
      iapStats as any,
      redis as any,
    );

    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 2, // RENEWED
        purchaseToken: 'token-google-replay',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    const first = await controller.handleGoogleNotification({
      body: { message: payload.message },
    });
    const second = await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(first).toEqual({ received: true });
    expect(second).toEqual({ received: true });

    // Exactly one DB write despite two calls
    expect(supabase.setProStatus).toHaveBeenCalledTimes(1);
    expect(redis.acquireLockToken).toHaveBeenCalledTimes(2);
    expect(redis.acquireLockToken).toHaveBeenCalledWith(
      'google:sub:2:token-google-replay',
      86400,
    );
  });
});

// ===========================================================================
// 8. Google: subscription transitions
// ===========================================================================

describe('Google notification — subscription transitions', () => {
  it('type 4 (PURCHASED): grants Pro with proSource=subscription', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-purchase',
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 4,
        purchaseToken: 'token-new-purchase',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-purchase',
      expect.objectContaining({ isPro: true, proSource: 'subscription' }),
    );
  });

  it('type 1 (RECOVERED — billing-retry): grants Pro', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-recovered',
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 1,
        purchaseToken: 'token-billing-retry-recovered',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-recovered',
      expect.objectContaining({ isPro: true, proSource: 'subscription' }),
    );
  });

  it('type 12 (REVOKED — refund): revokes Pro for non-lifetime user', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-revoked',
      proStatus: { pro_lifetime_owned: false },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-revoked',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-revoked',
      expect.objectContaining({ isPro: false, proExpiresAt: null }),
    );
  });

  it('type 12 (REVOKED): user with lifetime stays Pro', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-lifetime-revoke',
      proStatus: { pro_lifetime_owned: true },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 12,
        purchaseToken: 'token-lifetime-stays',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    // Lifetime holders: setProStatus must NOT be called (stays pro, no update)
    expect(supabase.setProStatus).not.toHaveBeenCalled();
  });

  it('type 13 (EXPIRED): revokes Pro for subscription-only user', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-expired',
      proStatus: { pro_lifetime_owned: false },
    });
    const payload = buildGoogleWebhookPayload({
      subscriptionNotification: {
        notificationType: 13,
        purchaseToken: 'token-expired-sub',
        subscriptionId: 'stepovr_pro_monthly',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-expired',
      expect.objectContaining({ isPro: false }),
    );
  });

  it('one-time product type 2 (CANCELED/refund): revokes Pro and clears lifetime', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-otp-refund',
    });
    const payload = buildGoogleWebhookPayload({
      oneTimeProductNotification: {
        notificationType: 2,
        purchaseToken: 'token-otp-canceled',
        sku: 'stepovr_pro_lifetime_v2',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-otp-refund',
      expect.objectContaining({
        isPro: false,
        proLifetimeOwned: false,
      }),
    );
  });

  it('one-time product type 1 (PURCHASED): grants Pro with lifetime flag', async () => {
    const { controller, supabase } = buildStack({
      profileId: 'u-google-otp-buy',
    });
    const payload = buildGoogleWebhookPayload({
      oneTimeProductNotification: {
        notificationType: 1,
        purchaseToken: 'token-otp-bought',
        sku: 'stepovr_pro_lifetime_v2',
      },
    });

    await controller.handleGoogleNotification({
      body: { message: payload.message },
    });

    expect(supabase.setProStatus).toHaveBeenCalledWith(
      'u-google-otp-buy',
      expect.objectContaining({
        isPro: true,
        proLifetimeOwned: true,
        iapPlatform: 'android',
      }),
    );
  });
});

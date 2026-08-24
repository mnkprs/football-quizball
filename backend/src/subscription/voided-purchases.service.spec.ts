/**
 * VoidedPurchasesService unit tests — the Google Play Voided Purchases poller.
 *
 * The service is instantiated directly without @nestjs/testing to match the
 * established pattern in this backend test suite; all dependencies are plain
 * object stubs covering only what the sweep actually calls.
 *
 * Covers:
 *   - pack-refund branch: consumption-row hit claws Points back and NEVER
 *     touches Pro (no findUserByTransactionId, no setProStatus)
 *   - lifetime-revoke branch: no consumption row + profile binding → the
 *     exact RTDN CANCELED revoke shape (isPro/proLifetimeOwned false,
 *     proExpiresAt null)
 *   - no-match: neither lookup hits → logged, watermark still advances
 *   - pagination: nextPageToken drives a second list call carrying `token`
 *   - watermark: overlap re-open, 30-day clamp, advance-only-on-clean-run
 *   - lock-held skip and whole-sweep failure (lock still released)
 *   - per-item failure isolation: one bad item doesn't abort the batch but
 *     pins the watermark and releases its dedupe key for retry
 *   - rpc_failed from refund_iap_consumption is a FAILURE, not a
 *     fall-through to the lifetime branch
 *   - Redis SET NX dedupe short-circuits repeats
 *
 * ESM note: googleapis is mocked at module level (like
 * subscription.controller.spec.ts / iap-validation.service.spec.ts) so Jest
 * never parses its ESM internals; subscription.service is mocked to cut the
 * transitive apple-jws chain.
 */

// ---------------------------------------------------------------------------
// Module-level mocks — MUST precede all imports that reach googleapis.
// ---------------------------------------------------------------------------

const mockVoidedList = jest.fn();
const mockAndroidPublisher = jest.fn().mockReturnValue({
  purchases: {
    voidedpurchases: { list: mockVoidedList },
  },
});
const mockGoogleAuthCtor = jest.fn().mockImplementation(() => ({}));

jest.mock('googleapis', () => ({
  google: {
    androidpublisher: mockAndroidPublisher,
    auth: { GoogleAuth: mockGoogleAuthCtor },
  },
}));

jest.mock('./subscription.service', () => ({
  SubscriptionService: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (safe after mocks)
// ---------------------------------------------------------------------------

import { Logger } from '@nestjs/common';
import {
  VoidedPurchasesService,
  VOIDED_WATERMARK_SETTING_KEY,
  WATERMARK_OVERLAP_MS,
  MAX_LOOKBACK_MS,
} from './voided-purchases.service';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

const CONFIG_VALUES: Record<string, string> = {
  GOOGLE_SERVICE_ACCOUNT_KEY: '{"client_email":"svc@test","private_key":"k"}',
  GOOGLE_PACKAGE_NAME: 'com.stepovr.app',
};

function buildService(
  overrides: {
    supabase?: Record<string, jest.Mock>;
    redis?: Record<string, jest.Mock>;
    subscriptionService?: Record<string, jest.Mock>;
    configValues?: Record<string, string>;
  } = {},
) {
  const configValues = overrides.configValues ?? CONFIG_VALUES;
  const configService = {
    get: jest.fn((key: string) => configValues[key]),
  };
  const supabase = {
    getSetting: jest.fn().mockResolvedValue(null),
    setSetting: jest.fn().mockResolvedValue(undefined),
    refundIapConsumption: jest
      .fn()
      .mockResolvedValue({ success: false, error: 'not_found' }),
    setProStatus: jest.fn().mockResolvedValue(undefined),
    ...overrides.supabase,
  };
  const redis = {
    acquireLockToken: jest.fn().mockResolvedValue('lock-token'),
    releaseLockToken: jest.fn().mockResolvedValue(true),
    setNX: jest.fn().mockResolvedValue(true),
    del: jest.fn().mockResolvedValue(undefined),
    ...overrides.redis,
  };
  const subscriptionService = {
    findUserByTransactionId: jest.fn().mockResolvedValue(null),
    revokeProWelcome: jest.fn().mockResolvedValue(undefined),
    ...overrides.subscriptionService,
  };
  const service = new VoidedPurchasesService(
    configService as any,
    supabase as any,
    redis as any,
    subscriptionService as any,
  );
  return { service, configService, supabase, redis, subscriptionService };
}

/** One list() response page. */
function page(
  voidedPurchases: Array<Record<string, unknown>>,
  nextPageToken?: string,
) {
  return {
    data: {
      voidedPurchases,
      ...(nextPageToken ? { tokenPagination: { nextPageToken } } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VoidedPurchasesService', () => {
  let loggerSpies: jest.SpyInstance[];

  beforeEach(() => {
    mockVoidedList.mockReset();
    mockAndroidPublisher.mockClear();
    mockGoogleAuthCtor.mockClear();
    loggerSpies = (['warn', 'log', 'debug'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );
  });

  afterEach(() => {
    loggerSpies.forEach((spy) => spy.mockRestore());
  });

  it('skips entirely when GOOGLE_SERVICE_ACCOUNT_KEY is not configured', async () => {
    const { service, redis } = buildService({ configValues: {} });
    await service.poll();
    expect(redis.acquireLockToken).not.toHaveBeenCalled();
    expect(mockVoidedList).not.toHaveBeenCalled();
  });

  it('skips the sweep when the cross-worker lock is already held', async () => {
    const { service, supabase, redis } = buildService({
      redis: { acquireLockToken: jest.fn().mockResolvedValue(null) },
    });
    await service.poll();
    expect(mockVoidedList).not.toHaveBeenCalled();
    expect(supabase.setSetting).not.toHaveBeenCalled();
    // Never held → never released (a foreign holder's lease must survive us).
    expect(redis.releaseLockToken).not.toHaveBeenCalled();
  });

  it('claws back a Points pack via refund_iap_consumption and never touches Pro', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-pack', orderId: 'GPA.111' }]),
    );
    const { service, supabase, redis, subscriptionService } = buildService({
      supabase: {
        refundIapConsumption: jest
          .fn()
          .mockResolvedValue({ success: true, user_id: 'user-9' }),
      },
    });

    await service.poll();

    expect(supabase.refundIapConsumption).toHaveBeenCalledWith('tok-pack');
    // Consumption-row hit ⇒ Points pack ⇒ Pro entitlement stays untouched.
    expect(subscriptionService.findUserByTransactionId).not.toHaveBeenCalled();
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    // Clean run ⇒ durable watermark advances.
    expect(supabase.setSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
      expect.stringMatching(/^\d+$/),
    );
    expect(redis.releaseLockToken).toHaveBeenCalledWith(
      'lock:cron:voided-purchases',
      'lock-token',
    );
  });

  it('revokes lifetime Pro exactly like the RTDN CANCELED path when only the profile binding matches', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-lifetime', orderId: 'GPA.222' }]),
    );
    const { service, supabase, subscriptionService } = buildService({
      subscriptionService: {
        findUserByTransactionId: jest.fn().mockResolvedValue('user-1'),
      },
    });

    await service.poll();

    expect(subscriptionService.findUserByTransactionId).toHaveBeenCalledWith(
      'tok-lifetime',
    );
    expect(supabase.setProStatus).toHaveBeenCalledWith('user-1', {
      isPro: false,
      proLifetimeOwned: false,
      proExpiresAt: null,
    });
    // The lifetime welcome grant is clawed back exactly like RTDN CANCELED.
    expect(subscriptionService.revokeProWelcome).toHaveBeenCalledWith(
      'user-1',
      'lifetime',
      expect.any(String),
    );
    expect(supabase.setSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
      expect.stringMatching(/^\d+$/),
    );
  });

  it('counts a no-match token without mutating anything and still advances the watermark', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-mystery', orderId: 'GPA.333' }]),
    );
    const { service, supabase, subscriptionService } = buildService();

    await service.poll();

    expect(supabase.refundIapConsumption).toHaveBeenCalledWith('tok-mystery');
    expect(subscriptionService.findUserByTransactionId).toHaveBeenCalledWith(
      'tok-mystery',
    );
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(subscriptionService.revokeProWelcome).not.toHaveBeenCalled();
    // Deliberately-skipped items count as processed — window closes.
    expect(supabase.setSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
      expect.stringMatching(/^\d+$/),
    );
  });

  it('follows tokenPagination.nextPageToken across pages', async () => {
    mockVoidedList
      .mockResolvedValueOnce(
        page([{ purchaseToken: 'tok-p1' }], 'next-page-token'),
      )
      .mockResolvedValueOnce(page([{ purchaseToken: 'tok-p2' }]));
    const { service, supabase } = buildService({
      supabase: {
        refundIapConsumption: jest.fn().mockResolvedValue({ success: true }),
      },
    });

    await service.poll();

    expect(mockVoidedList).toHaveBeenCalledTimes(2);
    expect(mockVoidedList.mock.calls[0][0]).not.toHaveProperty('token');
    expect(mockVoidedList.mock.calls[1][0]).toMatchObject({
      packageName: 'com.stepovr.app',
      token: 'next-page-token',
    });
    expect(supabase.refundIapConsumption).toHaveBeenCalledWith('tok-p1');
    expect(supabase.refundIapConsumption).toHaveBeenCalledWith('tok-p2');
  });

  it('re-opens the window WATERMARK_OVERLAP_MS before the stored watermark and advances it on success', async () => {
    const watermark = Date.now() - 2 * 60 * 60 * 1000; // 2h ago
    mockVoidedList.mockResolvedValueOnce(page([]));
    const { service, supabase } = buildService({
      supabase: { getSetting: jest.fn().mockResolvedValue(String(watermark)) },
    });

    const before = Date.now();
    await service.poll();
    const after = Date.now();

    expect(supabase.getSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
    );
    const listParams = mockVoidedList.mock.calls[0][0];
    expect(listParams.startTime).toBe(String(watermark - WATERMARK_OVERLAP_MS));
    const endTime = Number(listParams.endTime);
    expect(endTime).toBeGreaterThanOrEqual(before);
    expect(endTime).toBeLessThanOrEqual(after);
    // Watermark advances to the window end just used.
    expect(supabase.setSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
      listParams.endTime,
    );
  });

  it('clamps the window start to the 30-day API floor for stale/missing watermarks', async () => {
    const staleWatermark = Date.now() - 60 * 24 * 60 * 60 * 1000; // 60d ago
    mockVoidedList.mockResolvedValueOnce(page([]));
    const { service } = buildService({
      supabase: {
        getSetting: jest.fn().mockResolvedValue(String(staleWatermark)),
        setSetting: jest.fn().mockResolvedValue(undefined),
        refundIapConsumption: jest.fn(),
        setProStatus: jest.fn(),
      },
    });

    const before = Date.now();
    await service.poll();
    const after = Date.now();

    const startTime = Number(mockVoidedList.mock.calls[0][0].startTime);
    expect(startTime).toBeGreaterThanOrEqual(before - MAX_LOOKBACK_MS);
    expect(startTime).toBeLessThanOrEqual(after - MAX_LOOKBACK_MS);
  });

  it('isolates a per-item failure: batch continues, watermark stays, dedupe key is released', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-bad' }, { purchaseToken: 'tok-good' }]),
    );
    const { service, supabase, redis } = buildService({
      supabase: {
        refundIapConsumption: jest
          .fn()
          .mockImplementation((token: string) =>
            token === 'tok-bad'
              ? Promise.reject(new Error('supabase down'))
              : Promise.resolve({ success: true, user_id: 'user-2' }),
          ),
      },
    });

    await service.poll();

    // Failure of tok-bad did not abort tok-good.
    expect(supabase.refundIapConsumption).toHaveBeenCalledWith('tok-good');
    // Failed item releases its dedupe key so the retry is not skipped…
    expect(redis.del).toHaveBeenCalledWith('google:voided:tok-bad');
    // …while the processed item keeps its key.
    expect(redis.del).not.toHaveBeenCalledWith('google:voided:tok-good');
    // Watermark must NOT advance past a failed item.
    expect(supabase.setSetting).not.toHaveBeenCalled();
    // The lock is still released.
    expect(redis.releaseLockToken).toHaveBeenCalled();
  });

  it('treats refund rpc_failed as a failure, not as proof the token is a lifetime purchase', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-flaky' }]),
    );
    const { service, supabase, redis, subscriptionService } = buildService({
      supabase: {
        refundIapConsumption: jest
          .fn()
          .mockResolvedValue({ success: false, error: 'rpc_failed' }),
      },
    });

    await service.poll();

    expect(subscriptionService.findUserByTransactionId).not.toHaveBeenCalled();
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    expect(supabase.setSetting).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledWith('google:voided:tok-flaky');
  });

  it('dedupes already-processed tokens via SET NX without re-running the clawback', async () => {
    mockVoidedList.mockResolvedValueOnce(
      page([{ purchaseToken: 'tok-seen' }]),
    );
    const { service, supabase } = buildService({
      redis: { setNX: jest.fn().mockResolvedValue(false) },
    });

    await service.poll();

    expect(supabase.refundIapConsumption).not.toHaveBeenCalled();
    expect(supabase.setProStatus).not.toHaveBeenCalled();
    // A dedupe skip is a processed item — the window still closes.
    expect(supabase.setSetting).toHaveBeenCalledWith(
      VOIDED_WATERMARK_SETTING_KEY,
      expect.stringMatching(/^\d+$/),
    );
  });

  it('never throws when the list call itself fails, pins the watermark, and releases the lock', async () => {
    mockVoidedList.mockRejectedValueOnce(new Error('androidpublisher 503'));
    const { service, supabase, redis } = buildService();

    await expect(service.poll()).resolves.toBeUndefined();

    expect(supabase.setSetting).not.toHaveBeenCalled();
    expect(redis.releaseLockToken).toHaveBeenCalledWith(
      'lock:cron:voided-purchases',
      'lock-token',
    );
  });
});

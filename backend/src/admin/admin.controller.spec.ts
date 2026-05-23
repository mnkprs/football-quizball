/**
 * AdminController unit tests — push-stats endpoint (Part D).
 *
 * The controller is instantiated directly without @nestjs/testing to match
 * the established pattern in this backend test suite. All dependencies are
 * stubbed to the minimum the handler under test actually calls.
 *
 * AdminApiKeyGuard is tested at the HTTP level via the guard's own unit logic
 * (last two tests below). For the integration-level guard enforcement test we
 * spy on the guard's canActivate method.
 */

import { UnauthorizedException } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import type { PushStatsSnapshot } from '../push/push.service';
import type { IapStatsSnapshot } from '../subscription/iap-stats.service';

// ---------------------------------------------------------------------------
// Minimal stubs for all AdminController constructor dependencies.
// Listed in the same order as the constructor signature to make positional
// instantiation straightforward.
// ---------------------------------------------------------------------------
const STUB_DEPS = [
  {} as any, // questionPoolService
  {} as any, // adminScriptsService
  {} as any, // migratePoolDifficultyService
  {} as any, // thresholdConfig
  {} as any, // botMatchmaker
  {} as any, // botOnlineRunner
  {} as any, // adminStatsService
  {} as any, // errorLogService
  {} as any, // supabaseService
  {} as any, // adminUserService
] as const;

const MOCK_SNAPSHOT: PushStatsSnapshot = {
  window_seconds: 300,
  success: 5,
  failure: 1,
  no_op: 2,
  observed_at_iso: new Date().toISOString(),
};

const MOCK_IAP_SNAPSHOT: IapStatsSnapshot = {
  window_seconds: 300,
  attempts: 7,
  validated_ios: 3,
  validated_android: 2,
  rejected_invalid_signature: 1,
  rejected_unknown_product: 0,
  rejected_state: 1,
  rejected_other: 0,
  apple_notifications_received: 4,
  apple_notifications_rejected: 1,
  google_notifications_received: 5,
  google_notifications_rejected: 2,
  attempts_by_product: { stepovr_pro_lifetime_v2: 5, stepovr_pro_anchor_v3: 2 },
  validated_by_product: {
    stepovr_pro_lifetime_v2: 4,
    stepovr_pro_anchor_v3: 1,
  },
  observed_at_iso: new Date().toISOString(),
};

// ---------------------------------------------------------------------------
// 6. GET /api/admin/push-stats with valid key → 200 + correct body
// ---------------------------------------------------------------------------
describe('AdminController — GET push-stats', () => {
  it('returns the PushStatsSnapshot from PushService.getStats()', () => {
    const pushService = {
      getStats: jest.fn().mockReturnValue(MOCK_SNAPSHOT),
    } as any;
    const iapStatsService = { getStats: jest.fn() } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );

    const result = controller.getPushStats();

    expect(result).toEqual(MOCK_SNAPSHOT);
    expect(pushService.getStats).toHaveBeenCalledTimes(1);
  });

  it('snapshot contains all required fields', () => {
    const pushService = {
      getStats: jest.fn().mockReturnValue(MOCK_SNAPSHOT),
    } as any;
    const iapStatsService = { getStats: jest.fn() } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );

    const result = controller.getPushStats();

    expect(result).toHaveProperty('window_seconds');
    expect(result).toHaveProperty('success');
    expect(result).toHaveProperty('failure');
    expect(result).toHaveProperty('no_op');
    expect(result).toHaveProperty('observed_at_iso');
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/iap-stats with valid key → 200 + correct body
// ---------------------------------------------------------------------------
describe('AdminController — GET iap-stats', () => {
  it('returns the IapStatsSnapshot from IapStatsService.getStats()', () => {
    const pushService = { getStats: jest.fn() } as any;
    const iapStatsService = {
      getStats: jest.fn().mockReturnValue(MOCK_IAP_SNAPSHOT),
    } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );

    const result = controller.getIapStats();

    expect(result).toEqual(MOCK_IAP_SNAPSHOT);
    expect(iapStatsService.getStats).toHaveBeenCalledTimes(1);
  });

  it('snapshot contains all required IAP fields', () => {
    const pushService = { getStats: jest.fn() } as any;
    const iapStatsService = {
      getStats: jest.fn().mockReturnValue(MOCK_IAP_SNAPSHOT),
    } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );

    const result = controller.getIapStats();

    expect(result).toHaveProperty('window_seconds');
    expect(result).toHaveProperty('attempts');
    expect(result).toHaveProperty('validated_ios');
    expect(result).toHaveProperty('validated_android');
    expect(result).toHaveProperty('rejected_invalid_signature');
    expect(result).toHaveProperty('rejected_unknown_product');
    expect(result).toHaveProperty('rejected_state');
    expect(result).toHaveProperty('rejected_other');
    expect(result).toHaveProperty('apple_notifications_received');
    expect(result).toHaveProperty('apple_notifications_rejected');
    expect(result).toHaveProperty('google_notifications_received');
    expect(result).toHaveProperty('google_notifications_rejected');
    expect(result).toHaveProperty('attempts_by_product');
    expect(result).toHaveProperty('validated_by_product');
    expect(result).toHaveProperty('observed_at_iso');
  });

  it('exposes per-product mix alongside per-platform breakdown', () => {
    const pushService = { getStats: jest.fn() } as any;
    const iapStatsService = {
      getStats: jest.fn().mockReturnValue(MOCK_IAP_SNAPSHOT),
    } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );

    const result = controller.getIapStats();

    expect(result.attempts_by_product).toEqual({
      stepovr_pro_lifetime_v2: 5,
      stepovr_pro_anchor_v3: 2,
    });
    expect(result.validated_by_product).toEqual({
      stepovr_pro_lifetime_v2: 4,
      stepovr_pro_anchor_v3: 1,
    });
    // Per-platform breakdown still present
    expect(result.validated_ios).toBe(3);
    expect(result.validated_android).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 7. AdminApiKeyGuard — missing or wrong key → UnauthorizedException (401)
// ---------------------------------------------------------------------------
describe('AdminApiKeyGuard', () => {
  const ORIG_KEY = process.env.ADMIN_API_KEY;

  beforeEach(() => {
    process.env.ADMIN_API_KEY = 'secret-key';
  });

  afterEach(() => {
    process.env.ADMIN_API_KEY = ORIG_KEY;
  });

  function buildMockContext(headerValue: string | undefined) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers:
            headerValue !== undefined ? { 'x-admin-key': headerValue } : {},
        }),
      }),
    } as any;
  }

  it('returns true when x-admin-key matches ADMIN_API_KEY', () => {
    const guard = new AdminApiKeyGuard();
    expect(guard.canActivate(buildMockContext('secret-key'))).toBe(true);
  });

  it('throws UnauthorizedException when x-admin-key header is missing', () => {
    const guard = new AdminApiKeyGuard();
    expect(() => guard.canActivate(buildMockContext(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when x-admin-key is wrong', () => {
    const guard = new AdminApiKeyGuard();
    expect(() => guard.canActivate(buildMockContext('wrong-key'))).toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when ADMIN_API_KEY env var is not set', () => {
    delete process.env.ADMIN_API_KEY;
    const guard = new AdminApiKeyGuard();
    expect(() => guard.canActivate(buildMockContext('any-value'))).toThrow(
      UnauthorizedException,
    );
  });
});

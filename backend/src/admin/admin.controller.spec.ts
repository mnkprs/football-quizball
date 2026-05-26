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
 *
 * Guard-enforcement tests (bottom of file):
 *   - Metadata-reflection: every method on AdminController.prototype must carry
 *     AdminApiKeyGuard. Removing the decorator from any one route fails the test.
 *   - Integration 401: hitting any admin route without the API key header returns 401.
 */

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import request from 'supertest';
import { AdminController } from './admin.controller';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AdminScriptsService } from './admin-scripts.service';
import { MigratePoolDifficultyService } from '../questions/migrate-pool-difficulty.service';
import { ThresholdConfigService } from '../questions/threshold-config.service';
import { BotMatchmakerService } from '../bot/bot-matchmaker.service';
import { BotOnlineGameRunner } from '../bot/bot-online-game-runner.service';
import { AdminStatsService } from './admin-stats.service';
import { ErrorLogService } from './error-log.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AdminUserService } from './admin-user.service';
import { PushService } from '../push/push.service';
import { IapStatsService } from '../subscription/iap-stats.service';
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
// POST /api/admin/push-test — testPush handler unit tests
// ---------------------------------------------------------------------------
describe('AdminController — POST push-test', () => {
  const VALID_DTO = {
    userId: '550e8400-e29b-41d4-a716-446655440000',
    title: 'Smoke',
    body: 'hello',
    route: '/profile',
  };

  const MOCK_REQ = { ip: '127.0.0.1' } as any;

  function buildController(pushOverrides: Partial<{
    getTokensForUser: jest.Mock;
    getStats: jest.Mock;
    sendPush: jest.Mock;
  }> = {}) {
    const pushService = {
      getTokensForUser: jest.fn().mockResolvedValue([
        { token: 'tok-1', platform: 'ios' },
        { token: 'tok-2', platform: 'android' },
      ]),
      getStats: jest.fn()
        .mockReturnValueOnce({ success: 10, failure: 0, no_op: 0, window_seconds: 300, observed_at_iso: '' })
        .mockReturnValueOnce({ success: 12, failure: 0, no_op: 0, window_seconds: 300, observed_at_iso: '' }),
      sendPush: jest.fn().mockResolvedValue(undefined),
      ...pushOverrides,
    } as any;
    const iapStatsService = { getStats: jest.fn() } as any;
    const controller = new AdminController(
      ...STUB_DEPS,
      pushService,
      iapStatsService,
    );
    return { controller, pushService };
  }

  it('happy path: user has 2 tokens → returns tokensFound:2, successCount:2, failureCount:0', async () => {
    const { controller } = buildController();

    const result = await controller.testPush(VALID_DTO as any, MOCK_REQ);

    expect(result).toEqual({ tokensFound: 2, successCount: 2, failureCount: 0 });
  });

  it('no tokens: user has 0 tokens → returns all-zero result and does NOT call sendPush', async () => {
    const sendPush = jest.fn();
    const { controller } = buildController({
      getTokensForUser: jest.fn().mockResolvedValue([]),
      sendPush,
    });

    const result = await controller.testPush(VALID_DTO as any, MOCK_REQ);

    expect(result).toEqual({ tokensFound: 0, successCount: 0, failureCount: 0 });
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('sendPush called with correct payload including source metadata', async () => {
    const sendPush = jest.fn().mockResolvedValue(undefined);
    const { controller } = buildController({ sendPush });

    await controller.testPush(VALID_DTO as any, MOCK_REQ);

    expect(sendPush).toHaveBeenCalledWith(VALID_DTO.userId, {
      title: VALID_DTO.title,
      body: VALID_DTO.body,
      route: VALID_DTO.route,
      metadata: { source: 'admin-test-push' },
    });
  });

  it('logger.warn is called with caller IP and userId and title', async () => {
    const { controller } = buildController();
    const warnSpy = jest.spyOn((controller as any).logger, 'warn');

    await controller.testPush(VALID_DTO as any, MOCK_REQ);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('127.0.0.1'),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(VALID_DTO.userId),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(VALID_DTO.title),
    );
  });

  it('failureCount reflects stat delta when FCM returns failures', async () => {
    const getStats = jest.fn()
      .mockReturnValueOnce({ success: 5, failure: 0, no_op: 0, window_seconds: 300, observed_at_iso: '' })
      .mockReturnValueOnce({ success: 5, failure: 2, no_op: 0, window_seconds: 300, observed_at_iso: '' });
    const { controller } = buildController({ getStats });

    const result = await controller.testPush(VALID_DTO as any, MOCK_REQ);

    expect(result.failureCount).toBe(2);
    expect(result.successCount).toBe(0);
    expect(result.tokensFound).toBe(2);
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

// ---------------------------------------------------------------------------
// AdminApiKeyGuard enforcement — metadata reflection
//
// NestJS writes @UseGuards() targets to the decorated method function under
// the '__guards__' metadata key (1-arg Reflect.getMetadata on the function).
// This block enumerates EVERY method on AdminController.prototype at runtime
// and asserts each one carries AdminApiKeyGuard.
//
// If any route is added without the decorator this test fails automatically —
// no manual list maintenance required.
// ---------------------------------------------------------------------------

describe('AdminApiKeyGuard enforcement — metadata reflection', () => {
  const GUARDS_METADATA = '__guards__';

  // Enumerate all route handler methods: every own key on the prototype that
  // is a function (excluding the constructor).
  const methods = Reflect.ownKeys(AdminController.prototype).filter(
    (k): k is string =>
      k !== 'constructor' &&
      typeof (AdminController.prototype as Record<PropertyKey, unknown>)[k] ===
        'function',
  );

  it('enumerates at least 33 methods on AdminController.prototype', () => {
    // Sanity guard: if the controller is somehow empty something is very wrong.
    expect(methods.length).toBeGreaterThanOrEqual(33);
  });

  it.each(methods)(
    'method "%s" carries @UseGuards(AdminApiKeyGuard)',
    (methodName) => {
      const fn = (
        AdminController.prototype as unknown as Record<PropertyKey, unknown>
      )[methodName] as object;
      const guards: unknown[] =
        (Reflect.getMetadata(GUARDS_METADATA, fn) as unknown[]) ?? [];

      expect(guards).toContain(AdminApiKeyGuard);
    },
  );
});

// ---------------------------------------------------------------------------
// Integration 401 — no API key header → guard rejects at HTTP layer
//
// Spins up a minimal NestJS application with all 12 AdminController deps
// stubbed as empty objects. The guard fires before any handler, so stubs are
// never invoked. Asserts that a request without x-admin-key returns 401.
// ---------------------------------------------------------------------------

describe('AdminController — integration: missing API key → 401', () => {
  let app: INestApplication;
  const ORIG_KEY = process.env.ADMIN_API_KEY;

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = 'integration-test-secret';

    const module = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        { provide: QuestionPoolService, useValue: {} },
        { provide: AdminScriptsService, useValue: {} },
        { provide: MigratePoolDifficultyService, useValue: {} },
        { provide: ThresholdConfigService, useValue: {} },
        { provide: BotMatchmakerService, useValue: {} },
        { provide: BotOnlineGameRunner, useValue: {} },
        { provide: AdminStatsService, useValue: {} },
        { provide: ErrorLogService, useValue: {} },
        { provide: SupabaseService, useValue: {} },
        { provide: AdminUserService, useValue: {} },
        { provide: PushService, useValue: {} },
        { provide: IapStatsService, useValue: {} },
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    process.env.ADMIN_API_KEY = ORIG_KEY;
    await app.close();
  });

  it('GET /api/admin/system-info without x-admin-key returns 401', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/system-info')
      .expect(401);
  });

  it('GET /api/admin/system-info with wrong x-admin-key returns 401', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/system-info')
      .set('x-admin-key', 'wrong-key')
      .expect(401);
  });

  it('GET /api/admin/system-info with correct x-admin-key is NOT blocked by the guard (200)', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/system-info')
      .set('x-admin-key', 'integration-test-secret')
      .expect(200);
  });
});

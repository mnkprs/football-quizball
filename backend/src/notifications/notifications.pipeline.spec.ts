/**
 * Integration test: Notifications pipeline (DB insert → push dispatch).
 *
 * Wires the real NotificationsService and real PushService together.
 * Only external boundaries are mocked:
 *   - firebase-admin SDK (hoisted jest.mock, same pattern as push.service.spec.ts)
 *   - SupabaseService client (per-table chain mock — see makeSupabaseMock below)
 *
 * Fire-and-forget note: notifications.service.ts calls
 *   void this.pushService.sendPush(...)
 * which means `await service.create(dto)` returns before sendPush resolves.
 * Each test that needs to assert on push behavior spies on pushService.sendPush
 * and awaits the returned promise via `spy.mock.results[0].value`.
 *
 * Supabase mock strategy: INLINE per-table chain (not factored to a shared fixture).
 * The pipeline hits two distinct tables (notifications, device_tokens) with
 * different terminal method chains per call. A per-table dispatch via
 * `from.mockImplementation(table => chainsByTable[table])` is more accurate
 * than a single shared chain and keeps the test file self-contained.
 */

// ---------------------------------------------------------------------------
// Firebase Admin SDK mock — hoisted, matches push.service.spec.ts pattern
// ---------------------------------------------------------------------------
jest.mock('firebase-admin', () => ({
  apps: [] as unknown[],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn((c: unknown) => c) },
  messaging: jest.fn(),
}));

import * as adminMock from 'firebase-admin';
import { Test } from '@nestjs/testing';
import { NotificationsService } from './notifications.service';
import { PushService } from '../push/push.service';
import { SupabaseService } from '../supabase/supabase.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { fcmSuccessResponse, fcmNetworkError } from './__fixtures__/fcm-mocks';

// ---------------------------------------------------------------------------
// Stable multicast stub — re-wired in beforeEach so clearAllMocks doesn't
// drop the mockReturnValue set on messaging (same pattern as push.service.spec.ts)
// ---------------------------------------------------------------------------
const mockSendEachForMulticast = jest.fn();

function rewireMessagingMock(): void {
  (adminMock.messaging as jest.Mock).mockReturnValue({
    sendEachForMulticast: mockSendEachForMulticast,
  });
}

// ---------------------------------------------------------------------------
// Per-table Supabase chain builder
//
// Each table gets its own fluent chain object so terminal mock values can be
// set independently. `from(table)` dispatches to the right chain.
// ---------------------------------------------------------------------------
function buildChain(overrides: Record<string, jest.Mock> = {}) {
  const chain: Record<string, jest.Mock> = {
    insert: jest.fn(),
    select: jest.fn(),
    update: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
    eq: jest.fn(),
    in: jest.fn(),
    order: jest.fn(),
    lt: jest.fn(),
    ...overrides,
  };
  Object.keys(chain).forEach((key) => chain[key].mockReturnValue(chain));
  return chain;
}

interface TableChains {
  notifications: ReturnType<typeof buildChain>;
  device_tokens: ReturnType<typeof buildChain>;
  [key: string]: ReturnType<typeof buildChain>;
}

function makeSupabaseMock(tables: TableChains) {
  const fallback = buildChain();
  return {
    client: {
      from: jest.fn().mockImplementation((table: string) => tables[table] ?? fallback),
    },
  };
}

// ---------------------------------------------------------------------------
// Test wiring helpers
// ---------------------------------------------------------------------------
interface PipelineSetup {
  notificationsService: NotificationsService;
  pushService: PushService;
  tables: TableChains;
}

async function buildPipeline(tableOverrides?: Partial<TableChains>): Promise<PipelineSetup> {
  const tables: TableChains = {
    notifications: buildChain(),
    device_tokens: buildChain(),
    ...tableOverrides,
  };

  // Default: notifications insert succeeds, device_tokens returns 2 tokens
  tables.notifications.insert.mockResolvedValue({ error: null });
  tables.device_tokens.eq.mockResolvedValue({
    data: [
      { token: 'TOK1', platform: 'ios' },
      { token: 'TOK2', platform: 'android' },
    ],
    error: null,
  });
  // delete().in() for stale token cleanup — default no-op success
  tables.device_tokens.in.mockResolvedValue({ error: null });

  const supabaseMock = makeSupabaseMock(tables);

  const module = await Test.createTestingModule({
    providers: [
      NotificationsService,
      PushService,
      { provide: SupabaseService, useValue: supabaseMock },
    ],
  }).compile();

  const notificationsService = module.get(NotificationsService);
  const pushService = module.get(PushService);

  // Bypass onModuleInit FCM setup — firebase env var not present in test env
  (pushService as unknown as { fcmReady: boolean }).fcmReady = true;

  return { notificationsService, pushService, tables };
}

// Flush the fire-and-forget push promise so counter/multicast assertions are stable
async function flushPush(pushService: PushService): Promise<void> {
  const spy = jest.spyOn(pushService, 'sendPush');
  return spy.mock.results[0]?.value as Promise<void> | undefined;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('Notifications pipeline (DB → push)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (adminMock.apps as unknown[]).length = 0;
    rewireMessagingMock();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Happy path
  // -------------------------------------------------------------------------
  it('happy path: inserts DB row and dispatches multicast with exact payload', async () => {
    const { notificationsService, pushService, tables } = await buildPipeline();
    mockSendEachForMulticast.mockResolvedValueOnce(fcmSuccessResponse(2));

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');

    const dto: CreateNotificationDto = {
      userId: 'user-abc',
      type: 'challenge_received',
      title: 'You were challenged!',
      body: 'Standard Duel — tap to accept',
      route: '/duel',
    };

    await notificationsService.create(dto);
    // Flush the fire-and-forget promise
    await (sendPushSpy.mock.results[0]?.value as Promise<void>);

    // DB insert called with correct mapping (no `read` — that is a DB default)
    expect(tables.notifications.insert).toHaveBeenCalledWith({
      user_id: 'user-abc',
      type: 'challenge_received',
      title: 'You were challenged!',
      body: 'Standard Duel — tap to accept',
      icon: null,
      route: '/duel',
      metadata: {},
    });

    // Token fetch for user
    expect(tables.device_tokens.eq).toHaveBeenCalledWith('user_id', 'user-abc');

    // Multicast called once with exact payload shape
    expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
    expect(mockSendEachForMulticast).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['TOK1', 'TOK2'],
        notification: {
          title: 'You were challenged!',
          body: 'Standard Duel — tap to accept',
        },
        data: { route: '/duel' },
        apns: {
          payload: {
            aps: {
              sound: 'default',
              contentAvailable: true,
            },
          },
        },
        android: {
          priority: 'high',
          notification: { sound: 'default' },
        },
      }),
    );

    // Success counter reflects both tokens
    expect(pushService.getStats().success).toBe(2);
  });

  // -------------------------------------------------------------------------
  // 2. skipPush respected
  // -------------------------------------------------------------------------
  it('skipPush: writes DB row but never calls sendEachForMulticast', async () => {
    const { notificationsService, pushService, tables } = await buildPipeline();

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');

    await notificationsService.create({
      userId: 'user-xyz',
      type: 'achievement_unlocked',
      title: 'Achievement!',
      body: 'You levelled up',
      skipPush: true,
    });

    // DB row was still written
    expect(tables.notifications.insert).toHaveBeenCalled();
    // sendPush never invoked
    expect(sendPushSpy).not.toHaveBeenCalled();
    // FCM never touched
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 3. No tokens — push call skipped entirely
  // -------------------------------------------------------------------------
  it('no tokens: sendEachForMulticast not called, no_op counter unchanged', async () => {
    const tables: TableChains = {
      notifications: buildChain(),
      device_tokens: buildChain(),
    };
    tables.notifications.insert.mockResolvedValue({ error: null });
    // Empty token list
    tables.device_tokens.eq.mockResolvedValue({ data: [], error: null });

    const supabaseMock = makeSupabaseMock(tables);
    const module = await Test.createTestingModule({
      providers: [
        NotificationsService,
        PushService,
        { provide: SupabaseService, useValue: supabaseMock },
      ],
    }).compile();

    const notificationsService = module.get(NotificationsService);
    const pushService = module.get(PushService);
    (pushService as unknown as { fcmReady: boolean }).fcmReady = true;

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');

    await notificationsService.create({
      userId: 'user-notokens',
      type: 'test',
      title: 'T',
      body: 'B',
    });
    await (sendPushSpy.mock.results[0]?.value as Promise<void> | undefined);

    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
    // no_op is only incremented when fcmReady===false (push.service.ts:215-217)
    // With zero tokens the early return at line 221 triggers — no_op stays 0
    expect(pushService.getStats().no_op).toBe(0);
    expect(pushService.getStats().success).toBe(0);
    expect(pushService.getStats().failure).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 4. Batch-level throw — entire batch counted as failed, caller not thrown
  // -------------------------------------------------------------------------
  it('batch throw: failure counter equals token count, create() does not rethrow', async () => {
    const { notificationsService, pushService } = await buildPipeline();
    mockSendEachForMulticast.mockRejectedValueOnce(fcmNetworkError());

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');
    const warnSpy = jest.spyOn((pushService as any).logger, 'warn').mockImplementation(() => {});

    // create() must not throw — push is fire-and-forget, fail-open
    await expect(
      notificationsService.create({
        userId: 'user-fail',
        type: 'duel_result',
        title: 'Duel ended',
        body: 'You lost',
      }),
    ).resolves.toBeUndefined();

    // Flush the push promise
    await (sendPushSpy.mock.results[0]?.value as Promise<void>);

    // Both tokens (TOK1 + TOK2) counted as failed per push.service.ts:302-303
    expect(pushService.getStats().failure).toBe(2);
    expect(pushService.getStats().success).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('sendPush failed'));
  });

  // -------------------------------------------------------------------------
  // 5. DB insert failure suppresses push
  // -------------------------------------------------------------------------
  it('DB insert failure: sendEachForMulticast never called', async () => {
    const tables: TableChains = {
      notifications: buildChain(),
      device_tokens: buildChain(),
    };
    tables.notifications.insert.mockResolvedValue({
      error: { message: 'unique violation' },
    });
    tables.device_tokens.eq.mockResolvedValue({
      data: [{ token: 'TOK1', platform: 'ios' }],
      error: null,
    });

    const supabaseMock = makeSupabaseMock(tables);
    const module = await Test.createTestingModule({
      providers: [
        NotificationsService,
        PushService,
        { provide: SupabaseService, useValue: supabaseMock },
      ],
    }).compile();

    const notificationsService = module.get(NotificationsService);
    const pushService = module.get(PushService);
    (pushService as unknown as { fcmReady: boolean }).fcmReady = true;

    // Suppress the expected error log (DB write failed)
    jest.spyOn((notificationsService as any).logger, 'error').mockImplementation(() => {});

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');

    await notificationsService.create({
      userId: 'user-dberror',
      type: 'test',
      title: 'T',
      body: 'B',
    });

    // sendPush never called — two-layer sync invariant enforced by notifications.service.ts:42-47
    expect(sendPushSpy).not.toHaveBeenCalled();
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 6. Metadata route propagates into FCM data.route
  // -------------------------------------------------------------------------
  it('route propagation: data.route in multicast matches dto.route exactly', async () => {
    const { notificationsService, pushService } = await buildPipeline();
    mockSendEachForMulticast.mockResolvedValueOnce(fcmSuccessResponse(2));

    const sendPushSpy = jest.spyOn(pushService, 'sendPush');

    await notificationsService.create({
      userId: 'user-route',
      type: 'profile_update',
      title: 'Profile updated',
      body: 'Check your profile',
      route: '/profile/abc',
    });
    await (sendPushSpy.mock.results[0]?.value as Promise<void>);

    expect(mockSendEachForMulticast).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ route: '/profile/abc' }),
      }),
    );
  });
});

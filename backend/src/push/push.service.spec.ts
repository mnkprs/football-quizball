/**
 * PushService unit tests.
 *
 * Firebase Admin SDK is mocked at module level so no real credentials are
 * needed. SupabaseService is instantiated as a minimal stub with only the
 * methods exercised by PushService.
 *
 * Rolling-window counter: single 5-minute window (300 s). Window expiry is
 * tested with jest.useFakeTimers() + jest.setSystemTime() — no setInterval
 * involved, so teardown is clean.
 *
 * Chain mock note: getTokensForUser calls .from().select().eq() — the
 * terminal resolved call is .eq(), not .select(). Tests wire
 * chain.eq.mockResolvedValueOnce for token lookups.
 */

import { PushService, PushStatsSnapshot } from './push.service';

// ---------------------------------------------------------------------------
// Firebase Admin SDK mock
//
// jest.mock is hoisted above all imports and variable declarations, so the
// factory must be self-contained. We share the sendEachForMulticast handle
// through a module-scoped object populated after the mock is set up.
// ---------------------------------------------------------------------------
jest.mock('firebase-admin', () => ({
  apps: [] as unknown[],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn((c: unknown) => c) },
  messaging: jest.fn(),
}));

import * as adminMock from 'firebase-admin';

// A single stable sendEachForMulticast stub. Re-wired via beforeEach so that
// jest.clearAllMocks() does not drop the mockReturnValue set on messaging.
const mockSendEachForMulticast = jest.fn();

function rewireMessagingMock(): void {
  (adminMock.messaging as jest.Mock).mockReturnValue({
    sendEachForMulticast: mockSendEachForMulticast,
  });
}

// ---------------------------------------------------------------------------
// Supabase chain mock helpers (mirrors notifications.service.spec.ts pattern)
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
    ...overrides,
  };
  // All methods return the chain itself for fluent chaining.
  // Terminal calls are overridden per-test via mockResolvedValueOnce.
  Object.keys(chain).forEach((key) => chain[key].mockReturnValue(chain));
  return chain;
}

function buildMockSupabase(chain: ReturnType<typeof buildChain>) {
  return {
    client: {
      from: jest.fn().mockReturnValue(chain),
    },
  };
}

// ---------------------------------------------------------------------------
// Helper: create a PushService with fcmReady=true (simulates successful init)
// ---------------------------------------------------------------------------
function makeService(chain: ReturnType<typeof buildChain>): PushService {
  const svc = new PushService(buildMockSupabase(chain) as any);
  (svc as any).fcmReady = true;
  return svc;
}

// ---------------------------------------------------------------------------
// Part A — per-send success/failure log
// ---------------------------------------------------------------------------
describe('PushService — per-send log (Part A)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (adminMock.apps as unknown[]).length = 0;
    rewireMessagingMock();
  });

  it('logs successCount and failureCount after sendEachForMulticast', async () => {
    const chain = buildChain();
    // getTokensForUser: from().select().eq() — terminal call is eq
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'tok-1', platform: 'ios' }],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    const svc = makeService(chain);
    const logSpy = jest
      .spyOn((svc as any).logger, 'log')
      .mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringMatching(/successCount.*1|1.*successCount/),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringMatching(/failureCount.*0|0.*failureCount/),
    );
  });
});

// ---------------------------------------------------------------------------
// Part B + C — rolling-window counter
// ---------------------------------------------------------------------------
describe('PushService — rolling-window counter (Part B)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (adminMock.apps as unknown[]).length = 0;
    rewireMessagingMock();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // 1. success path increments success counter
  // -------------------------------------------------------------------------
  it('increments success counter for each successful FCM response entry', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [
        { token: 'tok-1', platform: 'ios' },
        { token: 'tok-2', platform: 'android' },
      ],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });

    const svc = makeService(chain);
    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    const snapshot = svc.getStats();
    expect(snapshot.success).toBe(2);
    expect(snapshot.failure).toBe(0);
    expect(snapshot.no_op).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 2a. failure path — per-entry failure increments failure counter
  // -------------------------------------------------------------------------
  it('increments failure counter for each failing FCM response entry', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [
        { token: 'tok-1', platform: 'ios' },
        { token: 'tok-2', platform: 'android' },
      ],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 1,
      failureCount: 1,
      responses: [
        { success: true },
        { success: false, error: { code: 'messaging/unknown-error' } },
      ],
    });

    const svc = makeService(chain);
    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    const snapshot = svc.getStats();
    expect(snapshot.success).toBe(1);
    expect(snapshot.failure).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 2b. failure path — catch block (entire batch throws) increments failure
  //     by tokens.length (all tokens in the batch are considered failed).
  // -------------------------------------------------------------------------
  it('increments failure counter by tokens.length when sendEachForMulticast throws', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [
        { token: 'tok-1', platform: 'ios' },
        { token: 'tok-2', platform: 'android' },
      ],
      error: null,
    });
    mockSendEachForMulticast.mockRejectedValueOnce(new Error('network error'));

    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    const snapshot = svc.getStats();
    expect(snapshot.failure).toBe(2); // 2 tokens × 1 batch-level error
    expect(snapshot.success).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 3. no_op path — fcmReady=false increments no_op counter
  // -------------------------------------------------------------------------
  it('increments no_op counter when fcmReady is false', async () => {
    const chain = buildChain();
    // Do NOT set fcmReady — it defaults to false
    const svc = new PushService(buildMockSupabase(chain) as any);

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    const snapshot = svc.getStats();
    expect(snapshot.no_op).toBe(1);
    expect(snapshot.success).toBe(0);
    expect(snapshot.failure).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 4. window expiry — counter resets after 5-minute window lapses
  // -------------------------------------------------------------------------
  it('resets counter after the 5-minute window expires', async () => {
    const chain = buildChain();
    // Two sequential eq calls (one per sendPush call)
    chain.eq
      .mockResolvedValueOnce({
        data: [{ token: 'tok-1', platform: 'ios' }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ token: 'tok-2', platform: 'ios' }],
        error: null,
      });
    mockSendEachForMulticast
      .mockResolvedValueOnce({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      })
      .mockResolvedValueOnce({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

    const svc = makeService(chain);

    // First push within window → success=1
    await svc.sendPush('user-1', { title: 'T', body: 'B' });
    expect(svc.getStats().success).toBe(1);

    // Advance past the 5-minute window (300 001 ms)
    jest.advanceTimersByTime(300_001);

    // Second push — window has expired, counter resets before incrementing
    await svc.sendPush('user-1', { title: 'T', body: 'B' });
    expect(svc.getStats().success).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 5. getStats returns correct snapshot shape with observed_at_iso
  // -------------------------------------------------------------------------
  it('getStats returns a snapshot with the correct shape', () => {
    const chain = buildChain();
    const svc = makeService(chain);

    const snapshot = svc.getStats();

    expect(snapshot).toMatchObject<Partial<PushStatsSnapshot>>({
      window_seconds: 300,
      success: 0,
      failure: 0,
      no_op: 0,
    });
    expect(typeof snapshot.observed_at_iso).toBe('string');
    // Must be a valid ISO 8601 timestamp
    expect(new Date(snapshot.observed_at_iso).toISOString()).toBe(
      snapshot.observed_at_iso,
    );
  });

  // -------------------------------------------------------------------------
  // accumulation across multiple sends within the same window
  // -------------------------------------------------------------------------
  it('accumulates counts across multiple sends within the same window', async () => {
    const chain = buildChain();
    chain.eq
      .mockResolvedValueOnce({
        data: [{ token: 't1', platform: 'ios' }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ token: 't2', platform: 'android' }],
        error: null,
      });
    mockSendEachForMulticast
      .mockResolvedValueOnce({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      })
      .mockResolvedValueOnce({
        successCount: 0,
        failureCount: 1,
        responses: [
          { success: false, error: { code: 'messaging/unknown-error' } },
        ],
      });

    const svc = makeService(chain);
    await svc.sendPush('user-a', { title: 'T', body: 'B' });
    await svc.sendPush('user-b', { title: 'T', body: 'B' });

    const snapshot = svc.getStats();
    expect(snapshot.success).toBe(1);
    expect(snapshot.failure).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// onModuleInit — guard existing behavior
// ---------------------------------------------------------------------------
describe('PushService — onModuleInit', () => {
  const ORIG_ENV = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  beforeEach(() => {
    jest.clearAllMocks();
    (adminMock.apps as unknown[]).length = 0;
    rewireMessagingMock();
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  });

  afterEach(() => {
    if (ORIG_ENV !== undefined) {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = ORIG_ENV;
    } else {
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    }
  });

  it('sets fcmReady=true when admin.apps already has an entry', () => {
    (adminMock.apps as unknown[]).push({});
    const chain = buildChain();
    const svc = new PushService(buildMockSupabase(chain) as any);
    svc.onModuleInit();
    expect((svc as any).fcmReady).toBe(true);
  });

  it('logs error and leaves fcmReady=false when env var is missing', () => {
    const chain = buildChain();
    const svc = new PushService(buildMockSupabase(chain) as any);
    const logSpy = jest
      .spyOn((svc as any).logger, 'error')
      .mockImplementation(() => {});
    svc.onModuleInit();
    expect((svc as any).fcmReady).toBe(false);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('FIREBASE_SERVICE_ACCOUNT_JSON not set'),
    );
  });

  it('initializes SDK and sets fcmReady=true with valid JSON', () => {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
      type: 'service_account',
    });
    const chain = buildChain();
    const svc = new PushService(buildMockSupabase(chain) as any);
    svc.onModuleInit();
    expect((svc as any).fcmReady).toBe(true);
    expect(adminMock.initializeApp).toHaveBeenCalled();
  });

  it('logs error and leaves fcmReady=false when JSON is invalid', () => {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = 'not-valid-json{{{';
    const chain = buildChain();
    const svc = new PushService(buildMockSupabase(chain) as any);
    const logSpy = jest
      .spyOn((svc as any).logger, 'error')
      .mockImplementation(() => {});
    svc.onModuleInit();
    expect((svc as any).fcmReady).toBe(false);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON'),
    );
  });
});

// ---------------------------------------------------------------------------
// Token management — guard existing behavior
// ---------------------------------------------------------------------------
describe('PushService — token management', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    rewireMessagingMock();
  });

  it('upserts token on registerToken', async () => {
    const chain = buildChain();
    chain.upsert.mockResolvedValueOnce({ error: null });
    const svc = makeService(chain);

    await svc.registerToken('user-1', 'fcm-token', 'android');

    expect(chain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-1',
        token: 'fcm-token',
        platform: 'android',
      }),
      expect.objectContaining({ onConflict: 'token' }),
    );
  });

  it('re-register of same token uses onConflict to avoid duplicate row', async () => {
    // Arrange — simulate a device re-registering its already-stored token
    // (same device logs out and back in, or app restarts and calls registerToken again).
    // The implementation uses .upsert({ onConflict: 'token' }) which treats the token
    // column as the unique key and updates the existing row rather than inserting a new one.
    const chain = buildChain();
    chain.upsert
      .mockResolvedValueOnce({ error: null }) // first registration
      .mockResolvedValueOnce({ error: null }); // second registration (re-register)
    const svc = makeService(chain);

    // Act — register the same token twice (re-register scenario)
    await svc.registerToken('user-1', 'fcm-token', 'ios');
    await svc.registerToken('user-1', 'fcm-token', 'ios');

    // Assert — upsert called twice, both times with onConflict: 'token' to prevent duplicates
    expect(chain.upsert).toHaveBeenCalledTimes(2);
    expect(chain.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ user_id: 'user-1', token: 'fcm-token' }),
      expect.objectContaining({ onConflict: 'token' }),
    );
    expect(chain.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ user_id: 'user-1', token: 'fcm-token' }),
      expect.objectContaining({ onConflict: 'token' }),
    );
  });

  it('throws when registerToken DB call fails', async () => {
    const chain = buildChain();
    chain.upsert.mockResolvedValueOnce({ error: { message: 'constraint' } });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'error').mockImplementation(() => {});

    await expect(
      svc.registerToken('user-1', 'tok', 'ios'),
    ).rejects.toBeTruthy();
  });

  it('deletes token on unregisterToken', async () => {
    const chain = buildChain();
    // unregisterToken: from().delete().eq('user_id').eq('token') — terminal is second eq
    chain.eq.mockReturnValueOnce(chain).mockResolvedValueOnce({ error: null });
    const svc = makeService(chain);

    await svc.unregisterToken('user-1', 'fcm-token');

    expect(chain.delete).toHaveBeenCalled();
  });

  it('returns empty array when getTokensForUser DB errors', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: null,
      error: { message: 'db fail' },
    });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'error').mockImplementation(() => {});

    const result = await svc.getTokensForUser('user-1');

    expect(result).toEqual([]);
  });

  it('returns token list from getTokensForUser', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'tok-1', platform: 'ios' }],
      error: null,
    });
    const svc = makeService(chain);

    const result = await svc.getTokensForUser('user-1');

    expect(result).toEqual([{ token: 'tok-1', platform: 'ios' }]);
  });
});

// ---------------------------------------------------------------------------
// sendPush — additional edge cases
// ---------------------------------------------------------------------------
describe('PushService — sendPush edge cases', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    rewireMessagingMock();
  });

  it('returns silently when tokens list is empty (no FCM call)', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({ data: [], error: null });
    const svc = makeService(chain);

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  it('does not rethrow when sendEachForMulticast throws (fail-open)', async () => {
    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'tok-1', platform: 'ios' }],
      error: null,
    });
    mockSendEachForMulticast.mockRejectedValueOnce(new Error('firebase down'));
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    // Must not throw
    await expect(
      svc.sendPush('user-1', { title: 'T', body: 'B' }),
    ).resolves.toBeUndefined();
  });

  it('cleans up stale tokens when Firebase returns token-not-registered error', async () => {
    // Explicitly reset the FCM mock to clear any queued values from prior tests.
    mockSendEachForMulticast.mockReset();
    rewireMessagingMock();

    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'stale-tok', platform: 'ios' }],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 0,
      failureCount: 1,
      responses: [
        {
          success: false,
          error: { code: 'messaging/registration-token-not-registered' },
        },
      ],
    });
    chain.in.mockResolvedValueOnce({ error: null });
    const svc = makeService(chain);
    const warnSpy = jest
      .spyOn((svc as any).logger, 'warn')
      .mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('cleaning up'),
    );
    expect(chain.in).toHaveBeenCalledWith('token', ['stale-tok']);
  });

  // -------------------------------------------------------------------------
  // Mixed batch: only invalid-error tokens are cleaned up
  // -------------------------------------------------------------------------
  it('deletes only the invalid token in a mixed-result batch', async () => {
    mockSendEachForMulticast.mockReset();
    rewireMessagingMock();

    const chain = buildChain();
    // 4 tokens: 2 success, 1 invalid-token-not-registered, 1 unknown-error
    chain.eq.mockResolvedValueOnce({
      data: [
        { token: 'tok-ok-1', platform: 'ios' },
        { token: 'tok-ok-2', platform: 'android' },
        { token: 'tok-invalid', platform: 'ios' },
        { token: 'tok-other-err', platform: 'android' },
      ],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 2,
      failureCount: 2,
      responses: [
        { success: true },
        { success: true },
        {
          success: false,
          error: { code: 'messaging/registration-token-not-registered' },
        },
        { success: false, error: { code: 'messaging/server-unavailable' } },
      ],
    });
    chain.in.mockResolvedValueOnce({ error: null });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});
    jest.spyOn((svc as any).logger, 'log').mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    // Only tok-invalid is stale — tok-other-err keeps a non-invalid error code
    expect(chain.in).toHaveBeenCalledWith('token', ['tok-invalid']);
  });

  // -------------------------------------------------------------------------
  // All-success batch: no DELETE call to supabase
  // -------------------------------------------------------------------------
  it('does not call delete when all tokens succeed', async () => {
    mockSendEachForMulticast.mockReset();
    rewireMessagingMock();

    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [
        { token: 'tok-a', platform: 'ios' },
        { token: 'tok-b', platform: 'android' },
      ],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'log').mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    // failureCount === 0 → cleanup branch skipped entirely
    expect(chain.in).not.toHaveBeenCalled();
    expect(chain.delete).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // messaging/invalid-argument is treated as stale and cleaned up
  // -------------------------------------------------------------------------
  it('cleans up token when Firebase returns messaging/invalid-argument', async () => {
    mockSendEachForMulticast.mockReset();
    rewireMessagingMock();

    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'bad-arg-tok', platform: 'android' }],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 0,
      failureCount: 1,
      responses: [
        { success: false, error: { code: 'messaging/invalid-argument' } },
      ],
    });
    chain.in.mockResolvedValueOnce({ error: null });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'T', body: 'B' });

    expect(chain.in).toHaveBeenCalledWith('token', ['bad-arg-tok']);
  });

  // -------------------------------------------------------------------------
  // APNs + Android payload assembly
  // -------------------------------------------------------------------------
  it('assembles correct APNs contentAvailable, sound, and Android high priority', async () => {
    mockSendEachForMulticast.mockReset();
    rewireMessagingMock();

    const chain = buildChain();
    chain.eq.mockResolvedValueOnce({
      data: [{ token: 'tok-1', platform: 'ios' }],
      error: null,
    });
    mockSendEachForMulticast.mockResolvedValueOnce({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });
    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'log').mockImplementation(() => {});

    await svc.sendPush('user-1', { title: 'Hello', body: 'World' });

    const sentMessage = mockSendEachForMulticast.mock.calls[0][0];
    expect(sentMessage.apns.payload.aps.contentAvailable).toBe(true);
    expect(sentMessage.apns.payload.aps.sound).toBe('default');
    expect(sentMessage.android.priority).toBe('high');
  });
});

// ---------------------------------------------------------------------------
// onModuleInit — no double-init when admin.apps already has an entry
// ---------------------------------------------------------------------------
describe('PushService — onModuleInit no double-init', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (adminMock.apps as unknown[]).length = 0;
    rewireMessagingMock();
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  });

  afterEach(() => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  });

  it('does not call initializeApp when admin.apps is already populated', () => {
    // Simulate a cluster worker where Firebase was already initialized
    (adminMock.apps as unknown[]).push({});
    const chain = buildChain();
    const svc = new PushService(buildMockSupabase(chain) as any);
    svc.onModuleInit();

    expect((svc as any).fcmReady).toBe(true);
    expect(adminMock.initializeApp).not.toHaveBeenCalled();
  });
});

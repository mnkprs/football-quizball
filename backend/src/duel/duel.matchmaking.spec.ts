import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { DuelService, RESERVATION_WINDOW_MS } from './duel.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { LogoQuizService } from '../logo-quiz/logo-quiz.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { RedisService } from '../redis/redis.service';
import { PowersService } from '../powers/powers.service';
import { FeatureFlagsService } from '../config/feature-flags.service';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { DuelGameRow } from './duel.types';
import { makeChainable } from '../../test/helpers/supabase-chain.mock';

/**
 * Focused tests for DuelService matchmaking — joinQueue, timer helpers, and
 * the cron sweep. Disjoint from:
 *   • duel.reservation.spec.ts  (acceptGame, forfeitOnReservationTimeout,
 *                                applyForfeitPenalty, abandonGame, S0b cross-mode)
 *   • duel.service.spec.ts      (finalizeDuelGame pipeline)
 *   • duel.controller.spec.ts   (guards, delegation)
 */

// ── Minimal DuelGameRow fixture ───────────────────────────────────────────────

function makeRow(overrides: Partial<DuelGameRow> = {}): DuelGameRow {
  return {
    id: 'g1',
    invite_code: null,
    host_id: 'host',
    guest_id: null,
    status: 'waiting',
    questions: [],
    current_question_index: 0,
    current_question_answered_by: null,
    host_ready: false,
    guest_ready: false,
    scores: { host: 0, guest: 0 },
    question_results: [],
    pool_question_ids: ['q1', 'q2', 'q3'],
    question_started_at: null,
    game_type: 'standard',
    reserved_at: null,
    host_accepted_at: null,
    guest_accepted_at: null,
    abandoned_by: null,
    host_elo_before: null,
    host_elo_after: null,
    guest_elo_before: null,
    guest_elo_after: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

// ── Shared mock factory ───────────────────────────────────────────────────────

function buildMocks() {
  const defaultChain = makeChainable({ data: null, error: null });
  const supabase: any = {
    client: defaultChain,
    getProfile: jest
      .fn()
      .mockResolvedValue({ id: 'host', username: 'host', elo: 1000 }),
    updateElo: jest.fn().mockResolvedValue(undefined),
    insertEloHistory: jest.fn().mockResolvedValue(undefined),
    consumeDuelTrial: jest.fn().mockResolvedValue(0),
    recordDuelNoShow: jest.fn().mockResolvedValue(null),
    getSeenQuestionIds: jest.fn().mockResolvedValue([]),
  };
  const questionPool: any = {
    drawForDuel: jest.fn().mockResolvedValue([
      {
        id: 'q1',
        question_text: 'Q1',
        correct_answer: 'A',
        explanation: '',
        category: 'GENERAL',
        difficulty: 'medium',
        analytics_tags: {},
      },
      {
        id: 'q2',
        question_text: 'Q2',
        correct_answer: 'B',
        explanation: '',
        category: 'GENERAL',
        difficulty: 'medium',
        analytics_tags: {},
      },
    ]),
    recordBoardHistory: jest.fn().mockResolvedValue(undefined),
    returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
  };
  const notifications: any = { create: jest.fn().mockResolvedValue(undefined) };
  const redis: any = {
    // joinQueue uses its own fenced lock on the raw client (SET NX + Lua
    // compare-and-del); the cron sweep uses the shared token helpers. The
    // legacy pair stays only until its last callers are deleted.
    acquireLock: jest.fn().mockResolvedValue(true),
    releaseLock: jest.fn().mockResolvedValue(undefined),
    acquireLockToken: jest.fn().mockResolvedValue('test-token'),
    releaseLockToken: jest.fn().mockResolvedValue(true),
    client: {
      set: jest.fn().mockResolvedValue('OK'),
      eval: jest.fn().mockResolvedValue(1),
    },
  };
  const logoQuiz: any = {
    getFreePoolCutoff: jest.fn().mockResolvedValue(null),
    drawLogosForTeamMode: jest.fn().mockResolvedValue([]),
  };
  return { supabase, questionPool, notifications, redis, logoQuiz };
}

async function buildService(
  mocks: ReturnType<typeof buildMocks>,
): Promise<DuelService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: mocks.supabase },
      { provide: QuestionPoolService, useValue: mocks.questionPool },
      { provide: AnswerValidator, useValue: {} },
      { provide: LogoQuizService, useValue: mocks.logoQuiz },
      { provide: AchievementsService, useValue: {} },
      { provide: NotificationsService, useValue: mocks.notifications },
      { provide: XpService, useValue: {} },
      { provide: RedisService, useValue: mocks.redis },
      {
        provide: PowersService,
        useValue: {
          consumeForDuel: jest.fn().mockResolvedValue(2),
          refundCharge: jest.fn().mockResolvedValue(3),
          takeAnswerPowers: jest.fn().mockResolvedValue(null),
          markAnswerPower: jest.fn().mockResolvedValue(undefined),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: FeatureFlagsService,
        useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
      },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
      },
    ],
  }).compile();
  const service = module.get<DuelService>(DuelService);
  // Stub private helper to avoid extra supabase chain plumbing in every test
  (service as any).getUsername = jest.fn().mockResolvedValue('user');
  return service;
}

// ─────────────────────────────────────────────────────────────────────────────
// DuelService.joinQueue
// ─────────────────────────────────────────────────────────────────────────────

describe('DuelService.joinQueue', () => {
  let service: DuelService;
  let mocks: ReturnType<typeof buildMocks>;

  beforeEach(async () => {
    mocks = buildMocks();
    service = await buildService(mocks);
  });

  it('returns existing active row when user already has a matching queue entry (singleton guard)', async () => {
    // Singleton check (.or host/guest .in waiting/reserved/active .single()) returns a row
    const existingRow = makeRow({
      id: 'existing',
      host_id: 'u1',
      status: 'waiting',
      invite_code: null,
      game_type: 'standard',
    });
    const singletonChain = makeChainable({ data: existingRow, error: null });
    mocks.supabase.client.from = jest.fn().mockReturnValue(singletonChain);

    const result = await service.joinQueue('u1', { gameType: 'standard' });

    expect(result.id).toBe('existing');
    expect(result.status).toBe('waiting');
    // Should not proceed to lock/insert — only one from() call needed
    expect(mocks.supabase.client.from).toHaveBeenCalledTimes(1);
    expect(mocks.redis.client.set).not.toHaveBeenCalled();

    // S0b predicate shape: .or(host/guest) .in(['waiting','reserved','active'])
    expect(singletonChain.or).toHaveBeenCalledWith(
      expect.stringContaining('guest_id.eq.u1'),
    );
    expect(singletonChain.in).toHaveBeenCalledWith('status', [
      'waiting',
      'reserved',
      'active',
    ]);
  });

  it('skips invite-code waiting rows and proceeds to queue (allows coexistence)', async () => {
    // Row IS invite-code waiting — should be skipped by the singleton guard
    const inviteWaiting = makeRow({
      id: 'invite1',
      host_id: 'u1',
      status: 'waiting',
      invite_code: 'ABC123',
      guest_id: null,
      game_type: 'standard',
    });
    // Candidates query returns empty, then insert creates a new queue row
    const newQueueRow = makeRow({
      id: 'new-queue',
      host_id: 'u1',
      status: 'waiting',
      invite_code: null,
    });

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1)
        return makeChainable({ data: inviteWaiting, error: null }); // singleton
      if (callCount === 2) return makeChainable({ data: [], error: null }); // candidates
      return makeChainable({ data: newQueueRow, error: null }); // insert
    });

    const result = await service.joinQueue('u1', { gameType: 'standard' });

    // Got past singleton and created own waiting row
    expect(result.id).toBe('new-queue');
    expect(result.status).toBe('waiting');
    expect(mocks.redis.client.set).toHaveBeenCalled();
  });

  it('creates a new waiting row with non-empty pool_question_ids when queue is empty', async () => {
    const insertedRow = makeRow({
      id: 'new-q',
      host_id: 'u1',
      status: 'waiting',
      invite_code: null,
      pool_question_ids: ['q1', 'q2'],
    });

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton: no existing
      if (callCount === 2) return makeChainable({ data: [], error: null }); // candidates: empty
      return makeChainable({ data: insertedRow, error: null }); // insert
    });

    const result = await service.joinQueue('u1', { gameType: 'standard' });

    // Verify insert was called and the inserted row had pool_question_ids
    expect(result.status).toBe('waiting');
    // The third from() call is the insert — check it carried question ids
    const insertChain = mocks.supabase.client.from.mock.results[2].value;
    const insertPayload = insertChain.insert.mock.calls[0][0];
    expect(insertPayload.pool_question_ids).toBeDefined();
    expect(Array.isArray(insertPayload.pool_question_ids)).toBe(true);
    expect(insertPayload.pool_question_ids.length).toBeGreaterThan(0);
    expect(insertPayload.invite_code).toBeNull();
    expect(insertPayload.status).toBe('waiting');
  });

  it('transitions waiting → reserved and schedules timer when open candidate found', async () => {
    const candidateRow = makeRow({
      id: 'cand1',
      host_id: 'host',
      status: 'waiting',
      invite_code: null,
      pool_question_ids: ['q1', 'q2'],
    });
    const reservedRow = makeRow({
      id: 'cand1',
      host_id: 'host',
      guest_id: 'guest',
      status: 'reserved',
      reserved_at: new Date().toISOString(),
      host_accepted_at: null,
      guest_accepted_at: null,
    });

    const schedSpy = jest
      .spyOn(service as any, 'scheduleReservationTimeout')
      .mockImplementation(() => undefined);
    const pushSpy = jest
      .spyOn(service as any, 'sendReservationPush')
      .mockResolvedValue(undefined);

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton: none
      if (callCount === 2)
        return makeChainable({ data: [candidateRow], error: null }); // candidates
      return makeChainable({ data: reservedRow, error: null }); // CAS update
    });

    const result = await service.joinQueue('guest', { gameType: 'standard' });

    // Status flipped to reserved
    expect(result.status).toBe('reserved');

    // CAS update stamped the right fields
    const casChain = mocks.supabase.client.from.mock.results[2].value;
    const casPayload = casChain.update.mock.calls[0][0];
    expect(casPayload.status).toBe('reserved');
    expect(casPayload.guest_id).toBe('guest');
    expect(casPayload.reserved_at).toBeTruthy();
    expect(casPayload.host_accepted_at).toBeNull();
    expect(casPayload.guest_accepted_at).toBeNull();

    // CAS precondition guards: only update when status=waiting AND guest_id IS NULL
    expect(casChain.eq).toHaveBeenCalledWith('status', 'waiting');
    expect(casChain.is).toHaveBeenCalledWith('guest_id', null);

    // Reservation timer scheduled and push fired
    expect(schedSpy).toHaveBeenCalledWith('cand1');
    expect(pushSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'cand1' }),
    );
  });

  it('falls through and creates own waiting row when CAS race is lost', async () => {
    // After a CAS race loss (update returns null/error at call 3), the code falls
    // straight through to drawQuestionsForType + insert — no second candidates query.
    const candidateRow = makeRow({
      id: 'cand1',
      host_id: 'host',
      status: 'waiting',
      invite_code: null,
    });
    const newWaitingRow = makeRow({
      id: 'fallback',
      host_id: 'guest',
      status: 'waiting',
      invite_code: null,
      questions: [
        {
          id: 'q1',
          question_text: 'Q',
          correct_answer: 'A',
          explanation: '',
          category: 'X',
          difficulty: 'medium',
          analytics_tags: {},
        } as any,
      ],
      pool_question_ids: ['q1'],
    });

    const schedSpy = jest
      .spyOn(service as any, 'scheduleReservationTimeout')
      .mockImplementation(() => undefined);
    const pushSpy = jest
      .spyOn(service as any, 'sendReservationPush')
      .mockResolvedValue(undefined);

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton: none
      if (callCount === 2)
        return makeChainable({ data: [candidateRow], error: null }); // candidates: found
      if (callCount === 3)
        return makeChainable({ data: null, error: { message: 'conflict' } }); // CAS update: race lost
      // callCount === 4: insert fallback row (falls through to create own waiting row)
      return makeChainable({ data: newWaitingRow, error: null });
    });

    const result = await service.joinQueue('guest', { gameType: 'standard' });

    expect(result.id).toBe('fallback');
    expect(result.status).toBe('waiting');

    // CAS race lost — timer and push must NOT have fired
    expect(schedSpy).not.toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();

    // Fallback path must be an insert, not another update
    const call4 = mocks.supabase.client.from.mock.results[3].value;
    expect(call4.insert).toHaveBeenCalled();
  });

  it('throws BadRequestException when question pool is empty', async () => {
    mocks.questionPool.drawForDuel.mockResolvedValue([]);

    // Reset from() mock for a fresh call sequence each time:
    // call 1 = singleton (no existing row), call 2 = candidates (empty)
    const setupFromMock = () => {
      let callCount = 0;
      mocks.supabase.client.from = jest.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton
        return makeChainable({ data: [], error: null }); // candidates: empty
      });
    };

    setupFromMock();
    await expect(
      service.joinQueue('u1', { gameType: 'standard' }),
    ).rejects.toThrow(BadRequestException);

    setupFromMock();
    await expect(
      service.joinQueue('u1', { gameType: 'standard' }),
    ).rejects.toThrow('Question pool is empty');
  });

  it('draws the deck BEFORE acquiring the lock (W0.3 — lock covers only scan + insert)', async () => {
    const insertedRow = makeRow({
      id: 'new-q',
      host_id: 'u1',
      status: 'waiting',
      invite_code: null,
    });

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton
      if (callCount === 2) return makeChainable({ data: [], error: null }); // candidates
      return makeChainable({ data: insertedRow, error: null }); // insert
    });

    await service.joinQueue('u1', { gameType: 'standard' });

    expect(mocks.questionPool.drawForDuel).toHaveBeenCalled();
    expect(mocks.redis.client.set).toHaveBeenCalled();
    // The slow draw must complete before the lock is ever taken.
    expect(mocks.questionPool.drawForDuel.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.redis.client.set.mock.invocationCallOrder[0],
    );
  });

  it('returns the pre-drawn deck to the pool when claiming an existing waiting game as guest', async () => {
    const candidateRow = makeRow({
      id: 'cand1',
      host_id: 'host',
      status: 'waiting',
      invite_code: null,
      pool_question_ids: ['h1', 'h2'],
    });
    const reservedRow = makeRow({
      id: 'cand1',
      host_id: 'host',
      guest_id: 'guest',
      status: 'reserved',
      reserved_at: new Date().toISOString(),
    });

    jest
      .spyOn(service as any, 'scheduleReservationTimeout')
      .mockImplementation(() => undefined);
    jest
      .spyOn(service as any, 'sendReservationPush')
      .mockResolvedValue(undefined);

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton
      if (callCount === 2)
        return makeChainable({ data: [candidateRow], error: null }); // candidates
      return makeChainable({ data: reservedRow, error: null }); // CAS update
    });

    await service.joinQueue('guest', { gameType: 'standard' });

    // The deck drawn before the lock is unused (host's board wins) — it must
    // go back to the pool. Ids come from the drawForDuel mock (q1/q2).
    expect(mocks.questionPool.returnUnansweredToPool).toHaveBeenCalledWith([
      'q1',
      'q2',
    ]);
  });

  it('does not acquire the lock at all when the pre-lock draw throws', async () => {
    mocks.questionPool.drawForDuel.mockRejectedValueOnce(
      new Error('pool boom'),
    );

    mocks.supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null })); // singleton

    await expect(
      service.joinQueue('u1', { gameType: 'standard' }),
    ).rejects.toThrow('pool boom');
    // Draw failed before the critical section — no lock taken, none released.
    expect(mocks.redis.client.set).not.toHaveBeenCalled();
    expect(mocks.redis.client.eval).not.toHaveBeenCalled();
  });

  it('releases the lock with ITS OWN token via compare-and-delete, even when the insert fails', async () => {
    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton
      if (callCount === 2) return makeChainable({ data: [], error: null }); // candidates
      return makeChainable({ data: null, error: { message: 'boom' } }); // insert fails
    });

    await expect(
      service.joinQueue('u1', { gameType: 'standard' }),
    ).rejects.toThrow('Failed to join queue.');

    // SET carried a random token (NOT the old constant '1') under NX+EX…
    expect(mocks.redis.client.set).toHaveBeenCalledWith(
      'duel:queue:standard',
      expect.any(String),
      'EX',
      expect.any(Number),
      'NX',
    );
    const token = mocks.redis.client.set.mock.calls[0][1];
    expect(token).not.toBe('1');
    // …and release is a Lua compare-and-delete keyed on that same token, so an
    // expired holder can never delete a successor's lock.
    expect(mocks.redis.client.eval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key, releaseToken] =
      mocks.redis.client.eval.mock.calls[0];
    expect(script).toContain("redis.call('GET', KEYS[1]) == ARGV[1]");
    expect(numKeys).toBe(1);
    expect(key).toBe('duel:queue:standard');
    expect(releaseToken).toBe(token);
  });

  it('proceeds without crashing when Redis lock acquire fails', async () => {
    mocks.redis.client.set.mockRejectedValueOnce(new Error('redis down'));

    const insertedRow = makeRow({
      id: 'fallback-nolock',
      host_id: 'u1',
      status: 'waiting',
      invite_code: null,
    });

    let callCount = 0;
    mocks.supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: null, error: null }); // singleton
      if (callCount === 2) return makeChainable({ data: [], error: null }); // candidates
      return makeChainable({ data: insertedRow, error: null }); // insert
    });

    // Should not throw — the catch logs and falls through
    const result = await service.joinQueue('u1', { gameType: 'standard' });
    expect(result.id).toBe('fallback-nolock');
    // Lock was never acquired so the compare-and-delete must NOT run
    expect(mocks.redis.client.eval).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DuelService timer behavior
// ─────────────────────────────────────────────────────────────────────────────

describe('DuelService timer behavior', () => {
  let service: DuelService;
  let mocks: ReturnType<typeof buildMocks>;

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    mocks = buildMocks();
    service = await buildService(mocks);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('fires forfeitOnReservationTimeout at exactly 10000ms (not before)', async () => {
    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    (service as any).scheduleReservationTimeout('g1');

    jest.advanceTimersByTime(RESERVATION_WINDOW_MS - 1);
    expect(forfeitSpy).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(forfeitSpy).toHaveBeenCalledTimes(1);
    expect(forfeitSpy).toHaveBeenCalledWith('g1');
  });

  it('replaces the prior timer when scheduleReservationTimeout is called twice for the same gameId', async () => {
    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    (service as any).scheduleReservationTimeout('g1');
    (service as any).scheduleReservationTimeout('g1'); // replaces first timer

    jest.advanceTimersByTime(20_000);
    // Only one timer fires — the replacement; the first was cancelled
    expect(forfeitSpy).toHaveBeenCalledTimes(1);
  });

  it('does not fire after cancelReservationTimeout removes the timer', async () => {
    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    (service as any).scheduleReservationTimeout('g1');
    (service as any).cancelReservationTimeout('g1');

    jest.advanceTimersByTime(20_000);
    expect(forfeitSpy).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DuelService.cleanupStaleReservations (Cron)
// ─────────────────────────────────────────────────────────────────────────────

describe('DuelService.cleanupStaleReservations', () => {
  let service: DuelService;
  let mocks: ReturnType<typeof buildMocks>;

  beforeEach(async () => {
    mocks = buildMocks();
    service = await buildService(mocks);
  });

  it('queries status=reserved AND reserved_at < cutoff capped at 50 rows', async () => {
    const cleanupChain = makeChainable({ data: [], error: null });
    mocks.supabase.client.from = jest.fn().mockReturnValue(cleanupChain);

    await service.cleanupStaleReservations();

    expect(mocks.supabase.client.from).toHaveBeenCalledWith('duel_games');
    expect(cleanupChain.eq).toHaveBeenCalledWith('status', 'reserved');
    expect(cleanupChain.lt).toHaveBeenCalledWith(
      'reserved_at',
      expect.any(String),
    );
    expect(cleanupChain.limit).toHaveBeenCalledWith(50);
  });

  it('calls forfeitOnReservationTimeout for each stale row found', async () => {
    const staleRows = [{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }];
    mocks.supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: staleRows, error: null }));

    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    await service.cleanupStaleReservations();

    expect(forfeitSpy).toHaveBeenCalledTimes(3);
    expect(forfeitSpy).toHaveBeenCalledWith('g1');
    expect(forfeitSpy).toHaveBeenCalledWith('g2');
    expect(forfeitSpy).toHaveBeenCalledWith('g3');
  });

  it('returns silently and logs when query errors (no throw)', async () => {
    mocks.supabase.client.from = jest
      .fn()
      .mockReturnValue(
        makeChainable({ data: null, error: { message: 'DB timeout' } }),
      );

    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    await expect(service.cleanupStaleReservations()).resolves.toBeUndefined();
    expect(forfeitSpy).not.toHaveBeenCalled();
  });

  it('is a no-op when query returns empty array', async () => {
    mocks.supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: [], error: null }));

    const forfeitSpy = jest
      .spyOn(service, 'forfeitOnReservationTimeout')
      .mockResolvedValue(undefined);

    await service.cleanupStaleReservations();

    expect(forfeitSpy).not.toHaveBeenCalled();
  });

  it('skips the sweep entirely when another worker holds the cron lock', async () => {
    mocks.redis.acquireLockToken.mockResolvedValue(null);
    const fromSpy = jest.fn();
    mocks.supabase.client.from = fromSpy;

    await service.cleanupStaleReservations();

    expect(fromSpy).not.toHaveBeenCalled();
    expect(mocks.redis.releaseLockToken).not.toHaveBeenCalled();
  });

  it('releases the lock with its own token after the sweep', async () => {
    mocks.supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: [], error: null }));
    mocks.redis.acquireLockToken.mockResolvedValue('sweep-token');

    await service.cleanupStaleReservations();

    expect(mocks.redis.releaseLockToken).toHaveBeenCalledWith(
      'lock:cron:duel-reservation-cleanup',
      'sweep-token',
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DuelService.sendReservationPush (private)
// ─────────────────────────────────────────────────────────────────────────────

describe('DuelService.sendReservationPush', () => {
  let service: DuelService;
  let mocks: ReturnType<typeof buildMocks>;

  beforeEach(async () => {
    mocks = buildMocks();
    service = await buildService(mocks);
  });

  it('fires two notifications with type=duel_reservation, icon=⚡, correct route and metadata', async () => {
    const row = makeRow({
      id: 'g1',
      host_id: 'host',
      guest_id: 'guest',
      game_type: 'standard',
    });

    await (service as any).sendReservationPush(row);

    expect(mocks.notifications.create).toHaveBeenCalledTimes(2);

    const calls: any[] = mocks.notifications.create.mock.calls.map(
      (c: any[]) => c[0],
    );
    const userIds = calls.map((c) => c.userId).sort();
    expect(userIds).toEqual(['guest', 'host'].sort());

    for (const call of calls) {
      expect(call.type).toBe('duel_reservation');
      expect(call.icon).toBe('⚡');
      expect(call.route).toBe('/duel/g1');
      expect(call.metadata).toEqual(
        expect.objectContaining({ gameId: 'g1', gameType: 'standard' }),
      );
      expect(call.title).toBe('Match Found');
      expect(call.body).toMatch(/Tap to play/);
    }
  });

  it('skips silently when row.guest_id is null', async () => {
    const row = makeRow({ id: 'g1', host_id: 'host', guest_id: null });

    await (service as any).sendReservationPush(row);

    expect(mocks.notifications.create).not.toHaveBeenCalled();
  });
});

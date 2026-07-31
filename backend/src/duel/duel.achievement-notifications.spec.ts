import { Test, TestingModule } from '@nestjs/testing';
import { DuelService } from './duel.service';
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
import { makeChainable } from '../../test/helpers/supabase-chain.mock';
import type { DuelGameRow } from './duel.types';

/**
 * Focused tests for the achievement-unlocked notification dispatch that fires
 * inside `finalizeDuelGame`'s per-player IIFE (lines ~1174-1187 of duel.service.ts).
 *
 * `finalizeDuelGame` is fire-and-forget (`void`), so after calling it we drain
 * the microtask/Promise queue with multiple `await Promise.resolve()` + a
 * `setImmediate` flush until all async chains have settled.
 *
 * Part of the gameplay surface split — see duel.result-notifications.spec.ts for
 * the duel-result fan-out tests (Step 14).
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flush the microtask queue deeply enough for multiple nested awaits. */
async function flushAsync(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function buildMinimalDuelRow(overrides: Partial<DuelGameRow> = {}): DuelGameRow {
  return {
    id: 'game-1',
    invite_code: null,
    host_id: 'host-user',
    guest_id: 'guest-user',
    status: 'active',
    questions: [],
    current_question_index: 5,
    current_question_answered_by: null,
    host_ready: true,
    guest_ready: true,
    scores: { host: 4, guest: 2 },
    question_results: [],
    pool_question_ids: [],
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
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Module factory
// ---------------------------------------------------------------------------

async function buildModule(opts: {
  checkAndAward: jest.Mock;
  getByIds: jest.Mock;
  notificationsCreate: jest.Mock;
  supabase: any;
}): Promise<DuelService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: opts.supabase },
      {
        provide: QuestionPoolService,
        useValue: {
          drawForDuel: jest.fn(),
          recordBoardHistory: jest.fn(),
          returnUnansweredToPool: jest.fn(),
        },
      },
      { provide: AnswerValidator, useValue: { validateAsync: jest.fn() } },
      {
        provide: LogoQuizService,
        useValue: {
          getFreePoolCutoff: jest.fn().mockResolvedValue(null),
          drawLogosForTeamMode: jest.fn(),
          fuzzyMatch: jest.fn(),
        },
      },
      {
        provide: AchievementsService,
        useValue: {
          checkAndAward: opts.checkAndAward,
          getByIds: opts.getByIds,
        },
      },
      {
        provide: NotificationsService,
        useValue: { create: opts.notificationsCreate },
      },
      {
        provide: XpService,
        useValue: { award: jest.fn().mockResolvedValue(undefined) },
      },
      {
        provide: RedisService,
        useValue: {
          acquireLock: jest.fn().mockResolvedValue(true),
          releaseLock: jest.fn().mockResolvedValue(undefined),
        },
      },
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
        // Duel powers ship dark; specs that exercise them flip this.
        useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
      },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
      },
    ],
  }).compile();

  return module.get<DuelService>(DuelService);
}

function buildSupabase() {
  const chainResult = makeChainable({ data: null, error: null });
  return {
    client: chainResult,
    getProfile: jest.fn().mockResolvedValue({ id: 'host-user', username: 'HostPlayer', elo: 1200 }),
    getSeenQuestionIds: jest.fn().mockResolvedValue([]),
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    consumeDuelTrial: jest.fn().mockResolvedValue(0),
    updateElo: jest.fn().mockResolvedValue(undefined),
    insertEloHistory: jest.fn().mockResolvedValue(undefined),
    recordDuelNoShow: jest.fn().mockResolvedValue(null),
    getDuelWinCount: jest.fn().mockResolvedValue(5),
    getDuelGameCount: jest.fn().mockResolvedValue(10),
    incrementDuelWins: jest.fn().mockResolvedValue(undefined),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 3 }),
    addModePlayed: jest.fn().mockResolvedValue(['duel', 'solo']),
    saveMatchResult: jest.fn().mockResolvedValue(true),
  };
}

// ---------------------------------------------------------------------------
// Tests: achievement-unlocked notification dispatch
// ---------------------------------------------------------------------------

describe('finalizeDuelGame — achievement-unlocked notification dispatch', () => {
  let service: DuelService;
  let checkAndAward: jest.Mock;
  let getByIds: jest.Mock;
  let notificationsCreate: jest.Mock;
  let supabase: ReturnType<typeof buildSupabase>;

  const winnerRow = buildMinimalDuelRow();

  beforeEach(async () => {
    checkAndAward = jest.fn().mockResolvedValue([]);
    getByIds = jest.fn().mockResolvedValue([]);
    notificationsCreate = jest.fn().mockResolvedValue(undefined);
    supabase = buildSupabase();

    service = await buildModule({
      checkAndAward,
      getByIds,
      notificationsCreate,
      supabase,
    });
  });

  // ── Happy path: achievement unlocked → notification dispatched ─────────────

  it('dispatches an achievement_unlocked notification when checkAndAward returns an id', async () => {
    checkAndAward.mockResolvedValue(['first_duel']);
    getByIds.mockResolvedValue([
      {
        id: 'first_duel',
        name: 'First Duel',
        description: 'Played your first duel',
        icon: '⚔️',
        category: 'duel',
      },
    ]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    expect(notificationsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'achievement_unlocked',
        title: 'Achievement unlocked!',
        skipPush: true,
        route: '/profile',
        metadata: expect.objectContaining({
          achievementId: 'first_duel',
          achievementName: 'First Duel',
        }),
      }),
    );
  });

  it('dispatches notification to the correct player (the one who unlocked the achievement)', async () => {
    checkAndAward.mockImplementation((playerId: string) =>
      playerId === 'host-user'
        ? Promise.resolve(['duel_5_wins'])
        : Promise.resolve([]),
    );
    getByIds.mockImplementation((ids: string[]) =>
      ids.length > 0
        ? Promise.resolve([
            {
              id: 'duel_5_wins',
              name: '5 Duel Wins',
              description: 'Win 5 duels',
              icon: '🏆',
              category: 'duel',
            },
          ])
        : Promise.resolve([]),
    );

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const calls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(calls.length).toBe(1);
    expect(calls[0][0].userId).toBe('host-user');
  });

  it('dispatches one notification per achievement when multiple are unlocked', async () => {
    checkAndAward.mockImplementation((playerId: string) =>
      playerId === 'host-user'
        ? Promise.resolve(['first_duel', 'duel_5_wins'])
        : Promise.resolve([]),
    );
    getByIds.mockImplementation((ids: string[]) =>
      ids.length > 0
        ? Promise.resolve([
            {
              id: 'first_duel',
              name: 'First Duel',
              description: 'Played your first duel',
              icon: '⚔️',
              category: 'duel',
            },
            {
              id: 'duel_5_wins',
              name: '5 Duel Wins',
              description: 'Win 5 duels',
              icon: '🏆',
              category: 'duel',
            },
          ])
        : Promise.resolve([]),
    );

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(achievementCalls.length).toBe(2);
  });

  it('dispatches notifications to BOTH players when both unlock achievements', async () => {
    checkAndAward.mockResolvedValue(['first_duel']);
    getByIds.mockResolvedValue([
      {
        id: 'first_duel',
        name: 'First Duel',
        description: 'Played your first duel',
        icon: '⚔️',
        category: 'duel',
      },
    ]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    const userIds = achievementCalls.map(([dto]: [{ userId: string }]) => dto.userId);
    expect(userIds).toContain('host-user');
    expect(userIds).toContain('guest-user');
  });

  it('notification body contains achievement name and description', async () => {
    checkAndAward.mockResolvedValue(['duel_5_wins']);
    getByIds.mockResolvedValue([
      {
        id: 'duel_5_wins',
        name: '5 Duel Wins',
        description: 'Win 5 duels',
        icon: '🏆',
        category: 'duel',
      },
    ]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(achievementCalls[0][0].body).toContain('5 Duel Wins');
    expect(achievementCalls[0][0].body).toContain('Win 5 duels');
  });

  it('uses achievement icon when icon field is non-empty', async () => {
    checkAndAward.mockResolvedValue(['duel_5_wins']);
    getByIds.mockResolvedValue([
      {
        id: 'duel_5_wins',
        name: '5 Duel Wins',
        description: 'Win 5 duels',
        icon: '🏆',
        category: 'duel',
      },
    ]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(achievementCalls[0][0].icon).toBe('🏆');
  });

  it('falls back to default medal icon when achievement icon is empty string', async () => {
    checkAndAward.mockResolvedValue(['duel_5_wins']);
    getByIds.mockResolvedValue([
      {
        id: 'duel_5_wins',
        name: '5 Duel Wins',
        description: 'Win 5 duels',
        icon: '', // empty — should fall back
        category: 'duel',
      },
    ]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(achievementCalls[0][0].icon).toBe('🏅');
  });

  // ── Near-miss: no achievement unlocked → no dispatch ──────────────────────

  it('does NOT dispatch an achievement_unlocked notification when checkAndAward returns empty array', async () => {
    checkAndAward.mockResolvedValue([]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    const achievementCalls = notificationsCreate.mock.calls.filter(
      ([dto]: [{ type: string }]) => dto.type === 'achievement_unlocked',
    );
    expect(achievementCalls.length).toBe(0);
  });

  it('does NOT call getByIds when checkAndAward returns empty array', async () => {
    checkAndAward.mockResolvedValue([]);

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      winnerRow,
      { host: 4, guest: 2 },
      'host-user',
      'submit',
    );

    await flushAsync();

    expect(getByIds).not.toHaveBeenCalled();
  });

  // ── Robustness: no guest → finalize skips entirely ────────────────────────

  it('does not call checkAndAward when guest_id is null', async () => {
    const noGuestRow = buildMinimalDuelRow({ guest_id: null });

    (service as unknown as Record<string, (...args: unknown[]) => unknown>).finalizeDuelGame(
      noGuestRow,
      { host: 3, guest: 0 },
      'host-user',
      'submit',
    );

    await flushAsync();

    expect(checkAndAward).not.toHaveBeenCalled();
    expect(notificationsCreate).not.toHaveBeenCalled();
  });
});

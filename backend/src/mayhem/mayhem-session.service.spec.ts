/**
 * MayhemSessionService — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. startSession: returns { session_id, user_elo } from DB stats (or 1000 default).
 *   2. submitAnswer: returns full ELO-change envelope.
 *   3. submitAnswer: throws ForbiddenException when userId does not match session.
 *   4. submitAnswer: throws NotFoundException when question not found/expired.
 *   5. submitAnswer: TIMEOUT answer sets timed_out=true and correct=false.
 *   6. endSession: returns summary shape; does not throw when achievements fail.
 *   7. getLeaderboard: delegates to supabase.getMayhemLeaderboard.
 *   8. getMyEntry: returns null when profile or stats missing.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { MayhemSessionService } from './mayhem-session.service';
import { SessionStoreService } from '../session/session-store.service';
import { SupabaseService } from '../supabase/supabase.service';
import { EloService } from '../solo/elo.service';
import { AchievementsService } from '../achievements/achievements.service';
import { XpService } from '../xp/xp.service';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeSession(overrides: object = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    userElo: 1200,
    currentElo: 1200,
    currentQuestion: null,
    servedAt: null,
    questionsAnswered: 0,
    correctAnswers: 0,
    consecutiveCorrect: 0,
    createdAt: new Date(),
    ...overrides,
  };
}

function makeQuestion() {
  return {
    id: 'q1',
    question: {
      correct_answer: 'Brazil',
      explanation: 'They won 5 times.',
      difficulty: 'MEDIUM',
    },
  };
}

function makeSessionStore(session: object | null = makeSession()) {
  return {
    get: jest.fn().mockResolvedValue(session),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
}

function makeSupabaseService(questionRow: object | null = makeQuestion()) {
  const maybeSingleMock = jest
    .fn()
    .mockResolvedValue({ data: questionRow, error: null });
  return {
    getMayhemStats: jest.fn().mockResolvedValue({
      current_elo: 1200,
      games_played: 5,
      max_elo: 1300,
      best_session_score: 7,
    }),
    upsertMayhemStats: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 2 }),
    addModePlayed: jest.fn().mockResolvedValue(['mayhem', 'solo']),
    getMayhemLeaderboard: jest.fn().mockResolvedValue([
      {
        user_id: 'u1',
        username: 'Alice',
        current_elo: 1500,
        max_elo: 1600,
        games_played: 10,
      },
    ]),
    getMayhemRank: jest.fn().mockResolvedValue(1),
    getProfile: jest.fn().mockResolvedValue({ username: 'Alice' }),
    client: {
      from: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        gt: jest.fn().mockReturnThis(),
        maybeSingle: maybeSingleMock,
      }),
    },
  };
}

function makeEloService() {
  return {
    calculate: jest.fn().mockReturnValue(16),
    applyChange: jest
      .fn()
      .mockImplementation((elo: number, delta: number) => elo + delta),
  };
}

function makeAchievementsService() {
  return {
    checkAndAward: jest.fn().mockResolvedValue([]),
    getByIds: jest.fn().mockResolvedValue([]),
  };
}

function makeXpService() {
  return {
    awardForAnswer: jest.fn().mockResolvedValue({
      xp_gained: 10,
      total_xp: 200,
      level: 3,
      leveled_up: false,
    }),
    awardStreakBonus: jest.fn().mockResolvedValue(null),
  };
}

async function buildModule(
  sessionStore: object,
  supabase: object,
  overrides: { elo?: object; achievements?: object; xp?: object } = {},
): Promise<TestingModule> {
  return Test.createTestingModule({
    providers: [
      MayhemSessionService,
      { provide: SessionStoreService, useValue: sessionStore },
      { provide: SupabaseService, useValue: supabase },
      { provide: EloService, useValue: overrides.elo ?? makeEloService() },
      {
        provide: AchievementsService,
        useValue: overrides.achievements ?? makeAchievementsService(),
      },
      { provide: XpService, useValue: overrides.xp ?? makeXpService() },
    ],
  }).compile();
}

// ─── startSession ─────────────────────────────────────────────────────────────

describe('MayhemSessionService — startSession', () => {
  it('returns session_id and user_elo from DB stats', async () => {
    const store = makeSessionStore();
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.startSession('user-1');

    expect(result).toMatchObject({
      session_id: expect.any(String),
      user_elo: 1200,
    });
    expect(store.set).toHaveBeenCalled();
  });

  it('defaults user_elo to 1000 when no stats exist for user', async () => {
    const supabase = makeSupabaseService();
    supabase.getMayhemStats.mockResolvedValueOnce(null);
    const module = await buildModule(makeSessionStore(), supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.startSession('new-user');

    expect(result.user_elo).toBe(1000);
  });
});

// ─── submitAnswer ─────────────────────────────────────────────────────────────

describe('MayhemSessionService — submitAnswer', () => {
  it('returns full ELO-change envelope on correct answer', async () => {
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.submitAnswer(
      'sess-1',
      'user-1',
      'q1',
      'Brazil',
    );

    expect(result).toMatchObject({
      correct: true,
      timed_out: false,
      correct_answer: 'Brazil',
      explanation: expect.any(String),
      elo_before: 1200,
      elo_after: 1216,
      elo_change: 16,
      questions_answered: 1,
      correct_answers: 1,
      current_elo: 1216,
    });
  });

  it('throws ForbiddenException when userId does not match session', async () => {
    const store = makeSessionStore(makeSession({ userId: 'owner-user' }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    await expect(
      service.submitAnswer('sess-1', 'attacker-user', 'q1', 'Brazil'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws NotFoundException when session not found', async () => {
    const store = makeSessionStore(null);
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    await expect(
      service.submitAnswer('missing-sess', 'user-1', 'q1', 'Brazil'),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws NotFoundException when question not found or expired', async () => {
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService(null); // question returns null
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    await expect(
      service.submitAnswer('sess-1', 'user-1', 'unknown-q', 'Brazil'),
    ).rejects.toThrow(NotFoundException);
  });

  it('TIMEOUT answer: sets correct=false and timed_out=true', async () => {
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.submitAnswer(
      'sess-1',
      'user-1',
      'q1',
      'TIMEOUT',
    );

    expect(result.timed_out).toBe(true);
    expect(result.correct).toBe(false);
  });

  it('calls logger.warn when XP award fails (fire-and-forget error handling)', async () => {
    const xpService = {
      awardForAnswer: jest.fn().mockRejectedValue(new Error('XP service down')),
      awardStreakBonus: jest.fn().mockResolvedValue(null),
    };
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { xp: xpService });
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    // Should not throw — XP is fire-and-forget
    await expect(
      service.submitAnswer('sess-1', 'user-1', 'q1', 'Brazil'),
    ).resolves.not.toThrow();

    // Allow the fire-and-forget to settle
    await new Promise((r) => setImmediate(r));
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[mayhem] XP award failed'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

// ─── endSession ───────────────────────────────────────────────────────────────

describe('MayhemSessionService — endSession', () => {
  it('returns session summary with shaped response', async () => {
    const store = makeSessionStore(
      makeSession({
        questionsAnswered: 5,
        correctAnswers: 3,
        userElo: 1200,
        currentElo: 1240,
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.endSession('sess-1', 'user-1');

    expect(result).toMatchObject({
      questions_answered: 5,
      correct_answers: 3,
      elo_start: 1200,
      elo_end: 1240,
      elo_delta: 40,
      newly_unlocked: expect.any(Array),
    });
  });

  it('throws ForbiddenException when userId does not match session owner', async () => {
    const store = makeSessionStore(makeSession({ userId: 'owner' }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    await expect(service.endSession('sess-1', 'attacker')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('does not throw when achievements service fails', async () => {
    const achievements = {
      checkAndAward: jest
        .fn()
        .mockRejectedValue(new Error('achievements down')),
      getByIds: jest.fn().mockResolvedValue([]),
    };
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { achievements });
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    // Achievements are wrapped in try/catch in source — should not propagate
    await expect(service.endSession('sess-1', 'user-1')).resolves.toMatchObject(
      {
        questions_answered: expect.any(Number),
        newly_unlocked: expect.any(Array),
      },
    );
  });
});

// ─── getLeaderboard / getMyEntry ──────────────────────────────────────────────

describe('MayhemSessionService — leaderboard', () => {
  it('getLeaderboard delegates to supabase.getMayhemLeaderboard(10)', async () => {
    const store = makeSessionStore();
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.getLeaderboard();

    expect(supabase.getMayhemLeaderboard).toHaveBeenCalledWith(10);
    expect(Array.isArray(result)).toBe(true);
  });

  it('getMyEntry returns null when profile or stats are missing', async () => {
    const supabase = makeSupabaseService();
    supabase.getProfile.mockResolvedValueOnce(null);
    supabase.getMayhemStats.mockResolvedValueOnce(null);
    const module = await buildModule(makeSessionStore(), supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.getMyEntry('user-1');

    expect(result).toBeNull();
  });

  it('getMyEntry returns shaped entry when profile and stats exist', async () => {
    const supabase = makeSupabaseService();
    const module = await buildModule(makeSessionStore(), supabase);
    const service = module.get<MayhemSessionService>(MayhemSessionService);

    const result = await service.getMyEntry('user-1');

    expect(result).toMatchObject({
      user_id: 'user-1',
      username: expect.any(String),
      current_elo: expect.any(Number),
      rank: expect.any(Number),
    });
  });
});

// Step 18 addition: streak bonus failure warn (line 136 in source)

describe('MayhemSessionService — submitAnswer (streak bonus failure)', () => {
  it('logs warn when awardStreakBonus rejects on a correct answer (fire-and-forget)', async () => {
    const xpService = {
      awardForAnswer: jest
        .fn()
        .mockResolvedValue({
          xp_gained: 10,
          total_xp: 200,
          level: 3,
          leveled_up: false,
        }),
      awardStreakBonus: jest
        .fn()
        .mockRejectedValue(new Error('streak service down')),
    };
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { xp: xpService });
    const service = module.get<MayhemSessionService>(MayhemSessionService);
    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    // Correct answer triggers consecutiveCorrect++ and awardStreakBonus
    await service.submitAnswer('sess-1', 'user-1', 'q1', 'Brazil');

    // Allow fire-and-forget to settle
    await new Promise((r) => setImmediate(r));
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[mayhem] streak bonus failed'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

/**
 * SoloService — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. startSession: throws NotFoundException when user profile not found.
 *   2. startSession: returns { session_id, user_elo } with correct elo from profile.
 *   3. getNextQuestion: throws ForbiddenException when userId doesn't match session.
 *   4. submitAnswer: happy path returns full answer result envelope.
 *   5. submitAnswer: rejected_too_fast=true when answer arrives too fast.
 *   6. submitAnswer: TIMEOUT answer sets timed_out=true and correct=false.
 *   7. submitAnswer: throws ForbiddenException when userId doesn't match session.
 *   8. submitAnswer: throws BadRequestException when no active question.
 *   9. endSession: returns summary shape; does not throw when achievements fail.
 *  10. endSession: throws ForbiddenException when userId doesn't match session.
 */

import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SoloService } from './solo.service';
import { SessionStoreService } from '../session/session-store.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { EloService } from './elo.service';
import { SoloQuestionGenerator } from './solo-question.generator';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { PowersService } from '../powers/powers.service';
import { RedisService } from '../redis/redis.service';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeProfile(elo = 1000) {
  return {
    id: 'user-1',
    username: 'TestUser',
    elo,
    games_played: 5,
    questions_answered: 20,
    correct_answers: 14,
  };
}

function makeSession(overrides: object = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    userElo: 1000,
    currentElo: 1000,
    currentQuestion: null,
    servedAt: null,
    questionsAnswered: 0,
    correctAnswers: 0,
    consecutiveCorrect: 0,
    maxStreak: 0,
    profileQuestionsAnswered: 20,
    eloChanges: [],
    drawnQuestionIds: [],
    createdAt: new Date(),
    ...overrides,
  };
}

function makeQuestion() {
  return {
    id: 'pool-q-uuid-1',
    question_text: 'Who won the 2022 World Cup?',
    correct_answer: 'Argentina',
    explanation: 'Argentina beat France.',
    category: 'HISTORY' as const,
    difficulty: 'MEDIUM' as const,
    points: 10,
    wrong_choices: ['France', 'Brazil'],
  };
}

function makeSessionStore(session: object | null = makeSession()) {
  return {
    get: jest.fn().mockResolvedValue(session),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
}

function makeSupabaseService(profile: object | null = makeProfile()) {
  return {
    getProfile: jest.fn().mockResolvedValue(profile),
    commitSoloNormalSession: jest.fn().mockResolvedValue({ week_score: 42 }),
    getSeenQuestionIds: jest.fn().mockResolvedValue([]),
    recordSeenQuestion: jest.fn().mockResolvedValue(undefined),
    commitSoloAnswer: jest.fn().mockResolvedValue(undefined),
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
    updateQuestionElo: jest.fn().mockResolvedValue(undefined),
    incrementGamesPlayed: jest.fn().mockResolvedValue(undefined),
    incrementTotalQuestions: jest.fn().mockResolvedValue(30),
    getCorrectStreak: jest.fn().mockResolvedValue(3),
    updateMaxCorrectStreak: jest.fn().mockResolvedValue(undefined),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 2 }),
    addModePlayed: jest.fn().mockResolvedValue(['solo']),
    getLeaderboard: jest.fn().mockResolvedValue([]),
    getLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getMaxElo: jest.fn().mockResolvedValue(1200),
    getSoloRank: jest.fn().mockResolvedValue(5),
    getBlitzStatsForUser: jest.fn().mockResolvedValue(null),
    getMayhemStats: jest.fn().mockResolvedValue(null),
    getSessionEloDelta: jest.fn().mockResolvedValue(0),
    getDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getLogoDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getEloHistory: jest.fn().mockResolvedValue([]),
    insertSoloSessionSummary: jest.fn().mockResolvedValue(undefined),
    client: {
      from: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        gte: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      }),
    },
  };
}

function makeEloService() {
  return {
    getDifficultyForElo: jest.fn().mockReturnValue('MEDIUM'),
    calculate: jest.fn().mockReturnValue(16),
    // submitAnswer scores via calculateWithQuestionElo (question-elo aware path);
    // mirror calculate's constant so the existing characterization tests hold.
    calculateWithQuestionElo: jest.fn().mockReturnValue(16),
    applyChange: jest
      .fn()
      .mockImplementation((elo: number, delta: number) => elo + delta),
  };
}

function makeGenerator(question = makeQuestion()) {
  return {
    generate: jest.fn().mockResolvedValue(question),
  };
}

function makeAnswerValidator(correct = true) {
  return {
    validate: jest.fn().mockReturnValue(correct),
    validateAsync: jest.fn().mockResolvedValue(correct),
  };
}

function makeXpService() {
  return {
    awardForAnswer: jest.fn().mockResolvedValue({
      xp_gained: 10,
      total_xp: 110,
      level: 2,
      leveled_up: false,
    }),
    awardStreakBonus: jest.fn().mockResolvedValue(null),
    award: jest.fn().mockResolvedValue(undefined),
  };
}

async function buildModule(
  sessionStore: object,
  supabase: object,
  overrides: {
    elo?: object;
    generator?: object;
    answerValidator?: object;
    achievements?: object;
    notifications?: object;
    xp?: object;
    anomaly?: object;
    powers?: object;
    questionPool?: object;
    config?: object;
    redis?: object;
  } = {},
): Promise<TestingModule> {
  return Test.createTestingModule({
    providers: [
      SoloService,
      { provide: SessionStoreService, useValue: sessionStore },
      { provide: SupabaseService, useValue: supabase },
      {
        provide: RedisService,
        useValue: overrides.redis ?? {
          acquireLockToken: jest.fn().mockResolvedValue('lock-token'),
          releaseLockToken: jest.fn().mockResolvedValue(true),
          get: jest.fn().mockResolvedValue(undefined),
          set: jest.fn().mockResolvedValue(undefined),
        },
      },
      // ConfigService is @Optional() in SoloService. Only provided when a test
      // needs to drive the ENABLE_QUESTION_ELO_LOOP flag deterministically;
      // otherwise SoloService falls back to process.env (unset → flag off).
      ...(overrides.config
        ? [{ provide: ConfigService, useValue: overrides.config }]
        : []),
      {
        provide: QuestionPoolService,
        useValue: overrides.questionPool ?? {
          returnUnansweredToPool: jest.fn().mockResolvedValue(0),
        },
      },
      { provide: EloService, useValue: overrides.elo ?? makeEloService() },
      {
        provide: SoloQuestionGenerator,
        useValue: overrides.generator ?? makeGenerator(),
      },
      {
        provide: AnswerValidator,
        useValue: overrides.answerValidator ?? makeAnswerValidator(),
      },
      {
        provide: AchievementsService,
        useValue: overrides.achievements ?? {
          checkAndAward: jest.fn().mockResolvedValue([]),
          getByIds: jest.fn().mockResolvedValue([]),
        },
      },
      {
        provide: NotificationsService,
        useValue: overrides.notifications ?? {
          create: jest.fn().mockResolvedValue(undefined),
        },
      },
      { provide: XpService, useValue: overrides.xp ?? makeXpService() },
      {
        provide: AnomalyFlagService,
        useValue: overrides.anomaly ?? {
          checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: PowersService,
        useValue: overrides.powers ?? {
          takeAnswerPowers: jest.fn().mockResolvedValue(null),
          grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
          markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
          fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
        },
      },
    ],
  }).compile();
}

// ─── startSession ─────────────────────────────────────────────────────────────

describe('SoloService — startSession', () => {
  it('throws NotFoundException when user profile not found', async () => {
    const supabase = makeSupabaseService(null);
    const module = await buildModule(makeSessionStore(), supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(service.startSession('unknown-user')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns session_id and user_elo from profile elo', async () => {
    const supabase = makeSupabaseService(makeProfile(1200));
    const module = await buildModule(makeSessionStore(), supabase);
    const service = module.get<SoloService>(SoloService);

    const result = await service.startSession('user-1');

    expect(result).toMatchObject({
      session_id: expect.any(String),
      user_elo: 1200,
    });
  });
});

// ─── getNextQuestion ──────────────────────────────────────────────────────────

describe('SoloService — getNextQuestion', () => {
  it('throws ForbiddenException when userId does not match session owner', async () => {
    const store = makeSessionStore(makeSession({ userId: 'owner' }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(service.getNextQuestion('sess-1', 'attacker')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('throws NotFoundException when session not found', async () => {
    const store = makeSessionStore(null);
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(service.getNextQuestion('missing', 'user-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns question envelope with required fields', async () => {
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const result = await service.getNextQuestion('sess-1', 'user-1');

    expect(result).toMatchObject({
      question_id: expect.any(String),
      question_text: expect.any(String),
      category: expect.any(String),
      difficulty: expect.any(String),
      points: expect.any(Number),
      time_limit: expect.any(Number),
      questions_answered: expect.any(Number),
      current_elo: expect.any(Number),
    });
  });

  // SOLO_DRAW_CATEGORY_ORDER walks past HISTORY into PLAYER_ID / LOGO_QUIZ /
  // GUESS_SCORE whenever a difficulty tier is dry, and those bodies render
  // from `meta` + the crest rather than from question_text. The envelope used
  // to carry neither, so a PLAYER_ID draw arrived with an empty career rail.
  it('ships the PLAYER_ID career rail and crest so the body can render', async () => {
    const career = [
      { club: 'Ajax', from: '2010', to: '2014', is_loan: false },
      { club: 'Milan', from: '2014', to: '2018' },
    ];
    const store = makeSessionStore(makeSession());
    const module = await buildModule(store, makeSupabaseService(), {
      generator: makeGenerator({
        ...makeQuestion(),
        category: 'PLAYER_ID' as const,
        image_url: 'https://cdn.example/portrait.png',
        meta: { career, position: 'Winger' },
      }),
    });
    const service = module.get<SoloService>(SoloService);

    const result = await service.getNextQuestion('sess-1', 'user-1');

    expect(result.career_path).toEqual(career);
    expect(result.image_url).toBe('https://cdn.example/portrait.png');
  });

  it('never leaks the GUESS_SCORE scoreline — the score IS the answer', async () => {
    const store = makeSessionStore(makeSession());
    const module = await buildModule(store, makeSupabaseService(), {
      generator: makeGenerator({
        ...makeQuestion(),
        category: 'GUESS_SCORE' as const,
        meta: {
          home_team: 'Real Madrid',
          away_team: 'Liverpool',
          competition: 'UCL Final',
          date: '2022-05-28',
          home_score: 1,
          away_score: 0,
        },
      }),
    });
    const service = module.get<SoloService>(SoloService);

    const result = await service.getNextQuestion('sess-1', 'user-1');

    expect(result.match_meta).toEqual({
      home_team: 'Real Madrid',
      away_team: 'Liverpool',
      competition: 'UCL Final',
      date: '2022-05-28',
    });
    expect(JSON.stringify(result)).not.toContain('home_score');
  });
});

// ─── submitAnswer ─────────────────────────────────────────────────────────────

describe('SoloService — submitAnswer', () => {
  it('throws ForbiddenException when userId does not match session', async () => {
    const store = makeSessionStore(
      makeSession({
        userId: 'owner',
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 5000),
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(
      service.submitAnswer('sess-1', 'attacker', 'Argentina'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws BadRequestException when no active question in session', async () => {
    const store = makeSessionStore(makeSession({ currentQuestion: null }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(
      service.submitAnswer('sess-1', 'user-1', 'Argentina'),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns rejected_too_fast=true when answer arrives below minimum think time', async () => {
    // servedAt = now (0ms elapsed) — well below MIN_THINK_MS for MEDIUM (1000ms)
    const now = Date.now();
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(now), // submitted immediately
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect((result as any).rejected_too_fast).toBe(true);
    expect(result.correct).toBe(false);
    expect(result.elo_change).toBe(0);
  });

  it('TIMEOUT answer sets timed_out=true and correct=false', async () => {
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 20000), // 20s elapsed — past time limit
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'TIMEOUT');

    expect(result.timed_out).toBe(true);
    expect(result.correct).toBe(false);
  });

  it('happy path returns full answer result envelope with xp', async () => {
    // servedAt far enough in the past to pass min-think-time but within time limit
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 5000), // 5s elapsed — valid for MEDIUM
      }),
    );
    const supabase = makeSupabaseService();
    const xpService = makeXpService();
    const module = await buildModule(store, supabase, { xp: xpService });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result).toMatchObject({
      correct: expect.any(Boolean),
      timed_out: false,
      correct_answer: 'Argentina',
      explanation: expect.any(String),
      elo_before: 1000,
      elo_after: expect.any(Number),
      elo_change: expect.any(Number),
      questions_answered: 1,
      correct_answers: expect.any(Number),
      xp: expect.objectContaining({
        xp_gained: expect.any(Number),
        total_xp: expect.any(Number),
        level: expect.any(Number),
        leveled_up: expect.any(Boolean),
      }),
    });
  });

  it('scores each answer against its own served question after a prefetch (no wrong-question scoring, no stale 400)', async () => {
    // Reproduces the production desync: GET A, GET B (prefetch), answer A,
    // answer B. With per-question keying, A must grade against A and B against
    // B — and the second answer must NOT 400 with "No active question".
    const qA = { ...makeQuestion(), id: 'qA', correct_answer: 'Argentina' };
    const qB = { ...makeQuestion(), id: 'qB', correct_answer: 'France' };
    const store = makeSessionStore(makeSession());
    const generator = {
      generate: jest.fn().mockResolvedValueOnce(qA).mockResolvedValueOnce(qB),
    };
    const answerValidator = {
      validate: jest.fn(),
      validateAsync: jest
        .fn()
        .mockImplementation((q: { correct_answer: string }, ans: string) =>
          Promise.resolve(q.correct_answer === ans),
        ),
    };
    const module = await buildModule(store, makeSupabaseService(), {
      generator,
      answerValidator,
    });
    const service = module.get<SoloService>(SoloService);

    // Serve A, then prefetch B — B must not evict A from the served map.
    const session = await store.get();
    await service.getNextQuestion('sess-1', 'user-1'); // A
    await service.getNextQuestion('sess-1', 'user-1'); // B (prefetch)
    expect(Object.keys(session.servedQuestions)).toEqual(
      expect.arrayContaining(['qA', 'qB']),
    );
    // Back-date both serves past the min-think-time floor (still within limit).
    const fiveSecAgo = new Date(Date.now() - 5000).toISOString();
    session.servedQuestions['qA'].servedAt = fiveSecAgo;
    session.servedQuestions['qB'].servedAt = fiveSecAgo;

    // Answer A → graded against A (not the prefetched B).
    const rA = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
      'qA',
    );
    expect(rA.already_answered).toBeFalsy();
    expect(rA.correct).toBe(true);
    expect(rA.correct_answer).toBe('Argentina');

    // Answer B → graded against B, no "No active question" rejection.
    const rB = await service.submitAnswer('sess-1', 'user-1', 'France', 'qB');
    expect(rB.correct).toBe(true);
    expect(rB.correct_answer).toBe('France');

    // Duplicate submit of the already-answered A → benign no-op, never throws.
    const rDup = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
      'qA',
    );
    expect(rDup.already_answered).toBe(true);
    expect(rDup.elo_change).toBe(0);
  });
});

// ─── question-elo loop (A3, flag-gated) ─────────────────────────────────────────

describe('SoloService — question-elo write-back (ENABLE_QUESTION_ELO_LOOP)', () => {
  // A valid, scored answer: 5s elapsed clears the MEDIUM min-think floor and is
  // within the time limit, so submitAnswer reaches the flag-gated write.
  function makeAnswerableSession() {
    return makeSession({
      currentQuestion: makeQuestion(),
      servedAt: new Date(Date.now() - 5000),
    });
  }

  it('does NOT call updateQuestionElo when the flag is unset (no ConfigService, env unset)', async () => {
    const prev = process.env.ENABLE_QUESTION_ELO_LOOP;
    delete process.env.ENABLE_QUESTION_ELO_LOOP;
    try {
      const store = makeSessionStore(makeAnswerableSession());
      const supabase = makeSupabaseService();
      const module = await buildModule(store, supabase); // no config override → flag off
      const service = module.get<SoloService>(SoloService);

      await service.submitAnswer('sess-1', 'user-1', 'Argentina');

      expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.ENABLE_QUESTION_ELO_LOOP;
      else process.env.ENABLE_QUESTION_ELO_LOOP = prev;
    }
  });

  it("does NOT call updateQuestionElo when ConfigService returns 'false'", async () => {
    const store = makeSessionStore(makeAnswerableSession());
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('false') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it("calls updateQuestionElo exactly once with eloBefore when ConfigService returns 'true' and the question is a pool UUID", async () => {
    const store = makeSessionStore(makeAnswerableSession());
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('true') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
    // (questionPoolId, eloBefore, correct, timedOut, engagedTimeout).
    // eloBefore = session.currentElo = 1000; the validator mock grades this
    // answer correct, and it did not time out.
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'pool-q-uuid-1',
      1000,
      true,
      false,
      false,
    );
  });

  it("does NOT call updateQuestionElo for an AFK timeout (the client's 'TIMEOUT' sentinel — no answer, no difficulty signal) even when the flag is on", async () => {
    const store = makeSessionStore(makeAnswerableSession());
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('true') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'TIMEOUT');

    expect(result.timed_out).toBe(true);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
    // The player side still commits the timed-out answer.
    expect(supabase.commitSoloAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ timed_out: true }),
    );
  });

  it('calls updateQuestionElo with engagedTimeout=true for an ENGAGED timeout — a real answer submitted past the deadline (PR #358 prereq 2)', async () => {
    // Served 20s ago: past MEDIUM's 15s limit + 3s grace, so the submission
    // times out — but a real answer WAS typed, which is difficulty evidence
    // (the RPC scores it as a 0.5-weighted question win).
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 20000),
      }),
    );
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('true') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result.timed_out).toBe(true);
    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
    // correct=false (timeouts are never validated), timedOut=true, engaged=true.
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'pool-q-uuid-1',
      1000,
      false,
      true,
      true,
    );
  });

  it('does NOT call updateQuestionElo for a late WHITESPACE-only submit (timed out without a real answer = AFK, not engaged)', async () => {
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 20000),
      }),
    );
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('true') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', '   ');

    expect(result.timed_out).toBe(true);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('does NOT call updateQuestionElo for an engaged timeout when the flag is OFF', async () => {
    const store = makeSessionStore(
      makeSession({
        currentQuestion: makeQuestion(),
        servedAt: new Date(Date.now() - 20000),
      }),
    );
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('false') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result.timed_out).toBe(true);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it("does NOT call updateQuestionElo for a synthetic 'solo-' question id even when the flag is on (no FK row to update)", async () => {
    const syntheticQuestion = { ...makeQuestion(), id: 'solo-llm-fallback-1' };
    const store = makeSessionStore(
      makeSession({
        currentQuestion: syntheticQuestion,
        servedAt: new Date(Date.now() - 5000),
      }),
    );
    const supabase = makeSupabaseService();
    const config = { get: jest.fn().mockReturnValue('true') };
    const module = await buildModule(store, supabase, { config });
    const service = module.get<SoloService>(SoloService);

    await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('read-swap is a no-op when served question_elo is null — eloChange matches the pre-A3 difficulty-seeded computation', async () => {
    // Regression guard: with question_elo null, effectiveQuestionElo falls back
    // to DIFFICULTY_ELO[difficulty], so the scored delta must equal exactly what
    // the legacy `calculate(player, difficulty, ...)` path produced. Uses the
    // REAL EloService (the constant-returning mock can't prove parity).
    const realElo = new EloService();
    const question = { ...makeQuestion(), question_elo: null };
    const store = makeSessionStore(
      makeSession({
        currentQuestion: question,
        servedAt: new Date(Date.now() - 5000),
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { elo: realElo });
    const service = module.get<SoloService>(SoloService);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    // totalQuestionsAnswered = profileQuestionsAnswered (20) + questionsAnswered (0)
    const expected = realElo.calculate(1000, 'MEDIUM', true, false, 20);
    expect(result.elo_change).toBe(expected);
  });
});

// ─── maturity shrinkage of the learned rating (PR #358 prereq 1) ──────────────

describe('SoloService — provisional-rating shrinkage on the read path', () => {
  // effective = bandSeed + (learned − bandSeed) × min(1, elo_games / 30).
  // MEDIUM band seed = 1100 (DIFFICULTY_ELO); learned = 1500 in these cases.
  // The blended value is what submitAnswer hands to calculateWithQuestionElo
  // as its second argument.
  async function effectiveEloFor(
    eloGames: number | undefined,
    flag: 'true' | 'false' = 'true',
  ): Promise<number> {
    const question = {
      ...makeQuestion(),
      question_elo: 1500,
      ...(eloGames === undefined ? {} : { elo_games: eloGames }),
    };
    const store = makeSessionStore(
      makeSession({
        currentQuestion: question,
        servedAt: new Date(Date.now() - 5000),
      }),
    );
    const eloService = makeEloService();
    const config = { get: jest.fn().mockReturnValue(flag) };
    const module = await buildModule(store, makeSupabaseService(), {
      elo: eloService,
      config,
    });
    const service = module.get<SoloService>(SoloService);

    await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(eloService.calculateWithQuestionElo).toHaveBeenCalledTimes(1);
    return eloService.calculateWithQuestionElo.mock.calls[0][1] as number;
  }

  it('0 rated games → the band seed verbatim (an immature rating steers nothing)', async () => {
    expect(await effectiveEloFor(0)).toBe(1100);
  });

  it('missing elo_games (pre-20260811020000 draw / old serialized session) → the band seed', async () => {
    expect(await effectiveEloFor(undefined)).toBe(1100);
  });

  it('half maturity (15 games) → the linear midpoint', async () => {
    expect(await effectiveEloFor(15)).toBe(1300);
  });

  it('mature (30 games) → the learned value verbatim', async () => {
    expect(await effectiveEloFor(30)).toBe(1500);
  });

  it('past maturity (300 games) → still the learned value (maturity caps at 1)', async () => {
    expect(await effectiveEloFor(300)).toBe(1500);
  });

  it('flag OFF → the band seed regardless of a mature learned rating', async () => {
    expect(await effectiveEloFor(300, 'false')).toBe(1100);
  });
});

// ─── endSession ───────────────────────────────────────────────────────────────

describe('SoloService — endSession', () => {
  it('throws ForbiddenException when userId does not match session owner', async () => {
    const store = makeSessionStore(makeSession({ userId: 'owner' }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(service.endSession('sess-1', 'attacker')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('returns session summary shape', async () => {
    const store = makeSessionStore(
      makeSession({
        questionsAnswered: 5,
        correctAnswers: 3,
        userElo: 1000,
        currentElo: 1048,
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const result = await service.endSession('sess-1', 'user-1');

    expect(result).toMatchObject({
      questions_answered: 5,
      correct_answers: 3,
      elo_start: 1000,
      elo_end: 1048,
      elo_delta: 48,
      newly_unlocked: expect.any(Array),
    });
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
    const service = module.get<SoloService>(SoloService);

    // endSession wraps achievement logic in try/catch — must not propagate
    await expect(service.endSession('sess-1', 'user-1')).resolves.toMatchObject(
      {
        questions_answered: expect.any(Number),
        newly_unlocked: expect.any(Array),
      },
    );
  });

  it('awards XP for solo_complete on every endSession', async () => {
    const xpService = makeXpService();
    const store = makeSessionStore(makeSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { xp: xpService });
    const service = module.get<SoloService>(SoloService);

    await service.endSession('sess-1', 'user-1');

    expect(xpService.award).toHaveBeenCalledWith(
      'user-1',
      'solo_complete',
      expect.any(Number),
      { mode: 'solo' },
    );
  });
});

// --- Edge cases: forfeit, disconnect, double-submit (Step 8 audit) ---

describe('SoloService forfeit endSession mid-game', () => {
  it('returns summary with partial answers and returns drawn questions to pool', async () => {
    const drawnQuestionIds = ['q-1', 'q-2', 'q-3'];
    const questionPool = {
      returnUnansweredToPool: jest.fn().mockResolvedValue(1),
    };
    const store = makeSessionStore(
      makeSession({
        questionsAnswered: 2,
        correctAnswers: 1,
        userElo: 1000,
        currentElo: 1012,
        drawnQuestionIds,
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { questionPool });
    const service = module.get<SoloService>(SoloService);

    const result = await service.endSession('sess-1', 'user-1');

    expect(result).toMatchObject({
      questions_answered: 2,
      correct_answers: 1,
      elo_start: 1000,
      elo_end: 1012,
      elo_delta: 12,
    });

    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith(
      drawnQuestionIds,
    );
  });

  it('increments games_played even when session had zero answered questions', async () => {
    const supabase = makeSupabaseService();
    const store = makeSessionStore(
      makeSession({ questionsAnswered: 0, correctAnswers: 0 }),
    );
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await service.endSession('sess-1', 'user-1');

    expect(supabase.incrementGamesPlayed).toHaveBeenCalledWith('user-1', 0, 0);
  });
});
// ─── disconnect mid-game (Step 8 audit) ──────────────────────────────────────

describe('SoloService — disconnect mid-game (session expiry)', () => {
  it('submitAnswer throws NotFoundException when session has expired (TTL elapsed)', async () => {
    // Simulates Redis TTL eviction after a connection drop
    const store = makeSessionStore(null);
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(
      service.submitAnswer('expired-sess', 'user-1', 'Argentina'),
    ).rejects.toThrow(NotFoundException);
  });

  it('getNextQuestion throws NotFoundException when session has expired (TTL elapsed)', async () => {
    const store = makeSessionStore(null);
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await expect(
      service.getNextQuestion('expired-sess', 'user-1'),
    ).rejects.toThrow(NotFoundException);
  });
});

// ─── double-submit (Step 8 audit) ────────────────────────────────────────────

describe('SoloService — double-submit (same answer submitted twice)', () => {
  it('second submit throws BadRequestException; commitSoloAnswer called exactly once (no double-score)', async () => {
    // After the first submit the service nulls currentQuestion in the stored
    // session. The store mock returns the pre-answer state on the first get()
    // and the post-answer state (null question) on the second get().
    const supabase = makeSupabaseService();

    const sessionWithQuestion = makeSession({
      currentQuestion: makeQuestion(),
      servedAt: new Date(Date.now() - 5000),
    });
    const sessionAfterAnswer = makeSession({ currentQuestion: null });

    const store = {
      get: jest
        .fn()
        .mockResolvedValueOnce(sessionWithQuestion)
        .mockResolvedValueOnce(sessionAfterAnswer),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    // First submit succeeds
    const firstResult = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
    );
    expect(firstResult.rejected_too_fast).toBeUndefined();

    // Second submit is rejected — question slot has been cleared
    await expect(
      service.submitAnswer('sess-1', 'user-1', 'Argentina'),
    ).rejects.toThrow(BadRequestException);

    // DB commit happened exactly once — answer was not double-scored
    expect(supabase.commitSoloAnswer).toHaveBeenCalledTimes(1);
  });
});

// ─── Solo split: normal mode ±Score engine (Monetization v3 Phase 1) ──────────

describe('SoloService — normal mode (±Score)', () => {
  const NOW_MINUS_5S = () => new Date(Date.now() - 5000).toISOString();

  function makeMcQuestion(overrides: object = {}) {
    return {
      id: 'pool-q-uuid-1',
      question_text: 'Who won the 2022 World Cup?',
      correct_answer: 'Argentina',
      explanation: 'Argentina beat France.',
      category: 'HISTORY' as const,
      difficulty: 'MEDIUM' as const,
      points: 10,
      wrong_choices: ['France', 'Brazil', 'Germany'],
      options: ['Argentina', 'France', 'Brazil', 'Germany'],
      ...overrides,
    };
  }

  function makeNormalSession(overrides: object = {}) {
    const q = makeMcQuestion();
    return makeSession({
      mode: 'normal',
      sessionScore: 0,
      answersAudit: [],
      servedQuestions: {
        [q.id]: { question: q, servedAt: NOW_MINUS_5S() },
      },
      ...overrides,
    });
  }

  it('startSession stores and returns the requested mode (default: hardcore for pre-split clients)', async () => {
    const store = makeSessionStore();
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const normal = await service.startSession('user-1', 'normal');
    expect(normal.mode).toBe('normal');
    expect(store.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mode: 'normal', sessionScore: 0 }),
      expect.any(Number),
    );

    const legacy = await service.startSession('user-1');
    expect(legacy.mode).toBe('hardcore');
  });

  it('normal getNextQuestion serves 4 shuffled options from the MC draw and skips the hardcore sidecar', async () => {
    const store = makeSessionStore(makeNormalSession({ servedQuestions: {} }));
    const supabase = makeSupabaseService();
    const generator = makeGenerator();
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const questionPool = {
      returnUnansweredToPool: jest.fn().mockResolvedValue(0),
      drawOneForSoloMc: jest.fn().mockResolvedValue(makeMcQuestion()),
      drawOneForSolo: jest.fn(),
    };
    const module = await buildModule(store, supabase, {
      generator,
      powers,
      questionPool,
    });
    const service = module.get<SoloService>(SoloService);

    const res = await service.getNextQuestion('sess-1', 'user-1');

    expect(questionPool.drawOneForSoloMc).toHaveBeenCalled();
    expect(generator.generate).not.toHaveBeenCalled();
    expect(res.options).toHaveLength(4);
    expect(res.options).toEqual(
      expect.arrayContaining(['Argentina', 'France', 'Brazil', 'Germany']),
    );
    expect(res.session_score).toBe(0);
    expect(powers.markServedHardcoreSolo).not.toHaveBeenCalled();
  });

  it('hardcore getNextQuestion writes the serve-time sidecar before returning', async () => {
    const store = makeSessionStore(makeSession({ mode: 'hardcore' }));
    const supabase = makeSupabaseService();
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const module = await buildModule(store, supabase, { powers });
    const service = module.get<SoloService>(SoloService);

    const res = await service.getNextQuestion('sess-1', 'user-1');

    expect(powers.markServedHardcoreSolo).toHaveBeenCalledWith(
      'user-1',
      res.question_id,
    );
    expect(res.options).toBeUndefined();
  });

  it('correct MEDIUM answer scores +5, never touches ELO or commit_solo_answer', async () => {
    const store = makeSessionStore(makeNormalSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
      'pool-q-uuid-1',
    );

    expect(res.correct).toBe(true);
    expect(res.score_change).toBe(5);
    expect(res.session_score).toBe(5);
    expect(res.elo_change).toBe(0);
    expect(supabase.commitSoloAnswer).not.toHaveBeenCalled();
    const savedSession = (store.set as jest.Mock).mock.calls.at(-1)![1];
    expect(savedSession.sessionScore).toBe(5);
    expect(savedSession.answersAudit).toHaveLength(1);
    expect(savedSession.answersAudit[0]).toMatchObject({
      question_id: 'pool-q-uuid-1',
      correct: true,
      score_change: 5,
    });
  });

  it('wrong answer costs a flat −2 and the session floors at 0', async () => {
    const store = makeSessionStore(makeNormalSession({ sessionScore: 1 }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, {
      answerValidator: makeAnswerValidator(false),
    });
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer(
      'sess-1',
      'user-1',
      'France',
      'pool-q-uuid-1',
    );

    expect(res.correct).toBe(false);
    expect(res.score_change).toBe(-1); // −2 clamped by the 0 floor
    expect(res.session_score).toBe(0);
  });

  it('hitting 5 consecutive correct pays the +3 streak bonus', async () => {
    const store = makeSessionStore(
      makeNormalSession({ consecutiveCorrect: 4, correctAnswers: 4, questionsAnswered: 4 }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
      'pool-q-uuid-1',
    );

    expect(res.score_streak_bonus).toBe(3);
    expect(res.score_change).toBe(8); // 5 base + 3 bonus
  });

  it('an armed 2x fires on the correct answer: gain doubled, doubleFired persisted, losses never doubled', async () => {
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(true),
      isDoubleArmed: jest.fn().mockResolvedValue(true),
    };
    const store = makeSessionStore(makeNormalSession());
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { powers });
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer(
      'sess-1',
      'user-1',
      'Argentina',
      'pool-q-uuid-1',
    );

    expect(res.score_change).toBe(10); // (5 base) × 2
    expect(res.double_fired).toBe(true);
    const savedSession = (store.set as jest.Mock).mock.calls.at(-1)![1];
    expect(savedSession.doubleFired).toBe(true);
    expect(savedSession.answersAudit[0].power_used).toContain('double_points');
  });

  it('wrong answers never consult the 2x arm (losses are not doubled, arm not burned)', async () => {
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(true),
      isDoubleArmed: jest.fn().mockResolvedValue(true),
    };
    const store = makeSessionStore(makeNormalSession({ sessionScore: 10 }));
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, {
      powers,
      answerValidator: makeAnswerValidator(false),
    });
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer(
      'sess-1',
      'user-1',
      'France',
      'pool-q-uuid-1',
    );

    expect(res.score_change).toBe(-2);
    expect(powers.fireDoubleIfArmed).not.toHaveBeenCalled();
  });

  it('normal endSession commits the weekly score and pays the +5 drip (≥5 answered)', async () => {
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: true, amount: 5 }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const store = makeSessionStore(
      makeNormalSession({
        sessionScore: 23,
        questionsAnswered: 6,
        correctAnswers: 4,
        doubleFired: true,
        servedQuestions: {},
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase, { powers });
    const service = module.get<SoloService>(SoloService);

    const res = await service.endSession('sess-1', 'user-1');

    expect(supabase.commitSoloNormalSession).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-1',
        session_id: 'sess-1',
        score: 23,
        questions_answered: 6,
        correct_answers: 4,
      }),
    );
    expect(powers.grantSessionDrip).toHaveBeenCalledWith('user-1', 'sess-1', 'solo', {
      amount: 5,
      doubled: true,
    });
    expect(res.session_score).toBe(23);
    expect(res.week_score).toBe(42);
    expect(res.mode).toBe('normal');
    // Normal sessions live in solo_normal_sessions, not the summaries table.
    expect(supabase.insertSoloSessionSummary).not.toHaveBeenCalled();
  });

  it('hardcore endSession pays the +8 drip only at ≥5 CORRECT answers', async () => {
    const powersFew = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: true }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const storeFew = makeSessionStore(
      makeSession({ mode: 'hardcore', questionsAnswered: 8, correctAnswers: 4 }),
    );
    let module = await buildModule(storeFew, makeSupabaseService(), {
      powers: powersFew,
    });
    await module.get<SoloService>(SoloService).endSession('sess-1', 'user-1');
    expect(powersFew.grantSessionDrip).not.toHaveBeenCalled();

    const powersEnough = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: true }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const storeEnough = makeSessionStore(
      makeSession({ mode: 'hardcore', questionsAnswered: 8, correctAnswers: 5 }),
    );
    module = await buildModule(storeEnough, makeSupabaseService(), {
      powers: powersEnough,
    });
    await module.get<SoloService>(SoloService).endSession('sess-1', 'user-1');
    expect(powersEnough.grantSessionDrip).toHaveBeenCalledWith(
      'user-1',
      'sess-1',
      'solo_hardcore',
      { amount: 8 },
    );
  });

  it('hardcore commit always records power_used = null', async () => {
    const store = makeSessionStore(
      makeSession({
        mode: 'hardcore',
        servedQuestions: {
          'pool-q-uuid-1': {
            question: makeMcQuestion(),
            servedAt: NOW_MINUS_5S(),
          },
        },
      }),
    );
    const supabase = makeSupabaseService();
    const module = await buildModule(store, supabase);
    const service = module.get<SoloService>(SoloService);

    await service.submitAnswer('sess-1', 'user-1', 'Argentina', 'pool-q-uuid-1');

    expect(supabase.commitSoloAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ power_used: null }),
    );
  });
});

// ─── Normal-mode draw resilience + pool hygiene (post-review hardening) ───────

describe('SoloService — normal draw resilience', () => {
  function makeMc(difficulty: string, id = 'q-mc-1') {
    return {
      id,
      question_text: 'Q?',
      correct_answer: 'A',
      explanation: '',
      category: 'HISTORY' as const,
      difficulty,
      points: 10,
      wrong_choices: ['B', 'C', 'D'],
    };
  }

  function powersMock() {
    return {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
  }

  it('walks DOWN the difficulty ladder instead of dead-ending when a tier is dry', async () => {
    // EXPERT has no seeding slot for the MC categories, so it is routinely
    // dry; a strict roll would fail ~25% of draws with no LLM fallback.
    const questionPool = {
      returnUnansweredToPool: jest.fn().mockResolvedValue(0),
      drawOneForSoloMc: jest.fn(async (difficulty: string) =>
        difficulty === 'EASY' ? makeMc('EASY') : null,
      ),
    };
    const store = makeSessionStore(
      makeSession({ mode: 'normal', sessionScore: 0, servedQuestions: {} }),
    );
    const module = await buildModule(store, makeSupabaseService(), {
      questionPool,
      powers: powersMock(),
    });

    const res = await module
      .get<SoloService>(SoloService)
      .getNextQuestion('sess-1', 'user-1');

    // Served the tier that actually had stock, and scores at THAT tier.
    expect(res.difficulty).toBe('EASY');
    expect(res.options).toHaveLength(4);
  });

  it('returns non-MCQ rows to the pool before giving up (no permanent leak)', async () => {
    const nonMcq = { ...makeMc('MEDIUM', 'q-bad-1'), wrong_choices: [] };
    const questionPool = {
      returnUnansweredToPool: jest.fn().mockResolvedValue(1),
      // Always yields a non-MCQ row → all 5 attempts skip → throw path.
      drawOneForSoloMc: jest.fn().mockResolvedValue(nonMcq),
    };
    const store = makeSessionStore(
      makeSession({ mode: 'normal', sessionScore: 0, servedQuestions: {} }),
    );
    const module = await buildModule(store, makeSupabaseService(), {
      questionPool,
      powers: powersMock(),
    });

    await expect(
      module.get<SoloService>(SoloService).getNextQuestion('sess-1', 'user-1'),
    ).rejects.toThrow('no_mcq_questions_available');

    // The session mutation dies with the request, so the drawn-but-rejected
    // rows must be handed back here or they stay used=true forever.
    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith(
      expect.arrayContaining(['q-bad-1']),
    );
  });

  it('startSession reports a carried-over 2x arm so the client banner is truthful', async () => {
    const powers = powersMock();
    powers.isDoubleArmed.mockResolvedValue(true);
    const module = await buildModule(makeSessionStore(), makeSupabaseService(), {
      powers,
    });
    const service = module.get<SoloService>(SoloService);

    const normal = await service.startSession('user-1', 'normal');
    expect(normal.double_armed).toBe(true);

    // Hardcore has no powers at all — never advertise an arm there.
    const hardcore = await service.startSession('user-1', 'hardcore');
    expect(hardcore.double_armed).toBeUndefined();
  });
});

// ─── one request per session at a time ────────────────────────────────────────

describe('SoloService — concurrent requests on one session', () => {
  const q = {
    id: 'pool-q-uuid-1',
    question_text: 'Who won the 2022 World Cup?',
    correct_answer: 'Argentina',
    explanation: 'Argentina beat France.',
    category: 'HISTORY' as const,
    difficulty: 'MEDIUM' as const,
    points: 10,
    wrong_choices: ['France', 'Brazil', 'Germany'],
    options: ['Argentina', 'France', 'Brazil', 'Germany'],
  };

  /** Session store + Redis that behave like Redis: JSON copies and SET NX locks. */
  function makeRedisBackedWorld() {
    let stored: any = JSON.parse(
      JSON.stringify(
        makeSession({
          mode: 'normal',
          sessionScore: 0,
          answersAudit: [],
          servedQuestions: {
            [q.id]: {
              question: q,
              servedAt: new Date(Date.now() - 5000).toISOString(),
            },
          },
        }),
      ),
    );
    const store = {
      get: jest.fn(async () => (stored ? JSON.parse(JSON.stringify(stored)) : undefined)),
      set: jest.fn(async (_k: string, v: unknown) => {
        stored = JSON.parse(JSON.stringify(v));
      }),
      del: jest.fn(async () => {
        stored = undefined;
      }),
    };
    const kv = new Map<string, unknown>();
    const redis = {
      acquireLockToken: jest.fn(async (key: string) => {
        if (kv.has(key)) return null;
        kv.set(key, 'tok');
        return 'tok';
      }),
      releaseLockToken: jest.fn(async (key: string) => kv.delete(key)),
      get: jest.fn(async (key: string) => kv.get(key)),
      set: jest.fn(async (key: string, v: unknown) => {
        kv.set(key, JSON.parse(JSON.stringify(v)));
      }),
    };
    return { store, redis, stored: () => stored };
  }

  it('the same answer sent twice at once is graded once: 2x spent once, doubled Score kept, both get the same result', async () => {
    const world = makeRedisBackedWorld();
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValue(false),
      isDoubleArmed: jest.fn().mockResolvedValue(true),
    };
    const xp = makeXpService();
    const module = await buildModule(world.store, makeSupabaseService(), {
      powers,
      xp,
      redis: world.redis,
    });
    const service = module.get<SoloService>(SoloService);

    const [a, b] = await Promise.all([
      service.submitAnswer('sess-1', 'user-1', 'Argentina', q.id),
      service.submitAnswer('sess-1', 'user-1', 'Argentina', q.id),
    ]);

    expect(a).toEqual(b);
    expect(a.score_change).toBe(10);
    expect(a.double_fired).toBe(true);
    expect(powers.fireDoubleIfArmed).toHaveBeenCalledTimes(1);
    expect(xp.awardForAnswer).toHaveBeenCalledTimes(1);
    expect(world.stored().sessionScore).toBe(10);
    expect(world.stored().questionsAnswered).toBe(1);

    // A later repeat also gets the first grade back, not a blank no-op.
    const c = await service.submitAnswer('sess-1', 'user-1', 'France', q.id);
    expect(c).toEqual(a);
  });

  it('end waits for an in-flight answer, so the weekly commit includes its Score', async () => {
    const world = makeRedisBackedWorld();
    let releaseDouble!: (v: boolean) => void;
    const powers = {
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
      markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
      fireDoubleIfArmed: jest.fn(
        () => new Promise<boolean>((r) => (releaseDouble = r)),
      ),
      isDoubleArmed: jest.fn().mockResolvedValue(false),
    };
    const supabase = makeSupabaseService();
    const module = await buildModule(world.store, supabase, {
      powers,
      redis: world.redis,
    });
    const service = module.get<SoloService>(SoloService);

    const answering = service.submitAnswer('sess-1', 'user-1', 'Argentina', q.id);
    await new Promise((r) => setTimeout(r, 10)); // answer is mid-grade
    const ending = service.endSession('sess-1', 'user-1');
    await new Promise((r) => setTimeout(r, 10));
    releaseDouble(false);
    await answering;
    const end = await ending;

    expect(end.session_score).toBe(5);
    expect(supabase.commitSoloNormalSession).toHaveBeenCalledWith(
      expect.objectContaining({ score: 5, questions_answered: 1 }),
    );
  });

  const idlePowers = () => ({
    takeAnswerPowers: jest.fn().mockResolvedValue(null),
    grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }),
    markServedHardcoreSolo: jest.fn().mockResolvedValue(undefined),
    fireDoubleIfArmed: jest.fn().mockResolvedValue(false),
    isDoubleArmed: jest.fn().mockResolvedValue(false),
  });

  it('next question never takes the session lock', async () => {
    const world = makeRedisBackedWorld();
    const questionPool = {
      returnUnansweredToPool: jest.fn().mockResolvedValue(0),
      drawOneForSoloMc: jest.fn().mockResolvedValue({ ...q, id: 'pool-q-uuid-2' }),
      drawOneForSolo: jest.fn(),
    };
    const module = await buildModule(world.store, makeSupabaseService(), {
      powers: idlePowers(),
      questionPool,
      redis: world.redis,
    });
    const service = module.get<SoloService>(SoloService);

    const res = await service.getNextQuestion('sess-1', 'user-1');

    expect(res.question_id).toBe('pool-q-uuid-2');
    expect(world.redis.acquireLockToken).not.toHaveBeenCalled();
  });

  it('a lock held past the wait never refuses the answer, and the wait does not make it late', async () => {
    jest.useFakeTimers();
    try {
      const world = makeRedisBackedWorld();
      // Arrives 14s into a 15s MEDIUM question (18s with grace).
      world.stored().servedQuestions[q.id].servedAt = new Date(
        Date.now() - 14_000,
      ).toISOString();
      world.redis.acquireLockToken.mockResolvedValue(null); // held by someone else
      const module = await buildModule(world.store, makeSupabaseService(), {
        powers: idlePowers(),
        redis: world.redis,
      });
      const service = module.get<SoloService>(SoloService);

      const answering = service.submitAnswer('sess-1', 'user-1', 'Argentina', q.id);
      await jest.advanceTimersByTimeAsync(6_000);
      const res = await answering;

      expect(res.timed_out).toBe(false);
      expect(res.correct).toBe(true);
      expect(world.redis.releaseLockToken).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a stored result never answers a question that is served right now', async () => {
    const world = makeRedisBackedWorld();
    await world.redis.set(`solo:sess-1:answer:${q.id}`, {
      correct: false,
      timed_out: true,
    });
    const module = await buildModule(world.store, makeSupabaseService(), {
      powers: idlePowers(),
      redis: world.redis,
    });
    const service = module.get<SoloService>(SoloService);

    const res = await service.submitAnswer('sess-1', 'user-1', 'Argentina', q.id);

    expect(res.correct).toBe(true);
    expect(res.timed_out).toBe(false);
    expect(world.stored().questionsAnswered).toBe(1);
  });

  it('a failed weekly commit keeps the session, so a retried end commits once', async () => {
    const world = makeRedisBackedWorld();
    const supabase = makeSupabaseService();
    // End tries the commit three times before it gives up.
    supabase.commitSoloNormalSession
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValue({ week_score: 42 });
    const module = await buildModule(world.store, supabase, {
      powers: idlePowers(),
      redis: world.redis,
    });
    const service = module.get<SoloService>(SoloService);

    await expect(service.endSession('sess-1', 'user-1')).rejects.toThrow('rpc down');
    expect(supabase.commitSoloNormalSession).toHaveBeenCalledTimes(3);
    expect(world.stored()).toBeDefined();
    expect(supabase.incrementGamesPlayed).not.toHaveBeenCalled();

    const end = await service.endSession('sess-1', 'user-1');
    expect(end.week_score).toBe(42);
    expect(world.stored()).toBeUndefined();
    expect(supabase.incrementGamesPlayed).toHaveBeenCalledTimes(1);
  });

  it('one failed weekly commit is retried inside the same end', async () => {
    const world = makeRedisBackedWorld();
    const supabase = makeSupabaseService();
    supabase.commitSoloNormalSession
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValue({ week_score: 42 });
    const module = await buildModule(world.store, supabase, {
      powers: idlePowers(),
      redis: world.redis,
    });

    const end = await module.get<SoloService>(SoloService).endSession('sess-1', 'user-1');
    expect(end.week_score).toBe(42);
    expect(world.stored()).toBeUndefined();
  });
});

/**
 * SoloService + AntiCheatModule - integration test (Step 8 audit).
 *
 * Intent: exercise the too-fast rejection path with the REAL AntiCheatModule
 * (AnomalyFlagService is resolved from actual DI, not overridden).
 * Only heavy infrastructure is mocked; all solo + anti-cheat logic runs real.
 *
 * Why this matters: previous specs always stub AnomalyFlagService.
 * This test proves AntiCheatModule wires into SoloModule and that the
 * rejection path executes without the flagger causing a crash.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { SoloService } from './solo.service';
import { EloService } from './elo.service';
import { SoloQuestionGenerator } from './solo-question.generator';
import { AntiCheatModule } from '../common/anti-cheat/anti-cheat.module';
import { SessionStoreService } from '../session/session-store.service';
import { RedisService } from '../redis/redis.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { PowersService } from '../powers/powers.service';

// --- Helpers (self-contained) -----------------------------------------------

function makeQuestion() {
  return {
    id: 'pool-q-uuid-integration',
    question_text: 'Who won the 2022 World Cup?',
    correct_answer: 'Argentina',
    explanation: 'Argentina beat France.',
    category: 'HISTORY' as const,
    difficulty: 'MEDIUM' as const,
    points: 10,
    wrong_choices: ['France', 'Brazil'],
  };
}

function makeSession(overrides: object = {}) {
  return {
    id: 'integration-sess',
    userId: 'user-integration',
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

// --- Integration suite -------------------------------------------------------

describe('SoloService + real AntiCheatModule - too-fast rejection path', () => {
  let service: SoloService;
  let commitSoloAnswerMock: jest.Mock;

  beforeAll(async () => {
    const chainMock = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      gte: jest.fn().mockReturnThis(),
      insert: jest.fn().mockResolvedValue({ error: null }),
    };

    commitSoloAnswerMock = jest.fn().mockResolvedValue(undefined);

    const supabaseMock = {
      getProfile: jest.fn().mockResolvedValue({ id: 'user-integration', username: 'Tester', elo: 1000, games_played: 5, questions_answered: 20, correct_answers: 14 }),
      getSeenQuestionIds: jest.fn().mockResolvedValue([]),
      recordSeenQuestion: jest.fn().mockResolvedValue(undefined),
      commitSoloAnswer: commitSoloAnswerMock,
      recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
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
      client: { from: jest.fn().mockReturnValue(chainMock) } as any,
    };

    const sessionWithActiveQuestion = makeSession({
      currentQuestion: makeQuestion(),
      servedAt: new Date(),
    });

    const sessionStore = {
      get: jest.fn().mockResolvedValue(sessionWithActiveQuestion),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      imports: [AntiCheatModule],
      providers: [
        SoloService,
        EloService,
        { provide: SoloQuestionGenerator, useValue: { generate: jest.fn().mockResolvedValue(makeQuestion()) } },
        { provide: SessionStoreService, useValue: sessionStore },
        { provide: RedisService, useValue: { acquireLockToken: jest.fn().mockResolvedValue('lock-token'), releaseLockToken: jest.fn().mockResolvedValue(true), get: jest.fn(), set: jest.fn() } },
        { provide: QuestionPoolService, useValue: { returnUnansweredToPool: jest.fn().mockResolvedValue(0) } },
        { provide: AnswerValidator, useValue: { validate: jest.fn().mockReturnValue(true), validateAsync: jest.fn().mockResolvedValue(true) } },
        { provide: AchievementsService, useValue: { checkAndAward: jest.fn().mockResolvedValue([]), getByIds: jest.fn().mockResolvedValue([]) } },
        { provide: NotificationsService, useValue: { create: jest.fn().mockResolvedValue(undefined) } },
        { provide: PowersService, useValue: { takeAnswerPowers: jest.fn().mockResolvedValue(null), grantSessionDrip: jest.fn().mockResolvedValue({ granted: false }) } },
        {
          provide: XpService,
          useValue: {
            awardForAnswer: jest.fn().mockResolvedValue({ xp_gained: 10, total_xp: 110, level: 2, leveled_up: false }),
            awardStreakBonus: jest.fn().mockResolvedValue(null),
            award: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).overrideProvider(SupabaseService).useValue(supabaseMock).compile();

    service = module.get<SoloService>(SoloService);
  });

  it('rejects an impossibly fast answer with real AntiCheatModule wired (not mocked)', async () => {
    const result = await service.submitAnswer(
      'integration-sess',
      'user-integration',
      'Argentina',
    );

    expect(result.rejected_too_fast).toBe(true);
    expect(result.correct).toBe(false);
    expect(result.elo_change).toBe(0);
    expect(commitSoloAnswerMock).not.toHaveBeenCalled();
  });

  it('AnomalyFlagService resolves from real DI container (AntiCheatModule wiring verified)', () => {
    expect(service).toBeDefined();
  });
});

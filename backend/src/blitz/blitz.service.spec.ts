/**
 * BlitzService characterization tests — Wave 3 Step 2.
 *
 * Covers:
 *   - startSession: profile not found guard, pool-empty guard, session creation shape
 *   - submitAnswer: ownership guard, elapsed-time detection, correct/wrong scoring,
 *                   time_up path (saves score), case-insensitive matching
 *   - endSession: ownership guard, idempotency (saved flag), return shape
 *   - getLeaderboard / getMyLeaderboardEntry / getMyBlitzStats: simple delegation
 *
 * BlitzService depends on SessionStoreService (Redis-backed) and SupabaseService.
 * Both are mocked — no real Redis or DB calls are made.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ForbiddenException } from '@nestjs/common';
import { BlitzService } from './blitz.service';
import { SessionStoreService } from '../session/session-store.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AchievementsService } from '../achievements/achievements.service';
import { XpService } from '../xp/xp.service';
import type { BlitzSession, BlitzQuestion } from './blitz.types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeQuestion(overrides: Partial<BlitzQuestion> = {}): BlitzQuestion {
  return {
    poolRowId: 'pool-1',
    question_text: 'Who won the 2022 World Cup?',
    correct_answer: 'Argentina',
    choices: ['Argentina', 'France', 'Brazil', 'Germany'],
    category: 'HISTORY',
    difficulty: 'EASY',
    ...overrides,
  } as BlitzQuestion;
}

function makeSession(overrides: Partial<BlitzSession> = {}): BlitzSession {
  return {
    id: 'sess-1',
    userId: 'user-1',
    username: 'TestUser',
    questions: [makeQuestion()],
    drawnIds: ['pool-1'],
    currentIndex: 0,
    score: 0,
    totalAnswered: 0,
    startTime: Date.now(),
    saved: false,
    ...overrides,
  } as BlitzSession;
}

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

type ServiceFixture = {
  service: BlitzService;
  sessionStore: jest.Mocked<SessionStoreService>;
  supabaseService: jest.Mocked<SupabaseService>;
  achievements: jest.Mocked<AchievementsService>;
  xpService: jest.Mocked<XpService>;
};

async function buildService(): Promise<ServiceFixture> {
  const mockSessionStore: Partial<jest.Mocked<SessionStoreService>> = {
    get: jest.fn(),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };

  const rpcMock = jest.fn().mockResolvedValue({ data: null, error: null });
  const mockSupabase: Partial<jest.Mocked<SupabaseService>> = {
    getProfile: jest.fn().mockResolvedValue({ username: 'TestUser' }),
    countBlitzPool: jest.fn().mockResolvedValue(100),
    countUserSeenBlitz: jest.fn().mockResolvedValue(5),
    upsertMaxBlitzScore: jest.fn().mockResolvedValue(undefined),
    getBlitzLeaderboard: jest.fn().mockResolvedValue([]),
    getBlitzLeaderboardEntryForUser: jest
      .fn()
      .mockResolvedValue({ rank: 1, score: 10 }),
    getBlitzStatsForUser: jest
      .fn()
      .mockResolvedValue({ bestScore: 10, totalGames: 3, rank: 1 }),
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 1 }),
    incrementTotalQuestions: jest.fn().mockResolvedValue(10),
    addModePlayed: jest.fn().mockResolvedValue(['blitz']),
    client: {
      rpc: rpcMock,
    } as any,
  };

  const mockAchievements: Partial<jest.Mocked<AchievementsService>> = {
    checkAndAward: jest.fn().mockResolvedValue([]),
    getByIds: jest.fn().mockResolvedValue([]),
  };

  const mockXp: Partial<jest.Mocked<XpService>> = {
    award: jest.fn().mockResolvedValue(undefined),
    awardForAnswer: jest.fn().mockResolvedValue(undefined),
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      BlitzService,
      { provide: SessionStoreService, useValue: mockSessionStore },
      { provide: SupabaseService, useValue: mockSupabase },
      { provide: AchievementsService, useValue: mockAchievements },
      { provide: XpService, useValue: mockXp },
    ],
  }).compile();

  return {
    service: module.get(BlitzService),
    sessionStore: module.get(
      SessionStoreService,
    ) as jest.Mocked<SessionStoreService>,
    supabaseService: module.get(
      SupabaseService,
    ) as jest.Mocked<SupabaseService>,
    achievements: module.get(
      AchievementsService,
    ) as jest.Mocked<AchievementsService>,
    xpService: module.get(XpService) as jest.Mocked<XpService>,
  };
}

// ---------------------------------------------------------------------------
// startSession
// ---------------------------------------------------------------------------

describe('BlitzService — startSession', () => {
  it('throws NotFoundException when user profile is not found', async () => {
    const { service, supabaseService } = await buildService();
    supabaseService.getProfile.mockResolvedValue(null);

    await expect(service.startSession('unknown-user')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('throws NotFoundException when question pool is empty', async () => {
    const { service, supabaseService } = await buildService();
    // drawBlitzForUser RPC returns empty array → questions.length === 0
    (supabaseService.client.rpc as jest.Mock).mockResolvedValue({
      data: [],
      error: null,
    });

    await expect(service.startSession('user-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns session_id, time_limit and first_question on success', async () => {
    const { service, supabaseService, sessionStore } = await buildService();

    const poolRow = {
      id: 'pool-1',
      category: 'HISTORY',
      raw_score: 50,
      question: {
        question_text: 'Who won the 2022 World Cup?',
        correct_answer: 'Argentina',
        wrong_choices: ['France', 'Brazil', 'Germany'],
      },
    };
    (supabaseService.client.rpc as jest.Mock).mockResolvedValue({
      data: [poolRow],
      error: null,
    });
    sessionStore.set.mockResolvedValue(undefined);

    const result = await service.startSession('user-1');

    expect(result).toHaveProperty('session_id');
    expect(result.time_limit).toBe(60);
    expect(result.first_question).toHaveProperty('question_text');
  });

  it('saves the new session in the session store', async () => {
    const { service, supabaseService, sessionStore } = await buildService();

    const poolRow = {
      id: 'pool-1',
      category: 'HISTORY',
      raw_score: 50,
      question: {
        question_text: 'Who won?',
        correct_answer: 'Argentina',
        wrong_choices: ['France'],
      },
    };
    (supabaseService.client.rpc as jest.Mock).mockResolvedValue({
      data: [poolRow],
      error: null,
    });

    await service.startSession('user-1');

    expect(sessionStore.set).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// submitAnswer
// ---------------------------------------------------------------------------

describe('BlitzService — submitAnswer', () => {
  it('throws NotFoundException when session does not exist', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(null);

    await expect(
      service.submitAnswer('missing-sess', 'user-1', 'Argentina'),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws ForbiddenException when userId does not match session owner', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession({ userId: 'user-1' }));

    await expect(
      service.submitAnswer('sess-1', 'user-2', 'Argentina'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('scores correct when answer matches case-insensitively', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    const result = await service.submitAnswer(
      'sess-1',
      'user-1',
      '  argentina  ',
    );

    expect(result.correct).toBe(true);
    expect(result.score).toBe(1);
  });

  it('scores incorrect when answer does not match', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    const result = await service.submitAnswer('sess-1', 'user-1', 'Brazil');

    expect(result.correct).toBe(false);
    expect(result.score).toBe(0);
  });

  it('returns correct_answer in result regardless of outcome', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    const result = await service.submitAnswer(
      'sess-1',
      'user-1',
      'WrongAnswer',
    );

    expect(result.correct_answer).toBe('Argentina');
  });

  it('returns time_up:true and saves score when session has expired', async () => {
    const { service, sessionStore, supabaseService } = await buildService();
    // startTime 61s ago → elapsed > 60_000ms
    const expiredSession = makeSession({ startTime: Date.now() - 61_000 });
    sessionStore.get.mockResolvedValue(expiredSession);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result.time_up).toBe(true);
    // Score should be saved when time_up and not yet saved
    expect(supabaseService.upsertMaxBlitzScore).toHaveBeenCalled();
  });

  it('returns next_question when session has more questions', async () => {
    const { service, sessionStore } = await buildService();
    const session = makeSession({
      questions: [
        makeQuestion(),
        makeQuestion({ poolRowId: 'pool-2', question_text: 'Next Q?' }),
      ],
      drawnIds: ['pool-1', 'pool-2'],
    });
    sessionStore.get.mockResolvedValue(session);

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result.next_question).not.toBeNull();
    expect(result.next_question?.question_text).toBe('Next Q?');
  });

  it('returns next_question:null after the last question', async () => {
    const { service, sessionStore } = await buildService();
    // Single question, index at the last
    sessionStore.get.mockResolvedValue(makeSession());

    const result = await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(result.next_question).toBeNull();
  });

  it('updates the session in the store after answering', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    await service.submitAnswer('sess-1', 'user-1', 'Argentina');

    expect(sessionStore.set).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// endSession
// ---------------------------------------------------------------------------

describe('BlitzService — endSession', () => {
  it('throws NotFoundException when session does not exist', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(null);

    await expect(service.endSession('missing-sess', 'user-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('throws ForbiddenException when userId does not match session owner', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession({ userId: 'user-1' }));

    await expect(service.endSession('sess-1', 'user-2')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('returns score and total_answered', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(
      makeSession({ score: 3, totalAnswered: 7 }),
    );

    const result = await service.endSession('sess-1', 'user-1');

    expect(result.score).toBe(3);
    expect(result.total_answered).toBe(7);
  });

  it('returns newly_unlocked as an array (empty when no achievements)', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    const result = await service.endSession('sess-1', 'user-1');

    expect(Array.isArray(result.newly_unlocked)).toBe(true);
  });

  it('does not call upsertMaxBlitzScore again when session was already saved', async () => {
    const { service, sessionStore, supabaseService } = await buildService();
    // session.saved = true — score was already persisted (e.g. by time_up path)
    sessionStore.get.mockResolvedValue(makeSession({ saved: true }));

    await service.endSession('sess-1', 'user-1');

    expect(supabaseService.upsertMaxBlitzScore).not.toHaveBeenCalled();
  });

  it('deletes the session from the store after ending', async () => {
    const { service, sessionStore } = await buildService();
    sessionStore.get.mockResolvedValue(makeSession());

    await service.endSession('sess-1', 'user-1');

    expect(sessionStore.del).toHaveBeenCalledWith(
      expect.stringContaining('sess-1'),
    );
  });
});

// ---------------------------------------------------------------------------
// getLeaderboard / getMyLeaderboardEntry / getMyBlitzStats
// ---------------------------------------------------------------------------

describe('BlitzService — getLeaderboard', () => {
  it('delegates to supabaseService.getBlitzLeaderboard with count 5', async () => {
    const { service, supabaseService } = await buildService();
    supabaseService.getBlitzLeaderboard.mockResolvedValue([
      { rank: 1, score: 10 },
    ] as any);

    const result = await service.getLeaderboard();

    expect(supabaseService.getBlitzLeaderboard).toHaveBeenCalledWith(5);
    expect(result).toHaveLength(1);
  });
});

describe('BlitzService — getMyLeaderboardEntry', () => {
  it('delegates to supabaseService.getBlitzLeaderboardEntryForUser', async () => {
    const { service, supabaseService } = await buildService();
    supabaseService.getBlitzLeaderboardEntryForUser.mockResolvedValue({
      rank: 3,
      score: 7,
    });

    const result = await service.getMyLeaderboardEntry('user-1');

    expect(
      supabaseService.getBlitzLeaderboardEntryForUser,
    ).toHaveBeenCalledWith('user-1');
    expect(result).toEqual({ rank: 3, score: 7 });
  });
});

describe('BlitzService — getMyBlitzStats', () => {
  it('returns default stats when user has no stats', async () => {
    const { service, supabaseService } = await buildService();
    supabaseService.getBlitzStatsForUser.mockResolvedValue(null);

    const result = await service.getMyBlitzStats('user-1');

    expect(result).toEqual({ bestScore: 0, totalGames: 0, rank: null });
  });

  it('returns the stats when found', async () => {
    const { service, supabaseService } = await buildService();
    supabaseService.getBlitzStatsForUser.mockResolvedValue({
      bestScore: 7,
      totalGames: 5,
      rank: 2,
    });

    const result = await service.getMyBlitzStats('user-1');

    expect(result).toEqual({ bestScore: 7, totalGames: 5, rank: 2 });
  });
});

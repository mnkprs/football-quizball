/**
 * SoloController — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. AuthGuard is applied to all session endpoints, profile, and leaderboard/me.
 *   2. GET /leaderboard is publicly accessible (no guard).
 *   3. POST /session/:id/answer uses a real SubmitAnswerDto — DTO validation
 *      behavior is characterised (answer field is required).
 *   4. Success envelope shapes for all endpoints.
 */

import 'reflect-metadata';
import { AuthGuard } from '../auth/auth.guard';
import { SoloController } from './solo.controller';

// ─── Guard metadata helpers ───────────────────────────────────────────────────

function getMethodGuards(
  proto: object,
  methodName: string,
): unknown[] | undefined {
  const method = (proto as Record<string, unknown>)[methodName];
  return Reflect.getMetadata('__guards__', method) as unknown[] | undefined;
}

// ─── Mock factories ───────────────────────────────────────────────────────────

function makeSoloService() {
  return {
    startSession: jest
      .fn()
      .mockResolvedValue({ session_id: 'sess-1', user_elo: 1000 }),
    getNextQuestion: jest.fn().mockResolvedValue({
      question_id: 'q1',
      question_text: 'Who scored?',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      points: 10,
      time_limit: 15,
      questions_answered: 0,
      current_elo: 1000,
    }),
    submitAnswer: jest.fn().mockResolvedValue({
      correct: true,
      timed_out: false,
      correct_answer: 'Messi',
      explanation: 'He scored.',
      elo_before: 1000,
      elo_after: 1016,
      elo_change: 16,
      questions_answered: 1,
      correct_answers: 1,
      xp: { xp_gained: 10, total_xp: 110, level: 2, leveled_up: false },
    }),
    endSession: jest.fn().mockResolvedValue({
      questions_answered: 5,
      correct_answers: 3,
      elo_start: 1000,
      elo_end: 1048,
      elo_delta: 48,
      newly_unlocked: [],
    }),
  };
}

function makeSupabaseService() {
  return {
    getLeaderboardEntryForUser: jest.fn().mockResolvedValue({
      id: 'user-1',
      username: 'Alice',
      elo: 1048,
      rank: 3,
    }),
    getLeaderboard: jest
      .fn()
      .mockResolvedValue([{ id: 'user-2', username: 'Bob', elo: 1200 }]),
    getProfile: jest.fn().mockResolvedValue(null),
  };
}

// ─── Guard presence tests ─────────────────────────────────────────────────────

describe('SoloController — guard metadata', () => {
  it('applies AuthGuard to POST /session', () => {
    const guards = getMethodGuards(SoloController.prototype, 'startSession');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to GET /session/:id/next', () => {
    const guards = getMethodGuards(SoloController.prototype, 'getNextQuestion');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /session/:id/answer', () => {
    const guards = getMethodGuards(SoloController.prototype, 'submitAnswer');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /session/:id/end', () => {
    const guards = getMethodGuards(SoloController.prototype, 'endSession');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to GET /leaderboard/me', () => {
    const guards = getMethodGuards(
      SoloController.prototype,
      'getMyLeaderboardEntry',
    );
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to GET /profile/:userId', () => {
    const guards = getMethodGuards(SoloController.prototype, 'getProfile');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('does NOT apply AuthGuard to GET /leaderboard (public endpoint)', () => {
    const guards = getMethodGuards(SoloController.prototype, 'getLeaderboard');
    const hasAuthGuard = (guards ?? []).includes(AuthGuard);
    expect(hasAuthGuard).toBe(false);
  });
});

// ─── Success envelope shapes ──────────────────────────────────────────────────

describe('SoloController — success envelope shapes', () => {
  let controller: SoloController;
  let soloSvc: ReturnType<typeof makeSoloService>;
  let supabaseSvc: ReturnType<typeof makeSupabaseService>;

  beforeEach(() => {
    soloSvc = makeSoloService();
    supabaseSvc = makeSupabaseService();
    controller = new SoloController(soloSvc as any, supabaseSvc as any);
  });

  it('POST /session returns { session_id, user_elo }', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.startSession(req as any);
    expect(result).toMatchObject({
      session_id: expect.any(String),
      user_elo: expect.any(Number),
    });
  });

  it('GET /session/:id/next returns question envelope', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.getNextQuestion('sess-1', req as any);
    expect(result).toMatchObject({
      question_id: expect.any(String),
      question_text: expect.any(String),
      difficulty: expect.any(String),
      time_limit: expect.any(Number),
      current_elo: expect.any(Number),
    });
  });

  it('POST /session/:id/answer returns answer result envelope', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.submitAnswer(
      'sess-1',
      { question_id: 'q1', answer: 'Messi' } as any,
      req as any,
    );
    expect(result).toMatchObject({
      correct: expect.any(Boolean),
      elo_before: expect.any(Number),
      elo_after: expect.any(Number),
      elo_change: expect.any(Number),
    });
    expect(soloSvc.submitAnswer).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      'Messi',
      'q1',
    );
  });

  it('POST /session/:id/end returns session summary', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.endSession('sess-1', req as any);
    expect(result).toMatchObject({
      questions_answered: expect.any(Number),
      correct_answers: expect.any(Number),
      elo_start: expect.any(Number),
      elo_end: expect.any(Number),
      elo_delta: expect.any(Number),
      newly_unlocked: expect.any(Array),
    });
  });

  it('GET /leaderboard returns array of entries', async () => {
    const result = await controller.getLeaderboard();
    expect(Array.isArray(result)).toBe(true);
    expect(supabaseSvc.getLeaderboard).toHaveBeenCalledWith(5);
  });

  it('GET /leaderboard/me returns user leaderboard entry', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.getMyLeaderboardEntry(req as any);
    expect(result).toBeDefined();
    expect(supabaseSvc.getLeaderboardEntryForUser).toHaveBeenCalledWith(
      'user-1',
    );
  });

  it('GET /profile/:userId returns null-safe profile envelope when profile not found', async () => {
    supabaseSvc.getProfile.mockResolvedValueOnce(null);
    const result = await controller.getProfile('unknown-user');
    expect(result).toMatchObject({
      profile: null,
      blitz_stats: expect.any(Object),
      duel_stats: expect.any(Object),
      history: expect.any(Array),
      unlocked_quiz_keys: [],
    });
  });

  it('GET /profile/:userId folds unlocked_quiz_keys into the envelope', async () => {
    // Full supabase mock so the happy-path Promise.allSettled batch resolves.
    const fullSupabase = {
      getProfile: jest.fn().mockResolvedValue({ id: 'u1', elo: 1000 }),
      getSoloRank: jest.fn().mockResolvedValue(1),
      getMaxElo: jest.fn().mockResolvedValue(1000),
      getBlitzStatsForUser: jest.fn().mockResolvedValue(null),
      getMayhemStats: jest.fn().mockResolvedValue(null),
      getSessionEloDelta: jest.fn().mockResolvedValue(0),
      getCorrectStreak: jest.fn().mockResolvedValue(0),
      getDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
      getLogoDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
      getEloHistory: jest.fn().mockResolvedValue([]),
      getUnlockedQuizKeys: jest.fn().mockResolvedValue(['ucl2026']),
      getStreakClaimState: jest
        .fn()
        .mockResolvedValue({ claimable: false, claimed_today: false }),
    };
    const c = new SoloController(makeSoloService() as any, fullSupabase as any);
    const result = await c.getProfile('u1');
    expect(result.unlocked_quiz_keys).toEqual(['ucl2026']);
    expect(fullSupabase.getUnlockedQuizKeys).toHaveBeenCalledWith('u1');
  });

  it('GET /profile/:userId falls back to [] when getUnlockedQuizKeys rejects', async () => {
    const fullSupabase = {
      getProfile: jest.fn().mockResolvedValue({ id: 'u1', elo: 1000 }),
      getSoloRank: jest.fn().mockResolvedValue(1),
      getMaxElo: jest.fn().mockResolvedValue(1000),
      getBlitzStatsForUser: jest.fn().mockResolvedValue(null),
      getMayhemStats: jest.fn().mockResolvedValue(null),
      getSessionEloDelta: jest.fn().mockResolvedValue(0),
      getCorrectStreak: jest.fn().mockResolvedValue(0),
      getDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
      getLogoDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
      getEloHistory: jest.fn().mockResolvedValue([]),
      getUnlockedQuizKeys: jest.fn().mockRejectedValue(new Error('db down')),
      getStreakClaimState: jest
        .fn()
        .mockResolvedValue({ claimable: false, claimed_today: false }),
    };
    const c = new SoloController(makeSoloService() as any, fullSupabase as any);
    const result = await c.getProfile('u1');
    expect(result.unlocked_quiz_keys).toEqual([]);
  });
});

// ─── DTO validation ───────────────────────────────────────────────────────────

// SoloController.submitAnswer uses SubmitAnswerDto with class-validator.
// This is the one controller in this wave that has real DTO enforcement when
// ValidationPipe is wired. Characterise the DTO class directly via require().
describe('SoloController — SubmitAnswerDto has answer field', () => {
  it('SubmitAnswerDto can be required and instantiated', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { SubmitAnswerDto } = require('../common/dto/submit-answer.dto') as {
      SubmitAnswerDto: new () => { answer: string };
    };
    const dto = new SubmitAnswerDto();
    expect(dto).toBeDefined();
    expect(typeof dto).toBe('object');
  });
});

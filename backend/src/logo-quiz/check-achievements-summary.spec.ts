import { LogoQuizService } from './logo-quiz.service';

/**
 * LogoQuizService.checkAchievements — verifies that a logo_solo summary row
 * is inserted with the correct payload when the frontend calls
 * POST /api/logo-quiz/check-achievements at session end, and that the
 * skip-when-zero guard prevents polluting the matview with empty sessions
 * (e.g. user opens logo quiz and immediately quits).
 */
describe('LogoQuizService.checkAchievements — solo_session_summaries write', () => {
  const makeService = (overrides: Partial<{
    insertSummary: jest.Mock;
    profile: unknown;
  }> = {}) => {
    const insertSummary = overrides.insertSummary ?? jest.fn().mockResolvedValue(undefined);
    const supabaseStub = {
      insertSoloSessionSummary: insertSummary,
      getProfile: jest.fn().mockResolvedValue(overrides.profile ?? null),
      updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 0 }),
      addModePlayed: jest.fn().mockResolvedValue(['logo_quiz']),
    };
    const achievementsStub = {
      checkAndAward: jest.fn().mockResolvedValue([]),
      getByIds: jest.fn().mockResolvedValue([]),
    };
    const closed = new Set<string>();
    const redisStub = {
      get: jest.fn(async (key: string) =>
        key === 'logo:streak_max:user-1:sess-12345' ? 7 : undefined,
      ),
      setNX: jest.fn(async (key: string) => !closed.has(key) && !!closed.add(key)),
    };

    const service = new (LogoQuizService as unknown as new (...args: unknown[]) => unknown)(
      supabaseStub, achievementsStub, null, redisStub, null, null,
    ) as unknown as LogoQuizService;

    return { service, insertSummary, supabaseStub, achievementsStub };
  };

  it('writes a logo_solo summary when the session had answers', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 8, 12, 45);

    expect(insertSummary).toHaveBeenCalledTimes(1);
    expect(insertSummary).toHaveBeenCalledWith({
      user_id: 'user-1',
      mode: 'logo_solo',
      questions_answered: 12,
      correct_count: 8,
      max_streak: 0,
      elo_delta: 45,
    });
  });

  it('skips the summary write when sessionAnswered is 0 (empty-session guard)', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 0, 0, 0);

    expect(insertSummary).not.toHaveBeenCalled();
  });

  it('does NOT break the achievement flow when the summary insert fails', async () => {
    const failingInsert = jest.fn().mockRejectedValue(new Error('row level security blocked'));
    const { service } = makeService({ insertSummary: failingInsert });

    // checkAchievements must return a normal achievements payload even when
    // the fire-and-forget summary write rejects. The rejection is swallowed
    // via `.catch(() => {})` inside the service.
    const result = await service.checkAchievements('user-1', 5, 10, 20);
    expect(result).toEqual({ newly_unlocked: [] });
  });

  it('stores max_streak: 0 for old clients that send no session_id', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 10, 10, 0);

    expect(insertSummary).toHaveBeenCalledWith(
      expect.objectContaining({ max_streak: 0 }),
    );
  });

  it('stores the server-counted session max streak when a session_id is sent', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 10, 10, 0, 'sess-12345');

    expect(insertSummary).toHaveBeenCalledWith(
      expect.objectContaining({ max_streak: 7 }),
    );
  });

  it('a retried close with the same session_id writes no second summary and replies normally', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 10, 10, 0, 'sess-12345');
    const repeat = await service.checkAchievements('user-1', 10, 10, 0, 'sess-12345');

    expect(insertSummary).toHaveBeenCalledTimes(1);
    expect(repeat).toEqual({ newly_unlocked: [] });
  });

  it('passes the higher per-mode best streak and no currentElo to the achievement check', async () => {
    const { service, achievementsStub } = makeService({
      profile: {
        logo_quiz_elo: 2500,
        logo_quiz_correct: 3,
        logo_quiz_best_streak: 6,
        logo_quiz_hardcore_best_streak: 11,
      },
    });
    await service.checkAchievements('user-1', 2, 4, 0);

    const ctx = achievementsStub.checkAndAward.mock.calls[0][1];
    expect(ctx.logoBestStreak).toBe(11);
    expect(ctx).not.toHaveProperty('currentElo');
  });
});

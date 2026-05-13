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

    const service = new (LogoQuizService as unknown as new (...args: unknown[]) => unknown)(
      supabaseStub, null, achievementsStub, null, null, null,
    ) as unknown as LogoQuizService;

    return { service, insertSummary, supabaseStub };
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

  it('hardcodes max_streak: 0 for logo_solo rows (matview does not read it today)', async () => {
    const { service, insertSummary } = makeService();
    await service.checkAchievements('user-1', 10, 10, 0);

    expect(insertSummary).toHaveBeenCalledWith(
      expect.objectContaining({ max_streak: 0 }),
    );
  });
});

import type { SupabaseService } from '../../src/supabase/supabase.service';

/**
 * Factory returning a typed `Partial<SupabaseService>` with `jest.fn()` per
 * method our services actually call. Defaults are safe — methods that return
 * nothing resolve to undefined, lookups resolve to null, lists resolve to [].
 *
 * Specs override only what they care about:
 *
 *   const supabase = makeSupabaseMock({
 *     getProfile: jest.fn().mockResolvedValue(makeProfile({ elo: 1500 })),
 *   });
 *
 * Add new methods here as services grow — keep the surface aligned with
 * what's actually exercised, not the entire 80+ method service.
 */
export function makeSupabaseMock(
  overrides: Partial<jest.Mocked<SupabaseService>> = {},
): jest.Mocked<Partial<SupabaseService>> {
  const base = {
    // Profile + identity
    getProfile: jest.fn().mockResolvedValue(null),
    getMaxElo: jest.fn().mockResolvedValue(null),
    getProStatus: jest.fn().mockResolvedValue(null),
    setProStatus: jest.fn().mockResolvedValue(undefined),

    // Solo / ELO
    updateElo: jest.fn().mockResolvedValue(undefined),
    insertEloHistory: jest.fn().mockResolvedValue(undefined),
    insertSoloSessionSummary: jest.fn().mockResolvedValue(undefined),
    getSoloRank: jest.fn().mockResolvedValue(null),
    getEloHistory: jest.fn().mockResolvedValue([]),
    getSessionEloDelta: jest.fn().mockResolvedValue(0),
    getCorrectStreak: jest.fn().mockResolvedValue(0),
    incrementGamesPlayed: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),

    // Leaderboards
    getLeaderboard: jest.fn().mockResolvedValue([]),
    getLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getLogoQuizLeaderboard: jest.fn().mockResolvedValue([]),
    getLogoQuizHardcoreLeaderboard: jest.fn().mockResolvedValue([]),
    getDuelLeaderboard: jest.fn().mockResolvedValue([]),
    getLogoDuelLeaderboard: jest.fn().mockResolvedValue([]),
    getBlitzLeaderboard: jest.fn().mockResolvedValue([]),
    getMayhemLeaderboard: jest.fn().mockResolvedValue([]),

    // Duel
    incrementDailyDuel: jest.fn().mockResolvedValue(0),
    checkDuelQuota: jest.fn().mockResolvedValue(null),
    consumeDuelTrial: jest.fn().mockResolvedValue(0),
    recordDuelNoShow: jest.fn().mockResolvedValue(null),
    getDuelQueueBlockedUntil: jest.fn().mockResolvedValue(null),
    getDailyDuelsRemaining: jest.fn().mockResolvedValue(1),

    // Mayhem / Blitz / BR
    getMayhemStats: jest.fn().mockResolvedValue(null),
    upsertMayhemStats: jest.fn().mockResolvedValue(undefined),
    getMayhemRank: jest.fn().mockResolvedValue(1),
    countBlitzPool: jest.fn().mockResolvedValue(0),
    countUserSeenBlitz: jest.fn().mockResolvedValue(0),
    upsertMaxBlitzScore: jest.fn().mockResolvedValue(undefined),
    getBlitzStatsForUser: jest.fn().mockResolvedValue(null),
    incrementBattleRoyaleTrial: jest.fn().mockResolvedValue(undefined),

    // Achievements
    getAchievements: jest.fn().mockResolvedValue([]),

    // Raw client (rarely needed — tests should mock at service boundary)
    getServiceClient: jest.fn(),
  } as unknown as jest.Mocked<Partial<SupabaseService>>;

  return Object.assign(base, overrides);
}

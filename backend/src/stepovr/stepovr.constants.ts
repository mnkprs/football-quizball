/**
 * StepOvr Points — soft currency earned by keeping the daily-login streak and
 * spent to unlock themed event-quizzes. Mirrors xp.constants.ts.
 *
 * Earn is flat per streak-day, credited once/day from
 * SupabaseService.updateDailyStreak() on the same `awarded_today` boundary as the
 * daily_streak XP. Per-quiz unlock COST is server-authoritative and lives in the
 * event-quiz registry (EventQuizDbConfig.pointsCost) — never here, never the client.
 */
export const POINTS_VALUES = {
  /** Points credited each day the daily-login streak is kept (once/day). */
  DAILY_LOGIN: 10,

  // Monetization v2 (docs/MONETIZATION_PLAN.md §1–§3). Anchor: 1 Point ≈ 1¢.
  /** Points per fully-watched rewarded ad (SSV-verified, /api/ads/ssv/points). */
  AD_REWARD: 20,
  /** Max rewarded-ad credits per user per day (enforced in grant_points_from_ad). */
  AD_REWARD_DAILY_CAP: 5,
  /** Points cost of the "+10 free logos" unlock (was: one rewarded ad). */
  LOGO_UNLOCK_COST: 20,
  /** Points cost of "+1 duel today" (was: one SSV-verified rewarded ad). */
  DUEL_BONUS_COST: 20,
} as const;

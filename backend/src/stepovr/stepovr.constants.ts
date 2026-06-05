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
} as const;

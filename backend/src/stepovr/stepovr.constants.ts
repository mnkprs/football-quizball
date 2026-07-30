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

/**
 * Consumable Points-pack IAP catalog: store product id → Points credited.
 * Server-authoritative — the client never sends an amount.
 *
 * Monetization v3 ladder (advisory §5 — replaced the v2 250/700/1500/3400
 * SKUs before any store-console setup, so no store migration was needed):
 * $0.99/$1.99/$4.99/$9.99/$19.99, ¢/pt strictly improving up the ladder
 * (1.00 → 0.71), bonuses framed against the 1pt ≈ 1¢ base rate of the $0.99
 * starter. $19.99 stays the pre-launch ceiling — add a bigger SKU only after
 * soft-launch data shows repeat-purchase whales.
 *
 *   stepovr_points_100  $0.99  1.00¢/pt   base — starter/icebreaker
 *   stepovr_points_210  $1.99  0.95¢/pt   +5%
 *   stepovr_points_550  $4.99  0.91¢/pt   +10% — MOST POPULAR
 *   stepovr_points_1200 $9.99  0.83¢/pt   +20% — BEST VALUE
 *   stepovr_points_2800 $19.99 0.71¢/pt   +40% — full loadout
 */
export const POINTS_PACKS: Record<string, number> = {
  stepovr_points_100: 100,
  stepovr_points_210: 210,
  stepovr_points_550: 550,
  stepovr_points_1200: 1200,
  stepovr_points_2800: 2800,
};

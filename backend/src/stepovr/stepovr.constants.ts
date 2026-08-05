/**
 * Stepover Points — soft currency earned by keeping the daily-login streak and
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
  /**
   * Max rewarded ads per user per day — the SHARED pool across points-ads AND
   * power-charge grants (Monetization v3 advisory §4: charge ads cannibalize
   * the points-ad budget, never stack on top). Enforced in grant_points_from_ad
   * and grant_power_charge_from_ad.
   */
  AD_REWARD_DAILY_CAP: 5,
  /**
   * Of the AD_REWARD_DAILY_CAP shared pool, at most this many may be +1-charge
   * grants (/api/ads/ssv/power). Enforced in grant_power_charge_from_ad.
   * Health metric to watch: if ad-rescue exceeds 30–40% of charge acquisition,
   * drop this to 1 (advisory §4).
   */
  POWER_AD_DAILY_CAP: 2,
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

/**
 * Powers a rewarded ad may fund with a +1 charge (Monetization v3 Phase 3,
 * advisory §4): the cheap (≤50pt) powers only. skip/second_chance are
 * per-duel-scarce and must NEVER be ad-fundable. The same allowlist is
 * enforced in SQL inside grant_power_charge_from_ad — this constant gates the
 * intent endpoint so an invalid intent is rejected before any ad is shown.
 */
export const AD_FUNDABLE_POWERS = [
  'fifty_fifty',
  'double_points',
  'letter_reveal',
] as const;
export type AdFundablePower = (typeof AD_FUNDABLE_POWERS)[number];

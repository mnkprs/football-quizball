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

/**
 * Pro ↔ Points link (migration 20260825000000_pro_points_bonus.sql).
 *
 * PRO_FAUCET_BONUS_PCT is a DISPLAY mirror of the rate baked into the SQL
 * helper `pro_faucet_bonus` (ceil(base × 50%), applied to streak claim,
 * rewarded ad and quiz drip as a separate 'pro_bonus' ledger row). Change the
 * SQL first; this constant only feeds copy and response shaping.
 */
export const PRO_FAUCET_BONUS_PCT = 50;

/** Pro plan tiers, keyed the same way the welcome-grant ledger key is. */
export type ProTier = 'monthly' | 'yearly' | 'lifetime';

/**
 * One-time Points credited when Pro is FIRST activated on an account, by tier
 * (Monetization v2 §4 "Pro value fence" + the 2026-08-25 decision to link Pro
 * to the currency). Server-authoritative — the client never sends an amount.
 *
 * Sizing rule: every grant stays UNDER the Points-pack equivalent of the plan
 * price so Pro never dominates the pack ladder ($2.99/mo → 100 = the $0.99
 * pack; $14.99/yr → 500 ≈ the $4.99 pack; $29.99 lifetime → 1,000 < the
 * $9.99 pack). Yearly's larger grant is the deliberate annual-mix lever
 * (launch gate: ≥60% annual).
 *
 * Ledger key 'pro_welcome:{user}:{tier}' — once per user per tier, forever:
 * a churn-and-return on the same tier never re-grants, an upgrade to a NEW
 * tier (monthly → lifetime) does. Store refunds claw it back via
 * revoke_pro_welcome (exactly the original delta, negative row).
 */
export const PRO_WELCOME_POINTS: Record<ProTier, number> = {
  monthly: 100,
  yearly: 500,
  lifetime: 1000,
};

/**
 * Store product id → welcome tier. Legacy ids stay mapped so a refund
 * notification for an old SKU still resolves the tier to claw back.
 */
export const PRO_PRODUCT_TIERS: Record<string, ProTier> = {
  stepovr_pro_monthly_v2: 'monthly',
  stepovr_pro_monthly: 'monthly',
  stepovr_pro_yearly: 'yearly',
  stepovr_pro_lifetime_v2: 'lifetime',
  stepovr_pro_lifetime: 'lifetime',
};

/** Resolve the welcome tier for a product id (null = not a Pro plan). */
export function proTierForProduct(
  productId: string | null | undefined,
): ProTier | null {
  if (!productId) return null;
  return PRO_PRODUCT_TIERS[productId] ?? null;
}

/** The idempotency key of a user's welcome grant for a tier. */
export function proWelcomeKey(userId: string, tier: ProTier): string {
  return `pro_welcome:${userId}:${tier}`;
}

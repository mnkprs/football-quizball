/**
 * Pro ↔ Stepover Points link — DISPLAY mirrors of the server-authoritative
 * values (backend `stepovr.constants.ts` PRO_WELCOME_POINTS /
 * PRO_FAUCET_BONUS_PCT, and the SQL helper `pro_faucet_bonus` in migration
 * 20260825000000_pro_points_bonus.sql). The client never sends an amount and
 * never computes a balance; these only feed paywall / streak copy. Change the
 * backend first, then these, so the paywall never promises what the server
 * doesn't pay.
 */

/** Pro's bonus on every EARNED faucet credit (streak claim, rewarded ad, quiz drip). */
export const PRO_FAUCET_BONUS_PCT = 50;

/** One-time Points credited when Pro is first activated on an account, by plan. */
export const PRO_WELCOME_POINTS = {
  monthly: 100,
  yearly: 500,
  lifetime: 1000,
} as const;

/** The Pro bonus a base faucet amount earns (ceil, mirroring the SQL). */
export function proFaucetBonus(base: number): number {
  if (base <= 0) return 0;
  return Math.ceil((base * PRO_FAUCET_BONUS_PCT) / 100);
}

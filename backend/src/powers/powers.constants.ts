/**
 * Powers catalog (Monetization v2 Phase 4 — docs/MONETIZATION_PLAN.md §2).
 * Charge bundle prices in StepOvr Points (anchor: 1 Point ≈ 1¢), ~15% off at
 * ×5 and ~30% off at ×15. `available:false` powers are visible in the catalog
 * (UI shows them as coming soon) but cannot be recharged or used yet — never
 * sell what isn't wired server-side.
 */
export type PowerKey =
  | 'fifty_fifty'
  | 'double_points'
  | 'letter_reveal'
  | 'time_plus'
  | 'skip'
  | 'second_chance';

export interface PowerDef {
  /** Points per bundle size. */
  bundles: Record<1 | 5 | 15, number>;
  /** Wired server-side and purchasable. */
  available: boolean;
  /** Modes the power may be used in. Hardcore is NEVER listed. */
  modes: ReadonlyArray<'solo' | 'logo_quiz'>;
}

export const POWER_CATALOG: Record<PowerKey, PowerDef> = {
  fifty_fifty: {
    bundles: { 1: 40, 5: 170, 15: 420 },
    available: true,
    modes: ['solo'],
  },
  double_points: {
    bundles: { 1: 50, 5: 210, 15: 525 },
    available: true,
    modes: ['solo', 'logo_quiz'],
  },
  letter_reveal: {
    bundles: { 1: 35, 5: 150, 15: 370 },
    available: true,
    modes: ['logo_quiz'],
  },
  time_plus: {
    bundles: { 1: 30, 5: 130, 15: 315 },
    available: false,
    modes: [],
  },
  skip: {
    bundles: { 1: 60, 5: 255, 15: 630 },
    available: false,
    modes: [],
  },
  second_chance: {
    bundles: { 1: 75, 5: 320, 15: 790 },
    available: false,
    modes: [],
  },
} as const;

/** Points granted per completed quiz session (doubled by double_points). */
export const QUIZ_DRIP_POINTS = 5;
/**
 * Richer drip for solo-hardcore sessions — the no-powers compensation
 * (advisory §1). Gated on ≥5 CORRECT answers at the callsite (not merely
 * answered: free-text accepts any string, so an answered-count gate is
 * farmable with garbage submissions). Never doubled — hardcore has no powers.
 */
export const HARDCORE_DRIP_POINTS = 8;
/** Max drip-granting sessions per day (enforced in grant_quiz_drip; the cap
 *  pool is shared across all modes). */
export const QUIZ_DRIP_DAILY_CAP = 3;

/** TTL for per-question power markers + the one-game 2x flag (matches the
 *  logo-quiz SERVED_KEY_TTL_SEC reasoning: survives reveal pauses). */
export const POWER_MARK_TTL_SEC = 1800;

/**
 * TTL for the SOLO 2x arm. Founder ruling (advisory §1): a 2x charge is
 * reserved at arm and consumed only when it fires on a correct answer — the
 * arm therefore persists across sessions (an unfired 2x simply fires in the
 * player's next normal session) instead of silently expiring with the game.
 * 30 days is "effectively until fired" without leaking keys forever.
 */
export const DOUBLE_ARM_SOLO_TTL_SEC = 30 * 24 * 3600;

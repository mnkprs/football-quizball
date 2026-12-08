import { api } from '../lib/supabase';

/**
 * backend/src/powers/powers.constants.ts. The app uses fifty_fifty and double_points (Solo), letter_reveal and
 * league_clue ("Clue", Logo Quiz).
 */
export type PowerKey = 'fifty_fifty' | 'double_points' | 'letter_reveal' | 'league_clue' | 'time_plus' | 'skip' | 'second_chance';

/** Charges bought per recharge. */
export type RechargeBundle = 1 | 5 | 15;

export type PowerDef = {
  /** Stepover Points per recharge size. */
  bundles: Record<RechargeBundle, number>;
  /** False: shown as coming soon, cannot be recharged or used. */
  available: boolean;
  modes: string[];
};

/**
 * GET /api/powers. A Power with no row is missing from `charges`: read it as 0. The catalog lists only the Powers
 * the server knows: a server from before Clue has no `league_clue` (use `offered`).
 */
export type Powers = { charges: Partial<Record<PowerKey, number>>; catalog: Partial<Record<PowerKey, PowerDef>> };

/** The app's two modes with Powers (the server's solo normal and normal Logo Quiz). */
export type PowerMode = 'solo' | 'logo_quiz';

/** Whether the catalog offers a Power on a mode: listed, available, and the mode among its modes. */
export function offered(catalog: Powers['catalog'] | null, power: PowerKey, mode: PowerMode): boolean {
  const def = catalog?.[power];
  return !!def?.available && def.modes.includes(mode);
}

/** league_clue: where the crest's club plays. Never both null unless `national`. */
export type Clue = { league: string | null; country: string | null; national: boolean };

/** POST /api/powers/use. */
export type UsePowerResult = {
  power: PowerKey;
  /** Charges left. -1: no charge was spent (a repeat, or 2x already on) and the count is unknown: re-read getPowers. */
  charges: number;
  /** fifty_fifty: the two wrong options the server removed. */
  removed?: string[];
  /** fifty_fifty: the two options left, shuffled. */
  choices?: string[];
  /** letter_reveal: letters of the answer by index. */
  revealed?: { index: number; char: string }[];
  /** league_clue: where the club plays. */
  clue?: Clue;
};

/** POST /api/powers/recharge. */
export type RechargeResult = { charges: number; remaining_points: number };

/** The 409 POST /api/powers/use answers when the player holds no charge: `e.code === 'no_charges'` on the ApiError. */
export type NoCharges = { error: 'no_charges' };

/** Also writes the starter charges on a player's first read, so call it before the first use. */
export function getPowers(): Promise<Powers> {
  return api('/api/powers');
}

/**
 * Spends one charge and applies the Power on the server. `questionId` is required for fifty_fifty (Solo's
 * question_id), letter_reveal and league_clue (the Logo Quiz crest id). The same Power on the same question again costs nothing.
 * Named activatePower, not usePower, because a use- name is read as a React hook.
 */
export function activatePower(p: { power: PowerKey; mode: PowerMode; questionId?: string }): Promise<UsePowerResult> {
  return api('/api/powers/use', { body: p });
}

/** Buys charges with Stepover Points. Reuse `requestId` on a retry: the server then replays instead of charging again. */
export function rechargePower(p: { power: PowerKey; bundle: RechargeBundle; requestId: string }): Promise<RechargeResult> {
  return api('/api/powers/recharge', { body: p });
}

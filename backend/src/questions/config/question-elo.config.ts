/**
 * Learned per-question difficulty Elo (`question_pool.question_elo` /
 * `elo_games`), written by the `update_question_elo` RPC
 * (20260625000000_question_elo_loop.sql) behind ENABLE_QUESTION_ELO_LOOP.
 * Trivia only — for LOGO_QUIZ the same column is an unrelated composite
 * free-pool gate and the RPC refuses to touch it.
 */
import { CATEGORY_FIXED_DIFFICULTY } from './category.config';

/**
 * Rated games a question needs before its measured Elo outranks the frozen
 * generation-time prediction. 30 = the RPC's first K knee (32 → 16); below it
 * the value is still dominated by the flat band seed.
 *
 * Single source for every consumer — the two writers fight over the same rows
 * if they disagree: scripts/recalibrate-question-elo-bands.ts re-bands past this
 * threshold, MigratePoolDifficultyService must stop re-scoring past it, and
 * scripts/report-difficulty-calibration.ts reports on the same cut.
 */
export const MATURE_ELO_GAMES = 30;

/**
 * Maturity shrinkage for provisional learned ratings (question-Elo flag
 * prereq, adversarial review of PR #358). THE formula — documented here
 * because this is where it lives:
 *
 *   effective = bandSeed + (learned - bandSeed) * min(1, elo_games / MATURE_ELO_GAMES)
 *
 * A learned question_elo with few rated games is mostly noise around the flat
 * band seed it started from, so it must not steer player ELO at full
 * strength: the blend walks linearly from the band seed (0 games) to the
 * learned value (MATURE_ELO_GAMES games), after which the measurement stands
 * on its own. Missing/unknown elo_games (old serialized sessions, a draw RPC
 * predating 20260811020000) counts as 0 — failing toward the band seed is
 * the safe prior. Consumed by SoloService.submitAnswer behind
 * ENABLE_QUESTION_ELO_LOOP; bandSeed there is DIFFICULTY_ELO[difficulty].
 */
export function shrinkProvisionalQuestionElo(
  bandSeed: number,
  learnedElo: number,
  eloGames: number | null | undefined,
): number {
  const games = Math.max(0, eloGames ?? 0);
  const maturity = Math.min(1, games / MATURE_ELO_GAMES);
  return Math.round(bandSeed + (learnedElo - bandSeed) * maturity);
}

/**
 * Categories whose question_elo is NOT a difficulty measurement on the band
 * scale: LOGO_QUIZ stores an unrelated composite free-pool gate there
 * (get_free_logo_cutoff), which update_question_elo refuses to touch.
 */
export const ELO_GATE_CATEGORY = 'LOGO_QUIZ';

/** Not served through the rated solo/duel band system at all. */
export const ELO_UNRATED_CATEGORIES: ReadonlySet<string> = new Set(['NEWS', 'MAYHEM']);

/**
 * Difficulty is a product decision baked into board slots
 * (CATEGORY_DIFFICULTY_SLOTS), not a prediction to be corrected. Derived from
 * CATEGORY_FIXED_DIFFICULTY so the set cannot drift if product fixes another
 * category's difficulty.
 */
export const ELO_FIXED_DIFFICULTY_CATEGORIES: ReadonlySet<string> = new Set(
  Object.keys(CATEGORY_FIXED_DIFFICULTY),
);

export type EloRecalibrationExclusion = 'GATE' | 'UNRATED' | 'FIXED_DIFFICULTY';

/**
 * Why the elo re-bander refuses this category, or null if it owns it.
 * Callers that only need the yes/no answer use isEloRecalibratable; the reason
 * exists so operator-facing output can keep per-reason skip counts.
 */
export function eloRecalibrationExclusion(
  category: string,
): EloRecalibrationExclusion | null {
  if (category === ELO_GATE_CATEGORY) return 'GATE';
  if (ELO_UNRATED_CATEGORIES.has(category)) return 'UNRATED';
  if (ELO_FIXED_DIFFICULTY_CATEGORIES.has(category)) return 'FIXED_DIFFICULTY';
  return null;
}

/**
 * SINGLE SOURCE for "does scripts/recalibrate-question-elo-bands.ts own this
 * category's difficulty label". Three consumers must agree or rows fall into a
 * maintenance gap: the recalibrator (which writer runs), MigratePoolDifficulty-
 * Service (which rows it must stop re-scoring — everything else here is that
 * pass's responsibility, and its ONLY maintainer), and
 * scripts/report-difficulty-calibration.ts (whose section C queue must count
 * exactly the rows the recalibrator would move).
 *
 * Categories the recalibrator refuses still accumulate question_elo — PLAYER_ID
 * and HIGHER_OR_LOWER are drawn by solo hardcore and duel, and
 * update_question_elo only exempts LOGO_QUIZ — so a mature elo on those rows is
 * NOT evidence that anything re-banded them.
 */
export function isEloRecalibratable(category: string): boolean {
  return eloRecalibrationExclusion(category) === null;
}

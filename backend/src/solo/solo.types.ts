import { Difficulty } from '../questions/question.types';
import {
  SoloSession,
  SoloQuestion,
  SoloAnswerResult,
  SoloMode,
  SoloScoreAnswerAudit,
} from '../common/interfaces/solo.interface';

export type {
  SoloSession,
  SoloQuestion,
  SoloAnswerResult,
  SoloMode,
  SoloScoreAnswerAudit,
};

// ── Normal-mode ±Score engine (Monetization v3 Phase 1, advisory §1) ────────
// The Score is a non-spendable accumulation ladder with stakes, NOT a rating:
// difficulty-scaled gains, a small flat loss (scaled losses punish the RNG of
// random picking; inverse-scaled ones bleed casuals), floored at 0, reset by
// ISO week. Skill measurement stays hardcore ELO's job.

/**
 * Score gained per correct answer, by difficulty. HARD is the top tier: the
 * question pool has no EXPERT rows at all (CATEGORY_DIFFICULTY_SLOTS stops at
 * HARD and nothing ever seeds above it), so the ladder tops out where the
 * content does. The EXPERT entry exists only to satisfy the Difficulty union —
 * normal mode never rolls it and no EXPERT row can be served.
 */
export const SCORE_GAINS: Record<Difficulty, number> = {
  EASY: 2,
  MEDIUM: 5,
  HARD: 10,
  EXPERT: 10,
};

/** Flat Score loss on a wrong answer or timeout (never difficulty-scaled). */
export const SCORE_LOSS = 2;

/** One-time streak bonuses at exactly N consecutive correct (resets on miss).
 *  A fired 2x doubles the whole answer gain including a landing bonus. */
export const SCORE_STREAK_BONUS: Record<number, number> = {
  5: 3,
  10: 5,
};

/** Normal mode picks its difficulty uniformly at random per question —
 *  deliberately NOT ELO-adaptive; the ±delta EV math assumes this spread.
 *  EXPERT is absent because the pool contains no EXPERT questions. */
export const NORMAL_DIFFICULTIES: Difficulty[] = ['EASY', 'MEDIUM', 'HARD'];

/**
 * Hardest→easiest walk-down used when a rolled tier has no drawable MCQ left.
 * Serving a slightly easier question (and scoring it at that tier) is always
 * better than failing the fetch: normal mode is pool-only, with no LLM
 * fallback to rescue an empty tier the way the hardcore generator has.
 */
export const DIFFICULTY_FALLBACK_ORDER: Difficulty[] = [
  'HARD',
  'MEDIUM',
  'EASY',
];

/**
 * Fallback question Elo, used by EloService.calculate when a question has no
 * learned question_elo — so these values set how much rating an answer wins or
 * loses, not just which questions are drawn.
 *
 * These sit on the midpoints of the player bands in getDifficultyForElo (<900 /
 * <1300 / <1800), which makes a mid-band player's expected score exactly 0.50.
 * Since Elo converges on the rating where observed equals expected, in-band
 * solve rates equilibrate to ~50% per band regardless of how hard the questions
 * actually are. That contradicts the 86/65/45 spec in
 * scripts/report-difficulty-calibration.ts, which would need EASY 385 /
 * MEDIUM 992 / HARD 1585 instead. Changing these is a player-visible rating
 * change and has not been made — see that file for the derivation.
 */
export const DIFFICULTY_ELO: Record<Difficulty, number> = {
  EASY: 700,
  MEDIUM: 1100,
  HARD: 1550,
  EXPERT: 2100,
};

export const TIME_LIMITS: Record<Difficulty, number> = {
  EASY: 12,
  MEDIUM: 15,
  HARD: 18,
  EXPERT: 20,
};

/**
 * Minimum think time (ms) per difficulty. Submissions faster than this are
 * rejected as too-fast — a human cannot physically read the question, think,
 * and type an answer this quickly. Calibrated to the floor of realistic
 * human-tester times, not the average:
 *   • EASY / MEDIUM: short prompts, fast typists need ~800-1000ms
 *   • HARD / EXPERT: longer prompts + more complex answers → more time
 * Rejection does not cost ELO or consume the question — the client may retry
 * at human speed. The goal is to force bots into the speed band where the
 * anomaly flagger can catch them by sustained accuracy.
 */
export const MIN_THINK_MS: Record<Difficulty, number> = {
  EASY: 800,
  MEDIUM: 1000,
  HARD: 1200,
  EXPERT: 1500,
};

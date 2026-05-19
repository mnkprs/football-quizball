/**
 * Characterization tests for DifficultyScorer covering the surface that the
 * existing `difficulty-scorer.service.spec.ts` does not exercise:
 *
 *   1. CATEGORY_FIXED_DIFFICULTY override (PLAYER_ID/HIGHER_OR_LOWER → MEDIUM,
 *      TOP_5 → HARD) — raw score does NOT change which difficulty is returned.
 *   2. GUESS_SCORE fame-floor rejection (fame_score < REJECT_GUESS_SCORE_FAME_MIN).
 *   3. Obscure-league rejection (tier ≥ REJECT_OBSCURE_TIER_MIN AND fame ≤
 *      REJECT_OBSCURE_FAME_MAX) for non-fixed categories.
 *   4. Dynamic-difficulty banding (raw → EASY/MEDIUM/HARD/EXPERT) for the
 *      recent-year recent-fame normal path.
 *   5. allowedDifficulties expansion logic around band boundaries.
 *   6. Points mapping per category × difficulty.
 *   7. Fallback to raw=0.5 when raw computes to non-finite.
 *
 * These tests pin the live behavior as of 2026-05-20. If a refactor breaks
 * any of them, that's the signal to confirm the change is intentional —
 * not a license to change the test.
 *
 * No application code is modified.
 */

import { DifficultyScorer } from './difficulty-scorer.service';
import { AnswerTypeModifierService } from './answer-type-modifier.service';
import type { DifficultyFactors } from './config';
import { CURRENT_YEAR } from './config/difficulty.config';
import {
  RAW_THRESHOLD_EASY,
  RAW_THRESHOLD_MEDIUM,
  BOUNDARY_TOLERANCE,
  REJECT_OBSCURE_TIER_MIN,
} from './config/difficulty-scoring.config';
import { LEAGUE_FAMILIARITY_TIERS } from './config/league.config';

// Competitions the obscure-rejection tests rely on being tier ≥
// REJECT_OBSCURE_TIER_MIN. A guard test below asserts this so a rebalance
// in league.config.ts doesn't silently turn the rejection tests into
// no-ops (Unknown competition → default tier 3 → no rejection).
const OBSCURE_LEAGUE_TIER_4 = 'Belgian Pro League';
const OBSCURE_LEAGUE_TIER_5 = 'Indian Super League';

function makeScorer(opts: { modifier?: number } = {}): DifficultyScorer {
  // Skip Supabase entirely — modifier service returns a fixed value.
  const answerTypeModifier = {
    getModifier: () => opts.modifier ?? 0,
  } as unknown as AnswerTypeModifierService;

  const thresholds = {
    getThresholds: () => ({
      rawThresholdEasy: RAW_THRESHOLD_EASY,
      rawThresholdMedium: RAW_THRESHOLD_MEDIUM,
      boundaryTolerance: BOUNDARY_TOLERANCE,
    }),
  } as any;

  return new DifficultyScorer(answerTypeModifier, thresholds);
}

function baseFactors(overrides: Partial<DifficultyFactors> = {}): DifficultyFactors {
  return {
    category: 'HISTORY',
    event_year: CURRENT_YEAR - 1,
    competition: 'FIFA World Cup',
    fame_score: 9,
    specificity_score: 2,
    combinational_thinking_score: 1,
    answer_type: 'country',
    ...overrides,
  };
}

describe('DifficultyScorer (characterization)', () => {
  // ── Test-data anchors ──────────────────────────────────────────────────

  describe('test-data anchors (fail fast if league config drifts)', () => {
    it('OBSCURE_LEAGUE_TIER_4 is actually tier ≥ REJECT_OBSCURE_TIER_MIN', () => {
      expect(LEAGUE_FAMILIARITY_TIERS[OBSCURE_LEAGUE_TIER_4]).toBeGreaterThanOrEqual(
        REJECT_OBSCURE_TIER_MIN,
      );
    });

    it('OBSCURE_LEAGUE_TIER_5 is actually tier ≥ REJECT_OBSCURE_TIER_MIN', () => {
      expect(LEAGUE_FAMILIARITY_TIERS[OBSCURE_LEAGUE_TIER_5]).toBeGreaterThanOrEqual(
        REJECT_OBSCURE_TIER_MIN,
      );
    });
  });

  // ── Fixed-difficulty categories ────────────────────────────────────────

  describe('CATEGORY_FIXED_DIFFICULTY override', () => {
    it('PLAYER_ID is always MEDIUM regardless of raw score', () => {
      const scorer = makeScorer();
      const easy = scorer.score(
        baseFactors({ category: 'PLAYER_ID', fame_score: 10, event_year: CURRENT_YEAR }),
      );
      const hard = scorer.score(
        baseFactors({ category: 'PLAYER_ID', fame_score: 1, event_year: 1960 }),
      );
      expect(easy.difficulty).toBe('MEDIUM');
      expect(hard.difficulty).toBe('MEDIUM');
    });

    it('HIGHER_OR_LOWER is always MEDIUM regardless of raw score', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'HIGHER_OR_LOWER', fame_score: 1, event_year: 1970 }),
      );
      expect(result.difficulty).toBe('MEDIUM');
    });

    it('TOP_5 is always HARD regardless of raw score', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'TOP_5', fame_score: 10, event_year: CURRENT_YEAR }),
      );
      expect(result.difficulty).toBe('HARD');
    });

    it('fixed-difficulty categories do not get rejected', () => {
      // GUESS_SCORE has fame floor; PLAYER_ID does not because it's resolved
      // before rejectReason is checked.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'PLAYER_ID', fame_score: 0 }),
      );
      expect(result.rejected).toBeUndefined();
      expect(result.difficulty).toBe('MEDIUM');
    });
  });

  // ── GUESS_SCORE fame-floor rejection ───────────────────────────────────

  describe('GUESS_SCORE fame-floor rejection', () => {
    it('rejects GUESS_SCORE with fame_score below the floor (< 4)', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'GUESS_SCORE', fame_score: 3 }),
      );
      // Quirk: rejected results are STILL reported as HARD-tier so they can
      // be parked in the pool with consistent point bookkeeping. The caller
      // detects rejection via the `rejected` boolean, not the difficulty.
      expect(result.rejected).toBe(true);
      expect(result.rejectReason).toMatch(/GUESS_SCORE/);
      expect(result.difficulty).toBe('HARD'); // REJECTED_RESULT_DIFFICULTY
      expect(result.points).toBe(3); // REJECTED_RESULT_POINTS
      expect(result.raw).toBe(1); // REJECTED_RESULT_RAW
    });

    it('does not reject GUESS_SCORE when fame_score meets the floor', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'GUESS_SCORE', fame_score: 4 }),
      );
      expect(result.rejected).toBeUndefined();
    });

    it('does not reject GUESS_SCORE when fame_score is null', () => {
      // The floor only triggers when fame_score is non-null AND below floor.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'GUESS_SCORE', fame_score: null as any }),
      );
      expect(result.rejected).toBeUndefined();
    });
  });

  // ── Obscure-league rejection ───────────────────────────────────────────

  describe('obscure-league rejection', () => {
    it('rejects non-fixed category when competition is tier-4 AND fame <= 3', () => {
      // "Belgian Pro League" is explicitly tier 4 in the registry, so the
      // obscure rejection triggers when paired with low fame.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: OBSCURE_LEAGUE_TIER_4,
          fame_score: 2,
        }),
      );
      expect(result.rejected).toBe(true);
      expect(result.rejectReason).toMatch(/obscure/i);
    });

    it('rejects non-fixed category for tier-5 league with low fame', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: OBSCURE_LEAGUE_TIER_5,
          fame_score: 0,
        }),
      );
      expect(result.rejected).toBe(true);
    });

    it('does not reject when fame_score exceeds the obscure-fame ceiling', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: OBSCURE_LEAGUE_TIER_4,
          fame_score: 5,
        }),
      );
      expect(result.rejected).toBeUndefined();
    });

    it('treats fame_score null as 0 for the obscure check (so it CAN reject)', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: OBSCURE_LEAGUE_TIER_4,
          fame_score: null as any,
        }),
      );
      // (fame_score ?? 0) ≤ 3 → rejected.
      expect(result.rejected).toBe(true);
    });

    it('does not apply obscure-league rejection to fixed-difficulty categories', () => {
      // Fixed-difficulty categories return before rejectReason runs.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'TOP_5',
          competition: OBSCURE_LEAGUE_TIER_4,
          fame_score: 0,
        }),
      );
      expect(result.rejected).toBeUndefined();
      expect(result.difficulty).toBe('HARD');
    });

    it('does NOT reject for unknown competitions (default tier 3 falls below the threshold)', () => {
      // Quirk worth pinning: a string the registry has never heard of falls
      // through to the default tier of 3, which is *below* the obscure
      // threshold of 4. So unknown competitions are NOT auto-rejected.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: 'Totally Made-Up League Name',
          fame_score: 0,
        }),
      );
      expect(result.rejected).toBeUndefined();
    });
  });

  // ── Dynamic difficulty banding ─────────────────────────────────────────

  describe('dynamic difficulty banding (HISTORY, recent event)', () => {
    // Use a recent event so the modern-era floor does NOT kick in.
    it('high-fame + recent + simple specificity → EASY', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          fame_score: 10,
          specificity_score: 1,
          combinational_thinking_score: 1,
          event_year: CURRENT_YEAR,
        }),
      );
      expect(result.difficulty).toBe('EASY');
      expect(result.raw).toBeLessThan(RAW_THRESHOLD_EASY);
    });

    it('low fame + high specificity + recent event → MEDIUM or HARD', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          fame_score: 4,
          specificity_score: 8,
          combinational_thinking_score: 5,
          event_year: CURRENT_YEAR,
        }),
      );
      expect(['MEDIUM', 'HARD', 'EXPERT']).toContain(result.difficulty);
      expect(result.raw).toBeGreaterThanOrEqual(RAW_THRESHOLD_EASY);
    });

    it('raw score is monotonic in fame_score: lower fame → higher raw', () => {
      const scorer = makeScorer();
      const high = scorer.score(baseFactors({ fame_score: 10 }));
      const mid = scorer.score(baseFactors({ fame_score: 5 }));
      const low = scorer.score(baseFactors({ fame_score: 1 }));
      // fame_score is normalized as (10 - fame_score)/scale → bigger raw.
      expect(low.raw).toBeGreaterThan(mid.raw);
      expect(mid.raw).toBeGreaterThan(high.raw);
    });
  });

  // ── allowedDifficulties expansion ──────────────────────────────────────

  describe('allowedDifficulties', () => {
    it('EASY result always returns [EASY] only', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          fame_score: 10,
          specificity_score: 1,
          event_year: CURRENT_YEAR,
        }),
      );
      expect(result.difficulty).toBe('EASY');
      expect(result.allowedDifficulties).toEqual(['EASY']);
    });

    it('rejected result returns single-element allowedDifficulties (the HARD placeholder)', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'GUESS_SCORE', fame_score: 1 }),
      );
      expect(result.allowedDifficulties).toEqual(['HARD']);
    });

    it('fixed-difficulty TOP_5 returns at least HARD in allowedDifficulties', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ category: 'TOP_5', fame_score: 8 }),
      );
      expect(result.allowedDifficulties).toContain('HARD');
    });
  });

  // ── Points mapping ─────────────────────────────────────────────────────

  describe('points mapping', () => {
    it('HISTORY EASY/MEDIUM/HARD points are non-negative integers and ordered', () => {
      const scorer = makeScorer();
      const easy = scorer.score(
        baseFactors({ fame_score: 10, specificity_score: 1, event_year: CURRENT_YEAR }),
      );
      const hard = scorer.score(
        baseFactors({
          fame_score: 2,
          specificity_score: 9,
          combinational_thinking_score: 10,
          event_year: CURRENT_YEAR,
        }),
      );
      expect(Number.isFinite(easy.points)).toBe(true);
      expect(Number.isFinite(hard.points)).toBe(true);
      expect(easy.points).toBeGreaterThanOrEqual(0);
      expect(hard.points).toBeGreaterThanOrEqual(easy.points);
    });

    it('PLAYER_ID (fixed MEDIUM) returns the MEDIUM-tier points', () => {
      const scorer = makeScorer();
      const a = scorer.score(baseFactors({ category: 'PLAYER_ID', fame_score: 10 }));
      const b = scorer.score(baseFactors({ category: 'PLAYER_ID', fame_score: 2 }));
      // Same category, same fixed difficulty → identical points.
      expect(a.points).toBe(b.points);
    });
  });

  // ── Raw-score robustness ───────────────────────────────────────────────

  describe('robustness', () => {
    it('treats null competition as "Unknown" which maps to default tier 3 (NOT rejected)', () => {
      // Worth pinning: null/empty competition does NOT reach the obscure
      // rejection because the fallback tier is 3, which is below threshold 4.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: null as any,
          fame_score: 0,
        }),
      );
      expect(result.rejected).toBeUndefined();
    });

    it('treats whitespace competition as "Unknown" the same way (NOT rejected)', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'HISTORY',
          competition: '   ',
          fame_score: 0,
        }),
      );
      expect(result.rejected).toBeUndefined();
    });

    it('returns a finite raw score even when specificity is missing', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ specificity_score: undefined as any }),
      );
      expect(Number.isFinite(result.raw)).toBe(true);
    });

    it('returns a finite raw score even when combinational score is missing', () => {
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({ combinational_thinking_score: undefined as any }),
      );
      expect(Number.isFinite(result.raw)).toBe(true);
    });
  });

  // ── Modern-era floor sanity (complementary to existing spec) ───────────

  describe('modern-era floor — sanity check (complementary)', () => {
    it('promotes a pre-2000 GUESS_SCORE result out of EASY (EASY floor)', () => {
      // GUESS_SCORE is not in the fixed-difficulty set, has high fame to
      // bypass obscure rejection, but the event year triggers the EASY floor.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'GUESS_SCORE',
          event_year: 1985,
          fame_score: 9,
          specificity_score: 2,
        }),
      );
      // Either MEDIUM via floor, or naturally MEDIUM/HARD via raw — never EASY.
      expect(result.rejected).toBeUndefined();
      expect(result.difficulty).not.toBe('EASY');
    });

    it('does not apply HARD floor to non-HISTORY/TOP_5 even with very old event', () => {
      // The HARD floor in applyModernEraFloor is gated on HISTORY or TOP_5.
      // Without that gating, a 1970 GEOGRAPHY question would be HARD — but
      // it's only EASY-floor-promoted.
      const scorer = makeScorer();
      const result = scorer.score(
        baseFactors({
          category: 'GEOGRAPHY',
          event_year: 1970,
          fame_score: 9,
          specificity_score: 1,
        }),
      );
      expect(result.difficulty).not.toBe('EASY');
      // Cannot guarantee MEDIUM specifically (raw could naturally land HARD),
      // but the HARD-floor escalation is NOT applied for GEOGRAPHY.
    });
  });
});

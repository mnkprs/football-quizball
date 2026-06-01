import { Injectable } from '@nestjs/common';
import { AnswerTypeModifierService } from './answer-type-modifier.service';
import {
  DifficultyFactors,
  Difficulty,
  QuestionCategory,
  getLeagueFamiliarityTier,
  resolveQuestionPoints,
  CATEGORY_FIXED_DIFFICULTY,
} from './config';
import type { DifficultyScoreResult } from '../common/interfaces/difficulty.interface';
import {
  CATEGORY_MODIFIERS,
  CATEGORY_RAW_FLOORS,
  CATEGORY_MULTI_ANSWER_BONUSES,
} from './config/difficulty.config';
import { CURRENT_YEAR } from './config/difficulty.config';
import type { ScoreThresholds } from './threshold-config.service';
import { ThresholdConfigService } from './threshold-config.service';
import {
  WEIGHT_DATE,
  WEIGHT_FAMILIARITY,
  WEIGHT_FAME,
  SPECIFICITY_MODIFIER_MAX,
  SPECIFICITY_SCALE_DENOMINATOR,
  COMBINATIONAL_MODIFIER_MAX,
  COMBINATIONAL_DEFAULT,
  TIER_SCALE_DENOMINATOR,
  FAME_SCALE_DENOMINATOR,
  DATE_AGE_VERY_RECENT_YEARS,
  DATE_SCORE_VERY_RECENT,
  DATE_AGE_RECENT_YEARS,
  DATE_SCORE_RECENT,
  DATE_AGE_SLOPE_END_YEARS,
  DATE_SCORE_SLOPE_BASE,
  DATE_SCORE_SLOPE_PER_YEAR,
  DATE_SCORE_MID_HISTORY_BASE,
  DATE_SCORE_MID_HISTORY_SLOPE,
  DATE_AGE_DECAY_START_YEARS,
  DATE_SCORE_OLD_BASE,
  DATE_SCORE_OLD_EXP_SCALE,
  DATE_SCORE_OLD_EXP_POWER,
  DATE_SCORE_OLD_MAX_ADD,
  DATE_SCORE_CEILING,
  FAME_DECAY_PER_YEAR,
  FAME_DECAY_GRACE_YEARS,
  FAME_MIN_DECAY,
  FAME_NULL_FALLBACK,
  CATEGORY_DATE_WEIGHTS,
  CATEGORY_FAMILIARITY_WEIGHTS,
  SPECIFICITY_OVERRIDES,
  SPECIFICITY_FLOORS,
  SPECIFICITY_DEFAULT,
  REJECT_GUESS_SCORE_FAME_MIN,
  REJECT_OBSCURE_TIER_MIN,
  REJECT_OBSCURE_FAME_MAX,
  TIER_DOWNGRADE_THRESHOLD,
  REJECTED_RESULT_DIFFICULTY,
  REJECTED_RESULT_POINTS,
  REJECTED_RESULT_RAW,
  RAW_SCORE_OFFSET,
  RAW_THRESHOLD_EXPERT,
  MODERN_ERA_EASY_FLOOR_YEARS,
  MODERN_ERA_HARD_FLOOR_YEARS,
} from './config/difficulty-scoring.config';

function computeDateScore(event_year: number): number {
  const year = Number.isFinite(event_year) ? event_year : CURRENT_YEAR;
  const age = CURRENT_YEAR - year;
  if (age <= DATE_AGE_VERY_RECENT_YEARS) return DATE_SCORE_VERY_RECENT;
  if (age <= DATE_AGE_RECENT_YEARS) return DATE_SCORE_RECENT;
  if (age <= DATE_AGE_DECAY_START_YEARS)
    return computeRecentHistoricalScore(age);
  const yearsOver30 = age - DATE_AGE_DECAY_START_YEARS;
  const t = Math.pow(
    yearsOver30 / DATE_SCORE_OLD_EXP_SCALE,
    DATE_SCORE_OLD_EXP_POWER,
  );
  return Math.min(
    DATE_SCORE_CEILING,
    DATE_SCORE_OLD_BASE + t * DATE_SCORE_OLD_MAX_ADD,
  );
}

function computeRecentHistoricalScore(age: number): number {
  if (age <= DATE_AGE_SLOPE_END_YEARS) {
    return (
      DATE_SCORE_SLOPE_BASE +
      (age - DATE_AGE_RECENT_YEARS) * DATE_SCORE_SLOPE_PER_YEAR
    );
  }
  // 15–30y: continue rising instead of a flat plateau (IC1)
  return (
    DATE_SCORE_MID_HISTORY_BASE +
    (age - DATE_AGE_SLOPE_END_YEARS) * DATE_SCORE_MID_HISTORY_SLOPE
  );
}

function normalizeSpecificity(
  category: QuestionCategory,
  specificityScore: number,
): number {
  const override = SPECIFICITY_OVERRIDES[category];
  if (override !== undefined) return override;
  const floor = SPECIFICITY_FLOORS[category];
  const score = Number.isFinite(specificityScore)
    ? specificityScore
    : SPECIFICITY_DEFAULT;
  if (floor !== undefined) return Math.max(floor, score);
  return Math.max(1, Math.min(10, score));
}

function fameDecay(age: number): number {
  const d = 1 - FAME_DECAY_PER_YEAR * Math.max(0, age - FAME_DECAY_GRACE_YEARS);
  return Math.min(1, Math.max(FAME_MIN_DECAY, d));
}

function normalizeFame(fameScore: number | null, age: number): number {
  if (fameScore === null) return FAME_NULL_FALLBACK; // IC3: neutral, not (tier-1)/4
  const effectiveFame = fameScore * fameDecay(age);
  return (10 - effectiveFame) / FAME_SCALE_DENOMINATOR;
}

function resolveFixedDifficulty(category: QuestionCategory): Difficulty | null {
  return CATEGORY_FIXED_DIFFICULTY[category] ?? null;
}

function getAllowedDifficulties(
  raw: number,
  primaryDifficulty: Difficulty,
  t: ScoreThresholds,
): Difficulty[] {
  const allowed: Difficulty[] = [primaryDifficulty];
  if (primaryDifficulty === 'EASY') return allowed;
  if (raw < t.rawThresholdEasy) {
    allowed.unshift('EASY');
    return allowed;
  }
  if (primaryDifficulty === 'MEDIUM') {
    if (raw < t.rawThresholdEasy + t.boundaryTolerance) allowed.unshift('EASY');
    if (raw >= t.rawThresholdMedium - t.boundaryTolerance) allowed.push('HARD');
    return allowed;
  }
  if (primaryDifficulty === 'HARD') {
    if (raw < t.rawThresholdMedium + t.boundaryTolerance)
      allowed.unshift('MEDIUM');
    if (raw >= RAW_THRESHOLD_EXPERT - t.boundaryTolerance)
      allowed.push('EXPERT');
    return allowed;
  }
  if (primaryDifficulty === 'EXPERT') {
    if (raw < RAW_THRESHOLD_EXPERT + t.boundaryTolerance)
      allowed.unshift('HARD');
    return allowed;
  }
  return allowed;
}

function getRejectedResult(reason: string): DifficultyScoreResult {
  return {
    difficulty: REJECTED_RESULT_DIFFICULTY,
    allowedDifficulties: [REJECTED_RESULT_DIFFICULTY],
    points: REJECTED_RESULT_POINTS,
    raw: REJECTED_RESULT_RAW,
    rejected: true,
    rejectReason: reason,
  };
}

function resolveDynamicDifficulty(
  raw: number,
  tier: number,
  category: QuestionCategory,
  t: ScoreThresholds,
): Difficulty {
  if (raw < t.rawThresholdEasy) return 'EASY';
  if (raw < t.rawThresholdMedium) return 'MEDIUM';
  if (tier > TIER_DOWNGRADE_THRESHOLD && category !== 'GUESS_SCORE')
    return 'MEDIUM';
  if (raw < RAW_THRESHOLD_EXPERT) return 'HARD';
  return 'EXPERT';
}

/**
 * Promote a difficulty upward when the underlying event is too old for the tier.
 * Pre-2000 events feel unfair at EASY even with high fame; pre-1990 events feel
 * unfair at MEDIUM for HISTORY/TOP_5. Leaves rows with unknown event_year alone.
 */
function applyModernEraFloor(
  difficulty: Difficulty,
  event_year: number | undefined | null,
  category: QuestionCategory,
): Difficulty {
  if (!Number.isFinite(event_year as number)) return difficulty;
  const age = CURRENT_YEAR - (event_year as number);
  if (age < 0) return difficulty;
  let next: Difficulty = difficulty;
  if (next === 'EASY' && age >= MODERN_ERA_EASY_FLOOR_YEARS) {
    next = 'MEDIUM';
  }
  const ageGatedCategory = category === 'HISTORY' || category === 'TOP_5';
  if (
    ageGatedCategory &&
    age >= MODERN_ERA_HARD_FLOOR_YEARS &&
    (next === 'EASY' || next === 'MEDIUM')
  ) {
    next = 'HARD';
  }
  return next;
}

function computeRawScore(
  factors: DifficultyFactors,
  tier: number,
  specificityScore: number,
  answerTypeModifier: number,
): number {
  const dateScore = computeDateScore(factors.event_year);
  const year = Number.isFinite(factors.event_year)
    ? (factors.event_year as number)
    : CURRENT_YEAR;
  const age = Math.max(0, CURRENT_YEAR - year);
  const familiarityScore = (tier - 1) / TIER_SCALE_DENOMINATOR;
  const fameScoreNormalized = normalizeFame(factors.fame_score, age);
  const specificityModifier =
    (((specificityScore ?? SPECIFICITY_DEFAULT) - 1) /
      SPECIFICITY_SCALE_DENOMINATOR) *
    SPECIFICITY_MODIFIER_MAX;
  const combinationalMod =
    (((factors.combinational_thinking_score ?? COMBINATIONAL_DEFAULT) - 1) /
      SPECIFICITY_SCALE_DENOMINATOR) *
    COMBINATIONAL_MODIFIER_MAX;
  const categoryMod = CATEGORY_MODIFIERS[factors.category] ?? 0;
  const multiAnswerBonus = CATEGORY_MULTI_ANSWER_BONUSES[factors.category] ?? 0;

  const dateWeight = CATEGORY_DATE_WEIGHTS[factors.category] ?? WEIGHT_DATE;
  const familiarityWeight =
    CATEGORY_FAMILIARITY_WEIGHTS[factors.category] ?? WEIGHT_FAMILIARITY;

  return (
    RAW_SCORE_OFFSET +
    dateWeight * dateScore +
    familiarityWeight * familiarityScore +
    WEIGHT_FAME * fameScoreNormalized +
    specificityModifier +
    combinationalMod +
    answerTypeModifier +
    categoryMod +
    multiAnswerBonus
  );
}

function applyCategoryRawFloor(
  category: QuestionCategory,
  raw: number,
): number {
  const floor = CATEGORY_RAW_FLOORS[category];
  return floor !== undefined ? Math.max(raw, floor) : raw;
}

function getRejectReason(
  factors: DifficultyFactors,
  tier: number,
): string | null {
  if (
    factors.category === 'GUESS_SCORE' &&
    factors.fame_score != null &&
    factors.fame_score < REJECT_GUESS_SCORE_FAME_MIN
  ) {
    return 'GUESS_SCORE questions must be from at least moderately known matches';
  }
  if (
    tier >= REJECT_OBSCURE_TIER_MIN &&
    (factors.fame_score ?? 0) <= REJECT_OBSCURE_FAME_MAX
  ) {
    return 'Low-familiarity competitions are too obscure for the main pool';
  }
  return null;
}

/**
 * Scores question difficulty from LLM-provided factors.
 * Returns EASY/MEDIUM/HARD, points, and optional rejection.
 */
@Injectable()
export class DifficultyScorer {
  constructor(
    private readonly answerTypeModifierService: AnswerTypeModifierService,
    private readonly thresholdConfig: ThresholdConfigService,
  ) {}

  score(factors: DifficultyFactors): DifficultyScoreResult {
    const t = this.thresholdConfig.getThresholds();
    const competition =
      factors.competition && String(factors.competition).trim()
        ? factors.competition
        : 'Unknown';
    const tier = getLeagueFamiliarityTier(competition);
    const specificityScore = normalizeSpecificity(
      factors.category,
      factors.specificity_score ?? SPECIFICITY_DEFAULT,
    );
    const answerTypeModifier = this.answerTypeModifierService.getModifier(
      factors.answer_type,
      factors.category,
    );
    let raw = applyCategoryRawFloor(
      factors.category,
      computeRawScore(factors, tier, specificityScore, answerTypeModifier),
    );
    if (!Number.isFinite(raw)) {
      raw = 0.5; // Fallback for legacy questions with missing/invalid factors
    }
    const fixedDifficulty = resolveFixedDifficulty(factors.category);
    if (fixedDifficulty) {
      const allowedDifficulties = getAllowedDifficulties(
        raw,
        fixedDifficulty,
        t,
      );
      return {
        difficulty: fixedDifficulty,
        allowedDifficulties,
        points: resolveQuestionPoints(factors.category, fixedDifficulty),
        raw,
      };
    }

    const rejectReason = getRejectReason(factors, tier);
    if (rejectReason) {
      return getRejectedResult(rejectReason);
    }

    const baseDifficulty = resolveDynamicDifficulty(
      raw,
      tier,
      factors.category,
      t,
    );
    const difficulty = applyModernEraFloor(
      baseDifficulty,
      factors.event_year,
      factors.category,
    );
    const allowedDifficulties = getAllowedDifficulties(raw, difficulty, t);
    const points = resolveQuestionPoints(factors.category, difficulty);
    return { difficulty, allowedDifficulties, points, raw };
  }
}

import { DifficultyScorer } from './difficulty-scorer.service';
import { AnswerTypeModifierService } from './answer-type-modifier.service';
import type { DifficultyFactors } from './config';
import { CURRENT_YEAR } from './config/difficulty.config';
import {
  RAW_THRESHOLD_EASY,
  RAW_THRESHOLD_MEDIUM,
  BOUNDARY_TOLERANCE,
} from './config/difficulty-scoring.config';

describe('DifficultyScorer modern-era floor', () => {
  let scorer: DifficultyScorer;

  beforeAll(() => {
    const answerTypeModifier = new AnswerTypeModifierService({} as any);
    const stubThresholds = {
      getThresholds: () => ({
        rawThresholdEasy: RAW_THRESHOLD_EASY,
        rawThresholdMedium: RAW_THRESHOLD_MEDIUM,
        boundaryTolerance: BOUNDARY_TOLERANCE,
      }),
    } as any;
    scorer = new DifficultyScorer(answerTypeModifier, stubThresholds);
  });

  const baseHistoryFactors = (overrides: Partial<DifficultyFactors>): DifficultyFactors => ({
    category: 'HISTORY',
    event_year: CURRENT_YEAR,
    competition: 'FIFA World Cup',
    fame_score: 10,
    specificity_score: 2,
    combinational_thinking_score: 1,
    answer_type: 'country',
    ...overrides,
  });

  it('keeps a recent World Cup question at EASY', () => {
    const result = scorer.score(baseHistoryFactors({ event_year: CURRENT_YEAR - 2 }));
    expect(result.difficulty).toBe('EASY');
  });

  it('promotes a pre-2000 HISTORY question out of EASY', () => {
    const result = scorer.score(baseHistoryFactors({ event_year: 1998 }));
    expect(result.difficulty).not.toBe('EASY');
  });

  it('promotes a pre-1990 HISTORY question to at least HARD', () => {
    const result = scorer.score(baseHistoryFactors({ event_year: 1958 }));
    expect(['HARD', 'EXPERT']).toContain(result.difficulty);
  });

  it('promotes a pre-1990 TOP_5 question to at least HARD', () => {
    const result = scorer.score(
      baseHistoryFactors({ category: 'TOP_5', event_year: 1985 }),
    );
    expect(['HARD', 'EXPERT']).toContain(result.difficulty);
  });

  it('promotes pre-2000 EASY to MEDIUM for non-HISTORY/TOP_5 (EASY floor still applies)', () => {
    // GUESS_SCORE with a pre-2000 anchor should be pushed out of EASY (the
    // EASY floor is category-agnostic) but not further to HARD (HARD floor
    // is HISTORY/TOP_5 only).
    const result = scorer.score(
      baseHistoryFactors({ category: 'GUESS_SCORE', event_year: 1985 }),
    );
    expect(result.difficulty).not.toBe('EASY');
  });

  it('leaves rows with missing event_year at their raw-score difficulty', () => {
    // Recent World Cup baseline (event_year=CURRENT_YEAR) scores EASY. Stripping
    // event_year should keep it EASY — the floor is gated on Number.isFinite.
    const recent = scorer.score(baseHistoryFactors({ event_year: CURRENT_YEAR }));
    expect(recent.difficulty).toBe('EASY');
    const missing = scorer.score(
      baseHistoryFactors({ event_year: undefined as unknown as number }),
    );
    expect(missing.difficulty).toBe('EASY');
  });

  it('leaves future or invalid years at their raw-score difficulty', () => {
    // age < 0 short-circuits inside applyModernEraFloor; difficulty matches the
    // equivalent recent-year scoring.
    const recent = scorer.score(baseHistoryFactors({ event_year: CURRENT_YEAR }));
    const future = scorer.score(baseHistoryFactors({ event_year: CURRENT_YEAR + 5 }));
    expect(future.difficulty).toBe(recent.difficulty);
  });
});

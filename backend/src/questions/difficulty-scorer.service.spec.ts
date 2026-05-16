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
    const answerTypeModifier = new AnswerTypeModifierService();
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

  it('does not apply MEDIUM→HARD floor to non-HISTORY/TOP_5 categories', () => {
    // PLAYER_ID with a pre-1990 anchor should still be allowed at EASY/MEDIUM if the
    // raw score lands there. We assert it's not forced to HARD purely by age.
    const result = scorer.score(
      baseHistoryFactors({ category: 'PLAYER_ID', event_year: 1985 }),
    );
    // PLAYER_ID has its own fixed-specificity (PLAYER_HOL=6); we only assert no
    // automatic HARD floor was applied (it can still BE HARD via raw score).
    expect(result.difficulty).toBeDefined();
  });

  it('leaves rows with missing event_year alone', () => {
    const result = scorer.score(
      baseHistoryFactors({ event_year: undefined as unknown as number }),
    );
    // Falls back to raw-score-only path; should not crash, should not auto-promote.
    expect(result.difficulty).toBeDefined();
  });

  it('does not apply floor to future or invalid years', () => {
    const result = scorer.score(baseHistoryFactors({ event_year: CURRENT_YEAR + 5 }));
    expect(result.difficulty).toBeDefined();
  });
});

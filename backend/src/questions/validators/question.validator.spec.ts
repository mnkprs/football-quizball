import { QuestionValidator } from './question.validator';
import type { GeneratedQuestion } from '../question.types';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeQuestion(
  overrides: Partial<GeneratedQuestion> = {},
): GeneratedQuestion {
  return {
    id: 'q1',
    question_text: 'Who scored the winning goal?',
    correct_answer: '5',
    wrong_choices: ['3', '4', '2'],
    fifty_fifty_hint: '3',
    fifty_fifty_applicable: true,
    explanation: 'Explanation.',
    category: 'HISTORY',
    difficulty: 'EASY',
    ...overrides,
  } as GeneratedQuestion;
}

// ─── Test suite ─────────────────────────────────────────────────────────────

describe('QuestionValidator — fifty_fifty_hint invariants', () => {
  let validator: QuestionValidator;

  beforeEach(() => {
    validator = new QuestionValidator();
  });

  it('accepts an MC-4-shaped question whose hint is a member of wrong_choices', () => {
    const result = validator.validate(makeQuestion());
    expect(result.valid).toBe(true);
  });

  it('rejects an MC-4-shaped question whose hint is NOT a member of wrong_choices (production regression: correct "5" / wrong_choices ["3","4","2"] / hint "6")', () => {
    const result = validator.validate(makeQuestion({ fifty_fifty_hint: '6' }));
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('fifty_fifty_hint is not one of wrong_choices');
  });

  it('rejects (unchanged pre-existing rule) when the hint equals correct_answer', () => {
    const result = validator.validate(
      makeQuestion({ fifty_fifty_hint: '5', wrong_choices: ['3', '4', '2'] }),
    );
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('fifty_fifty_hint equals correct_answer');
  });

  it('is case/whitespace-insensitive when matching the hint against wrong_choices', () => {
    const result = validator.validate(
      makeQuestion({
        correct_answer: 'Manchester United',
        wrong_choices: ['Arsenal', 'Chelsea', 'Liverpool'],
        fifty_fifty_hint: '  arsenal ',
      }),
    );
    expect(result.valid).toBe(true);
  });

  it('does not require wrong_choices membership for free-text-shaped questions (no wrong_choices)', () => {
    const result = validator.validate(
      makeQuestion({
        category: 'GUESS_SCORE',
        correct_answer: '2-1',
        wrong_choices: undefined,
        fifty_fifty_hint: '3-1',
      }),
    );
    expect(result.valid).toBe(true);
  });

  it('skips the wrong_choices membership check when fifty_fifty_applicable is false', () => {
    const result = validator.validate(
      makeQuestion({
        fifty_fifty_applicable: false,
        fifty_fifty_hint: '6', // would violate the invariant if applicable
      }),
    );
    expect(result.valid).toBe(true);
  });

  it('skips the wrong_choices membership check when wrong_choices is an empty array', () => {
    const result = validator.validate(
      makeQuestion({ wrong_choices: [], fifty_fifty_hint: '6' }),
    );
    expect(result.valid).toBe(true);
  });
});

describe('QuestionValidator — Unicode-equivalent choices', () => {
  const composed = 'Atlético Madrid';
  const decomposed = 'Atlético Madrid';

  it('rejects a distractor that is the correct answer in another Unicode form', () => {
    const result = new QuestionValidator().validate(
      makeQuestion({
        correct_answer: composed,
        wrong_choices: [decomposed, 'Sevilla', 'Valencia'],
        fifty_fifty_hint: 'Sevilla',
      }),
    );
    expect(result.reason).toBe('correct_answer appears in wrong_choices');
  });

  it('rejects two distractors that differ only in Unicode form', () => {
    const result = new QuestionValidator().validate(
      makeQuestion({
        correct_answer: 'Sevilla',
        wrong_choices: [composed, decomposed, 'Valencia'],
        fifty_fifty_hint: 'Valencia',
      }),
    );
    expect(result.reason).toBe('wrong_choices contain a repeated choice');
  });
});

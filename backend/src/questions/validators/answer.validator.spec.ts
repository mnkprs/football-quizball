import { Test, TestingModule } from '@nestjs/testing';
import { AnswerValidator } from './answer.validator';
import { LlmService } from '../../llm/llm.service';
import type { GeneratedQuestion, Top5Entry } from '../question.types';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeQuestion(
  correct_answer: string,
  category = 'GENERAL_KNOWLEDGE',
): GeneratedQuestion {
  return {
    id: 'q1',
    question_text: 'Test question?',
    correct_answer,
    wrong_choices: ['W1', 'W2', 'W3'],
    explanation: 'Explanation.',
    category,
    difficulty: 'EASY',
  } as GeneratedQuestion;
}

// ─── Test suite ─────────────────────────────────────────────────────────────

describe('AnswerValidator', () => {
  let validator: AnswerValidator;
  let llmGenerateJson: jest.Mock;

  beforeEach(async () => {
    llmGenerateJson = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnswerValidator,
        {
          provide: LlmService,
          useValue: { generateStructuredJson: llmGenerateJson },
        },
      ],
    }).compile();

    validator = module.get(AnswerValidator);
  });

  // ── HIGHER_OR_LOWER ────────────────────────────────────────────────────

  describe('validate — HIGHER_OR_LOWER', () => {
    it.each([
      ['higher', 'higher', true],
      ['higher', 'Higher', true],
      ['higher', 'HIGH', true],
      ['higher', 'h', true],
      ['higher', 'more', true],
      ['higher', 'up', true],
      ['higher', 'lower', false],
      ['higher', 'banana', false],
      ['lower', 'lower', true],
      ['lower', 'Lower', true],
      ['lower', 'LOW', true],
      ['lower', 'l', true],
      ['lower', 'less', true],
      ['lower', 'down', true],
      ['lower', 'higher', false],
      ['lower', 'banana', false],
    ])('correct=%s submitted=%s → %s', (correct, submitted, expected) => {
      const q = makeQuestion(correct, 'HIGHER_OR_LOWER');
      expect(validator.validate(q, submitted)).toBe(expected);
    });
  });

  // ── GUESS_SCORE ────────────────────────────────────────────────────────

  describe('validate — GUESS_SCORE', () => {
    it.each([
      ['2-1', '2-1', true],
      ['2-1', '2:1', true],
      ['2-1', '2 1', true],
      ['2-1', '2\u20131', true], // en-dash
      ['2-1', '2\u20141', true], // em-dash
      ['2-1', '3-1', false],
      ['3-0', '3-0', true],
      ['3-0', '0-3', false],
    ])('correct=%s submitted=%s → %s', (correct, submitted, expected) => {
      const q = makeQuestion(correct, 'GUESS_SCORE');
      expect(validator.validate(q, submitted)).toBe(expected);
    });
  });

  // ── PLAYER_ID ──────────────────────────────────────────────────────────

  describe('validate — PLAYER_ID', () => {
    it.each([
      // exact match
      ['Lionel Messi', 'Lionel Messi', true],
      // last name only
      ['Lionel Messi', 'Messi', true],
      // first name only (length > 3)
      ['Lionel Messi', 'Lionel', true],
      // short first name rejected (length <= 3)
      ['Mo Salah', 'Mo', false],
      // mono-name (full = first = last)
      ['Ronaldinho', 'Ronaldinho', true],
      // compound last name — "De Bruyne" suffix
      ['Kevin De Bruyne', 'De Bruyne', true],
      // compound last name — "ten Hag" suffix
      ['Erik ten Hag', 'ten Hag', true],
      // fuzzy on full name — small typo
      ['Kylian Mbappe', 'Kylian Mbape', true],
      // accent-insensitive
      ['Kylian Mbappé', 'Kylian Mbappe', true],
      // completely wrong
      ['Lionel Messi', 'Cristiano Ronaldo', false],
      // last name fuzzy (distance 1, length > 4)
      ['Lionel Messi', 'Mesdi', true],
    ])('correct="%s" submitted="%s" → %s', (correct, submitted, expected) => {
      const q = makeQuestion(correct, 'PLAYER_ID');
      expect(validator.validate(q, submitted)).toBe(expected);
    });
  });

  // ── Default fuzzy ─────────────────────────────────────────────────────

  describe('validate — default fuzzy', () => {
    it.each([
      // exact match
      ['Barcelona', 'Barcelona', true],
      // case insensitive
      ['Barcelona', 'barcelona', true],
      // Levenshtein 1 for short string (<=6)
      ['Milan', 'Milam', true],
      ['Milan', 'Mxlxn', false], // distance 2 on short string
      // Levenshtein 2 for medium string (7-12)
      ['Liverpool', 'Liverpol', true], // distance 1
      ['Liverpool', 'Liverpl', true], // distance 2
      ['Liverpool', 'Liverp', false], // distance 3 on 9-char
      // Levenshtein 3 for long string (>12)
      ['Wolverhampton', 'Wolverhamton', true], // distance 1
      // first word match — multi-word answer
      ['Inter Milan', 'Inter', true],
      // last word match
      ['Inter Milan', 'Milan', true],
      // completely wrong
      ['Barcelona', 'Madrid', false],
      // first word too short (<3)
      ['AC Milan', 'AC', false],
      // ── Reverse-prefix: submitted adds qualifier words to correct ──
      // (Regression for "as roma" → "Roma" bug reported 2026-04-19)
      ['Roma', 'AS Roma', true], // "as roma" → "Roma" (2-char prefix qualifier)
      ['Bayern', 'FC Bayern', true], // "fc bayern" → "Bayern"
      ['Bayern', 'FC Bayern Munich', true], // "fc bayern munich" → "Bayern" (suffix qualifier too)
      ['Real Madrid', 'Real Madrid CF', true], // correct itself is multi-word, "cf" suffix
      ['Milan', 'AC Milan', true], // "ac milan" → "Milan" (Levenshtein-equivalent but test the reverse path)
      ['Arsenal', 'Arsenal FC', true], // suffix-only qualifier
      // Guard: short stub alone must NOT match
      ['Real Madrid', 'CF', false], // "cf" alone, too ambiguous
      ['Bayern', 'FC', false], // "fc" alone
      // Guard: long sentence with correct word as last token does NOT match
      ['Roma', 'I really think it is roma', false], // too many extra words
      ['Roma', 'definitely the answer roma', false], // avg word length too long
    ])('correct="%s" submitted="%s" → %s', (correct, submitted, expected) => {
      const q = makeQuestion(correct);
      expect(validator.validate(q, submitted)).toBe(expected);
    });
  });

  describe('validate — numeric and very short answers', () => {
    it.each([
      // Regression 2026-08-19: correct="5" accepted submitted="6" — with the
      // adaptive Levenshtein threshold (1 for ≤6-char answers) every digit is
      // within distance 1 of every other digit, so any single character
      // counted as correct. Purely numeric answers must match exactly.
      ['5', '5', true],
      ['5', ' 5 ', true],
      ['5', '6', false],
      ['5', '3', false],
      ['5', 'x', false],
      ['5', '55', false],
      ['96', '97', false],
      ['1993', '1993', true],
      ['1993', '1994', false], // digit swap sat within the old len-4 threshold
      // canonical value matching: formatting differences are not wrongness
      ['7-1', '7-1', true],
      ['7-1', '7 1', true],
      ['7-1', '71', true],
      ['7-1', '7-2', false],
      ['7-1', '17', false],
      ['07', '7', true], // leading zeros dropped
      ['5', '05', true],
      ['4-4-2', '4 4 2', true],
      // ≤2-char non-numeric answers get no fuzzy tolerance either
      ['OK', 'ok', true],
      ['OK', 'ox', false],
    ])('correct="%s" submitted="%s" → %s', (correct, submitted, expected) => {
      const q = makeQuestion(correct, 'HISTORY');
      expect(validator.validate(q, submitted)).toBe(expected);
    });

    it('keeps word-tier matching for answers that merely contain digits', () => {
      const q = makeQuestion('1860 Munich', 'HISTORY');
      expect(validator.validate(q, '1860')).toBe(true); // tier 2: first word
      expect(validator.validate(q, 'Munich')).toBe(true); // tier 1: last word
    });

    it('validateAsync never consults the LLM judge for numeric answers', async () => {
      // "97" vs "96" fuzzy-scores 0.5 — inside the judge window. Even with a
      // judge that would approve anything, the answer must stay wrong.
      llmGenerateJson.mockResolvedValue({ answer: 'yes' });
      const q = makeQuestion('96', 'HISTORY');
      await expect(validator.validateAsync(q, '97')).resolves.toBe(false);
      expect(llmGenerateJson).not.toHaveBeenCalled();
    });

    it('validateAsync still accepts numeric answers the sync path accepts', async () => {
      const q = makeQuestion('7-1', 'HISTORY');
      await expect(validator.validateAsync(q, '7 1')).resolves.toBe(true);
      expect(llmGenerateJson).not.toHaveBeenCalled();
    });
  });

  // ── validateAsync — LLM judge flow ────────────────────────────────────

  describe('validateAsync', () => {
    it('returns true immediately for sync-correct answer without calling LLM', async () => {
      const q = makeQuestion('Barcelona');
      const result = await validator.validateAsync(q, 'Barcelona');
      expect(result).toBe(true);
      expect(llmGenerateJson).not.toHaveBeenCalled();
    });

    it.each([
      'HIGHER_OR_LOWER',
      'GUESS_SCORE',
      'PLAYER_ID',
      'TOP_5',
      'LOGO_QUIZ',
    ])('does not call LLM for SKIP_JUDGE category %s', async (category) => {
      const q = makeQuestion('correct', category);
      const result = await validator.validateAsync(q, 'totally wrong');
      expect(result).toBe(false);
      expect(llmGenerateJson).not.toHaveBeenCalled();
    });

    it('does not call LLM when fuzzy score is below MIN (< 0.4)', async () => {
      const q = makeQuestion('Barcelona');
      // completely different string → score ≈ 0
      const result = await validator.validateAsync(q, 'zzzzzzzzzzzzz');
      expect(result).toBe(false);
      expect(llmGenerateJson).not.toHaveBeenCalled();
    });

    it('calls LLM for borderline score and returns true when judge says yes', async () => {
      llmGenerateJson.mockResolvedValue({ answer: 'yes' });
      // "Rael Madird" vs "Real Madrid": sync fails (dist 4, maxDist 3), score ≈ 0.636 → in [0.4, 0.75)
      const q = makeQuestion('Real Madrid');
      const result = await validator.validateAsync(q, 'Rael Madird');
      expect(llmGenerateJson).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it('calls LLM for borderline score and returns false when judge says no', async () => {
      llmGenerateJson.mockResolvedValue({ answer: 'no' });
      const q = makeQuestion('Real Madrid');
      const result = await validator.validateAsync(q, 'Rael Madird');
      expect(llmGenerateJson).toHaveBeenCalled();
      expect(result).toBe(false);
    });

    it('returns false when LLM throws', async () => {
      llmGenerateJson.mockRejectedValue(new Error('LLM timeout'));
      const q = makeQuestion('Real Madrid');
      const result = await validator.validateAsync(q, 'Rael Madird');
      expect(result).toBe(false);
    });
  });

  // ── matchTop5Entry ────────────────────────────────────────────────────

  describe('matchTop5Entry', () => {
    const entries: Top5Entry[] = [
      { name: 'Lionel Messi', stat: '8' },
      { name: 'Cristiano Ronaldo', stat: '5' },
      { name: 'Kevin De Bruyne', stat: '4' },
      { name: 'Robert Lewandowski', stat: '3' },
      { name: 'Neymar Jr', stat: '2' },
    ];

    it.each([
      // exact full name match
      ['Lionel Messi', 0],
      // last name match
      ['Messi', 0],
      ['Ronaldo', 1],
      // first name match (length >= 3)
      ['Lionel', 0],
      ['Kevin', 2],
      // compound last name
      ['De Bruyne', 2],
      // multi-word prefix
      ['Cristiano Ronaldo', 1],
      // fuzzy match (small typo on full name)
      ['Lionel Mesdi', 0],
      // fuzzy last name (distance 1, length > 4)
      ['Mesdi', 0],
      // fuzzy first name (distance 1, length > 4)
      ['Kevim', 2],
      // Lewandowski by last name
      ['Lewandowski', 3],
      // no match at all
      ['Zinedine Zidane', -1],
      // empty string
      ['', -1],
    ])('submitted="%s" → index %i', (submitted, expectedIndex) => {
      expect(validator.matchTop5Entry(entries, submitted)).toBe(expectedIndex);
    });

    it('matches compound name suffix with fuzzy tolerance', () => {
      const compoundEntries: Top5Entry[] = [
        { name: 'Virgil van Dijk', stat: '10' },
      ];
      // "van Dijk" is a suffix starting at index 1
      expect(validator.matchTop5Entry(compoundEntries, 'van Dijk')).toBe(0);
      // fuzzy on compound suffix (distance 1, length >= 6)
      expect(validator.matchTop5Entry(compoundEntries, 'van Dijck')).toBe(0);
    });

    it('matches multi-word prefix when submitted is prefix of full name', () => {
      const longNameEntries: Top5Entry[] = [
        { name: 'Pierre Emerick Aubameyang', stat: '5' },
      ];
      expect(validator.matchTop5Entry(longNameEntries, 'Pierre Emerick')).toBe(
        0,
      );
    });

    // ── Regression: tier-based scoring beats first-acceptable-wins ─────────

    it('prefers exact-last-name match over fuzzy-first-name match (Cristiano Ronaldo, not Ronald Koeman)', () => {
      // User typed "ronaldo": exact last-name on Cristiano Ronaldo (tier 1)
      // must beat Levenshtein-1 first-name match on Ronald Koeman (tier 8).
      const ronaldoEntries: Top5Entry[] = [
        { name: 'Lionel Messi', stat: '8' },
        { name: 'Ronald Koeman', stat: '5' },
        { name: 'Roberto Carlos', stat: '4' },
        { name: 'Cristiano Ronaldo', stat: '3' },
        { name: 'Roger Milla', stat: '2' },
      ];
      expect(validator.matchTop5Entry(ronaldoEntries, 'ronaldo')).toBe(3);
    });

    it('skips already-filled entries on first pass (Inter Milan filled → AC Milan wins)', () => {
      const milanEntries: Top5Entry[] = [
        { name: 'Inter Milan', stat: '20' },
        { name: 'AC Milan', stat: '19' },
        { name: 'Juventus', stat: '36' },
        { name: 'Genoa', stat: '9' },
        { name: 'Torino', stat: '7' },
      ];
      // First "milan": both teams tie at tier 1, first-occurrence wins.
      const first = validator.matchTop5Entry(milanEntries, 'milan');
      expect(first).toBe(0);

      // Mark Inter Milan filled, retype "milan" — now AC Milan must win.
      const filled: Array<Top5Entry | null> = [
        milanEntries[0],
        null,
        null,
        null,
        null,
      ];
      const second = validator.matchTop5Entry(milanEntries, 'milan', filled);
      expect(second).toBe(1);
    });

    it('still surfaces a filled entry as a no-op signal when nothing else matches', () => {
      // If user re-types something only matching an already-filled entry,
      // the matcher returns that filled index so the caller can no-op
      // instead of incorrectly counting a wrong guess.
      const entries: Top5Entry[] = [
        { name: 'Lionel Messi', stat: '8' },
        { name: 'Cristiano Ronaldo', stat: '5' },
        { name: 'Kevin De Bruyne', stat: '4' },
        { name: 'Robert Lewandowski', stat: '3' },
        { name: 'Neymar Jr', stat: '2' },
      ];
      const filled: Array<Top5Entry | null> = [
        entries[0],
        null,
        null,
        null,
        null,
      ];
      expect(validator.matchTop5Entry(entries, 'messi', filled)).toBe(0);
    });

    it('returns -1 when no entry matches and filledSlots is provided', () => {
      const entries: Top5Entry[] = [
        { name: 'Lionel Messi', stat: '8' },
        { name: 'Cristiano Ronaldo', stat: '5' },
      ];
      const filled: Array<Top5Entry | null> = [entries[0], null];
      expect(validator.matchTop5Entry(entries, 'Zinedine Zidane', filled)).toBe(
        -1,
      );
    });
  });

  // ── Unified tier engine: parity across single-answer & Top5 ───────────

  describe('unified tier engine', () => {
    // Same correct answer + same submitted string → same outcome regardless
    // of whether the question is default-fuzzy, PLAYER_ID, or a TOP_5 entry.
    it.each<[string, string, boolean]>([
      ['Lionel Messi', 'Messi', true], // exact last
      ['Lionel Messi', 'Lionel', true], // exact first
      ['Lionel Messi', 'Mesdi', true], // fuzzy last
      ['Kevin De Bruyne', 'De Bruyne', true], // compound suffix
      ['Cristiano Ronaldo', 'ronaldo', true], // case-insensitive last
      ['Inter Milan', 'Inter', true], // team shorthand first word
      ['Inter Milan', 'Milan', true], // team shorthand last word
      ['Roma', 'AS Roma', true], // reverse-prefix qualifier
      ['Bayern', 'FC Bayern', true], // reverse-prefix qualifier
      ['Lionel Messi', 'Cristiano Ronaldo', false], // unrelated
      ['AC Milan', 'AC', false], // first word too short
    ])(
      'correct="%s" submitted="%s" → %s across default-fuzzy, PLAYER_ID, and TOP_5',
      (correct, submitted, expected) => {
        // 1. Default-fuzzy single-answer
        const defaultQ = makeQuestion(correct);
        expect(validator.validate(defaultQ, submitted)).toBe(expected);

        // 2. PLAYER_ID single-answer
        const playerQ = makeQuestion(correct, 'PLAYER_ID');
        expect(validator.validate(playerQ, submitted)).toBe(expected);

        // 3. TOP_5 list with the same correct answer as the only entry
        const entries: Top5Entry[] = [{ name: correct, stat: '1' }];
        const top5Result = validator.matchTop5Entry(entries, submitted);
        expect(top5Result === 0).toBe(expected);
      },
    );

    it('TOP_5 now supports reverse-prefix qualifier (entries=[Roma], submitted="AS Roma")', () => {
      // Pre-unification, this returned -1 because matchTop5Entry lacked the
      // reverse-prefix tier. Unifying with validateFuzzy gives Top-5 the
      // same "qualifier word" tolerance.
      const entries: Top5Entry[] = [
        { name: 'Roma', stat: '1' },
        { name: 'Lazio', stat: '2' },
      ];
      expect(validator.matchTop5Entry(entries, 'AS Roma')).toBe(0);
    });

    it('PLAYER_ID rejects fuzzy match on short last names (false-positive guard)', () => {
      // Pre-unification, validatePlayerName had no length guard on the
      // final "lastNameDistance <= 1" check, so e.g. "Lo" matched "Mo Li".
      // The unified scorer requires last-name length > 4 for fuzzy tier.
      const q = makeQuestion('Mo Li', 'PLAYER_ID');
      expect(validator.validate(q, 'Lo')).toBe(false);
    });
  });
});

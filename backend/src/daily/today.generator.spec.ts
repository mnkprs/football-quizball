import { Test } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { TodayGenerator } from './today.generator';
import { LlmService } from '../llm/llm.service';
import { QuestionIntegrityService } from '../questions/validators/question-integrity.service';
import type { ValidationResult } from '../common/interfaces/validation.interface';

type LlmMock = {
  generateStructuredJsonWithWebSearch: jest.Mock;
};
type IntegrityMock = {
  verify: jest.Mock<Promise<ValidationResult>, [unknown]>;
  isEnabled: boolean;
};

async function buildGenerator(opts: {
  llmResponse?: unknown;
  llmThrows?: Error;
  integrityEnabled?: boolean;
  verifyImpls?: Array<ValidationResult | Error>;
}): Promise<{ gen: TodayGenerator; llm: LlmMock; integrity: IntegrityMock }> {
  const llm: LlmMock = {
    generateStructuredJsonWithWebSearch: jest.fn().mockImplementation(() => {
      if (opts.llmThrows) {
        throw opts.llmThrows;
      }
      return Promise.resolve(opts.llmResponse);
    }),
  };

  const verifyQueue = [...(opts.verifyImpls ?? [])];
  const integrity: IntegrityMock = {
    isEnabled: opts.integrityEnabled ?? false,
    verify: jest.fn().mockImplementation(() => {
      const next = verifyQueue.shift();
      if (next instanceof Error) {
        return Promise.reject(next);
      }
      return Promise.resolve(next ?? { valid: true });
    }),
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      TodayGenerator,
      { provide: LlmService, useValue: llm },
      { provide: QuestionIntegrityService, useValue: integrity },
    ],
  })
    .setLogger(new Logger())
    .compile();

  const gen = moduleRef.get(TodayGenerator);
  return { gen, llm, integrity };
}

const validQ = (
  overrides: Partial<{ q: string; a: string; w: string[]; e: string }> = {},
) => ({
  question_text:
    overrides.q ??
    'On May 3, 2019, which club did Eden Hazard join from Chelsea?',
  correct_answer: overrides.a ?? 'Real Madrid',
  wrong_choices: overrides.w ?? ['Barcelona', 'Bayern Munich'],
  explanation: overrides.e ?? 'Eden Hazard joined Real Madrid on May 3, 2019.',
});

describe('TodayGenerator', () => {
  describe('generateForDate — grounded LLM path', () => {
    it('returns headline + cleaned questions on a happy LLM response', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'A historic May 3 in football.',
          questions: [
            validQ(),
            validQ({ q: 'Different question?', a: 'Different answer' }),
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.headline).toBe('A historic May 3 in football.');
      expect(result.questions).toHaveLength(2);
    });

    it('returns empty payload when the grounded LLM call throws', async () => {
      const { gen } = await buildGenerator({
        llmThrows: new Error('Vertex 503'),
      });

      const result = await gen.generateForDate(3, 5);

      expect(result).toEqual({ headline: '', questions: [] });
    });

    it('returns empty questions when the LLM responds with zero questions', async () => {
      const { gen } = await buildGenerator({
        llmResponse: { headline: 'h', questions: [] },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toEqual([]);
    });

    it('clamps headline to 120 characters', async () => {
      const longHeadline = 'a'.repeat(200);
      const { gen } = await buildGenerator({
        llmResponse: { headline: longHeadline, questions: [validQ()] },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.headline).toHaveLength(120);
    });
  });

  describe('normalize (via generateForDate) — shape filtering', () => {
    it('drops questions missing question_text or correct_answer', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            validQ(),
            {
              question_text: '',
              correct_answer: 'X',
              wrong_choices: ['a', 'b'],
              explanation: '',
            },
            {
              question_text: 'Q',
              correct_answer: '',
              wrong_choices: ['a', 'b'],
              explanation: '',
            },
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
    });

    it('drops questions with fewer than two wrong choices', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            validQ(),
            { ...validQ(), wrong_choices: ['only one'] },
            { ...validQ(), wrong_choices: [] },
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
    });

    it('caps wrong_choices to exactly 2 even when LLM returns more', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [{ ...validQ(), wrong_choices: ['a', 'b', 'c', 'd'] }],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions[0].wrong_choices).toEqual(['a', 'b']);
    });

    it('trims whitespace and strips empty strings from wrong_choices', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            {
              ...validQ(),
              question_text: '  spaces  ',
              correct_answer: '  Real Madrid  ',
              wrong_choices: ['Barcelona', '', '   ', 'Juventus'],
            },
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions[0].question_text).toBe('spaces');
      expect(result.questions[0].correct_answer).toBe('Real Madrid');
      expect(result.questions[0].wrong_choices).toEqual([
        'Barcelona',
        'Juventus',
      ]);
    });
  });

  describe('isCircular pre-flight (via generateForDate)', () => {
    it('drops questions whose correct_answer appears as a word in the question text', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            {
              question_text:
                "On May 3, 1961, which team won the Cup Winners' Cup, beating Fiorentina?",
              correct_answer: 'Fiorentina',
              wrong_choices: ['Tottenham', 'Atlético'],
              explanation: '',
            },
            validQ(),
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].correct_answer).toBe('Real Madrid');
    });

    it('does not false-positive when the answer is a single common word not in the question', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            {
              question_text: 'Which club was Carlo Ancelotti managing in 2019?',
              correct_answer: 'Madrid',
              wrong_choices: ['Bayern', 'Juventus'],
              explanation: '',
            },
          ],
        },
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
    });

    it('escapes regex metacharacters in correct_answer to avoid runtime errors', async () => {
      const { gen } = await buildGenerator({
        llmResponse: {
          headline: 'h',
          questions: [
            {
              question_text: 'Which manager was sacked at AC Milan in 2024?',
              correct_answer: 'Pioli (interim)',
              wrong_choices: ['Allegri', 'Spalletti'],
              explanation: '',
            },
          ],
        },
      });

      // If unescaped, "(" and ")" would explode the regex. Pure-function safety check.
      await expect(gen.generateForDate(3, 5)).resolves.toBeDefined();
    });
  });

  describe('filterByIntegrity — verifier disabled', () => {
    it('passes questions through untouched when integrity is disabled', async () => {
      const { gen, integrity } = await buildGenerator({
        integrityEnabled: false,
        llmResponse: { headline: 'h', questions: [validQ()] },
      });

      const result = await gen.generateForDate(3, 5);

      expect(integrity.verify).not.toHaveBeenCalled();
      expect(result.questions).toHaveLength(1);
    });
  });

  describe('filterByIntegrity — verifier enabled', () => {
    it('drops a question the verifier rejects', async () => {
      const { gen, integrity } = await buildGenerator({
        integrityEnabled: true,
        llmResponse: {
          headline: 'h',
          questions: [validQ(), validQ({ q: 'Bad q?' })],
        },
        verifyImpls: [
          { valid: true },
          { valid: false, reason: 'hallucinated event' },
        ],
      });

      const result = await gen.generateForDate(3, 5);

      expect(integrity.verify).toHaveBeenCalledTimes(2);
      expect(result.questions).toHaveLength(1);
    });

    it('warns when the verifier rejects every question', async () => {
      const { gen } = await buildGenerator({
        integrityEnabled: true,
        llmResponse: { headline: 'h', questions: [validQ()] },
        verifyImpls: [{ valid: false, reason: 'hallucinated event' }],
      });
      const warnSpy = jest
        .spyOn((gen as any).logger, 'warn')
        .mockImplementation(() => {});

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('dropped all 1 questions'),
      );
    });

    it('applies correctedQuestionText / correctedAnswer / correctedExplanation', async () => {
      const { gen } = await buildGenerator({
        integrityEnabled: true,
        llmResponse: {
          headline: 'h',
          questions: [
            {
              question_text: 'Which Italian club did Steaua defeat in 1986?',
              correct_answer: 'Barcelona',
              wrong_choices: ['Juventus', 'Inter'],
              explanation: 'wrong context',
            },
          ],
        },
        verifyImpls: [
          {
            valid: true,
            correctedQuestionText:
              'Which Spanish club did Steaua defeat in 1986?',
            correctedExplanation:
              'Steaua beat Spanish club Barcelona on penalties.',
          },
        ],
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].question_text).toBe(
        'Which Spanish club did Steaua defeat in 1986?',
      );
      expect(result.questions[0].correct_answer).toBe('Barcelona');
      expect(result.questions[0].explanation).toBe(
        'Steaua beat Spanish club Barcelona on penalties.',
      );
    });

    it('drops a question if a corrected answer collides with the question text (still circular)', async () => {
      const { gen } = await buildGenerator({
        integrityEnabled: true,
        llmResponse: {
          headline: 'h',
          questions: [
            {
              question_text: 'Which team beat Roma in 2024?',
              correct_answer: 'Lazio',
              wrong_choices: ['Inter', 'Milan'],
              explanation: '',
            },
          ],
        },
        verifyImpls: [{ valid: true, correctedAnswer: 'Roma' }],
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(0);
    });

    it('drops a question when verifier itself throws', async () => {
      const { gen } = await buildGenerator({
        integrityEnabled: true,
        llmResponse: {
          headline: 'h',
          questions: [validQ(), validQ({ q: 'q2' })],
        },
        verifyImpls: [new Error('Vertex timeout'), { valid: true }],
      });

      const result = await gen.generateForDate(3, 5);

      expect(result.questions).toHaveLength(1);
    });
  });
});

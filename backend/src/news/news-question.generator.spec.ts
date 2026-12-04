import { NewsQuestionGenerator } from './news-question.generator';
import { QuestionValidator } from '../questions/validators/question.validator';
import type { LlmService } from '../llm/llm.service';

function makeGenerator(questions: object[]) {
  const llm = {
    generateStructuredJson: jest.fn().mockResolvedValue({ questions }),
  } as unknown as LlmService;
  const generator = new NewsQuestionGenerator(llm);
  jest
    .spyOn((generator as any).logger, 'warn')
    .mockImplementation(() => {});
  return generator;
}

const headlines = [
  { headline: 'Messi scores again', url: 'http://example.com/1', date: new Date() },
];

describe('NewsQuestionGenerator — multiple-choice wrong_choices', () => {
  it('keeps a question with 3 valid wrong choices and sets the hint to the first one', async () => {
    const generator = makeGenerator([
      {
        question_text: 'Who scored?',
        correct_answer: ' Messi ',
        wrong_choices: [' Ronaldo ', 'Neymar', 'Mbappe'],
        explanation: 'He scored.',
        headline_url: 'http://example.com/1',
      },
    ]);

    const [q] = await generator.generateFromHeadlines(headlines);

    expect(q.correct_answer).toBe('Messi');
    expect(q.wrong_choices).toEqual(['Ronaldo', 'Neymar', 'Mbappe']);
    expect(q.fifty_fifty_hint).toBe('Ronaldo');
    expect(new QuestionValidator().validate(q)).toMatchObject({ valid: true });
  });

  it('drops a question left with fewer than 3 distinct wrong choices that differ from the answer', async () => {
    const generator = makeGenerator([
      // duplicate (case-insensitive) + equal to the correct answer + blank
      {
        question_text: 'Who scored?',
        correct_answer: 'Messi',
        wrong_choices: ['Ronaldo', 'ronaldo', 'MESSI', ' '],
        explanation: 'x',
      },
      // only two
      {
        question_text: 'Which club?',
        correct_answer: 'Inter',
        wrong_choices: ['Milan', 'Juventus'],
        explanation: 'x',
      },
      // missing entirely (old prompt shape)
      {
        question_text: 'What year?',
        correct_answer: '1999',
        fifty_fifty_hint: '1998',
        explanation: 'x',
      },
    ]);

    await expect(generator.generateFromHeadlines(headlines)).resolves.toEqual([]);
  });
});

import { PoolIntegrityVerifierService } from './pool-integrity-verifier.service';
import { QuestionValidator } from './validators/question.validator';

describe('PoolIntegrityVerifierService — apply mode', () => {
  it('skips (and counts as failed, never deletes) a correction that puts the answer among the wrong choices', async () => {
    const row = {
      id: 'q-1',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      question: {
        question_text: 'Who won the 2010 World Cup?',
        correct_answer: 'Netherlands',
        wrong_choices: ['Spain', 'Germany', 'Uruguay'],
        explanation: 'Spain beat the Netherlands 1-0.',
      },
    };
    const update = jest
      .fn()
      .mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) });
    const del = jest.fn();
    const select = {
      neq: jest.fn().mockReturnThis(),
      in: jest.fn().mockResolvedValue({ data: [row], error: null }),
    };
    const supabase = {
      client: {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue(select),
          update,
          delete: del,
        }),
      },
    };
    const integrity = {
      isEnabled: true,
      verify: jest
        .fn()
        .mockResolvedValue({ valid: true, correctedAnswer: 'Spain' }),
    };
    const service = new PoolIntegrityVerifierService(
      supabase as any,
      integrity as any,
      new QuestionValidator(),
    );

    const res = await service.verifyPoolIntegrity({
      apply: true,
      questionIds: ['q-1'],
    });

    expect(update).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(res.fixed).toBe(0);
    expect(res.failed).toBe(1);
    expect(res.deleted).toBe(0);
    expect(res.failures[0].reason).toContain('correct_answer appears in wrong_choices');
  });

  it('fails a correction that makes the validator throw and carries on with the next row', async () => {
    const top5 = {
      id: 'q-top5',
      category: 'TOP_5',
      difficulty: 'MEDIUM',
      question: {
        question_text: 'Top 5 scorers?',
        correct_answer: 'A, B, C, D, E',
        wrong_choices: [],
        explanation: '',
      },
    };
    const ok = {
      id: 'q-ok',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      question: {
        question_text: 'Who won the 2010 World Cup?',
        correct_answer: 'Netherlands',
        wrong_choices: ['Germany', 'Uruguay', 'Brazil'],
        explanation: 'Spain beat the Netherlands 1-0.',
      },
    };
    const update = jest
      .fn()
      .mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) });
    const del = jest.fn();
    const select = {
      neq: jest.fn().mockReturnThis(),
      in: jest.fn().mockResolvedValue({ data: [top5, ok], error: null }),
    };
    const supabase = {
      client: {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue(select),
          update,
          delete: del,
        }),
      },
    };
    const integrity = {
      isEnabled: true,
      verify: jest
        .fn()
        .mockResolvedValueOnce({
          valid: true,
          correctedTop5: [1, 2, 3, 4, 5].map((n) => ({ name: n, stat: '1' })),
        })
        .mockResolvedValueOnce({ valid: true, correctedAnswer: 'Spain' }),
    };
    const service = new PoolIntegrityVerifierService(
      supabase as any,
      integrity as any,
      new QuestionValidator(),
    );

    const res = await service.verifyPoolIntegrity({
      apply: true,
      questionIds: ['q-top5', 'q-ok'],
    });

    expect(res.failed).toBe(1);
    expect(res.failures[0].id).toBe('q-top5');
    expect(res.fixed).toBe(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(del).not.toHaveBeenCalled();
  });
});

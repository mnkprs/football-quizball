import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventQuizService } from './event-quiz.service';
import { EVENT_QUIZZES } from './event-quiz.registry';

/**
 * unlockQuiz() maps the atomic spend_points_unlock_quiz RPC's JSONB result onto
 * HTTP semantics. These tests pin the security-relevant mapping: cost is taken
 * from the server registry (never the client), insufficient balance is a 409,
 * already-owned is an idempotent success (no error), and an unknown quiz 404s.
 */
describe('EventQuizService.unlockQuiz', () => {
  const USER = 'user-1';
  let rpc: jest.Mock;
  let service: EventQuizService;

  beforeEach(() => {
    rpc = jest.fn();
    const supabase = { client: { rpc } } as any;
    service = new EventQuizService(supabase);
  });

  it('reads the cost from the registry, not the caller', async () => {
    rpc.mockResolvedValue({
      data: { success: true, remaining_points: 0, points_spent: 50 },
      error: null,
    });
    await service.unlockQuiz(USER, 'ucl2026');
    expect(rpc).toHaveBeenCalledWith('spend_points_unlock_quiz', {
      p_user_id: USER,
      p_quiz_key: 'ucl2026',
      p_points_cost: EVENT_QUIZZES.ucl2026.pointsCost,
    });
  });

  it('returns the new balance on a first unlock', async () => {
    rpc.mockResolvedValue({
      data: { success: true, remaining_points: 12, points_spent: 50 },
      error: null,
    });
    const res = await service.unlockQuiz(USER, 'ucl2026');
    expect(res).toEqual({
      unlocked: true,
      already_unlocked: false,
      remaining_points: 12,
    });
  });

  it('is an idempotent no-op when already owned (no re-charge)', async () => {
    rpc.mockResolvedValue({
      data: { success: true, already_unlocked: true, remaining_points: 12 },
      error: null,
    });
    const res = await service.unlockQuiz(USER, 'ucl2026');
    expect(res).toEqual({
      unlocked: true,
      already_unlocked: true,
      remaining_points: 12,
    });
  });

  it('throws 409 Conflict on insufficient points', async () => {
    rpc.mockResolvedValue({
      data: {
        success: false,
        error: 'insufficient_points',
        available: 30,
        required: 50,
      },
      error: null,
    });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('throws 404 when the profile is missing', async () => {
    rpc.mockResolvedValue({
      data: { success: false, error: 'user_not_found' },
      error: null,
    });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws 404 for an unknown quiz key (never calls the RPC)', async () => {
    await expect(service.unlockQuiz(USER, 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it('throws 503 when the RPC itself errors', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

/**
 * getQuestions() is the read-only feed behind the dedicated event modes. The
 * filter is the security-relevant part: it must pin the generation_version
 * marker, not just competition + year, or a later general-generator question for
 * the same tournament would leak unreviewed content into a paid quiz.
 */
describe('EventQuizService.getQuestions', () => {
  /** Chainable Supabase query-builder stub; records every .eq() as [column, value]. */
  function buildClient(rows: unknown[]) {
    const eqCalls: Array<[string, unknown]> = [];
    const builder: any = {
      select: jest.fn(() => builder),
      eq: jest.fn((col: string, val: unknown) => {
        eqCalls.push([col, val]);
        return builder;
      }),
      limit: jest.fn(() => Promise.resolve({ data: rows, error: null })),
    };
    const from = jest.fn(() => builder);
    return { supabase: { client: { from } } as any, eqCalls, from };
  }

  const poolRow = (text: string) => ({
    id: `id-${text}`,
    difficulty: 'MEDIUM',
    question: {
      question_text: text,
      correct_answer: 'right',
      wrong_choices: ['a', 'b', 'c'],
      explanation: 'because',
    },
  });

  it('scopes the query to the marker as well as category/competition/year', async () => {
    const { supabase, eqCalls, from } = buildClient([poolRow('q1')]);
    await new EventQuizService(supabase).getQuestions('mundial2026');

    const cfg = EVENT_QUIZZES.mundial2026;
    expect(from).toHaveBeenCalledWith('question_pool');
    expect(eqCalls).toEqual(
      expect.arrayContaining([
        ['category', cfg.category],
        ['competition_id', cfg.competitionId],
        ['event_year', cfg.eventYear],
        ['generation_version', cfg.generationVersion],
      ]),
    );
  });

  it('drops rows that are not MCQ-shaped (fewer than 3 distractors)', async () => {
    const thin = poolRow('thin');
    thin.question.wrong_choices = ['only-one'];
    const { supabase } = buildClient([poolRow('good'), thin]);

    const out = await new EventQuizService(supabase).getQuestions('mundial2026');
    expect(out).toHaveLength(1);
    expect(out[0].question_text).toBe('good');
    expect(out[0].options).toHaveLength(4);
    expect(out[0].options).toContain('right');
  });

  it('throws 404 for an unknown quiz key (never queries the pool)', async () => {
    const { supabase, from } = buildClient([]);
    await expect(
      new EventQuizService(supabase).getQuestions('nope'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(from).not.toHaveBeenCalled();
  });
});

describe('event-quiz registry — unlock cost', () => {
  it.each(Object.keys(EVENT_QUIZZES))(
    '%s has a positive points cost (server-authoritative source of truth)',
    (key) => {
      expect(EVENT_QUIZZES[key].pointsCost).toBeGreaterThan(0);
    },
  );

  it('every event has a distinct generation_version marker', () => {
    const markers = Object.values(EVENT_QUIZZES).map((e) => e.generationVersion);
    expect(new Set(markers).size).toBe(markers.length);
  });
});

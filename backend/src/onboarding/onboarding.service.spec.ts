/**
 * OnboardingService characterization tests.
 *
 * Key focus: idempotency / read-only contract.
 * getOnboardingQuestions() is a READ-ONLY SELECT from question_pool.
 * It must never INSERT — calling it multiple times for the same user
 * must not create duplicate data.
 *
 * Supabase chain mock pattern (from push.service.spec.ts):
 *   from().select().eq().eq().limit() — terminal resolved call is .limit()
 *   or more precisely the chain resolves at the last chained method.
 *
 * Chain inspection: OnboardingService.drawOne calls
 *   supabase.client.from('question_pool').select(...).eq(...).eq(...).limit(N)
 * The terminal promise is on .limit().
 */

import { OnboardingService } from './onboarding.service';
import type { OnboardingQuestion } from './onboarding.types';

// ---------------------------------------------------------------------------
// Chain mock helpers
// ---------------------------------------------------------------------------

function buildChain(overrides: Record<string, jest.Mock> = {}) {
  const chain: Record<string, jest.Mock> = {
    select: jest.fn(),
    eq: jest.fn(),
    limit: jest.fn(),
    insert: jest.fn(),
    upsert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    ...overrides,
  };
  Object.keys(chain).forEach((key) => chain[key].mockReturnValue(chain));
  return chain;
}

function buildMockSupabase(chain: ReturnType<typeof buildChain>) {
  return {
    client: {
      from: jest.fn().mockReturnValue(chain),
    },
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makePoolRow(opts: {
  category?: string;
  answer?: string;
  wrongChoices?: string[];
  questionText?: string;
  imageUrl?: string | null;
  answerType?: string | null;
}) {
  return {
    image_url: opts.imageUrl ?? null,
    answer_type: opts.answerType ?? 'team',
    question: {
      id: 'q-' + Math.random().toString(36).slice(2),
      question_text: opts.questionText ?? 'Which team won the league?',
      correct_answer: opts.answer ?? 'Arsenal',
      wrong_choices: opts.wrongChoices ?? ['Chelsea', 'Liverpool'],
      explanation: 'Because Arsenal did.',
      meta: {},
    },
  };
}

/** Returns a row set that satisfies all 5 categories with valid MC candidates. */
function makeValidPoolRows() {
  return [
    makePoolRow({
      category: 'LOGO_QUIZ',
      answer: 'ManUtd',
      imageUrl: 'http://img.com/mu.png',
      answerType: 'team',
    }),
    makePoolRow({ category: 'GEOGRAPHY', answer: 'London' }),
    makePoolRow({ category: 'HISTORY', answer: '1966' }),
    makePoolRow({ category: 'PLAYER_ID', answer: 'Pelé' }),
    // HIGHER_OR_LOWER needs embedded wrong_choices
    makePoolRow({
      category: 'HIGHER_OR_LOWER',
      answer: 'Messi',
      wrongChoices: ['Ronaldo'],
      answerType: null,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Helper: make service and wire limit() to resolve for each drawOne call
// ---------------------------------------------------------------------------

function makeService(chain: ReturnType<typeof buildChain>): OnboardingService {
  return new OnboardingService(buildMockSupabase(chain) as any);
}

// ---------------------------------------------------------------------------
// READ-ONLY contract — never inserts
// ---------------------------------------------------------------------------

describe('OnboardingService — read-only contract (idempotency)', () => {
  it('never calls insert on question_pool — SELECT only', async () => {
    const chain = buildChain();
    // Resolve every limit() call with one valid row for that category
    const rows = makeValidPoolRows();
    chain.limit
      .mockResolvedValueOnce({ data: [rows[0]], error: null }) // LOGO_QUIZ
      .mockResolvedValueOnce({ data: [rows[4]], error: null }) // HIGHER_OR_LOWER
      .mockResolvedValueOnce({ data: [rows[1]], error: null }) // GEOGRAPHY
      .mockResolvedValueOnce({ data: [rows[2]], error: null }) // HISTORY
      .mockResolvedValueOnce({ data: [rows[3]], error: null }); // PLAYER_ID

    const svc = makeService(chain);
    await svc.getOnboardingQuestions();

    expect(chain.insert).not.toHaveBeenCalled();
    expect(chain.upsert).not.toHaveBeenCalled();
    expect(chain.update).not.toHaveBeenCalled();
    expect(chain.delete).not.toHaveBeenCalled();
  });

  it('calling getOnboardingQuestions twice does NOT double-create profile rows', async () => {
    // This is the critical idempotency assertion from Wave 3 Step 5.
    // The service is read-only — any call to insert is a bug.
    const chain = buildChain();
    const rows = makeValidPoolRows();
    // Wire 10 limit() responses for 2 calls × 5 categories
    chain.limit
      .mockResolvedValueOnce({ data: [rows[0]], error: null })
      .mockResolvedValueOnce({ data: [rows[4]], error: null })
      .mockResolvedValueOnce({ data: [rows[1]], error: null })
      .mockResolvedValueOnce({ data: [rows[2]], error: null })
      .mockResolvedValueOnce({ data: [rows[3]], error: null })
      .mockResolvedValueOnce({ data: [rows[0]], error: null })
      .mockResolvedValueOnce({ data: [rows[4]], error: null })
      .mockResolvedValueOnce({ data: [rows[1]], error: null })
      .mockResolvedValueOnce({ data: [rows[2]], error: null })
      .mockResolvedValueOnce({ data: [rows[3]], error: null });

    const svc = makeService(chain);
    await svc.getOnboardingQuestions();
    await svc.getOnboardingQuestions();

    // Neither call should have inserted anything
    expect(chain.insert).not.toHaveBeenCalled();
  });

  it('queries question_pool table (not profiles)', async () => {
    const chain = buildChain();
    chain.limit.mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    const mockFrom = buildMockSupabase(chain).client.from as jest.Mock;
    // Rebuild with spied from
    const spiedSupabase = {
      client: { from: jest.fn().mockReturnValue(chain) },
    };
    const svcWithSpy = new OnboardingService(spiedSupabase as any);

    await svcWithSpy.getOnboardingQuestions();

    // Only question_pool should be touched — never profiles
    const calledTables = (
      spiedSupabase.client.from as jest.Mock
    ).mock.calls.map((c) => c[0]);
    expect(calledTables.every((t: string) => t === 'question_pool')).toBe(true);
    expect(calledTables).not.toContain('profiles');
    void mockFrom; // suppress unused warning
  });
});

// ---------------------------------------------------------------------------
// Happy path — returns up to 5 questions
// ---------------------------------------------------------------------------

describe('OnboardingService — getOnboardingQuestions happy path', () => {
  it('returns up to 5 questions, one per category', async () => {
    const chain = buildChain();
    const rows = makeValidPoolRows();
    chain.limit
      .mockResolvedValueOnce({ data: [rows[0]], error: null })
      .mockResolvedValueOnce({ data: [rows[4]], error: null })
      .mockResolvedValueOnce({ data: [rows[1]], error: null })
      .mockResolvedValueOnce({ data: [rows[2]], error: null })
      .mockResolvedValueOnce({ data: [rows[3]], error: null });

    const svc = makeService(chain);
    const result = await svc.getOnboardingQuestions();

    expect(result.length).toBeLessThanOrEqual(5);
    expect(result.length).toBeGreaterThan(0);
  });

  it('each returned question has category, prompt, choices, correct_answer', async () => {
    const chain = buildChain();
    chain.limit
      .mockResolvedValueOnce({
        data: [
          makePoolRow({
            answer: 'Arsenal',
            wrongChoices: ['Chelsea', 'Liverpool'],
          }),
        ],
        error: null,
      })
      .mockResolvedValue({ data: [], error: null }); // rest are empty

    const svc = makeService(chain);
    const result = await svc.getOnboardingQuestions();

    for (const q of result) {
      expect(q).toHaveProperty('category');
      expect(q).toHaveProperty('prompt');
      expect(q).toHaveProperty('choices');
      expect(q).toHaveProperty('correct_answer');
      expect(q.choices).toContain(q.correct_answer);
    }
  });

  it('correct_answer is always included in choices', async () => {
    const chain = buildChain();
    chain.limit
      .mockResolvedValueOnce({
        data: [
          makePoolRow({
            answer: 'Real Madrid',
            wrongChoices: ['Barca', 'Atletico'],
          }),
        ],
        error: null,
      })
      .mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    const [q] = await svc.getOnboardingQuestions();

    if (q) {
      expect(q.choices).toContain(q.correct_answer);
    }
  });
});

// ---------------------------------------------------------------------------
// Partial results — category pool exhaustion
// ---------------------------------------------------------------------------

describe('OnboardingService — partial results / empty pools', () => {
  it('returns fewer than 5 questions when some category pools are empty', async () => {
    const chain = buildChain();
    chain.limit
      .mockResolvedValueOnce({
        data: [
          makePoolRow({
            answer: 'Arsenal',
            wrongChoices: ['Chelsea', 'Liverpool'],
          }),
        ],
        error: null,
      })
      .mockResolvedValue({ data: [], error: null }); // 4 empty categories

    const svc = makeService(chain);
    const result = await svc.getOnboardingQuestions();

    expect(result.length).toBe(1);
  });

  it('returns empty array when all category pools are empty', async () => {
    const chain = buildChain();
    chain.limit.mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    const result = await svc.getOnboardingQuestions();

    expect(result).toEqual([]);
  });

  it('skips a category when DB query errors for it', async () => {
    const chain = buildChain();
    chain.limit
      .mockResolvedValueOnce({ data: null, error: { message: 'query failed' } }) // LOGO_QUIZ errors
      .mockResolvedValueOnce({
        data: [
          makePoolRow({
            answer: 'Messi',
            wrongChoices: ['Ronaldo'],
            answerType: null,
          }),
        ],
        error: null,
      }) // HIGHER_OR_LOWER
      .mockResolvedValue({ data: [], error: null }); // rest empty

    const svc = makeService(chain);
    // Suppress logger output
    jest.spyOn((svc as any).logger, 'error').mockImplementation(() => {});
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    const result = await svc.getOnboardingQuestions();

    // LOGO_QUIZ failed → at most 1 question (HIGHER_OR_LOWER), not 5
    expect(result.length).toBeLessThan(5);
  });
});

// ---------------------------------------------------------------------------
// HIGHER_OR_LOWER — must have embedded wrong_choices
// ---------------------------------------------------------------------------

describe('OnboardingService — HIGHER_OR_LOWER category constraints', () => {
  it('skips HIGHER_OR_LOWER row that has no embedded wrong_choices', async () => {
    const chain = buildChain();
    const rowWithoutWrongChoices = makePoolRow({
      answer: 'Messi',
      wrongChoices: [],
      answerType: null,
    });

    chain.limit
      .mockResolvedValueOnce({ data: [], error: null }) // LOGO_QUIZ
      .mockResolvedValueOnce({ data: [rowWithoutWrongChoices], error: null }) // HIGHER_OR_LOWER
      .mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    const result = await svc.getOnboardingQuestions();

    // HIGHER_OR_LOWER was skipped — no question for that category
    const holQ = result.find(
      (q: OnboardingQuestion) => q.category === 'HIGHER_OR_LOWER',
    );
    expect(holQ).toBeUndefined();
  });

  it('includes HIGHER_OR_LOWER question when row has at least one wrong_choice', async () => {
    const chain = buildChain();
    const validHolRow = makePoolRow({
      answer: 'Messi',
      wrongChoices: ['Ronaldo'],
      answerType: null,
    });

    chain.limit
      .mockResolvedValueOnce({ data: [], error: null }) // LOGO_QUIZ
      .mockResolvedValueOnce({ data: [validHolRow], error: null }) // HIGHER_OR_LOWER
      .mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    const result = await svc.getOnboardingQuestions();

    const holQ = result.find(
      (q: OnboardingQuestion) => q.category === 'HIGHER_OR_LOWER',
    );
    expect(holQ).toBeDefined();
    expect(holQ?.choices).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Safety net — <2 choices skipped
// ---------------------------------------------------------------------------

describe('OnboardingService — minimum choices safety net', () => {
  it('skips question when assembled choices count is less than 2', async () => {
    const chain = buildChain();
    // A row with no wrong_choices and no donor pool → only correct_answer → 1 choice → skipped
    const lonelyRow = makePoolRow({
      answer: 'Juventus',
      wrongChoices: [],
      answerType: 'team',
    });

    chain.limit
      .mockResolvedValueOnce({ data: [lonelyRow], error: null }) // LOGO_QUIZ — only 1 item, no donors
      .mockResolvedValue({ data: [], error: null });

    const svc = makeService(chain);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {});

    const result = await svc.getOnboardingQuestions();

    // With only 1 candidate and no embedded wrongs, choices < 2 → skipped
    const logoQ = result.find(
      (q: OnboardingQuestion) => q.category === 'LOGO_QUIZ',
    );
    expect(logoQ).toBeUndefined();
  });
});

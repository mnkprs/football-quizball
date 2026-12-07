/**
 * DailyService — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. getTodaysQuestions: returns cached questions when DB has a row; does NOT
 *      call the generator again on a same-day second call (determinism).
 *   2. getTodaysQuestions: falls back to generator when DB has no row; saves and
 *      returns the generated set.
 *   3. getTodaysQuestions: returns [] when generator produces nothing (pool
 *      exhaustion / no events for date).
 *   4. checkAnswer: returns null + logs warn when daily_questions row is missing.
 *   5. checkAnswer: returns verdict without xp on duplicate (upsert ignoreDuplicates).
 *   6. checkAnswer: returns verdict with xp on first answer.
 *   7. getMetadata: returns count=0 and headline=null when no row exists.
 *   8. FIXME: fetchForDate silently returns [] on Supabase error — no logger.warn.
 *
 * Date determinism:
 *   jest.useFakeTimers freezes Date so getTodayDateStr() returns '2026-05-24'.
 *   Two calls on the same frozen day must return the same question_text values
 *   (choices may shuffle — do NOT assert on choices order).
 */

import { Test, TestingModule } from '@nestjs/testing';
import { DailyService } from './daily.service';
import { TodayGenerator } from './today.generator';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import { XpService } from '../xp/xp.service';
import { QuestionIntegrityService } from '../questions/validators/question-integrity.service';

// ─── Mock factories ───────────────────────────────────────────────────────────

const FROZEN_DATE = '2026-05-24T12:00:00.000Z';

function makeStoredQuestions() {
  return [
    {
      question_text: 'Who scored in 1966?',
      correct_answer: 'Geoff Hurst',
      wrong_choices: ['Bobby Moore', 'Pele'],
      explanation: 'He scored a hat-trick.',
    },
  ];
}

function makeSupabaseMock(
  overrides: {
    dailyQuestionsData?: object | null;
    dailyQuestionsError?: object | null;
    upsertResult?: object;
    progressInsert?: object;
    progressData?: object | null;
  } = {},
) {
  const {
    dailyQuestionsData = {
      questions: makeStoredQuestions(),
      created_at: FROZEN_DATE,
      headline: 'On this day',
    },
    dailyQuestionsError = null,
    upsertResult = { error: null },
    progressInsert = { data: [{ correct: true }], error: null },
    progressData = null,
  } = overrides;

  // Base query builder — supports chaining `.from(...).select(...).eq(...).maybeSingle()`.
  // Stateful like the table: a successful first write becomes what later reads see.
  let storedRow: object | null = dailyQuestionsData;
  const maybeSingleDailyQuestions = jest.fn().mockImplementation(() =>
    Promise.resolve({ data: storedRow, error: dailyQuestionsError }),
  );

  const eqChain = {
    eq: jest.fn().mockReturnThis(),
    maybeSingle: maybeSingleDailyQuestions,
    order: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
  };

  const selectFromDailyQuestions = jest.fn().mockReturnValue(eqChain);

  // user_daily_progress upsert chain
  const progressSelectChain = {
    select: jest.fn().mockResolvedValue(progressInsert),
  };
  const progressUpsertChain = {
    upsert: jest.fn().mockReturnValue(progressSelectChain),
  };

  // user_daily_progress read chain (for getDailyAnswerStreak)
  const progressReadChain = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockResolvedValue({ data: [], error: null }),
  };

  // `.upsert(...).select()` returns the row only when this call inserted it.
  const dailyQuestionsUpsert = jest.fn().mockImplementation((row: object) => {
    const inserted =
      !(upsertResult as { error?: unknown }).error && !storedRow;
    if (inserted) storedRow = row;
    return {
      select: jest
        .fn()
        .mockResolvedValue({ data: inserted ? [row] : [], ...upsertResult }),
    };
  });

  const fromMap: Record<string, object> = {
    daily_questions: {
      select: selectFromDailyQuestions,
      upsert: dailyQuestionsUpsert,
    },
    user_daily_progress: {
      upsert: jest.fn().mockReturnValue(progressSelectChain),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockResolvedValue({ data: [], error: null }),
    },
  };

  return {
    client: {
      from: jest.fn().mockImplementation(
        (table: string) =>
          fromMap[table] ?? {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: null, error: null }),
          },
      ),
    },
    updateDailyStreak: jest
      .fn()
      .mockResolvedValue({ current_daily_streak: 1, awarded_today: true }),
  };
}

function makeTodayGenerator(questions = makeStoredQuestions()) {
  return {
    generateForDate: jest.fn().mockResolvedValue({
      headline: 'Generated headline',
      questions,
    }),
  };
}

function makeRedisService() {
  return {
    acquireLockToken: jest.fn().mockResolvedValue('test-token'),
    releaseLockToken: jest.fn().mockResolvedValue(true),
  };
}

function makeXpService() {
  return {
    awardForAnswer: jest.fn().mockResolvedValue({
      xp_gained: 10,
      total_xp: 110,
      level: 2,
      leveled_up: false,
    }),
    awardStreakBonus: jest.fn().mockResolvedValue(null),
  };
}

async function buildModule(
  supabase: object,
  generator: object,
  xpService?: object,
): Promise<TestingModule> {
  return Test.createTestingModule({
    providers: [
      DailyService,
      { provide: SupabaseService, useValue: supabase },
      { provide: TodayGenerator, useValue: generator },
      { provide: RedisService, useValue: makeRedisService() },
      { provide: XpService, useValue: xpService ?? makeXpService() },
      { provide: QuestionIntegrityService, useValue: { isEnabled: false } },
    ],
  }).compile();
}

// ─── Date determinism ─────────────────────────────────────────────────────────

describe('DailyService — getTodaysQuestions (date determinism)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns same question_text values on two calls on the same frozen day', async () => {
    const supabase = makeSupabaseMock();
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const first = await service.getTodaysQuestions();
    const second = await service.getTodaysQuestions();

    // choices may shuffle — assert on stable fields only
    expect(first.map((q) => q.question_text)).toEqual(
      second.map((q) => q.question_text),
    );
    expect(first.map((q) => q.correct_answer)).toEqual(
      second.map((q) => q.correct_answer),
    );
  });

  it('does NOT call generator when DB already has questions for today', async () => {
    const supabase = makeSupabaseMock();
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    await service.getTodaysQuestions();

    expect(generator.generateForDate).not.toHaveBeenCalled();
  });
});

// ─── Pool exhaustion / generator fallback ─────────────────────────────────────

describe('DailyService — getTodaysQuestions (pool exhaustion)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns [] when generator returns empty array (no events for today)', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator([]);
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const result = await service.getTodaysQuestions();

    expect(result).toEqual([]);
  });

  it('calls generator when DB has no row for today', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const result = await service.getTodaysQuestions();

    expect(generator.generateForDate).toHaveBeenCalledWith(24, 5); // day=24, month=5 for 2026-05-24
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]).toMatchObject({
      question_text: expect.any(String),
      correct_answer: expect.any(String),
    });
  });
});

// ─── checkAnswer ──────────────────────────────────────────────────────────────

describe('DailyService — checkAnswer', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns null and warns when daily_questions row is missing', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: null,
      dailyQuestionsError: { message: 'not found' },
    });
    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    // Spy on the logger to confirm warn is called
    const loggerWarn = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => {});

    const result = await service.checkAnswer('user-1', 0, 'anything');

    expect(result).toBeNull();
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[checkAnswer]'),
    );
  });

  it('returns verdict without xp when duplicate answer (upsert ignoreDuplicates returns empty)', async () => {
    // Build a supabase where the questions exist but upsert returns empty (duplicate)
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: null,
      },
      progressInsert: { data: [], error: null }, // empty = duplicate
    });

    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    const result = await service.checkAnswer('user-1', 0, 'Geoff Hurst');

    expect(result).not.toBeNull();
    expect(result!.correct).toBe(true);
    expect(result!.correct_answer).toBe('Geoff Hurst');
    expect(result!.xp).toBeUndefined(); // no XP on duplicate
  });

  it('returns verdict with xp on first correct answer', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: null,
      },
      progressInsert: { data: [{ correct: true }], error: null },
    });

    const xpService = makeXpService();
    const module = await buildModule(supabase, makeTodayGenerator(), xpService);
    const service = module.get<DailyService>(DailyService);

    const result = await service.checkAnswer('user-1', 0, 'Geoff Hurst');

    expect(result).not.toBeNull();
    expect(result!.correct).toBe(true);
    expect(result!.xp).toMatchObject({
      xp_gained: expect.any(Number),
      total_xp: expect.any(Number),
      level: expect.any(Number),
      leveled_up: expect.any(Boolean),
    });
    expect(xpService.awardForAnswer).toHaveBeenCalledWith(
      'user-1',
      true,
      'daily',
    );
  });

  it('advances the daily-play streak on a first answer (so the reward becomes claimable)', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: null,
      },
      progressInsert: { data: [{ correct: true }], error: null },
    });

    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    await service.checkAnswer('user-1', 0, 'Geoff Hurst');

    expect(supabase.updateDailyStreak).toHaveBeenCalledWith('user-1');
  });

  it('does NOT advance the streak on a duplicate answer', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: null,
      },
      // Empty insert result = already answered (ignoreDuplicates).
      progressInsert: { data: [], error: null },
    });

    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    await service.checkAnswer('user-1', 0, 'Geoff Hurst');

    expect(supabase.updateDailyStreak).not.toHaveBeenCalled();
  });

  it('is case-insensitive for answer matching', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: null,
      },
      progressInsert: { data: [{ correct: true }], error: null },
    });

    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    const result = await service.checkAnswer('user-1', 0, 'GEOFF HURST');

    expect(result).not.toBeNull();
    expect(result!.correct).toBe(true);
  });
});

// ─── getMetadata ──────────────────────────────────────────────────────────────

describe('DailyService — getMetadata', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns count=0 and headline=null when no row exists for today', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    const result = await service.getMetadata();

    expect(result.count).toBe(0);
    expect(result.headline).toBeNull();
    expect(result.publishedAt).toBeNull();
  });

  it('returns count and headline when row exists', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: {
        questions: makeStoredQuestions(),
        created_at: FROZEN_DATE,
        headline: 'On this day in football',
      },
    });
    const module = await buildModule(supabase, makeTodayGenerator());
    const service = module.get<DailyService>(DailyService);

    const result = await service.getMetadata();

    expect(result.count).toBe(1);
    expect(result.headline).toBe('On this day in football');
    expect(result.resetsAt).toContain('2026-05-25');
  });
});

// ─── fetchForDate observability ──────────────────────────────────────────────

describe('DailyService — fetchForDate observability', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('calls logger.warn and returns [] when Supabase returns an error on daily_questions fetch', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: null,
      dailyQuestionsError: { message: 'connection refused', code: '08006' },
    });
    // Generator returns [] so getTodaysQuestions does not save/regenerate
    const generator = makeTodayGenerator([]);
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const warnSpy = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => {});

    const result = await service.getTodaysQuestions();

    expect(result).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
    const firstCallArgs = warnSpy.mock.calls[0];
    expect(String(firstCallArgs[0])).toContain('[fetchForDate]');
    expect(String(firstCallArgs[0])).toContain('2026-05-24');
    expect(String(firstCallArgs[0])).toContain('connection refused');
  });

  it('does NOT call logger.warn when Supabase returns no row (data=null, error=null)', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: null,
      dailyQuestionsError: null,
    });
    const generator = makeTodayGenerator([]);
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const warnSpy = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => {});

    await service.getTodaysQuestions();

    const fetchForDateWarn = warnSpy.mock.calls.find((args) =>
      String(args[0]).includes('[fetchForDate]'),
    );
    expect(fetchForDateWarn).toBeUndefined();
  });
});
// --- Step 17 audit: same-day idempotency (no duplicate save) -----------------
describe('DailyService -- same-day idempotency (no duplicate DB row)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('calls saveForDate (upsert) exactly once when getTodaysQuestions is called twice on the same day', async () => {
    // First call: DB has no row -> generates and saves. The generating call
    // reads twice (once before taking the generation lock, once inside it —
    // the re-check that stops a second worker regenerating), so TWO empty
    // reads precede the generate.
    // Second call: DB now has a row -> served from cache, no second save.
    const maybeSingle = jest
      .fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValue({
        data: {
          questions: makeStoredQuestions(),
          created_at: FROZEN_DATE,
          headline: 'On this day',
        },
        error: null,
      });
    const eqChain = {
      eq: jest.fn().mockReturnThis(),
      maybeSingle,
      order: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
    };
    const dailyQuestionsUpsert = jest.fn().mockReturnValue({
      select: jest.fn().mockResolvedValue({ data: [], error: null }),
    });
    const fromMap: Record<string, object> = {
      daily_questions: {
        select: jest.fn().mockReturnValue(eqChain),
        upsert: dailyQuestionsUpsert,
      },
      user_daily_progress: {
        upsert: jest.fn().mockReturnValue({
          select: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockResolvedValue({ data: [], error: null }),
      },
    };
    const supabase = {
      client: {
        from: jest.fn().mockImplementation((table: string) => fromMap[table]),
      },
    };
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);
    await service.getTodaysQuestions(); // first call: empty DB -> generate + save
    await service.getTodaysQuestions(); // second call: DB has row -> return cached
    expect(dailyQuestionsUpsert).toHaveBeenCalledTimes(1);
    expect(generator.generateForDate).toHaveBeenCalledTimes(1);
  });
});
// --- Step 17 audit: timezone handling ----------------------------------------
describe('DailyService -- timezone handling (UTC date key consistency)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('passes generator day/month args consistent with the UTC-based DB date key', async () => {
    // Freeze at UTC noon. getTodayDateStr() = toISOString() = '2026-05-24'.
    // Generator must receive (24, 5) -- the UTC calendar date, not local time.
    jest.setSystemTime(new Date('2026-05-24T12:00:00.000Z'));
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);
    await service.getTodaysQuestions();
    expect(generator.generateForDate).toHaveBeenCalledWith(24, 5);
  });
});
// Timezone regression coverage for the UTC-everywhere fix
// (docs/testing/post-245-followup-plan.md P1 #2).
//
// Previously getTodayDateStr() used UTC (toISOString().slice(0,10)) but the
// generator args used new Date().getDate() / .getMonth() (LOCAL). With the fix,
// both derivations go through getUTCDate()/getUTCMonth(), so the DB key and
// the generator's day/month always agree.
//
// We exercise this without mutating TZ at worker startup by directly stubbing
// the toLocaleString/getDate-style behavior via a frozen system time. The
// service uses getUTCDate()/getUTCMonth() which are timezone-independent, so
// freezing the UTC instant is sufficient to prove correctness.
describe('DailyService -- timezone divergence (UTC-everywhere)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes UTC day/month to generator when wall clock is 23:00 in UTC-12 (= 11:00 next-day UTC)', async () => {
    // 2026-05-25T11:00:00Z — UTC date is May 25, day=25, month=5.
    // A pre-fix run in a far-east local TZ would have called the generator
    // with the LOCAL day/month, drifting one day off the UTC DB key.
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date('2026-05-25T11:00:00.000Z'));

    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    await service.getTodaysQuestions();

    expect(generator.generateForDate).toHaveBeenCalledWith(25, 5);
  });

  it('keeps DB key (UTC date) and generator args aligned across UTC midnight rollover', async () => {
    // Just before UTC midnight: 2026-05-24T23:59:00Z — still day=24.
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date('2026-05-24T23:59:00.000Z'));

    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    await service.getTodaysQuestions();
    expect(generator.generateForDate).toHaveBeenCalledWith(24, 5);

    // Roll forward past UTC midnight: 2026-05-25T00:01:00Z — now day=25.
    jest.setSystemTime(new Date('2026-05-25T00:01:00.000Z'));
    const supabase2 = makeSupabaseMock({ dailyQuestionsData: null });
    const generator2 = makeTodayGenerator();
    const module2 = await buildModule(supabase2, generator2);
    const service2 = module2.get<DailyService>(DailyService);

    await service2.getTodaysQuestions();
    expect(generator2.generateForDate).toHaveBeenCalledWith(25, 5);
  });

  it('pregenerateToday also passes UTC day/month to the generator', async () => {
    // 2026-12-31T23:30:00Z — UTC last day of year, day=31, month=12.
    // Catches the cross-month / cross-year edge case the original bug
    // mishandled in any local TZ that crosses midnight before/after UTC.
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date('2026-12-31T23:30:00.000Z'));

    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    await service.pregenerateToday();

    expect(generator.generateForDate).toHaveBeenCalledWith(31, 12);
  });

  it('two same-UTC-day calls return same question_text (idempotency under UTC key)', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date('2026-05-24T01:00:00.000Z'));

    const supabase = makeSupabaseMock();
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);

    const first = await service.getTodaysQuestions();

    // Advance within the same UTC day (still 2026-05-24).
    jest.setSystemTime(new Date('2026-05-24T22:00:00.000Z'));
    const second = await service.getTodaysQuestions();

    expect(first.map((q) => q.question_text)).toEqual(
      second.map((q) => q.question_text),
    );
  });
});
// --- Step 17 audit: regeneration on LLM failure ------------------------------
describe('DailyService -- pregenerateToday does not save on LLM failure', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('does not call saveForDate when generator returns empty questions (LLM failure path)', async () => {
    // DB has no row; generator returns [] (LLM hard-fail or unverifiable content).
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator([]);
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);
    await service.pregenerateToday();
    // saveForDate must not be called when questions is empty
    const dailyQuestionsUpsert = (supabase.client.from as jest.Mock)(
      'daily_questions',
    ).upsert as jest.Mock;
    expect(dailyQuestionsUpsert).not.toHaveBeenCalled();
    expect(generator.generateForDate).toHaveBeenCalledTimes(1);
  });

  it('logs an error when a run saves nothing, and the next tick generates and saves', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    generator.generateForDate.mockResolvedValueOnce({
      headline: '',
      questions: [],
    });
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);
    const errorSpy = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => {});

    await service.pregenerateTodayCron();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('2026-05-24: generation saved NO questions'),
    );

    await service.pregenerateTodayCron();
    const upsert = (supabase.client.from as jest.Mock)('daily_questions')
      .upsert as jest.Mock;
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(generator.generateForDate).toHaveBeenCalledTimes(2);
  });

  it('does not generate when the existence check fails (would overwrite a live set)', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsError: { message: 'connection refused' },
    });
    const generator = makeTodayGenerator();
    const module = await buildModule(supabase, generator);
    const service = module.get<DailyService>(DailyService);
    const errorSpy = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => {});

    await service.pregenerateToday();

    expect(generator.generateForDate).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('connection refused'),
    );
  });
});

// ─── W0.6/W0.7 — every generation path shares ONE distributed lock ───────────
// Boot, cron and the lazy request fallback each fire per worker per replica;
// only the lock holder may spend LLM tokens.

describe('DailyService -- generation lock (boot + lazy fallback)', () => {
  function makeLockableRedis(token: string | null) {
    return {
      acquireLockToken: jest.fn().mockResolvedValue(token),
      releaseLockToken: jest.fn().mockResolvedValue(true),
    };
  }

  async function buildWithRedis(
    supabase: object,
    generator: object,
    redis: object,
  ) {
    const module = await Test.createTestingModule({
      providers: [
        DailyService,
        { provide: SupabaseService, useValue: supabase },
        { provide: TodayGenerator, useValue: generator },
        { provide: RedisService, useValue: redis },
        { provide: XpService, useValue: makeXpService() },
        { provide: QuestionIntegrityService, useValue: { isEnabled: false } },
      ],
    }).compile();
    return module.get<DailyService>(DailyService);
  }

  /** onModuleInit fires the pre-generate as a void promise — flush it. */
  async function flushAsync() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('boot pre-generate is SKIPPED when another worker holds the lock', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const redis = makeLockableRedis(null); // lock held elsewhere
    const service = await buildWithRedis(supabase, generator, redis);

    service.onModuleInit();
    await flushAsync();

    expect(generator.generateForDate).not.toHaveBeenCalled();
    expect(redis.releaseLockToken).not.toHaveBeenCalled();
  });

  it('boot pre-generate runs and releases with its own token when the lock is won', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const redis = makeLockableRedis('boot-token');
    const service = await buildWithRedis(supabase, generator, redis);

    service.onModuleInit();
    await flushAsync();

    expect(generator.generateForDate).toHaveBeenCalledTimes(1);
    expect(redis.releaseLockToken).toHaveBeenCalledWith(
      'lock:cron:daily-pregenerate',
      'boot-token',
    );
  });

  it('lazy fallback does NOT generate when the lock is held — re-reads instead', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const redis = makeLockableRedis(null);
    const service = await buildWithRedis(supabase, generator, redis);

    const result = await service.getTodaysQuestions();

    expect(result).toEqual([]); // holder hasn't saved yet — empty until next poll
    expect(generator.generateForDate).not.toHaveBeenCalled();
  });

  it('lazy fallback generates under the lock and releases it', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const generator = makeTodayGenerator();
    const redis = makeLockableRedis('lazy-token');
    const service = await buildWithRedis(supabase, generator, redis);

    const result = await service.getTodaysQuestions();

    expect(result.length).toBeGreaterThan(0);
    expect(generator.generateForDate).toHaveBeenCalledTimes(1);
    expect(redis.releaseLockToken).toHaveBeenCalledWith(
      'lock:cron:daily-pregenerate',
      'lazy-token',
    );
  });
});

// ─── Publication is first-write-wins; only a stored set is served ────────────
describe('DailyService -- first-write-wins publication', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    jest.setSystemTime(new Date(FROZEN_DATE));
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function upsertOf(supabase: ReturnType<typeof makeSupabaseMock>) {
    return (supabase.client.from as jest.Mock)('daily_questions')
      .upsert as jest.Mock;
  }

  it('request path does not generate when the read fails', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: null,
      dailyQuestionsError: { message: 'connection refused' },
    });
    const generator = makeTodayGenerator();
    const service = (await buildModule(supabase, generator)).get(DailyService);
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});

    expect(await service.getTodaysQuestions()).toEqual([]);
    expect(generator.generateForDate).not.toHaveBeenCalled();
    expect(upsertOf(supabase)).not.toHaveBeenCalled();
  });

  it('inserts with ignoreDuplicates and serves the set another worker published first', async () => {
    const winner = {
      questions: [{ ...makeStoredQuestions()[0], question_text: 'Winner Q' }],
    };
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const service = (
      await buildModule(supabase, makeTodayGenerator())
    ).get(DailyService);
    // Another worker publishes while this one is generating.
    upsertOf(supabase).mockImplementationOnce(() => {
      (supabase.client.from as jest.Mock)('daily_questions')
        .select()
        .maybeSingle.mockResolvedValue({ data: winner, error: null });
      return { select: jest.fn().mockResolvedValue({ data: [], error: null }) };
    });

    const result = await service.getTodaysQuestions();

    expect(upsertOf(supabase)).toHaveBeenCalledWith(expect.anything(), {
      onConflict: 'question_date',
      ignoreDuplicates: true,
    });
    expect(result.map((q) => q.question_text)).toEqual(['Winner Q']);
  });

  it('serves the set this request stored even when the read-back would fail', async () => {
    const supabase = makeSupabaseMock({ dailyQuestionsData: null });
    const service = (
      await buildModule(supabase, makeTodayGenerator())
    ).get(DailyService);
    const maybeSingle = (supabase.client.from as jest.Mock)('daily_questions')
      .select().maybeSingle as jest.Mock;
    maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValue({ data: null, error: { message: 'read failed' } });
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});

    const result = await service.getTodaysQuestions();

    expect(result.map((q) => q.question_text)).toEqual(
      makeStoredQuestions().map((q) => q.question_text),
    );
  });

  it('a failed write serves nothing and is not logged as saved', async () => {
    const supabase = makeSupabaseMock({
      dailyQuestionsData: null,
      upsertResult: { error: { message: 'write rejected' } },
    });
    const service = (
      await buildModule(supabase, makeTodayGenerator())
    ).get(DailyService);
    jest.spyOn((service as any).logger, 'error').mockImplementation(() => {});
    const debugSpy = jest
      .spyOn((service as any).logger, 'debug')
      .mockImplementation(() => {});

    expect(await service.getTodaysQuestions()).toEqual([]);
    await service.pregenerateToday();
    expect(debugSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('set stored'),
    );
  });

  it('the cron runs on UTC, not the process timezone', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        DailyService.prototype.pregenerateTodayCron,
      ),
    ).toMatchObject({ cronTime: '0 1-23/2 * * *', timeZone: 'UTC' });
  });
});

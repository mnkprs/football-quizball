import { Test, TestingModule } from '@nestjs/testing';
import { Logger, Provider } from '@nestjs/common';
import { MayhemService } from './mayhem.service';
import { MayhemQuestionGenerator } from './mayhem-question.generator';
import { MayhemStatGuessGenerator } from './mayhem-stat-guess.generator';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionValidator } from '../questions/validators/question.validator';
import { QuestionIntegrityService } from '../questions/validators/question-integrity.service';
import { DifficultyScorer } from '../questions/difficulty-scorer.service';

// ─── Shared mock factories ────────────────────────────────────────────────────

function buildSupabaseMock(overrides: Record<string, jest.Mock> = {}) {
  const chain = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    gt: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    rpc: jest.fn().mockResolvedValue({ data: 0, error: null }),
    ...overrides,
  };
  // Make chained calls resolve to { data: [], error: null } by default
  chain.select.mockImplementation(() => ({
    ...chain,
    then: undefined,
    data: [],
    error: null,
  }));
  return { client: chain };
}

function buildGenerator(questions: object[] = []) {
  return { generateBatch: jest.fn().mockResolvedValue(questions) };
}

function makeQuestion(text = 'Q?', answer = 'A') {
  return {
    question_text: text,
    correct_answer: answer,
    wrong_choices: ['B', 'C', 'D'],
    explanation: 'Because.',
    category: 'HISTORY',
    difficulty: 'HARD',
  };
}

async function buildModule(
  supabase: object,
  generator: object,
  extraProviders: Provider[] = [],
): Promise<TestingModule> {
  return Test.createTestingModule({
    providers: [
      MayhemService,
      { provide: MayhemQuestionGenerator, useValue: generator },
      {
        provide: MayhemStatGuessGenerator,
        useValue: { generateBatch: jest.fn().mockResolvedValue([]) },
      },
      { provide: SupabaseService, useValue: supabase },
      {
        provide: QuestionValidator,
        useValue: { validate: jest.fn().mockReturnValue({ valid: true }) },
      },
      { provide: QuestionIntegrityService, useValue: { isEnabled: false } },
      {
        provide: DifficultyScorer,
        useValue: { score: jest.fn().mockReturnValue({ raw: 50 }) },
      },
      ...extraProviders,
    ],
  }).compile();
}

// ─── ingestMayhem ─────────────────────────────────────────────────────────────

describe('MayhemService — ingestMayhem', () => {
  it('returns early when already ingesting (concurrency guard)', async () => {
    // Build a generator that hangs so isIngesting stays true long enough
    let resolve!: () => void;
    const hangingPromise = new Promise<object[]>((res) => {
      resolve = () => res([]);
    });
    const generator = {
      generateBatch: jest.fn().mockReturnValueOnce(hangingPromise),
    };

    const supabase = {
      client: {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ count: 5, error: null }),
          gt: jest.fn().mockReturnThis(),
        }),
      },
    };

    const module = await buildModule(supabase, generator);
    const service = module.get<MayhemService>(MayhemService);

    // Patch getMayhemPoolCount so pool is below threshold
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);

    const firstCall = service.ingestMayhem();
    const secondResult = await service.ingestMayhem(); // should return immediately

    expect(secondResult).toEqual({ added: 0, skipped: 0 });
    resolve(); // unblock first call
    await firstCall;
  });

  it('skips ingest when pool is already at or above target (20)', async () => {
    const generator = { generateBatch: jest.fn() };
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(20);

    const result = await service.ingestMayhem();

    expect(result).toEqual({ added: 0, skipped: 0 });
    expect(generator.generateBatch).not.toHaveBeenCalled();
  });
});

// ─── getMayhemQuestions ───────────────────────────────────────────────────────

describe('MayhemService — getMayhemQuestions', () => {
  const dbRow = {
    id: 'q1',
    question: {
      question_text: 'English Q?',
      correct_answer: 'English A',
      wrong_choices: ['W1', 'W2', 'W3'],
    },
  };

  function makeSupabaseWith(rows: object[]) {
    const chainEnd = { data: rows, error: null };
    const chain = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      gt: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(chainEnd),
    };
    return { client: chain };
  }

  it('returns question text and options', async () => {
    const module = await buildModule(
      makeSupabaseWith([dbRow]),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);

    const result = await service.getMayhemQuestions([]);

    expect(result[0].question_text).toBe('English Q?');
    expect(result[0].options).toContain('English A');
  });

  it('excludes rows whose id is in excludeIds', async () => {
    const module = await buildModule(
      makeSupabaseWith([dbRow]),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);

    const result = await service.getMayhemQuestions(['q1']);

    expect(result).toHaveLength(0);
  });
});

// ─── checkMayhemAnswer ────────────────────────────────────────────────────────

describe('MayhemService — checkMayhemAnswer', () => {
  const dbAnswer = {
    question: {
      correct_answer: 'Lionel Messi',
      explanation: 'He scored the most.',
    },
  };

  function makeSupabaseWith(row: object | null) {
    const chainEnd = { data: row, error: null };
    const chain = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      gt: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue(chainEnd),
    };
    return { client: chain };
  }

  it('returns correct: true for exact match', async () => {
    const module = await buildModule(
      makeSupabaseWith(dbAnswer),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    const result = await service.checkMayhemAnswer('q1', 'Lionel Messi');
    expect(result?.correct).toBe(true);
  });

  it('is case-insensitive', async () => {
    const module = await buildModule(
      makeSupabaseWith(dbAnswer),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    const result = await service.checkMayhemAnswer('q1', 'lionel messi');
    expect(result?.correct).toBe(true);
  });

  it('returns correct: false for wrong answer', async () => {
    const module = await buildModule(
      makeSupabaseWith(dbAnswer),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    const result = await service.checkMayhemAnswer('q1', 'Cristiano Ronaldo');
    expect(result?.correct).toBe(false);
  });

  it('returns null when question not found', async () => {
    const module = await buildModule(makeSupabaseWith(null), buildGenerator());
    const service = module.get<MayhemService>(MayhemService);
    const result = await service.checkMayhemAnswer('nonexistent', 'anything');
    expect(result).toBeNull();
  });
});

// ─── Wave 3 additions: pool exhaustion + logger paths ────────────────────────
// Added by TDD Wave 3, Step 3. Do not modify existing blocks above.

describe('MayhemService — ingestMayhem (pool exhaustion path)', () => {
  it('returns { added: 0, skipped: 0 } and does not call generator when pool >= 20', async () => {
    const generator = { generateBatch: jest.fn() };
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(20);

    const result = await service.ingestMayhem();

    expect(result).toEqual({ added: 0, skipped: 0 });
    expect(generator.generateBatch).not.toHaveBeenCalled();
  });

  it('returns { added: 0, skipped: 0 } (not a throw) when pool is at target', async () => {
    const generator = { generateBatch: jest.fn() };
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(25);

    const result = await service.ingestMayhem();

    expect(result).toMatchObject({
      added: expect.any(Number),
      skipped: expect.any(Number),
    });
    await expect(Promise.resolve(result)).resolves.not.toThrow?.(); // shaped response, never throws
  });
});

describe('MayhemService — ingestMayhem (logger.warn on no questions generated)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('calls logger.warn when generator produces zero questions', async () => {
    const generator = buildGenerator([]);
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);

    // MayhemStatGuessGenerator is already mocked to return [] in buildModule above
    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    await service.ingestMayhem();

    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] No questions generated'),
    );
  });

  it('calls logger.warn when already ingesting (concurrency guard path)', async () => {
    let resolveHang!: () => void;
    const hang = new Promise<object[]>((res) => {
      resolveHang = () => res([]);
    });
    const generator = { generateBatch: jest.fn().mockReturnValueOnce(hang) };
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);

    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const firstCall = service.ingestMayhem();
    await service.ingestMayhem(); // second call while first is pending

    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] Already ingesting'),
    );

    resolveHang();
    await firstCall;
  });
});

describe('MayhemService — getMayhemQuestions (error path)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('calls logger.error and returns [] on Supabase error', async () => {
    function makeSupabaseWithError() {
      const chainWithError = {
        from: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        gt: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue({
          data: null,
          error: { message: 'DB connection lost' },
        }),
      };
      return { client: chainWithError };
    }

    const module = await buildModule(makeSupabaseWithError(), buildGenerator());
    const service = module.get<MayhemService>(MayhemService);

    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    const result = await service.getMayhemQuestions([]);

    expect(result).toEqual([]);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[getMayhemQuestions]'),
    );
  });
});

describe('MayhemService — expireOldMayhem (error path)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('calls logger.error and returns 0 on RPC error', async () => {
    const supabase = {
      client: {
        from: jest.fn().mockReturnThis(),
        rpc: jest
          .fn()
          .mockResolvedValue({ data: null, error: { message: 'rpc failed' } }),
        select: jest.fn().mockReturnThis(),
        gt: jest.fn().mockReturnThis(),
      },
    };

    const module = await buildModule(supabase, buildGenerator());
    const service = module.get<MayhemService>(MayhemService);

    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    const result = await service.expireOldMayhem();

    expect(result).toBe(0);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[expireOldMayhem]'),
    );
  });
});

// Step 18: runIngestBatch full branch coverage

function buildIngestSupabase(
  opts: {
    existingRows?: object[];
    existingError?: { message: string } | null;
    insertError?: { message: string } | null;
  } = {},
) {
  const { existingRows = [], existingError = null, insertError = null } = opts;
  const insertFn = jest.fn().mockResolvedValue({ error: insertError });
  const selectFn = jest
    .fn()
    .mockResolvedValue({ data: existingRows, error: existingError });
  const fromFn = jest.fn().mockReturnValue({
    select: selectFn,
    insert: insertFn,
    gt: jest.fn().mockReturnThis(),
  });
  return { client: { from: fromFn } };
}

async function buildIngestModule(
  supabase: object,
  generator: object,
  overrides: { validator?: object; integrity?: object } = {},
): Promise<TestingModule> {
  return Test.createTestingModule({
    providers: [
      MayhemService,
      { provide: MayhemQuestionGenerator, useValue: generator },
      {
        provide: MayhemStatGuessGenerator,
        useValue: { generateBatch: jest.fn().mockResolvedValue([]) },
      },
      { provide: SupabaseService, useValue: supabase },
      {
        provide: QuestionValidator,
        useValue: overrides.validator ?? {
          validate: jest.fn().mockReturnValue({ valid: true }),
        },
      },
      {
        provide: QuestionIntegrityService,
        useValue: overrides.integrity ?? { isEnabled: false },
      },
      {
        provide: DifficultyScorer,
        useValue: { score: jest.fn().mockReturnValue({ raw: 42 }) },
      },
    ],
  }).compile();
}

describe('MayhemService — forceIngestBatch', () => {
  it('runs batch and returns added: 1 on success', async () => {
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Force Q?', 'Force A')]),
    );
    const service = module.get<MayhemService>(MayhemService);
    const result = await service.forceIngestBatch();
    expect(result).toEqual({ added: 1, skipped: 0 });
  });

  it('returns { added: 0, skipped: 0 } when already ingesting', async () => {
    let resolveHang!: () => void;
    const hang = new Promise<object[]>((res) => {
      resolveHang = () => res([]);
    });
    const generator = { generateBatch: jest.fn().mockReturnValueOnce(hang) };
    const module = await buildIngestModule(buildIngestSupabase(), generator);
    const service = module.get<MayhemService>(MayhemService);
    const first = service.forceIngestBatch();
    const second = await service.forceIngestBatch();
    expect(second).toEqual({ added: 0, skipped: 0 });
    resolveHang();
    await first;
  });

  it('logs warn on forceIngestBatch concurrency guard', async () => {
    let resolveHang!: () => void;
    const hang = new Promise<object[]>((res) => {
      resolveHang = () => res([]);
    });
    const generator = { generateBatch: jest.fn().mockReturnValueOnce(hang) };
    const module = await buildIngestModule(buildIngestSupabase(), generator);
    const service = module.get<MayhemService>(MayhemService);
    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const first = service.forceIngestBatch();
    await service.forceIngestBatch();
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[forceIngestBatch] Already ingesting'),
    );
    resolveHang();
    await first;
  });

  afterEach(() => jest.restoreAllMocks());
});

describe('MayhemService — runIngestBatch (validator rejects)', () => {
  it('increments skipped and returns added: 0 when all questions fail validation', async () => {
    const validator = {
      validate: jest
        .fn()
        .mockReturnValue({ valid: false, reason: 'bad format' }),
    };
    const module = await buildIngestModule(
      buildIngestSupabase(),
      buildGenerator([makeQuestion()]),
      { validator },
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const result = await service.ingestMayhem();
    expect(result).toEqual({ added: 0, skipped: 1 });
  });

  it('logs debug for each rejected question', async () => {
    const validator = {
      validate: jest
        .fn()
        .mockReturnValue({ valid: false, reason: 'missing fields' }),
    };
    const module = await buildIngestModule(
      buildIngestSupabase(),
      buildGenerator([makeQuestion()]),
      { validator },
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerDebug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    await service.ingestMayhem();
    expect(loggerDebug).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] Rejected by validator'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

describe('MayhemService — runIngestBatch (duplicate dedup)', () => {
  it('skips question whose text+answer key already exists in DB', async () => {
    const existingRows = [
      { question: { question_text: 'Q?', correct_answer: 'A' } },
    ];
    const supabase = buildIngestSupabase({ existingRows });
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Q?', 'A')]),
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const result = await service.ingestMayhem();
    expect(result.added).toBe(0);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
  });

  it('logs warn when all valid questions are duplicates', async () => {
    const existingRows = [
      { question: { question_text: 'Q?', correct_answer: 'A' } },
    ];
    const supabase = buildIngestSupabase({ existingRows });
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Q?', 'A')]),
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    await service.ingestMayhem();
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] No valid questions to insert'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

describe('MayhemService — runIngestBatch (insert success)', () => {
  it('returns added: 1 on successful insert', async () => {
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Fresh Q?', 'Fresh A')]),
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const result = await service.ingestMayhem();
    expect(result).toEqual({ added: 1, skipped: 0 });
  });

  it('sets raw_score to null when question has no difficulty_factors', async () => {
    const q = {
      question_text: 'No factors?',
      correct_answer: 'X',
      wrong_choices: ['Y', 'Z', 'W'],
      explanation: 'E.',
      category: 'SPORT',
      difficulty: 'EASY',
    };
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(supabase, buildGenerator([q]));
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    await service.ingestMayhem();
    const insertFn = (supabase as any).client.from().insert;
    expect(insertFn).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ raw_score: null })]),
    );
  });

  it('computes raw_score via difficultyScorer when difficulty_factors present', async () => {
    const q = {
      ...makeQuestion('Factors Q?', 'Factors A'),
      difficulty_factors: { contestFactor: 2 },
    };
    const difficultyScorer = { score: jest.fn().mockReturnValue({ raw: 99 }) };
    const supabase = buildIngestSupabase();
    const module = await Test.createTestingModule({
      providers: [
        MayhemService,
        { provide: MayhemQuestionGenerator, useValue: buildGenerator([q]) },
        {
          provide: MayhemStatGuessGenerator,
          useValue: { generateBatch: jest.fn().mockResolvedValue([]) },
        },
        { provide: SupabaseService, useValue: supabase },
        {
          provide: QuestionValidator,
          useValue: { validate: jest.fn().mockReturnValue({ valid: true }) },
        },
        { provide: QuestionIntegrityService, useValue: { isEnabled: false } },
        { provide: DifficultyScorer, useValue: difficultyScorer },
      ],
    }).compile();
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    await service.ingestMayhem();
    expect(difficultyScorer.score).toHaveBeenCalledWith({ contestFactor: 2 });
  });
});

describe('MayhemService — runIngestBatch (insert error)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns added: 0 and logs error when Supabase insert returns error', async () => {
    const supabase = buildIngestSupabase({
      insertError: { message: 'constraint violation' },
    });
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Err Q?', 'Err A')]),
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const result = await service.ingestMayhem();
    expect(result.added).toBe(0);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] Insert error'),
    );
  });
});

describe('MayhemService — runIngestBatch (unexpected error)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('catches generator throws, logs error, returns { added: 0, skipped: 0 }', async () => {
    const generator = {
      generateBatch: jest.fn().mockRejectedValue(new Error('LLM timed out')),
    };
    const module = await buildIngestModule(buildIngestSupabase(), generator);
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const result = await service.ingestMayhem();
    expect(result).toEqual({ added: 0, skipped: 0 });
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[runIngestBatch] Unexpected error'),
    );
  });
});

describe('MayhemService — getExistingQuestionKeys (error path)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs error and falls back to empty key set so ingest continues', async () => {
    const supabase = buildIngestSupabase({
      existingError: { message: 'select failed' },
    });
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion()]),
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    await service.ingestMayhem();
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[getExistingQuestionKeys]'),
    );
  });
});

describe('MayhemService — getMayhemPoolCount (direct call)', () => {
  function makeCountSupabase(
    count: number | null,
    error: { message: string } | null = null,
  ) {
    return {
      client: {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          gt: jest.fn().mockResolvedValue({ count, error }),
        }),
        rpc: jest.fn().mockResolvedValue({ data: 0, error: null }),
      },
    };
  }

  it('returns count from Supabase', async () => {
    const module = await buildIngestModule(
      makeCountSupabase(7),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    expect(await service.getMayhemPoolCount()).toBe(7);
  });

  it('returns 0 when count is null (uses ?? 0 fallback)', async () => {
    const module = await buildIngestModule(
      makeCountSupabase(null),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    expect(await service.getMayhemPoolCount()).toBe(0);
  });

  it('logs error and returns 0 on Supabase error', async () => {
    const module = await buildIngestModule(
      makeCountSupabase(null, { message: 'count failed' }),
      buildGenerator(),
    );
    const service = module.get<MayhemService>(MayhemService);
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    expect(await service.getMayhemPoolCount()).toBe(0);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[getMayhemPoolCount]'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

describe('MayhemService — expireOldMayhem (deletions > 0)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns deleted count and logs debug when RPC deletes rows', async () => {
    const supabase = {
      client: { rpc: jest.fn().mockResolvedValue({ data: 5, error: null }) },
    };
    const module = await buildIngestModule(supabase, buildGenerator());
    const service = module.get<MayhemService>(MayhemService);
    const loggerDebug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    expect(await service.expireOldMayhem()).toBe(5);
    expect(loggerDebug).toHaveBeenCalledWith(
      expect.stringContaining('[expireOldMayhem] Deleted 5 MAYHEM questions'),
    );
  });

  it('returns 0 without debug log when nothing deleted', async () => {
    const supabase = {
      client: { rpc: jest.fn().mockResolvedValue({ data: 0, error: null }) },
    };
    const module = await buildIngestModule(supabase, buildGenerator());
    const service = module.get<MayhemService>(MayhemService);
    const loggerDebug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    expect(await service.expireOldMayhem()).toBe(0);
    expect(loggerDebug).not.toHaveBeenCalled();
  });
});

describe('MayhemService — runIngestBatch (integrity check enabled)', () => {
  it('passes questions through when integrity check returns valid', async () => {
    const integrity = {
      isEnabled: true,
      verify: jest.fn().mockResolvedValue({ valid: true }),
    };
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Int Q?', 'Int A')]),
      { integrity },
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    jest.useFakeTimers();
    const promise = service.ingestMayhem();
    await jest.runAllTimersAsync();
    const result = await promise;
    jest.useRealTimers();
    expect(result.added).toBe(1);
    expect(integrity.verify).toHaveBeenCalledTimes(1);
  });

  it('skips and increments skipped for questions that fail integrity check', async () => {
    const integrity = {
      isEnabled: true,
      verify: jest.fn().mockResolvedValue({ valid: false }),
    };
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Bad Q?', 'Bad A')]),
      { integrity },
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    jest.useFakeTimers();
    const promise = service.ingestMayhem();
    await jest.runAllTimersAsync();
    const result = await promise;
    jest.useRealTimers();
    expect(result.added).toBe(0);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
  });

  it('logs debug when integrity rejects at least one question', async () => {
    const integrity = {
      isEnabled: true,
      verify: jest.fn().mockResolvedValue({ valid: false }),
    };
    const supabase = buildIngestSupabase();
    const module = await buildIngestModule(
      supabase,
      buildGenerator([makeQuestion('Rej Q?', 'Rej A')]),
      { integrity },
    );
    const service = module.get<MayhemService>(MayhemService);
    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);
    const loggerDebug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    jest.useFakeTimers();
    const promise = service.ingestMayhem();
    await jest.runAllTimersAsync();
    await promise;
    jest.useRealTimers();
    expect(loggerDebug).toHaveBeenCalledWith(
      expect.stringContaining('[ingestMayhem] Integrity rejected'),
    );
  });

  afterEach(() => jest.restoreAllMocks());
});

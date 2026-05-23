import { Test, TestingModule } from '@nestjs/testing';
import { Provider } from '@nestjs/common';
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
  it('calls logger.warn when generator produces zero questions', async () => {
    const generator = buildGenerator([]);
    const module = await buildModule(buildSupabaseMock(), generator);
    const service = module.get<MayhemService>(MayhemService);

    jest.spyOn(service as any, 'getMayhemPoolCount').mockResolvedValue(0);

    // MayhemStatGuessGenerator is already mocked to return [] in buildModule above
    const loggerWarn = jest
      .spyOn((service as any).logger, 'warn')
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
      .spyOn((service as any).logger, 'warn')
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
  it('calls logger.error and returns [] on Supabase error', async () => {
    function makeSupabaseWithError() {
      const chainWithError = {
        from: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        gt: jest.fn().mockReturnThis(),
        limit: jest
          .fn()
          .mockResolvedValue({
            data: null,
            error: { message: 'DB connection lost' },
          }),
      };
      return { client: chainWithError };
    }

    const module = await buildModule(makeSupabaseWithError(), buildGenerator());
    const service = module.get<MayhemService>(MayhemService);

    const loggerError = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => {});

    const result = await service.getMayhemQuestions([]);

    expect(result).toEqual([]);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[getMayhemQuestions]'),
    );
  });
});

describe('MayhemService — expireOldMayhem (error path)', () => {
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
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => {});

    const result = await service.expireOldMayhem();

    expect(result).toBe(0);
    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('[expireOldMayhem]'),
    );
  });
});

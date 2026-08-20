import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { QuestionDrawService } from './question-draw.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionsService } from './questions.service';
import { RedisService } from '../redis/redis.service';
import { DUEL_CATEGORIES } from './config/category.config';

/**
 * Focused tests for the W0.3 duel draw path — the single draw_duel_board RPC
 * and its slot plan. The RPC is the only draw path: the legacy per-slot
 * fallback was removed once migration 20260808000000_draw_duel_board.sql was
 * confirmed applied in prod, so ANY RPC error (including a missing function)
 * is a loud error + empty result, never a silent slow path.
 * drawBoard/drawOneForSolo are covered via question-pool.service.spec.ts.
 */

function makeRpcRow(id: string, category = 'HISTORY', difficulty = 'EASY') {
  return {
    id,
    category,
    difficulty,
    question: {
      question_text: `Q-${id}`,
      correct_answer: `A-${id}`,
      explanation: 'because',
    },
    translations: {},
    question_elo: 1200,
    image_url: null,
    source_url: 'https://example.com',
  };
}

async function buildService(rpc: jest.Mock): Promise<QuestionDrawService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      QuestionDrawService,
      { provide: SupabaseService, useValue: { client: { rpc } } },
      { provide: QuestionsService, useValue: {} },
      { provide: RedisService, useValue: {} },
    ],
  }).compile();
  return module.get(QuestionDrawService);
}

function makeDrawBoardRow(
  id: string,
  category: string,
  slotDifficulty: string,
) {
  return {
    id,
    category,
    difficulty: slotDifficulty, // draw_board always returns the SLOT's difficulty, not qp.difficulty
    question: {
      question_text: `Q-${id}`,
      correct_answer: `A-${id}`,
      explanation: 'because',
    },
    translations: {},
    image_url: null,
    source_url: null,
  };
}

/**
 * Builds a QuestionDrawService whose supabase client supports both
 * client.rpc('draw_board', ...) and the read-only follow-up
 * client.from('question_pool').select('id, difficulty').in('id', ids) lookup
 * that drawBoardFromDb uses to annotate GeneratedQuestion.actual_difficulty.
 * QuestionsService is stubbed to resolve LLM fallback slots to nothing so a
 * partial pool draw (fewer rows than DRAW_REQUIREMENTS) doesn't throw.
 */
async function buildBoardService(
  rpc: jest.Mock,
  difficultyRows: Array<{ id: string; difficulty: string }> = [],
  difficultyError: { message: string } | null = null,
): Promise<QuestionDrawService> {
  const inMock = jest
    .fn()
    .mockResolvedValue({ data: difficultyRows, error: difficultyError });
  const selectMock = jest.fn().mockReturnValue({ in: inMock });
  const fromMock = jest.fn().mockReturnValue({ select: selectMock });

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      QuestionDrawService,
      {
        provide: SupabaseService,
        useValue: { client: { rpc, from: fromMock } },
      },
      {
        provide: QuestionsService,
        useValue: {
          generateBatch: jest.fn().mockResolvedValue([]),
          generateOne: jest
            .fn()
            .mockRejectedValue(new Error('no fallback in test')),
        },
      },
      { provide: RedisService, useValue: {} },
    ],
  }).compile();
  return module.get(QuestionDrawService);
}

describe('QuestionDrawService.drawForDuel — single RPC', () => {
  it('makes exactly ONE draw_duel_board call carrying the full slot plan and exclude list', async () => {
    const rpc = jest
      .fn()
      .mockResolvedValue({ data: [makeRpcRow('q1')], error: null });
    const service = await buildService(rpc);

    await service.drawForDuel(30, ['seen1', 'seen2']);

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fnName, params] = rpc.mock.calls[0];
    expect(fnName).toBe('draw_duel_board');
    expect(params.p_exclude_ids).toEqual(['seen1', 'seen2']);

    // Slot plan: DUEL_CATEGORIES round-robin × EASY/MEDIUM/HARD, count 1 each,
    // in gameplay order (the RPC returns rows in slot order).
    const slots = params.p_slots as Array<{
      category: string;
      difficulty: string;
      count: number;
    }>;
    expect(slots).toHaveLength(30);
    for (let i = 0; i < 30; i++) {
      expect(slots[i]).toEqual({
        category: DUEL_CATEGORIES[i % DUEL_CATEGORIES.length],
        difficulty: ['EASY', 'MEDIUM', 'HARD'][
          Math.floor(i / DUEL_CATEGORIES.length) % 3
        ],
        count: 1,
      });
    }
  });

  it('sends p_exclude_ids: null when there is no history to exclude', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: [], error: null });
    const service = await buildService(rpc);

    await service.drawForDuel(30);

    expect(rpc.mock.calls[0][1].p_exclude_ids).toBeNull();
  });

  it('hydrates returned rows like the legacy drawSlot did (id/category/difficulty/elo/urls)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeRpcRow('q1', 'HISTORY', 'MEDIUM')],
      error: null,
    });
    const service = await buildService(rpc);

    const result = await service.drawForDuel(1);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'q1',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      question_text: 'Q-q1',
      correct_answer: 'A-q1',
      question_elo: 1200,
      source_url: 'https://example.com',
      source_question_text: 'Q-q1',
      source_explanation: 'because',
    });
    expect(typeof result[0].points).toBe('number');
  });

  it('tolerates a short draw — returns however many rows the RPC found', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeRpcRow('q1'), makeRpcRow('q2')],
      error: null,
    });
    const service = await buildService(rpc);

    const result = await service.drawForDuel(30);

    expect(result).toHaveLength(2);
  });

  // 57014 = a genuine runtime error; PGRST202/42883 = missing function.
  // All three now take the same path: one loud error, empty result, and NO
  // legacy per-slot fallback (deleted post-rollout of draw_duel_board).
  it.each(['57014', 'PGRST202', '42883'])(
    'returns [] on RPC error %s without falling back to per-slot draws',
    async (code) => {
      const rpc = jest.fn().mockResolvedValue({
        data: null,
        error: { code, message: 'rpc failed' },
      });
      const service = await buildService(rpc);

      const result = await service.drawForDuel(30, ['seen1']);

      expect(result).toEqual([]);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls[0][0]).toBe('draw_duel_board');
    },
  );
});

/**
 * drawBoard/drawBoardFromDb: the local 2-player draw path (draw_board RPC).
 * Board slot-difficulty mismatch bug — draw_board always returns the SLOT's
 * requested difficulty as `difficulty` (never qp.difficulty), so a row
 * reachable via allowed_difficulties can satisfy a slot whose label doesn't
 * match its real difficulty, with nothing in the RPC response to tell the
 * two apart. drawBoardFromDb now does one read-only follow-up lookup
 * (question_pool.select('id, difficulty').in('id', ids)) to annotate
 * GeneratedQuestion.actual_difficulty and log the fallback instead of
 * losing it silently.
 */
describe('QuestionDrawService.drawBoard — actual_difficulty annotation', () => {
  it('flags a served question whose real difficulty differs from its slot label (allowed_difficulties fallback)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeDrawBoardRow('q1', 'HISTORY', 'HARD')],
      error: null,
    });
    const service = await buildBoardService(rpc, [
      { id: 'q1', difficulty: 'EASY' },
    ]);
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const result = await service.drawBoard(undefined, true, []);

    const q1 = result.questions.find((q) => q.id === 'q1');
    expect(q1?.difficulty).toBe('HARD'); // slot label stays untouched
    expect(q1?.actual_difficulty).toBe('EASY'); // real question_pool.difficulty
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Slot HISTORY/HARD served question q1 whose real difficulty is EASY',
      ),
    );
  });

  it('sets actual_difficulty to match when the row matches its slot label (no fallback)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeDrawBoardRow('q1', 'HISTORY', 'EASY')],
      error: null,
    });
    const service = await buildBoardService(rpc, [
      { id: 'q1', difficulty: 'EASY' },
    ]);

    const result = await service.drawBoard(undefined, true, []);

    const q1 = result.questions.find((q) => q.id === 'q1');
    expect(q1?.difficulty).toBe('EASY');
    expect(q1?.actual_difficulty).toBe('EASY');
  });

  it('degrades gracefully when the difficulty lookup errors — the draw still returns its questions', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeDrawBoardRow('q1', 'HISTORY', 'EASY')],
      error: null,
    });
    const service = await buildBoardService(rpc, [], { message: 'boom' });

    const result = await service.drawBoard(undefined, true, []);

    const q1 = result.questions.find((q) => q.id === 'q1');
    expect(q1).toBeDefined();
    expect(q1?.actual_difficulty).toBeUndefined();
  });

  it('leaves actual_difficulty unset for rows the lookup could not find (e.g. NEWS ids, not in question_pool)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [makeDrawBoardRow('news1', 'NEWS', 'MEDIUM')],
      error: null,
    });
    // Follow-up lookup finds nothing for 'news1' — it lives in news_questions.
    const service = await buildBoardService(rpc, []);

    const result = await service.drawBoard(undefined, true, []);

    const news1 = result.questions.find((q) => q.id === 'news1');
    expect(news1?.actual_difficulty).toBeUndefined();
  });
});

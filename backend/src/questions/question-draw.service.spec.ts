import { Test, TestingModule } from '@nestjs/testing';
import { QuestionDrawService } from './question-draw.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionsService } from './questions.service';
import { RedisService } from '../redis/redis.service';
import { DUEL_CATEGORIES } from './config/category.config';

/**
 * Focused tests for the W0.3 duel draw path — the single draw_duel_board RPC,
 * its slot plan, and the deploy-order fallback to the legacy per-slot loop.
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

  it('returns [] on a non-deploy-order RPC error (matches legacy all-slots-failed behavior)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: null,
      error: { code: '57014', message: 'canceling statement' },
    });
    const service = await buildService(rpc);

    const result = await service.drawForDuel(30);

    expect(result).toEqual([]);
    expect(rpc).toHaveBeenCalledTimes(1); // no legacy fallback for real errors
  });
});

describe('QuestionDrawService.drawForDuel — deploy-order fallback', () => {
  it.each(['PGRST202', '42883'])(
    'falls back to the legacy per-slot draw_questions loop when the RPC is missing (%s)',
    async (code) => {
      const rpc = jest.fn().mockImplementation((fnName: string) => {
        if (fnName === 'draw_duel_board') {
          return Promise.resolve({
            data: null,
            error: { code, message: 'function not found' },
          });
        }
        return Promise.resolve({ data: [makeRpcRow('legacy1')], error: null });
      });
      const service = await buildService(rpc);

      const result = await service.drawForDuel(30, ['seen1']);

      // 1 failed draw_duel_board + 30 legacy draw_questions slot calls
      const legacyCalls = rpc.mock.calls.filter(
        ([fn]: [string]) => fn === 'draw_questions',
      );
      expect(legacyCalls).toHaveLength(30);
      expect(legacyCalls[0][1]).toMatchObject({
        p_category: DUEL_CATEGORIES[0],
        p_difficulty: 'EASY',
        p_count: 1,
        p_exclude_ids: ['seen1'],
      });
      // Legacy path still hydrates questions.
      expect(result.length).toBeGreaterThan(0);
      expect(result[0].id).toBe('legacy1');
    },
  );
});

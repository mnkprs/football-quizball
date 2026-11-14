import { Test, TestingModule } from '@nestjs/testing';
import {
  PoolEmbeddingBackfillService,
  PoolEmbeddingRow,
} from './pool-embedding-backfill.service';
import { SupabaseService } from '../supabase/supabase.service';
import { LlmService } from '../llm/llm.service';

/** `text: null` builds a row whose jsonb has no question_text key at all. */
function makeRow(
  id: string,
  text: string | null = `Q ${id}?`,
  category = 'HISTORY',
): PoolEmbeddingRow {
  return {
    id,
    category,
    question: text === null ? {} : { question_text: text },
  };
}

function makeEmbedding(seed: number): number[] {
  return [seed * 0.1, seed * 0.2, seed * 0.3];
}

interface SupabaseStub {
  client: { from: jest.Mock };
  select: jest.Mock;
  is: jest.Mock;
  eq: jest.Mock;
  neq: jest.Mock;
  order: jest.Mock;
  range: jest.Mock;
  update: jest.Mock;
  updateEq: jest.Mock;
}

/**
 * question_pool stub. `pages` are returned by successive `.range()` calls;
 * `updateErrors` maps a row id to the error its UPDATE should return.
 */
function makeSupabase(
  opts: {
    pages?: PoolEmbeddingRow[][];
    selectError?: { message: string };
    updateErrors?: Record<string, string>;
  } = {},
): SupabaseStub {
  const pages = opts.pages ?? [];
  let pageIdx = 0;
  const builder: Record<string, jest.Mock> = {};
  builder.is = jest.fn(() => builder);
  builder.eq = jest.fn(() => builder);
  builder.neq = jest.fn(() => builder);
  builder.order = jest.fn(() => builder);
  builder.range = jest.fn(() => {
    if (opts.selectError) {
      return Promise.resolve({ data: null, error: opts.selectError });
    }
    const page = pages[pageIdx] ?? [];
    pageIdx += 1;
    return Promise.resolve({ data: page, error: null });
  });
  const select = jest.fn(() => builder);
  const updateEq = jest.fn((_column: string, id: string) => {
    const message = opts.updateErrors?.[id];
    return Promise.resolve({ error: message ? { message } : null });
  });
  const update = jest.fn(() => ({ eq: updateEq }));
  const from = jest.fn(() => ({ select, update }));
  return {
    client: { from },
    select,
    is: builder.is,
    eq: builder.eq,
    neq: builder.neq,
    order: builder.order,
    range: builder.range,
    update,
    updateEq,
  };
}

async function buildService(
  supabase: SupabaseStub,
  embedTexts: jest.Mock = jest.fn(),
) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      PoolEmbeddingBackfillService,
      { provide: SupabaseService, useValue: supabase },
      { provide: LlmService, useValue: { embedTexts } },
    ],
  }).compile();
  return module.get(PoolEmbeddingBackfillService);
}

describe('PoolEmbeddingBackfillService — findMissing', () => {
  it('selects only rows whose embedding is NULL', async () => {
    const supabase = makeSupabase({ pages: [[makeRow('a'), makeRow('b')]] });
    const service = await buildService(supabase);

    const rows = await service.findMissing({ category: 'HISTORY' });

    expect(supabase.client.from).toHaveBeenCalledWith('question_pool');
    expect(supabase.is).toHaveBeenCalledWith('embedding', null);
    expect(rows.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('scopes to the category when one is given', async () => {
    const supabase = makeSupabase({ pages: [[]] });
    const service = await buildService(supabase);

    await service.findMissing({ category: 'HISTORY' });

    expect(supabase.eq).toHaveBeenCalledWith('category', 'HISTORY');
    expect(supabase.neq).not.toHaveBeenCalled();
  });

  it('excludes LOGO_QUIZ when no category is given', async () => {
    const supabase = makeSupabase({ pages: [[]] });
    const service = await buildService(supabase);

    await service.findMissing();

    expect(supabase.neq).toHaveBeenCalledWith('category', 'LOGO_QUIZ');
    expect(supabase.eq).not.toHaveBeenCalled();
  });

  it('honours limit: asks for no more rows than the cap', async () => {
    const supabase = makeSupabase({
      pages: [[makeRow('a'), makeRow('b'), makeRow('c')]],
    });
    const service = await buildService(supabase);

    const rows = await service.findMissing({ category: 'HISTORY', limit: 3 });

    expect(supabase.range).toHaveBeenCalledTimes(1);
    expect(supabase.range).toHaveBeenCalledWith(0, 2);
    expect(rows).toHaveLength(3);
  });

  it('pages until a short page, with a unique tie-break on the sort', async () => {
    const fullPage = Array.from({ length: 1000 }, (_, i) => makeRow(`r${i}`));
    const supabase = makeSupabase({ pages: [fullPage, [makeRow('last')]] });
    const service = await buildService(supabase);

    const rows = await service.findMissing({ category: 'HISTORY' });

    expect(rows).toHaveLength(1001);
    expect(supabase.range.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    // Migration-seeded rows share a created_at — `id` keeps paging stable.
    expect(supabase.order).toHaveBeenCalledWith('created_at', {
      ascending: true,
    });
    expect(supabase.order).toHaveBeenCalledWith('id', { ascending: true });
  });

  it('throws when the SELECT fails', async () => {
    const supabase = makeSupabase({
      selectError: { message: 'permission denied' },
    });
    const service = await buildService(supabase);

    await expect(service.findMissing({ category: 'HISTORY' })).rejects.toThrow(
      'permission denied',
    );
  });
});

describe('PoolEmbeddingBackfillService — backfill', () => {
  it('writes one UPDATE per embedded row', async () => {
    const supabase = makeSupabase({ pages: [[makeRow('a'), makeRow('b')]] });
    const embedTexts = jest
      .fn()
      .mockResolvedValue([makeEmbedding(1), makeEmbedding(2)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ category: 'HISTORY' });

    expect(embedTexts).toHaveBeenCalledTimes(1);
    expect(embedTexts).toHaveBeenCalledWith(['Q a?', 'Q b?']);
    expect(supabase.update.mock.calls).toEqual([
      [{ embedding: makeEmbedding(1) }],
      [{ embedding: makeEmbedding(2) }],
    ]);
    expect(supabase.updateEq.mock.calls).toEqual([
      ['id', 'a'],
      ['id', 'b'],
    ]);
    expect(result).toEqual({
      found: 2,
      ok: 2,
      failed: 0,
      skipped: 0,
      failures: [],
    });
  });

  it('does nothing when no row is missing an embedding', async () => {
    const supabase = makeSupabase({ pages: [[]] });
    const embedTexts = jest.fn();
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ category: 'HISTORY' });

    expect(result).toEqual({
      found: 0,
      ok: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    });
    expect(embedTexts).not.toHaveBeenCalled();
    expect(supabase.update).not.toHaveBeenCalled();
  });

  it('counts a null embedding and a failed UPDATE as failed, and keeps going', async () => {
    const supabase = makeSupabase({
      pages: [[makeRow('a'), makeRow('b'), makeRow('c')]],
      updateErrors: { b: 'row locked' },
    });
    const embedTexts = jest
      .fn()
      .mockResolvedValue([null, makeEmbedding(2), makeEmbedding(3)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ category: 'HISTORY' });

    expect(result.found).toBe(3);
    expect(result.ok).toBe(1);
    expect(result.failed).toBe(2);
    expect(result.failures).toEqual([
      { id: 'a', reason: 'null-embedding' },
      { id: 'b', reason: 'update: row locked' },
    ]);
    // No write is attempted for the row that has no vector.
    expect(supabase.updateEq.mock.calls).toEqual([
      ['id', 'b'],
      ['id', 'c'],
    ]);
  });

  it('a throwing embedTexts fails that batch and continues with the next', async () => {
    const supabase = makeSupabase({
      pages: [[makeRow('a'), makeRow('b'), makeRow('c'), makeRow('d')]],
    });
    const embedTexts = jest
      .fn()
      .mockRejectedValueOnce(new Error('503 unavailable'))
      .mockResolvedValueOnce([makeEmbedding(3), makeEmbedding(4)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({
      category: 'HISTORY',
      batchSize: 2,
    });

    expect(embedTexts).toHaveBeenCalledTimes(2);
    expect(embedTexts).toHaveBeenNthCalledWith(2, ['Q c?', 'Q d?']);
    expect(result).toEqual({
      found: 4,
      ok: 2,
      failed: 2,
      skipped: 0,
      failures: [
        { id: 'a', reason: 'batch-threw' },
        { id: 'b', reason: 'batch-threw' },
      ],
    });
    expect(supabase.updateEq.mock.calls).toEqual([
      ['id', 'c'],
      ['id', 'd'],
    ]);
  });

  it('skips rows with no question_text without spending an embed call on them', async () => {
    const supabase = makeSupabase({
      pages: [
        [makeRow('blank', '   '), makeRow('missing', null), makeRow('ok')],
      ],
    });
    const embedTexts = jest.fn().mockResolvedValue([makeEmbedding(1)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ category: 'HISTORY' });

    expect(embedTexts).toHaveBeenCalledWith(['Q ok?']);
    expect(result.ok).toBe(1);
    expect(result.failures).toEqual([
      { id: 'blank', reason: 'empty-question-text' },
      { id: 'missing', reason: 'empty-question-text' },
    ]);
  });

  it('never throws on a rejected UPDATE', async () => {
    const supabase = makeSupabase({ pages: [[makeRow('a')]] });
    supabase.updateEq.mockRejectedValueOnce(new Error('socket hang up'));
    const embedTexts = jest.fn().mockResolvedValue([makeEmbedding(1)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ category: 'HISTORY' });

    expect(result.ok).toBe(0);
    expect(result.failures).toEqual([
      { id: 'a', reason: 'update: socket hang up' },
    ]);
  });

  it('uses rows passed in instead of querying again', async () => {
    const supabase = makeSupabase();
    const embedTexts = jest.fn().mockResolvedValue([makeEmbedding(1)]);
    const service = await buildService(supabase, embedTexts);

    const result = await service.backfill({ rows: [makeRow('a')] });

    expect(supabase.select).not.toHaveBeenCalled();
    expect(result.ok).toBe(1);
  });

  it('reports progress after every batch', async () => {
    const supabase = makeSupabase({
      pages: [[makeRow('a'), makeRow('b'), makeRow('c')]],
    });
    const embedTexts = jest
      .fn()
      .mockResolvedValueOnce([makeEmbedding(1), null])
      .mockResolvedValueOnce([makeEmbedding(3)]);
    const onProgress = jest.fn();
    const service = await buildService(supabase, embedTexts);

    await service.backfill({ category: 'HISTORY', batchSize: 2, onProgress });

    expect(onProgress.mock.calls).toEqual([
      [{ processed: 2, total: 3, ok: 1, failed: 1 }],
      [{ processed: 3, total: 3, ok: 2, failed: 1 }],
    ]);
  });

  describe('stopOnFailedBatch', () => {
    it('stops after a batch that produced no embedding and reports the rest as skipped', async () => {
      const supabase = makeSupabase({
        pages: [
          [
            makeRow('a'),
            makeRow('b'),
            makeRow('c'),
            makeRow('d'),
            makeRow('e'),
          ],
        ],
      });
      const embedTexts = jest.fn().mockResolvedValue([null, null]);
      const service = await buildService(supabase, embedTexts);

      const result = await service.backfill({
        category: 'HISTORY',
        batchSize: 2,
        stopOnFailedBatch: true,
      });

      // The embedder is down: one batch is enough to know, the other 3 rows
      // are not walked through their retry backoff.
      expect(embedTexts).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ found: 5, ok: 0, failed: 2, skipped: 3 });
      expect(supabase.update).not.toHaveBeenCalled();
    });

    it('stops after a batch whose embedTexts threw', async () => {
      const supabase = makeSupabase({
        pages: [[makeRow('a'), makeRow('b'), makeRow('c')]],
      });
      const embedTexts = jest
        .fn()
        .mockRejectedValue(new Error('503 unavailable'));
      const service = await buildService(supabase, embedTexts);

      const result = await service.backfill({
        category: 'HISTORY',
        batchSize: 2,
        stopOnFailedBatch: true,
      });

      expect(embedTexts).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ found: 3, ok: 0, failed: 2, skipped: 1 });
    });

    it('keeps going while a batch embeds at least one row', async () => {
      const supabase = makeSupabase({
        pages: [[makeRow('a'), makeRow('b'), makeRow('c'), makeRow('d')]],
      });
      const embedTexts = jest
        .fn()
        .mockResolvedValueOnce([makeEmbedding(1), null])
        .mockResolvedValueOnce([makeEmbedding(3), makeEmbedding(4)]);
      const service = await buildService(supabase, embedTexts);

      const result = await service.backfill({
        category: 'HISTORY',
        batchSize: 2,
        stopOnFailedBatch: true,
      });

      expect(embedTexts).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ found: 4, ok: 3, failed: 1, skipped: 0 });
    });
  });
});

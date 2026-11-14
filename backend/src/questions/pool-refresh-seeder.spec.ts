import type { SupabaseClient } from '@supabase/supabase-js';
import {
  NEAR_DUPLICATE_THRESHOLD,
  PoolRefreshAbortError,
  PoolRefreshInsertError,
  PoolRefreshRow,
  PoolRefreshSeeder,
  cosineDistance,
  dedupeKey,
  formatNearDuplicateFinding,
} from './pool-refresh-seeder';

// ─── In-memory stand-in for the service-role Supabase client ─────────────────
//
// Behaves like the real thing where it matters to the seeder: filters apply,
// `find_near_duplicate_in_pool` returns only the NEAREST embedded row of the
// category under the threshold (LIMIT 1), un-embedded rows are invisible to
// it, and a pgvector column is read back in its text form.

interface StoredRow {
  id: string;
  category: string;
  generation_version: string | null;
  question: { question_text: string; correct_answer: string };
  embedding: number[] | null;
  [column: string]: unknown;
}

interface RpcArgs {
  query_embedding: string;
  p_category: string;
  p_threshold: number;
}

type QueryResult = {
  data: unknown;
  error: { message: string } | null;
  count?: number | null;
};

class FakeQuery implements PromiseLike<QueryResult> {
  private filters: Array<(r: StoredRow) => boolean> = [];
  private head = false;
  private columns = '*';
  private from = 0;
  private to = Number.POSITIVE_INFINITY;
  private pendingInsert: Array<Record<string, unknown>> | null = null;

  constructor(private readonly db: FakeDb) {}

  select(columns: string, options?: { count?: string; head?: boolean }): this {
    this.columns = columns;
    this.head = options?.head === true;
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push((r) => r[column] === value);
    return this;
  }
  is(column: string, value: unknown): this {
    this.filters.push((r) => (r[column] ?? null) === value);
    return this;
  }
  not(column: string, _operator: string, value: unknown): this {
    this.filters.push((r) => (r[column] ?? null) !== value);
    return this;
  }
  order(): this {
    return this;
  }
  range(from: number, to: number): this {
    this.from = from;
    this.to = to;
    return this;
  }
  insert(rows: Array<Record<string, unknown>>): this {
    this.pendingInsert = rows;
    return this;
  }

  then<A = QueryResult, B = never>(
    onFulfilled?: ((value: QueryResult) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }

  private run(): QueryResult {
    if (this.pendingInsert) {
      this.db.insertCalls.push(this.pendingInsert);
      const message = this.db.insertErrors.shift();
      if (message) return { data: null, error: { message } };
      for (const row of this.pendingInsert) {
        this.db.rows.push({
          id: `inserted-${this.db.rows.length}`,
          ...row,
        } as StoredRow);
      }
      return { data: null, error: null };
    }
    if (this.db.selectError) {
      return { data: null, error: { message: this.db.selectError } };
    }
    const matched = this.db.rows
      .filter((r) => this.filters.every((f) => f(r)))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (this.head) return { data: null, error: null, count: matched.length };
    const wantsVector = this.columns.includes('embedding');
    const page = matched.slice(this.from, this.to + 1).map((r) =>
      wantsVector
        ? {
            ...r,
            embedding: r.embedding ? `[${r.embedding.join(',')}]` : null,
          }
        : r,
    );
    return { data: page, error: null };
  }
}

class FakeDb {
  rows: StoredRow[] = [];
  insertCalls: Array<Array<Record<string, unknown>>> = [];
  /** Error messages handed to successive insert calls (undefined = succeed). */
  insertErrors: Array<string | undefined> = [];
  selectError: string | null = null;
  /** Error messages handed to successive RPC calls (undefined = succeed). */
  rpcErrors: Array<string | undefined> = [];
  /** Replaces the computed RPC result when set. */
  rpcOverride: (() => QueryResult) | null = null;
  rpc = jest.fn(
    (_name: string, args: RpcArgs): Promise<QueryResult> =>
      Promise.resolve(this.runRpc(args)),
  );

  private runRpc(args: RpcArgs): QueryResult {
    const message = this.rpcErrors.shift();
    if (message) return { data: null, error: { message } };
    if (this.rpcOverride) return this.rpcOverride();
    const query = JSON.parse(args.query_embedding) as number[];
    const nearest = this.rows
      .filter((r) => r.category === args.p_category && r.embedding)
      .map((r) => ({
        id: r.id,
        distance: cosineDistance(query, r.embedding!),
      }))
      .filter((r) => r.distance < args.p_threshold)
      .sort((a, b) => a.distance - b.distance)[0];
    return {
      data: nearest
        ? [{ id: nearest.id, similarity: 1 - nearest.distance }]
        : [],
      error: null,
    };
  }

  get client(): SupabaseClient {
    return {
      from: () => new FakeQuery(this),
      rpc: this.rpc,
    } as unknown as SupabaseClient;
  }
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Unit vector at `degrees`; cosine distance between two of them is 1 - cos(Δ). */
function vec(degrees: number): number[] {
  const rad = (degrees * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad), 0];
}

function poolRow(
  id: string,
  text: string,
  answer: string,
  embedding: number[] | null,
  overrides: Partial<StoredRow> = {},
): StoredRow {
  return {
    id,
    category: 'HISTORY',
    generation_version: '3.3.0',
    question: { question_text: text, correct_answer: answer },
    embedding,
    ...overrides,
  };
}

function candidate(
  draftId: string,
  text: string,
  answer: string,
  overrides: Partial<PoolRefreshRow> = {},
): PoolRefreshRow {
  return {
    draft_id: draftId,
    category: 'HISTORY',
    difficulty: 'MEDIUM',
    generation_version: 'pool-refresh-test',
    question: { question_text: text, correct_answer: answer },
    source_url: 'https://example.test/source',
    ...overrides,
  };
}

const PLAYER_STEM = 'Identify the player from their career path:';

function setup(embeddingByText: Record<string, number[] | null>) {
  const db = new FakeDb();
  const embedTexts = jest.fn(
    (texts: string[]): Promise<Array<number[] | null>> =>
      Promise.resolve(
        texts.map((t) => (t in embeddingByText ? embeddingByText[t] : null)),
      ),
  );
  const seeder = new PoolRefreshSeeder(
    { client: db.client },
    { embedTexts },
    { rpcRetryDelayMs: 0 },
  );
  const plan = (rows: PoolRefreshRow[], allowNearDuplicates?: string[]) =>
    seeder.plan(rows, {
      generationVersion: 'pool-refresh-test',
      allowNearDuplicates,
    });
  return { db, embedTexts, seeder, plan };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('PoolRefreshSeeder', () => {
  describe('near-duplicates of pool rows', () => {
    it('skips a candidate the RPC flags and reports the matched row, its text and the distance', async () => {
      const { db, seeder, plan } = setup({
        'Which Spain midfielder won the Golden Ball at the 2026 World Cup?':
          vec(25),
      });
      db.rows.push(
        poolRow(
          'pool-rodri',
          'Who was named winner of the Golden Ball at the 2026 FIFA World Cup?',
          'Rodri',
          vec(0),
          { generation_version: 'mundial2026-v1' },
        ),
      );
      const row = candidate(
        'hist-1',
        'Which Spain midfielder won the Golden Ball at the 2026 World Cup?',
        'Rodri',
      );

      const result = await plan([row]);

      expect(result.inserts).toEqual([]);
      expect(result.nearDuplicates).toHaveLength(1);
      expect(result.nearDuplicates[0].row).toBe(row);
      const { matches } = result.nearDuplicates[0];
      expect(matches).toHaveLength(1);
      const { distance, ...match } = matches[0];
      expect(match).toEqual({
        source: 'pool',
        id: 'pool-rodri',
        generationVersion: 'mundial2026-v1',
        questionText:
          'Who was named winner of the Golden Ball at the 2026 FIFA World Cup?',
        correctAnswer: 'Rodri',
        sameAnswer: true,
      });
      expect(distance).toBeCloseTo(1 - Math.cos((25 * Math.PI) / 180), 6);

      // --apply: the flagged row is not in the insert set, so nothing is written.
      await seeder.insert(result.inserts);
      expect(db.insertCalls).toEqual([]);
    });

    it('calls find_near_duplicate_in_pool with the row category, the vector and the 0.12 threshold', async () => {
      const { db, plan } = setup({ 'Clean question?': vec(90) });

      await plan([
        candidate('geo-1', 'Clean question?', 'A', { category: 'GEOGRAPHY' }),
      ]);

      expect(db.rpc).toHaveBeenCalledTimes(1);
      expect(db.rpc).toHaveBeenCalledWith('find_near_duplicate_in_pool', {
        query_embedding: `[${vec(90).join(',')}]`,
        p_category: 'GEOGRAPHY',
        p_threshold: NEAR_DUPLICATE_THRESHOLD,
      });
    });

    it('lists every match under the threshold, nearest first — not only the one the RPC returns', async () => {
      const { db, plan } = setup({ 'Top 5 scorers, Serie A 2023-24?': vec(0) });
      db.rows.push(
        poolRow('far', 'Unrelated question?', 'X', vec(90)),
        poolRow(
          'second',
          'Five top scorers in Serie A, 2023-24?',
          'A, B, C, D, E',
          vec(20),
        ),
        poolRow(
          'nearest',
          'Top 5 scorers, Serie A 2022-23?',
          'V, W, X, Y, Z',
          vec(5),
        ),
        poolRow(
          'other-category',
          'Top 5 scorers, Serie A 2023-24?',
          'A',
          vec(0),
          {
            category: 'TOP_5',
          },
        ),
      );

      const result = await plan([
        candidate('top-1', 'Top 5 scorers, Serie A 2023-24?', 'A, B, C, D, E'),
      ]);

      expect(result.nearDuplicates[0].matches.map((m) => m.id)).toEqual([
        'nearest',
        'second',
      ]);
      expect(result.nearDuplicates[0].matches.map((m) => m.sameAnswer)).toEqual(
        [false, true],
      );
    });

    it('keeps the RPC hit even when the local comparison does not reproduce it', async () => {
      const { db, plan } = setup({ 'Candidate?': vec(0) });
      db.rows.push(poolRow('boundary', 'Pool question?', 'A', vec(60)));
      db.rpcOverride = () => ({
        data: [{ id: 'boundary', similarity: 0.8801 }],
        error: null,
      });

      const result = await plan([candidate('hist-1', 'Candidate?', 'A')]);

      expect(result.inserts).toEqual([]);
      const { matches } = result.nearDuplicates[0];
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        id: 'boundary',
        questionText: 'Pool question?',
      });
      expect(matches[0].distance).toBeCloseTo(0.1199, 6);
    });

    it('still skips the row when the RPC names a row that cannot be re-read', async () => {
      const { db, plan } = setup({ 'Candidate?': vec(0) });
      db.rpcOverride = () => ({
        data: [{ id: 'vanished', similarity: 0.95 }],
        error: null,
      });

      const result = await plan([candidate('hist-1', 'Candidate?', 'A')]);

      expect(result.inserts).toEqual([]);
      expect(result.nearDuplicates[0].matches[0].id).toBe('vanished');
    });
  });

  describe('clean candidates', () => {
    it('inserts a clean candidate with its embedding and without draft_id', async () => {
      const { db, seeder, plan } = setup({ 'A brand new question?': vec(90) });
      db.rows.push(poolRow('pool-1', 'An existing question?', 'A', vec(0)));
      const row = candidate('hist-1', 'A brand new question?', 'Brand new');

      const result = await plan([row]);

      expect(result.nearDuplicates).toEqual([]);
      expect(result.inserts).toEqual([{ row, embedding: vec(90) }]);
      // Planning (the dry run) writes nothing.
      expect(db.insertCalls).toEqual([]);

      const inserted = await seeder.insert(result.inserts);

      expect(inserted).toBe(1);
      expect(db.insertCalls).toEqual([
        [
          {
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            generation_version: 'pool-refresh-test',
            question: {
              question_text: 'A brand new question?',
              correct_answer: 'Brand new',
            },
            source_url: 'https://example.test/source',
            embedding: vec(90),
          },
        ],
      ]);
    });

    it('does not treat a similar row in another category as a duplicate', async () => {
      const { db, plan } = setup({ 'Same wording?': vec(0) });
      db.rows.push(
        poolRow('geo', 'Same wording?', 'Other', vec(0), {
          category: 'GEOGRAPHY',
        }),
      );

      const result = await plan([candidate('hist-1', 'Same wording?', 'A')]);

      expect(result.inserts).toHaveLength(1);
    });
  });

  describe('fail closed', () => {
    it('aborts when the RPC errors on both attempts, before anything is inserted', async () => {
      const { db, plan } = setup({
        'Clean one?': vec(90),
        'Clean two?': vec(45),
      });
      db.rpcErrors = [undefined, 'connection reset', 'connection reset'];

      await expect(
        plan([
          candidate('hist-1', 'Clean one?', 'A'),
          candidate('hist-2', 'Clean two?', 'B'),
        ]),
      ).rejects.toThrow(
        new PoolRefreshAbortError(
          'Near-duplicate check failed for hist-2 (find_near_duplicate_in_pool: connection reset). Nothing was inserted.',
        ),
      );
      expect(db.rpc).toHaveBeenCalledTimes(3);
      expect(db.insertCalls).toEqual([]);
    });

    it('aborts when the RPC call itself throws', async () => {
      const { db, plan } = setup({ 'Clean one?': vec(90) });
      db.rpc.mockRejectedValue(new Error('fetch failed'));

      await expect(
        plan([candidate('hist-1', 'Clean one?', 'A')]),
      ).rejects.toThrow(/find_near_duplicate_in_pool: fetch failed/);
      expect(db.insertCalls).toEqual([]);
    });

    it('retries a transient RPC error once and carries on', async () => {
      const { db, plan } = setup({ 'Clean one?': vec(90) });
      db.rpcErrors = ['timeout'];

      const result = await plan([candidate('hist-1', 'Clean one?', 'A')]);

      expect(db.rpc).toHaveBeenCalledTimes(2);
      expect(result.inserts).toHaveLength(1);
    });

    it('aborts when the RPC returns something that is not a row list', async () => {
      const { db, plan } = setup({ 'Clean one?': vec(90) });
      db.rpcOverride = () => ({ data: null, error: null });

      await expect(
        plan([candidate('hist-1', 'Clean one?', 'A')]),
      ).rejects.toThrow(/unexpected result for hist-1/);
    });

    it('aborts when a candidate gets no embedding, without calling the RPC', async () => {
      const { db, plan } = setup({
        'Embeds fine?': vec(90),
        'Fails to embed?': null,
      });

      await expect(
        plan([
          candidate('hist-1', 'Embeds fine?', 'A'),
          candidate('hist-2', 'Fails to embed?', 'B'),
        ]),
      ).rejects.toThrow(
        /No embedding returned for: hist-2\. Nothing was inserted/,
      );
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.insertCalls).toEqual([]);
    });

    it('aborts when the embedder throws', async () => {
      const { embedTexts, plan } = setup({});
      embedTexts.mockRejectedValue(new Error('quota exceeded'));

      await expect(
        plan([candidate('hist-1', 'Anything?', 'A')]),
      ).rejects.toThrow(
        /Embedding failed for rows hist-1\.\.hist-1 — quota exceeded/,
      );
    });

    it('aborts when a category of the set has pool rows without an embedding', async () => {
      const { db, embedTexts, plan } = setup({ 'Clean one?': vec(90) });
      db.rows.push(
        poolRow('event-1', 'Seeded by migration?', 'A', null),
        poolRow('event-2', 'Also seeded by migration?', 'B', null),
        // Un-embedded rows of categories the set does not touch are irrelevant.
        poolRow('logo-1', 'Identify this club', 'C', null, {
          category: 'LOGO_QUIZ',
        }),
      );

      const run = plan([candidate('hist-1', 'Clean one?', 'A')]);

      await expect(run).rejects.toThrow(PoolRefreshAbortError);
      await expect(run).rejects.toThrow(/HISTORY 2\./);
      await expect(run).rejects.toThrow(
        /npm run pool:backfill-embeddings -- --apply --category HISTORY/,
      );
      expect(embedTexts).not.toHaveBeenCalled();
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it('aborts when rows with the generation_version already exist', async () => {
      const { db, plan } = setup({ 'Clean one?': vec(90) });
      db.rows.push(
        poolRow('old', 'Seeded earlier?', 'A', vec(0), {
          generation_version: 'pool-refresh-test',
        }),
      );

      await expect(
        plan([candidate('hist-1', 'Clean one?', 'A')]),
      ).rejects.toThrow(
        '1 rows with generation_version=pool-refresh-test already exist.',
      );
    });

    it('aborts when the pool cannot be read', async () => {
      const { db, plan } = setup({ 'Clean one?': vec(90) });
      db.selectError = 'permission denied';

      await expect(
        plan([candidate('hist-1', 'Clean one?', 'A')]),
      ).rejects.toThrow(PoolRefreshAbortError);
    });
  });

  describe('exact duplicates', () => {
    it('skips an exact question_text + correct_answer duplicate without embedding it', async () => {
      const { db, embedTexts, plan } = setup({});
      db.rows.push(
        poolRow('pool-1', 'Which country hosted Euro 2024?', 'Germany', vec(0)),
      );
      const row = candidate(
        'geo-1',
        'which country hosted EURO 2024',
        'germany',
      );

      const result = await plan([row]);

      expect(result.exactDuplicates).toEqual([row]);
      expect(result.inserts).toEqual([]);
      expect(embedTexts).not.toHaveBeenCalled();
    });

    it('treats accented and unaccented spellings as the same key', () => {
      expect(dedupeKey('Top scorer?', 'Gerd Müller')).toBe(
        dedupeKey('Top scorer?', 'Gerd Muller'),
      );
    });
  });

  describe('duplicates inside the set', () => {
    it('flags a later row that restates an earlier row of the same set', async () => {
      const { plan } = setup({
        'Who won the 2026 World Cup?': vec(0),
        'Which nation won the 2026 FIFA World Cup?': vec(8),
      });
      const first = candidate('hist-1', 'Who won the 2026 World Cup?', 'Spain');
      const second = candidate(
        'hist-2',
        'Which nation won the 2026 FIFA World Cup?',
        'Spain',
      );

      const result = await plan([first, second]);

      expect(result.inserts.map((p) => p.row.draft_id)).toEqual(['hist-1']);
      expect(result.nearDuplicates).toHaveLength(1);
      expect(result.nearDuplicates[0].row).toBe(second);
      expect(result.nearDuplicates[0].matches[0]).toMatchObject({
        source: 'batch',
        id: 'hist-1',
        sameAnswer: true,
      });
    });

    it('does not compare against a row that was itself skipped', async () => {
      const { db, plan } = setup({
        'Skipped candidate?': vec(25),
        'Later candidate?': vec(50),
      });
      db.rows.push(poolRow('pool-1', 'Pool question?', 'A', vec(0)));

      const result = await plan([
        candidate('hist-1', 'Skipped candidate?', 'A'),
        // 25° from hist-1 (a match if hist-1 counted), 50° from the pool row.
        candidate('hist-2', 'Later candidate?', 'B'),
      ]);

      expect(result.nearDuplicates.map((f) => f.row.draft_id)).toEqual([
        'hist-1',
      ]);
      expect(result.inserts.map((p) => p.row.draft_id)).toEqual(['hist-2']);
    });
  });

  describe('PLAYER_ID template stem', () => {
    const player = (draftId: string, answer: string) =>
      candidate(draftId, PLAYER_STEM, answer, { category: 'PLAYER_ID' });

    it('passes rows that share the stem with pool rows for other players', async () => {
      const { db, plan } = setup({ [PLAYER_STEM]: vec(0) });
      db.rows.push(
        poolRow('pid-pool', PLAYER_STEM, 'Yann Sommer', vec(0), {
          category: 'PLAYER_ID',
        }),
      );

      const result = await plan([
        player('pid-1', 'Erling Haaland'),
        player('pid-2', 'Kylian Mbappe'),
      ]);

      expect(result.nearDuplicates).toEqual([]);
      expect(result.inserts.map((p) => p.row.draft_id)).toEqual([
        'pid-1',
        'pid-2',
      ]);
      expect(result.templateStemPasses).toBe(2);
    });

    it('still flags a row hidden behind a stem collision', async () => {
      const { db, plan } = setup({ [PLAYER_STEM]: vec(0) });
      db.rows.push(
        // Nearest row (distance 0) is a harmless stem collision...
        poolRow('pid-stem', PLAYER_STEM, 'Yann Sommer', vec(0), {
          category: 'PLAYER_ID',
        }),
        // ...but a differently worded row for the SAME player is also in range.
        poolRow(
          'pid-same',
          'Name the player from this career path:',
          'Erling Haaland',
          vec(10),
          {
            category: 'PLAYER_ID',
          },
        ),
      );

      const result = await plan([player('pid-1', 'Erling Haaland')]);

      expect(result.inserts).toEqual([]);
      expect(result.nearDuplicates[0].matches.map((m) => m.id)).toEqual([
        'pid-same',
      ]);
    });

    it('flags the same player appearing twice in the set', async () => {
      const { plan } = setup({ [PLAYER_STEM]: vec(0) });

      const result = await plan([
        player('pid-1', 'Erling Haaland'),
        player('pid-2', 'Erling Haaland'),
      ]);

      expect(result.inserts.map((p) => p.row.draft_id)).toEqual(['pid-1']);
      expect(result.nearDuplicates.map((f) => f.row.draft_id)).toEqual([
        'pid-2',
      ]);
    });

    it('does not apply to other categories — identical text with another answer stays flagged', async () => {
      const { db, plan } = setup({ "Who won the 2024 Ballon d'Or?": vec(0) });
      db.rows.push(
        poolRow('pool-1', "Who won the 2024 Ballon d'Or?", 'Rodri', vec(0)),
      );

      const result = await plan([
        candidate('hist-1', "Who won the 2024 Ballon d'Or?", 'Vinicius Junior'),
      ]);

      expect(result.inserts).toEqual([]);
      expect(result.nearDuplicates).toHaveLength(1);
    });
  });

  describe('allow-list', () => {
    it('inserts a flagged row that was reviewed and released, and keeps the waived matches on record', async () => {
      const { db, plan } = setup({ 'Top 5 scorers, Serie A 2023-24?': vec(0) });
      db.rows.push(
        poolRow('pool-1', 'Top 5 scorers, Serie A 2022-23?', 'V, W', vec(5)),
      );
      const row = candidate('top-1', 'Top 5 scorers, Serie A 2023-24?', 'A, B');

      const result = await plan([row], ['top-1']);

      expect(result.nearDuplicates).toEqual([]);
      expect(result.inserts).toEqual([{ row, embedding: vec(0) }]);
      expect(result.allowed).toHaveLength(1);
      expect(result.allowed[0].matches[0].id).toBe('pool-1');
      expect(result.unusedAllowances).toEqual([]);
    });

    it('compares later rows of the set against a released row', async () => {
      const { db, plan } = setup({
        'Released?': vec(0),
        'Restates the released row?': vec(20),
      });
      db.rows.push(poolRow('pool-1', 'Pool question?', 'A', vec(-20)));

      const result = await plan(
        [
          candidate('hist-1', 'Released?', 'A'),
          // 20° from hist-1 (a match), 40° from the pool row (clean).
          candidate('hist-2', 'Restates the released row?', 'A'),
        ],
        ['hist-1'],
      );

      expect(result.inserts.map((p) => p.row.draft_id)).toEqual(['hist-1']);
      expect(result.nearDuplicates.map((f) => f.row.draft_id)).toEqual([
        'hist-2',
      ]);
      expect(result.nearDuplicates[0].matches.map((m) => m.id)).toEqual([
        'hist-1',
      ]);
    });

    it('reports allow-list ids that were not flagged', async () => {
      const { plan } = setup({ 'Clean one?': vec(90) });

      const result = await plan(
        [candidate('hist-1', 'Clean one?', 'A')],
        ['hist-1'],
      );

      expect(result.inserts).toHaveLength(1);
      expect(result.allowed).toEqual([]);
      expect(result.unusedAllowances).toEqual(['hist-1']);
    });

    it('aborts on an id that is not in the set', async () => {
      const { embedTexts, plan } = setup({ 'Clean one?': vec(90) });

      await expect(
        plan([candidate('hist-1', 'Clean one?', 'A')], ['hist-l']),
      ).rejects.toThrow(
        'Allow-list names draft ids that are not in this set: hist-l',
      );
      expect(embedTexts).not.toHaveBeenCalled();
    });
  });

  describe('insert', () => {
    it('refuses a row without an embedding before writing anything', async () => {
      const { db, seeder } = setup({});

      await expect(
        seeder.insert([
          { row: candidate('hist-1', 'Fine?', 'A'), embedding: vec(0) },
          { row: candidate('hist-2', 'No vector?', 'B'), embedding: [] },
        ]),
      ).rejects.toThrow('Refusing to insert rows without an embedding: hist-2');
      expect(db.insertCalls).toEqual([]);
    });

    it('reports how many rows landed when a later batch fails', async () => {
      const { db, seeder } = setup({});
      db.insertErrors = [undefined, 'duplicate key'];
      const inserts = Array.from({ length: 60 }, (_, i) => ({
        row: candidate(`hist-${i}`, `Question ${i}?`, `A${i}`),
        embedding: vec(i),
      }));

      const run = seeder.insert(inserts);

      await expect(run).rejects.toThrow(PoolRefreshInsertError);
      await expect(run).rejects.toMatchObject({
        inserted: 50,
        message: 'Insert batch at row 50 failed — duplicate key',
      });
    });
  });

  describe('formatNearDuplicateFinding', () => {
    it('prints the candidate, then each match with its id, version, distance and text', () => {
      const lines = formatNearDuplicateFinding({
        row: candidate('hist-1', 'Candidate text?', 'Rodri'),
        matches: [
          {
            source: 'pool',
            id: '375568aa-75f3-47dd-bd8d-bfee6cbae3aa',
            generationVersion: 'mundial2026-v1',
            questionText: 'Pool text?',
            correctAnswer: 'Rodri',
            distance: 0.09964,
            sameAnswer: true,
          },
          {
            source: 'batch',
            id: 'hist-0',
            generationVersion: null,
            questionText: 'Earlier text?',
            correctAnswer: 'Pedri',
            distance: 0.11,
            sameAnswer: false,
          },
        ],
      });

      expect(lines).toEqual([
        '  hist-1 [HISTORY] "Candidate text?" -> Rodri',
        '      ~ pool row 375568aa-75f3-47dd-bd8d-bfee6cbae3aa (mundial2026-v1)  distance 0.0996  SAME answer',
        '        "Pool text?" -> Rodri',
        '      ~ this set, row hist-0  distance 0.1100  different answer',
        '        "Earlier text?" -> Pedri',
      ]);
    });
  });
});

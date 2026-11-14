import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Cosine-DISTANCE cut-off for "near-duplicate" — the default of the
 * `find_near_duplicate_in_pool` RPC (distance < 0.12, i.e. similarity > 0.88).
 * Passed to the RPC explicitly so the gate and the match list below can never
 * disagree about the cut-off.
 */
export const NEAR_DUPLICATE_THRESHOLD = 0.12;

/**
 * Categories whose `question_text` is a fixed stem shared by every row, with
 * the actual clue in `meta`. Hand-authored PLAYER_ID rows all read "Identify
 * the player from their career path:", so their embeddings are identical and a
 * vector match between two of them says nothing about the fact being asked.
 * For these categories a match with the SAME question_text and a DIFFERENT
 * correct_answer is a stem collision, not a duplicate; same text + same answer
 * is caught by the exact scan (pool) or stays flagged (within the batch).
 */
const TEMPLATED_STEM_CATEGORIES: ReadonlySet<string> = new Set(['PLAYER_ID']);

const POOL_KEY_PAGE_SIZE = 1000;
/** Rows per page when embeddings are selected (~10 KB of vector text each). */
const POOL_VECTOR_PAGE_SIZE = 500;
const EMBED_BATCH_SIZE = 20;
const INSERT_BATCH_SIZE = 50;
const RPC_ATTEMPTS = 2;
const DEFAULT_RPC_RETRY_DELAY_MS = 250;

/** A row of `rows.built.json` (build-pool-refresh-rows.ts). */
export type PoolRefreshRow = Record<string, unknown> & {
  /** Draft id — report-only, stripped before insert. */
  draft_id: string;
  category: string;
  question: Record<string, unknown> & {
    question_text: string;
    correct_answer: string;
  };
};

export interface NearDuplicateMatch {
  /** `pool` = a row already in question_pool; `batch` = an earlier row of this set. */
  source: 'pool' | 'batch';
  /** question_pool.id for a pool row, draft_id for a batch row. */
  id: string;
  generationVersion: string | null;
  questionText: string;
  correctAnswer: string;
  /** Cosine distance to the candidate (0 = identical). */
  distance: number;
  /** correct_answer equal after normalisation — a triage hint, not a verdict. */
  sameAnswer: boolean;
}

export interface NearDuplicateFinding {
  row: PoolRefreshRow;
  /** Every match under the threshold, nearest first. */
  matches: NearDuplicateMatch[];
}

export interface PlannedInsert {
  row: PoolRefreshRow;
  embedding: number[];
}

export interface PoolRefreshPlan {
  /** question_text + correct_answer already in the pool. Skipped. */
  exactDuplicates: PoolRefreshRow[];
  /** Within the threshold of a pool row or an earlier batch row. Skipped. */
  nearDuplicates: NearDuplicateFinding[];
  /** Flagged rows released by the allow-list. Inserted; kept here so the waiver is on record. */
  allowed: NearDuplicateFinding[];
  /** Allow-list ids that were not flagged — there was nothing to waive. */
  unusedAllowances: string[];
  /** Rows whose only vector matches were template-stem collisions (see TEMPLATED_STEM_CATEGORIES). */
  templateStemPasses: number;
  /** Rows that passed every check, each with the embedding it will be stored with. */
  inserts: PlannedInsert[];
}

export interface PoolRefreshPlanOptions {
  generationVersion: string;
  /**
   * draft_ids a human has reviewed against the listed matches and judged to be
   * different questions. They are inserted despite the vector match.
   */
  allowNearDuplicates?: string[];
  log?: (message: string) => void;
}

/** Any fail-closed stop. The message is written for the operator. */
export class PoolRefreshAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoolRefreshAbortError';
  }
}

/** An insert batch failed after `inserted` rows had already been written. */
export class PoolRefreshInsertError extends PoolRefreshAbortError {
  constructor(
    message: string,
    readonly inserted: number,
  ) {
    super(message);
    this.name = 'PoolRefreshInsertError';
  }
}

interface ReferenceRow {
  source: 'pool' | 'batch';
  id: string;
  generationVersion: string | null;
  questionText: string;
  correctAnswer: string;
  embedding: number[];
}

/**
 * Accent- and punctuation-insensitive form used for duplicate keys, so
 * "Gerd Müller" and "Gerd Muller" compare equal.
 */
export function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * question_text alone collides for templated categories (every PLAYER_ID row
 * shares one stem) — pairing it with correct_answer disambiguates those while
 * still catching genuine exact duplicates.
 */
export function dedupeKey(questionText: string, correctAnswer: string): string {
  return `${normText(questionText)}|${normText(correctAnswer)}`;
}

/** 1 - cosine similarity, the same measure as pgvector's `<=>`. */
export function cosineDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new PoolRefreshAbortError(
      `Embedding dimensions differ (${a.length} vs ${b.length}) — the pool and the candidates were not embedded with the same model.`,
    );
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 1 : 1 - dot / denom;
}

/** supabase-js returns a pgvector column as its text form, "[0.1,0.2,...]". */
function parseVector(value: unknown): number[] | null {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return Array.isArray(parsed) && parsed.length > 0
    ? (parsed as number[])
    : null;
}

/** Report lines for one flagged row: candidate, then each match with id, distance and text. */
export function formatNearDuplicateFinding(
  finding: NearDuplicateFinding,
): string[] {
  const { row, matches } = finding;
  const lines = [
    `  ${row.draft_id} [${row.category}] "${row.question.question_text}" -> ${row.question.correct_answer}`,
  ];
  for (const m of matches) {
    const where =
      m.source === 'pool' ? `pool row ${m.id}` : `this set, row ${m.id}`;
    const version = m.generationVersion ? ` (${m.generationVersion})` : '';
    lines.push(
      `      ~ ${where}${version}  distance ${m.distance.toFixed(4)}  ${m.sameAnswer ? 'SAME answer' : 'different answer'}`,
      `        "${m.questionText}" -> ${m.correctAnswer}`,
    );
  }
  return lines;
}

/**
 * Checks a hand-authored pool-refresh set against `question_pool` and inserts
 * the rows that pass — the CLI is scripts/seed-pool-refresh.ts.
 *
 * `plan()` never writes. Every row it returns in `inserts` has been
 *  1. compared by exact question_text + correct_answer with the whole pool,
 *  2. embedded (same text and model as the generator, so the vectors share
 *     the pool's space),
 *  3. checked with `find_near_duplicate_in_pool` for its category — the RPC
 *     is the gate, exactly as in PoolSeedService — and
 *  4. compared with the rows accepted earlier in the same set.
 *
 * When the RPC flags a row, the category's embedded rows are loaded once and
 * EVERY match under the threshold is listed, not just the nearest one the RPC
 * returns: a reviewer waiving the nearest match must be able to see a real
 * duplicate sitting just behind it.
 *
 * Fail closed: an embedding failure, an RPC error, an unreadable pool row or a
 * pool category with un-embedded rows (which the RPC cannot see) throws
 * PoolRefreshAbortError before anything is inserted.
 */
export class PoolRefreshSeeder {
  private readonly embeddedByCategory = new Map<string, ReferenceRow[]>();

  constructor(
    private readonly supabase: { client: SupabaseClient },
    private readonly llm: {
      embedTexts(texts: string[]): Promise<Array<number[] | null>>;
    },
    private readonly options: { rpcRetryDelayMs?: number } = {},
  ) {}

  async plan(
    rows: PoolRefreshRow[],
    options: PoolRefreshPlanOptions,
  ): Promise<PoolRefreshPlan> {
    const log = options.log ?? (() => undefined);
    const allow = new Set(options.allowNearDuplicates ?? []);
    const knownIds = new Set(rows.map((r) => r.draft_id));
    const unknown = [...allow].filter((id) => !knownIds.has(id));
    if (unknown.length > 0) {
      throw new PoolRefreshAbortError(
        `Allow-list names draft ids that are not in this set: ${unknown.join(', ')}`,
      );
    }

    await this.assertVersionUnused(options.generationVersion);

    log(
      'Scanning live pool for exact question_text+correct_answer duplicates...',
    );
    const liveKeys = await this.scanLiveKeys();
    log(`${liveKeys.size} distinct live question keys scanned`);

    const plan: PoolRefreshPlan = {
      exactDuplicates: [],
      nearDuplicates: [],
      allowed: [],
      unusedAllowances: [],
      templateStemPasses: 0,
      inserts: [],
    };
    const candidates: PoolRefreshRow[] = [];
    for (const row of rows) {
      const key = dedupeKey(
        row.question.question_text,
        row.question.correct_answer,
      );
      (liveKeys.has(key) ? plan.exactDuplicates : candidates).push(row);
    }
    if (plan.exactDuplicates.length > 0) {
      log(
        `SKIPPING ${plan.exactDuplicates.length} exact-text duplicates: ${plan.exactDuplicates.map((d) => d.draft_id).join(', ')}`,
      );
    }
    if (candidates.length === 0) {
      plan.unusedAllowances = [...allow];
      return plan;
    }

    const categories = [...new Set(candidates.map((r) => r.category))];
    await this.assertPoolEmbedded(categories);

    log(`Embedding ${candidates.length} candidate rows...`);
    const embeddings = await this.embedCandidates(candidates);

    log(
      `Checking for near-duplicates (cosine distance < ${NEAR_DUPLICATE_THRESHOLD}, same category)...`,
    );
    const acceptedByCategory = new Map<string, ReferenceRow[]>();
    const waived = new Set<string>();
    for (let i = 0; i < candidates.length; i++) {
      const row = candidates[i];
      const embedding = embeddings[i];

      const matches: NearDuplicateMatch[] = [];
      const poolHit = await this.findPoolHit(row, embedding);
      if (poolHit) {
        matches.push(...(await this.listPoolMatches(row, embedding, poolHit)));
      }
      matches.push(
        ...this.matchesAmong(
          row,
          embedding,
          acceptedByCategory.get(row.category) ?? [],
        ),
      );

      const real = matches
        .filter((m) => !this.isTemplateStemCollision(row, m))
        .sort((a, b) => a.distance - b.distance);

      if (real.length > 0 && !allow.has(row.draft_id)) {
        plan.nearDuplicates.push({ row, matches: real });
        continue;
      }
      if (real.length > 0) {
        plan.allowed.push({ row, matches: real });
        waived.add(row.draft_id);
      } else if (matches.length > 0) {
        plan.templateStemPasses += 1;
      }

      plan.inserts.push({ row, embedding });
      const accepted = acceptedByCategory.get(row.category) ?? [];
      accepted.push({
        source: 'batch',
        id: row.draft_id,
        generationVersion: null,
        questionText: row.question.question_text,
        correctAnswer: row.question.correct_answer,
        embedding,
      });
      acceptedByCategory.set(row.category, accepted);
    }

    plan.unusedAllowances = [...allow].filter((id) => !waived.has(id));
    return plan;
  }

  /**
   * Inserts planned rows, each WITH its embedding. Returns the number inserted;
   * throws PoolRefreshInsertError (carrying the count so far) if a batch fails.
   */
  async insert(
    inserts: PlannedInsert[],
    options: { log?: (message: string) => void } = {},
  ): Promise<number> {
    // The near-duplicate RPC filters `embedding IS NOT NULL`: a row stored
    // without one would be invisible to every later check.
    const unembedded = inserts.filter(
      (p) => !Array.isArray(p.embedding) || p.embedding.length === 0,
    );
    if (unembedded.length > 0) {
      throw new PoolRefreshAbortError(
        `Refusing to insert rows without an embedding: ${unembedded.map((p) => p.row.draft_id).join(', ')}`,
      );
    }

    let inserted = 0;
    for (let i = 0; i < inserts.length; i += INSERT_BATCH_SIZE) {
      const batch = inserts
        .slice(i, i + INSERT_BATCH_SIZE)
        .map(({ row, embedding }) => {
          const columns: Record<string, unknown> = { ...row, embedding };
          delete columns.draft_id;
          return columns;
        });
      const { error } = await this.supabase.client
        .from('question_pool')
        .insert(batch);
      if (error) {
        throw new PoolRefreshInsertError(
          `Insert batch at row ${i} failed — ${error.message}`,
          inserted,
        );
      }
      inserted += batch.length;
      options.log?.(`inserted ${inserted}/${inserts.length}`);
    }
    return inserted;
  }

  /** Idempotency guard: a marker may only be seeded once. */
  private async assertVersionUnused(generationVersion: string): Promise<void> {
    const { count, error } = await this.supabase.client
      .from('question_pool')
      .select('id', { count: 'exact', head: true })
      .eq('generation_version', generationVersion);
    if (error) {
      throw new PoolRefreshAbortError(
        `Could not check for existing ${generationVersion} rows — ${error.message}`,
      );
    }
    if ((count ?? 0) > 0) {
      throw new PoolRefreshAbortError(
        `${count} rows with generation_version=${generationVersion} already exist.`,
      );
    }
  }

  private async scanLiveKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    for (let offset = 0; ; offset += POOL_KEY_PAGE_SIZE) {
      const { data, error } = await this.supabase.client
        .from('question_pool')
        .select('question')
        .order('id', { ascending: true })
        .range(offset, offset + POOL_KEY_PAGE_SIZE - 1);
      if (error) {
        throw new PoolRefreshAbortError(
          `Could not scan the live pool — ${error.message}`,
        );
      }
      for (const r of data ?? []) {
        const q = (
          r as {
            question?: { question_text?: string; correct_answer?: string };
          }
        ).question;
        if (q?.question_text && q?.correct_answer) {
          keys.add(dedupeKey(q.question_text, q.correct_answer));
        }
      }
      if (!data || data.length < POOL_KEY_PAGE_SIZE) break;
    }
    return keys;
  }

  /**
   * `find_near_duplicate_in_pool` filters `embedding IS NOT NULL`, so a pool
   * row without an embedding (seeded by SQL migration and not yet backfilled)
   * cannot be matched. Checking against a category that has such rows would
   * report "clean" for a question that is already there — stop instead.
   */
  private async assertPoolEmbedded(categories: string[]): Promise<void> {
    const blind: Array<{ category: string; count: number }> = [];
    for (const category of categories) {
      const { count, error } = await this.supabase.client
        .from('question_pool')
        .select('id', { count: 'exact', head: true })
        .eq('category', category)
        .is('embedding', null);
      if (error || count == null) {
        throw new PoolRefreshAbortError(
          `Could not count un-embedded ${category} rows — ${error?.message ?? 'no count returned'}`,
        );
      }
      if (count > 0) blind.push({ category, count });
    }
    if (blind.length === 0) return;
    throw new PoolRefreshAbortError(
      [
        `The near-duplicate check cannot see pool rows that have no embedding, and this set's categories have some: ${blind.map((b) => `${b.category} ${b.count}`).join(', ')}.`,
        'Embed them, then re-run:',
        ...blind.map(
          (b) =>
            `  npm run pool:backfill-embeddings -- --apply --category ${b.category}`,
        ),
      ].join('\n'),
    );
  }

  /**
   * One vector per candidate, or a throw. Stops at the first batch with a
   * failure: a dead or rate-limited embedder costs up to ~90 s of backoff per
   * row, and nothing can be inserted without every embedding anyway.
   */
  private async embedCandidates(rows: PoolRefreshRow[]): Promise<number[][]> {
    const embeddings: number[][] = [];
    for (let i = 0; i < rows.length; i += EMBED_BATCH_SIZE) {
      const batch = rows.slice(i, i + EMBED_BATCH_SIZE);
      let vectors: Array<number[] | null>;
      try {
        vectors = await this.llm.embedTexts(
          batch.map((r) => r.question.question_text),
        );
      } catch (err) {
        throw new PoolRefreshAbortError(
          `Embedding failed for rows ${batch[0].draft_id}..${batch[batch.length - 1].draft_id} — ${(err as Error).message}. Nothing was inserted.`,
        );
      }
      const failed = batch.filter((_, j) => {
        const vector = vectors[j];
        return !Array.isArray(vector) || vector.length === 0;
      });
      if (failed.length > 0) {
        const ids = failed.map((r) => r.draft_id);
        const shown =
          ids.length > 5
            ? `${ids.slice(0, 5).join(', ')} and ${ids.length - 5} more`
            : ids.join(', ');
        throw new PoolRefreshAbortError(
          `No embedding returned for: ${shown}. Nothing was inserted — a row without an embedding cannot be checked. Check VERTEX_AI_KEY / GOOGLE_CLOUD_PROJECT and the embedding quota, then re-run.`,
        );
      }
      embeddings.push(...(vectors as number[][]));
    }
    return embeddings;
  }

  /**
   * The gate — the same RPC, category scope and threshold the generator uses.
   * One retry covers a transient blip; a second error aborts the run.
   */
  private async findPoolHit(
    row: PoolRefreshRow,
    embedding: number[],
  ): Promise<{ id: string; distance: number } | null> {
    let lastError = 'unknown error';
    for (let attempt = 1; attempt <= RPC_ATTEMPTS; attempt++) {
      try {
        const { data, error } = (await this.supabase.client.rpc(
          'find_near_duplicate_in_pool',
          {
            query_embedding: `[${embedding.join(',')}]`,
            p_category: row.category,
            p_threshold: NEAR_DUPLICATE_THRESHOLD,
          },
        )) as { data: unknown; error: { message: string } | null };
        if (!error) {
          if (!Array.isArray(data)) {
            throw new PoolRefreshAbortError(
              `find_near_duplicate_in_pool returned an unexpected result for ${row.draft_id}. Nothing was inserted.`,
            );
          }
          if (data.length === 0) return null;
          const hit = data[0] as { id: string; similarity: number };
          return { id: hit.id, distance: 1 - Number(hit.similarity) };
        }
        lastError = error.message;
      } catch (err) {
        if (err instanceof PoolRefreshAbortError) throw err;
        lastError = (err as Error).message;
      }
      if (attempt < RPC_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            this.options.rpcRetryDelayMs ?? DEFAULT_RPC_RETRY_DELAY_MS,
          ),
        );
      }
    }
    throw new PoolRefreshAbortError(
      `Near-duplicate check failed for ${row.draft_id} (find_near_duplicate_in_pool: ${lastError}). Nothing was inserted.`,
    );
  }

  /** Every embedded pool row of the category under the threshold, plus the RPC's own hit. */
  private async listPoolMatches(
    row: PoolRefreshRow,
    embedding: number[],
    hit: { id: string; distance: number },
  ): Promise<NearDuplicateMatch[]> {
    const pool = await this.loadEmbeddedCategory(row.category);
    const matches = this.matchesAmong(row, embedding, pool);
    if (!matches.some((m) => m.id === hit.id)) {
      // The RPC is authoritative. Its hit can be missing from the local list
      // only at the float boundary of the threshold, or if the row changed
      // between the two reads — keep it either way.
      const ref = pool.find((r) => r.id === hit.id);
      matches.push(
        this.toMatch(
          row,
          ref ?? {
            source: 'pool',
            id: hit.id,
            generationVersion: null,
            questionText: '(could not re-read this row — look it up by id)',
            correctAnswer: '',
            embedding: [],
          },
          hit.distance,
        ),
      );
    }
    return matches;
  }

  private async loadEmbeddedCategory(
    category: string,
  ): Promise<ReferenceRow[]> {
    const cached = this.embeddedByCategory.get(category);
    if (cached) return cached;

    const rows: ReferenceRow[] = [];
    for (let offset = 0; ; offset += POOL_VECTOR_PAGE_SIZE) {
      const { data, error } = await this.supabase.client
        .from('question_pool')
        .select('id, generation_version, question, embedding')
        .eq('category', category)
        .not('embedding', 'is', null)
        .order('id', { ascending: true })
        .range(offset, offset + POOL_VECTOR_PAGE_SIZE - 1);
      if (error) {
        throw new PoolRefreshAbortError(
          `Could not load embedded ${category} rows — ${error.message}. Nothing was inserted.`,
        );
      }
      for (const r of (data ?? []) as Array<{
        id: string;
        generation_version: string | null;
        question: { question_text?: string; correct_answer?: string } | null;
        embedding: unknown;
      }>) {
        const vector = parseVector(r.embedding);
        if (!vector) {
          throw new PoolRefreshAbortError(
            `Pool row ${r.id} has an unreadable embedding. Nothing was inserted.`,
          );
        }
        rows.push({
          source: 'pool',
          id: r.id,
          generationVersion: r.generation_version ?? null,
          questionText: r.question?.question_text ?? '',
          correctAnswer: r.question?.correct_answer ?? '',
          embedding: vector,
        });
      }
      if (!data || data.length < POOL_VECTOR_PAGE_SIZE) break;
    }
    this.embeddedByCategory.set(category, rows);
    return rows;
  }

  private matchesAmong(
    row: PoolRefreshRow,
    embedding: number[],
    references: ReferenceRow[],
  ): NearDuplicateMatch[] {
    const matches: NearDuplicateMatch[] = [];
    for (const ref of references) {
      const distance = cosineDistance(embedding, ref.embedding);
      if (distance < NEAR_DUPLICATE_THRESHOLD) {
        matches.push(this.toMatch(row, ref, distance));
      }
    }
    return matches;
  }

  private toMatch(
    row: PoolRefreshRow,
    ref: ReferenceRow,
    distance: number,
  ): NearDuplicateMatch {
    return {
      source: ref.source,
      id: ref.id,
      generationVersion: ref.generationVersion,
      questionText: ref.questionText,
      correctAnswer: ref.correctAnswer,
      distance,
      sameAnswer:
        normText(ref.correctAnswer) === normText(row.question.correct_answer),
    };
  }

  private isTemplateStemCollision(
    row: PoolRefreshRow,
    match: NearDuplicateMatch,
  ): boolean {
    return (
      TEMPLATED_STEM_CATEGORIES.has(row.category) &&
      !match.sameAnswer &&
      normText(match.questionText) === normText(row.question.question_text)
    );
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { LlmService } from '../llm/llm.service';

/** A question_pool row that has no embedding yet. */
export interface PoolEmbeddingRow {
  id: string;
  category: string;
  question: { question_text?: string } | null;
}

export interface PoolEmbeddingFindOptions {
  /** Limit to one category. Omitted → every category except LOGO_QUIZ. */
  category?: string | null;
  /** Cap on rows returned (oldest first). Omitted → all of them. */
  limit?: number | null;
}

export interface PoolEmbeddingBackfillProgress {
  /** Rows handled so far (ok + failed). */
  processed: number;
  total: number;
  ok: number;
  failed: number;
}

export interface PoolEmbeddingBackfillOptions extends PoolEmbeddingFindOptions {
  /** Texts per embedTexts call. */
  batchSize?: number;
  /**
   * Rows already fetched with `findMissing`. Skips the SELECT so a caller that
   * listed the rows first (the CLI) writes exactly the rows it showed.
   */
  rows?: PoolEmbeddingRow[];
  /**
   * Stop at the first batch that produced no embedding at all (embedTexts threw
   * or returned only nulls) and report the rest as `skipped`. A dead or
   * rate-limited embedder costs up to ~90s of backoff PER ROW, so a caller on a
   * hot path (the seed run) must not walk the whole list against it.
   */
  stopOnFailedBatch?: boolean;
  /** Called after every batch. */
  onProgress?: (progress: PoolEmbeddingBackfillProgress) => void;
}

export interface PoolEmbeddingBackfillResult {
  /** Rows that had no embedding when the run started. */
  found: number;
  /** Rows whose embedding was written. */
  ok: number;
  /** Rows attempted that still have no embedding. */
  failed: number;
  /** Rows never attempted because `stopOnFailedBatch` ended the run early. */
  skipped: number;
  failures: Array<{ id: string; reason: string }>;
}

const PAGE_SIZE = 1000;
const DEFAULT_BATCH_SIZE = 20;

/**
 * The text that gets embedded — the raw question_text, exactly what
 * PoolSeedService embeds for a generated candidate, so both land in the same
 * vector space.
 */
function questionText(row: PoolEmbeddingRow): string {
  return row.question?.question_text ?? '';
}

/**
 * Fills `question_pool.embedding` on rows where it is NULL.
 *
 * A NULL embedding is a near-duplicate blind spot: `find_near_duplicate_in_pool`
 * filters `embedding IS NOT NULL`, so an un-embedded row can never be matched
 * and the generator is free to re-create it. Generated rows always carry an
 * embedding (PoolSeedService refuses to insert without one); the rows that
 * arrive NULL are the ones inserted by SQL — event-quiz seed migrations and
 * hand-authored pool refreshes.
 *
 * Shared by the `pool:backfill-embeddings` CLI and by PoolSeedService, which
 * runs it for a category before deduplicating against that category.
 */
@Injectable()
export class PoolEmbeddingBackfillService {
  private readonly logger = new Logger(PoolEmbeddingBackfillService.name);

  constructor(
    private supabaseService: SupabaseService,
    private llmService: LlmService,
  ) {}

  /** Rows with a NULL embedding, oldest first. Throws if the SELECT fails. */
  async findMissing(
    options: PoolEmbeddingFindOptions = {},
  ): Promise<PoolEmbeddingRow[]> {
    const { category, limit } = options;
    const cap = limit ?? Number.POSITIVE_INFINITY;
    const rows: PoolEmbeddingRow[] = [];
    let from = 0;

    while (rows.length < cap) {
      const pageSize = Math.min(PAGE_SIZE, cap - rows.length);
      let query = this.supabaseService.client
        .from('question_pool')
        .select('id, category, question')
        .is('embedding', null);
      if (category) {
        query = query.eq('category', category);
      } else {
        // LOGO_QUIZ is excluded unless asked for by name. Every LOGO_QUIZ row
        // has the same question_text ("Identify this football club from its
        // logo"), so embedding 2000+ identical strings gives no dedup signal
        // and wastes API calls. LOGO_QUIZ also has its own pipeline
        // (LogoQuizService) that never calls find_near_duplicate_in_pool.
        query = query.neq('category', 'LOGO_QUIZ');
      }
      // `id` breaks ties: rows seeded by one migration share a created_at, and
      // paging over a non-unique sort key can skip or repeat rows.
      const { data, error } = await query
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) {
        throw new Error(
          `[PoolEmbeddingBackfill] could not list un-embedded rows — ${error.message}`,
        );
      }
      const page = (data ?? []) as PoolEmbeddingRow[];
      rows.push(...page);
      if (page.length < pageSize) break;
      from += pageSize;
    }

    return rows;
  }

  /**
   * Embeds and writes every row `findMissing` returns (or the `rows` given).
   * Row-level and batch-level failures are counted in the result, never
   * thrown; only the initial SELECT can throw.
   */
  async backfill(
    options: PoolEmbeddingBackfillOptions = {},
  ): Promise<PoolEmbeddingBackfillResult> {
    const batchSize = Math.max(
      1,
      Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE),
    );
    const rows = options.rows ?? (await this.findMissing(options));
    const result: PoolEmbeddingBackfillResult = {
      found: rows.length,
      ok: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    };
    const fail = (id: string, reason: string) => {
      result.failed += 1;
      result.failures.push({ id, reason });
    };
    const reportProgress = () =>
      options.onProgress?.({
        processed: result.ok + result.failed,
        total: rows.length,
        ok: result.ok,
        failed: result.failed,
      });

    // A row with no text can never be embedded — count it without an API call.
    const embeddable: PoolEmbeddingRow[] = [];
    for (const row of rows) {
      if (questionText(row).trim()) embeddable.push(row);
      else fail(row.id, 'empty-question-text');
    }

    for (let i = 0; i < embeddable.length; i += batchSize) {
      const batch = embeddable.slice(i, i + batchSize);
      let embedded = 0;

      let embeddings: Array<number[] | null> | null = null;
      try {
        embeddings = await this.llmService.embedTexts(batch.map(questionText));
      } catch (err) {
        this.logger.warn(
          `[backfill] embedTexts threw for rows ${i}-${i + batch.length - 1}: ${(err as Error).message}`,
        );
        for (const row of batch) fail(row.id, 'batch-threw');
      }

      if (embeddings) {
        for (let j = 0; j < batch.length; j++) {
          const row = batch[j];
          const embedding = embeddings[j];
          if (!embedding) {
            fail(row.id, 'null-embedding');
            continue;
          }
          embedded += 1;
          const writeError = await this.writeEmbedding(row.id, embedding);
          if (writeError) fail(row.id, `update: ${writeError}`);
          else result.ok += 1;
        }
      }

      reportProgress();

      if (options.stopOnFailedBatch && embedded === 0) {
        result.skipped = embeddable.length - (i + batch.length);
        break;
      }
    }

    return result;
  }

  /** Returns null on success, the error message otherwise. */
  private async writeEmbedding(
    id: string,
    embedding: number[],
  ): Promise<string | null> {
    try {
      const { error } = await this.supabaseService.client
        .from('question_pool')
        .update({ embedding })
        .eq('id', id);
      return error ? error.message : null;
    } catch (err) {
      return (err as Error).message;
    }
  }
}

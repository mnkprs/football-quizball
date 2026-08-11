/**
 * Optimistic-CAS apply + journal helpers for recalibrate-question-elo-bands.ts
 * (question-Elo flag prereq 3/3 — adversarial review of PR #358; the
 * ENABLE_QUESTION_ELO_LOOP flag stays OFF, this makes the future flip safe).
 *
 * The problem: the script scans MUTABLE question_elo / elo_games into memory,
 * plans re-bands from that snapshot, and used to bulk-UPDATE by id only. Once
 * the loop flag is on, live answers can move a question across a band boundary
 * between the read and the apply — and the stale label would still be
 * persisted. Every update is therefore a compare-and-swap conditioned on the
 * OBSERVED (question_elo, elo_games, difficulty); zero matched rows = the row
 * moved under us = conflict. Conflicted rows are refetched and replanned
 * exactly once; whatever still conflicts is surfaced to the operator as
 * unresolved (never silently dropped, never blindly overwritten).
 *
 * This file is side-effect free and Nest-free so backend/test/
 * recalibrate-elo-cas.spec.ts can unit-test the conflict handling with fakes
 * (the script itself runs main() at module load and boots a Nest context, so
 * nothing in it is importable from a spec — same split as
 * scripts/verify-redis.ts + test/verify-redis-helpers.spec.ts).
 */
import type { Difficulty } from '../src/questions/question.types';

/** The row state the scan observed — the CAS condition and the journal `before`. */
export type CasRowState = {
  question_elo: number;
  elo_games: number;
  difficulty: Difficulty;
  allowed_difficulties: Difficulty[] | null;
};

export type CasMove = {
  id: string;
  category: string;
  observed: CasRowState;
  next: { difficulty: Difficulty; allowed_difficulties: Difficulty[] };
};

/**
 * One JSONL journal line per APPLIED row. `after` repeats question_elo /
 * elo_games from `observed` because the CAS guarantees they were still those
 * values at write time — the re-bander itself never touches them.
 */
export type JournalEntry = {
  id: string;
  before: CasRowState;
  after: {
    question_elo: number;
    elo_games: number;
    difficulty: Difficulty;
    allowed_difficulties: Difficulty[];
  };
};

/** Freshly refetched row for the single conflict-retry pass. */
export type RefetchedRow = {
  id: string;
  category: string;
  difficulty: Difficulty;
  allowed_difficulties: Difficulty[] | null;
  question_elo: number | null;
  elo_games: number;
};

export type CasApplyReport = {
  applied: number;
  /** Update errors (DB-level failures, not conflicts). */
  errors: number;
  /** Conflicted rows whose FRESH state needs no change anymore — the live
   *  drift that caused the conflict also resolved the mislabel (or a
   *  hysteresis hold now applies). Nothing was written for them. */
  driftResolved: number;
  /** Rows whose planned move was NOT persisted: conflicted twice, vanished
   *  between passes, or errored on retry. The operator must re-run. */
  unresolved: Array<{ move: CasMove; reason: string }>;
};

/** Structural slice of the supabase-js builder chain the CAS update uses. */
type CasUpdateBuilder = {
  eq(column: string, value: unknown): CasUpdateBuilder;
  select(
    columns: string,
  ): PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>;
};
export type CasClient = {
  from(table: string): {
    update(values: Record<string, unknown>): CasUpdateBuilder;
  };
};

/**
 * Applies one planned move iff the row still matches the observed
 * (question_elo, elo_games, difficulty). `.select('id')` makes PostgREST
 * return the updated rows, so a zero-length result is the conflict signal
 * (the filters matched nothing — the row moved between scan and apply).
 */
export async function applyCasMove(
  client: CasClient,
  move: CasMove,
): Promise<{ status: 'applied' | 'conflict' | 'error'; message?: string }> {
  const { data, error } = await client
    .from('question_pool')
    .update({
      difficulty: move.next.difficulty,
      allowed_difficulties: move.next.allowed_difficulties,
    })
    .eq('id', move.id)
    .eq('question_elo', move.observed.question_elo)
    .eq('elo_games', move.observed.elo_games)
    .eq('difficulty', move.observed.difficulty)
    .select('id');
  if (error) return { status: 'error', message: error.message };
  if (!data || data.length === 0) return { status: 'conflict' };
  return { status: 'applied' };
}

export function journalEntryFor(move: CasMove): JournalEntry {
  return {
    id: move.id,
    before: {
      question_elo: move.observed.question_elo,
      elo_games: move.observed.elo_games,
      difficulty: move.observed.difficulty,
      allowed_difficulties: move.observed.allowed_difficulties,
    },
    after: {
      question_elo: move.observed.question_elo,
      elo_games: move.observed.elo_games,
      difficulty: move.next.difficulty,
      allowed_difficulties: move.next.allowed_difficulties,
    },
  };
}

/**
 * Drives the full apply: CAS every move, collect conflicts, refetch + replan
 * the conflicted rows ONCE (with `replan` re-running the same planning logic
 * against the fresh state; null = the fresh state needs no move), re-apply,
 * and report whatever is left as unresolved. `onApplied` fires once per
 * persisted row with its journal entry — the caller streams it to the JSONL
 * journal so a crash mid-apply still leaves every applied row journaled.
 */
export async function applyMovesWithCas(opts: {
  client: CasClient;
  moves: CasMove[];
  refetchRows: (ids: string[]) => Promise<RefetchedRow[]>;
  replan: (row: RefetchedRow) => CasMove | null;
  onApplied: (entry: JournalEntry) => void;
  log?: (line: string) => void;
}): Promise<CasApplyReport> {
  const log = opts.log ?? (() => undefined);
  const report: CasApplyReport = {
    applied: 0,
    errors: 0,
    driftResolved: 0,
    unresolved: [],
  };

  const conflicted: CasMove[] = [];
  for (const move of opts.moves) {
    const res = await applyCasMove(opts.client, move);
    if (res.status === 'applied') {
      report.applied += 1;
      opts.onApplied(journalEntryFor(move));
    } else if (res.status === 'conflict') {
      conflicted.push(move);
    } else {
      report.errors += 1;
      log(`[cas-error] ${move.id}: ${res.message}`);
    }
  }
  if (conflicted.length === 0) return report;

  log(
    `[cas] ${conflicted.length} conflict(s) — row(s) changed between scan and apply; refetching and replanning once`,
  );
  const fresh = await opts.refetchRows(conflicted.map((m) => m.id));
  const freshById = new Map(fresh.map((r) => [r.id, r]));
  for (const move of conflicted) {
    const row = freshById.get(move.id);
    if (!row) {
      report.unresolved.push({ move, reason: 'row not found on refetch' });
      continue;
    }
    const replanned = opts.replan(row);
    if (!replanned) {
      report.driftResolved += 1;
      log(`[cas] ${move.id}: fresh state needs no change (drift resolved it)`);
      continue;
    }
    const res = await applyCasMove(opts.client, replanned);
    if (res.status === 'applied') {
      report.applied += 1;
      opts.onApplied(journalEntryFor(replanned));
    } else if (res.status === 'conflict') {
      report.unresolved.push({
        move: replanned,
        reason: 'conflicted again on retry',
      });
    } else {
      report.errors += 1;
      report.unresolved.push({
        move: replanned,
        reason: `update error on retry: ${res.message}`,
      });
    }
  }
  return report;
}

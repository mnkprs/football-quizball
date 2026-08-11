/**
 * Unit tests for scripts/recalibrate-elo-cas.ts — the optimistic-CAS apply +
 * journal helpers behind recalibrate-question-elo-bands.ts --apply (question-
 * Elo flag prereq 3/3, PR #358 review).
 *
 * The load-bearing invariants:
 *   1. every UPDATE is conditioned on the OBSERVED (question_elo, elo_games,
 *      difficulty) — a row that moved between scan and apply must conflict,
 *      never be stamped with the stale label;
 *   2. conflicts get exactly ONE refetch + replan + retry;
 *   3. nothing un-persisted disappears silently — it is either drift-resolved
 *      (fresh state needs no move) or reported unresolved;
 *   4. the journal receives one before/after entry per APPLIED row only.
 */
import {
  applyCasMove,
  applyMovesWithCas,
  journalEntryFor,
  type CasClient,
  type CasMove,
  type JournalEntry,
  type RefetchedRow,
} from '../scripts/recalibrate-elo-cas';

type RecordedUpdate = {
  table: string;
  values: Record<string, unknown>;
  filters: Record<string, unknown>;
};

/**
 * Fake supabase builder chain: records every update + its .eq filters and
 * plays back queued results ({ data, error }) in call order. Defaults to
 * "applied" (one matched row) when the queue runs dry.
 */
function makeFakeClient(
  results: Array<{ data?: unknown[] | null; error?: { message: string } | null }> = [],
) {
  const updates: RecordedUpdate[] = [];
  const queue = [...results];
  const client: CasClient = {
    from(table: string) {
      return {
        update(values: Record<string, unknown>) {
          const call: RecordedUpdate = { table, values, filters: {} };
          const builder = {
            eq(column: string, value: unknown) {
              call.filters[column] = value;
              return builder;
            },
            select(_columns: string) {
              updates.push(call);
              const next = queue.shift() ?? { data: [{ id: call.filters.id }] };
              return Promise.resolve({
                data: next.data ?? null,
                error: next.error ?? null,
              });
            },
          };
          return builder;
        },
      };
    },
  };
  return { client, updates };
}

function makeMove(overrides: Partial<CasMove> = {}): CasMove {
  return {
    id: 'q-1',
    category: 'HISTORY',
    observed: {
      question_elo: 950,
      elo_games: 42,
      difficulty: 'EASY',
      allowed_difficulties: ['EASY'],
    },
    next: { difficulty: 'MEDIUM', allowed_difficulties: ['MEDIUM'] },
    ...overrides,
  };
}

function makeRefetched(overrides: Partial<RefetchedRow> = {}): RefetchedRow {
  return {
    id: 'q-1',
    category: 'HISTORY',
    difficulty: 'EASY',
    allowed_difficulties: ['EASY'],
    question_elo: 990,
    elo_games: 45,
    ...overrides,
  };
}

describe('applyCasMove', () => {
  it('conditions the UPDATE on id + all three observed CAS columns', async () => {
    const { client, updates } = makeFakeClient([{ data: [{ id: 'q-1' }] }]);

    const res = await applyCasMove(client, makeMove());

    expect(res.status).toBe('applied');
    expect(updates).toHaveLength(1);
    expect(updates[0].table).toBe('question_pool');
    expect(updates[0].values).toEqual({
      difficulty: 'MEDIUM',
      allowed_difficulties: ['MEDIUM'],
    });
    expect(updates[0].filters).toEqual({
      id: 'q-1',
      question_elo: 950,
      elo_games: 42,
      difficulty: 'EASY',
    });
  });

  it('reports a conflict when zero rows match (empty data)', async () => {
    const { client } = makeFakeClient([{ data: [] }]);
    expect((await applyCasMove(client, makeMove())).status).toBe('conflict');
  });

  it('reports a conflict when data is null', async () => {
    const { client } = makeFakeClient([{ data: null }]);
    expect((await applyCasMove(client, makeMove())).status).toBe('conflict');
  });

  it('reports an error (with message) on a DB failure, not a conflict', async () => {
    const { client } = makeFakeClient([{ error: { message: 'boom' } }]);
    const res = await applyCasMove(client, makeMove());
    expect(res).toEqual({ status: 'error', message: 'boom' });
  });
});

describe('journalEntryFor', () => {
  it('records observed state as before, and the write (with untouched elo columns) as after', () => {
    const entry = journalEntryFor(makeMove());
    expect(entry).toEqual({
      id: 'q-1',
      before: {
        question_elo: 950,
        elo_games: 42,
        difficulty: 'EASY',
        allowed_difficulties: ['EASY'],
      },
      after: {
        // The re-bander never touches question_elo / elo_games; the CAS
        // guarantees they were still the observed values at write time.
        question_elo: 950,
        elo_games: 42,
        difficulty: 'MEDIUM',
        allowed_difficulties: ['MEDIUM'],
      },
    });
  });
});

describe('applyMovesWithCas', () => {
  it('applies clean moves, journals each, and never refetches', async () => {
    const { client } = makeFakeClient(); // default: everything applies
    const journal: JournalEntry[] = [];
    const refetchRows = jest.fn();
    const replan = jest.fn();

    const report = await applyMovesWithCas({
      client,
      moves: [makeMove(), makeMove({ id: 'q-2' })],
      refetchRows,
      replan,
      onApplied: (e) => journal.push(e),
    });

    expect(report).toEqual({
      applied: 2,
      errors: 0,
      driftResolved: 0,
      unresolved: [],
    });
    expect(journal.map((e) => e.id)).toEqual(['q-1', 'q-2']);
    expect(refetchRows).not.toHaveBeenCalled();
    expect(replan).not.toHaveBeenCalled();
  });

  it('conflict → refetch → replan → retry applies with the FRESH observed state', async () => {
    // Pass 1 conflicts; the retry (2nd update) succeeds.
    const { client, updates } = makeFakeClient([
      { data: [] },
      { data: [{ id: 'q-1' }] },
    ]);
    const journal: JournalEntry[] = [];
    const fresh = makeRefetched({ question_elo: 990, elo_games: 45 });
    const replanned = makeMove({
      observed: {
        question_elo: 990,
        elo_games: 45,
        difficulty: 'EASY',
        allowed_difficulties: ['EASY'],
      },
    });
    const refetchRows = jest.fn().mockResolvedValue([fresh]);
    const replan = jest.fn().mockReturnValue(replanned);

    const report = await applyMovesWithCas({
      client,
      moves: [makeMove()],
      refetchRows,
      replan,
      onApplied: (e) => journal.push(e),
    });

    expect(refetchRows).toHaveBeenCalledWith(['q-1']);
    expect(replan).toHaveBeenCalledWith(fresh);
    expect(report.applied).toBe(1);
    expect(report.unresolved).toEqual([]);
    // The retry UPDATE must be conditioned on the FRESH observation, not the
    // stale one — otherwise the retry can never succeed.
    expect(updates[1].filters).toEqual({
      id: 'q-1',
      question_elo: 990,
      elo_games: 45,
      difficulty: 'EASY',
    });
    // Journal reflects the state actually CASed against.
    expect(journal).toHaveLength(1);
    expect(journal[0].before.question_elo).toBe(990);
  });

  it('counts a conflict whose fresh state plans no move as drift-resolved (nothing written, nothing journaled)', async () => {
    const { client, updates } = makeFakeClient([{ data: [] }]);
    const journal: JournalEntry[] = [];

    const report = await applyMovesWithCas({
      client,
      moves: [makeMove()],
      refetchRows: jest.fn().mockResolvedValue([makeRefetched()]),
      replan: jest.fn().mockReturnValue(null),
      onApplied: (e) => journal.push(e),
    });

    expect(report).toEqual({
      applied: 0,
      errors: 0,
      driftResolved: 1,
      unresolved: [],
    });
    expect(journal).toEqual([]);
    expect(updates).toHaveLength(1); // only the conflicting first attempt
  });

  it('retries a conflict exactly ONCE — a second conflict lands in unresolved, not another retry', async () => {
    const { client, updates } = makeFakeClient([{ data: [] }, { data: [] }]);
    const replanned = makeMove();

    const report = await applyMovesWithCas({
      client,
      moves: [makeMove()],
      refetchRows: jest.fn().mockResolvedValue([makeRefetched()]),
      replan: jest.fn().mockReturnValue(replanned),
      onApplied: jest.fn(),
    });

    expect(updates).toHaveLength(2); // never a third attempt
    expect(report.applied).toBe(0);
    expect(report.unresolved).toEqual([
      { move: replanned, reason: 'conflicted again on retry' },
    ]);
  });

  it('reports a conflicted row that vanished before the refetch as unresolved', async () => {
    const { client } = makeFakeClient([{ data: [] }]);
    const move = makeMove();

    const report = await applyMovesWithCas({
      client,
      moves: [move],
      refetchRows: jest.fn().mockResolvedValue([]),
      replan: jest.fn(),
      onApplied: jest.fn(),
    });

    expect(report.unresolved).toEqual([
      { move, reason: 'row not found on refetch' },
    ]);
  });

  it('counts first-pass DB errors as errors without retrying them as conflicts', async () => {
    const { client, updates } = makeFakeClient([
      { error: { message: 'boom' } },
      { data: [{ id: 'q-2' }] },
    ]);
    const refetchRows = jest.fn();
    const log: string[] = [];

    const report = await applyMovesWithCas({
      client,
      moves: [makeMove(), makeMove({ id: 'q-2' })],
      refetchRows,
      replan: jest.fn(),
      onApplied: jest.fn(),
      log: (line) => log.push(line),
    });

    expect(report.applied).toBe(1);
    expect(report.errors).toBe(1);
    expect(report.unresolved).toEqual([]);
    expect(refetchRows).not.toHaveBeenCalled(); // errors are not conflicts
    expect(updates).toHaveLength(2);
    expect(log.some((l) => l.includes('boom'))).toBe(true);
  });

  it('handles a mixed batch: applied + drift-resolved + unresolved in one report', async () => {
    const { client } = makeFakeClient([
      { data: [{ id: 'q-ok' }] }, // q-ok applies clean
      { data: [] }, // q-drift conflicts
      { data: [] }, // q-stuck conflicts
      { data: [] }, // q-stuck retry conflicts again
    ]);
    const journal: JournalEntry[] = [];
    const stuckRetry = makeMove({ id: 'q-stuck' });

    const report = await applyMovesWithCas({
      client,
      moves: [
        makeMove({ id: 'q-ok' }),
        makeMove({ id: 'q-drift' }),
        makeMove({ id: 'q-stuck' }),
      ],
      refetchRows: jest
        .fn()
        .mockResolvedValue([
          makeRefetched({ id: 'q-drift' }),
          makeRefetched({ id: 'q-stuck' }),
        ]),
      replan: jest.fn((row: RefetchedRow) =>
        row.id === 'q-drift' ? null : stuckRetry,
      ),
      onApplied: (e) => journal.push(e),
    });

    expect(report.applied).toBe(1);
    expect(report.driftResolved).toBe(1);
    expect(report.unresolved).toHaveLength(1);
    expect(report.unresolved[0].move.id).toBe('q-stuck');
    expect(journal.map((e) => e.id)).toEqual(['q-ok']);
  });
});

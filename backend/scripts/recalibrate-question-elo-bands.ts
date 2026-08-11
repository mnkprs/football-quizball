#!/usr/bin/env npx ts-node
/**
 * Re-bands question_pool rows whose LEARNED question_elo contradicts their
 * static `difficulty` label — the write-back half of the difficulty feedback
 * loop.
 *
 * Why: `difficulty` / `allowed_difficulties` are frozen predictions made at
 * generation time (LLM factors → raw score → band). `question_elo` is measured
 * from real answers: every rated solo/duel answer nudges it through the
 * `update_question_elo` RPC (20260625000000_question_elo_loop.sql), K decaying
 * 32 → 16 → 8 with elo_games. Nothing reads that measurement back into the
 * serving label, so a question the LLM called EASY that players get wrong 70%
 * of the time keeps being served in EASY board slots forever. This script maps
 * the measurement back onto the label.
 *
 * Per row (elo_games >= MATURE_ELO_GAMES, question_elo NOT NULL):
 *   1. Target band = EloService.getDifficultyForElo(question_elo) — the band
 *      boundaries live there, not here.
 *   2. Hysteresis: the elo must be at least HYSTERESIS past the boundary it
 *      crossed, so questions parked on a boundary don't flip every run. A row
 *      held here keeps its CURRENT label.
 *   3. allowed_difficulties = [the label the row ends up with] + the adjacent
 *      band the elo leans toward within ADJACENCY_MARGIN of that boundary
 *      (elo-space mirror of the raw-score BOUNDARY_TOLERANCE semantics in
 *      difficulty-scorer.service). Recomputed for EVERY eligible row, not only
 *      re-banded ones: draw_questions matches `p_difficulty = ANY(allowed_
 *      difficulties)`, so an adjacency left over from an older elo keeps serving
 *      a drifted question into the wrong slot — the exact failure this script
 *      exists to fix. Derived from the FINAL label, so it can never contradict
 *      a hysteresis hold.
 *
 * Skipped, with per-reason counts — the gate itself is isEloRecalibratable in
 * questions/config/question-elo.config.ts (shared with MigratePoolDifficulty-
 * Service and report-difficulty-calibration.ts, which must agree on exactly
 * which rows this script owns); the reasons it distinguishes are LOGO_QUIZ (an
 * unrelated composite free-pool gate lives in question_elo there), NEWS/MAYHEM
 * (not band-served) and the CATEGORY_FIXED_DIFFICULTY categories (difficulty
 * baked into board slots).
 *
 * Apply-safety (question-Elo flag prereq 3/3, PR #358 review): question_elo /
 * elo_games are LIVE columns once the loop flag is on, so every --apply UPDATE
 * is an optimistic CAS conditioned on the observed (question_elo, elo_games,
 * difficulty) — a row that moved between scan and apply conflicts instead of
 * being stamped with a stale label. Conflicts are refetched + replanned once;
 * whatever still conflicts is reported loudly and exits non-zero. Every
 * applied row is journaled (before/after) to a timestamped JSONL next to this
 * script — the rollback trail; path printed at the end. CAS + journal
 * mechanics live in ./recalibrate-elo-cas.ts (unit-tested).
 *
 * Usage:
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts            # dry-run
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --verbose
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --apply
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --category=HISTORY --apply
 */
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { CalibrationStandaloneModule } from './calibration-standalone.module';
import { SupabaseService } from '../src/supabase/supabase.service';
import { EloService } from '../src/solo/elo.service';
import {
  MATURE_ELO_GAMES,
  eloRecalibrationExclusion,
  type EloRecalibrationExclusion,
} from '../src/questions/config';
import type { Difficulty } from '../src/questions/question.types';
import {
  applyMovesWithCas,
  type CasClient,
  type CasMove,
  type RefetchedRow,
} from './recalibrate-elo-cas';

const PAGE_SIZE = 1000;
/** Chunk size for the conflict-retry refetch (`.in('id', …)` batches). */
const REFETCH_CHUNK = 100;

/** Elo past the crossed boundary before a re-band fires (anti-churn). */
const HYSTERESIS = 50;
/** Elo distance from a boundary at which the neighbouring band stays servable. */
const ADJACENCY_MARGIN = 100;

const BAND_ORDER: Difficulty[] = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];
/** BAND_BOUNDARIES[i] separates BAND_ORDER[i] from BAND_ORDER[i + 1]. Must stay
 *  in sync with EloService.getDifficultyForElo, which owns the mapping. */
const BAND_BOUNDARIES = [900, 1300, 1800];

/** Operator-facing wording per shared exclusion reason. Total, so a new reason
 *  in the config cannot ship without a label here. */
const SKIP_LABELS: Record<EloRecalibrationExclusion, string> = {
  GATE: 'LOGO_QUIZ (composite free-pool gate)',
  UNRATED: 'NEWS/MAYHEM (not band-served)',
  FIXED_DIFFICULTY: 'fixed difficulty (board slot)',
};
const SKIP_BAD_LABEL = 'unrecognised difficulty label';

type PoolRow = {
  id: string;
  category: string;
  difficulty: Difficulty;
  allowed_difficulties: Difficulty[] | null;
  question_elo: number | null;
  elo_games: number;
};

type Move = {
  id: string;
  category: string;
  from: Difficulty;
  /** Equal to `from` on an adjacency-only refresh — the label is retained. */
  to: Difficulty;
  allowed: Difficulty[];
  /** Stored allowed_difficulties as observed (raw, may be null) — journal `before`. */
  allowedBefore: Difficulty[] | null;
  elo: number;
  games: number;
  adjacencyOnly: boolean;
};

/**
 * Per-row decision, shared verbatim by the scan loop and the conflict-retry
 * replan so a retried row can never be judged by different rules than the
 * scan that planned it.
 */
type RowPlan =
  | { kind: 'skip'; reason: string }
  | { kind: 'unchanged'; held: boolean; target: Difficulty }
  | {
      kind: 'move';
      held: boolean;
      rebands: boolean;
      bandsCrossed: number;
      target: Difficulty;
      storedAllowed: Difficulty[];
      move: Move;
    };

function evaluateRow(row: PoolRow, elo: EloService): RowPlan {
  const exclusion = eloRecalibrationExclusion(row.category);
  if (exclusion) return { kind: 'skip', reason: SKIP_LABELS[exclusion] };

  const fromIdx = bandIndex(row.difficulty);
  if (fromIdx < 0) return { kind: 'skip', reason: SKIP_BAD_LABEL };

  const questionElo = row.question_elo as number;
  const target = elo.getDifficultyForElo(questionElo);
  const toIdx = bandIndex(target);

  const held =
    toIdx !== fromIdx && !clearsHysteresis(questionElo, fromIdx, toIdx);

  // The label is settled first and the adjacency derived from it, so a held
  // or already-correct row can never be handed an allowed set that drops the
  // label it keeps.
  const rebands = toIdx !== fromIdx && !held;
  const label = rebands ? target : row.difficulty;
  const allowed = allowedForElo(label, questionElo);
  const storedAllowed = row.allowed_difficulties ?? [row.difficulty];

  if (!rebands && sameSet(storedAllowed, allowed)) {
    return { kind: 'unchanged', held, target };
  }

  return {
    kind: 'move',
    held,
    rebands,
    bandsCrossed: Math.abs(toIdx - fromIdx),
    target,
    storedAllowed,
    move: {
      id: row.id,
      category: row.category,
      from: row.difficulty,
      to: label,
      allowed,
      allowedBefore: row.allowed_difficulties,
      elo: questionElo,
      games: row.elo_games,
      adjacencyOnly: !rebands,
    },
  };
}

/** Planned Move → the CAS shape: observed state is the condition, next the write. */
function toCasMove(move: Move): CasMove {
  return {
    id: move.id,
    category: move.category,
    observed: {
      question_elo: move.elo,
      elo_games: move.games,
      difficulty: move.from,
      allowed_difficulties: move.allowedBefore,
    },
    next: { difficulty: move.to, allowed_difficulties: move.allowed },
  };
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function getArgValue(name: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(`${name}=`));
  return found?.split('=').slice(1).join('=');
}

function bandIndex(difficulty: string): number {
  return BAND_ORDER.indexOf(difficulty as Difficulty);
}

/**
 * The elo must clear the boundary between the CURRENT and the TARGET band by
 * HYSTERESIS. For multi-band jumps that is the boundary adjacent to the current
 * band in the direction of travel, so a runaway elo still only needs to clear
 * the first boundary it crossed.
 */
function clearsHysteresis(elo: number, fromIdx: number, toIdx: number): boolean {
  if (toIdx > fromIdx) return elo >= BAND_BOUNDARIES[fromIdx] + HYSTERESIS;
  return elo <= BAND_BOUNDARIES[fromIdx - 1] - HYSTERESIS;
}

/**
 * [label] plus the one neighbour the elo leans toward. Band widths (400/500)
 * exceed 2 * ADJACENCY_MARGIN, so at most one neighbour can ever qualify — also
 * when `label` is a hysteresis-retained label rather than the elo's own band,
 * since a hold only survives within HYSTERESIS of the boundary. EASY has no
 * easier neighbour, EXPERT no harder one. The label itself is always included,
 * so the row stays servable in the slot it is labelled for.
 */
function allowedForElo(target: Difficulty, elo: number): Difficulty[] {
  const idx = bandIndex(target);
  const allowed: Difficulty[] = [target];
  if (idx > 0 && elo < BAND_BOUNDARIES[idx - 1] + ADJACENCY_MARGIN) {
    allowed.unshift(BAND_ORDER[idx - 1]);
  }
  if (idx < BAND_BOUNDARIES.length && elo >= BAND_BOUNDARIES[idx] - ADJACENCY_MARGIN) {
    allowed.push(BAND_ORDER[idx + 1]);
  }
  return allowed;
}

/** Order-insensitive comparison — column order is not a meaningful difference. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((v) => set.has(v));
}

async function main() {
  const apply = hasFlag('--apply');
  const verbose = hasFlag('--verbose');
  const categoryFilter = getArgValue('--category')?.toUpperCase();

  // CalibrationStandaloneModule, NOT AppModule: the full app context starts
  // schedulers and pregeneration — a recalibration pass must not run crons.
  const app = await NestFactory.createApplicationContext(
    CalibrationStandaloneModule,
    { logger: false },
  );
  const supabase = app.get(SupabaseService);
  const elo = new EloService();

  let lastId: string | null = null;
  let total = 0;
  let unchangedCount = 0;
  let heldCount = 0;
  let heldRefreshed = 0;
  let adjacencyCount = 0;
  let rebandCount = 0;
  let jumpCount = 0;
  const skipCounts = new Map<string, number>();
  const transitions = new Map<string, number>();
  const moves: Move[] = [];

  console.log(
    `[recalibrate-elo-bands] mode=${apply ? 'APPLY' : 'DRY-RUN'} category=${categoryFilter ?? 'ALL'} ` +
      `min_games=${MATURE_ELO_GAMES} hysteresis=${HYSTERESIS} adjacency=${ADJACENCY_MARGIN}`,
  );

  while (true) {
    // Keyset, not offset: live play mutates this filter set (every rated answer
    // pushes a question across the elo_games cut), and an offset window silently
    // drops one row per row that lands behind the cursor mid-scan.
    let query = supabase.client
      .from('question_pool')
      .select('id, category, difficulty, allowed_difficulties, question_elo, elo_games')
      .gte('elo_games', MATURE_ELO_GAMES)
      .not('question_elo', 'is', null)
      .order('id', { ascending: true })
      .limit(PAGE_SIZE);
    if (categoryFilter) query = query.eq('category', categoryFilter);
    if (lastId !== null) query = query.gt('id', lastId);
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as PoolRow[];
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    for (const row of rows) {
      total += 1;

      const plan = evaluateRow(row, elo);
      if (plan.kind === 'skip') {
        skipCounts.set(plan.reason, (skipCounts.get(plan.reason) ?? 0) + 1);
        continue;
      }

      if (plan.held) {
        heldCount += 1;
        if (verbose) {
          console.log(
            `[hold] ${row.id.slice(0, 8)} ${row.category}/${row.difficulty} → ${plan.target} ` +
              `elo=${row.question_elo} games=${row.elo_games} (within ${HYSTERESIS} of boundary)`,
          );
        }
      }

      if (plan.kind === 'unchanged') {
        unchangedCount += 1;
        continue;
      }

      const { move } = plan;
      if (plan.rebands) {
        rebandCount += 1;
        if (plan.bandsCrossed >= 2) jumpCount += 1;
        const key = `${move.from}→${plan.target}`;
        transitions.set(key, (transitions.get(key) ?? 0) + 1);
      } else {
        adjacencyCount += 1;
        if (plan.held) heldRefreshed += 1;
      }

      moves.push(move);

      const tag = !plan.rebands
        ? '[adjacency]'
        : plan.bandsCrossed >= 2
          ? `[JUMP ${plan.bandsCrossed} BANDS]`
          : '[move]';
      console.log(
        `${tag} ${move.id.slice(0, 8)} ${move.category} ${move.from}${plan.rebands ? ` → ${plan.target}` : ''} ` +
          `elo=${move.elo} games=${move.games} allowed=[${plan.storedAllowed.join(',')}] → [${move.allowed.join(',')}]`,
      );
    }

    if (rows.length < PAGE_SIZE) break;
  }

  let appliedCount = 0;
  let failedCount = 0;
  let driftResolvedCount = 0;
  let unresolved: Array<{ move: CasMove; reason: string }> = [];
  let journalPath: string | null = null;

  if (apply && moves.length > 0) {
    // Rollback trail: one JSONL line per row AS it is applied (append, not
    // buffered — a crash mid-apply still leaves every persisted row
    // journaled), written next to this script, path printed in the summary.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    journalPath = path.join(
      __dirname,
      `recalibrate-elo-bands.journal.${stamp}.jsonl`,
    );
    fs.writeFileSync(journalPath, '');

    console.log('');
    console.log(
      `[apply] ${moves.length} row(s) — per-row optimistic CAS on observed (question_elo, elo_games, difficulty)`,
    );

    const report = await applyMovesWithCas({
      client: supabase.client as unknown as CasClient,
      moves: moves.map(toCasMove),
      refetchRows: async (ids) => {
        const out: RefetchedRow[] = [];
        for (let i = 0; i < ids.length; i += REFETCH_CHUNK) {
          const { data, error } = await supabase.client
            .from('question_pool')
            .select(
              'id, category, difficulty, allowed_difficulties, question_elo, elo_games',
            )
            .in('id', ids.slice(i, i + REFETCH_CHUNK));
          if (error) throw error;
          out.push(...((data ?? []) as RefetchedRow[]));
        }
        return out;
      },
      replan: (row) => {
        // Same eligibility gate as the scan query, then the same shared
        // per-row rules. A conflicted row whose fresh state no longer plans
        // a move was fixed (or held) by the very drift that conflicted it.
        if (row.question_elo == null || row.elo_games < MATURE_ELO_GAMES) {
          return null;
        }
        const plan = evaluateRow(row as PoolRow, elo);
        return plan.kind === 'move' ? toCasMove(plan.move) : null;
      },
      onApplied: (entry) => {
        fs.appendFileSync(journalPath as string, JSON.stringify(entry) + '\n');
      },
      log: (line) => console.log(line),
    });

    appliedCount = report.applied;
    failedCount = report.errors;
    driftResolvedCount = report.driftResolved;
    unresolved = report.unresolved;
  }

  console.log('');
  console.log(`[recalibrate-elo-bands] summary:`);
  console.log(`  examined=${total} (elo_games >= ${MATURE_ELO_GAMES}, question_elo not null)`);
  console.log(`  unchanged (band + adjacency already current)=${unchangedCount}`);
  console.log(`  re-banded=${rebandCount}${jumpCount > 0 ? ` (${jumpCount} multi-band jumps)` : ''}`);
  console.log(`  adjacency-only=${adjacencyCount} (label kept, allowed_difficulties refreshed)`);
  // Holds cut across the three buckets above: the label was kept, the adjacency
  // may still have moved.
  console.log(
    `  held by hysteresis=${heldCount} (${heldRefreshed} of them also needed an adjacency refresh)`,
  );

  if (skipCounts.size > 0) {
    console.log(`  skipped:`);
    for (const [reason, count] of skipCounts) console.log(`    ${reason}=${count}`);
  }

  if (transitions.size > 0) {
    console.log(`  transitions:`);
    for (const [key, count] of [...transitions].sort((a, b) => b[1] - a[1])) {
      console.log(`    ${key}=${count}`);
    }
  }

  if (apply) {
    console.log(
      `  applied=${appliedCount} errors=${failedCount} ` +
        `conflict-drift-resolved=${driftResolvedCount} unresolved-conflicts=${unresolved.length}`,
    );
    if (journalPath) {
      console.log(`  journal (before/after per applied row): ${journalPath}`);
    }
  } else if (moves.length > 0) {
    console.log(`  re-run with --apply to persist.`);
  }

  // Anything not persisted is an operator problem, not a footnote: name every
  // row and exit non-zero so a wrapping pipeline cannot read this run as clean.
  if (apply && (unresolved.length > 0 || failedCount > 0)) {
    console.error('');
    console.error(
      `[recalibrate-elo-bands] ATTENTION: ${unresolved.length + failedCount} planned update(s) were NOT persisted.`,
    );
    if (failedCount > 0) {
      console.error(
        `  ${failedCount} update error(s) — see [cas-error] lines above.`,
      );
    }
    for (const { move, reason } of unresolved) {
      console.error(
        `  UNRESOLVED ${move.id} ${move.category} ${move.observed.difficulty} → ${move.next.difficulty} (${reason})`,
      );
    }
    console.error('  Re-run the script to retry these rows.');
    process.exitCode = 1;
  }

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

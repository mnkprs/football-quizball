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
 * Usage:
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts            # dry-run
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --verbose
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --apply
 *   npx ts-node backend/scripts/recalibrate-question-elo-bands.ts --category=HISTORY --apply
 */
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

const PAGE_SIZE = 1000;
const UPDATE_CHUNK = 100;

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
  elo: number;
  games: number;
  adjacencyOnly: boolean;
};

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

      const exclusion = eloRecalibrationExclusion(row.category);
      if (exclusion) {
        const label = SKIP_LABELS[exclusion];
        skipCounts.set(label, (skipCounts.get(label) ?? 0) + 1);
        continue;
      }

      const fromIdx = bandIndex(row.difficulty);
      if (fromIdx < 0) {
        skipCounts.set(SKIP_BAD_LABEL, (skipCounts.get(SKIP_BAD_LABEL) ?? 0) + 1);
        continue;
      }

      const questionElo = row.question_elo as number;
      const target = elo.getDifficultyForElo(questionElo);
      const toIdx = bandIndex(target);

      const held = toIdx !== fromIdx && !clearsHysteresis(questionElo, fromIdx, toIdx);
      if (held) {
        heldCount += 1;
        if (verbose) {
          console.log(
            `[hold] ${row.id.slice(0, 8)} ${row.category}/${row.difficulty} → ${target} ` +
              `elo=${questionElo} games=${row.elo_games} (within ${HYSTERESIS} of boundary)`,
          );
        }
      }

      // The label is settled first and the adjacency derived from it, so a held
      // or already-correct row can never be handed an allowed set that drops the
      // label it keeps.
      const rebands = toIdx !== fromIdx && !held;
      const label = rebands ? target : row.difficulty;
      const allowed = allowedForElo(label, questionElo);
      const storedAllowed = row.allowed_difficulties ?? [row.difficulty];

      if (!rebands && sameSet(storedAllowed, allowed)) {
        unchangedCount += 1;
        continue;
      }

      const bandsCrossed = Math.abs(toIdx - fromIdx);
      if (rebands) {
        rebandCount += 1;
        if (bandsCrossed >= 2) jumpCount += 1;
        const key = `${row.difficulty}→${target}`;
        transitions.set(key, (transitions.get(key) ?? 0) + 1);
      } else {
        adjacencyCount += 1;
        if (held) heldRefreshed += 1;
      }

      moves.push({
        id: row.id,
        category: row.category,
        from: row.difficulty,
        to: label,
        allowed,
        elo: questionElo,
        games: row.elo_games,
        adjacencyOnly: !rebands,
      });

      const tag = !rebands
        ? '[adjacency]'
        : bandsCrossed >= 2
          ? `[JUMP ${bandsCrossed} BANDS]`
          : '[move]';
      console.log(
        `${tag} ${row.id.slice(0, 8)} ${row.category} ${row.difficulty}${rebands ? ` → ${target}` : ''} ` +
          `elo=${questionElo} games=${row.elo_games} allowed=[${storedAllowed.join(',')}] → [${allowed.join(',')}]`,
      );
    }

    if (rows.length < PAGE_SIZE) break;
  }

  let appliedCount = 0;
  let failedCount = 0;

  if (apply && moves.length > 0) {
    // Grouped by identical target state so each batch is a single UPDATE.
    const groups = new Map<string, Move[]>();
    for (const move of moves) {
      const key = `${move.to}|${move.allowed.join(',')}`;
      const bucket = groups.get(key);
      if (bucket) bucket.push(move);
      else groups.set(key, [move]);
    }

    console.log('');
    for (const [key, group] of groups) {
      const [difficulty, allowedCsv] = key.split('|');
      const allowed = allowedCsv.split(',');
      console.log(`[apply] ${difficulty} allowed=[${allowedCsv}] rows=${group.length}`);
      for (let i = 0; i < group.length; i += UPDATE_CHUNK) {
        const ids = group.slice(i, i + UPDATE_CHUNK).map((m) => m.id);
        const { error: updateError } = await supabase.client
          .from('question_pool')
          .update({ difficulty, allowed_difficulties: allowed })
          .in('id', ids);
        if (updateError) {
          console.error(`  chunk ${i}-${i + ids.length - 1} failed: ${updateError.message}`);
          failedCount += ids.length;
          continue;
        }
        appliedCount += ids.length;
      }
    }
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
    console.log(`  applied=${appliedCount} failed=${failedCount}`);
  } else if (moves.length > 0) {
    console.log(`  re-run with --apply to persist.`);
  }

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env npx ts-node
/* eslint-disable no-undef */
/**
 * Concurrency harness for draw_board (scaling plan W0.2).
 *
 * Fires N parallel rpc('draw_board') calls — the exact call the backend makes
 * in question-draw.service.ts:drawBoardFromDb — and verifies the locking
 * contract that 20260808010000_draw_board_skip_locked_fallback.sql must keep:
 *
 *   - no pool question id appears on two boards (rows are locked before being
 *     returned and marked used=true in the same transaction). NEWS rows are
 *     exempt: draw_board reads news_questions without locking or a used flag,
 *     so the same news item legitimately appears on many boards.
 *   - no id appears twice on one board (20260408000001 sequential dedup).
 *
 * Also reports per-board slot-fill counts against the 14-slot plan and
 * p50/p95 latency, so the same run doubles as the before/after measurement
 * for the SKIP LOCKED convoy fix: run it on the blocking definition first,
 * apply the migration, run again — overlap must stay zero and p95 must drop.
 *
 * CONSUMES POOL CONTENT: every call marks ~18 questions used=true (and sweeps
 * used=false back when a slot drains). Run against a Supabase branch or
 * staging, never production.
 *
 * Run: npx ts-node scripts/verify-draw-board-concurrency.ts [--n 50]   (from backend/)
 * CI:  add --skip-if-unconfigured so the job no-ops when secrets are absent.
 */
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const DEFAULT_N = 20;

/** Mirror of the slot plan in 20260808010000 — used only for fill reporting. */
const SLOT_PLAN: ReadonlyArray<readonly [string, string, number]> = [
  ['HISTORY', 'EASY', 1],
  ['HISTORY', 'MEDIUM', 1],
  ['HISTORY', 'HARD', 1],
  ['PLAYER_ID', 'MEDIUM', 2],
  ['HIGHER_OR_LOWER', 'MEDIUM', 2],
  ['GUESS_SCORE', 'EASY', 1],
  ['GUESS_SCORE', 'MEDIUM', 1],
  ['GUESS_SCORE', 'HARD', 1],
  ['TOP_5', 'HARD', 2],
  ['GEOGRAPHY', 'EASY', 1],
  ['GEOGRAPHY', 'MEDIUM', 1],
  ['GEOGRAPHY', 'HARD', 1],
  ['LOGO_QUIZ', 'EASY', 2],
  ['LOGO_QUIZ', 'HARD', 1],
];
const POOL_SLOTS = SLOT_PLAN.reduce((sum, [, , cnt]) => sum + cnt, 0);

interface DrawBoardRow {
  id: string;
  category: string;
  difficulty: string;
}

interface BoardResult {
  index: number;
  ms: number;
  rows: DrawBoardRow[];
  error?: string;
}

function intFlag(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || i + 1 >= process.argv.length) return fallback;
  const parsed = Number.parseInt(process.argv[i + 1], 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    console.error(`FAIL: --${name} must be a positive integer.`);
    process.exit(1);
  }
  return parsed;
}

/** Nearest-rank percentile over an already-sorted ascending array. */
function percentile(sortedMs: number[], p: number): number {
  const rank = Math.ceil((p / 100) * sortedMs.length);
  return sortedMs[Math.max(0, Math.min(sortedMs.length - 1, rank - 1))];
}

async function main() {
  const skipIfUnconfigured = process.argv.includes('--skip-if-unconfigured');
  const n = intFlag('n', DEFAULT_N);
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    if (skipIfUnconfigured) {
      console.log(
        'SKIP: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — cannot exercise draw_board.',
      );
      return;
    }
    console.error(
      'FAIL: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (backend/.env or environment).',
    );
    console.error(
      '      Point them at a BRANCH or STAGING database — this script consumes pool questions.',
    );
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });

  console.log(`Firing ${n} parallel draw_board calls...`);
  const boards: BoardResult[] = await Promise.all(
    Array.from({ length: n }, async (_, index) => {
      const started = Date.now();
      // Same params as drawBoardFromDb: p_user_ids left to its NULL default.
      const { data, error } = await supabase.rpc('draw_board', {
        p_exclude_ids: null,
      });
      const ms = Date.now() - started;
      if (error) return { index, ms, rows: [], error: error.message };
      return { index, ms, rows: (data ?? []) as DrawBoardRow[] };
    }),
  );

  let failed = false;

  const errored = boards.filter((b) => b.error);
  if (errored.length > 0) {
    failed = true;
    console.error(`\nFAIL: ${errored.length}/${n} calls errored:`);
    for (const b of errored) console.error(`  · board #${b.index}: ${b.error}`);
  }

  // Overlap check: a pool id on two boards means a draw returned a row it did
  // not hold locked. Within-board duplicates would mean the sequential dedup
  // (_drawn_ids exclusion) regressed.
  const seenOn = new Map<string, number[]>();
  for (const b of boards) {
    const withinBoard = new Set<string>();
    for (const row of b.rows) {
      if (row.category === 'NEWS') continue;
      if (withinBoard.has(row.id)) {
        failed = true;
        console.error(
          `FAIL: board #${b.index} contains question ${row.id} twice.`,
        );
      }
      withinBoard.add(row.id);
      const holders = seenOn.get(row.id) ?? [];
      holders.push(b.index);
      seenOn.set(row.id, holders);
    }
  }
  const overlaps = [...seenOn.entries()].filter(([, ids]) => ids.length > 1);
  if (overlaps.length > 0) {
    failed = true;
    console.error(
      `\nFAIL: ${overlaps.length} question(s) appeared on more than one board:`,
    );
    for (const [qid, ids] of overlaps) {
      console.error(`  · ${qid} on boards ${ids.join(', ')}`);
    }
  }

  console.log(`\nPer-board fill (expected ${POOL_SLOTS} pool rows + up to 2 NEWS):`);
  for (const b of boards) {
    if (b.error) continue;
    const news = b.rows.filter((r) => r.category === 'NEWS').length;
    const pool = b.rows.length - news;
    const bySlot = new Map<string, number>();
    for (const row of b.rows) {
      const slot = `${row.category}/${row.difficulty}`;
      bySlot.set(slot, (bySlot.get(slot) ?? 0) + 1);
    }
    const short = SLOT_PLAN.filter(
      ([cat, diff, cnt]) => (bySlot.get(`${cat}/${diff}`) ?? 0) < cnt,
    ).map(
      ([cat, diff, cnt]) =>
        `${cat}/${diff} ${bySlot.get(`${cat}/${diff}`) ?? 0}/${cnt}`,
    );
    console.log(
      `  · board #${String(b.index).padStart(2)}: ${pool} pool + ${news} news in ${b.ms} ms` +
        (short.length > 0 ? `  SHORT → ${short.join(', ')}` : ''),
    );
  }

  const sortedMs = boards.map((b) => b.ms).sort((a, b) => a - b);
  console.log(
    `\nLatency: p50 ${percentile(sortedMs, 50)} ms · p95 ${percentile(sortedMs, 95)} ms · ` +
      `min ${sortedMs[0]} ms · max ${sortedMs[sortedMs.length - 1]} ms`,
  );

  const distinct = seenOn.size;
  console.log(`Distinct pool questions drawn: ${distinct}`);

  if (failed) process.exit(1);
  console.log('\nOK: no question appeared on two boards.');
}

main().catch((err) => {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

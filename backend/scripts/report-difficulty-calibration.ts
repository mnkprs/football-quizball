#!/usr/bin/env npx ts-node
/**
 * READ-ONLY calibration report: do the `difficulty` labels match how questions
 * actually play? Never writes — there is no --apply.
 *
 * Three independent views of the same question:
 *   A. question_pool counters — global solve rates per difficulty, per
 *      difficulty x category, per difficulty x era. All player bands are mixed
 *      together here, so a label can look "too easy" purely because strong
 *      players drew it.
 *   B. elo_history — the same solve rates sliced by the ANSWERER's band
 *      (elo_before -> EloService.getDifficultyForElo). The in-band diagonal
 *      (EASY questions answered by EASY-band players, ...) is the calibration
 *      verdict; the off-diagonal cells are context. Assisted answers
 *      (power_used) are excluded — a 50/50 solve is not difficulty evidence.
 *   C. question_elo drift — how far the learned per-question Elo has moved
 *      outside its label's band. Only meaningful once ENABLE_QUESTION_ELO_LOOP
 *      has been on long enough to accumulate elo_games. The drift table is the
 *      re-banding queue, so it counts only the categories
 *      scripts/recalibrate-question-elo-bands.ts can actually move
 *      (isEloRecalibratable — the shared gate); mature rows in the categories it
 *      skips get their own informational line and never inflate the queue.
 *
 * LOGO_QUIZ: `question_elo` is an unrelated composite gate for that category
 * (the Elo loop never writes it) and its difficulty labels sit on a different
 * scale — excluded from section C always, and from section B unless
 * --include-logo.
 *
 * Usage:
 *   npx ts-node backend/scripts/report-difficulty-calibration.ts
 *   npx ts-node backend/scripts/report-difficulty-calibration.ts --days=30
 *   npx ts-node backend/scripts/report-difficulty-calibration.ts --days=180 --max-rows=500000
 *   npx ts-node backend/scripts/report-difficulty-calibration.ts --include-logo
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';
import { EloService } from '../src/solo/elo.service';
import {
  MATURE_ELO_GAMES,
  ELO_GATE_CATEGORY,
  isEloRecalibratable,
} from '../src/questions/config';
import { Difficulty } from '../src/common/interfaces/question.interface';

const PAGE_SIZE = 1000;
const ID_CHUNK = 200;
const MIN_YEAR = 1900;
const MAX_YEAR = new Date().getFullYear() + 1;

/** Composite map-key separator. No category, era bucket or band contains it. */
const SEP = '|';

const DIFFICULTIES: Difficulty[] = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];
const DIFFICULTY_SET = new Set<string>(DIFFICULTIES);

/**
 * Product spec (decided 2026-08-06): the solve rate each label should hit.
 *
 * ⚠️ These do NOT agree with the rating system, and the rating system currently
 * wins. DIFFICULTY_ELO (solo.types.ts) is EASY 700 / MEDIUM 1100 / HARD 1550 —
 * the exact midpoints of the player bands in EloService.getDifficultyForElo
 * (<900 / <1300 / <1800). A mid-band player therefore has an expected score of
 * exactly 0.50, and Elo drives every player toward the rating where observed
 * equals expected, so in-band solve rates self-equilibrate to ~50% for EVERY
 * band no matter how the questions are written. Section B measures that
 * equilibrium, not the questions.
 *
 * Making these targets reachable means moving DIFFICULTY_ELO to the question
 * rating that yields the target for a mid-band player:
 *   Q = P + 400 * log10((1 - target) / target)
 *   EASY   P=700  target 0.86 → 385   (from 700)
 *   MEDIUM P=1100 target 0.65 → 992   (from 1100)
 *   HARD   P=1550 target 0.45 → 1585  (from 1550)
 * That is a player-visible change: DIFFICULTY_ELO is the fallback question Elo
 * in EloService.calculate, so it sets how much rating an answer wins or loses.
 * Until it is made, expect Section B to sit near 50% and read any delta_pp
 * there as "distance from the rating system's equilibrium", not as a defect in
 * the question set. Section A (unbanded) is unaffected by this and can be read
 * against these targets directly.
 *
 * EXPERT is unserved: NORMAL_DIFFICULTIES stops at HARD and the pool holds no
 * EXPERT rows, so its target is retained only for when that changes.
 */
const TARGET_SOLVE_RATE: Record<string, number | undefined> = {
  EASY: 0.86,
  MEDIUM: 0.65,
  HARD: 0.45,
  EXPERT: 0.3,
};

/** Player-band boundaries, mirroring EloService.getDifficultyForElo. */
const BAND_RANGE: Record<Difficulty, { min: number; max: number }> = {
  EASY: { min: Number.NEGATIVE_INFINITY, max: 900 },
  MEDIUM: { min: 900, max: 1300 },
  HARD: { min: 1300, max: 1800 },
  EXPERT: { min: 1800, max: Number.POSITIVE_INFINITY },
};

/** Cells below this n get flagged — the rate exists but must not drive edits. */
const SMALL_N = 30;
const ACTIONABLE_N = 100;

/** Verdict band: within +/-5pp of target counts as calibrated. */
const VERDICT_TOLERANCE_PP = 5;

const ERA_BUCKETS = ['pre_1990', '1990s', '2000s', '2010s', '2020s', 'unknown'] as const;
type EraBucket = (typeof ERA_BUCKETS)[number];

const LOGO_MODES = new Set(['logo_quiz', 'logo_quiz_hardcore']);

type PoolRow = {
  id: string;
  category: string;
  difficulty: string;
  question_elo: number | null;
  elo_games: number;
  times_shown: number;
  times_correct: number;
  times_wrong: number;
  times_timed_out: number;
  total_response_ms: number;
  event_year: number | null;
};

type HistoryRow = {
  id: string;
  elo_before: number | null;
  question_difficulty: string | null;
  correct: boolean;
  timed_out: boolean;
  power_used: string[] | null;
  mode: string | null;
  created_at: string;
};

type Agg = {
  questions: number;
  correct: number;
  wrong: number;
  timedOut: number;
  responseMs: number;
};

type Cell = { answered: number; correct: number; timedOut: number };

function emptyAgg(): Agg {
  return { questions: 0, correct: 0, wrong: 0, timedOut: 0, responseMs: 0 };
}

function addPoolRow(map: Map<string, Agg>, key: string, row: PoolRow): void {
  const agg = map.get(key) ?? emptyAgg();
  agg.questions += 1;
  agg.correct += row.times_correct ?? 0;
  agg.wrong += row.times_wrong ?? 0;
  agg.timedOut += row.times_timed_out ?? 0;
  agg.responseMs += Number(row.total_response_ms ?? 0);
  map.set(key, agg);
}

// ── arg parsing ─────────────────────────────────────────────────────────────

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function getArgValue(name: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(`${name}=`));
  return found?.split('=').slice(1).join('=');
}

function getIntArg(name: string, fallback: number): number {
  const raw = getArgValue(name);
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return n;
}

// ── formatting ──────────────────────────────────────────────────────────────

function padRight(s: string, w: number): string {
  return s.length >= w ? s : s + ' '.repeat(w - s.length);
}

function padLeft(s: string, w: number): string {
  return s.length >= w ? s : ' '.repeat(w - s.length) + s;
}

/** Left-aligns the first `labelCols` columns, right-aligns the rest. */
function printTable(headers: string[], rows: string[][], labelCols = 1): void {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
  );
  const render = (cells: string[]) =>
    cells
      .map((c, i) => (i < labelCols ? padRight(c, widths[i]) : padLeft(c, widths[i])))
      .join('  ')
      .trimEnd();
  console.log(render(headers));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of rows) console.log(render(row));
}

function pct(numerator: number, denominator: number): string {
  if (denominator <= 0) return 'n/a';
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function signedPP(actual: number | null, target: number): string {
  if (actual === null) return 'n/a';
  const delta = (actual - target) * 100;
  return `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`;
}

function solveRate(agg: Agg): number | null {
  const answered = agg.correct + agg.wrong;
  return answered > 0 ? agg.correct / answered : null;
}

function avgMs(agg: Agg): string {
  const answered = agg.correct + agg.wrong;
  return answered > 0 ? Math.round(agg.responseMs / answered).toString() : 'n/a';
}

/** Marks a sample too small to act on. */
function flagN(n: number): string {
  return n > 0 && n < SMALL_N ? '*' : '';
}

function bucketOf(year: unknown): EraBucket {
  const n = typeof year === 'string' ? Number.parseInt(year, 10) : Number(year);
  if (!Number.isFinite(n) || n < MIN_YEAR || n > MAX_YEAR) return 'unknown';
  if (n < 1990) return 'pre_1990';
  if (n < 2000) return '1990s';
  if (n < 2010) return '2000s';
  if (n < 2020) return '2010s';
  return '2020s';
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Difficulty order first, then the secondary label alphabetically. */
function sortKeys(keys: string[]): string[] {
  return keys.sort((a, b) => {
    const [da, ...ra] = a.split(SEP);
    const [db, ...rb] = b.split(SEP);
    const oa = DIFFICULTIES.indexOf(da as Difficulty);
    const ob = DIFFICULTIES.indexOf(db as Difficulty);
    if (oa !== ob) return (oa < 0 ? 99 : oa) - (ob < 0 ? 99 : ob);
    return ra.join(SEP).localeCompare(rb.join(SEP));
  });
}

function section(title: string): void {
  console.log('');
  console.log('='.repeat(78));
  console.log(title);
  console.log('='.repeat(78));
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const days = getIntArg('--days', 90);
  const maxRows = getIntArg('--max-rows', 200000);
  const includeLogo = hasFlag('--include-logo');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  const supabase = app.get(SupabaseService);
  const elo = new EloService(); // no constructor deps

  console.log('[difficulty-calibration] READ-ONLY — this script never writes.');
  console.log(
    `[difficulty-calibration] days=${days} max-rows=${maxRows} logo-modes=${includeLogo ? 'included' : 'excluded'}`,
  );

  // ── SECTION A: pool counters ──────────────────────────────────────────────
  const byDifficulty = new Map<string, Agg>();
  const byDiffCategory = new Map<string, Agg>();
  const byDiffEra = new Map<string, Agg>();

  // Rows whose era needs the jsonb fallback. `question` is deliberately NOT in
  // the main select — it is the heaviest column in the table and most rows
  // carry a top-level event_year.
  const pendingEra: PoolRow[] = [];

  // Section C rides the same pass.
  const matureElos = new Map<string, number[]>();
  const matureDrift = new Map<string, { below: number; above: number; inBand: number }>();
  let matureTotal = 0;
  /** Mature rows in categories the re-bander refuses — informational only. */
  const matureNotRebandable = new Map<string, number>();
  let matureNotRebandableTotal = 0;
  let maxEloGames = 0;

  let lastPoolId: string | null = null;
  let poolScanned = 0;
  let poolWithPlays = 0;

  while (true) {
    // Keyset, not offset: times_shown moves on every draw and elo_games on every
    // rated answer, so rows enter this filter set mid-scan and an offset window
    // would silently skip one row per insertion behind the cursor.
    let query = supabase.client
      .from('question_pool')
      .select(
        'id, category, difficulty, question_elo, elo_games, times_shown, times_correct, times_wrong, times_timed_out, total_response_ms, event_year',
      )
      // elo_games > 0 is kept even at times_shown = 0 so section C cannot miss a
      // mature question whose counters were backfilled or reset.
      .or('times_shown.gt.0,elo_games.gt.0')
      .order('id', { ascending: true })
      .limit(PAGE_SIZE);
    if (lastPoolId !== null) query = query.gt('id', lastPoolId);
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as PoolRow[];
    if (rows.length === 0) break;
    lastPoolId = rows[rows.length - 1].id;

    for (const row of rows) {
      poolScanned += 1;
      const difficulty = row.difficulty;
      const eloGames = row.elo_games ?? 0;
      if (eloGames > maxEloGames) maxEloGames = eloGames;

      // The gate category is out of section C entirely, not merely out of the
      // queue: its question_elo is on a different scale, so even counting it as
      // informational drift would be meaningless.
      if (
        row.category !== ELO_GATE_CATEGORY &&
        eloGames >= MATURE_ELO_GAMES &&
        row.question_elo !== null &&
        DIFFICULTY_SET.has(difficulty)
      ) {
        // Only rows the re-bander owns belong in the queue — counting the rest
        // would advertise work that scripts/recalibrate-question-elo-bands.ts
        // will never do (it skips them by category), and the two scripts' totals
        // would never reconcile.
        if (!isEloRecalibratable(row.category)) {
          matureNotRebandableTotal += 1;
          matureNotRebandable.set(
            row.category,
            (matureNotRebandable.get(row.category) ?? 0) + 1,
          );
        } else {
          matureTotal += 1;
          const elos = matureElos.get(difficulty) ?? [];
          elos.push(row.question_elo);
          matureElos.set(difficulty, elos);
          const drift = matureDrift.get(difficulty) ?? { below: 0, above: 0, inBand: 0 };
          const band = BAND_RANGE[difficulty as Difficulty];
          if (row.question_elo < band.min) drift.below += 1;
          else if (row.question_elo >= band.max) drift.above += 1;
          else drift.inBand += 1;
          matureDrift.set(difficulty, drift);
        }
      }

      if ((row.times_shown ?? 0) <= 0) continue;
      poolWithPlays += 1;

      addPoolRow(byDifficulty, difficulty, row);
      addPoolRow(byDiffCategory, `${difficulty}${SEP}${row.category}`, row);

      const year = row.event_year;
      if (year !== null && year !== undefined) {
        addPoolRow(byDiffEra, `${difficulty}${SEP}${bucketOf(year)}`, row);
      } else {
        pendingEra.push(row);
      }
    }

    if (rows.length < PAGE_SIZE) break;
  }

  // Deferred jsonb fallback: question -> difficulty_factors -> event_year.
  if (pendingEra.length > 0) {
    console.log(
      `[difficulty-calibration] resolving era from jsonb for ${pendingEra.length} rows without a top-level event_year...`,
    );
    const yearById = new Map<string, unknown>();
    for (let i = 0; i < pendingEra.length; i += ID_CHUNK) {
      const chunk = pendingEra.slice(i, i + ID_CHUNK).map((r) => r.id);
      const { data, error } = await supabase.client
        .from('question_pool')
        .select('id, question')
        .in('id', chunk);
      if (error) throw error;
      for (const row of (data ?? []) as Array<{ id: string; question: any }>) {
        yearById.set(row.id, row.question?.difficulty_factors?.event_year);
      }
    }
    for (const row of pendingEra) {
      const bucket = bucketOf(yearById.get(row.id));
      addPoolRow(byDiffEra, `${row.difficulty}${SEP}${bucket}`, row);
    }
  }

  section('SECTION A — question_pool counters (all player bands mixed)');
  console.log(
    `pool rows scanned=${poolScanned}  with times_shown>0=${poolWithPlays}  (counters are lifetime, not windowed)`,
  );
  console.log(
    'answered = times_correct + times_wrong (timeouts excluded); timeout% = timed_out / (answered + timed_out).',
  );
  console.log(
    'target% is the product spec (2026-08-06): EASY 86 / MEDIUM 65 / HARD 45. EXPERT 30 is unserved.',
  );
  console.log(
    `delta_pp = actual - target, in percentage points. * marks fewer than ${SMALL_N} answers.`,
  );

  const aRow = (labels: string[], key: string, map: Map<string, Agg>): string[] => {
    const agg = map.get(key)!;
    const answered = agg.correct + agg.wrong;
    const rate = solveRate(agg);
    const target = TARGET_SOLVE_RATE[key.split(SEP)[0]];
    return [
      ...labels,
      agg.questions.toString(),
      `${answered}${flagN(answered)}`,
      rate === null ? 'n/a' : pct(agg.correct, answered),
      target === undefined ? 'n/a' : `${(target * 100).toFixed(0)}%`,
      target === undefined ? 'n/a' : signedPP(rate, target),
      pct(agg.timedOut, answered + agg.timedOut),
      avgMs(agg),
    ];
  };

  console.log('');
  console.log('A1. by difficulty');
  printTable(
    ['difficulty', 'questions', 'answered', 'solve%', 'target%', 'delta_pp', 'timeout%', 'avg_ms'],
    sortKeys([...byDifficulty.keys()]).map((k) => aRow([k], k, byDifficulty)),
  );

  console.log('');
  console.log('A2. by difficulty x category');
  printTable(
    [
      'difficulty',
      'category',
      'questions',
      'answered',
      'solve%',
      'target%',
      'delta_pp',
      'timeout%',
      'avg_ms',
    ],
    sortKeys([...byDiffCategory.keys()]).map((k) => aRow(k.split(SEP), k, byDiffCategory)),
    2,
  );
  console.log(
    'note: LOGO_QUIZ difficulty is a composite gate on its own scale — its target% comparison is not meaningful.',
  );

  console.log('');
  console.log('A3. by difficulty x era');
  printTable(
    [
      'difficulty',
      'era',
      'questions',
      'answered',
      'solve%',
      'target%',
      'delta_pp',
      'timeout%',
      'avg_ms',
    ],
    sortKeys([...byDiffEra.keys()]).map((k) => aRow(k.split(SEP), k, byDiffEra)),
    2,
  );

  // ── SECTION B: band-sliced solve rates ────────────────────────────────────
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Exact window size up front, so truncation is reported from fact rather than
  // inferred from "the last page was full".
  const { count: windowTotal, error: countError } = await supabase.client
    .from('elo_history')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', since);
  if (countError) throw countError;

  const cells = new Map<string, Cell>();
  const modeCounts = new Map<string, number>();
  let historyScanned = 0;
  let historyAssisted = 0;
  let historyNonDifficulty = 0;
  let historyLogoSkipped = 0;
  let historyNoElo = 0;
  let oldestSeen: string | null = null;
  let capHit = false;

  // Keyset over the full (created_at DESC, id DESC) ordering. elo_history grows
  // while this runs; under offset paging every insertion shifts the window and
  // rows get read twice — double-counted into the cells. `id` is a random uuid
  // (gen_random_uuid), so it is only a tiebreaker within one created_at, never
  // the sort key.
  let lastCreatedAt: string | null = null;
  let lastHistoryId: string | null = null;
  while (historyScanned < maxRows) {
    const pageSize = Math.min(PAGE_SIZE, maxRows - historyScanned);
    let query = supabase.client
      .from('elo_history')
      .select(
        'id, elo_before, question_difficulty, correct, timed_out, power_used, mode, created_at',
      )
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(pageSize);
    if (lastCreatedAt !== null) {
      // Quoted values: a timestamptz literal carries '+' and ':' that PostgREST
      // would otherwise read as filter syntax.
      query = query.or(
        `created_at.lt."${lastCreatedAt}",and(created_at.eq."${lastCreatedAt}",id.lt."${lastHistoryId}")`,
      );
    }
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as HistoryRow[];
    if (rows.length === 0) break;
    lastCreatedAt = rows[rows.length - 1].created_at;
    lastHistoryId = rows[rows.length - 1].id;

    for (const row of rows) {
      historyScanned += 1;
      oldestSeen = row.created_at;

      // Writers store NULL when no power was used; an empty array is treated as
      // unassisted defensively.
      if (row.power_used !== null && (row.power_used?.length ?? 0) > 0) {
        historyAssisted += 1;
        continue;
      }
      // Non-gameplay rows: 'ADMIN_RESET' (admin elo reset), 'reservation_forfeit'.
      const difficulty = (row.question_difficulty ?? '').toUpperCase();
      if (!DIFFICULTY_SET.has(difficulty)) {
        historyNonDifficulty += 1;
        continue;
      }
      if (!includeLogo && row.mode !== null && LOGO_MODES.has(row.mode)) {
        historyLogoSkipped += 1;
        continue;
      }
      if (row.elo_before === null || row.elo_before === undefined) {
        historyNoElo += 1;
        continue;
      }

      const mode = row.mode ?? '(null)';
      modeCounts.set(mode, (modeCounts.get(mode) ?? 0) + 1);

      const band = elo.getDifficultyForElo(row.elo_before);
      const key = `${difficulty}${SEP}${band}`;
      const cell = cells.get(key) ?? { answered: 0, correct: 0, timedOut: 0 };
      if (row.timed_out) {
        cell.timedOut += 1;
      } else {
        cell.answered += 1;
        if (row.correct) cell.correct += 1;
      }
      cells.set(key, cell);
    }

    if (rows.length < pageSize) break;
    if (historyScanned >= maxRows) capHit = true;
  }

  section(`SECTION B — elo_history solve rates sliced by answerer band (last ${days}d)`);
  console.log(
    `window rows=${windowTotal ?? 'unknown'}  scanned=${historyScanned}  cap=${maxRows}  (since ${since})`,
  );
  console.log(
    `assisted (power_used) excluded=${historyAssisted}  non-difficulty rows excluded=${historyNonDifficulty}` +
      (includeLogo ? '' : `  logo-mode rows excluded=${historyLogoSkipped}`) +
      (historyNoElo > 0 ? `  missing elo_before=${historyNoElo}` : ''),
  );
  if (modeCounts.size > 0) {
    const modes = [...modeCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${m}=${n}`)
      .join('  ');
    console.log(`counted rows by mode: ${modes}   ((null) = rows written before the mode column)`);
  }
  // The count is authoritative when available; capHit is the fallback signal.
  const truncated =
    typeof windowTotal === 'number' ? historyScanned < windowTotal : capHit;
  if (truncated) {
    const missing =
      typeof windowTotal === 'number' ? `${windowTotal - historyScanned}` : 'an unknown number of';
    console.log('');
    console.log(`!! ROW CAP HIT — only the newest ${historyScanned} rows in the window were read.`);
    console.log(
      `!! ${missing} older rows (before ${oldestSeen ?? 'n/a'}) were NOT scanned: section B is TRUNCATED, not the full ${days}d window.`,
    );
    console.log('!! Re-run with a larger --max-rows or a shorter --days for a complete picture.');
  }

  if (historyScanned === 0) {
    console.log('');
    console.log(`no elo_history rows in the last ${days} days — nothing to slice.`);
  } else {
    const fmtCell = (c?: Cell): string =>
      !c || c.answered === 0
        ? 'n/a'
        : `${pct(c.correct, c.answered)} (${c.answered})${flagN(c.answered)}`;

    console.log('');
    console.log('B1. matrix — solve% (n answered), timeouts excluded from both.');
    console.log(
      `    rows = question label, columns = answerer band from elo_before. * marks n < ${SMALL_N}.`,
    );
    printTable(
      [`label \\ band`, ...DIFFICULTIES.map((d) => `${d}-band`), 'all bands'],
      DIFFICULTIES.map((difficulty) => {
        const bandCells = DIFFICULTIES.map((band) => cells.get(`${difficulty}${SEP}${band}`));
        const all = bandCells.reduce<Cell>(
          (acc, c) => ({
            answered: acc.answered + (c?.answered ?? 0),
            correct: acc.correct + (c?.correct ?? 0),
            timedOut: acc.timedOut + (c?.timedOut ?? 0),
          }),
          { answered: 0, correct: 0, timedOut: 0 },
        );
        return [difficulty, ...bandCells.map(fmtCell), fmtCell(all)];
      }),
    );

    console.log('');
    console.log('B2. IN-BAND diagonal — the calibration verdict (label answered by its own band)');
    printTable(
      ['difficulty', 'n', 'solve%', 'target%', 'delta_pp', 'timeout%', 'verdict'],
      DIFFICULTIES.map((difficulty) => {
        const cell = cells.get(`${difficulty}${SEP}${difficulty}`);
        const target = TARGET_SOLVE_RATE[difficulty]!;
        const targetLabel = `${(target * 100).toFixed(0)}%`;
        const answered = cell?.answered ?? 0;
        if (answered === 0) {
          return [difficulty, '0', 'n/a', targetLabel, 'n/a', 'n/a', 'no in-band data'];
        }
        const rate = cell!.correct / answered;
        const deltaPP = (rate - target) * 100;
        // Deliberately NOT phrased as "too hard/easy for the label": while
        // DIFFICULTY_ELO sits on the band midpoints this diagonal converges on
        // ~50% by construction, so a delta here measures distance from the
        // rating system's equilibrium, not a defect in the questions.
        let verdict: string;
        if (answered < ACTIONABLE_N) verdict = `n < ${ACTIONABLE_N} — not actionable`;
        else if (Math.abs(deltaPP) <= VERDICT_TOLERANCE_PP) verdict = 'on target';
        else if (Math.abs(rate - 0.5) * 100 <= VERDICT_TOLERANCE_PP)
          verdict = 'at rating equilibrium (~50%) — see DIFFICULTY_ELO';
        else verdict = deltaPP > 0 ? 'above spec' : 'below spec';
        return [
          difficulty,
          answered.toString(),
          pct(cell!.correct, answered),
          targetLabel,
          signedPP(rate, target),
          pct(cell!.timedOut, answered + cell!.timedOut),
          verdict,
        ];
      }),
    );
  }

  // ── SECTION C: learned Elo drift ──────────────────────────────────────────
  section(`SECTION C — learned question_elo vs label band (elo_games >= ${MATURE_ELO_GAMES})`);
  if (matureTotal === 0 && matureNotRebandableTotal === 0) {
    console.log(
      `no question has reached ${MATURE_ELO_GAMES} elo_games (highest seen: ${maxEloGames}).`,
    );
    console.log(
      'The question-Elo loop has not accumulated data yet: it only writes while ENABLE_QUESTION_ELO_LOOP=true',
    );
    console.log(
      'on the backend (hardcore solo + confirmed-claim duel answers). Sections A and B stand on their own.',
    );
  } else if (matureTotal === 0) {
    console.log(
      `no re-bandable question has reached ${MATURE_ELO_GAMES} elo_games (highest seen: ${maxEloGames}) —`,
    );
    console.log('every mature row is in a category the re-bander skips (see below).');
  } else {
    console.log(
      `re-bandable mature questions=${matureTotal} — the rows scripts/recalibrate-question-elo-bands.ts owns`,
    );
    console.log(
      '(LOGO_QUIZ excluded — question_elo is an unrelated composite gate there).',
    );
    console.log(
      'below = plays easier than its label, above = plays harder; together they are the re-banding queue',
    );
    console.log('(see scripts/recalibrate-question-elo-bands.ts, which applies its own hysteresis).');
    printTable(
      ['difficulty', 'band', 'mature', 'in_band', 'below', 'above', 'out_of_band%', 'median_elo'],
      DIFFICULTIES.filter((d) => (matureElos.get(d)?.length ?? 0) > 0).map((difficulty) => {
        const drift = matureDrift.get(difficulty)!;
        const elos = matureElos.get(difficulty)!;
        const band = BAND_RANGE[difficulty];
        const bandLabel = !Number.isFinite(band.min)
          ? `<${band.max}`
          : !Number.isFinite(band.max)
            ? `>=${band.min}`
            : `${band.min}-${band.max - 1}`;
        return [
          difficulty,
          bandLabel,
          elos.length.toString(),
          drift.inBand.toString(),
          drift.below.toString(),
          drift.above.toString(),
          pct(drift.below + drift.above, elos.length),
          (median(elos) ?? 0).toString(),
        ];
      }),
    );
  }

  if (matureNotRebandableTotal > 0) {
    const breakdown = [...matureNotRebandable.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([category, n]) => `${category}=${n}`)
      .join('  ');
    console.log('');
    console.log(`mature but NOT re-bandable=${matureNotRebandableTotal}   ${breakdown}`);
    console.log(
      'These accumulate question_elo like any other rated question, but their difficulty is a product',
    );
    console.log(
      'decision (CATEGORY_FIXED_DIFFICULTY board slots) or they are not band-served (NEWS/MAYHEM), so the',
    );
    console.log(
      're-bander skips them and the frozen-factor pass (MigratePoolDifficultyService) keeps owning their',
    );
    console.log('labels. Informational only — NOT queue work; running the re-bander will not move them.');
  }

  console.log('');
  console.log('[difficulty-calibration] done — no rows were written.');

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

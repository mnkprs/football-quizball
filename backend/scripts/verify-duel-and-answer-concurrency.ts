/**
 * Load-test harnesses for the two duel-era hot paths, against the LOCAL stack:
 *
 *  1. draw_duel_board concurrency — N parallel calls with the real slot plan
 *     (imported from backend source, single source of truth). Asserts no
 *     question id appears on two decks for used-flag categories. LOGO_QUIZ is
 *     replayable by design: overlaps there are reported informationally only
 *     when calls overlap in time (row locks prevent true concurrent dupes;
 *     sequential reuse is legitimate).
 *
 *  2. record_answer_outcome storm — M concurrent calls against random seeded
 *     ids. After W0.0 this is a PK-only UPDATE; the storm proves latency
 *     stays flat and error-free under concurrency.
 *
 * REFUSES non-localhost targets.
 */
import { createClient } from '@supabase/supabase-js';
import { DUEL_CATEGORIES } from '../src/questions/config/category.config';

const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
if (!/127\.0\.0\.1|localhost/.test(url)) {
  console.error('REFUSING: not a localhost stack.');
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

const DIFFS = ['EASY', 'MEDIUM', 'HARD'];
/** Mirrors QuestionDrawService.buildDuelSlotPlan exactly (round-robin). */
function buildSlotPlan(n: number): { category: string; difficulty: string; count: number }[] {
  const slots: { category: string; difficulty: string; count: number }[] = [];
  for (let i = 0; i < n; i++) {
    slots.push({
      category: DUEL_CATEGORIES[i % DUEL_CATEGORIES.length],
      difficulty: DIFFS[Math.floor(i / DUEL_CATEGORIES.length) % DIFFS.length],
      count: 1,
    });
  }
  return slots;
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const r = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, r)) - 1];
}

function intFlag(name: string, dflt: number): number {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? parseInt(process.argv[i + 1], 10) : dflt;
}

async function duelDrawStorm(n: number) {
  console.log(`\n== draw_duel_board: ${n} parallel calls (30-slot plan) ==`);
  const plan = buildSlotPlan(30);
  const results = await Promise.all(
    Array.from({ length: n }, async (_, idx) => {
      const t0 = Date.now();
      const { data, error } = await supabase.rpc('draw_duel_board', {
        p_slots: plan,
        p_exclude_ids: null,
      });
      return { idx, ms: Date.now() - t0, rows: (data ?? []) as { id: string; category: string }[], error: error?.message };
    }),
  );

  const errors = results.filter((r) => r.error);
  for (const e of errors) console.error(`  deck #${e.idx} ERROR: ${e.error}`);

  const seen = new Map<string, number[]>();
  let logoReuse = 0;
  let hardOverlap = 0;
  for (const r of results) {
    for (const row of r.rows) {
      const holders = seen.get(row.id) ?? [];
      holders.push(r.idx);
      seen.set(row.id, holders);
      if (holders.length === 2) {
        if (row.category === 'LOGO_QUIZ') logoReuse++;
        else {
          hardOverlap++;
          console.error(`  OVERLAP: ${row.category} ${row.id} on decks ${holders.join(',')}`);
        }
      }
    }
  }
  const sizes = results.filter((r) => !r.error).map((r) => r.rows.length);
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    `  decks: ${results.length - errors.length}/${n} ok · sizes min ${Math.min(...sizes)} / max ${Math.max(...sizes)}` +
      ` · latency p50 ${pct(lat, 50)}ms p95 ${pct(lat, 95)}ms max ${lat[lat.length - 1]}ms`,
  );
  console.log(
    `  used-category cross-deck overlaps: ${hardOverlap} (MUST be 0) · logo reuse (legit, replayable): ${logoReuse}`,
  );
  return hardOverlap === 0 && errors.length === 0;
}

async function answerStorm(m: number) {
  console.log(`\n== record_answer_outcome: ${m} concurrent calls ==`);
  const { data: ids, error } = await supabase
    .from('question_pool')
    .select('id')
    .limit(500);
  if (error || !ids?.length) {
    console.error(`  could not sample ids: ${error?.message}`);
    return false;
  }
  const results = await Promise.all(
    Array.from({ length: m }, async () => {
      const id = ids[Math.floor(Math.random() * ids.length)].id;
      const t0 = Date.now();
      const { error: e } = await supabase.rpc('record_answer_outcome', {
        p_question_id: id,
        p_correct: Math.random() > 0.5,
        p_timed_out: false,
        p_response_ms: 1200,
      });
      return { ms: Date.now() - t0, error: e?.message };
    }),
  );
  const errs = results.filter((r) => r.error);
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    `  ok: ${m - errs.length}/${m} · latency p50 ${pct(lat, 50)}ms p95 ${pct(lat, 95)}ms max ${lat[lat.length - 1]}ms`,
  );
  for (const e of errs.slice(0, 3)) console.error(`  ERROR: ${e.error}`);
  return errs.length === 0;
}

async function main() {
  const n = intFlag('decks', 30);
  const m = intFlag('answers', 500);
  const ok1 = await duelDrawStorm(n);
  const ok2 = await answerStorm(m);
  if (!ok1 || !ok2) process.exit(1);
  console.log('\nOK: duel draw + answer paths held under concurrency.');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});

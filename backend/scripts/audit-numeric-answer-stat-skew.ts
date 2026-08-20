#!/usr/bin/env npx ts-node

/**
 * Audit question_pool for stat pollution left behind by the pre-28ce8f0a
 * fuzzy-answer bug ("fix(questions): match numeric answers by value, never
 * by fuzzy proximity", merged 2026-08-20).
 *
 * BACKGROUND: until 28ce8f0a, `AnswerValidator.scoreCandidate`'s tier-6
 * adaptive Levenshtein threshold (1 for normalized answers <=6 chars, 2 for
 * <=12, 3 above, with NO floor for very short answers) applied to every
 * candidate, including purely numeric ones. Every digit is within edit
 * distance 1 of every other digit, so a question with correct_answer "5"
 * accepted "6", "3", even "x" as CORRECT. Confirmed live: question_pool id
 * bf80aa64-2c3e-445d-9277-9be76359cf6b (correct_answer "5") accepted wrong
 * answer "6" on 2026-08-19 in a local 2-player game.
 *
 * BLAST RADIUS of a false "correct" (file/migration evidence):
 *   - record_answer_outcome RPC (supabase/migrations/20260806000000_record_
 *     answer_outcome_drop_dead_or_branch.sql, called from every game mode's
 *     service via SupabaseService.recordAnswerOutcome,
 *     backend/src/supabase/supabase.service.ts:1294) increments
 *     question_pool.times_correct (and total_response_ms) whenever the
 *     answer validator returns true, wrong-but-accepted answers included.
 *     It also writes times_wrong / times_timed_out on the other branches,
 *     which are UNaffected (a false "correct" only ever inflates
 *     times_correct, never those).
 *   - update_question_elo RPC (supabase/migrations/20260811030000_question_
 *     elo_engaged_timeout.sql, called from SupabaseService.updateQuestionElo,
 *     backend/src/supabase/supabase.service.ts:1329) would additionally move
 *     question_pool.question_elo / elo_games -- but only from solo.service.ts
 *     (hardcore solo) and duel.service.ts, and only when the
 *     ENABLE_QUESTION_ELO_LOOP flag is 'true' (default OFF; unset in
 *     backend/.env in this checkout). game.service.ts (the local 2-player
 *     mode of the ONE CONFIRMED CASE), blitz.service.ts, battle-royale.
 *     service.ts, logo-quiz.service.ts, and online-game.service.ts never
 *     call updateQuestionElo at all -- for those modes a false "correct" can
 *     ONLY ever touch times_correct/total_response_ms, nothing ELO-shaped.
 *   - solve_rate (added by supabase/migrations/20260612000000_question_pool_
 *     taxonomy.sql, commented "computed nightly from answer logs") has NO
 *     writer anywhere in backend/src or backend/scripts, and no Supabase cron
 *     job references it either -- it is currently dead/unpopulated, not part
 *     of the live blast radius. Reported here for completeness only.
 *
 * AT-RISK POPULATION (scope: only where the fix actually changed behavior):
 *   - "numeric": normalize(correct_answer) is nothing but digits and spaces
 *     (isNumericAnswer, mirrors the current, POST-FIX guard in
 *     answer.validator.ts). Every such string has a same-length,
 *     different-value neighbor at edit distance 1 (any single digit
 *     substitution), and the pre-fix tier-6 threshold was >=1 at every
 *     length band -- so EVERY purely numeric answer was exploitable
 *     regardless of length.
 *   - "short_nonnumeric": normalize(correct_answer) has length <= 2 and is
 *     NOT purely numeric. Pre-fix, tier-6 gave length<=6 answers a threshold
 *     of 1 with no floor; post-fix, length<=2 floors the threshold to 0
 *     (exact-only). ("ox" no longer matches "OK".)
 *   Categories HIGHER_OR_LOWER and GUESS_SCORE are excluded: their
 *   validators (validateHigherOrLower, validateScore) never call
 *   scoreCandidate and are byte-for-byte unchanged by 28ce8f0a, so no row in
 *   those categories was affected by this bug regardless of correct_answer
 *   shape.
 *
 * CAVEAT: record_answer_outcome only stores aggregate counters, and the
 * per-answer audit tables (elo_history) carry no submitted-answer text and
 * no question_id for most modes -- there is NO per-answer log that lets this
 * script (or anyone) distinguish a genuine correct answer from a pre-fix
 * near-miss for any row other than the one independently confirmed above.
 * "times_correct" for an at-risk row is therefore exposure, not proof.
 *
 * This script is READ-ONLY: it SELECTs from question_pool and prints a
 * report plus SQL text. It never issues an UPDATE/DELETE and has no --apply
 * mode.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/audit-numeric-answer-stat-skew.ts
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';

const CONFIRMED_ROW_ID = 'bf80aa64-2c3e-445d-9277-9be76359cf6b';

/** Categories whose validators never call scoreCandidate — provably unaffected. */
const UNAFFECTED_CATEGORIES = new Set(['HIGHER_OR_LOWER', 'GUESS_SCORE']);

interface PoolRow {
  id: string;
  category: string;
  difficulty: string | null;
  question: { correct_answer?: string } | null;
  times_shown: number | null;
  times_correct: number | null;
  times_wrong: number | null;
  times_timed_out: number | null;
  solve_rate: number | null;
  question_elo: number | null;
  elo_games: number | null;
  created_at: string | null;
}

interface AtRiskRow extends PoolRow {
  normalized: string;
  riskType: 'numeric' | 'short_nonnumeric';
}

// --- Mirrors AnswerValidator.normalize / isNumericAnswer verbatim ---
// (backend/src/questions/validators/answer.validator.ts:44-62). Keep in sync
// if that file changes; this script exists to describe ITS behavior, not to
// import it (the validator is not exported from a standalone module and
// pulls in LlmService as a constructor dependency).

function normalize(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Remove accents
    .replace(/[^a-z0-9\s]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function isNumericAnswer(normal: string): boolean {
  return /\d/.test(normal) && /^[\d\s]+$/.test(normal);
}

async function fetchAllPoolRows(supabase: SupabaseService): Promise<PoolRow[]> {
  const PAGE = 1000;
  const rows: PoolRow[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase.client
      .from('question_pool')
      .select(
        'id, category, difficulty, question, times_shown, times_correct, times_wrong, times_timed_out, solve_rate, question_elo, elo_games, created_at',
      )
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = (data ?? []) as unknown as PoolRow[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

function classify(rows: PoolRow[]): AtRiskRow[] {
  const atRisk: AtRiskRow[] = [];
  for (const row of rows) {
    if (UNAFFECTED_CATEGORIES.has(row.category)) continue;
    const raw = row.question?.correct_answer;
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const normalized = normalize(raw);
    if (!normalized) continue;

    if (isNumericAnswer(normalized)) {
      atRisk.push({ ...row, normalized, riskType: 'numeric' });
    } else if (normalized.length <= 2) {
      atRisk.push({ ...row, normalized, riskType: 'short_nonnumeric' });
    }
  }
  return atRisk;
}

function sum(
  rows: AtRiskRow[],
  key: 'times_shown' | 'times_correct' | 'times_wrong' | 'times_timed_out',
): number {
  return rows.reduce((acc, r) => acc + (r[key] ?? 0), 0);
}

function printSummaryTable(totalPoolCount: number, atRisk: AtRiskRow[]): void {
  const numeric = atRisk.filter((r) => r.riskType === 'numeric');
  const shortNonnumeric = atRisk.filter(
    (r) => r.riskType === 'short_nonnumeric',
  );

  console.log(
    '\n=== Numeric/short-answer stat-skew audit (question_pool) ===\n',
  );
  console.log(`Total question_pool rows scanned: ${totalPoolCount}`);
  console.log(
    `At-risk rows (numeric + short_nonnumeric, HIGHER_OR_LOWER/GUESS_SCORE excluded): ${atRisk.length}`,
  );
  console.log(
    `  as % of pool: ${totalPoolCount ? ((atRisk.length / totalPoolCount) * 100).toFixed(2) : '0.00'}%\n`,
  );

  const printGroup = (label: string, group: AtRiskRow[]) => {
    console.log(`--- ${label}: ${group.length} rows ---`);
    console.log(`  sum times_shown:     ${sum(group, 'times_shown')}`);
    console.log(`  sum times_correct:   ${sum(group, 'times_correct')}`);
    console.log(`  sum times_wrong:     ${sum(group, 'times_wrong')}`);
    console.log(`  sum times_timed_out: ${sum(group, 'times_timed_out')}`);
    console.log(
      `  rows with times_correct > 0: ${group.filter((r) => (r.times_correct ?? 0) > 0).length}`,
    );
    console.log(
      `  rows with question_elo NOT NULL: ${group.filter((r) => r.question_elo != null).length}`,
    );
    console.log(
      `  rows with elo_games > 0:         ${group.filter((r) => (r.elo_games ?? 0) > 0).length}\n`,
    );
  };

  printGroup('numeric (any length, purely digits/spaces)', numeric);
  printGroup(
    'short_nonnumeric (normalized length <= 2, not numeric)',
    shortNonnumeric,
  );

  console.log('--- Breakdown by category (at-risk rows only) ---');
  const byCategory = new Map<string, number>();
  for (const r of atRisk)
    byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + 1);
  for (const [cat, count] of [...byCategory.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${cat.padEnd(20)} ${count}`);
  }

  console.log(
    '\n--- Worst offenders by times_correct (top 15, times_correct > 0) ---',
  );
  const worst = [...atRisk]
    .filter((r) => (r.times_correct ?? 0) > 0)
    .sort((a, b) => (b.times_correct ?? 0) - (a.times_correct ?? 0))
    .slice(0, 15);
  if (worst.length === 0) {
    console.log('  (none)');
  } else {
    for (const r of worst) {
      const confirmedTag =
        r.id === CONFIRMED_ROW_ID ? '  <-- CONFIRMED CASE' : '';
      console.log(
        `  ${r.id}  [${r.riskType}]  category=${r.category}  correct_answer="${r.question?.correct_answer}"` +
          `  shown=${r.times_shown ?? 0} correct=${r.times_correct ?? 0} wrong=${r.times_wrong ?? 0}` +
          `  solve_rate=${r.solve_rate ?? 'null'} question_elo=${r.question_elo ?? 'null'} elo_games=${r.elo_games ?? 'null'}` +
          confirmedTag,
      );
    }
  }

  const confirmed = atRisk.find((r) => r.id === CONFIRMED_ROW_ID);
  console.log('\n--- Confirmed case ---');
  if (confirmed) {
    console.log(
      `  ${CONFIRMED_ROW_ID}: category=${confirmed.category} correct_answer="${confirmed.question?.correct_answer}"` +
        ` times_shown=${confirmed.times_shown} times_correct=${confirmed.times_correct}` +
        ` times_wrong=${confirmed.times_wrong} solve_rate=${confirmed.solve_rate}` +
        ` question_elo=${confirmed.question_elo} elo_games=${confirmed.elo_games}`,
    );
  } else {
    console.log(
      `  WARNING: ${CONFIRMED_ROW_ID} was not found in question_pool (deleted/renamed since?).`,
    );
  }

  // Sanity check for step 5: does question_elo/elo_games move for this
  // population at all, or is contamination purely theoretical here?
  const anyEloGamesAtAll = rows_with_elo_games(atRisk);
  console.log('\n--- ELO contamination sanity check ---');
  console.log(
    `  At-risk rows with question_elo IS NOT NULL: ${atRisk.filter((r) => r.question_elo != null).length} / ${atRisk.length}`,
  );
  console.log(
    `  At-risk rows with elo_games > 0:            ${anyEloGamesAtAll} / ${atRisk.length}`,
  );
}

function rows_with_elo_games(rows: AtRiskRow[]): number {
  return rows.filter((r) => (r.elo_games ?? 0) > 0).length;
}

function printCorrectionSql(atRisk: AtRiskRow[]): void {
  console.log(
    '\n=== Proposed correction SQL (PRINTED ONLY -- NEVER EXECUTED BY THIS SCRIPT) ===\n',
  );
  console.log(
    '-- CONFIRMED: bf80aa64-2c3e-445d-9277-9be76359cf6b (correct_answer "5") received',
  );
  console.log(
    '-- wrong answer "6" on 2026-08-19 in a local 2-player game and was recorded as',
  );
  console.log(
    '-- correct via record_answer_outcome. Exactly one false "correct" is confirmed',
  );
  console.log(
    '-- for this row -- decrement by 1, guarded against going negative.',
  );
  console.log('UPDATE question_pool');
  console.log('SET times_correct = times_correct - 1');
  console.log(`WHERE id = '${CONFIRMED_ROW_ID}'`);
  console.log('  AND times_correct > 0;');
  console.log('');
  console.log(
    '-- ============================================================================',
  );
  console.log(
    '-- TEMPLATE ONLY -- DO NOT RUN AS-IS. This script has NO way to know, for any row',
  );
  console.log(
    '-- other than the one confirmed above, how many of times_correct came from a',
  );
  console.log(
    '-- genuine correct answer versus a pre-fix near-miss accepted by the tier-6 fuzzy',
  );
  console.log(
    '-- threshold. record_answer_outcome only stores aggregate counters; there is no',
  );
  console.log(
    '-- per-answer submission log for these game modes to replay against. Broader',
  );
  console.log(
    '-- correction requires either (a) a per-answer log this codebase does not',
  );
  console.log(
    '-- currently have, or (b) independent confirmation per row, the way the row above',
  );
  console.log(
    '-- was confirmed. Populate the VALUES list only with independently-confirmed rows.',
  );
  console.log('--');
  console.log('-- WITH corrections(id, false_correct_count) AS (');
  console.log('--   VALUES');
  console.log(`--     ('${CONFIRMED_ROW_ID}'::uuid, 1)`);
  console.log("--     -- , ('<other-confirmed-id>'::uuid, <confirmed-count>)");
  console.log('-- )');
  console.log('-- UPDATE question_pool qp');
  console.log(
    '-- SET times_correct = GREATEST(qp.times_correct - corrections.false_correct_count, 0)',
  );
  console.log('-- FROM corrections');
  console.log('-- WHERE qp.id = corrections.id;');
  console.log(
    '-- ============================================================================\n',
  );
  console.log(
    `(${atRisk.filter((r) => (r.times_correct ?? 0) > 0).length} at-risk rows currently have times_correct > 0 and would need individual confirmation before any correction beyond the one row above.)`,
  );
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const supabase = app.get(SupabaseService);

  const rows = await fetchAllPoolRows(supabase);
  const atRisk = classify(rows);

  printSummaryTable(rows.length, atRisk);
  printCorrectionSql(atRisk);

  console.log('\nDone. Read-only: no rows were modified.\n');
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

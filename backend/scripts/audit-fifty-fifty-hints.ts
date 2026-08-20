#!/usr/bin/env npx ts-node
/* eslint-disable no-undef, no-console */
/**
 * READ-ONLY audit: find question_pool rows whose fifty_fifty_hint violates
 * the serving invariant (see resolveFiftyFiftyDecoy /
 * QuestionValidator.validate for the enforcement side of this same rule):
 *
 *   For a question with fifty_fifty_applicable = true, fifty_fifty_hint must
 *     1. be present (non-null, non-empty), AND
 *     2. differ from correct_answer, AND
 *     3. when wrong_choices is a non-empty array (MC-4-shaped questions —
 *        GEOGRAPHY/GOSSIP/HISTORY/PLAYER_ID), be a member of wrong_choices.
 *   Free-text-shaped questions (no wrong_choices, e.g. GUESS_SCORE) are only
 *   held to rules 1-2, since their hint has no MC options to match.
 *
 * Discovered from production row bf80aa64-2c3e-445d-9277-9be76359cf6b:
 * correct_answer "5", wrong_choices ["3","4","2"], fifty_fifty_hint "6" — a
 * value that never appears in the normal MC-4 view.
 *
 * This script does SELECTs only. It never writes to the database. Pass
 * --apply-note to also print (not execute) the SQL an eventual repair
 * migration would run.
 *
 * Run: npm run pool:audit-fifty-fifty (from backend/)
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';
import { resolveFiftyFiftyDecoy } from '../src/questions/utils/fifty-fifty.util';
import { readArgs } from './utils/script-args';

interface PoolRow {
  id: string;
  category: string;
  generation_version: string | null;
  question: {
    correct_answer?: string;
    wrong_choices?: string[];
    fifty_fifty_hint?: string | null;
    fifty_fifty_applicable?: boolean;
  };
}

interface Violation {
  id: string;
  category: string;
  generation_version: string;
  reason: string;
}

const PAGE = 1000;

async function fetchApplicableRows(
  supabase: SupabaseService,
): Promise<PoolRow[]> {
  const rows: PoolRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase.client
      .from('question_pool')
      .select('id, category, generation_version, question')
      .eq('question->>fifty_fifty_applicable', 'true')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = (data ?? []) as PoolRow[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

/** Same invariant as resolveFiftyFiftyDecoy, but reports WHY rather than
 *  silently substituting a fallback — this script only observes, it never
 *  repairs. */
function findViolation(row: PoolRow): string | null {
  const q = row.question ?? {};
  const correct = (q.correct_answer ?? '').trim();
  const normCorrect = correct.toLowerCase();
  const hint = q.fifty_fifty_hint?.trim();
  const wrongChoices = (q.wrong_choices ?? []).filter(
    (w): w is string => typeof w === 'string' && w.trim().length > 0,
  );

  if (!hint) return 'fifty_fifty_hint missing/empty';
  const normHint = hint.toLowerCase();
  if (normHint === normCorrect) return 'fifty_fifty_hint equals correct_answer';
  if (
    wrongChoices.length > 0 &&
    !wrongChoices.some((w) => w.trim().toLowerCase() === normHint)
  ) {
    return 'fifty_fifty_hint not in wrong_choices';
  }
  return null;
}

async function main() {
  const args = readArgs();
  const showSqlProposal = args.has('--apply-note');

  const app = await NestFactory.createApplicationContext(AppModule);
  const supabase = app.get(SupabaseService);

  console.log(
    '\n=== fifty_fifty_hint consistency audit (READ-ONLY, SELECT-only) ===\n',
  );

  const rows = await fetchApplicableRows(supabase);
  console.log(
    `Scanned ${rows.length} question_pool rows with fifty_fifty_applicable = true.\n`,
  );

  const violations: Violation[] = [];
  for (const row of rows) {
    const reason = findViolation(row);
    if (reason) {
      violations.push({
        id: row.id,
        category: row.category,
        generation_version: row.generation_version ?? 'legacy',
        reason,
      });
    }
    // Cross-check: resolveFiftyFiftyDecoy (the serving-path fallback) must
    // always be able to produce a decoy for what this script flags as
    // "not in wrong_choices" or "equals correct_answer" as long as
    // wrong_choices has a usable entry — sanity-checked but not required
    // for the audit output itself.
    void resolveFiftyFiftyDecoy({
      correct_answer: row.question?.correct_answer ?? '',
      fifty_fifty_hint: row.question?.fifty_fifty_hint ?? null,
      wrong_choices: row.question?.wrong_choices,
    });
  }

  console.log(`Violations: ${violations.length} / ${rows.length}\n`);

  const byCategory = new Map<string, number>();
  const byVersion = new Map<string, number>();
  const byReason = new Map<string, number>();
  for (const v of violations) {
    byCategory.set(v.category, (byCategory.get(v.category) ?? 0) + 1);
    byVersion.set(
      v.generation_version,
      (byVersion.get(v.generation_version) ?? 0) + 1,
    );
    byReason.set(v.reason, (byReason.get(v.reason) ?? 0) + 1);
  }

  console.log('By category:');
  for (const [category, count] of [...byCategory.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${category}: ${count}`);
  }

  console.log('\nBy generation_version:');
  for (const [version, count] of [...byVersion.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${version}: ${count}`);
  }

  console.log('\nBy reason:');
  for (const [reason, count] of [...byReason.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${reason}: ${count}`);
  }

  console.log(`\nUp to 20 example ids:`);
  for (const v of violations.slice(0, 20)) {
    console.log(
      `  ${v.id}  [${v.category} / ${v.generation_version}]  ${v.reason}`,
    );
  }

  if (showSqlProposal && violations.length > 0) {
    console.log(
      '\n--apply-note: this script never executes writes. If a bulk repair is' +
        ' ever authorized, it would look like (illustrative — NOT run here):\n',
    );
    console.log(
      '  -- Null out an unusable hint so the serving-path fallback (wrong_choices)\n' +
        '  -- takes over deterministically, rather than trying to invent a new one:\n' +
        '  UPDATE question_pool\n' +
        "  SET question = jsonb_set(question, '{fifty_fifty_hint}', 'null'::jsonb)\n" +
        '  WHERE id = ANY ($1::uuid[]);  -- $1 = violation ids, reviewed manually first\n',
    );
  }

  console.log('\n');
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

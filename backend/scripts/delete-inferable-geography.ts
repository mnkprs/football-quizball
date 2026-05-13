#!/usr/bin/env npx ts-node
/* eslint-disable no-undef, no-console */
/**
 * Delete geography questions whose answer is trivially inferable from a club
 * named in the question — e.g. "In which country is the stadium of <famous club>?".
 *
 * Targets the same pattern enforced by getNonInferableAnswerInstruction() in the
 * geography generator: country/league/continent of a named club is too easy because
 * any fan who recognizes the club already knows the answer.
 *
 * Usage:
 *   npm run pool:delete-inferable-geography              # Dry run (prints matches, no delete)
 *   npm run pool:delete-inferable-geography -- --apply   # Actually delete
 *   npm run pool:delete-inferable-geography -- --json    # Dry run, machine-readable output
 *
 * Audited 2026-05-13: 83 of 391 GEOGRAPHY rows match. See CHANGELOG 0.10.0.84.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';

// POSIX regex used by Postgres ~* (case-insensitive). Mirrors the audit query
// in the 0.10.0.84 CHANGELOG entry. Keep additions narrow — false-positive
// deletes are costly because question_pool rows are LLM-generated.
const INFERABLE_PATTERN =
  '(in which country.{0,80}stadium' +
  '|which country is.{0,80}stadium' +
  '|stadium.{0,40}of.{0,40}located' +
  '|where is.{0,30}stadium' +
  '|in which country.{0,60}plays' +
  '|country.{0,40}based' +
  '|in which country does.{0,40}play)';

interface Args {
  apply: boolean;
  json: boolean;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  return {
    apply: argv.includes('--apply'),
    json: argv.includes('--json'),
  };
}

async function main() {
  const { apply, json } = parseArgs();
  const app = await NestFactory.createApplicationContext(AppModule);
  const supabase = app.get(SupabaseService);

  // Pull the matches first so we can preview / log them regardless of mode.
  const { data: matches, error: selectError } = await supabase.client
    .from('question_pool')
    .select('id, question, category')
    .eq('category', 'GEOGRAPHY')
    .filter('question->>question_text', 'imatch', INFERABLE_PATTERN);

  if (selectError) {
    await app.close();
    console.error('Select error:', selectError.message);
    process.exit(1);
  }

  const rows = (matches ?? []).map((r: any) => ({
    id: r.id as string,
    question_text: (r.question?.question_text ?? '') as string,
    correct_answer: (r.question?.correct_answer ?? '') as string,
  }));

  if (json) {
    console.log(JSON.stringify({ count: rows.length, apply, rows }, null, 2));
  } else {
    console.log(
      `[delete-inferable-geography] Found ${rows.length} matching row(s) ` +
        `(${apply ? 'will delete' : 'dry run — no delete'}).`,
    );
    rows.slice(0, 20).forEach((r) => {
      console.log(`  - ${r.id}  "${r.question_text}"  → ${r.correct_answer}`);
    });
    if (rows.length > 20) console.log(`  ... and ${rows.length - 20} more.`);
  }

  if (!apply || rows.length === 0) {
    if (!apply && rows.length > 0) {
      console.log('\nRun with --apply to actually delete these rows.');
    }
    await app.close();
    return;
  }

  const ids = rows.map((r) => r.id);
  const { error: deleteError } = await supabase.client
    .from('question_pool')
    .delete()
    .in('id', ids);

  await app.close();

  if (deleteError) {
    console.error('Delete error:', deleteError.message);
    process.exit(1);
  }
  console.log(`\nDeleted ${ids.length} inferable-geography question(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

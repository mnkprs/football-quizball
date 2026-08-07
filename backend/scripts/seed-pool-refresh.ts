#!/usr/bin/env npx ts-node
/**
 * Insert the built pool-refresh-2026-08 rows into question_pool
 * (docs/question-generation-playbook.md Steps 6 + 8).
 *
 * Reads SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY from the environment
 * (or backend/.env). Run build-pool-refresh-rows.ts first.
 *
 * Safety:
 * - Idempotent: aborts if rows with this generation_version already exist.
 * - Exact-content duplicate scan vs the live pool (question_text + correct_answer, since
 *   templated categories like PLAYER_ID share one question_text across many rows); exact
 *   dupes are skipped (reported), the rest inserted.
 * - Dry-run by default; pass --apply to write.
 * - Post-insert parity audit (playbook Step 8).
 *
 * Rollback: DELETE FROM question_pool WHERE generation_version = '<marker>';
 *
 * Usage:
 *   npx ts-node scripts/seed-pool-refresh.ts [--dir <seed-data-subdir>] [--version <generation_version>]  # dry run
 *   npx ts-node scripts/seed-pool-refresh.ts --apply
 *   defaults: --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1
 */
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

function argValue(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const GENERATION_VERSION = argValue('--version', 'pool-refresh-2026-08-v1');
const ROWS_PATH = path.join(
  __dirname,
  '..',
  'seed-data',
  argValue('--dir', 'pool-refresh-2026-08'),
  'rows.built.json',
);
const BATCH_SIZE = 50;

function normText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * question_text alone collides for templated categories (e.g. every PLAYER_ID row shares the
 * literal stem "Identify the player from their career path:") — pairing it with correct_answer
 * disambiguates those while still catching genuine exact-text duplicates.
 */
function dedupeKey(questionText: string, correctAnswer: string): string {
  return `${normText(questionText)}|${normText(correctAnswer)}`;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing (set them in backend/.env)');
    process.exit(2);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const rows = JSON.parse(fs.readFileSync(ROWS_PATH, 'utf-8')) as Array<
    Record<string, unknown> & {
      draft_id: string;
      question: { question_text: string; correct_answer: string };
    }
  >;
  console.log(`${rows.length} built rows loaded (${GENERATION_VERSION})`);

  // Idempotency guard
  const { count: existing, error: exErr } = await supabase
    .from('question_pool')
    .select('id', { count: 'exact', head: true })
    .eq('generation_version', GENERATION_VERSION);
  if (exErr) throw exErr;
  if ((existing ?? 0) > 0) {
    console.error(`ABORT: ${existing} rows with generation_version=${GENERATION_VERSION} already exist.`);
    process.exit(1);
  }

  // Exact-content duplicate scan vs live pool (question_text + correct_answer; embedding
  // near-dup runs later, after backfill). Templated categories (PLAYER_ID's fixed
  // "Identify the player from their career path:" stem) share question_text across many
  // distinct rows, so question_text alone would false-positive — pair it with correct_answer.
  console.log('Scanning live pool for exact question_text+correct_answer duplicates...');
  const liveKeys = new Set<string>();
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from('question_pool')
      .select('question')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    for (const r of data ?? []) {
      const q = (r as { question?: { question_text?: string; correct_answer?: string } }).question;
      if (q?.question_text && q?.correct_answer) liveKeys.add(dedupeKey(q.question_text, q.correct_answer));
    }
    if (!data || data.length < PAGE) break;
  }
  console.log(`${liveKeys.size} distinct live question keys scanned`);

  const dupes = rows.filter((r) => liveKeys.has(dedupeKey(r.question.question_text, r.question.correct_answer)));
  const inserts = rows.filter((r) => !liveKeys.has(dedupeKey(r.question.question_text, r.question.correct_answer)));
  if (dupes.length) {
    console.log(`SKIPPING ${dupes.length} exact-text duplicates: ${dupes.map((d) => d.draft_id).join(', ')}`);
  }

  if (!apply) {
    console.log(`DRY RUN: would insert ${inserts.length} rows. Re-run with --apply.`);
    return;
  }

  let inserted = 0;
  for (let i = 0; i < inserts.length; i += BATCH_SIZE) {
    const batch = inserts.slice(i, i + BATCH_SIZE).map(({ draft_id: _draftId, ...row }) => row);
    const { error } = await supabase.from('question_pool').insert(batch);
    if (error) {
      console.error(`Batch at ${i} failed: ${error.message}`);
      console.error(`Inserted so far: ${inserted}. Rollback with:`);
      console.error(`  DELETE FROM question_pool WHERE generation_version = '${GENERATION_VERSION}';`);
      process.exit(1);
    }
    inserted += batch.length;
    console.log(`inserted ${inserted}/${inserts.length}`);
  }

  // Parity audit (Step 8)
  const { data: audit, error: auditErr } = await supabase
    .from('question_pool')
    .select('category, difficulty, raw_score, popularity_score, source_url, answer_type, concept_id, question, league_tier, competition_id, embedding')
    .eq('generation_version', GENERATION_VERSION);
  if (auditErr) throw auditErr;
  const byslot: Record<string, number> = {};
  let missing = 0;
  let triggerFilled = 0;
  for (const r of audit ?? []) {
    const slot = `${r.category}/${r.difficulty}`;
    byslot[slot] = (byslot[slot] ?? 0) + 1;
    const q = r.question as Record<string, unknown> | null;
    if (
      r.raw_score == null ||
      r.popularity_score == null ||
      !r.source_url ||
      !r.answer_type ||
      !r.concept_id ||
      !q?.difficulty_factors
    )
      missing += 1;
    if (r.competition_id && r.league_tier != null) triggerFilled += 1;
  }
  console.log(`\nAUDIT: ${audit?.length} rows with marker`);
  console.log(`slots: ${JSON.stringify(byslot)}`);
  console.log(`rows missing required metadata: ${missing}`);
  console.log(`league_tier trigger-filled (of rows with competition_id): ${triggerFilled}`);
  console.log(`\nNEXT: npm run pool:backfill-embeddings -- --apply   (embeddings are NULL until then — near-dup detection is blind to these rows)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

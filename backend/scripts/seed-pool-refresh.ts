#!/usr/bin/env npx ts-node
/**
 * Insert the built pool-refresh rows into question_pool
 * (docs/question-generation-playbook.md Steps 6-8).
 *
 * Reads SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, REDIS_URL and the Vertex
 * credentials (VERTEX_AI_KEY or GOOGLE_CLOUD_PROJECT) from the environment or
 * backend/.env. Run build-pool-refresh-rows.ts first.
 *
 * Every row is checked BEFORE it is inserted (PoolRefreshSeeder,
 * src/questions/pool-refresh-seeder.ts):
 * - Idempotent: aborts if rows with this generation_version already exist.
 * - Exact-content duplicate scan vs the live pool (question_text + correct_answer, since
 *   templated categories like PLAYER_ID share one question_text across many rows); exact
 *   dupes are skipped (reported).
 * - Near-duplicate check: each remaining row is embedded and run through
 *   find_near_duplicate_in_pool for its category — the generator's own check — and
 *   compared with the rows accepted earlier in the same set. A row within cosine
 *   distance 0.12 of an existing question is skipped and listed with every match
 *   (id, text, distance). If a listed row really is a different question, release it
 *   by id with --allow-near-dup.
 * - Rows are inserted WITH their embedding, so there is no backfill step afterwards.
 * - Fail closed: an embedding failure, an RPC error, or un-embedded pool rows in one of
 *   the set's categories stops the run before anything is inserted.
 * - Dry-run by default (writes nothing); pass --apply to write.
 * - Post-insert parity audit (playbook Step 8).
 *
 * Rollback: DELETE FROM question_pool WHERE generation_version = '<marker>';
 *
 * Usage:
 *   npx ts-node scripts/seed-pool-refresh.ts [--dir <seed-data-subdir>] [--version <generation_version>]  # dry run
 *   npx ts-node scripts/seed-pool-refresh.ts --apply
 *   npx ts-node scripts/seed-pool-refresh.ts --apply --allow-near-dup top5-r26c-004,gsc-r26c-002
 *   defaults: --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1
 */
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { SupabaseService } from '../src/supabase/supabase.service';
import { LlmService } from '../src/llm/llm.service';
import {
  NEAR_DUPLICATE_THRESHOLD,
  PoolRefreshAbortError,
  PoolRefreshInsertError,
  PoolRefreshRow,
  PoolRefreshSeeder,
  formatNearDuplicateFinding,
} from '../src/questions/pool-refresh-seeder';
import { PoolRefreshStandaloneModule } from './pool-refresh-standalone.module';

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
const ALLOW_NEAR_DUP = argValue('--allow-near-dup', '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

async function run(seeder: PoolRefreshSeeder, supabase: SupabaseService): Promise<void> {
  const apply = process.argv.includes('--apply');

  const rows = JSON.parse(fs.readFileSync(ROWS_PATH, 'utf-8')) as PoolRefreshRow[];
  console.log(`${rows.length} built rows loaded (${GENERATION_VERSION})`);

  // Read-only: everything below up to `seeder.insert` only SELECTs, embeds and calls the
  // near-duplicate RPC.
  const plan = await seeder.plan(rows, {
    generationVersion: GENERATION_VERSION,
    allowNearDuplicates: ALLOW_NEAR_DUP,
    log: (message) => console.log(message),
  });

  if (plan.nearDuplicates.length) {
    console.log(
      `\nSKIPPING ${plan.nearDuplicates.length} near-duplicates (cosine distance < ${NEAR_DUPLICATE_THRESHOLD} to a question in the same category):`,
    );
    for (const finding of plan.nearDuplicates) {
      console.log(formatNearDuplicateFinding(finding).join('\n'));
    }
    console.log(
      '  A listed row that really asks something different (another season, another match) can be\n' +
        '  released after review: --allow-near-dup <draft_id>[,<draft_id>...]',
    );
  }
  if (plan.allowed.length) {
    console.log(
      `\nRELEASED by --allow-near-dup — ${plan.allowed.length} rows ${apply ? 'inserted' : 'would be inserted'} despite these matches:`,
    );
    for (const finding of plan.allowed) {
      console.log(formatNearDuplicateFinding(finding).join('\n'));
    }
  }
  if (plan.unusedAllowances.length) {
    console.log(
      `\n--allow-near-dup ids that were not flagged (nothing to release): ${plan.unusedAllowances.join(', ')}`,
    );
  }
  if (plan.templateStemPasses) {
    console.log(
      `\n${plan.templateStemPasses} rows share their template question_text with pool rows that have a different answer` +
        ' (PLAYER_ID stem) — not duplicates; those rows are identified by question_text + correct_answer.',
    );
  }

  if (!apply) {
    console.log(
      `\nDRY RUN: would insert ${plan.inserts.length} of ${rows.length} rows, each with its embedding. Nothing was written. Re-run with --apply.`,
    );
    return;
  }

  let inserted: number;
  try {
    inserted = await seeder.insert(plan.inserts, { log: (message) => console.log(message) });
  } catch (err) {
    if (err instanceof PoolRefreshInsertError) {
      console.error(err.message);
      console.error(`Inserted so far: ${err.inserted}. Rollback with:`);
      console.error(`  DELETE FROM question_pool WHERE generation_version = '${GENERATION_VERSION}';`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  // Parity audit (Step 8)
  const { data: audit, error: auditErr } = await supabase.client
    .from('question_pool')
    .select('category, difficulty, raw_score, popularity_score, source_url, answer_type, concept_id, question, league_tier, competition_id')
    .eq('generation_version', GENERATION_VERSION);
  if (auditErr) throw auditErr;
  const { count: nullEmbeddings, error: embErr } = await supabase.client
    .from('question_pool')
    .select('id', { count: 'exact', head: true })
    .eq('generation_version', GENERATION_VERSION)
    .is('embedding', null);
  if (embErr) throw embErr;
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
  console.log(`\nAUDIT: ${audit?.length} rows with marker (${inserted} inserted by this run)`);
  console.log(`slots: ${JSON.stringify(byslot)}`);
  console.log(`rows missing required metadata: ${missing}`);
  console.log(`league_tier trigger-filled (of rows with competition_id): ${triggerFilled}`);
  console.log(`rows with NULL embedding: ${nullEmbeddings ?? 'unknown'}`);
  if (nullEmbeddings !== 0) {
    console.error(
      'Rows without an embedding are invisible to near-duplicate detection — run: npm run pool:backfill-embeddings -- --apply',
    );
    process.exitCode = 1;
    return;
  }
  console.log('\nEmbeddings were stored with the rows — no backfill or near-duplicate sweep is needed for this set.');
}

async function main(): Promise<void> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing (set them in backend/.env)');
    process.exit(2);
  }
  if (!process.env.VERTEX_AI_KEY && !process.env.GOOGLE_CLOUD_PROJECT) {
    console.error(
      'VERTEX_AI_KEY / GOOGLE_CLOUD_PROJECT missing (set one in backend/.env) — rows are embedded before the near-duplicate check, so nothing can be checked or inserted without it',
    );
    process.exit(2);
  }

  const app = await NestFactory.createApplicationContext(PoolRefreshStandaloneModule, {
    logger: ['warn', 'error'],
  });
  try {
    const supabase = app.get(SupabaseService);
    await run(new PoolRefreshSeeder(supabase, app.get(LlmService)), supabase);
  } catch (err) {
    if (!(err instanceof PoolRefreshAbortError)) throw err;
    console.error(`ABORT: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

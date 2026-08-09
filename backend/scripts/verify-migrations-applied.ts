#!/usr/bin/env npx ts-node
/* eslint-disable no-undef */
/**
 * Reconciles supabase/migrations/ against the migrations actually applied to
 * the database, BY NAME.
 *
 * Why by name, and why this script exists at all:
 *
 *   On 2026-08-06, 20260712000000_leaderboard_consent.sql was found unapplied
 *   25 days after it was authored. It had taken down all three direct-select
 *   leaderboards and left the RPC leaderboards publishing users who had never
 *   consented (App Store guideline 5.1.2).
 *
 *   Nobody noticed because there is no way to diff repo against database:
 *     repo   stamps AUTHOR-time versions   20260712000000_leaderboard_consent.sql
 *     ledger stamps APPLY-time versions    20260806182312  leaderboard_consent
 *   The two version spaces are fully decoupled, and the apply order differs
 *   from the authored order — so a gap in the middle is invisible. The `name`
 *   is the only field that correlates.
 *
 * Exit 1 if any repo migration has no corresponding applied row. Applied rows
 * with no repo file are reported as warnings (they are usually dashboard
 * hotfixes) but do not fail the run — they are drift in the other direction
 * and worth seeing.
 *
 * Run: npx ts-node scripts/verify-migrations-applied.ts   (from backend/)
 * CI:  add --skip-if-unconfigured so the job no-ops when secrets are absent.
 */
import { readdirSync } from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'supabase', 'migrations');
const FILENAME_RE = /^(\d{14})_(.+)\.sql$/;

/**
 * Repo slug -> the name it was actually applied under. Use only when a
 * migration was deliberately renamed between authoring and apply.
 */
const APPLIED_UNDER: Record<string, string> = {
  cleanup_commit_overloads: 'cleanup_commit_overloads_and_lock_duel_grant',
};

/**
 * Applied out-of-band (seeded by script or dashboard, so no ledger row exists).
 * Every entry MUST cite the evidence that the effect is really in the database
 * — otherwise this map becomes a place to hide exactly the bug we are hunting.
 */
const APPLIED_OUT_OF_BAND: Record<string, string> = {
  seed_ucl2026_pool:
    "68 rows present at generation_version='ucl2026-v1' (verified 2026-08-06)",
  enrich_ucl2026_pool:
    "enrichment folded into those same ucl2026-v1 rows (verified 2026-08-06)",
  genesis_baseline:
    'schema predates the migration chain; baseline reconstructs genesis state ' +
    'from the live catalog, effectively applied since inception — full-chain ' +
    'replay verified locally 2026-08-09',
};

interface AppliedRow {
  version: string;
  name: string;
}

function repoMigrations(): { version: string; name: string; file: string }[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .map((file) => {
      const m = FILENAME_RE.exec(file);
      if (!m) {
        console.error(`FAIL: ${file} does not match <14-digit>_<slug>.sql`);
        process.exit(1);
      }
      return { version: m[1], name: m[2], file };
    })
    .sort((a, b) => a.version.localeCompare(b.version));
}

async function main() {
  const skipIfUnconfigured = process.argv.includes('--skip-if-unconfigured');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    if (skipIfUnconfigured) {
      console.log(
        'SKIP: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — cannot reconcile against the database.',
      );
      return;
    }
    console.error(
      'FAIL: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (backend/.env or environment).',
    );
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await supabase.rpc('applied_migration_names');
  if (error) {
    console.error(`FAIL: applied_migration_names() RPC failed: ${error.message}`);
    console.error(
      '      Apply 20260806190000_applied_migration_names_rpc.sql first.',
    );
    process.exit(1);
  }

  const applied = (data ?? []) as AppliedRow[];
  const appliedNames = new Set(applied.map((r) => r.name));
  const repo = repoMigrations();

  const missing: typeof repo = [];
  const excused: { name: string; why: string }[] = [];

  for (const mig of repo) {
    if (appliedNames.has(mig.name)) continue;

    const alias = APPLIED_UNDER[mig.name];
    if (alias && appliedNames.has(alias)) {
      excused.push({ name: mig.name, why: `applied as '${alias}'` });
      continue;
    }
    const outOfBand = APPLIED_OUT_OF_BAND[mig.name];
    if (outOfBand) {
      excused.push({ name: mig.name, why: `out-of-band — ${outOfBand}` });
      continue;
    }
    missing.push(mig);
  }

  const repoNames = new Set(repo.map((m) => m.name));
  const aliased = new Set(Object.values(APPLIED_UNDER));
  const orphans = applied.filter(
    (r) => !repoNames.has(r.name) && !aliased.has(r.name),
  );

  console.log(
    `Checked ${repo.length} repo migrations against ${applied.length} applied rows.`,
  );

  if (excused.length > 0) {
    console.log(`\nExcused (${excused.length}) — documented exceptions:`);
    for (const e of excused) console.log(`  · ${e.name}: ${e.why}`);
  }

  if (orphans.length > 0) {
    console.log(
      `\nWARN: ${orphans.length} applied migration(s) have no file in supabase/migrations/.`,
    );
    console.log('      Applied straight to the database — the repo cannot rebuild this schema.');
    for (const o of orphans) console.log(`  · ${o.version}  ${o.name}`);
  }

  if (missing.length > 0) {
    console.error(`\nFAIL: ${missing.length} repo migration(s) were never applied:`);
    for (const m of missing) console.error(`  · ${m.file}`);
    console.error(
      '\nApply them, or — if one was applied under a different name / out of band —',
    );
    console.error(
      'add it to APPLIED_UNDER or APPLIED_OUT_OF_BAND in this script WITH evidence.',
    );
    process.exit(1);
  }

  console.log('\nOK: every repo migration is applied.');
}

main().catch((err) => {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

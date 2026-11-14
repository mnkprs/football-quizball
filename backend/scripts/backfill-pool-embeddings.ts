#!/usr/bin/env npx ts-node
/* eslint-disable no-undef, no-console */
/**
 * Backfill the `embedding` column on question_pool rows where it is NULL.
 *
 * Why this exists: the seed pipeline's semantic dedup used to silently skip
 * embedding on rate-limit / outage days, inserting rows with `embedding=NULL`.
 * The `find_near_duplicate_in_pool` RPC filters `embedding IS NOT NULL`, so
 * those rows became permanent blind spots — every future near-duplicate
 * against them slipped past dedup and got inserted too. Once the seed path
 * is patched to refuse null-embedding inserts, this script restores dedup
 * coverage for historical rows.
 *
 * Rows inserted by SQL also arrive with `embedding=NULL` — event-quiz seed
 * migrations (`npm run event-quiz:gen-migration`) and hand-authored pool
 * refreshes. Run this right after applying one of those.
 *
 * Thin CLI over PoolEmbeddingBackfillService (src/questions/), the single
 * implementation. PoolSeedService runs the same service per category before it
 * deduplicates, as a safety net for a forgotten manual run.
 *
 * Flags:
 *   --apply          actually write embeddings. Without this, dry-run only.
 *   --category X     limit to a single category (e.g. HISTORY).
 *   --limit N        cap at N rows (useful for testing).
 *   --batch-size N   questions per embedTexts call (default 20).
 *
 * Examples:
 *   npm run pool:backfill-embeddings                         # dry run, all rows
 *   npm run pool:backfill-embeddings -- --category HISTORY   # dry run, one cat
 *   npm run pool:backfill-embeddings -- --apply              # full run, writes
 *   npm run pool:backfill-embeddings -- --apply --limit 100  # small apply
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PoolEmbeddingBackfillService } from '../src/questions/pool-embedding-backfill.service';
import { readArgs } from './utils/script-args';

interface Args {
  apply: boolean;
  category: string | null;
  limit: number | null;
  batchSize: number;
}

function parseArgs(): Args {
  const a = readArgs();
  return {
    apply: a.has('--apply'),
    category: a.get('--category') ?? null,
    limit: a.getNumberOrNull('--limit'),
    batchSize: a.getNumber('--batch-size', 20),
  };
}

async function main() {
  const args = parseArgs();
  console.log('--- backfill-pool-embeddings ---');
  console.log(`  apply:      ${args.apply}`);
  console.log(`  category:   ${args.category ?? '(all)'}`);
  console.log(`  limit:      ${args.limit ?? '(none)'}`);
  console.log(`  batchSize:  ${args.batchSize}`);
  console.log('');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });
  const backfill = app.get(PoolEmbeddingBackfillService);

  console.log('Fetching rows with NULL embedding...');
  const rows = await backfill.findMissing({ category: args.category, limit: args.limit });
  console.log(`Found ${rows.length} rows needing embeddings.`);

  if (rows.length === 0) {
    console.log('Nothing to do.');
    await app.close();
    return;
  }

  const byCat = new Map<string, number>();
  for (const r of rows) byCat.set(r.category, (byCat.get(r.category) ?? 0) + 1);
  console.log('By category:');
  for (const [cat, n] of Array.from(byCat.entries()).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${cat.padEnd(20)} ${n}`);
  }
  console.log('');

  if (!args.apply) {
    console.log('DRY RUN — no writes. Sample rows:');
    for (const r of rows.slice(0, 5)) {
      console.log(`  ${r.id.slice(0, 8)}  [${r.category.padEnd(18)}]  ${(r.question?.question_text ?? '').slice(0, 70)}`);
    }
    console.log(`\nRe-run with --apply to write embeddings for ${rows.length} rows.`);
    await app.close();
    return;
  }

  const started = Date.now();
  // `rows` is passed through so the write covers exactly the rows listed above.
  const { ok, failed, failures } = await backfill.backfill({
    rows,
    batchSize: args.batchSize,
    onProgress: (p) => {
      const elapsedS = Math.max(Math.round((Date.now() - started) / 1000), 1);
      const perSec = p.ok / elapsedS;
      const rate = perSec > 0 ? perSec.toFixed(1) : '0.0';
      const remainingS = perSec > 0 ? Math.round((p.total - p.processed) / perSec) : 0;
      process.stdout.write(
        `\r  progress: ${p.processed}/${p.total}  ok=${p.ok}  failed=${p.failed}  rate=${rate}/s  eta=${remainingS}s     `,
      );
    },
  });
  console.log('');
  console.log('');
  console.log(`--- done in ${Math.round((Date.now() - started) / 1000)}s ---`);
  console.log(`  ok:     ${ok}`);
  console.log(`  failed: ${failed}`);
  if (failures.length > 0) {
    console.log('  Sample failures:');
    for (const f of failures.slice(0, 10)) {
      console.log(`    ${f.id.slice(0, 8)}  ${f.reason}`);
    }
  }

  await app.close();
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});

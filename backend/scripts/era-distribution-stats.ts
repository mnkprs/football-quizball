#!/usr/bin/env npx ts-node
/**
 * Prints era-bucket distribution of question_pool rows per (category, difficulty).
 *
 * Reads from the top-level `event_year` column on `question_pool` (authoritative
 * source). Falls back to `question.difficulty_factors.event_year` for rows that
 * only have it inline.
 *
 * Use to sanity-check that re-calibration shifted pre-1990 rows out of EASY/MEDIUM.
 *
 * Usage:
 *   npx ts-node backend/scripts/era-distribution-stats.ts
 *   npx ts-node backend/scripts/era-distribution-stats.ts --category=HISTORY
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';

const PAGE_SIZE = 1000;
const ERA_BUCKETS = ['<1990', '1990s', '2000s', '2010s', '2020s', 'unknown'] as const;
type EraBucket = (typeof ERA_BUCKETS)[number];

type Row = { category: string; difficulty: string; event_year: number | null; question: any };

function getArgValue(name: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(`${name}=`));
  return found?.split('=').slice(1).join('=');
}

function bucketOf(year: unknown): EraBucket {
  const n = typeof year === 'string' ? Number.parseInt(year, 10) : Number(year);
  if (!Number.isFinite(n)) return 'unknown';
  if (n < 1990) return '<1990';
  if (n < 2000) return '1990s';
  if (n < 2010) return '2000s';
  if (n < 2020) return '2010s';
  return '2020s';
}

type Counter = Record<EraBucket, number>;
function emptyCounter(): Counter {
  return { '<1990': 0, '1990s': 0, '2000s': 0, '2010s': 0, '2020s': 0, unknown: 0 };
}

async function main() {
  const categoryFilter = getArgValue('--category')?.toUpperCase();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  const supabase = app.get(SupabaseService);

  const counts: Record<string, Counter> = {};
  let offset = 0;
  let total = 0;

  while (true) {
    let query = supabase.client
      .from('question_pool')
      .select('category, difficulty, event_year, question')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (categoryFilter) query = query.eq('category', categoryFilter);
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    if (rows.length === 0) break;

    for (const row of rows) {
      total += 1;
      const key = `${row.category}/${row.difficulty}`;
      counts[key] = counts[key] ?? emptyCounter();
      const year = row.event_year ?? row.question?.difficulty_factors?.event_year;
      counts[key][bucketOf(year)] += 1;
    }

    if (rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  const sortedKeys = Object.keys(counts).sort();
  const header = ['slot', ...ERA_BUCKETS, 'total'].join('\t');
  console.log(header);
  for (const key of sortedKeys) {
    const c = counts[key];
    const slotTotal = ERA_BUCKETS.reduce((s, b) => s + c[b], 0);
    const row = [key, ...ERA_BUCKETS.map((b) => c[b].toString()), slotTotal.toString()].join('\t');
    console.log(row);
  }
  console.log(`\n[era-distribution] total rows scanned = ${total}`);

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

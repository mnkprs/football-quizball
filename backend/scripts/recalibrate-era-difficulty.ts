#!/usr/bin/env npx ts-node
/**
 * One-shot recalibration pass for question_pool difficulty based on event_year.
 *
 * Why: many legacy rows do NOT have inline `difficulty_factors` (they were
 * ingested via FLCC/admin backfills), so the existing
 * `migrate-question-pool-difficulty.ts` rejects them. Their authoritative
 * `event_year` lives in the top-level column.
 *
 * What this script does, per row:
 *   1. Reads top-level `event_year` column.
 *   2. If missing, attempts to infer from question_text via regex
 *      /\b(19[5-9]\d|20\d{2})\b/g (picks the latest match).
 *   3. Writes the inferred year back into the top-level `event_year` column.
 *   4. Applies the modern-era floor (mirrors logic in difficulty-scorer.service):
 *      - HISTORY / TOP_5: event_year < 1990 → at least HARD
 *      - All categories : event_year < 2000 → at least MEDIUM (no EASY)
 *   5. If difficulty would change, writes the new difficulty.
 *
 * GOSSIP, NEWS, LOGO_QUIZ are skipped — their difficulty is driven by other
 * factors (recency, popularity) and the era floor doesn't make sense for them.
 *
 * Usage:
 *   npx ts-node backend/scripts/recalibrate-era-difficulty.ts            # dry-run
 *   npx ts-node backend/scripts/recalibrate-era-difficulty.ts --verbose
 *   npx ts-node backend/scripts/recalibrate-era-difficulty.ts --apply
 *   npx ts-node backend/scripts/recalibrate-era-difficulty.ts --category=HISTORY --apply
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';
import {
  MODERN_ERA_EASY_FLOOR_YEARS,
  MODERN_ERA_HARD_FLOOR_YEARS,
} from '../src/questions/config/difficulty-scoring.config';
import { CURRENT_YEAR } from '../src/questions/config/difficulty.config';

const PAGE_SIZE = 1000;
const MIN_YEAR = 1900;
const MAX_YEAR = new Date().getFullYear() + 1;

const SKIP_CATEGORIES = new Set(['GOSSIP', 'NEWS', 'LOGO_QUIZ']);
const HARD_FLOOR_CATEGORIES = new Set(['HISTORY', 'TOP_5']);

type Difficulty = 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT';

type PoolRow = {
  id: string;
  category: string;
  difficulty: Difficulty;
  event_year: number | null;
  question: any;
};

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function getArgValue(name: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(`${name}=`));
  return found?.split('=').slice(1).join('=');
}

function inferEventYear(text: string | undefined): number | null {
  if (!text) return null;
  const matches = text.match(/\b(19[5-9]\d|20\d{2})\b/g);
  if (!matches || matches.length === 0) return null;
  let latest = 0;
  for (const m of matches) {
    const n = Number.parseInt(m, 10);
    if (n > latest && n <= MAX_YEAR) latest = n;
  }
  return latest >= MIN_YEAR ? latest : null;
}

function applyEraFloor(current: Difficulty, category: string, year: number): Difficulty {
  const age = CURRENT_YEAR - year;
  if (age < 0) return current;
  let next: Difficulty = current;
  if (next === 'EASY' && age >= MODERN_ERA_EASY_FLOOR_YEARS) next = 'MEDIUM';
  if (
    HARD_FLOOR_CATEGORIES.has(category) &&
    age >= MODERN_ERA_HARD_FLOOR_YEARS &&
    (next === 'EASY' || next === 'MEDIUM')
  ) {
    next = 'HARD';
  }
  return next;
}

async function main() {
  const apply = hasFlag('--apply');
  const verbose = hasFlag('--verbose');
  const categoryFilter = getArgValue('--category')?.toUpperCase();

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  const supabase = app.get(SupabaseService);

  let offset = 0;
  let total = 0;
  let skippedCategoryCount = 0;
  let yearInferredCount = 0;
  let yearUnresolvedCount = 0;
  let difficultyChangedCount = 0;
  let yearAppliedCount = 0;
  let difficultyAppliedCount = 0;

  console.log(`[recalibrate-era] mode=${apply ? 'APPLY' : 'DRY-RUN'} category=${categoryFilter ?? 'ALL'}`);

  while (true) {
    let query = supabase.client
      .from('question_pool')
      .select('id, category, difficulty, event_year, question')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (categoryFilter) query = query.eq('category', categoryFilter);
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as PoolRow[];
    if (rows.length === 0) break;

    for (const row of rows) {
      total += 1;

      if (SKIP_CATEGORIES.has(row.category)) {
        skippedCategoryCount += 1;
        continue;
      }

      let year: number | null =
        row.event_year !== null && row.event_year !== undefined && row.event_year >= MIN_YEAR && row.event_year <= MAX_YEAR
          ? row.event_year
          : null;
      let yearWasInferred = false;

      if (year === null) {
        year = inferEventYear(row.question?.question_text);
        if (year !== null) {
          yearInferredCount += 1;
          yearWasInferred = true;
        } else {
          yearUnresolvedCount += 1;
          continue;
        }
      }

      const newDifficulty = applyEraFloor(row.difficulty, row.category, year);
      const difficultyChanges = newDifficulty !== row.difficulty;

      if (difficultyChanges) difficultyChangedCount += 1;

      if (verbose && (yearWasInferred || difficultyChanges)) {
        const flag = difficultyChanges ? '[CHANGE]' : '[infer]';
        const text = (row.question?.question_text ?? '').slice(0, 60);
        console.log(
          `${flag} ${row.id.slice(0, 8)} ${row.category}/${row.difficulty}` +
            (difficultyChanges ? ` → ${newDifficulty}` : '') +
            ` year=${year}${yearWasInferred ? ' (inferred)' : ''} :: "${text}"`,
        );
      }

      if (!apply) continue;

      const updates: Record<string, unknown> = {};
      if (yearWasInferred) updates.event_year = year;
      if (difficultyChanges) updates.difficulty = newDifficulty;
      if (Object.keys(updates).length === 0) continue;

      const { error: updateError } = await supabase.client
        .from('question_pool')
        .update(updates)
        .eq('id', row.id);

      if (updateError) {
        console.error(`[error] ${row.id}: ${updateError.message}`);
        continue;
      }
      if (yearWasInferred) yearAppliedCount += 1;
      if (difficultyChanges) difficultyAppliedCount += 1;
    }

    if (rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  console.log('');
  console.log(`[recalibrate-era] summary:`);
  console.log(`  scanned=${total}`);
  console.log(`  skipped (GOSSIP/NEWS/LOGO_QUIZ)=${skippedCategoryCount}`);
  console.log(`  year inferred from text=${yearInferredCount}`);
  console.log(`  year still unresolved=${yearUnresolvedCount}`);
  console.log(`  difficulty would change=${difficultyChangedCount}`);
  if (apply) {
    console.log(`  applied year writes=${yearAppliedCount}`);
    console.log(`  applied difficulty writes=${difficultyAppliedCount}`);
  } else if (difficultyChangedCount > 0 || yearInferredCount > 0) {
    console.log(`  re-run with --apply to persist.`);
  }

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

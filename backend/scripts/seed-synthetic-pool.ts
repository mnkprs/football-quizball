/**
 * Seeds the LOCAL load-test stack with a synthetic question_pool that matches
 * production's draw-relevant shape: same (category, difficulty,
 * allowed_difficulties) bucket sizes, same used/unused split, jsonb padded to
 * the measured average byte sizes. Content is lorem — draw concurrency
 * behavior depends on row counts, sizes and flags, never on question text,
 * and no production data leaves production.
 *
 * Run (from worktree root):
 *   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=<local demo key> \
 *     npx ts-node --project backend/tsconfig.json loadtest-scratch/seed-synthetic-pool.ts
 *
 * REFUSES to run against anything that is not localhost.
 */
import { readFileSync } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { createClient } from '@supabase/supabase-js';

interface Bucket {
  category: string;
  difficulty: string;
  allowed: string[];
  rows: number;
  unused: number;
  qb: number; // avg question jsonb bytes
  tb: number; // avg translations jsonb bytes
}

const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
if (!/127\.0\.0\.1|localhost/.test(url)) {
  console.error('REFUSING: SUPABASE_URL is not a localhost stack. This seeder is for the disposable load-test DB only.');
  process.exit(1);
}
if (!key) {
  console.error('SUPABASE_SERVICE_ROLE_KEY not set.');
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

function pad(target: number, base: string): string {
  // Pads a lorem string until the JSON-encoded size is roughly `target` bytes.
  const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor ';
  let s = base;
  while (s.length < Math.max(0, target - 120)) s += filler;
  return s;
}

function makeQuestion(b: Bucket, i: number) {
  const qid = randomUUID();
  const isLogo = b.category === 'LOGO_QUIZ';
  const question: Record<string, unknown> = {
    question_text: pad(b.qb, `Synthetic ${b.category}/${b.difficulty} question #${i} — `),
    correct_answer: `Answer-${i}`,
    wrong_choices: [`Wrong-${i}-a`, `Wrong-${i}-b`, `Wrong-${i}-c`],
    explanation: `Synthetic explanation ${i}.`,
  };
  const translations =
    b.tb > 20
      ? { el: { question_text: pad(b.tb, `Συνθετική ερώτηση ${i} — `) } }
      : {};
  return {
    id: qid,
    category: b.category,
    difficulty: b.difficulty,
    allowed_difficulties: b.allowed,
    question,
    translations,
    used: false, // flipped for the used-split below
    question_elo: 800 + Math.floor(Math.random() * 900),
    image_url: isLogo ? `https://example.invalid/crest-${i}.png` : null,
    source_url: null,
    generation_version: 'loadtest-synthetic-v1',
  };
}

async function main() {
  const dist: Bucket[] = JSON.parse(
    readFileSync(path.join(__dirname, 'pool-distribution.json'), 'utf8'),
  );

  let total = 0;
  const rows: ReturnType<typeof makeQuestion>[] = [];
  const usedIds: string[] = [];
  for (const b of dist) {
    for (let i = 0; i < b.rows; i++) {
      const row = makeQuestion(b, total + i);
      rows.push(row);
      // First (rows - unused) rows of each bucket are marked used, matching prod.
      if (i < b.rows - b.unused) usedIds.push(row.id);
    }
    total += b.rows;
  }
  console.log(`Generated ${rows.length} rows (${usedIds.length} to mark used).`);

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from('question_pool').insert(rows.slice(i, i + 500));
    if (error) {
      console.error(`insert batch @${i} failed: ${error.message}`);
      process.exit(1);
    }
    process.stdout.write(`\rinserted ${Math.min(i + 500, rows.length)}/${rows.length}`);
  }
  console.log();

  for (let i = 0; i < usedIds.length; i += 1000) {
    const { error } = await supabase
      .from('question_pool')
      .update({ used: true, used_at: new Date().toISOString() })
      .in('id', usedIds.slice(i, i + 1000));
    if (error) {
      console.error(`used-flag batch @${i} failed: ${error.message}`);
      process.exit(1);
    }
  }

  // A few live news questions so draw_board's NEWS tail has something to select.
  const news = Array.from({ length: 6 }, (_, i) => ({
    id: randomUUID(),
    question: {
      question_text: `Synthetic news question ${i}`,
      correct_answer: `N-${i}`,
      wrong_choices: ['a', 'b', 'c'],
    },
    translations: {},
    expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
  }));
  const { error: newsErr } = await supabase.from('news_questions').insert(news);
  if (newsErr) console.warn(`news insert failed (non-fatal for duel tests): ${newsErr.message}`);

  const { count } = await supabase
    .from('question_pool')
    .select('*', { count: 'exact', head: true });
  console.log(`question_pool now holds ${count} rows. Seed complete.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});

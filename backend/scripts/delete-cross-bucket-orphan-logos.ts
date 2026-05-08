/**
 * One-shot: delete .webp files for 11 cross-bucket duplicate logo slugs that
 * were removed from question_pool and footy-logos.json on 2026-05-09.
 *
 * Each kept canonical slug (league bucket) was preserved; these 11 orphan slugs
 * (clubs bucket) had their DB rows deleted and their storage objects are now
 * unreferenced. Removes both originals/<slug>.webp and erasures/<slug>/*.webp.
 *
 * Usage:
 *   npx ts-node scripts/delete-cross-bucket-orphan-logos.ts --dry-run
 *   npx ts-node scripts/delete-cross-bucket-orphan-logos.ts
 */
import { createClient } from '@supabase/supabase-js';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const BUCKET = 'logo-quiz';

const ORPHAN_SLUGS = [
  'santos',
  'paris-saint-germain',
  'amiens',
  'cesena',
  'frosinone',
  'verona',
  'le-mans',
  'nancy',
  'ohiggins',
  'pau',
  'bastia',
];

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  const targets: string[] = [];
  for (const slug of ORPHAN_SLUGS) {
    targets.push(`originals/${slug}.webp`);
    const { data } = await supabase.storage.from(BUCKET).list(`erasures/${slug}`);
    for (const f of data ?? []) {
      if (f.name.endsWith('.webp')) targets.push(`erasures/${slug}/${f.name}`);
    }
  }

  console.log(`Targets: ${targets.length} files`);
  targets.forEach((p) => console.log(`  ${p}`));

  if (dryRun) {
    console.log('\nDry run — nothing deleted.');
    return;
  }

  const { data, error } = await supabase.storage.from(BUCKET).remove(targets);
  if (error) {
    console.error('✗ Remove error:', error.message);
    process.exit(1);
  }
  console.log(`\n✓ Deleted ${data?.length ?? 0}/${targets.length} files`);
}

main().catch((e) => {
  console.error('✗ FAILED:', e.message);
  process.exit(1);
});

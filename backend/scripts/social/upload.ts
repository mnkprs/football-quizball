/**
 * Publishes a rendered batch to Supabase Storage so schedulers can reach the
 * images. Buffer (and Meta's Graph API underneath it) fetches media by URL —
 * neither accepts a local file — so every slide needs a public home first.
 *
 * Usage:
 *   npm run social:upload                 # newest batch
 *   npm run social:upload -- 2026-08-06   # a specific batch
 *
 * Writes publicUrl back into the batch's manifest.json, which is what the
 * queueing step reads.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { OUT_ROOT } from './pick';

const BUCKET = 'social';

interface ManifestItem {
  kind: 'logo' | 'question';
  sourceId: string;
  dir: string;
  slides: string[];
  captions: { instagram: string; tiktok: string };
  label: string;
  /** Filled in by this script. */
  slideUrls?: string[];
}

interface Manifest {
  batchId: string;
  format: string;
  tier: string;
  items: ManifestItem[];
}

function newestBatch(): string {
  const batches = fs
    .readdirSync(OUT_ROOT)
    .filter((d) => fs.existsSync(path.join(OUT_ROOT, d, 'manifest.json')))
    .sort();
  if (!batches.length) throw new Error(`No rendered batches in ${OUT_ROOT}`);
  return batches[batches.length - 1];
}

async function ensureBucket(db: SupabaseClient): Promise<void> {
  const { data, error } = await db.storage.listBuckets();
  if (error) throw new Error(`listBuckets failed: ${error.message}`);
  if (data.some((b) => b.name === BUCKET)) return;

  process.stdout.write(`Creating public bucket '${BUCKET}'…\n`);
  const { error: createError } = await db.storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: '10MB',
    allowedMimeTypes: ['image/png', 'image/jpeg', 'video/mp4'],
  });
  if (createError) throw new Error(`createBucket failed: ${createError.message}`);
}

async function main(): Promise<void> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (backend/.env)');
  }
  const db = createClient(url, key, { auth: { persistSession: false } });

  const batchId = process.argv[2] ?? newestBatch();
  const batchDir = path.join(OUT_ROOT, batchId);
  const manifestPath = path.join(batchDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`No manifest at ${manifestPath}`);

  const manifest: Manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  await ensureBucket(db);

  process.stdout.write(`Uploading batch ${batchId} (${manifest.items.length} items)…\n`);

  for (const item of manifest.items) {
    const urls: string[] = [];
    for (const slide of item.slides) {
      const localPath = path.join(batchDir, item.dir, slide);
      const objectPath = `${batchId}/${item.dir}/${slide}`;

      const { error } = await db.storage
        .from(BUCKET)
        .upload(objectPath, fs.readFileSync(localPath), {
          contentType: 'image/png',
          upsert: true, // re-running a batch should refresh, not fail
        });
      if (error) throw new Error(`upload ${objectPath} failed: ${error.message}`);

      urls.push(db.storage.from(BUCKET).getPublicUrl(objectPath).data.publicUrl);
    }
    item.slideUrls = urls;
    process.stdout.write(`  ✓ ${item.label}\n`);
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  process.stdout.write(`\nDone — public URLs written to ${manifestPath}\n`);
}

main().catch((err) => {
  process.stderr.write(`\n${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});

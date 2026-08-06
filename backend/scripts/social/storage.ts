/**
 * Shared Supabase Storage access for the social pipeline.
 *
 * Both the rendered slides and the posted-ledger live in one public bucket.
 * The ledger has to be remote rather than a local file: a scheduled CI run
 * starts from a fresh checkout, and a local ledger would make every run pick
 * the same "most popular" clubs forever.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const BUCKET = 'social';

/** Ledger object key inside the bucket. */
export const LEDGER_OBJECT = 'ledger.json';

export function supabaseClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (backend/.env)');
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

const BUCKET_OPTIONS = {
  public: true,
  fileSizeLimit: '10MB',
  // JSON is here for the ledger; without it Storage rejects the upload.
  allowedMimeTypes: ['image/png', 'image/jpeg', 'video/mp4', 'application/json'],
};

export async function ensureBucket(db: SupabaseClient): Promise<void> {
  const { data, error } = await db.storage.listBuckets();
  if (error) throw new Error(`listBuckets failed: ${error.message}`);

  if (!data.some((b) => b.name === BUCKET)) {
    const { error: createError } = await db.storage.createBucket(BUCKET, BUCKET_OPTIONS);
    if (createError) throw new Error(`createBucket failed: ${createError.message}`);
    return;
  }

  // Reconcile: a bucket created by an earlier version may not allow every type
  // we now need, and Storage validates against the bucket, not the request.
  const { error: updateError } = await db.storage.updateBucket(BUCKET, BUCKET_OPTIONS);
  if (updateError) throw new Error(`updateBucket failed: ${updateError.message}`);
}

export interface Ledger {
  questions: string[];
  logos: string[];
}

const EMPTY: Ledger = { questions: [], logos: [] };

/**
 * Missing ledger (first ever run) is normal and yields an empty one.
 *
 * Deliberately NOT using storage.download(): that reads through Supabase's CDN
 * cache, so a ledger written moments earlier still reads back stale — which
 * would silently reissue content the previous run just used. Fetching the
 * public URL with a cache-buster is the only reliably fresh read.
 */
export async function loadLedger(db: SupabaseClient): Promise<Ledger> {
  const { publicUrl } = db.storage.from(BUCKET).getPublicUrl(LEDGER_OBJECT).data;
  try {
    const res = await fetch(`${publicUrl}?cb=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return { ...EMPTY };
    const parsed = (await res.json()) as Partial<Ledger>;
    return { questions: parsed.questions ?? [], logos: parsed.logos ?? [] };
  } catch {
    return { ...EMPTY };
  }
}

/** Merges the newly-used ids into the stored ledger and writes it back. */
export async function appendLedger(
  db: SupabaseClient,
  questionIds: string[],
  logoSlugs: string[],
): Promise<void> {
  await ensureBucket(db);
  const current = await loadLedger(db);
  const merged: Ledger = {
    questions: Array.from(new Set([...current.questions, ...questionIds])),
    logos: Array.from(new Set([...current.logos, ...logoSlugs])),
  };

  const { error } = await db.storage
    .from(BUCKET)
    .upload(LEDGER_OBJECT, Buffer.from(JSON.stringify(merged, null, 2)), {
      contentType: 'application/json',
      upsert: true,
      // The ledger is mutable state, never a cacheable asset.
      cacheControl: '0',
    });
  if (error) throw new Error(`ledger upload failed: ${error.message}`);
}

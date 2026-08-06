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

/** Missing ledger (first ever run) is normal and yields an empty one. */
export async function loadLedger(db: SupabaseClient): Promise<Ledger> {
  const { data, error } = await db.storage.from(BUCKET).download(LEDGER_OBJECT);
  if (error || !data) return { ...EMPTY };
  try {
    const parsed = JSON.parse(await data.text());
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
    });
  if (error) throw new Error(`ledger upload failed: ${error.message}`);
}

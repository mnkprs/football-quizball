/**
 * Helpers for narrowing Postgres error shapes from the Supabase client.
 * The client surfaces errors as plain objects with a `code` field rather
 * than Error instances, so instanceof checks are insufficient.
 */

export function isPostgresUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === '23505') return true;
  if (typeof e.message === 'string') {
    const m = e.message.toLowerCase();
    return m.includes('unique') || m.includes('duplicate');
  }
  return false;
}

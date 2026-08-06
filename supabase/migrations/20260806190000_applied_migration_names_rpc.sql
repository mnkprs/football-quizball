-- Read-only accessor for the migration ledger, so CI can reconcile the repo
-- against what is actually applied.
--
-- Why this exists: on 2026-08-06, 20260712000000_leaderboard_consent.sql was
-- found unapplied 25 days after it was authored. It took down all three
-- direct-select leaderboards (PostgREST 400 on a missing column, swallowed
-- into an empty array) AND left the RPC leaderboards publishing users who had
-- never consented — the App Store 5.1.2 issue that migration exists to fix.
--
-- It went unnoticed because there is no way to diff repo against database:
--   * the repo stamps AUTHOR-time versions   (20260712000000_leaderboard_consent.sql)
--   * the ledger stamps APPLY-time versions  (20260806182312 leaderboard_consent)
-- Versions are fully decoupled and the apply order differs from the authored
-- order, so a gap is invisible. Only the `name` correlates.
--
-- `supabase_migrations` is not in PostgREST's exposed schemas, so supabase-js
-- cannot read it directly. This SECURITY DEFINER wrapper in `public` is the
-- narrowest possible bridge: it exposes nothing but migration identifiers, and
-- only to service_role (the audit script runs with the service key; no client
-- ever calls this).

CREATE OR REPLACE FUNCTION public.applied_migration_names()
RETURNS TABLE (version text, name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.version, m.name
  FROM supabase_migrations.schema_migrations m
  ORDER BY m.version;
$$;

COMMENT ON FUNCTION public.applied_migration_names() IS
  'Applied migration (version, name) pairs. Read-only, service_role only. Used by backend/scripts/verify-migrations-applied.ts to detect repo migrations that were never applied.';

REVOKE EXECUTE ON FUNCTION public.applied_migration_names() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.applied_migration_names() TO service_role;

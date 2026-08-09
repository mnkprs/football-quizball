-- ============================================================================
-- BACKFILL of a dashboard-applied migration (no repo file existed).
-- Applied in production as (20260525145609, revoke_anon_security_definer_execute)
-- — the version/name pair in supabase_migrations.schema_migrations.
-- Reconstructed 2026-08-09 from the live catalog; see also
-- docs/ops/2026-08-09-db-load-test-report.md (finding 5, orphan migrations).
--
-- INTENT (from the name + the 2026-05 security-hardening era): strip EXECUTE
-- from anon and PUBLIC on the SECURITY DEFINER functions that existed at
-- 2026-05-25. The exact SQL run in the dashboard is unrecoverable; a generic
-- sweep over pg_proc reproduces the effect at this point in the chain and
-- converges — later migrations manage their own grants (and the broader
-- 20260618000000_security_quick_wins / 20260622000000_db_hygiene_cleanup
-- sweeps re-assert the posture chain-wide).
-- ============================================================================

DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', fn.sig);
  END LOOP;
END;
$$;

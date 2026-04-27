-- Harden every SECURITY DEFINER function in the public schema by pinning
-- search_path to "public, pg_temp".
--
-- Why: A SECURITY DEFINER function runs with the owner's privileges. If an
-- attacker can prepend a schema (or create a same-named object in a schema
-- that appears earlier in search_path), they can hijack what looks like a
-- call to e.g. "profiles" or "auth.uid()" and execute arbitrary code as the
-- function owner. Pinning search_path prevents that.
--
-- This codebase has ~60 SECURITY DEFINER functions across ~66 migrations.
-- Listing them all by signature would be brittle (many are redefined across
-- migrations and several are overloaded). Instead this migration loops over
-- pg_proc and patches every SECURITY DEFINER function in `public` whose
-- proconfig does not already include a search_path setting.
--
-- This is idempotent: re-running it is a no-op because functions already
-- carrying search_path in proconfig are filtered out.

DO $$
DECLARE
  r record;
  sig text;
BEGIN
  FOR r IN
    SELECT
      n.nspname                                               AS schema_name,
      p.proname                                               AS func_name,
      pg_catalog.pg_get_function_identity_arguments(p.oid)    AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef = true
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg
        WHERE cfg LIKE 'search_path=%'
      )
  LOOP
    sig := format('%I.%I(%s)', r.schema_name, r.func_name, r.args);
    EXECUTE format(
      'ALTER FUNCTION %s SET search_path = public, pg_temp',
      sig
    );
    RAISE NOTICE 'Pinned search_path on %', sig;
  END LOOP;
END
$$;

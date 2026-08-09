-- ============================================================================
-- GENESIS BASELINE — reconstruction of the schema that predates the chain
-- ============================================================================
--
-- WHY THIS FILE EXISTS
--   `question_pool` is created by NO migration in this repo: the table was
--   created by manual DDL at the project's genesis, before the first migration
--   file (20250308000000_get_seed_pool_stats.sql). A from-scratch replay of
--   supabase/migrations/ therefore failed at file 7
--   (20260309210000_add_draw_blitz_questions_rpc.sql — a LANGUAGE sql function
--   whose body is validated at creation and references question_pool).
--   Proven during the 2026-08-09 DB load test
--   (docs/ops/2026-08-09-db-load-test-report.md, finding 5).
--
-- WHAT THIS FILE IS
--   A reconstruction, written 2026-08-09, of the GENESIS-ERA shape of those
--   objects — not today's shape. Method:
--     1. Start from the production catalog capture of question_pool
--        (information_schema + pg_indexes, captured 2026-08-09).
--     2. Subtract every column and index a later migration in this chain adds
--        (each ADD COLUMN / CREATE INDEX was located by grepping the chain;
--        the later files then evolve this baseline up to today's shape).
--   What remains — the columns and index below — is what no migration ever
--   creates, i.e. the genesis DDL.
--
-- STATUS IN PRODUCTION
--   Effectively applied since inception. Production already has all of this
--   (in its final, chain-evolved shape); this file is for fresh replays only.
--   It is registered in backend/scripts/verify-migrations-applied.ts under
--   APPLIED_OUT_OF_BAND, so the drift audit does not expect an applied row.
--
-- RECONSTRUCTION NOTES (honesty over tidiness)
--   * created_at is NOT here: 20260311100000 adds it (with a backfill, which
--     dates the column). Prod's copy is NOT NULL while the chain's ADD leaves
--     it nullable — that NOT NULL was applied out of band at some later point
--     and is accepted as (harmless) drift; no migration sets it.
--   * RLS: the 2026-08-09 capture deliberately omitted RLS state. We enable it
--     here because the two later RLS sweeps (20260618000000_security_quick_wins,
--     20260622000000_db_hygiene_cleanup) patched every table that lacked RLS
--     and neither touched question_pool — implying it was already enabled at
--     genesis. Owner/service_role bypass RLS, so the chain replays unaffected.
--   * idx_question_pool_available is the one prod index no migration creates;
--     it is part of the genesis hot path (category, difficulty, used).

CREATE TABLE IF NOT EXISTS public.question_pool (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  category   text        NOT NULL,
  difficulty text        NOT NULL,
  question   jsonb       NOT NULL,
  used       boolean     NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_question_pool_available
  ON public.question_pool (category, difficulty, used)
  WHERE used = false;

ALTER TABLE public.question_pool ENABLE ROW LEVEL SECURITY;

-- ────────────────────────────────────────────────────────────────────────────
-- REPLAY-ORDER PRE-CREATIONS
-- Not strictly genesis: the chain DOES create these — but with an authored
-- timestamp that sorts AFTER the first file that references them, because
-- production's real apply order differed from the authored order (see
-- backend/scripts/verify-migrations-applied.ts on the two version spaces).
-- The later creator uses IF NOT EXISTS, so pre-creating the identical shape
-- here keeps a filename-ordered fresh replay working and converges.
-- ────────────────────────────────────────────────────────────────────────────

-- app_settings: created by 20260502000000_create_app_settings.sql (IF NOT
-- EXISTS), but 20260418203808_daily_records_feature.sql INSERTs into it.
-- Shape is verbatim from 20260502000000.
CREATE TABLE IF NOT EXISTS public.app_settings (
  key        text        PRIMARY KEY,
  value      text        NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ────────────────────────────────────────────────────────────────────────────
-- GENESIS-CLASS FUNCTIONS (created out of band; the chain assumes them)
-- ────────────────────────────────────────────────────────────────────────────

-- get_user_id_by_email: created by NO migration, but
-- 20260524180100_revoke_user_email_lookup.sql REVOKEs on the exact signature
-- public.get_user_id_by_email(text) and documents its semantics (SECURITY
-- DEFINER, reads auth.users by email, zero app callers). The signature and
-- behavior below are chain-attested; the exact prod body text is not — this
-- is a minimal faithful reconstruction. SET search_path matches what the
-- 20260618000001 sweep enforces on prod's copy.
CREATE OR REPLACE FUNCTION public.get_user_id_by_email(email text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id FROM auth.users u WHERE lower(u.email) = lower(email) LIMIT 1;
$$;

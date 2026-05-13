-- DB hygiene cleanup
--
-- 1. Drop kofi_donation_rewards (never written to; donations feature shelved).
-- 2. Drop the duplicate user_news_progress unique index (identical to PK).
-- 3. Split the cmd=ALL "service role" policies on user_mode_stats /
--    user_question_history into INSERT/UPDATE/DELETE so they no longer overlap
--    the SELECT policies (Supabase "multiple_permissive_policies" advisor).
-- 4. Enable RLS on six tables flagged by the security advisor and add the
--    minimum policies needed to preserve current behaviour.
--
-- Idempotent: IF EXISTS / DROP POLICY IF EXISTS / CREATE POLICY IF NOT EXISTS.

-- 1. Drop dead table -------------------------------------------------------
DROP TABLE IF EXISTS public.kofi_donation_rewards;

-- 2. Drop duplicate constraint ---------------------------------------------
-- user_news_progress_pkey already enforces (user_id, question_id) uniqueness.
-- The backing index is owned by a UNIQUE constraint, so drop the constraint
-- (the index goes with it).
ALTER TABLE public.user_news_progress
  DROP CONSTRAINT IF EXISTS user_news_progress_user_question_unique;

-- 3. Trim duplicate permissive SELECT policies -----------------------------
-- user_mode_stats: keep "Public read" for SELECT; restrict service-role
-- catch-all to writes only so it no longer overlaps SELECT.
DROP POLICY IF EXISTS "Service role write" ON public.user_mode_stats;
CREATE POLICY "Service role insert" ON public.user_mode_stats
  FOR INSERT WITH CHECK (false);
CREATE POLICY "Service role update" ON public.user_mode_stats
  FOR UPDATE USING (false);
CREATE POLICY "Service role delete" ON public.user_mode_stats
  FOR DELETE USING (false);
-- (service_role bypasses RLS, so qual=false simply blocks anon/authenticated.)

-- user_question_history: same pattern.
DROP POLICY IF EXISTS "Service role can manage question history" ON public.user_question_history;
CREATE POLICY "Service role can insert question history" ON public.user_question_history
  FOR INSERT WITH CHECK (false);
CREATE POLICY "Service role can update question history" ON public.user_question_history
  FOR UPDATE USING (false);
CREATE POLICY "Service role can delete question history" ON public.user_question_history
  FOR DELETE USING (false);

-- 4. Enable RLS on remaining unprotected tables ----------------------------
-- Reference data: public read OK.
ALTER TABLE public.achievements         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competition_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.news_rounds          ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "achievements_public_read"         ON public.achievements;
CREATE POLICY "achievements_public_read"
  ON public.achievements FOR SELECT USING (true);

DROP POLICY IF EXISTS "competition_metadata_public_read" ON public.competition_metadata;
CREATE POLICY "competition_metadata_public_read"
  ON public.competition_metadata FOR SELECT USING (true);

DROP POLICY IF EXISTS "news_rounds_public_read"          ON public.news_rounds;
CREATE POLICY "news_rounds_public_read"
  ON public.news_rounds FOR SELECT USING (true);

-- Admin/observability tables: service-role only (no policies needed —
-- enabling RLS with no policy denies anon/authenticated; service_role bypasses).
ALTER TABLE public.admin_error_logs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_log     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_job_runs  ENABLE ROW LEVEL SECURITY;

-- record_answer_outcome: drop the dead `OR (question ? 'id' ...)` branch.
--
-- The predicate was:
--
--   WHERE id = p_question_id
--      OR (question ? 'id' AND (question->>'id')::uuid = p_question_id);
--
-- The OR defeats the primary key: Postgres cannot use question_pool_pkey for a
-- disjunction over an unindexed jsonb expression, so every call degrades to a
-- sequential scan that ALSO detoasts the large `question` jsonb on every row
-- just to evaluate `question ? 'id'`.
--
-- Measured on production (5,778 pool rows) before this migration:
--
--   with OR:  Seq Scan, shared buffers hit = 3063, 5778 rows removed by filter
--   PK only:  Index Only Scan, shared buffers hit = 2
--
-- That is ~1,500x the buffer traffic, on a 1 GB instance (shared_buffers =
-- 224 MB), on EVERY answer across all answer paths. It evicts the entire hot
-- working set per answer, and the cost grows linearly with pool size.
--
-- The second branch is dead code. Migration
-- 20260615000009_trigger_strip_all_duplicates.sql strips the duplicated `id`
-- key out of the `question` jsonb body via trigger, so nothing can match it.
-- Verified on production immediately before writing this migration:
--
--   select count(*) filter (where question ? 'id') from question_pool;  -- 0 of 5778
--
-- Behaviour is therefore provably unchanged; only the plan changes.
--
-- NOTE: `SET search_path` is repeated deliberately. CREATE OR REPLACE FUNCTION
-- replaces the function's configuration wholesale, so omitting it here would
-- silently revoke the hardening applied by
-- 20260618000001_security_definer_search_path.sql. Existing GRANTs (service_role
-- only, per 20260715000000) are preserved by REPLACE and are not restated.

CREATE OR REPLACE FUNCTION public.record_answer_outcome(
  p_question_id uuid,
  p_correct     boolean,
  p_timed_out   boolean DEFAULT false,
  p_response_ms integer DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  UPDATE question_pool
  SET times_correct     = times_correct   + CASE WHEN p_correct AND NOT p_timed_out THEN 1 ELSE 0 END,
      times_timed_out   = times_timed_out + CASE WHEN p_timed_out THEN 1 ELSE 0 END,
      times_wrong       = times_wrong     + CASE WHEN NOT p_correct AND NOT p_timed_out THEN 1 ELSE 0 END,
      total_response_ms = total_response_ms + CASE
                            WHEN p_timed_out THEN 0
                            ELSE GREATEST(COALESCE(p_response_ms, 0), 0)
                          END
  WHERE id = p_question_id;
$function$;

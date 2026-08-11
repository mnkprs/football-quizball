-- Thread elo_games into the draw payload (question-Elo flag prereq 1/3 —
-- adversarial review of PR #358; the ENABLE_QUESTION_ELO_LOOP flag stays OFF,
-- this makes the future flip safe).
--
-- The flag-gated read path (SoloService.submitAnswer) steers player ELO by the
-- served question's LEARNED question_elo, but the draw payload carried no
-- elo_games, so the read had no way to shrink an immature rating back toward
-- its band seed. The backend now blends
--   effective = bandSeed + (learned - bandSeed) * min(1, elo_games / 30)
-- (MATURE_ELO_GAMES = 30; shrinkProvisionalQuestionElo in
-- backend/src/questions/config/question-elo.config.ts), which needs elo_games
-- alongside question_elo on every drawn row.
--
-- Body reproduced verbatim from 20260627000000_logo_quiz_replayable_ignore_used
-- (the current definition — the LOGO_QUIZ-replayable variant) with exactly two
-- additions:
--   * elo_games integer in RETURNS TABLE, directly after question_elo
--   * qp.elo_games selected/returned in the same position
--
-- DROP + CREATE (not OR REPLACE): adding an OUT column changes the return
-- type, which CREATE OR REPLACE refuses. The DROP resets ACLs to Postgres'
-- default PUBLIC EXECUTE, so the service-role-only grant enforced by the
-- 20260811010000 sweep is re-applied explicitly below.
DROP FUNCTION IF EXISTS public.draw_questions(text, text, integer, text[], integer);
CREATE FUNCTION public.draw_questions(p_category text, p_difficulty text, p_count integer DEFAULT 1, p_exclude_ids text[] DEFAULT NULL::text[], p_max_elo integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, elo_games integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.question, qp.question_elo, qp.elo_games, qp.image_url, qp.source_url,
           COALESCE(qp.translations, '{}'::jsonb) AS translations
    FROM question_pool qp
    WHERE (p_category = 'LOGO_QUIZ' OR qp.used = false)  -- LOGO_QUIZ is replayable; others gate on used
      AND qp.category = p_category
      AND p_difficulty = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]))
      AND (p_max_elo IS NULL OR qp.question_elo IS NULL OR qp.question_elo <= p_max_elo)
      AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0 OR NOT (qp.id::text = ANY(p_exclude_ids)))
    ORDER BY random()
    LIMIT p_count
    FOR UPDATE
  ),
  updated AS (
    UPDATE question_pool qp
    SET used          = true,
        used_at       = now(),
        times_shown   = times_shown + 1,
        last_shown_at = now()
    FROM drawn d
    WHERE qp.id = d.id
      AND qp.category != 'NEWS'
      AND qp.category != 'LOGO_QUIZ'                   -- don't consume the recycle cursor for replayable logos
  )
  SELECT d.id, d.category::text, p_difficulty, d.question, d.translations,
         d.question_elo, d.elo_games, d.image_url, d.source_url FROM drawn d;
END;
$function$;

-- Re-pin the ACL the DROP just reset (mirrors the 20260811010000 sweep: the
-- backend calls this via service_role; no client caller exists).
REVOKE EXECUTE ON FUNCTION public.draw_questions(text, text, integer, text[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.draw_questions(text, text, integer, text[], integer)
  TO service_role;

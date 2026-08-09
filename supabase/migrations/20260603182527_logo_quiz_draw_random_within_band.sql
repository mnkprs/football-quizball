-- ============================================================================
-- BACKFILL of a dashboard-applied migration (no repo file existed).
-- Applied in production as (20260603182527, logo_quiz_draw_random_within_band)
-- — the version/name pair in supabase_migrations.schema_migrations.
-- Reconstructed 2026-08-09 from the live catalog; see also
-- docs/ops/2026-08-09-db-load-test-report.md (finding 5, orphan migrations).
--
-- The hotfix's signature change: draw LOGO_QUIZ questions uniformly at random
-- WITHIN the elo band (ORDER BY random()) instead of closest-to-target-first
-- (ORDER BY ABS(question_elo - p_target_elo)) as 20260429000000 had it.
--
-- Replay notes — this is a PLAUSIBLE INTERMEDIATE, not the verbatim prod text:
-- the exact SQL run in the dashboard is unrecoverable, and the CURRENT prod
-- definition of draw_logo_questions_by_elo post-dates this hotfix (it returns
-- promoted image_url/source_url columns from 20260615000001 and no longer
-- marks logos used, per the 20260627000000 replayable change). This backfill
-- therefore keeps the 20260429000000-era return type and used-marking —
-- CREATE OR REPLACE over that era's function requires the same return type —
-- and changes only the ordering. Later chain files (20260615000002/6/8,
-- 20260627000000) redefine the function and converge the final replayed state
-- to today's prod definition.
-- ============================================================================

CREATE OR REPLACE FUNCTION draw_logo_questions_by_elo(
  p_target_elo integer,
  p_range integer DEFAULT 200,
  p_count integer DEFAULT 1,
  p_exclude_ids text[] DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  category text,
  difficulty text,
  question jsonb,
  translations jsonb,
  question_elo integer
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.difficulty, qp.question,
           COALESCE(qp.translations, '{}'::jsonb) AS translations,
           qp.question_elo
    FROM question_pool qp
    WHERE qp.used = false
      AND qp.category = 'LOGO_QUIZ'
      AND qp.question_elo IS NOT NULL
      AND qp.question_elo BETWEEN (p_target_elo - p_range) AND (p_target_elo + p_range)
      AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
           OR NOT ((qp.question->>'id') = ANY(p_exclude_ids)))
    ORDER BY random()
    LIMIT p_count
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE question_pool qp SET used = true FROM drawn d WHERE qp.id = d.id
  )
  SELECT d.id, d.category::text, d.difficulty::text, d.question, d.translations, d.question_elo
  FROM drawn d;
END;
$$;

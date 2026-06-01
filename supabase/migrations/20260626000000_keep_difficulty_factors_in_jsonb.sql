-- Forward-fix: stop stripping difficulty_factors from the question jsonb.
--
-- Root cause of lost re-scorability: Phase 2A (pool-seed insert) and Phase 2D
-- (this trigger) both removed difficulty_factors from the question jsonb on the
-- belief its fields were "already promoted to columns". But fame_score was only
-- ever INTENDED to map to popularity_score and that wiring was never built, and
-- the competition string has no column at all. So the strip deleted the only
-- durable copy of fame_score + competition, and MigratePoolDifficultyService
-- (which scores from question.difficulty_factors) became a no-op on the pool.
--
-- difficulty_factors is server-only: QuestionsService.getQuestionById strips it
-- (with raw_score / allowedDifficulties) before any question reaches a client, so
-- keeping it in storage has zero client exposure. It is NOT a true duplicate of a
-- column (unlike id/category/difficulty/points/source_url/image_url), so it must
-- live here to keep questions re-scorable.
--
-- NOTE: existing rows already lost their factors when this trigger last ran and
-- CANNOT be recovered. This only restores re-scorability for rows written from now
-- on (pairs with the pool-seed.service.ts change that stops the TS-side strip).
CREATE OR REPLACE FUNCTION public.enforce_question_jsonb_shape()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.question IS NOT NULL THEN
    -- Strip only the genuine top-level-column duplicates. difficulty_factors is
    -- intentionally retained (see header).
    NEW.question := NEW.question
      - 'id' - 'category' - 'difficulty' - 'points'
      - 'source_url' - 'image_url';
  END IF;
  RETURN NEW;
END;
$function$;

-- Make LOGO_QUIZ draws infinitely replayable — stop gating/consuming the global
-- `used` recycle cursor for logo questions.
--
-- BUG (free-tier dead-end → "play again goes straight to the endgame screen"):
--   `used` is a GLOBAL trivia-recycle cursor on question_pool. The logo draw RPCs
--   filter `used = false` and set `used = true` on every draw, and the only
--   recycler (draw_board) resets `used` only when a category's ENTIRE pool is
--   exhausted — never for the free-tier subset.
--
--   Authed FREE users draw capped to `question_elo <= get_free_logo_cutoff(100)`
--   (~100 easiest logos). Those rows get marked `used = true` constantly by every
--   user and every mode (solo/duel also consume LOGO_QUIZ rows). Once the capped
--   subset is fully `used`, both draw paths return empty:
--     draw_logo_questions_by_elo (3 ranges) → ∅
--     draw_questions('LOGO_QUIZ', max_elo=cutoff) → ∅
--   so LogoQuizService.getQuestion throws NotFoundException and the client lands
--   on the Full-Time endscreen for a zero-question session. Confirmed in prod:
--   free_pool_size = 100, free_pool_unused = 0.
--
--   Anon play is unaffected because getAnonPool() is a plain SELECT with no `used`
--   filter — i.e. the SAME game is replayable signed-out but dead-ends signed-in.
--
-- FIX: logo identification is replayable content (no spoiler like a trivia Q&A),
--   so logo draws must neither read nor write `used`. Trivia draws are untouched.
--
-- Reproduced verbatim from the live definitions (20260615000010 + the
-- 20260618000001 search_path patch) with the minimal change. SECURITY DEFINER +
-- `SET search_path = public, pg_temp` preserved (required for all definers).

-- ── draw_logo_questions_by_elo (4-arg overload) ──────────────────────────────
CREATE OR REPLACE FUNCTION public.draw_logo_questions_by_elo(p_target_elo integer, p_range integer DEFAULT 200, p_count integer DEFAULT 1, p_exclude_ids text[] DEFAULT NULL::text[])
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.difficulty, qp.question,
           COALESCE(qp.translations, '{}'::jsonb) AS translations,
           qp.question_elo, qp.image_url, qp.source_url
    FROM question_pool qp
    WHERE qp.category = 'LOGO_QUIZ'                    -- NOTE: no `used` gate — logos are replayable
      AND qp.question_elo IS NOT NULL
      AND qp.question_elo BETWEEN (p_target_elo - p_range) AND (p_target_elo + p_range)
      AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
           OR NOT (qp.id::text = ANY(p_exclude_ids)))
    ORDER BY random()   -- variety: the ELO BETWEEN band already bounds difficulty;
                        -- DO NOT order by ABS(elo - target) — without the `used`
                        -- gate that ordering returns the single closest logo every
                        -- draw (same logo every time). Random within the band gives
                        -- replayable variety while staying difficulty-appropriate.
    LIMIT p_count
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE question_pool qp
    SET times_shown   = times_shown + 1,              -- monotonic impression stats only
        last_shown_at = now()
    FROM drawn d
    WHERE qp.id = d.id
  )
  SELECT d.id, d.category::text, d.difficulty::text, d.question, d.translations,
         d.question_elo, d.image_url, d.source_url
  FROM drawn d;
END;
$function$;

-- ── draw_logo_questions_by_elo (5-arg overload, with p_max_elo free-pool gate) ─
CREATE OR REPLACE FUNCTION public.draw_logo_questions_by_elo(p_target_elo integer, p_range integer DEFAULT 200, p_count integer DEFAULT 1, p_exclude_ids text[] DEFAULT NULL::text[], p_max_elo integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.difficulty, qp.question,
           COALESCE(qp.translations, '{}'::jsonb) AS translations,
           qp.question_elo, qp.image_url, qp.source_url
    FROM question_pool qp
    WHERE qp.category = 'LOGO_QUIZ'                    -- NOTE: no `used` gate — logos are replayable
      AND qp.question_elo IS NOT NULL
      AND qp.question_elo BETWEEN (p_target_elo - p_range) AND (p_target_elo + p_range)
      AND (p_max_elo IS NULL OR qp.question_elo <= p_max_elo)
      AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
           OR NOT (qp.id::text = ANY(p_exclude_ids)))
    ORDER BY random()   -- variety: the ELO BETWEEN band already bounds difficulty;
                        -- DO NOT order by ABS(elo - target) — without the `used`
                        -- gate that ordering returns the single closest logo every
                        -- draw (same logo every time). Random within the band gives
                        -- replayable variety while staying difficulty-appropriate.
    LIMIT p_count
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE question_pool qp
    SET times_shown   = times_shown + 1,              -- monotonic impression stats only
        last_shown_at = now()
    FROM drawn d
    WHERE qp.id = d.id
  )
  SELECT d.id, d.category::text, d.difficulty::text, d.question, d.translations,
         d.question_elo, d.image_url, d.source_url
  FROM drawn d;
END;
$function$;

-- ── draw_questions: logo-quiz fallback path (high-ELO free users whose ELO band
--    misses the capped pool). Special-case LOGO_QUIZ to ignore `used`; every
--    other category is byte-identical to before (for non-LOGO_QUIZ p_category the
--    added predicate reduces to `qp.used = false` and the marking is unchanged).
--    draw_questions('LOGO_QUIZ', …) is called ONLY by LogoQuizService.getQuestion;
--    solo/duel draw LOGO_QUIZ via draw_board, not this RPC.
CREATE OR REPLACE FUNCTION public.draw_questions(p_category text, p_difficulty text, p_count integer DEFAULT 1, p_exclude_ids text[] DEFAULT NULL::text[], p_max_elo integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.question, qp.question_elo, qp.image_url, qp.source_url,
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
         d.question_elo, d.image_url, d.source_url FROM drawn d;
END;
$function$;

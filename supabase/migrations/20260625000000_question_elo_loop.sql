-- Question-side ELO learning loop (behind backend env flag ENABLE_QUESTION_ELO_LOOP).
--
-- question_pool.question_elo is an OVERLOADED integer column:
--   * LOGO_QUIZ : a composite free-pool gate (difficulty ranking). It is NEVER
--                 written by this loop — corrupting it would break the free-pool
--                 cutoff (get_free_logo_cutoff) and logo draw-by-elo RPCs.
--                 NOTE: solo & duel DO draw LOGO_QUIZ rows (both category orders
--                 include it), so update_question_elo() is called for logos in
--                 normal play; the `IF v_category = 'LOGO_QUIZ' THEN RETURN` guard
--                 below is the load-bearing protection, not belt-and-suspenders.
--   * trivia    : a learned difficulty Elo. Seeded FLAT per band by
--                 MigratePoolDifficultyService WHERE question_elo IS NULL
--                 (EASY 700, MEDIUM 1100, HARD 1550, EXPERT 2100), then nudged
--                 by update_question_elo() on each solo/duel answer write-back.
--
-- Read path stays a true no-op while question_elo is null or equals the band
-- seed: draw_questions still returns it, but nothing depends on a non-seed value
-- until the loop is enabled and games accumulate.
--
-- This migration is intentionally additive and reversible in spirit: it adds a
-- counter, adds the update RPC, and recreates draw_questions to surface
-- question_elo to the solo read path. It does NOT alter the type of question_elo.

-- PART 1 — dedicated games counter for the question-side K-factor decay.
-- (Distinct from times_shown, which counts draws/impressions, not rated games.)
ALTER TABLE question_pool ADD COLUMN IF NOT EXISTS elo_games integer NOT NULL DEFAULT 0;

-- PART 2 — atomic symmetric Elo update for the question side.
-- Player Elo is passed in as a param; the question's K decays 32 -> 16 -> 8 by
-- elo_games. No timeout penalty on the question side. SELECT ... FOR UPDATE
-- serializes concurrent write-backs for the same question.
CREATE OR REPLACE FUNCTION update_question_elo(
  p_question_id uuid, p_player_elo integer, p_correct boolean, p_timed_out boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_elo integer; v_games integer; v_difficulty text; v_category text;
  v_expected_q double precision; v_actual_q double precision; v_k integer; v_delta integer;
BEGIN
  SELECT question_elo, elo_games, difficulty, category
    INTO v_elo, v_games, v_difficulty, v_category
    FROM question_pool WHERE id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_category = 'LOGO_QUIZ' THEN RETURN; END IF;          -- never corrupt the composite gate
  IF v_elo IS NULL THEN                                      -- flat seed prior by band
    v_elo := CASE v_difficulty WHEN 'EASY' THEN 700 WHEN 'MEDIUM' THEN 1100
                               WHEN 'HARD' THEN 1550 WHEN 'EXPERT' THEN 2100 ELSE 1100 END;
  END IF;
  v_expected_q := 1.0 / (1.0 + power(10.0, (p_player_elo - v_elo) / 400.0));  -- complement of player expected
  v_actual_q   := CASE WHEN p_correct THEN 0.0 ELSE 1.0 END;                  -- question "wins" when player wrong
  v_k          := CASE WHEN v_games < 30 THEN 32 WHEN v_games < 100 THEN 16 ELSE 8 END;
  v_delta      := round(v_k * (v_actual_q - v_expected_q));                   -- NO timeout penalty on question side
  UPDATE question_pool SET question_elo = v_elo + v_delta, elo_games = elo_games + 1 WHERE id = p_question_id;
END; $$;

-- PART 3 — recreate draw_questions to ALSO return question_elo for the solo read
-- path. Reproduced verbatim from 20260615000010 with exactly two additions:
--   * question_elo integer in RETURNS TABLE (placed before image_url to match the
--     logo RPCs' column ordering)
--   * qp.question_elo selected in the same position
-- The SECURITY DEFINER, params, volatility, and the times_shown UPDATE bump are
-- preserved unchanged.
DROP FUNCTION IF EXISTS public.draw_questions(text, text, integer, text[], integer);
CREATE OR REPLACE FUNCTION public.draw_questions(p_category text, p_difficulty text, p_count integer DEFAULT 1, p_exclude_ids text[] DEFAULT NULL::text[], p_max_elo integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  RETURN QUERY
  WITH drawn AS (
    SELECT qp.id, qp.category, qp.question, qp.question_elo, qp.image_url, qp.source_url,
           COALESCE(qp.translations, '{}'::jsonb) AS translations
    FROM question_pool qp
    WHERE qp.used = false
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
  )
  SELECT d.id, d.category::text, p_difficulty, d.question, d.translations,
         d.question_elo, d.image_url, d.source_url FROM drawn d;
END;
$function$;

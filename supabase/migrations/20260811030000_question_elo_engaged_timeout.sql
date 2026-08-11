-- Engaged-timeout evidence for the question-Elo loop (flag prereq 2/3 —
-- adversarial review of PR #358; ENABLE_QUESTION_ELO_LOOP stays OFF).
--
-- 20260715000000_question_elo_timeout_guard made update_question_elo RETURN
-- for EVERY timeout. That guard is right for AFK timeouts (phone down, no
-- answer — zero difficulty signal) but it also censors the hardest evidence
-- solo produces: in solo, `timed_out` includes ENGAGED deadline failures — an
-- answer was actually typed and submitted, just after the difficulty-dependent
-- deadline. Running out of time on a question you were actively working IS
-- difficulty signal.
--
-- Recreated with one extra parameter:
--   p_engaged_timeout boolean DEFAULT false
-- Semantics:
--   * p_timed_out AND NOT p_engaged_timeout → full RETURN, unchanged: an
--     AFK/no-answer timeout moves neither question_elo nor elo_games.
--   * p_timed_out AND p_engaged_timeout → the question scores a WEIGHTED win:
--     delta = round(0.5 * K * (1 - expected_q)), and elo_games increments.
--     The 0.5 weight is a documented STARTING POINT pending observed
--     calibration: an engaged timeout is strong evidence the question beat
--     the player, but weaker than a plain wrong answer (slow typing and
--     connection jitter share the blame with difficulty).
--   * NOT p_timed_out → exactly the previous behavior (full weight 1.0);
--     p_engaged_timeout is ignored.
--
-- DROP + CREATE of the 4-arg signature rather than adding an overload: with
-- two functions PostgREST named-argument dispatch would match both for the
-- old 4-arg call shape and fail ambiguous (same reasoning as
-- 20260714000000_cleanup_commit_overloads.sql). Old backends keep calling
-- with 4 named args; the DEFAULT resolves them here with engaged=false.
--
-- Duel is deliberately NOT changed: its write-back always passes
-- p_timed_out = false (a duel timeout means neither player answered and is
-- excluded upstream of the RPC).
DROP FUNCTION IF EXISTS public.update_question_elo(uuid, integer, boolean, boolean);
CREATE FUNCTION update_question_elo(
  p_question_id uuid, p_player_elo integer, p_correct boolean, p_timed_out boolean,
  p_engaged_timeout boolean DEFAULT false
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_elo integer; v_games integer; v_difficulty text; v_category text;
  v_expected_q double precision; v_actual_q double precision; v_k integer; v_delta integer;
  v_weight double precision;
BEGIN
  SELECT question_elo, elo_games, difficulty, category
    INTO v_elo, v_games, v_difficulty, v_category
    FROM question_pool WHERE id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_category = 'LOGO_QUIZ' THEN RETURN; END IF;          -- never corrupt the composite gate
  IF p_timed_out AND NOT p_engaged_timeout THEN RETURN; END IF;  -- AFK timeout: no evidence; not a rated game
  IF v_elo IS NULL THEN                                      -- flat seed prior by band
    v_elo := CASE v_difficulty WHEN 'EASY' THEN 700 WHEN 'MEDIUM' THEN 1100
                               WHEN 'HARD' THEN 1550 WHEN 'EXPERT' THEN 2100 ELSE 1100 END;
  END IF;
  v_expected_q := 1.0 / (1.0 + power(10.0, (p_player_elo - v_elo) / 400.0));  -- complement of player expected
  IF p_timed_out THEN
    -- Engaged deadline failure: the question wins, at reduced evidence weight.
    -- 0.5 is a starting point pending observed calibration (see header).
    v_actual_q := 1.0;
    v_weight   := 0.5;
  ELSE
    v_actual_q := CASE WHEN p_correct THEN 0.0 ELSE 1.0 END;                  -- question "wins" when player wrong
    v_weight   := 1.0;
  END IF;
  v_k     := CASE WHEN v_games < 30 THEN 32 WHEN v_games < 100 THEN 16 ELSE 8 END;
  v_delta := round(v_weight * v_k * (v_actual_q - v_expected_q));             -- NO timeout penalty on question side
  UPDATE question_pool SET question_elo = v_elo + v_delta, elo_games = elo_games + 1 WHERE id = p_question_id;
END; $$;

COMMENT ON FUNCTION update_question_elo(uuid, integer, boolean, boolean, boolean) IS
  'Atomic question-side ELO write-back (flag-gated by ENABLE_QUESTION_ELO_LOOP). No-ops for LOGO_QUIZ rows (question_elo there is the composite free-pool gate) and for AFK/no-answer timeouts (no difficulty signal: neither question_elo nor elo_games move). An ENGAGED timeout (p_engaged_timeout — an answer was submitted after the deadline) counts as a question win at 0.5 evidence weight (starting point pending observed calibration) and increments elo_games. K decays 32 -> 16 -> 8 by elo_games; the question "wins" when the player answers wrong.';

-- Re-pin the ACL the DROP just reset (the 20260715000000 guard locked this to
-- the service role; question_elo drives the served difficulty label once
-- recalibrate-question-elo-bands.ts runs, so client EXECUTE is a
-- difficulty-forgery vector).
REVOKE EXECUTE ON FUNCTION public.update_question_elo(uuid, integer, boolean, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_question_elo(uuid, integer, boolean, boolean, boolean)
  TO service_role;

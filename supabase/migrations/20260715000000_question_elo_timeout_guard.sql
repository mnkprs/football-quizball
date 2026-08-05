-- Question-side ELO loop: timeouts are no longer evidence about difficulty.
--
-- A timeout says nothing about how hard a question is — the player may have put
-- the phone down mid-question. Before this migration a timeout graded as a
-- question "win" (p_correct = false → actual = 1), so distracted players
-- inflated question_elo and bumped elo_games (decaying K on noise).
--
-- The guard is a full RETURN: a timed-out answer neither moves question_elo nor
-- increments elo_games. Player-side timeout handling is unchanged (the player
-- still eats the -5 timeout penalty in EloService.calculate*).
--
-- Body reproduced verbatim from 20260625000000_question_elo_loop.sql with the
-- single added guard after the LOGO_QUIZ RETURN. Same signature, language,
-- SECURITY DEFINER and search_path header.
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
  IF p_timed_out THEN RETURN; END IF;                        -- no evidence about difficulty; not a rated game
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

COMMENT ON FUNCTION update_question_elo(uuid, integer, boolean, boolean) IS
  'Atomic question-side ELO write-back (flag-gated by ENABLE_QUESTION_ELO_LOOP). No-ops for LOGO_QUIZ rows (question_elo there is the composite free-pool gate) and for timed-out answers (a timeout carries no difficulty signal, so it moves neither question_elo nor elo_games). K decays 32 -> 16 -> 8 by elo_games; the question "wins" when the player answers wrong.';

-- ── Lock everything to the service role ─────────────────────────────────────
-- Both functions below rode Postgres' default PUBLIC EXECUTE, so anon /
-- authenticated could call them straight through PostgREST with the app's
-- shipped key. Harmless while question_elo was write-only telemetry; it is a
-- difficulty-forgery vector now that recalibrate-question-elo-bands.ts maps the
-- learned elo back onto difficulty/allowed_difficulties — i.e. question_elo
-- drives the SERVED difficulty label. p_player_elo is caller-supplied, so ~30
-- forged calls mature a row (elo_games past the K=32 band) at an arbitrary elo
-- and force a re-band on the next recalibration run. Same reasoning that
-- locked grant_bonus_logos once it started pricing a paid unlock.
--
-- Neither has a client caller: the backend holds SUPABASE_SERVICE_ROLE_KEY
-- (supabase.service.ts), and the frontend never talks to PostgREST directly.
REVOKE EXECUTE ON FUNCTION public.update_question_elo(uuid, integer, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_question_elo(uuid, integer, boolean, boolean)
  TO service_role;

-- record_answer_outcome feeds the same loop from the other side — its
-- times_correct / times_wrong / times_timed_out counters are the observed
-- accuracy that report-difficulty-calibration.ts grades the bands against.
-- Client-writable counters would let a caller poison that report as cheaply as
-- a forged elo poisons the label.
REVOKE EXECUTE ON FUNCTION public.record_answer_outcome(uuid, boolean, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_answer_outcome(uuid, boolean, boolean, integer)
  TO service_role;

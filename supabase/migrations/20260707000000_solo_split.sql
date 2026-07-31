-- ── Solo split: normal (±Score) / hardcore (ELO) ────────────────────────────
-- Monetization v3 Phase 1 (docs/plans/2026-07-31-monetization-v3-advisory.md §1).
-- Solo gains two modes: NORMAL — MC-4 options, random picking, a ±points
-- session Score accumulated onto a weekly ladder, powers allowed — and
-- HARDCORE — the pre-split behavior: free text, ELO-adaptive, zero powers.
--
-- The Score is a NON-SPENDABLE gameplay number. It must never touch
-- points_ledger: the capped quiz drip stays gameplay's only wallet faucet.
-- Normal answers do not write elo_history (no ELO movement); their per-answer
-- audit (incl. power_used) lives in solo_normal_sessions.answers instead.
--
--   • solo_weekly_scores         — per-(user, ISO week) accumulated Score;
--                                  new week = new rows, so no reset job
--   • solo_normal_sessions       — one row per finished normal session:
--                                  idempotency key for the weekly accumulate
--                                  + the per-answer audit trail
--   • commit_solo_normal_session — the only write path, service_role-only

CREATE TABLE IF NOT EXISTS solo_weekly_scores (
  user_id      UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  week_start   DATE NOT NULL,
  score        INTEGER NOT NULL DEFAULT 0,
  sessions     INTEGER NOT NULL DEFAULT 0,
  best_session INTEGER NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week_start)
);

CREATE INDEX IF NOT EXISTS idx_solo_weekly_scores_ladder
  ON solo_weekly_scores (week_start, score DESC);

ALTER TABLE solo_weekly_scores ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own weekly score read" ON solo_weekly_scores
  FOR SELECT USING (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS solo_normal_sessions (
  session_id         UUID PRIMARY KEY,
  user_id            UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  week_start         DATE NOT NULL,
  score              INTEGER NOT NULL,
  questions_answered INTEGER NOT NULL,
  correct_answers    INTEGER NOT NULL,
  max_streak         INTEGER NOT NULL DEFAULT 0,
  -- Per-answer audit: [{question_id, difficulty, correct, timed_out,
  -- score_change, power_used}] — normal mode's replacement for the
  -- elo_history.power_used trail.
  answers            JSONB,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_solo_normal_sessions_user
  ON solo_normal_sessions (user_id, created_at DESC);

ALTER TABLE solo_normal_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own normal sessions read" ON solo_normal_sessions
  FOR SELECT USING (auth.uid() = user_id);

-- Commits one finished normal session and accumulates its Score onto the
-- caller's current ISO-week (UTC Monday) ladder row. Idempotent per session:
-- a duplicate commit is a no-op that returns the existing weekly total.
-- Session score is clamped ≥ 0 (the client-visible floor, enforced here too).
CREATE OR REPLACE FUNCTION commit_solo_normal_session(
  p_user_id    UUID,
  p_session_id UUID,
  p_score      INTEGER,
  p_questions  INTEGER,
  p_correct    INTEGER,
  p_max_streak INTEGER DEFAULT 0,
  p_answers    JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_week       DATE := (date_trunc('week', now() AT TIME ZONE 'utc'))::date;
  v_score      INTEGER := GREATEST(COALESCE(p_score, 0), 0);
  v_week_total INTEGER;
BEGIN
  INSERT INTO solo_normal_sessions
    (session_id, user_id, week_start, score, questions_answered,
     correct_answers, max_streak, answers)
  VALUES
    (p_session_id, p_user_id, v_week, v_score,
     GREATEST(COALESCE(p_questions, 0), 0),
     GREATEST(COALESCE(p_correct, 0), 0),
     GREATEST(COALESCE(p_max_streak, 0), 0),
     p_answers)
  ON CONFLICT (session_id) DO NOTHING;

  IF NOT FOUND THEN
    SELECT score INTO v_week_total
    FROM solo_weekly_scores
    WHERE user_id = p_user_id AND week_start = v_week;
    RETURN jsonb_build_object(
      'success', true, 'duplicate', true,
      'week_score', COALESCE(v_week_total, 0)
    );
  END IF;

  INSERT INTO solo_weekly_scores (user_id, week_start, score, sessions, best_session)
  VALUES (p_user_id, v_week, v_score, 1, v_score)
  ON CONFLICT (user_id, week_start) DO UPDATE
    SET score        = solo_weekly_scores.score + EXCLUDED.score,
        sessions     = solo_weekly_scores.sessions + 1,
        best_session = GREATEST(solo_weekly_scores.best_session, EXCLUDED.best_session),
        updated_at   = now()
  RETURNING score INTO v_week_total;

  RETURN jsonb_build_object(
    'success', true,
    'session_score', v_score,
    'week_score', v_week_total
  );
END;
$$;

-- ── Lock the write path to the service role ─────────────────────────────────
REVOKE EXECUTE ON FUNCTION commit_solo_normal_session(uuid, uuid, integer, integer, integer, integer, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION commit_solo_normal_session(uuid, uuid, integer, integer, integer, integer, jsonb)
  TO service_role;

-- StepOvr Points — a soft currency EARNED by keeping the daily-login streak and
-- SPENT to permanently unlock themed event-quizzes (UCL 2026, …).
--
-- Pro-safe by design: event-quizzes are NOT part of the $4.99 Pro proposition
-- (Pro gates ads / duel quota / logo-pool size / history depth — never mode
-- access), so a points sink on quizzes never cannibalizes the purchase.
--
--   EARN  → flat +N once/day, credited from SupabaseService.updateDailyStreak()
--           on the same once-per-day boundary as the daily_streak XP, via
--           award_stepovr_points().
--   SPEND → POST /api/event-quiz/:key/unlock → spend_points_unlock_quiz(): an
--           atomic FOR UPDATE check-deduct-record that cannot double-spend, go
--           negative, or re-charge an already-owned quiz.
--
-- Both functions are value-minting/-spending, so — like award_xp and UNLIKE the
-- client-trust grant_bonus_logos — EXECUTE is revoked from PUBLIC/anon/
-- authenticated and granted only to service_role. Otherwise an authenticated
-- client could call the RPC straight through PostgREST and mint points or unlock
-- a quiz for a cost of 0. SECURITY DEFINER funcs declare `SET search_path =
-- public, pg_temp` inline (new definer funcs aren't auto-patched by
-- 20260618000001_security_definer_search_path.sql).

-- ── Per-user balance ───────────────────────────────────────────────────────
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS stepovr_points INTEGER NOT NULL DEFAULT 0;

-- ── Ownership ledger: one row per (user, quiz) they've unlocked ─────────────
-- Composite PK makes a repeat unlock of the same quiz a natural no-op (mirrors
-- user_achievements). points_spent records the cost paid at unlock time for audit.
CREATE TABLE IF NOT EXISTS user_quiz_unlocks (
  user_id      UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  quiz_key     TEXT        NOT NULL,
  unlocked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  points_spent INTEGER     NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, quiz_key)
);
ALTER TABLE user_quiz_unlocks ENABLE ROW LEVEL SECURITY;
-- Own-row read policy (mirrors user_daily_progress). The runtime read path is the
-- service-role solo-profile endpoint; this policy just keeps direct PostgREST
-- reads scoped to the owner. All WRITES go through the SECURITY DEFINER spend fn.
CREATE POLICY "own unlocks read" ON user_quiz_unlocks
  FOR SELECT USING ((select auth.uid()) = user_id);
-- No separate (user_id) index: the composite PK on (user_id, quiz_key) leads on
-- user_id, so it already serves the only query — getUnlockedQuizKeys'
-- `WHERE user_id = ?` — as an index-only scan (quiz_key is in the PK).

-- ── EARN: atomic credit, returns the new balance ───────────────────────────
CREATE OR REPLACE FUNCTION award_stepovr_points(
  p_user_id UUID,
  p_amount  INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_new INTEGER;
BEGIN
  UPDATE profiles
  SET stepovr_points = COALESCE(stepovr_points, 0) + GREATEST(COALESCE(p_amount, 0), 0)
  WHERE id = p_user_id
  RETURNING stepovr_points INTO v_new;
  RETURN COALESCE(v_new, 0);
END;
$$;

-- ── SPEND: atomic unlock — check balance, dedup, deduct, record ────────────
-- Returns JSONB:
--   { success:true,  remaining_points, points_spent }                first unlock
--   { success:true,  remaining_points, already_unlocked:true }       idempotent re-call (no charge)
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:'user_not_found' }
-- The `FOR UPDATE` on the profile row serialises concurrent calls for the same
-- user, so the check-then-deduct can't race two unlocks of the same quiz: the
-- second waits, then sees the unlock row and returns already_unlocked (no charge).
CREATE OR REPLACE FUNCTION spend_points_unlock_quiz(
  p_user_id     UUID,
  p_quiz_key    TEXT,
  p_points_cost INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_balance INTEGER;
  v_cost    INTEGER := GREATEST(COALESCE(p_points_cost, 0), 0);
BEGIN
  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  -- Already owned → idempotent no-op, never re-charge.
  IF EXISTS (
    SELECT 1 FROM user_quiz_unlocks
    WHERE user_id = p_user_id AND quiz_key = p_quiz_key
  ) THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_unlocked', true,
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  IF COALESCE(v_balance, 0) < v_cost THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'insufficient_points',
      'available', COALESCE(v_balance, 0),
      'required', v_cost
    );
  END IF;

  UPDATE profiles
  SET stepovr_points = stepovr_points - v_cost
  WHERE id = p_user_id;

  INSERT INTO user_quiz_unlocks (user_id, quiz_key, points_spent)
  VALUES (p_user_id, p_quiz_key, v_cost);

  RETURN jsonb_build_object(
    'success', true,
    'points_spent', v_cost,
    'remaining_points', COALESCE(v_balance, 0) - v_cost
  );
END;
$$;

-- ── Lock both value functions to the service role ──────────────────────────
REVOKE EXECUTE ON FUNCTION award_stepovr_points(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION award_stepovr_points(uuid, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION spend_points_unlock_quiz(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION spend_points_unlock_quiz(uuid, text, integer)
  TO service_role;

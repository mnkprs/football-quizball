-- Daily streak reward is now CLAIMED, not auto-granted: the user taps "Claim" in
-- the streak sheet to collect their StepOvr Points for the day. XP still
-- auto-grants on play (passive progression); only the spendable Points reward
-- moved to a deliberate, server-enforced claim.
--
-- Anti-farm: claiming requires having PLAYED today (last_active_date = current_date,
-- so a persisted streak chip can't be milked without playing) and is once/day
-- (last_streak_claim_date). The whole check-grant is atomic under FOR UPDATE, and
-- EXECUTE is service_role-only so it can't be minted via direct PostgREST calls.

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS last_streak_claim_date date;

CREATE OR REPLACE FUNCTION claim_daily_streak_reward(
  p_user_id UUID,
  p_points  INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_last_active DATE;
  v_last_claim  DATE;
  v_balance     INTEGER;
  v_today       DATE := current_date;
  v_amount      INTEGER := GREATEST(COALESCE(p_points, 0), 0);
BEGIN
  SELECT last_active_date, last_streak_claim_date, stepovr_points
    INTO v_last_active, v_last_claim, v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'error', 'user_not_found');
  END IF;

  -- Must have played today (kept the streak alive) to claim.
  IF v_last_active IS DISTINCT FROM v_today THEN
    RETURN jsonb_build_object(
      'claimed', false, 'error', 'play_first',
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  -- Once per day — idempotent re-tap is a no-op, never double-grants.
  IF v_last_claim = v_today THEN
    RETURN jsonb_build_object(
      'claimed', false, 'error', 'already_claimed',
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  UPDATE profiles
  SET stepovr_points = COALESCE(stepovr_points, 0) + v_amount,
      last_streak_claim_date = v_today
  WHERE id = p_user_id
  RETURNING stepovr_points INTO v_balance;

  RETURN jsonb_build_object(
    'claimed', true,
    'points_awarded', v_amount,
    'remaining_points', COALESCE(v_balance, 0)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_daily_streak_reward(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_daily_streak_reward(uuid, integer)
  TO service_role;

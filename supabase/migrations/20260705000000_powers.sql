-- Powers — charge-based consumables (Monetization v2 Phase 4,
-- docs/MONETIZATION_PLAN.md §2).
--
-- Powers hold CHARGES (inventory). Using a power consumes one charge;
-- recharges are bought with StepOvr Points through the ledger. Application is
-- server-side in the mode services; this migration provides:
--   • user_power_charges  — per-(user, power) charge inventory
--   • init_power_charges  — one-time starter grant (taste before you buy)
--   • recharge_power      — atomic spend_points + charge increment (idempotent
--                           on a client request id, like purchase_bonus_logos)
--   • consume_power_charge — decrement-if-positive, fails loud at 0
--   • grant_quiz_drip     — the per-session Points drip faucet (capped/day);
--                           the double_points power doubles it for one game
--   • elo_history.power_used — per-answer record of powers applied, so the
--     anomaly flagger can distinguish power-assisted accuracy from cheating
--     and hardcore leaderboards stay provably clean
--   • commit_solo_answer / commit_logo_quiz_answer /
--     commit_logo_quiz_hardcore_answer recreated with p_power_used (old
--     signatures DROPPED first — an added DEFAULT param would otherwise leave
--     an ambiguous overload; apply this migration before/with the backend)
--
-- Integrity invariants (spec §2): ELO is never affected by any power directly
-- (double_points touches Points drip only), and hardcore rejects power use —
-- enforced in the backend service, with power_used recorded here as the audit.

-- ── Per-answer power record ─────────────────────────────────────────────────
ALTER TABLE elo_history
  ADD COLUMN IF NOT EXISTS power_used TEXT[];

-- ── Charge inventory ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_power_charges (
  user_id  UUID    NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  power    TEXT    NOT NULL,
  charges  INTEGER NOT NULL DEFAULT 0 CHECK (charges >= 0),
  PRIMARY KEY (user_id, power)
);
ALTER TABLE user_power_charges ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own charges read" ON user_power_charges
  FOR SELECT USING ((select auth.uid()) = user_id);

-- ── Starter grant (idempotent) ──────────────────────────────────────────────
-- Two tastes of the two flagship powers. ON CONFLICT DO NOTHING means a user
-- who spent their starters to 0 is never re-granted (the row still exists).
CREATE OR REPLACE FUNCTION init_power_charges(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO user_power_charges (user_id, power, charges)
  VALUES (p_user_id, 'fifty_fifty', 2), (p_user_id, 'double_points', 2)
  ON CONFLICT (user_id, power) DO NOTHING;

  RETURN (
    SELECT COALESCE(jsonb_object_agg(power, charges), '{}'::jsonb)
    FROM user_power_charges WHERE user_id = p_user_id
  );
END;
$$;

-- ── Recharge: spend Points → +N charges, one transaction ────────────────────
-- Returns JSONB:
--   { success:true,  charges, remaining_points }
--   { success:true,  idempotent:true, charges, remaining_points }   replayed tap
--   { success:false, error:'insufficient_points', available, required }
CREATE OR REPLACE FUNCTION recharge_power(
  p_user_id     UUID,
  p_power       TEXT,
  p_charges     INTEGER,
  p_points_cost INTEGER,
  p_request_id  TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_spend   JSONB;
  v_charges INTEGER;
BEGIN
  IF COALESCE(p_charges, 0) <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_amount');
  END IF;

  v_spend := spend_points(
    p_user_id, p_points_cost, 'power_recharge',
    'recharge:' || p_user_id || ':' || p_request_id, p_power
  );
  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    RETURN v_spend;
  END IF;

  IF COALESCE((v_spend->>'idempotent')::boolean, false) THEN
    -- Replay of an applied tap: charges were already added — report state.
    SELECT charges INTO v_charges
    FROM user_power_charges WHERE user_id = p_user_id AND power = p_power;
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'charges', COALESCE(v_charges, 0),
      'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0)
    );
  END IF;

  INSERT INTO user_power_charges (user_id, power, charges)
  VALUES (p_user_id, p_power, p_charges)
  ON CONFLICT (user_id, power)
  DO UPDATE SET charges = user_power_charges.charges + EXCLUDED.charges
  RETURNING charges INTO v_charges;

  RETURN jsonb_build_object(
    'success', true,
    'charges', v_charges,
    'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Consume: one charge, fails loud at 0 ────────────────────────────────────
-- Returns JSONB: { success:true, charges } | { success:false, error:'no_charges' }
CREATE OR REPLACE FUNCTION consume_power_charge(
  p_user_id UUID,
  p_power   TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_charges INTEGER;
BEGIN
  UPDATE user_power_charges
  SET charges = charges - 1
  WHERE user_id = p_user_id AND power = p_power AND charges > 0
  RETURNING charges INTO v_charges;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'no_charges');
  END IF;

  RETURN jsonb_build_object('success', true, 'charges', v_charges);
END;
$$;

-- ── Quiz-completion drip faucet ─────────────────────────────────────────────
-- +p_amount Points per completed session (idempotent per session ref), at most
-- p_daily_cap sessions/day. The double_points power doubles p_amount for one
-- game — the CALLER decides the amount; this function just enforces
-- idempotency + the daily session cap.
-- Returns JSONB:
--   { granted:true,  amount, remaining_points }
--   { granted:false, duplicate:true | cap_reached:true | error:… }
CREATE OR REPLACE FUNCTION grant_quiz_drip(
  p_user_id     UUID,
  p_session_ref TEXT,
  p_amount      INTEGER,
  p_daily_cap   INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key   TEXT := 'drip:' || p_user_id || ':' || p_session_ref;
  v_today INTEGER;
  v_grant JSONB;
BEGIN
  IF EXISTS (SELECT 1 FROM points_ledger WHERE idempotency_key = v_key) THEN
    RETURN jsonb_build_object('granted', false, 'duplicate', true);
  END IF;

  SELECT COUNT(*) INTO v_today
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason = 'quiz_drip'
    AND created_at >= CURRENT_DATE;
  IF v_today >= GREATEST(COALESCE(p_daily_cap, 0), 0) THEN
    RETURN jsonb_build_object('granted', false, 'cap_reached', true);
  END IF;

  v_grant := grant_points(p_user_id, p_amount, 'quiz_drip', v_key, p_session_ref);
  IF NOT COALESCE((v_grant->>'success')::boolean, false) THEN
    RETURN jsonb_build_object(
      'granted', false,
      'error', COALESCE(v_grant->>'error', 'grant_failed')
    );
  END IF;

  RETURN jsonb_build_object(
    'granted', true,
    'amount', p_amount,
    'remaining_points', COALESCE((v_grant->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Commit RPCs: add p_power_used (per-answer audit) ────────────────────────
-- DROP the old signatures first: CREATE OR REPLACE with an added DEFAULT param
-- would create an ambiguous overload for existing call shapes. The new
-- functions keep all previous DEFAULTs, so a backend that doesn't yet pass
-- p_power_used keeps working (apply migration before/with the backend deploy).
-- Bodies are unchanged apart from power_used and the (previously missing)
-- pinned search_path.

DROP FUNCTION IF EXISTS commit_solo_answer(uuid, int, int, int, text, boolean, boolean, uuid, text);

CREATE OR REPLACE FUNCTION commit_solo_answer(
  p_user_id     uuid,
  p_elo_before  int,
  p_elo_after   int,
  p_elo_change  int,
  p_difficulty  text,
  p_correct     boolean,
  p_timed_out   boolean,
  p_question_id uuid DEFAULT NULL,
  p_mode        text DEFAULT NULL,
  p_power_used  text[] DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE profiles
  SET elo = p_elo_after
  WHERE id = p_user_id AND elo = p_elo_before;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ELO conflict — retry' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO elo_history (user_id, elo_before, elo_after, elo_change, question_difficulty, correct, timed_out, question_id, mode, power_used)
  VALUES (p_user_id, p_elo_before, p_elo_after, p_elo_change, p_difficulty, p_correct, p_timed_out, p_question_id, p_mode, p_power_used);
END;
$$;

DROP FUNCTION IF EXISTS commit_logo_quiz_answer(uuid, int, int, int, text, boolean, boolean, uuid, text);

CREATE OR REPLACE FUNCTION commit_logo_quiz_answer(
  p_user_id     uuid,
  p_elo_before  int,
  p_elo_after   int,
  p_elo_change  int,
  p_difficulty  text,
  p_correct     boolean,
  p_timed_out   boolean,
  p_question_id uuid DEFAULT NULL,
  p_mode        text DEFAULT NULL,
  p_power_used  text[] DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE profiles
  SET logo_quiz_elo = p_elo_after,
      logo_quiz_games_played = logo_quiz_games_played + 1
  WHERE id = p_user_id
    AND logo_quiz_elo = p_elo_before;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ELO conflict — retry';
  END IF;

  INSERT INTO elo_history (user_id, elo_before, elo_after, elo_change, question_difficulty, correct, timed_out, question_id, mode, power_used)
  VALUES (p_user_id, p_elo_before, p_elo_after, p_elo_change, p_difficulty, p_correct, p_timed_out, p_question_id, p_mode, p_power_used);
END;
$$;

DROP FUNCTION IF EXISTS commit_logo_quiz_hardcore_answer(uuid, int, int, int, text, boolean, boolean, uuid, text);

-- Hardcore NEVER records powers (the service rejects power use in hardcore
-- sessions); the param exists only for signature symmetry and stays NULL.
CREATE OR REPLACE FUNCTION commit_logo_quiz_hardcore_answer(
  p_user_id     uuid,
  p_elo_before  int,
  p_elo_after   int,
  p_elo_change  int,
  p_difficulty  text,
  p_correct     boolean,
  p_timed_out   boolean,
  p_question_id uuid DEFAULT NULL,
  p_mode        text DEFAULT NULL,
  p_power_used  text[] DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE profiles
  SET logo_quiz_hardcore_elo = p_elo_after,
      logo_quiz_hardcore_games_played = logo_quiz_hardcore_games_played + 1
  WHERE id = p_user_id
    AND logo_quiz_hardcore_elo = p_elo_before;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ELO conflict — retry';
  END IF;

  INSERT INTO elo_history (user_id, elo_before, elo_after, elo_change, question_difficulty, correct, timed_out, question_id, mode, power_used)
  VALUES (p_user_id, p_elo_before, p_elo_after, p_elo_change, p_difficulty, p_correct, p_timed_out, p_question_id, p_mode, NULL);
END;
$$;

-- ── Lock everything value-moving to the service role ────────────────────────
REVOKE EXECUTE ON FUNCTION init_power_charges(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION init_power_charges(uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION recharge_power(uuid, text, integer, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION recharge_power(uuid, text, integer, integer, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION consume_power_charge(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_power_charge(uuid, text) TO service_role;

REVOKE EXECUTE ON FUNCTION grant_quiz_drip(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_quiz_drip(uuid, text, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION commit_solo_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION commit_solo_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  TO service_role;

REVOKE EXECUTE ON FUNCTION commit_logo_quiz_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION commit_logo_quiz_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  TO service_role;

REVOKE EXECUTE ON FUNCTION commit_logo_quiz_hardcore_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION commit_logo_quiz_hardcore_answer(uuid, int, int, int, text, boolean, boolean, uuid, text, text[])
  TO service_role;

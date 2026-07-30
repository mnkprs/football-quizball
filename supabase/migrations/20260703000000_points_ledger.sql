-- Points ledger — the server-authoritative audit trail for StepOvr Points
-- (Monetization v2, docs/MONETIZATION_PLAN.md §8.1 / phases doc Phase 1).
--
-- Every Points mutation from here on is one atomic transaction:
--   profiles.stepovr_points update + an append-only points_ledger row,
-- via grant_points() / spend_points(). Both are idempotent on
-- idempotency_key: replaying the same grant/spend (retry, double-tap,
-- duplicate webhook) returns the original outcome and never double-moves value.
--
-- The two existing Points RPCs are rewritten IN PLACE (same signatures, same
-- JSONB return shapes — zero backend/TS churn at this layer):
--   claim_daily_streak_reward → grants through the ledger (reason 'streak_claim')
--   spend_points_unlock_quiz  → spends through the ledger (reason 'quiz_unlock')
-- and the orphan award_stepovr_points (no TS caller) is dropped in favor of
-- grant_points.
--
-- Like all value-minting functions (see 20260630000000_stepovr_points.sql),
-- EXECUTE is revoked from PUBLIC/anon/authenticated and granted to
-- service_role only, and every SECURITY DEFINER function pins
-- `SET search_path = public, pg_temp`.

-- ── Ledger ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS points_ledger (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  delta           INTEGER     NOT NULL,          -- signed: + grant, − spend
  balance_after   INTEGER     NOT NULL,          -- profiles.stepovr_points after this row
  reason          TEXT        NOT NULL,          -- 'streak_claim' | 'ad_reward' | 'achievement'
                                                 -- | 'tier_promotion' | 'quiz_drip' | 'power_recharge'
                                                 -- | 'streak_freeze' | 'quiz_unlock' | 'logo_unlock'
                                                 -- | 'duel_bonus' | 'pack_purchase' | 'refund'
                                                 -- | 'admin_adjust' | …
  idempotency_key TEXT,                          -- NULL only for legacy/backfill rows
  ref_id          TEXT,                          -- e.g. store transaction id, ad transaction id, quiz key
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Replay guard: one ledger row per idempotency key, ever.
CREATE UNIQUE INDEX IF NOT EXISTS points_ledger_idempotency_key_uidx
  ON points_ledger (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- The one hot query: a user's history, newest first.
CREATE INDEX IF NOT EXISTS points_ledger_user_created_idx
  ON points_ledger (user_id, created_at DESC);

ALTER TABLE points_ledger ENABLE ROW LEVEL SECURITY;
-- Own-row read (mirrors user_quiz_unlocks); all writes go through the
-- SECURITY DEFINER functions below.
CREATE POLICY "own ledger read" ON points_ledger
  FOR SELECT USING ((select auth.uid()) = user_id);

-- ── GRANT: atomic credit through the ledger ────────────────────────────────
-- Returns JSONB:
--   { success:true,  granted, remaining_points }                    fresh grant
--   { success:true,  idempotent:true, granted, remaining_points }   replayed key
--   { success:false, error:'invalid_amount' | 'user_not_found' }
CREATE OR REPLACE FUNCTION grant_points(
  p_user_id         UUID,
  p_amount          INTEGER,
  p_reason          TEXT,
  p_idempotency_key TEXT,
  p_ref_id          TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_balance INTEGER;
  v_prior   points_ledger%ROWTYPE;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_amount');
  END IF;

  -- Serialise all Points movement for this user.
  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  -- Replay of an already-applied key → report the original outcome, move nothing.
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_prior FROM points_ledger
    WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true, 'idempotent', true,
        'granted', v_prior.delta,
        'remaining_points', COALESCE(v_balance, 0)
      );
    END IF;
  END IF;

  UPDATE profiles
  SET stepovr_points = COALESCE(stepovr_points, 0) + p_amount
  WHERE id = p_user_id
  RETURNING stepovr_points INTO v_balance;

  INSERT INTO points_ledger (user_id, delta, balance_after, reason, idempotency_key, ref_id)
  VALUES (p_user_id, p_amount, v_balance, p_reason, p_idempotency_key, p_ref_id);

  RETURN jsonb_build_object(
    'success', true,
    'granted', p_amount,
    'remaining_points', v_balance
  );
END;
$$;

-- ── SPEND: atomic debit through the ledger ─────────────────────────────────
-- Returns JSONB:
--   { success:true,  spent, remaining_points }                      fresh spend
--   { success:true,  idempotent:true, spent, remaining_points }     replayed key
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:'invalid_amount' | 'user_not_found' }
CREATE OR REPLACE FUNCTION spend_points(
  p_user_id         UUID,
  p_amount          INTEGER,
  p_reason          TEXT,
  p_idempotency_key TEXT,
  p_ref_id          TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_balance INTEGER;
  v_prior   points_ledger%ROWTYPE;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_amount');
  END IF;

  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_prior FROM points_ledger
    WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true, 'idempotent', true,
        'spent', -v_prior.delta,
        'remaining_points', COALESCE(v_balance, 0)
      );
    END IF;
  END IF;

  -- Fail loud, never clamp: a spend either fully applies or fully rejects.
  IF COALESCE(v_balance, 0) < p_amount THEN
    RETURN jsonb_build_object(
      'success', false, 'error', 'insufficient_points',
      'available', COALESCE(v_balance, 0),
      'required', p_amount
    );
  END IF;

  UPDATE profiles
  SET stepovr_points = stepovr_points - p_amount
  WHERE id = p_user_id
  RETURNING stepovr_points INTO v_balance;

  INSERT INTO points_ledger (user_id, delta, balance_after, reason, idempotency_key, ref_id)
  VALUES (p_user_id, -p_amount, v_balance, p_reason, p_idempotency_key, p_ref_id);

  RETURN jsonb_build_object(
    'success', true,
    'spent', p_amount,
    'remaining_points', v_balance
  );
END;
$$;

-- ── REWRITE: claim_daily_streak_reward now grants through the ledger ───────
-- Signature and JSONB return shape are unchanged (streak.service.ts keeps
-- working untouched); the grant itself is delegated to grant_points with the
-- once-per-day key 'streak:{user}:{date}', so a claim shows up in the ledger
-- like every other credit. The play-today and once-per-day gates are unchanged.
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
  v_grant       JSONB;
BEGIN
  SELECT last_active_date, last_streak_claim_date, stepovr_points
    INTO v_last_active, v_last_claim, v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'error', 'user_not_found');
  END IF;

  IF v_last_active IS DISTINCT FROM v_today THEN
    RETURN jsonb_build_object(
      'claimed', false, 'error', 'play_first',
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  IF v_last_claim = v_today THEN
    RETURN jsonb_build_object(
      'claimed', false, 'error', 'already_claimed',
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  -- Same-transaction call; the profile row lock is already held, grant_points
  -- re-acquires it recursively without deadlock. The ledger key makes the grant
  -- once-per-day even if last_streak_claim_date were ever corrupted.
  v_grant := grant_points(
    p_user_id, v_amount, 'streak_claim',
    'streak:' || p_user_id || ':' || v_today, NULL
  );
  IF NOT COALESCE((v_grant->>'success')::boolean, false) THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'error', COALESCE(v_grant->>'error', 'grant_failed'),
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  UPDATE profiles
  SET last_streak_claim_date = v_today
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'points_awarded', v_amount,
    'remaining_points', COALESCE((v_grant->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── REWRITE: spend_points_unlock_quiz now spends through the ledger ────────
-- Signature and JSONB return shape unchanged (event-quiz.service.ts untouched).
-- The already-owned no-op and the ownership insert stay here; the balance
-- movement is delegated to spend_points with key 'unlock:{user}:{quiz}'.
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
  v_spend   JSONB;
BEGIN
  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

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

  -- Zero-cost unlocks (free/promo quizzes) skip the ledger: nothing moved.
  IF v_cost > 0 THEN
    v_spend := spend_points(
      p_user_id, v_cost, 'quiz_unlock',
      'unlock:' || p_user_id || ':' || p_quiz_key, p_quiz_key
    );
    IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
      IF v_spend->>'error' = 'insufficient_points' THEN
        RETURN jsonb_build_object(
          'success', false, 'error', 'insufficient_points',
          'available', COALESCE((v_spend->>'available')::integer, 0),
          'required', v_cost
        );
      END IF;
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_spend->>'error', 'spend_failed')
      );
    END IF;
    v_balance := COALESCE((v_spend->>'remaining_points')::integer, 0);
  END IF;

  INSERT INTO user_quiz_unlocks (user_id, quiz_key, points_spent)
  VALUES (p_user_id, p_quiz_key, v_cost);

  RETURN jsonb_build_object(
    'success', true,
    'points_spent', v_cost,
    'remaining_points', COALESCE(v_balance, 0)
  );
END;
$$;

-- ── Retire the orphan pre-ledger credit function ────────────────────────────
-- award_stepovr_points has no TS caller (points are credited via
-- claim_daily_streak_reward); grant_points supersedes it.
DROP FUNCTION IF EXISTS award_stepovr_points(uuid, integer);

-- ── Lock the value functions to the service role ────────────────────────────
REVOKE EXECUTE ON FUNCTION grant_points(uuid, integer, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_points(uuid, integer, text, text, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION spend_points(uuid, integer, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION spend_points(uuid, integer, text, text, text)
  TO service_role;

-- claim_daily_streak_reward / spend_points_unlock_quiz keep their existing
-- service_role-only grants (CREATE OR REPLACE preserves ACLs).

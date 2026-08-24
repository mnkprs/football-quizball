-- Pro ↔ Stepover Points link (Monetization v2 §4 value fence).
--
-- docs/MONETIZATION_PLAN.md has promised "Earned-Points bonus: Pro +50%" since
-- 2026-07-29, but nothing implemented it — Pro and Points were fully disjoint.
-- This migration wires the two together on the money-path rails:
--
--   1. FAUCET BONUS (ongoing value): every earned-Points faucet — streak claim,
--      rewarded ad, quiz-completion drip — credits Pro members an EXTRA
--      ceil(base × 50%) as a SEPARATE ledger row (reason 'pro_bonus', key
--      '<base key>:pro'). The base row is untouched, so every existing cap
--      that counts rows by reason ('ad_reward', 'ad_power_charge', 'quiz_drip')
--      is unaffected, the ledger shows "+5 drip / +3 Pro bonus" honestly, and
--      cost telemetry is `SUM(delta) WHERE reason = 'pro_bonus'`.
--      Purchased packs are NEVER multiplied (plan §1: Pro stays out of
--      pay-to-win) — record_iap_consumption is not touched here.
--
--   2. WELCOME GRANT (first-minute value): the backend credits a one-time
--      tiered grant when Pro is first activated on an account (reason
--      'pro_welcome', key 'pro_welcome:{user}:{tier}' — once per user per tier,
--      forever; amounts live in stepovr.constants.ts PRO_WELCOME_POINTS). It
--      goes through the existing grant_points RPC, so no new minting path.
--      revoke_pro_welcome() is the store-refund clawback: it revokes exactly
--      the delta of the original welcome row (never a guessed amount, so a
--      grandfathered Pro who never received one is never pushed negative) and
--      is idempotent per (user, tier).
--
-- All value-moving functions stay service_role-only, SECURITY DEFINER with the
-- pinned search_path (repo gotcha). Every rewrite below keeps the signature and
-- the JSONB return shape of the previous definition (20260703 / 20260705 /
-- 20260710) and only ADDS a `pro_bonus` field, so a backend that predates this
-- migration keeps working.

-- ── Bonus rate: one place to tune ───────────────────────────────────────────
-- Returns the extra Points a faucet credit of `p_base` earns for this user:
-- ceil(base × 50%) when profiles.is_pro, else 0. Rounds UP so a 5-Point drip
-- yields +3 (the marketed "+50%" can only ever understate). Reads is_pro in
-- the caller's transaction, after the caller's row lock.
CREATE OR REPLACE FUNCTION pro_faucet_bonus(
  p_user_id UUID,
  p_base    INTEGER
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN COALESCE(p.is_pro, false) AND COALESCE(p_base, 0) > 0
        THEN CEIL(p_base * 50 / 100.0)::integer
      ELSE 0
    END
    FROM profiles p
    WHERE p.id = p_user_id
  ), 0);
$$;

-- ── Bonus row writer, shared by the three faucets ───────────────────────────
-- Credits the Pro bonus for a base grant that ALREADY succeeded. Key is
-- '<base key>:pro' so the bonus inherits the base grant's idempotency exactly
-- (a replayed base grant returns early in the faucet and never reaches here;
-- a base grant that somehow re-runs past a crash re-hits the ledger's unique
-- key and moves nothing). Never raises: a failed bonus must not roll back the
-- base credit the user has earned.
-- Returns JSONB: { bonus, remaining_points? }
CREATE OR REPLACE FUNCTION grant_pro_faucet_bonus(
  p_user_id  UUID,
  p_base     INTEGER,
  p_base_key TEXT,
  p_ref_id   TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_bonus INTEGER := pro_faucet_bonus(p_user_id, p_base);
  v_grant JSONB;
BEGIN
  IF COALESCE(v_bonus, 0) <= 0 OR p_base_key IS NULL THEN
    RETURN jsonb_build_object('bonus', 0);
  END IF;

  v_grant := grant_points(
    p_user_id, v_bonus, 'pro_bonus', p_base_key || ':pro', p_ref_id
  );
  IF NOT COALESCE((v_grant->>'success')::boolean, false)
     OR COALESCE((v_grant->>'idempotent')::boolean, false) THEN
    RETURN jsonb_build_object('bonus', 0);
  END IF;

  RETURN jsonb_build_object(
    'bonus', v_bonus,
    'remaining_points', COALESCE((v_grant->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── FAUCET 1: daily streak claim (+ Pro bonus) ──────────────────────────────
-- Body from 20260703000000_points_ledger.sql; only the bonus block and the
-- `pro_bonus` return field are new. points_awarded stays the BASE amount
-- (the client's "Claim +10" promise) — the bonus is reported separately.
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
  v_key         TEXT := 'streak:' || p_user_id || ':' || v_today;
  v_grant       JSONB;
  v_bonus       JSONB;
  v_remaining   INTEGER;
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
  v_grant := grant_points(p_user_id, v_amount, 'streak_claim', v_key, NULL);
  IF NOT COALESCE((v_grant->>'success')::boolean, false) THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'error', COALESCE(v_grant->>'error', 'grant_failed'),
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;
  v_remaining := COALESCE((v_grant->>'remaining_points')::integer, 0);

  -- Pro: +50% as its own ledger row (key 'streak:{user}:{date}:pro').
  v_bonus := grant_pro_faucet_bonus(p_user_id, v_amount, v_key, NULL);
  IF COALESCE((v_bonus->>'bonus')::integer, 0) > 0 THEN
    v_remaining := COALESCE((v_bonus->>'remaining_points')::integer, v_remaining);
  END IF;

  UPDATE profiles
  SET last_streak_claim_date = v_today
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'points_awarded', v_amount,
    'pro_bonus', COALESCE((v_bonus->>'bonus')::integer, 0),
    'remaining_points', v_remaining
  );
END;
$$;

-- ── FAUCET 2: verified rewarded ad (+ Pro bonus) ────────────────────────────
-- Body from 20260710000000_power_charge_ad_ssv.sql (the shared-pool version —
-- NOT the 20260704 original). The bonus row's reason is 'pro_bonus', so the
-- shared-pool count over ('ad_reward', 'ad_power_charge') is unchanged and a
-- Pro member still gets exactly AD_REWARD_DAILY_CAP ads/day. Its key is
-- 'ad:{txn}:pro' — distinct from the 'ad:{txn}' duplicate check, so a replayed
-- AdMob callback still short-circuits on the base key and moves nothing.
CREATE OR REPLACE FUNCTION grant_points_from_ad(
  p_user_id        UUID,
  p_transaction_id TEXT,
  p_amount         INTEGER,
  p_daily_cap      INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key       TEXT := 'ad:' || p_transaction_id;
  v_today     INTEGER;
  v_grant     JSONB;
  v_bonus     JSONB;
  v_remaining INTEGER;
BEGIN
  -- Serialize ALL ad grants for this user on the profile row lock BEFORE any
  -- cap decision (grant_power_charge_from_ad does the same, and grant_points
  -- re-locking the row later in this transaction is a no-op). Counting first
  -- would let a concurrent charge grant's uncommitted row slip past the
  -- shared-pool count under READ COMMITTED and pay a 6th reward.
  PERFORM 1 FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'error', 'user_not_found');
  END IF;

  -- Duplicate AdMob delivery of the same transaction → ack, move nothing.
  -- (Also catches a transaction already redeemed as a charge grant — the two
  -- reward types share the 'ad:' key namespace.)
  IF EXISTS (SELECT 1 FROM points_ledger WHERE idempotency_key = v_key) THEN
    RETURN jsonb_build_object('granted', false, 'duplicate', true);
  END IF;

  -- Shared daily pool: points-ads AND charge-grants count toward the cap.
  -- Capped ads are acked without a ledger row — a retry of the same capped
  -- transaction re-hits this branch and is acked again, so AdMob never
  -- hammers us and value never moves.
  SELECT COUNT(*) INTO v_today
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason IN ('ad_reward', 'ad_power_charge')
    AND created_at >= CURRENT_DATE;
  IF v_today >= GREATEST(COALESCE(p_daily_cap, 0), 0) THEN
    RETURN jsonb_build_object('granted', false, 'cap_reached', true);
  END IF;

  v_grant := grant_points(p_user_id, p_amount, 'ad_reward', v_key, p_transaction_id);
  IF NOT COALESCE((v_grant->>'success')::boolean, false) THEN
    RETURN jsonb_build_object(
      'granted', false,
      'error', COALESCE(v_grant->>'error', 'grant_failed')
    );
  END IF;
  v_remaining := COALESCE((v_grant->>'remaining_points')::integer, 0);

  v_bonus := grant_pro_faucet_bonus(p_user_id, p_amount, v_key, p_transaction_id);
  IF COALESCE((v_bonus->>'bonus')::integer, 0) > 0 THEN
    v_remaining := COALESCE((v_bonus->>'remaining_points')::integer, v_remaining);
  END IF;

  RETURN jsonb_build_object(
    'granted', true,
    'amount', p_amount,
    'pro_bonus', COALESCE((v_bonus->>'bonus')::integer, 0),
    'remaining_points', v_remaining
  );
END;
$$;

-- ── FAUCET 3: quiz-completion drip (+ Pro bonus) ────────────────────────────
-- Body from 20260705000000_powers.sql. The caller still decides the base
-- amount (incl. the 2x power's doubling — a doubled 10-Point drip earns Pro
-- +5, i.e. the multipliers stack as base × 2 × 1.5); the daily session cap
-- counts 'quiz_drip' rows only and is unchanged.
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
  v_key       TEXT := 'drip:' || p_user_id || ':' || p_session_ref;
  v_today     INTEGER;
  v_grant     JSONB;
  v_bonus     JSONB;
  v_remaining INTEGER;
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
  v_remaining := COALESCE((v_grant->>'remaining_points')::integer, 0);

  v_bonus := grant_pro_faucet_bonus(p_user_id, p_amount, v_key, p_session_ref);
  IF COALESCE((v_bonus->>'bonus')::integer, 0) > 0 THEN
    v_remaining := COALESCE((v_bonus->>'remaining_points')::integer, v_remaining);
  END IF;

  RETURN jsonb_build_object(
    'granted', true,
    'amount', p_amount,
    'pro_bonus', COALESCE((v_bonus->>'bonus')::integer, 0),
    'remaining_points', v_remaining
  );
END;
$$;

-- ── Welcome-grant clawback (store refunds only) ─────────────────────────────
-- Looks up the original 'pro_welcome:{user}:{tier}' row and revokes EXACTLY
-- its delta through revoke_points (negative row, balance may go below zero —
-- same rule as consumable refunds). No original row → 'not_found' and nothing
-- moves, so a refund by a grandfathered Pro (who never got a welcome grant) is
-- harmless. Idempotent on 'pro_welcome_refund:{user}:{tier}'.
-- Returns JSONB:
--   { success:true,  revoked, remaining_points }
--   { success:true,  idempotent:true, remaining_points }
--   { success:false, error:'not_found' | 'invalid_tier' | … }
CREATE OR REPLACE FUNCTION revoke_pro_welcome(
  p_user_id UUID,
  p_tier    TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_grant_key  TEXT;
  v_refund_key TEXT;
  v_delta      INTEGER;
  v_res        JSONB;
BEGIN
  IF p_tier IS NULL OR p_tier NOT IN ('monthly', 'yearly', 'lifetime') THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_tier');
  END IF;
  v_grant_key  := 'pro_welcome:' || p_user_id || ':' || p_tier;
  v_refund_key := 'pro_welcome_refund:' || p_user_id || ':' || p_tier;

  SELECT delta INTO v_delta
  FROM points_ledger
  WHERE idempotency_key = v_grant_key
    AND user_id = p_user_id
    AND reason = 'pro_welcome';
  IF NOT FOUND OR COALESCE(v_delta, 0) <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_found');
  END IF;

  v_res := revoke_points(p_user_id, v_delta, 'refund', v_refund_key, v_grant_key);
  IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
    RETURN v_res;
  END IF;
  IF COALESCE((v_res->>'idempotent')::boolean, false) THEN
    RETURN v_res;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'revoked', v_delta,
    'remaining_points', COALESCE((v_res->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Lock everything to the service role ─────────────────────────────────────
REVOKE EXECUTE ON FUNCTION pro_faucet_bonus(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pro_faucet_bonus(uuid, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION grant_pro_faucet_bonus(uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_pro_faucet_bonus(uuid, integer, text, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION revoke_pro_welcome(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION revoke_pro_welcome(uuid, text)
  TO service_role;

-- CREATE OR REPLACE preserves ACLs, but re-state them so the lock is explicit
-- and auditable in this migration too.
REVOKE EXECUTE ON FUNCTION claim_daily_streak_reward(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_daily_streak_reward(uuid, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION grant_quiz_drip(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_quiz_drip(uuid, text, integer, integer)
  TO service_role;

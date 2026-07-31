-- ── Watch-a-rewarded-ad → +1 power charge (Monetization v3 Phase 3) ─────────
-- docs/plans/2026-07-31-monetization-v3-phases.md §Phase 3 + advisory §4.
--
-- A rewarded ad can now rescue a 0-charge player with exactly +1 charge of a
-- CHEAP power, granted only by AdMob's signature-verified SSV callback
-- (GET /api/ads/ssv/power) — never by any client-callable path. Abuse guards,
-- all enforced here in SQL:
--
--   • INTENT TOKEN — AdMob customData is client-supplied, so it may only carry
--     an opaque intent id: the power granted is the one the SERVER recorded in
--     ad_power_intents before the ad was shown. A modded client cannot name a
--     power at grant time.
--   • SHARED DAILY POOL — 5 rewarded ads/day TOTAL across points-ads and
--     charge-grants (charge ads cannibalize the points-ad budget, never stack
--     on top), of which max 2 may be charge-grants. grant_points_from_ad is
--     REPLACED below so its cap counts charge grants too.
--   • CHEAP POWERS ONLY — fifty_fifty / double_points / letter_reveal (the
--     ≤50pt powers). skip/second_chance are per-duel-scarce: never ad-fundable.
--   • +1 CHARGE, NEVER A BUNDLE — the ad is a rescue, not a supply line.
--
-- Tx dedup reuses the EXACT mechanism of grant_points_from_ad: the
-- points_ledger unique idempotency_key, key 'ad:{transaction_id}'. A charge
-- grant writes a delta-0 ledger row (reason 'ad_power_charge') — NO Points
-- move and balance_after stays on the chain (verify-points-ledger.ts still
-- passes), but the row (a) dedupes the AdMob transaction across BOTH reward
-- types with one index, and (b) makes the shared daily pool countable with
-- one query. The +1 charge itself lands in user_power_charges.
--
-- Objects:
--   • ad_power_intents            — short-lived (10 min) server-side ad intents
--   • grant_power_charge_from_ad  — SSV-only +1-charge grant (tx-deduped, capped)
--   • power_ad_remaining_today    — read-only day counts for the intent endpoint
--   • grant_points_from_ad        — REPLACED: daily cap now counts charge grants
--
-- All functions: SECURITY DEFINER + SET search_path = public, pg_temp,
-- EXECUTE revoked from PUBLIC/anon/authenticated, granted to service_role only.

-- ── Intent tokens ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ad_power_intents (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  power       TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '10 minutes'),
  consumed_at TIMESTAMPTZ
);

-- The grant RPC's fallback lookup: the user's most recent live intent.
CREATE INDEX IF NOT EXISTS idx_ad_power_intents_user_created
  ON ad_power_intents (user_id, created_at DESC);

-- Zero policies: intents are server bookkeeping — the client learns the
-- intent id from the POST response, never by reading this table. Writes and
-- reads happen via the service role, which bypasses RLS.
ALTER TABLE ad_power_intents ENABLE ROW LEVEL SECURITY;

-- ── SSV grant: verified rewarded ad → +1 power charge ───────────────────────
-- Returns JSONB:
--   { granted:true,  power, charges, remaining_today }
--   { granted:false, duplicate:true }        transaction already processed
--   { granted:false, cap_reached:true }      charge cap or shared pool hit
--   { granted:false, error:'no_intent' }     no live intent to attribute
--   { granted:false, error:'power_not_ad_fundable' | 'user_not_found' }
CREATE OR REPLACE FUNCTION grant_power_charge_from_ad(
  p_user_id          UUID,
  p_tx_id            TEXT,
  p_intent_id        UUID,
  p_charge_daily_cap INTEGER,
  p_pool_daily_cap   INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key          TEXT := 'ad:' || p_tx_id;
  v_balance      INTEGER;
  v_intent       ad_power_intents%ROWTYPE;
  v_charge_today INTEGER;
  v_pool_today   INTEGER;
  v_charges      INTEGER;
BEGIN
  -- Serialize all ad grants for this user on the profile row lock (the same
  -- lock grant_points takes), so two concurrent SSV callbacks cannot both
  -- pass the cap counts below.
  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'error', 'user_not_found');
  END IF;

  -- Duplicate AdMob delivery of the same transaction → ack, move nothing.
  -- Same key namespace as grant_points_from_ad: one transaction id can be
  -- redeemed once EVER, across both reward types.
  IF EXISTS (SELECT 1 FROM points_ledger WHERE idempotency_key = v_key) THEN
    RETURN jsonb_build_object('granted', false, 'duplicate', true);
  END IF;

  -- Resolve the intent: by id when the callback carried custom_data, else the
  -- user's most recent live intent (clients whose AdMob plugin cannot pass
  -- customData still work — the intent POST already recorded the power).
  -- Grace window: the intent may expire while AdMob retries a delivery that
  -- first hit a transient 500 (keys outage, DB hiccup) — the ad WAS watched.
  -- consumed_at remains the one-shot guard and the 'ad:{tx}' ledger key the
  -- replay guard; the TTL only bounds how stale an intent the fallback path
  -- may resolve, so honor recently-expired intents on the verified path.
  IF p_intent_id IS NOT NULL THEN
    SELECT * INTO v_intent FROM ad_power_intents
    WHERE id = p_intent_id AND user_id = p_user_id
      AND consumed_at IS NULL
      AND expires_at > now() - interval '1 hour'
    FOR UPDATE;
  ELSE
    SELECT * INTO v_intent FROM ad_power_intents
    WHERE user_id = p_user_id
      AND consumed_at IS NULL
      AND expires_at > now() - interval '1 hour'
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF v_intent.id IS NULL THEN
    RETURN jsonb_build_object('granted', false, 'error', 'no_intent');
  END IF;

  -- The intent is spent by this callback regardless of the cap outcome — an
  -- ad was watched against it; it must not be replayable.
  UPDATE ad_power_intents SET consumed_at = now() WHERE id = v_intent.id;

  -- Allowlist, enforced HERE and not only at intent creation: only the cheap
  -- (≤50pt) powers are ad-fundable. skip/second_chance are per-duel-scarce.
  IF v_intent.power NOT IN ('fifty_fifty', 'double_points', 'letter_reveal') THEN
    RETURN jsonb_build_object('granted', false, 'error', 'power_not_ad_fundable');
  END IF;

  -- Daily caps: max p_charge_daily_cap charge-grants, inside the SHARED
  -- p_pool_daily_cap rewarded-ads pool (points-ads + charge-grants together).
  SELECT COUNT(*) INTO v_charge_today
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason = 'ad_power_charge'
    AND created_at >= CURRENT_DATE;
  SELECT COUNT(*) INTO v_pool_today
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason IN ('ad_reward', 'ad_power_charge')
    AND created_at >= CURRENT_DATE;
  IF v_charge_today >= GREATEST(COALESCE(p_charge_daily_cap, 0), 0)
     OR v_pool_today >= GREATEST(COALESCE(p_pool_daily_cap, 0), 0) THEN
    RETURN jsonb_build_object('granted', false, 'cap_reached', true);
  END IF;

  -- Dedup + pool-count marker: delta 0, balance unchanged — NO Points move
  -- (the ledger RPC invariant governs Points movement; this row moves none and
  -- keeps the balance_after chain intact for verify-points-ledger.ts).
  INSERT INTO points_ledger (user_id, delta, balance_after, reason, idempotency_key, ref_id)
  VALUES (p_user_id, 0, COALESCE(v_balance, 0), 'ad_power_charge', v_key, p_tx_id);

  -- Exactly +1 charge — never a bundle (the ad is a rescue, not a supply line).
  INSERT INTO user_power_charges (user_id, power, charges)
  VALUES (p_user_id, v_intent.power, 1)
  ON CONFLICT (user_id, power)
  DO UPDATE SET charges = user_power_charges.charges + 1
  RETURNING charges INTO v_charges;

  RETURN jsonb_build_object(
    'granted', true,
    'power', v_intent.power,
    'charges', v_charges,
    'remaining_today', GREATEST(
      LEAST(
        GREATEST(COALESCE(p_charge_daily_cap, 0), 0) - (v_charge_today + 1),
        GREATEST(COALESCE(p_pool_daily_cap, 0), 0) - (v_pool_today + 1)
      ), 0)
  );
END;
$$;

-- ── Read-only day counts for the intent endpoint ────────────────────────────
-- POST /api/ads/power-intent must report remaining_today (and 409 at 0) using
-- the SAME day boundary (CURRENT_DATE, DB clock) as the grant functions — a
-- backend-computed UTC midnight could disagree around rollover. Counts only;
-- the caps live in TS constants and are applied by the caller.
CREATE OR REPLACE FUNCTION power_ad_remaining_today(p_user_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'charge_grants_today', COUNT(*) FILTER (WHERE reason = 'ad_power_charge'),
    'ads_today',           COUNT(*)
  )
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason IN ('ad_reward', 'ad_power_charge')
    AND created_at >= CURRENT_DATE;
$$;

-- ── REPLACE: grant_points_from_ad — the 5/day pool is SHARED, not additive ──
-- Same signature and return shapes as 20260704000000_points_ad_ssv.sql; the
-- only change is the daily-cap count, which now includes 'ad_power_charge'
-- rows so a charge-grant consumes one of the same 5 rewarded-ad slots
-- (advisory §4: charge ads cannibalize the points-ad budget, never stack).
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
  v_key    TEXT := 'ad:' || p_transaction_id;
  v_today  INTEGER;
  v_grant  JSONB;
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

  RETURN jsonb_build_object(
    'granted', true,
    'amount', p_amount,
    'remaining_points', COALESCE((v_grant->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Lock everything to the service role ─────────────────────────────────────
REVOKE EXECUTE ON FUNCTION grant_power_charge_from_ad(uuid, text, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_power_charge_from_ad(uuid, text, uuid, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION power_ad_remaining_today(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION power_ad_remaining_today(uuid)
  TO service_role;

-- CREATE OR REPLACE preserves ACLs, but re-state them so the lock is explicit
-- and auditable in this migration too.
REVOKE EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  TO service_role;

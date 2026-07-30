-- IAP consumptions — consumable Points packs (Monetization v2 Phase 7,
-- docs/MONETIZATION_PLAN.md §4 / §8.4).
--
-- Apple/Google CONSUMABLES disappear from receipts once finished, so unlike
-- entitlements (which re-validate from the store forever) each consumable
-- transaction must be recorded exactly once, server-side, at credit time:
--   validate-receipt → record_iap_consumption → grant_points (ledger key
--   'iap:{transaction_id}') → client finishes the store transaction.
-- The unique transaction_id row is the replay/cross-user guard, and the
-- linked ledger row is the money audit.
--
-- Refunds write a NEGATIVE ledger row via revoke_points — balances may go
-- below zero by design (the user already spent the refunded Points); a
-- negative balance is the honest state, not an error.

CREATE TABLE IF NOT EXISTS iap_consumptions (
  transaction_id TEXT        PRIMARY KEY,        -- store transaction id (Apple txId / Google orderId-token)
  user_id        UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform       TEXT        NOT NULL,           -- 'ios' | 'android'
  product_id     TEXT        NOT NULL,           -- e.g. stepovr_points_700
  points         INTEGER     NOT NULL,
  status         TEXT        NOT NULL DEFAULT 'credited',  -- 'credited' | 'refunded'
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  refunded_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS iap_consumptions_user_idx
  ON iap_consumptions (user_id, created_at DESC);
ALTER TABLE iap_consumptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own consumptions read" ON iap_consumptions
  FOR SELECT USING ((select auth.uid()) = user_id);

-- ── Negative-capable debit (refunds only) ───────────────────────────────────
-- Unlike spend_points this does NOT require sufficient balance: a refund
-- claws back value the user may have already spent. Idempotent on key.
CREATE OR REPLACE FUNCTION revoke_points(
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
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_amount');
  END IF;

  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  IF p_idempotency_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM points_ledger WHERE idempotency_key = p_idempotency_key
  ) THEN
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  UPDATE profiles
  SET stepovr_points = COALESCE(stepovr_points, 0) - p_amount
  WHERE id = p_user_id
  RETURNING stepovr_points INTO v_balance;

  INSERT INTO points_ledger (user_id, delta, balance_after, reason, idempotency_key, ref_id)
  VALUES (p_user_id, -p_amount, v_balance, p_reason, p_idempotency_key, p_ref_id);

  RETURN jsonb_build_object('success', true, 'remaining_points', v_balance);
END;
$$;

-- ── Credit a consumable exactly once ────────────────────────────────────────
-- Returns JSONB:
--   { success:true,  points_granted, remaining_points }
--   { success:true,  idempotent:true, remaining_points }   same-user replay
--   { success:false, error:'cross_user' }                  txn owned by another account
--   { success:false, error:… }
CREATE OR REPLACE FUNCTION record_iap_consumption(
  p_user_id        UUID,
  p_platform       TEXT,
  p_transaction_id TEXT,
  p_product_id     TEXT,
  p_points         INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing iap_consumptions%ROWTYPE;
  v_grant    JSONB;
BEGIN
  SELECT * INTO v_existing FROM iap_consumptions
  WHERE transaction_id = p_transaction_id;
  IF FOUND THEN
    IF v_existing.user_id <> p_user_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'cross_user');
    END IF;
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'remaining_points',
      COALESCE((SELECT stepovr_points FROM profiles WHERE id = p_user_id), 0)
    );
  END IF;

  INSERT INTO iap_consumptions (transaction_id, user_id, platform, product_id, points)
  VALUES (p_transaction_id, p_user_id, p_platform, p_product_id, p_points);

  v_grant := grant_points(
    p_user_id, p_points, 'pack_purchase',
    'iap:' || p_transaction_id, p_transaction_id
  );
  IF NOT COALESCE((v_grant->>'success')::boolean, false) THEN
    -- Roll the consumption row back with the failed grant (same tx aborts).
    RAISE EXCEPTION 'iap consumption grant failed: %',
      COALESCE(v_grant->>'error', 'unknown');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'points_granted', p_points,
    'remaining_points', COALESCE((v_grant->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Refund a consumable (store notification driven) ─────────────────────────
-- Returns JSONB:
--   { success:true,  user_id, remaining_points }
--   { success:true,  idempotent:true }        already refunded
--   { success:false, error:'not_found' }      unknown transaction
CREATE OR REPLACE FUNCTION refund_iap_consumption(
  p_transaction_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row    iap_consumptions%ROWTYPE;
  v_revoke JSONB;
BEGIN
  SELECT * INTO v_row FROM iap_consumptions
  WHERE transaction_id = p_transaction_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_found');
  END IF;
  IF v_row.status = 'refunded' THEN
    RETURN jsonb_build_object('success', true, 'idempotent', true);
  END IF;

  UPDATE iap_consumptions
  SET status = 'refunded', refunded_at = now()
  WHERE transaction_id = p_transaction_id;

  v_revoke := revoke_points(
    v_row.user_id, v_row.points, 'refund',
    'iaprefund:' || p_transaction_id, p_transaction_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'user_id', v_row.user_id,
    'remaining_points', COALESCE((v_revoke->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Lock to the service role ────────────────────────────────────────────────
REVOKE EXECUTE ON FUNCTION revoke_points(uuid, integer, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION revoke_points(uuid, integer, text, text, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION record_iap_consumption(uuid, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_iap_consumption(uuid, text, text, text, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION refund_iap_consumption(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refund_iap_consumption(text)
  TO service_role;

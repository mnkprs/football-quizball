-- Combined power bundles (Shop v2).
--
-- A bundle is ONE Points spend that grants SEVERAL power-charge lines. The
-- backend catalog (backend/src/powers/power-bundles.constants.ts) is the sole
-- source of prices and contents; the service passes them here — the function
-- validates shape, spends once through the ledger, and grants every line in a
-- single statement so a partially-granted bundle is impossible by
-- construction (any failure rolls the whole transaction back, spend
-- included — same guarantee as purchase_bonus_logos).
--
-- Dedup: the points_ledger's unique idempotency_key IS the dedup, keyed on
-- the client's per-tap request id ('bundle:{user}:{request}', matching
-- 'recharge:{user}:{request}'). A replayed tap re-hits the spend_points
-- idempotent branch and returns the current charge totals WITHOUT granting
-- again (recharge_power's replay contract).

-- Returns JSONB:
--   { success:true,  charges:{power:total,…}, new_balance, remaining_points }
--   { success:true,  idempotent:true, charges:{…}, new_balance, remaining_points }
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:'request_id_required' | 'invalid_contents'
--                         | 'user_not_found' | 'invalid_amount' }
-- (charges = the caller's NEW per-power totals for the powers in the bundle;
--  new_balance duplicates remaining_points — the bundle contract name plus the
--  house key every other purchase RPC uses, so shared helpers keep working.)
CREATE OR REPLACE FUNCTION purchase_power_bundle(
  p_user_id    UUID,
  p_bundle_id  TEXT,
  p_price      INTEGER,
  p_contents   JSONB,
  p_request_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_spend   JSONB;
  v_charges JSONB;
  v_balance INTEGER;
BEGIN
  IF p_request_id IS NULL OR length(trim(p_request_id)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_id_required');
  END IF;

  -- Contents must be a non-empty array of { power, count>0 } lines. The only
  -- caller is the backend catalog, but a money function validates its own
  -- inputs — a malformed grant list must fail BEFORE the spend.
  IF p_contents IS NULL
     OR jsonb_typeof(p_contents) <> 'array'
     OR jsonb_array_length(p_contents) = 0
  THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_contents');
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_contents) AS line(power TEXT, count INTEGER)
    WHERE COALESCE(trim(line.power), '') = '' OR COALESCE(line.count, 0) <= 0
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_contents');
  END IF;

  -- ONE spend for the whole bundle (locks the profile row — serialising all
  -- Points movement for this user — and is the idempotency chokepoint).
  v_spend := spend_points(
    p_user_id, p_price, 'power_bundle',
    'bundle:' || p_user_id || ':' || p_request_id, p_bundle_id
  );
  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    -- Passthrough keeps insufficient_points { available, required } intact.
    RETURN v_spend;
  END IF;
  v_balance := COALESCE((v_spend->>'remaining_points')::integer, 0);

  IF COALESCE((v_spend->>'idempotent')::boolean, false) THEN
    -- Replayed tap: the charges were already granted — report current totals,
    -- move nothing (recharge_power's replay contract).
    SELECT COALESCE(jsonb_object_agg(c.power, c.charges), '{}'::jsonb)
      INTO v_charges
    FROM user_power_charges c
    WHERE c.user_id = p_user_id
      AND c.power IN (
        SELECT line.power
        FROM jsonb_to_recordset(p_contents) AS line(power TEXT, count INTEGER)
      );
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'charges', v_charges,
      'new_balance', v_balance,
      'remaining_points', v_balance
    );
  END IF;

  -- Grant EVERY line in one statement — the recharge_power upsert shape,
  -- aggregated. Never N sequential recharges: a mid-sequence failure cannot
  -- exist, and if this statement raises, the whole tx (spend included) rolls
  -- back — no charged-but-not-delivered state.
  WITH lines AS (
    SELECT line.power, SUM(line.count)::integer AS count
    FROM jsonb_to_recordset(p_contents) AS line(power TEXT, count INTEGER)
    GROUP BY line.power
  ),
  granted AS (
    INSERT INTO user_power_charges (user_id, power, charges)
    SELECT p_user_id, lines.power, lines.count
    FROM lines
    ON CONFLICT (user_id, power)
    DO UPDATE SET charges = user_power_charges.charges + EXCLUDED.charges
    RETURNING power, charges
  )
  SELECT COALESCE(jsonb_object_agg(granted.power, granted.charges), '{}'::jsonb)
    INTO v_charges
  FROM granted;

  RETURN jsonb_build_object(
    'success', true,
    'charges', v_charges,
    'new_balance', v_balance,
    'remaining_points', v_balance
  );
END;
$$;

-- ── Lock to the service role (value-moving — money-path invariant) ──────────
REVOKE EXECUTE ON FUNCTION purchase_power_bundle(uuid, text, integer, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purchase_power_bundle(uuid, text, integer, jsonb, text)
  TO service_role;

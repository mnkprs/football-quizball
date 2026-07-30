-- Rewarded → Points unification (Monetization v2 Phase 3).
--
-- Rewarded video becomes the single ad faucet: a verified AdMob SSV callback
-- credits +N StepOvr Points through the ledger (grant_points_from_ad), and the
-- two bespoke rewarded grants become Points SINKS instead:
--   • +10 free logos  → purchase_bonus_logos  (spends Points, then reuses the
--     existing grant_bonus_logos band computation + showcase payload)
--   • +1 daily duel   → purchase_duel_bonus   (spends Points, then applies the
--     same today-only capped-at-+1 bonus as grant_duel_bonus_from_ad)
--
-- Dedup strategy: no separate grants table (unlike duel_ad_grants) — the
-- points_ledger's unique idempotency_key IS the dedup. Ad callbacks key on
-- 'ad:{transaction_id}', purchases on a client-supplied request id
-- ('logounlock:{user}:{request}') or the calendar day
-- ('duelbonus:{user}:{date}'). All functions are value-moving →
-- service_role-only EXECUTE, SECURITY DEFINER with pinned search_path.

-- ── FAUCET: verified rewarded ad → Points ───────────────────────────────────
-- Returns JSONB:
--   { granted:true,  amount, remaining_points }
--   { granted:false, duplicate:true }      transaction already credited
--   { granted:false, cap_reached:true }    daily ad-earn cap hit (ack, no credit)
--   { granted:false, error:… }             user_not_found / invalid_amount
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
  -- Duplicate AdMob delivery of the same transaction → ack, move nothing.
  IF EXISTS (SELECT 1 FROM points_ledger WHERE idempotency_key = v_key) THEN
    RETURN jsonb_build_object('granted', false, 'duplicate', true);
  END IF;

  -- Daily cap: count today's ad credits. Capped ads are acked without a
  -- ledger row — a retry of the same capped transaction re-hits this branch
  -- and is acked again, so AdMob never hammers us and value never moves.
  SELECT COUNT(*) INTO v_today
  FROM points_ledger
  WHERE user_id = p_user_id
    AND reason = 'ad_reward'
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

-- ── SINK: spend Points → +N free logos ──────────────────────────────────────
-- p_request_id is a client-generated id for THIS tap: a network retry replays
-- the spend idempotently (no double charge). On a replay the showcase band is
-- not recomputed (grant_bonus_logos increments and is deliberately not
-- re-run) — the client refreshes pool size from the profile instead.
-- Returns JSONB:
--   { success:true,  bonus_logos, unlocked:[…], remaining_points }
--   { success:true,  idempotent:true, bonus_logos, remaining_points, unlocked:[] }
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:… }
CREATE OR REPLACE FUNCTION purchase_bonus_logos(
  p_user_id        UUID,
  p_request_id     TEXT,
  p_points_cost    INTEGER,
  p_amount         INTEGER,
  p_base_pool_size INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_spend JSONB;
  v_grant JSONB;
  v_bonus INTEGER;
BEGIN
  v_spend := spend_points(
    p_user_id, p_points_cost, 'logo_unlock',
    'logounlock:' || p_user_id || ':' || p_request_id, NULL
  );

  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    RETURN v_spend;  -- insufficient_points / user_not_found / invalid_amount
  END IF;

  IF COALESCE((v_spend->>'idempotent')::boolean, false) THEN
    SELECT COALESCE(logo_bonus_count, 0) INTO v_bonus
    FROM profiles WHERE id = p_user_id;
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'bonus_logos', COALESCE(v_bonus, 0),
      'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0),
      'unlocked', '[]'::jsonb
    );
  END IF;

  -- Same-transaction reuse of the existing band computation + showcase payload
  -- (20260702000000_logo_bonus_showcase.sql). If this raises, the whole tx —
  -- including the spend — rolls back: no charged-but-not-delivered state.
  v_grant := grant_bonus_logos(p_user_id, p_amount, p_base_pool_size);

  RETURN jsonb_build_object(
    'success', true,
    'bonus_logos', COALESCE((v_grant->>'bonus_logos')::integer, 0),
    'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0),
    'unlocked', COALESCE(v_grant->'unlocked', '[]'::jsonb)
  );
END;
$$;

-- ── SINK: spend Points → +1 duel today ──────────────────────────────────────
-- Same today-only, capped-at-+1 semantics as the ad path
-- (grant_duel_bonus_from_ad); the idempotency key is the calendar day, so the
-- purchase is naturally once/day and a retry never double-charges.
-- Returns JSONB:
--   { success:true,  remaining_points }
--   { success:true,  idempotent:true, remaining_points }   re-tap same day
--   { success:false, error:'bonus_already_active' }        ad-granted bonus today
--   { success:false, error:'insufficient_points', available, required }
CREATE OR REPLACE FUNCTION purchase_duel_bonus(
  p_user_id     UUID,
  p_points_cost INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reset DATE;
  v_bonus INTEGER;
  v_spend JSONB;
BEGIN
  SELECT daily_duels_reset_at, daily_duel_bonus INTO v_reset, v_bonus
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  -- Bonus already active today (from an ad or an earlier purchase) → don't
  -- charge for something the user already has.
  IF v_reset = CURRENT_DATE AND COALESCE(v_bonus, 0) >= 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'bonus_already_active');
  END IF;

  v_spend := spend_points(
    p_user_id, p_points_cost, 'duel_bonus',
    'duelbonus:' || p_user_id || ':' || CURRENT_DATE, NULL
  );
  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    RETURN v_spend;
  END IF;

  -- Apply the +1 exactly like the ad path: reset a stale day first, cap at 1.
  IF v_reset IS NULL OR v_reset < CURRENT_DATE THEN
    UPDATE profiles
    SET daily_duels_played = 0,
        daily_duel_bonus = 1,
        daily_duels_reset_at = CURRENT_DATE
    WHERE id = p_user_id;
  ELSE
    UPDATE profiles
    SET daily_duel_bonus = LEAST(COALESCE(daily_duel_bonus, 0) + 1, 1)
    WHERE id = p_user_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'idempotent', COALESCE((v_spend->>'idempotent')::boolean, false),
    'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Lock everything to the service role ─────────────────────────────────────
-- grant_bonus_logos previously rode Postgres' default PUBLIC EXECUTE — an
-- acceptable ceiling while +10 logos was a free rewarded perk, but a straight
-- sink bypass now that the unlock COSTS Points. Its only legitimate caller is
-- purchase_bonus_logos (definer context) and the service role.
REVOKE EXECUTE ON FUNCTION grant_bonus_logos(uuid, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_bonus_logos(uuid, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_points_from_ad(uuid, text, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION purchase_bonus_logos(uuid, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purchase_bonus_logos(uuid, text, integer, integer, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION purchase_duel_bonus(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purchase_duel_bonus(uuid, integer)
  TO service_role;

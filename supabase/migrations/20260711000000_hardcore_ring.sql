-- ── Hardcore monetization ring (Monetization v3 Phase 5) ────────────────────
-- docs/plans/2026-07-31-monetization-v3-phases.md §Phase 5 + advisory §2 / §7.
--
-- Hardcore's money question is answered by selling AT hardcore players, never
-- IN hardcore: prestige cosmetics (with a hardcore-exclusive line gated on
-- hardcore-ELO tier — never raw answer counts, which free-text garbage can
-- farm) and the fair-neutral Streak Freeze. The cosmetics CATALOG is
-- code-side (backend/src/cosmetics/cosmetics.constants.ts, like POINTS_PACKS);
-- the DB owns ownership, equipping, and every Points movement (ledger RPCs).
--
-- This migration also ships the REFUND-AND-KEEP guard (advisory §7), which
-- must exist BEFORE any permanent Points-priced entitlement: a consumable
-- refund that leaves the balance negative suspends entitlements bought in the
-- refunded pack's credit. Suspension lifts at READ TIME the moment the balance is
-- restored — `suspended AND balance < 0` is the only "not owned" state, so no
-- un-suspend write path exists (or is needed).
--
--   • user_cosmetics            — owned/equipped cosmetics, idempotent per-tap
--                                 request_id; own-row SELECT RLS.
--   • purchase_cosmetic         — ELO-gated, idempotent spend via spend_points
--                                 ('cosmetic:{user}:{request_id}').
--   • equip_cosmetic            — one equipped per kind, single-statement swap;
--                                 refuses suspended-while-negative rows.
--   • user_streak_freezes       — banked freeze count (cap 2); own-row SELECT.
--   • purchase_streak_freeze    — 150 pts via spend_points
--                                 ('streak_freeze:{user}:{request_id}'); bank_full at 2.
--   • consume_streak_freeze     — atomic decrement covering EXACTLY ONE missed
--                                 day; idempotent per missed date so a racing
--                                 double-fire preserves the streak twice but
--                                 burns one freeze.
--   • user_quiz_unlocks.suspended — the quiz-unlock arm of the refund guard.
--   • refund_iap_consumption    — REPLACED in place (same signature + return
--                                 shape as 20260706000000): after the Points
--                                 clawback, a negative balance suspends the
--                                 entitlements bought since the refunded pack's credit.
--
-- All new SECURITY DEFINER functions pin `SET search_path = public, pg_temp`
-- and are service_role-only EXECUTE (no client-callable value paths).

-- ── Cosmetics ownership ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_cosmetics (
  user_id      UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  cosmetic_id  TEXT        NOT NULL,             -- catalog id (code-side, cosmetics.constants.ts)
  kind         TEXT        NOT NULL,             -- 'title' | 'frame' | 'flair'
  equipped     BOOLEAN     NOT NULL DEFAULT false,
  -- Refund-and-keep guard flag. EFFECTIVE suspension is
  -- (suspended AND profiles.stepovr_points < 0) — evaluated at read time, so
  -- restoring the balance lifts it with zero writes.
  suspended    BOOLEAN     NOT NULL DEFAULT false,
  purchased_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_id   TEXT        UNIQUE,               -- per-tap idempotency (mirrors power recharges)
  PRIMARY KEY (user_id, cosmetic_id)
);

ALTER TABLE user_cosmetics ENABLE ROW LEVEL SECURITY;
-- Own-row read (mirrors user_quiz_unlocks); all writes go through the
-- SECURITY DEFINER functions below — service role bypasses RLS.
CREATE POLICY "own cosmetics read" ON user_cosmetics
  FOR SELECT USING ((select auth.uid()) = user_id);

-- ── PURCHASE: ELO-gated, idempotent, all value via spend_points ────────────
-- Cost / kind / required ELO are passed by the backend from the
-- server-authoritative catalog — the client never names a price.
-- Returns JSONB:
--   { success:true,  cosmetic_id, remaining_points }
--   { success:true,  idempotent:true, cosmetic_id, remaining_points }  replayed tap
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:'elo_gate', elo, required_elo }
--   { success:false, error:'already_owned' }
--   { success:false, error:'user_not_found' | 'request_id_required' }
CREATE OR REPLACE FUNCTION purchase_cosmetic(
  p_user_id      UUID,
  p_cosmetic_id  TEXT,
  p_kind         TEXT,
  p_cost         INTEGER,
  p_required_elo INTEGER,
  p_request_id   TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_elo      INTEGER;
  v_balance  INTEGER;
  v_existing user_cosmetics%ROWTYPE;
  v_spend    JSONB;
BEGIN
  IF p_request_id IS NULL OR length(trim(p_request_id)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_id_required');
  END IF;

  -- Serialise all cosmetic purchases for this user on the profile row — the
  -- same lock spend_points takes (recursive re-acquire, no deadlock) — so the
  -- owned-check → spend → insert sequence can't race a concurrent purchase of
  -- the same cosmetic under two different request ids (= double charge).
  SELECT elo, stepovr_points INTO v_elo, v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  SELECT * INTO v_existing FROM user_cosmetics
  WHERE user_id = p_user_id AND cosmetic_id = p_cosmetic_id;
  IF FOUND THEN
    IF v_existing.request_id = p_request_id THEN
      -- Replayed tap: the spend + insert already applied — report, move nothing.
      RETURN jsonb_build_object(
        'success', true, 'idempotent', true,
        'cosmetic_id', p_cosmetic_id,
        'remaining_points', COALESCE(v_balance, 0)
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'already_owned');
  END IF;

  -- Hardcore-exclusive line: gate on the hardcore ELO tier threshold
  -- (profiles.elo IS the hardcore rating post-split). Never answer counts.
  IF COALESCE(p_required_elo, 0) > 0 AND COALESCE(v_elo, 0) < p_required_elo THEN
    RETURN jsonb_build_object(
      'success', false, 'error', 'elo_gate',
      'elo', COALESCE(v_elo, 0),
      'required_elo', p_required_elo
    );
  END IF;

  v_spend := spend_points(
    p_user_id, p_cost, 'cosmetic',
    'cosmetic:' || p_user_id || ':' || p_request_id, p_cosmetic_id
  );
  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    -- Passthrough keeps insufficient_points { available, required } intact.
    RETURN v_spend;
  END IF;

  -- (A replayed spend key with the row missing can only mean the same
  -- request_id was reused for a DIFFERENT cosmetic — the UNIQUE(request_id)
  -- below then aborts the tx with nothing moved, which is the right outcome
  -- for a malformed client.)
  INSERT INTO user_cosmetics (user_id, cosmetic_id, kind, request_id)
  VALUES (p_user_id, p_cosmetic_id, p_kind, p_request_id);

  RETURN jsonb_build_object(
    'success', true,
    'cosmetic_id', p_cosmetic_id,
    'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── EQUIP: one equipped per kind, single-statement swap ────────────────────
-- Returns JSONB:
--   { success:true,  cosmetic_id, kind }
--   { success:false, error:'not_owned' | 'suspended' }
CREATE OR REPLACE FUNCTION equip_cosmetic(
  p_user_id     UUID,
  p_cosmetic_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row     user_cosmetics%ROWTYPE;
  v_balance INTEGER;
BEGIN
  SELECT * INTO v_row FROM user_cosmetics
  WHERE user_id = p_user_id AND cosmetic_id = p_cosmetic_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_owned');
  END IF;

  -- Refund-and-keep guard, read-time arm: a suspended row is refused only
  -- while the balance is negative. Once the user restores their balance the
  -- same call succeeds — the suspension lifts by itself, no un-suspend write.
  IF v_row.suspended THEN
    SELECT stepovr_points INTO v_balance FROM profiles WHERE id = p_user_id;
    IF COALESCE(v_balance, 0) < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'suspended');
    END IF;
  END IF;

  -- One equipped per kind: unequip every sibling and equip the target in the
  -- SAME statement, so no interleaving can leave two equipped rows of a kind.
  UPDATE user_cosmetics
  SET equipped = (cosmetic_id = p_cosmetic_id)
  WHERE user_id = p_user_id AND kind = v_row.kind;

  RETURN jsonb_build_object(
    'success', true,
    'cosmetic_id', p_cosmetic_id,
    'kind', v_row.kind
  );
END;
$$;

-- ── Streak Freeze bank ──────────────────────────────────────────────────────
-- Fair-neutral sink (advisory §2 #3): protects the habit metric only — never
-- touches ELO, answers, or the wallet beyond its own purchase price.
CREATE TABLE IF NOT EXISTS user_streak_freezes (
  user_id             UUID        PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  banked              INTEGER     NOT NULL DEFAULT 0 CHECK (banked BETWEEN 0 AND 2),
  -- The missed DAY the last freeze covered — the per-day idempotency anchor
  -- for consume_streak_freeze (a racing double-fire burns one freeze, not two).
  last_freeze_used_on DATE,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE user_streak_freezes ENABLE ROW LEVEL SECURITY;
-- Own-row read; all writes go through the SECURITY DEFINER functions below.
CREATE POLICY "own streak freezes read" ON user_streak_freezes
  FOR SELECT USING ((select auth.uid()) = user_id);

-- ── PURCHASE: 150 pts via spend_points, bank cap 2 ─────────────────────────
-- Returns JSONB:
--   { success:true,  banked, remaining_points }
--   { success:true,  idempotent:true, banked, remaining_points }   replayed tap
--   { success:false, error:'bank_full', banked }
--   { success:false, error:'insufficient_points', available, required }
--   { success:false, error:'user_not_found' | 'request_id_required' }
CREATE OR REPLACE FUNCTION purchase_streak_freeze(
  p_user_id    UUID,
  p_cost       INTEGER,
  p_request_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_banked  INTEGER;
  v_balance INTEGER;
  v_spend   JSONB;
  v_key     TEXT;
BEGIN
  IF p_request_id IS NULL OR length(trim(p_request_id)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_id_required');
  END IF;
  v_key := 'streak_freeze:' || p_user_id || ':' || p_request_id;

  -- Same per-user serialisation as purchase_cosmetic (the spend_points lock).
  SELECT stepovr_points INTO v_balance
  FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  INSERT INTO user_streak_freezes (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  SELECT banked INTO v_banked
  FROM user_streak_freezes WHERE user_id = p_user_id;

  -- Replay guard BEFORE the cap check: a replayed tap of an applied purchase
  -- must report its original success even if the bank has since filled.
  IF EXISTS (SELECT 1 FROM points_ledger WHERE idempotency_key = v_key) THEN
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'banked', COALESCE(v_banked, 0),
      'remaining_points', COALESCE(v_balance, 0)
    );
  END IF;

  -- Bank cap 2 (advisory §2 #3); the CHECK constraint is the backstop.
  IF COALESCE(v_banked, 0) >= 2 THEN
    RETURN jsonb_build_object(
      'success', false, 'error', 'bank_full',
      'banked', COALESCE(v_banked, 0)
    );
  END IF;

  v_spend := spend_points(p_user_id, p_cost, 'streak_freeze', v_key, NULL);
  IF NOT COALESCE((v_spend->>'success')::boolean, false) THEN
    RETURN v_spend;
  END IF;

  UPDATE user_streak_freezes
  SET banked = banked + 1, updated_at = now()
  WHERE user_id = p_user_id
  RETURNING banked INTO v_banked;

  RETURN jsonb_build_object(
    'success', true,
    'banked', v_banked,
    'remaining_points', COALESCE((v_spend->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── CONSUME: cover exactly one missed day, idempotent per missed date ──────
-- Called by SupabaseService.updateDailyStreak at the EXACT spot a 1-day-missed
-- streak would reset (last_active = day before yesterday): a banked freeze is
-- burned and the streak preserved. A 2+ day gap never reaches this — it
-- always resets.
--
-- The WHERE is the whole race story: two concurrent streak advances (two
-- game-end paths racing) serialise on the row lock; the loser sees
-- last_freeze_used_on already = p_missed_date, takes the idempotent branch,
-- and ALSO reports consumed:true — so both callers preserve the streak while
-- exactly one freeze is burned.
--
-- Returns JSONB:
--   { consumed:true,  banked }
--   { consumed:true,  idempotent:true, banked }   this missed day already covered
--   { consumed:false, banked }                    nothing banked — streak resets
CREATE OR REPLACE FUNCTION consume_streak_freeze(
  p_user_id     UUID,
  p_missed_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_banked  INTEGER;
  v_already BOOLEAN;
BEGIN
  UPDATE user_streak_freezes
  SET banked = banked - 1,
      last_freeze_used_on = p_missed_date,
      updated_at = now()
  WHERE user_id = p_user_id
    AND banked > 0
    AND last_freeze_used_on IS DISTINCT FROM p_missed_date
  RETURNING banked INTO v_banked;

  IF FOUND THEN
    RETURN jsonb_build_object('consumed', true, 'banked', v_banked);
  END IF;

  SELECT banked, (last_freeze_used_on = p_missed_date)
    INTO v_banked, v_already
  FROM user_streak_freezes WHERE user_id = p_user_id;

  IF COALESCE(v_already, false) THEN
    RETURN jsonb_build_object(
      'consumed', true, 'idempotent', true,
      'banked', COALESCE(v_banked, 0)
    );
  END IF;

  RETURN jsonb_build_object('consumed', false, 'banked', COALESCE(v_banked, 0));
END;
$$;

-- ── Refund-and-keep guard: the quiz-unlock arm ──────────────────────────────
ALTER TABLE user_quiz_unlocks
  ADD COLUMN IF NOT EXISTS suspended BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN user_quiz_unlocks.suspended IS
  'Refund-and-keep guard (Monetization v3 Phase 5). Effective suspension is (suspended AND profiles.stepovr_points < 0), evaluated at read time (SupabaseService.getUnlockedQuizKeys) — restoring the balance lifts it with no write.';

-- ── REPLACE: refund_iap_consumption + entitlement suspension ────────────────
-- Existing behaviour (20260706000000) preserved exactly — same signature, same
-- return shape, same clawback via revoke_points (balances may go below zero by
-- design). NEW: when the clawback leaves the balance negative, entitlements
-- purchased since the refunded pack's credit (cosmetics + quiz unlocks) are marked
-- suspended. The read paths treat a row as owned only when
-- NOT (suspended AND balance < 0), so the moment the user's balance is
-- restored — new pack, faucets — everything comes back without any
-- un-suspend write. This closes the buy-pack → buy-catalog → refund-the-pack
-- → keep-everything loop (advisory §7) for permanent Points-priced goods.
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

  -- Refund-and-keep guard: only a NEGATIVE post-clawback balance suspends
  -- (a user who refunds but still covers their spending keeps everything).
  --
  -- The window is anchored to the refunded pack's own CREDIT time, not the
  -- refund's arrival: store refunds can land 60-90 days after purchase, and a
  -- fixed look-back from "now" would leave the buy-pack → buy-catalog →
  -- refund-on-day-15 → keep-everything loop wide open. Everything acquired at
  -- or after the credit is plausibly funded by the refunded Points.
  --
  -- Each episode also RESETS the flags first, so the suspension set is exactly
  -- what this refund funded — an earlier episode's stale flags (which persist
  -- after read-time auto-lift) can't re-bite purchases from another era.
  IF COALESCE((v_revoke->>'remaining_points')::integer, 0) < 0 THEN
    UPDATE user_cosmetics SET suspended = false
    WHERE user_id = v_row.user_id AND suspended;
    UPDATE user_quiz_unlocks SET suspended = false
    WHERE user_id = v_row.user_id AND suspended;

    UPDATE user_cosmetics
    SET suspended = true
    WHERE user_id = v_row.user_id
      AND purchased_at >= v_row.created_at;

    UPDATE user_quiz_unlocks
    SET suspended = true
    WHERE user_id = v_row.user_id
      AND unlocked_at >= v_row.created_at;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'user_id', v_row.user_id,
    'remaining_points', COALESCE((v_revoke->>'remaining_points')::integer, 0)
  );
END;
$$;

-- ── Lock everything to the service role ─────────────────────────────────────
REVOKE EXECUTE ON FUNCTION purchase_cosmetic(uuid, text, text, integer, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purchase_cosmetic(uuid, text, text, integer, integer, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION equip_cosmetic(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION equip_cosmetic(uuid, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION purchase_streak_freeze(uuid, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purchase_streak_freeze(uuid, integer, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION consume_streak_freeze(uuid, date)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_streak_freeze(uuid, date)
  TO service_role;

-- refund_iap_consumption keeps its existing service_role-only grant
-- (CREATE OR REPLACE preserves ACLs — see 20260706000000).

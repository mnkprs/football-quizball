-- ── Duel powers (Monetization v3 Phase 2) ───────────────────────────────────
-- docs/plans/2026-07-31-monetization-v3-phases.md §Phase 2 + advisory §3.
--
-- Powers become usable in duels behind the powers.duel flag. The governing
-- invariant, promoted here from an accident of the code to a rule: DUELS NEVER
-- WRITE ELO. The only exemption is the pre-existing reservation no-show
-- forfeit (-5, mode 'duel_forfeit'). Any future competitive duel ladder must
-- be a SEPARATE rating that is explicitly power-tolerant — never solo ELO.
--
--   • duel_games.power_state   — per-player armed 2x + per-duel usage counters.
--                                Lives on the row (not Redis) so the opponent's
--                                "2x armed" badge rides the existing realtime
--                                publication, and so a duel arm can never
--                                collide with the solo arm's Redis key.
--   • duel_power_events        — per-ANSWER audit trail (duels write no
--                                elo_history rows). Deliberately records EVERY
--                                answer, not just assisted ones: the anomaly
--                                flagger's window is "unassisted answers", so a
--                                power-uses-only table could never flag anyone.
--   • refund_power_charge      — the first charge-returning RPC. Refunds are
--                                +1 CHARGE, never +N Points: a Points refund
--                                would mint currency from a duel action.
--   • cheating_flags.mode      — widened to accept 'duel'.

-- Schema drift repair: question_started_at exists in production but has no
-- migration in this repo (applied out-of-band). Without this, a fresh
-- `supabase db reset` yields a schema the duel service cannot write to.
ALTER TABLE duel_games
  ADD COLUMN IF NOT EXISTS question_started_at TIMESTAMPTZ;

-- Per-duel power state, keyed by role:
--   { "host": { "armed2x": true, "skips": 1, "doubles": 1, "reveals": 2 },
--     "guest": { ... } }
-- Counters count ATTEMPTS (not successes): a skip that loses the CAS race
-- refunds the charge but still burns the attempt, so a bot cannot spam skip
-- requests until one lands at the perfect denial moment.
ALTER TABLE duel_games
  ADD COLUMN IF NOT EXISTS power_state JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN duel_games.power_state IS
  'Monetization v3 Phase 2: per-role armed-2x flag + per-duel power attempt counters. Opponent-visible by design (rides the existing realtime publication).';

-- ── Per-answer duel audit (the elo_history.power_used analogue) ─────────────
CREATE TABLE IF NOT EXISTS duel_power_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  duel_id            UUID NOT NULL REFERENCES duel_games(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  question_index     INTEGER NOT NULL,
  -- 'duel' for standard, 'duel_logo' for logo duels. Must match the value the
  -- anomaly flagger passes, and question_difficulty must be UPPERCASE — the
  -- flagger filters .in('question_difficulty', ['HARD','EXPERT']).
  mode               TEXT NOT NULL,
  question_difficulty TEXT,
  correct            BOOLEAN NOT NULL DEFAULT false,
  timed_out          BOOLEAN NOT NULL DEFAULT false,
  -- NULL for an unassisted answer. Same TEXT[] shape as elo_history.power_used
  -- so the flagger's `!power_used?.length` predicate works verbatim.
  power_used         TEXT[],
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The anomaly flagger's window query.
CREATE INDEX IF NOT EXISTS idx_duel_power_events_flagger
  ON duel_power_events (user_id, mode, created_at DESC);
-- The skip-refund lookup: "which charges did the opponent burn on this index?"
CREATE INDEX IF NOT EXISTS idx_duel_power_events_question
  ON duel_power_events (duel_id, question_index);

-- No policies: this is an anti-cheat audit trail, same posture as
-- cheating_flags. Players must not read their own power-audit rows.
-- service_role bypasses RLS.
ALTER TABLE duel_power_events ENABLE ROW LEVEL SECURITY;

-- ── Let the anomaly flagger flag duels ──────────────────────────────────────
ALTER TABLE cheating_flags DROP CONSTRAINT IF EXISTS cheating_flags_mode_check;
ALTER TABLE cheating_flags ADD CONSTRAINT cheating_flags_mode_check
  CHECK (mode IN ('solo', 'logo_quiz', 'logo_quiz_hardcore', 'duel', 'duel_logo'));

COMMENT ON COLUMN cheating_flags.mode IS
  'Mode the flag was raised in. Duel modes read from duel_power_events (duels write no elo_history rows); every other mode reads elo_history.';

-- ── Charge refunds ──────────────────────────────────────────────────────────
-- Idempotency ledger for refund_power_charge. Tiny by design: one row per
-- refund event. Created BEFORE the function that writes it.
CREATE TABLE IF NOT EXISTS power_charge_refunds (
  ref        TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  power      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE power_charge_refunds ENABLE ROW LEVEL SECURITY;

-- Returns one charge to a user. The counterpart to consume_power_charge, for
-- the three Phase 2 paths that must undo a consumption:
--   1. a skip that loses the CAS race (the question was already claimed)
--   2. an armed 2x the duel ends without ever firing
--   3. an opponent's question-scoped charge destroyed by a landed skip
--
-- Idempotent on p_ref so a retried response or a double-fired auto-release
-- cannot mint free charges — consume_power_charge has no such key, so the
-- refund side must carry one. Ref convention:
--   duel:<duel_id>:<question_index>:<power>:<user_id>
--
-- Returns JSONB:
--   { success:true,  charges }
--   { success:true,  idempotent:true, charges }   replayed refund
--   { success:false, error:… }
CREATE OR REPLACE FUNCTION refund_power_charge(
  p_user_id UUID,
  p_power   TEXT,
  p_ref     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_charges INTEGER;
BEGIN
  IF p_ref IS NULL OR length(trim(p_ref)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'ref_required');
  END IF;

  INSERT INTO power_charge_refunds (ref, user_id, power)
  VALUES (p_ref, p_user_id, p_power)
  ON CONFLICT (ref) DO NOTHING;

  IF NOT FOUND THEN
    SELECT charges INTO v_charges
    FROM user_power_charges
    WHERE user_id = p_user_id AND power = p_power;
    RETURN jsonb_build_object(
      'success', true, 'idempotent', true,
      'charges', COALESCE(v_charges, 0)
    );
  END IF;

  INSERT INTO user_power_charges (user_id, power, charges)
  VALUES (p_user_id, p_power, 1)
  ON CONFLICT (user_id, power)
  DO UPDATE SET charges = user_power_charges.charges + 1
  RETURNING charges INTO v_charges;

  RETURN jsonb_build_object('success', true, 'charges', COALESCE(v_charges, 0));
END;
$$;

-- ── Atomic per-duel power bookkeeping ───────────────────────────────────────
-- power_state holds BOTH roles in one JSONB blob, so a read-modify-write in
-- application code is a lost update waiting to happen: two concurrent writers
-- each persist a stale whole-blob snapshot, and the later one silently undoes
-- the earlier (resurrecting a spent 2x arm, or wiping the opponent's counters).
-- This does the cap check and the increment inside ONE statement, so the row
-- lock serializes concurrent callers and only the addressed key is touched.
--
-- Returns JSONB:
--   { claimed:true,  power_state }
--   { claimed:false, error:'power_cap_reached' | 'game_not_active' }
CREATE OR REPLACE FUNCTION claim_duel_power_attempt(
  p_game_id UUID,
  p_role    TEXT,
  p_field   TEXT,
  p_cap     INTEGER,
  p_arm     BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_state  JSONB;
  v_active BOOLEAN;
BEGIN
  IF p_role NOT IN ('host', 'guest') THEN
    RETURN jsonb_build_object('claimed', false, 'error', 'invalid_role');
  END IF;

  UPDATE duel_games
  SET power_state = CASE
        WHEN p_arm THEN jsonb_set(
          jsonb_set(
            COALESCE(power_state, '{}'::jsonb),
            ARRAY[p_role, p_field],
            to_jsonb(COALESCE((power_state -> p_role ->> p_field)::int, 0) + 1),
            true),
          ARRAY[p_role, 'armed2x'], 'true'::jsonb, true)
        ELSE jsonb_set(
          COALESCE(power_state, '{}'::jsonb),
          ARRAY[p_role, p_field],
          to_jsonb(COALESCE((power_state -> p_role ->> p_field)::int, 0) + 1),
          true)
      END,
      updated_at = now()
  WHERE id = p_game_id
    AND status = 'active'
    -- The cap check lives in the WHERE so it is evaluated under the same row
    -- lock as the increment; a JS-side check would let two callers both pass.
    AND COALESCE((power_state -> p_role ->> p_field)::int, 0) < p_cap
  RETURNING power_state INTO v_state;

  IF FOUND THEN
    RETURN jsonb_build_object('claimed', true, 'power_state', v_state);
  END IF;

  SELECT (status = 'active') INTO v_active FROM duel_games WHERE id = p_game_id;
  RETURN jsonb_build_object(
    'claimed', false,
    'error', CASE WHEN COALESCE(v_active, false)
                  THEN 'power_cap_reached' ELSE 'game_not_active' END
  );
END;
$$;

-- Clears a role's armed 2x (used to release an arm the duel ended without
-- firing). Returns true when an arm was actually cleared, so the caller only
-- refunds a charge that really went unused.
CREATE OR REPLACE FUNCTION release_duel_double(
  p_game_id UUID,
  p_role    TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_role NOT IN ('host', 'guest') THEN RETURN false; END IF;

  UPDATE duel_games
  SET power_state = jsonb_set(
        COALESCE(power_state, '{}'::jsonb),
        ARRAY[p_role, 'armed2x'], 'false'::jsonb, true),
      updated_at = now()
  WHERE id = p_game_id
    AND COALESCE((power_state -> p_role ->> 'armed2x')::boolean, false) = true;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

-- ── Lock the value-moving path to the service role ──────────────────────────
REVOKE EXECUTE ON FUNCTION refund_power_charge(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refund_power_charge(uuid, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION claim_duel_power_attempt(uuid, text, text, integer, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_duel_power_attempt(uuid, text, text, integer, boolean)
  TO service_role;

REVOKE EXECUTE ON FUNCTION release_duel_double(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION release_duel_double(uuid, text) TO service_role;

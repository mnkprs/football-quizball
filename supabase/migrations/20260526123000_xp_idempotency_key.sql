-- Add idempotency support to award_xp so retries of the same logical event
-- (same userId + match_id + source, or any explicit caller-supplied key)
-- do not double-award XP.
--
-- Root cause: backend XpService was updated to pass `p_idempotency_key` to
-- the RPC but the database function still had the 4-arg signature, so
-- PostgREST returned PGRST202 "Could not find the function ... in the
-- schema cache" and the answer endpoint 500'd.

-- Replay-order shim (2026-08-09, genesis-baseline work): xp_history is created
-- by 20260606000000_xp_system.sql, whose authored timestamp sorts AFTER this
-- hotfix; in production the table already existed when this ran (real apply
-- order differed from authored order). Pre-create it here with the shape
-- verbatim from 20260606000000 (whose CREATE TABLE IF NOT EXISTS then no-ops).
CREATE TABLE IF NOT EXISTS xp_history (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES profiles(id) ON DELETE CASCADE NOT NULL,
  amount integer NOT NULL,
  source text NOT NULL,
  metadata jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now()
);

ALTER TABLE xp_history
  ADD COLUMN IF NOT EXISTS idempotency_key text;

-- Partial unique index: only enforce uniqueness when the key is set, so the
-- 1.6k pre-existing rows (NULL keys) remain valid.
CREATE UNIQUE INDEX IF NOT EXISTS uq_xp_history_idempotency_key
  ON xp_history (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Drop the old 4-arg overload before creating the new one so PostgREST's
-- schema cache resolves to a single, unambiguous signature.
DROP FUNCTION IF EXISTS award_xp(uuid, integer, text, jsonb);

CREATE OR REPLACE FUNCTION award_xp(
  p_user_id uuid,
  p_amount integer,
  p_source text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_xp integer;
  v_old_level integer;
  v_new_xp integer;
  v_new_level integer;
  v_inserted_id uuid;
BEGIN
  -- Lock the profile row to serialize concurrent awards for the same user.
  SELECT xp, level INTO v_old_xp, v_old_level
    FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'user_not_found');
  END IF;

  -- Insert-first dedupe: if an xp_history row with this idempotency_key
  -- already exists, the conflict short-circuits the award.
  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO xp_history (user_id, amount, source, metadata, idempotency_key)
    VALUES (p_user_id, p_amount, p_source, p_metadata, p_idempotency_key)
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NULL THEN
      -- Retry detected: return a no-op with the user's CURRENT totals so
      -- the UI doesn't replay a level-up animation or double-count XP.
      RETURN jsonb_build_object(
        'xp_gained', 0,
        'total_xp', v_old_xp,
        'level', v_old_level,
        'leveled_up', false,
        'deduplicated', true
      );
    END IF;
  ELSE
    INSERT INTO xp_history (user_id, amount, source, metadata)
    VALUES (p_user_id, p_amount, p_source, p_metadata);
  END IF;

  v_new_xp := v_old_xp + p_amount;

  -- Level curve: floor(100 * level^1.5) XP required to reach `level + 1`.
  v_new_level := 1;
  WHILE floor(100 * power(v_new_level + 1, 1.5)) <= v_new_xp LOOP
    v_new_level := v_new_level + 1;
  END LOOP;

  UPDATE profiles SET xp = v_new_xp, level = v_new_level WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'xp_gained', p_amount,
    'total_xp', v_new_xp,
    'level', v_new_level,
    'leveled_up', v_new_level > v_old_level
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION award_xp(uuid, integer, text, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION award_xp(uuid, integer, text, jsonb, text)
  TO service_role;

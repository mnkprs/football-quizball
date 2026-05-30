-- Rewarded-ad reward: "watch an ad for +1 duel today", granted ONLY via AdMob
-- server-side verification (SSV).
--
-- Unlike the logo bonus (client-trust), a duel is a competitive, rate-limited,
-- server-enforced resource — a client-callable grant would reintroduce the
-- exact bypass the daily quota exists to prevent (see bot-matchmaker's
-- "unlimited bot duels" guard). So the credit is applied here, by
-- grant_duel_bonus_from_ad(), which the public SSV callback invokes only after
-- verifying AdMob's ECDSA signature. There is intentionally NO client-facing
-- endpoint that calls this function.
--
-- Bonus semantics: TODAY-ONLY. The base free quota is 1 duel/day; each verified
-- ad adds +1 for the current day. The bonus is folded into all three quota
-- checks (check_duel_quota, consume_duel_trial, increment_daily_duel) and
-- resets on the same midnight boundary as daily_duels_played.

-- ── Per-user today-only bonus counter ──────────────────────────────────────
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS daily_duel_bonus INTEGER NOT NULL DEFAULT 0;

-- ── Idempotency ledger for SSV callbacks ───────────────────────────────────
-- AdMob retries the callback until it gets a 2xx, so the transaction_id is the
-- dedup key: one ad = at most one +1, no matter how many times AdMob calls.
-- RLS on with no policies → unreachable via the anon/authenticated PostgREST
-- API; only the service role (and SECURITY DEFINER funcs) can touch it.
CREATE TABLE IF NOT EXISTS duel_ad_grants (
  transaction_id TEXT PRIMARY KEY,
  user_id        UUID NOT NULL,
  granted_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE duel_ad_grants ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_duel_ad_grants_user ON duel_ad_grants (user_id);

-- ── SSV grant: verify-then-credit, idempotent on transaction_id ────────────
-- Returns TRUE when this call actually applied a +1 (first time for this
-- transaction_id), FALSE when it was a duplicate (already granted). Callers
-- treat both as success (respond 200 to AdMob so retries stop); only a thrown
-- error should surface as non-2xx so AdMob retries a transient failure.
CREATE OR REPLACE FUNCTION grant_duel_bonus_from_ad(
  p_user_id UUID,
  p_transaction_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows INTEGER;
  v_reset DATE;
BEGIN
  -- Dedup first. ON CONFLICT DO NOTHING makes the insert idempotent.
  INSERT INTO duel_ad_grants (transaction_id, user_id)
  VALUES (p_transaction_id, p_user_id)
  ON CONFLICT (transaction_id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN false; -- already processed this AdMob transaction
  END IF;

  -- Apply today's +1. Reset the day first if the stored reset date is stale,
  -- so a bonus earned yesterday never carries into today.
  SELECT daily_duels_reset_at INTO v_reset
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF v_reset IS NULL OR v_reset < CURRENT_DATE THEN
    UPDATE profiles
    SET daily_duels_played = 0,
        daily_duel_bonus = 1,
        daily_duels_reset_at = CURRENT_DATE
    WHERE id = p_user_id;
  ELSE
    -- Cap the bonus at +1 per day: additional verified ads the same day record
    -- a dedup row (so AdMob stops retrying) but never push the bonus past 1.
    UPDATE profiles
    SET daily_duel_bonus = LEAST(COALESCE(daily_duel_bonus, 0) + 1, 1)
    WHERE id = p_user_id;
  END IF;

  RETURN true;
END;
$$;

-- ── Fold the bonus into the read-only quota probe ──────────────────────────
CREATE OR REPLACE FUNCTION check_duel_quota(p_user_id UUID)
RETURNS TABLE(remaining INTEGER, blocked_until TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
  v_reset_at DATE;
  v_bonus INTEGER;
  v_blocked TIMESTAMPTZ;
BEGIN
  SELECT daily_duels_played, daily_duels_reset_at, daily_duel_bonus, duel_queue_blocked_until
  INTO v_count, v_reset_at, v_bonus, v_blocked
  FROM profiles WHERE id = p_user_id;

  -- New day → played and bonus both reset to 0 (bonus is today-only).
  IF v_reset_at IS NULL OR v_reset_at < CURRENT_DATE THEN
    v_count := 0;
    v_bonus := 0;
  END IF;

  -- Limit is (1 base + today's ad bonus). Surface remaining as max(0, cap - count).
  remaining := GREATEST(0, (1 + COALESCE(v_bonus, 0)) - COALESCE(v_count, 0));
  IF v_blocked IS NOT NULL AND v_blocked <= NOW() THEN
    blocked_until := NULL;
  ELSE
    blocked_until := v_blocked;
  END IF;
  RETURN NEXT;
END;
$$;

-- ── Fold the bonus into the authoritative consume ──────────────────────────
CREATE OR REPLACE FUNCTION consume_duel_trial(p_user_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
  v_reset_at DATE;
  v_bonus INTEGER;
BEGIN
  SELECT daily_duels_played, daily_duels_reset_at, daily_duel_bonus
  INTO v_count, v_reset_at, v_bonus
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF v_reset_at IS NULL OR v_reset_at < CURRENT_DATE THEN
    v_count := 0;
    v_bonus := 0;
  END IF;

  IF v_count >= 1 + COALESCE(v_bonus, 0) THEN
    -- Always reset the streak even if we couldn't consume — they did show up.
    UPDATE profiles
    SET consecutive_no_show_duels = 0,
        daily_duel_bonus = COALESCE(v_bonus, 0),
        daily_duels_reset_at = CURRENT_DATE
    WHERE id = p_user_id;
    RETURN -1;
  END IF;

  UPDATE profiles
  SET daily_duels_played = v_count + 1,
      daily_duels_reset_at = CURRENT_DATE,
      daily_duel_bonus = COALESCE(v_bonus, 0),
      consecutive_no_show_duels = 0
  WHERE id = p_user_id;

  RETURN v_count + 1;
END;
$$;

-- ── Fold the bonus into the legacy increment (kept consistent even if unused) ─
CREATE OR REPLACE FUNCTION increment_daily_duel(p_user_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
  v_reset_at DATE;
  v_bonus INTEGER;
BEGIN
  SELECT daily_duels_played, daily_duels_reset_at, daily_duel_bonus
  INTO v_count, v_reset_at, v_bonus
  FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF v_reset_at IS NULL OR v_reset_at < CURRENT_DATE THEN
    v_count := 0;
    v_bonus := 0;
  END IF;

  IF v_count >= 1 + COALESCE(v_bonus, 0) THEN
    RETURN -1;
  END IF;

  UPDATE profiles
  SET daily_duels_played = v_count + 1,
      daily_duels_reset_at = CURRENT_DATE
  WHERE id = p_user_id;

  RETURN v_count + 1;
END;
$$;

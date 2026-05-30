-- Rewarded-ad reward: "watch an ad to unlock +N more free logos".
--
-- The free logo pool is the N easiest logos by question_elo (see
-- get_free_logo_cutoff + LogoQuizService.FREE_LOGO_POOL_SIZE = 100). A per-user
-- cumulative bonus widens that pool: the caller passes (100 + logo_bonus_count)
-- as p_pool_size, raising the ELO cutoff so the next-easiest logos become
-- eligible for that user. Cumulative (does NOT reset daily) and capped so the
-- pool can't grow without bound.
--
-- This is the client-trust reward path: logos are content, not a competitive or
-- rate-limited resource, so the abuse ceiling is "a free user sees more free
-- logos" — acceptable without AdMob server-side verification (SSV). The duel
-- reward, by contrast, IS server-verified (see the duel_ad_bonus_ssv migration).

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS logo_bonus_count INTEGER NOT NULL DEFAULT 0;

-- Atomically credit a logo bonus and return the new cumulative total. Capped at
-- 1000 so a tampered client cannot grow the free pool unbounded. SECURITY
-- DEFINER + pinned search_path matches the hardening in
-- 20260618000001_security_definer_search_path.sql (new definer functions are
-- not auto-patched by that one-time loop, so the setting is declared inline).
CREATE OR REPLACE FUNCTION grant_bonus_logos(p_user_id UUID, p_amount INTEGER DEFAULT 10)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_new INTEGER;
BEGIN
  UPDATE profiles
  SET logo_bonus_count = LEAST(COALESCE(logo_bonus_count, 0) + GREATEST(COALESCE(p_amount, 0), 0), 1000)
  WHERE id = p_user_id
  RETURNING logo_bonus_count INTO v_new;
  RETURN COALESCE(v_new, 0);
END;
$$;

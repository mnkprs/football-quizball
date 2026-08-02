-- Leaderboard publication consent (App Store guideline 5.1.2).
--
-- Apple rejected the app because a user's scores could reach the PUBLIC
-- leaderboard without an explicit, prior opt-in. The consent checkbox added to
-- the username modal was client-side only, and it was bypassable: the Android
-- back button dismisses that modal (BackButtonService.dismissOpenOverlay), after
-- which the user can play and their profile row is still eligible for every
-- leaderboard query — none of which filtered on consent.
--
-- This migration makes consent a server-side precondition for PUBLICATION:
-- a profile appears on a public leaderboard only once `leaderboard_consent_at`
-- is set. Gameplay, ELO and private/self stats are untouched — the user's own
-- rank lookups still work, they just aren't listed publicly.

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS leaderboard_consent_at timestamptz;

COMMENT ON COLUMN profiles.leaderboard_consent_at IS
  'When the user explicitly agreed to publish username/country/scores on the public leaderboard (guideline 5.1.2). NULL = never consented = excluded from public leaderboards.';

-- Partial index — every public leaderboard query filters on this.
CREATE INDEX IF NOT EXISTS idx_profiles_leaderboard_consent
  ON profiles (leaderboard_consent_at)
  WHERE leaderboard_consent_at IS NOT NULL;

-- Backfill. The app has never been publicly released (version 1.0 is still
-- pending first App Store approval), so every existing profile belongs to an
-- internal/TestFlight account that went through the profile-setup form. Those
-- rows are grandfathered so the existing test leaderboards don't empty out.
-- There is no re-consent flow for a user whose username is already set, so
-- WITHOUT this backfill those accounts would be permanently unlisted.
UPDATE profiles
SET leaderboard_consent_at = COALESCE(created_at, now())
WHERE username_set = true
  AND leaderboard_consent_at IS NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- Recreate the three RPC-backed leaderboards with the consent filter.
-- Bodies are otherwise unchanged from their original definitions. All three
-- gain `SET search_path = public, pg_temp` (required for SECURITY DEFINER —
-- see 20260618000001_security_definer_search_path.sql; recreating a function
-- drops the setting applied there).
--
-- dummy_users rows are seeded ladder filler owned by us, not real people, so
-- they carry no consent requirement and stay listed.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION get_blitz_leaderboard(p_limit int DEFAULT 10)
RETURNS TABLE(user_id uuid, username text, score int, total_answered int)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM (
    SELECT id AS user_id, username, max_blitz_score AS score, max_blitz_total_answered AS total_answered
    FROM profiles WHERE max_blitz_score > 0 AND leaderboard_consent_at IS NOT NULL
    UNION ALL
    SELECT id AS user_id, username, max_blitz_score AS score, max_blitz_total_answered AS total_answered
    FROM dummy_users WHERE max_blitz_score > 0
  ) t
  ORDER BY score DESC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION get_duel_leaderboard(p_limit int DEFAULT 10)
RETURNS TABLE(user_id uuid, username text, wins int, losses int, games_played int)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH finished AS (
    SELECT
      CASE
        WHEN (scores->>'host')::int > (scores->>'guest')::int THEN host_id
        ELSE guest_id
      END AS winner_id,
      CASE
        WHEN (scores->>'host')::int > (scores->>'guest')::int THEN guest_id
        ELSE host_id
      END AS loser_id
    FROM duel_games
    WHERE status = 'finished'
      AND game_type = 'standard'
      AND scores IS NOT NULL
  ),
  win_counts AS (
    SELECT winner_id AS uid, COUNT(*)::int AS w FROM finished GROUP BY winner_id
  ),
  loss_counts AS (
    SELECT loser_id AS uid, COUNT(*)::int AS l FROM finished GROUP BY loser_id
  ),
  combined AS (
    SELECT
      COALESCE(wc.uid, lc.uid) AS uid,
      COALESCE(wc.w, 0) AS wins,
      COALESCE(lc.l, 0) AS losses
    FROM win_counts wc
    FULL OUTER JOIN loss_counts lc ON wc.uid = lc.uid
  )
  SELECT c.uid AS user_id, p.username, c.wins, c.losses, (c.wins + c.losses) AS games_played
  FROM combined c
  JOIN profiles p ON p.id = c.uid
  WHERE c.wins > 0
    AND p.leaderboard_consent_at IS NOT NULL
  ORDER BY c.wins DESC, c.losses ASC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION get_logo_duel_leaderboard(p_limit int DEFAULT 10)
RETURNS TABLE(user_id uuid, username text, wins int, losses int, games_played int)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH finished AS (
    SELECT
      CASE WHEN (scores->>'host')::int > (scores->>'guest')::int THEN host_id ELSE guest_id END AS winner_id,
      CASE WHEN (scores->>'host')::int > (scores->>'guest')::int THEN guest_id ELSE host_id END AS loser_id
    FROM duel_games
    WHERE status = 'finished' AND game_type = 'logo' AND scores IS NOT NULL
  ),
  win_counts AS (SELECT winner_id AS uid, COUNT(*)::int AS w FROM finished GROUP BY winner_id),
  loss_counts AS (SELECT loser_id AS uid, COUNT(*)::int AS l FROM finished GROUP BY loser_id),
  combined AS (
    SELECT COALESCE(wc.uid, lc.uid) AS uid,
           COALESCE(wc.w, 0) AS wins,
           COALESCE(lc.l, 0) AS losses
    FROM win_counts wc FULL OUTER JOIN loss_counts lc ON wc.uid = lc.uid
  )
  SELECT c.uid, p.username, c.wins, c.losses, (c.wins + c.losses) AS games_played
  FROM combined c JOIN profiles p ON p.id = c.uid
  WHERE c.wins > 0
    AND p.leaderboard_consent_at IS NOT NULL
  ORDER BY c.wins DESC, c.losses ASC
  LIMIT p_limit;
$$;

-- ── Duel boards: win%-ladder ────────────────────────────────────────────────
-- Product decision (2026-08-10, Board tab redesign follow-up): both duel
-- boards rank by WIN RATIO, not raw wins — the UI already presents "Win %"
-- as the primary score, and ranking by wins let a 30–40 (43%) player sit
-- above a 20–0 (100%) player.
--
-- Ladder policy (identical for both boards + both rank RPCs):
--   • Eligibility: games_played >= 3 (the minimum-games rule — one lucky win
--     must not crown a champion). Ineligible players are absent from the
--     board and get a NULL rank (backend maps NULL → 0 = "unranked").
--     The old `wins > 0` gate is gone: an eligible 0-win player is ranked,
--     honestly, at the bottom.
--   • Order (fully deterministic): win_pct DESC, wins DESC, losses ASC,
--     username ASC, user_id ASC.
--   • Rank population = the board population: consent-visible players
--     (Guideline 5.1.2) plus the caller themselves. Rank is ROW_NUMBER under
--     the exact board ordering, so the me-bar's "#N" always agrees with the
--     position the player would occupy on the public board.
--
-- Also closes the hardening TODO from 20260424150000: get_duel_rank and
-- get_duel_user_stats finally get the SECURITY DEFINER search_path pin.

-- ── Standard (trivia) duel ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION get_duel_leaderboard(p_limit int DEFAULT 10)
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
    WHERE status = 'finished' AND game_type = 'standard' AND scores IS NOT NULL
  ),
  win_counts AS (SELECT winner_id AS uid, COUNT(*)::int AS w FROM finished GROUP BY winner_id),
  loss_counts AS (SELECT loser_id AS uid, COUNT(*)::int AS l FROM finished GROUP BY loser_id),
  combined AS (
    SELECT COALESCE(wc.uid, lc.uid) AS uid,
           COALESCE(wc.w, 0) AS wins,
           COALESCE(lc.l, 0) AS losses
    FROM win_counts wc FULL OUTER JOIN loss_counts lc ON wc.uid = lc.uid
  )
  SELECT c.uid AS user_id, p.username, c.wins, c.losses, (c.wins + c.losses) AS games_played
  FROM combined c
  JOIN profiles p ON p.id = c.uid
  WHERE (c.wins + c.losses) >= 3
    AND p.leaderboard_consent_at IS NOT NULL
  ORDER BY
    c.wins::numeric / (c.wins + c.losses) DESC,
    c.wins DESC,
    c.losses ASC,
    p.username ASC,
    c.uid ASC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION get_duel_rank(p_user_id uuid)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH finished AS (
    SELECT
      CASE WHEN (scores->>'host')::int > (scores->>'guest')::int THEN host_id ELSE guest_id END AS winner_id,
      CASE WHEN (scores->>'host')::int > (scores->>'guest')::int THEN guest_id ELSE host_id END AS loser_id
    FROM duel_games
    WHERE status = 'finished' AND game_type = 'standard' AND scores IS NOT NULL
  ),
  win_counts AS (SELECT winner_id AS uid, COUNT(*)::int AS w FROM finished GROUP BY winner_id),
  loss_counts AS (SELECT loser_id AS uid, COUNT(*)::int AS l FROM finished GROUP BY loser_id),
  combined AS (
    SELECT COALESCE(wc.uid, lc.uid) AS uid,
           COALESCE(wc.w, 0) AS wins,
           COALESCE(lc.l, 0) AS losses
    FROM win_counts wc FULL OUTER JOIN loss_counts lc ON wc.uid = lc.uid
  ),
  ladder AS (
    SELECT c.uid,
           ROW_NUMBER() OVER (
             ORDER BY
               c.wins::numeric / (c.wins + c.losses) DESC,
               c.wins DESC,
               c.losses ASC,
               p.username ASC,
               c.uid ASC
           ) AS rn
    FROM combined c
    JOIN profiles p ON p.id = c.uid
    WHERE (c.wins + c.losses) >= 3
      AND (p.leaderboard_consent_at IS NOT NULL OR p.id = p_user_id)
  )
  -- No row (ineligible or never played) → NULL = unranked.
  SELECT rn::int FROM ladder WHERE uid = p_user_id;
$$;

CREATE OR REPLACE FUNCTION get_duel_user_stats(p_user_id uuid)
RETURNS TABLE(wins int, losses int, games_played int)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH finished AS (
    SELECT
      CASE WHEN (scores->>'host')::int > (scores->>'guest')::int THEN host_id ELSE guest_id END AS winner_id
    FROM duel_games
    WHERE status = 'finished' AND game_type = 'standard' AND scores IS NOT NULL
      AND (host_id = p_user_id OR guest_id = p_user_id)
  )
  SELECT
    COUNT(*) FILTER (WHERE winner_id = p_user_id)::int AS wins,
    COUNT(*) FILTER (WHERE winner_id != p_user_id)::int AS losses,
    COUNT(*)::int AS games_played
  FROM finished;
$$;

-- ── Logo duel ───────────────────────────────────────────────────────────────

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
  FROM combined c
  JOIN profiles p ON p.id = c.uid
  WHERE (c.wins + c.losses) >= 3
    AND p.leaderboard_consent_at IS NOT NULL
  ORDER BY
    c.wins::numeric / (c.wins + c.losses) DESC,
    c.wins DESC,
    c.losses ASC,
    p.username ASC,
    c.uid ASC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION get_logo_duel_rank(p_user_id uuid)
RETURNS int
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
  ),
  ladder AS (
    SELECT c.uid,
           ROW_NUMBER() OVER (
             ORDER BY
               c.wins::numeric / (c.wins + c.losses) DESC,
               c.wins DESC,
               c.losses ASC,
               p.username ASC,
               c.uid ASC
           ) AS rn
    FROM combined c
    JOIN profiles p ON p.id = c.uid
    WHERE (c.wins + c.losses) >= 3
      AND (p.leaderboard_consent_at IS NOT NULL OR p.id = p_user_id)
  )
  -- No row (ineligible or never played) → NULL = unranked.
  SELECT rn::int FROM ladder WHERE uid = p_user_id;
$$;

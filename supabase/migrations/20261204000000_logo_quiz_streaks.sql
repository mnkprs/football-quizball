-- Logo quiz streak redesign (2026-12).
--
-- Solo logo quiz stops being rated: the ELO columns stay (frozen; the logo-duel
-- bot matcher still reads logo_quiz_elo) and the commit_logo_quiz_* RPCs are
-- unchanged — the backend now commits elo_after = elo_before. This migration
-- adds the per-mode best streak + accuracy counters, the streak achievements,
-- and two small service_role-only helpers.

-- ── Profile columns ─────────────────────────────────────────────────────────
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS logo_quiz_best_streak          integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS logo_quiz_hardcore_best_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS logo_quiz_normal_correct       integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS logo_quiz_hardcore_correct     integer NOT NULL DEFAULT 0;

-- ── Backfill the per-mode correct counters from elo_history ─────────────────
-- Hardcore: count of correct hardcore history rows.
-- Normal: when the history covers every answer (H >= games played) it is
-- exact; otherwise older answers predate the history, so take the larger of
-- the history count and the legacy combined counter minus hardcore. Both are
-- clamped to the matching games-played counter. logo_quiz_correct is untouched.
UPDATE profiles p
SET logo_quiz_hardcore_correct = s.hc_correct,
    logo_quiz_normal_correct = CASE
      WHEN s.n_total >= p.logo_quiz_games_played
        THEN LEAST(p.logo_quiz_games_played, s.n_correct)
      ELSE LEAST(
        p.logo_quiz_games_played,
        GREATEST(s.n_correct, p.logo_quiz_correct - s.hc_correct)
      )
    END
FROM (
  SELECT pr.id,
         count(eh.user_id) FILTER (WHERE eh.mode = 'logo_quiz')                  AS n_total,
         count(eh.user_id) FILTER (WHERE eh.mode = 'logo_quiz' AND eh.correct)   AS n_correct,
         LEAST(
           pr.logo_quiz_hardcore_games_played,
           count(eh.user_id) FILTER (WHERE eh.mode = 'logo_quiz_hardcore' AND eh.correct)
         )                                                                        AS hc_correct
  FROM profiles pr
  LEFT JOIN elo_history eh
    ON eh.user_id = pr.id AND eh.mode IN ('logo_quiz', 'logo_quiz_hardcore')
  GROUP BY pr.id, pr.logo_quiz_hardcore_games_played
) s
WHERE s.id = p.id;

-- ── Streak achievements ─────────────────────────────────────────────────────
INSERT INTO achievements VALUES
  ('logo_streak_5','Crest Combo','Identify 5 logos in a row','🔥','mode','logo_streak','{"min":5}'),
  ('logo_streak_10','Crest Run','Identify 10 logos in a row','⚡','mode','logo_streak','{"min":10}'),
  ('logo_streak_25','Crest Machine','Identify 25 logos in a row','👑','mode','logo_streak','{"min":25}')
ON CONFLICT (id) DO NOTHING;

-- ── record_logo_quiz_correct ────────────────────────────────────────────────
-- One statement: +1 on the mode's correct counter and raise the mode's best
-- streak with GREATEST, so concurrent answers can never lower it. Returns the
-- saved best for the mode.
CREATE OR REPLACE FUNCTION record_logo_quiz_correct(
  p_user_id  uuid,
  p_hardcore boolean,
  p_streak   integer
) RETURNS integer
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  UPDATE profiles
  SET logo_quiz_normal_correct = logo_quiz_normal_correct
        + CASE WHEN p_hardcore THEN 0 ELSE 1 END,
      logo_quiz_hardcore_correct = logo_quiz_hardcore_correct
        + CASE WHEN p_hardcore THEN 1 ELSE 0 END,
      logo_quiz_best_streak = CASE WHEN p_hardcore THEN logo_quiz_best_streak
        ELSE GREATEST(logo_quiz_best_streak, COALESCE(p_streak, 0)) END,
      logo_quiz_hardcore_best_streak = CASE WHEN p_hardcore
        THEN GREATEST(logo_quiz_hardcore_best_streak, COALESCE(p_streak, 0))
        ELSE logo_quiz_hardcore_best_streak END
  WHERE id = p_user_id
  RETURNING CASE WHEN p_hardcore THEN logo_quiz_hardcore_best_streak
                 ELSE logo_quiz_best_streak END;
$$;

-- ── get_logo_streak_distribution ────────────────────────────────────────────
-- Normal-mode best-streak histogram (players with a best > 0), for the streak
-- saver's "beats X% of players" line. One row per distinct best, so it stays
-- small and is never truncated by the PostgREST row cap.
CREATE OR REPLACE FUNCTION get_logo_streak_distribution()
RETURNS TABLE (best_streak integer, players bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT logo_quiz_best_streak, count(*)
  FROM profiles
  WHERE logo_quiz_best_streak > 0
  GROUP BY logo_quiz_best_streak
  ORDER BY logo_quiz_best_streak;
$$;

REVOKE EXECUTE ON FUNCTION record_logo_quiz_correct(uuid, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_logo_quiz_correct(uuid, boolean, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION get_logo_streak_distribution()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_logo_streak_distribution()
  TO service_role;

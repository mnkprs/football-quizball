-- Rewarded-ad "+N free logos" reward — now also returns the newly-unlocked logos
-- so the client can drop the user into a one-shot, UNRANKED showcase session of
-- exactly those logos right after the ad (see LogoShowcaseService +
-- LogoQuizComponent.startShowcaseSession on the frontend).
--
-- Context: the free logo pool is the N easiest logos by question_elo. A per-user
-- cumulative `logo_bonus_count` widens that pool (see 20260624000000_logo_ad_bonus).
-- That widening is UNCHANGED here — the bonus logos remain eligible for ranked
-- solo draws (the user can still earn ELO on them later). This migration only
-- additionally surfaces *which* logos a given grant unlocked, so the reward feels
-- tangible immediately instead of silently widening an ELO cutoff the player can't
-- see.
--
-- The "newly-unlocked band" is computed ATOMICALLY inside the function from the
-- captured pre-update bonus (NOT `new - 10`): the LEAST(...,1000) clamp means the
-- effective delta can be < the requested amount near the cap, and computing the
-- band in the same FOR UPDATE transaction prevents two racing grants from
-- returning overlapping bands. Band = ranks (base+old+1)..(base+new) ordered by
-- question_elo ASC (stable id tiebreak) — i.e. "the next N easiest logos". Near
-- the cap / past the total logo count the band is short or empty (OFFSET past the
-- last row), in which case the client shows "you've unlocked everything" instead
-- of launching an empty session.
--
-- NOTE: this is a RANK slice, an approximation of the ELO-THRESHOLD eligibility
-- the ranked draw actually uses (draw_logo_questions_by_elo gates on
-- question_elo <= get_free_logo_cutoff(100+bonus)). When logos TIE on question_elo
-- at the boundary, the showcased set can differ slightly from the exact
-- "crossed-from-ineligible-to-eligible" set (e.g. it may include a tied logo that
-- was already free). This is purely cosmetic: the showcase is unranked, and the
-- band tops out at rank base+new whose elo <= the new cutoff, so it can NEVER
-- surface a Pro-only (above-cutoff) logo. Exact-eligibility matching would mean
-- selecting WHERE question_elo > old_cutoff AND <= new_cutoff, but the rank slice
-- guarantees a clean "exactly N" reveal, which is the better UX here.
--
-- Each band element is shaped like the anon-pool entry (answers + image URLs
-- baked in) so the showcase plays fully client-side. This is the same client-trust
-- posture as getAnonPool / the original grant: an UNRANKED logo reveal has no
-- ELO/leaderboard/achievement to cheat, so disclosing answers carries no
-- game-integrity risk.

-- Return type changes from INTEGER → jsonb, so the old signature must be dropped
-- first (CREATE OR REPLACE cannot change a function's return type).
DROP FUNCTION IF EXISTS grant_bonus_logos(uuid, integer);

CREATE OR REPLACE FUNCTION grant_bonus_logos(
  p_user_id UUID,
  p_amount INTEGER DEFAULT 10,
  -- Base free-pool size (mirrors LogoQuizService.FREE_LOGO_POOL_SIZE = 100).
  -- Passed by the caller so the rank offset never drifts from the TS constant.
  p_base_pool_size INTEGER DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old INTEGER;
  v_new INTEGER;
  v_unlocked jsonb;
BEGIN
  -- Lock the row and capture the pre-update bonus atomically.
  SELECT COALESCE(logo_bonus_count, 0) INTO v_old
  FROM profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('bonus_logos', 0, 'unlocked', '[]'::jsonb);
  END IF;

  -- Apply the clamped increment (capped at 1000 so a tampered client cannot grow
  -- the free pool unbounded — same cap as the original migration).
  v_new := LEAST(v_old + GREATEST(COALESCE(p_amount, 0), 0), 1000);

  UPDATE profiles
  SET logo_bonus_count = v_new
  WHERE id = p_user_id;

  IF v_new > v_old THEN
    SELECT COALESCE(jsonb_agg(band.entry ORDER BY band.entry_elo, band.entry_id), '[]'::jsonb)
    INTO v_unlocked
    FROM (
      SELECT
        qp.question_elo AS entry_elo,
        qp.id AS entry_id,
        jsonb_build_object(
          'id', qp.id,
          'difficulty', qp.difficulty,
          'correct_answer', COALESCE(qp.question->>'correct_answer', ''),
          'image_url', COALESCE(qp.question->'meta'->>'easy_image_url', qp.image_url, ''),
          'hard_image_url', COALESCE(qp.question->'meta'->>'hard_image_url', qp.image_url, ''),
          'original_image_url', COALESCE(qp.question->'meta'->>'original_image_url', qp.image_url, ''),
          'league', COALESCE(qp.question->'meta'->>'league', ''),
          'country', COALESCE(qp.question->'meta'->>'country', ''),
          'slug', COALESCE(qp.question->'meta'->>'slug', '')
        ) AS entry
      FROM question_pool qp
      WHERE qp.category = 'LOGO_QUIZ'
        AND qp.question_elo IS NOT NULL
        AND COALESCE(qp.question->>'correct_answer', '') <> ''
      ORDER BY qp.question_elo ASC, qp.id ASC
      OFFSET (p_base_pool_size + v_old)
      LIMIT (v_new - v_old)
    ) AS band;
  ELSE
    v_unlocked := '[]'::jsonb;
  END IF;

  RETURN jsonb_build_object('bonus_logos', v_new, 'unlocked', v_unlocked);
END;
$$;

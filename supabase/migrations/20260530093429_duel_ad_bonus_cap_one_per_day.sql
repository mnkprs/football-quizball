-- ============================================================================
-- BACKFILL of a dashboard-applied migration (no repo file existed).
-- Applied in production as (20260530093429, duel_ad_bonus_cap_one_per_day)
-- — the version/name pair in supabase_migrations.schema_migrations.
-- Reconstructed 2026-08-09 from the live catalog; see also
-- docs/ops/2026-08-09-db-load-test-report.md (finding 5, orphan migrations).
--
-- The hotfix's signature change: cap the daily duel bonus at +1
-- (`LEAST(COALESCE(daily_duel_bonus, 0) + 1, 1)`) so repeated verified ads the
-- same day dedupe without stacking bonuses. Body below is the captured prod
-- definition of grant_duel_bonus_from_ad.
--
-- Replay notes:
--   * plpgsql bodies are not validated at CREATE time, so referencing
--     duel_ad_grants / profiles.daily_duel_bonus before their in-chain
--     creation (20260624000001_duel_ad_bonus_ssv.sql formalizes both) is fine;
--     that later file CREATE OR REPLACEs this same (uuid, text)->boolean
--     signature and the final state converges.
--   * prod's OTHER capped function, purchase_duel_bonus, needs no backfill: it
--     is born in-chain at 20260704000000_points_ad_ssv.sql with the cap
--     already present (it also post-dates this hotfix — Points didn't exist
--     in May).
--   * SET search_path matches the captured prod def; in prod it was applied to
--     this function by the 20260618000001 sweep.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.grant_duel_bonus_from_ad(p_user_id uuid, p_transaction_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows INTEGER;
  v_reset DATE;
BEGIN
  INSERT INTO duel_ad_grants (transaction_id, user_id)
  VALUES (p_transaction_id, p_user_id)
  ON CONFLICT (transaction_id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN false; -- already processed this AdMob transaction
  END IF;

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

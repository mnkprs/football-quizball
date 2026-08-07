-- Remove the "+10 logos" bonus unlock (2026-08).
--
-- The feature started life as watch-an-ad → grant_bonus_logos (20260624000000),
-- became a Stepover Points sink via purchase_bonus_logos (20260704000000), and
-- is now removed entirely: no client surface offers it (the upgrade modal's
-- logo context is a pure Pro pitch) and POST /api/logo-quiz/unlock-bonus-logos
-- is gone from the backend, so both RPCs are caller-less. Dropping them keeps
-- the money path free of orphaned value-moving SECURITY DEFINER functions.
--
-- Deliberately KEPT (grandfathering — already-purchased unlocks are honored):
--   • profiles.logo_bonus_count — still read by getProfile and the free-pool
--     widening in LogoQuizService.getQuestion (100 + logo_bonus_count).
--   • get_free_logo_cutoff(p_pool_size) — still resolves the widened cutoff.
--   • points_ledger rows with reason 'logo_unlock' — append-only history.

DROP FUNCTION IF EXISTS purchase_bonus_logos(uuid, text, integer, integer, integer);
DROP FUNCTION IF EXISTS grant_bonus_logos(uuid, integer, integer);

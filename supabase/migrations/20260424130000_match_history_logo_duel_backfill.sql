-- Backfill match_history.match_mode = 'logo_duel' for rows that reference
-- a logo-duel game. Pre-existing data was all tagged 'duel' regardless of
-- game_type, so "Last 10 games" couldn't differentiate. New duels written
-- by DuelService now tag correctly; this migration fixes history.
--
-- Idempotent: re-running just recomputes from duel_games.game_type.

UPDATE match_history mh
SET match_mode = 'logo_duel'
FROM duel_games g
WHERE mh.match_mode = 'duel'
  AND mh.game_ref_type = 'duel'
  -- (2026-08-09 replay reconciliation) game_ref_id is uuid on a fresh replay
  -- (pre-added by 20260418203808 to match 20260605000000's type); the original
  -- `= g.id::text` comparison dates from the era when prod's column was text.
  AND mh.game_ref_id = g.id
  AND g.game_type = 'logo';

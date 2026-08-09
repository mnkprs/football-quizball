-- Add game reference columns to match_history so match detail views
-- can fetch question results, board state, or BR leaderboards from
-- the source game tables (duel_games, online_games, battle_royale_rooms).

-- Replay-order note (2026-08-09, genesis-baseline work): on a filename-ordered
-- fresh replay these columns already exist — 20260418203808_daily_records_feature.sql
-- (earlier stamp, later prod apply) pre-adds them for its materialized view —
-- so the ADDs are IF NOT EXISTS.
ALTER TABLE match_history
  ADD COLUMN IF NOT EXISTS game_ref_id   uuid,
  ADD COLUMN IF NOT EXISTS game_ref_type text;

-- Index for the detail-endpoint lookup: fetch match row by id + join to game table.
CREATE INDEX IF NOT EXISTS idx_match_history_game_ref ON match_history (game_ref_id) WHERE game_ref_id IS NOT NULL;

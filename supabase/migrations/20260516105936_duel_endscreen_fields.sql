-- Endscreen redesign — surface walkover attribution and ELO snapshots on duel games.
--
-- Per-round answer timing piggybacks on the existing JSONB question_results
-- column (new optional fields host_answer_ms / guest_answer_ms on each row),
-- so no schema work is needed for that piece.

ALTER TABLE duel_games
  ADD COLUMN IF NOT EXISTS abandoned_by      UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS host_elo_before   INTEGER,
  ADD COLUMN IF NOT EXISTS host_elo_after    INTEGER,
  ADD COLUMN IF NOT EXISTS guest_elo_before  INTEGER,
  ADD COLUMN IF NOT EXISTS guest_elo_after   INTEGER;

COMMENT ON COLUMN duel_games.abandoned_by IS
  'Profile id of the player who left when status flipped to abandoned. NULL for finished/active rows.';
COMMENT ON COLUMN duel_games.host_elo_before IS
  'Host ELO captured at finalize/abandon time. Same as host_elo_after when the duel did not move ELO (current default — there is no per-duel ELO formula yet).';
COMMENT ON COLUMN duel_games.host_elo_after IS
  'Host ELO after the duel resolved. Differs from host_elo_before only on forfeit (-5 penalty path).';
COMMENT ON COLUMN duel_games.guest_elo_before IS
  'Guest ELO captured at finalize/abandon time.';
COMMENT ON COLUMN duel_games.guest_elo_after IS
  'Guest ELO after the duel resolved.';

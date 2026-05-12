-- Enforce "one open invite code per host" as a hard DB constraint.
--
-- An open invite is a row in `online_games` with status='waiting' and no
-- guest_id yet. The application also checks this in
-- OnlineGameService.assertNoActiveInviteCode, but check-then-create is not
-- transactional — a double-tap of "Create invite" or a Supabase blip can let
-- two creates slip past the check before either insert lands. This unique
-- partial index closes that race at the data layer.
--
-- createGame's insert error handler translates PostgreSQL 23505 unique_violation
-- on this index into BadRequestException(MAX_ACTIVE_INVITE_CODES), so clients
-- see the same "close existing invite first" message whether the rule is
-- enforced by the pre-check or the index.
--
-- Non-concurrent CREATE INDEX is acceptable here because `online_games` is a
-- per-session table that turns over quickly — the row count is bounded by
-- (active games + waiting invites), not all-time history. If row count ever
-- justifies CREATE INDEX CONCURRENTLY, split this into a follow-up migration
-- run outside the transaction wrapper.
--
-- If this CREATE fails with a unique-violation, that means production already
-- has duplicate open invites for some host (existing data inconsistency). The
-- cleanup is operator-driven: pick the older of each pair, set status to
-- 'abandoned', re-run the migration.

CREATE UNIQUE INDEX IF NOT EXISTS online_games_one_open_invite_per_host
  ON online_games (host_id)
  WHERE status = 'waiting' AND guest_id IS NULL;

COMMENT ON INDEX online_games_one_open_invite_per_host IS
  'One open invite per host. Source of truth for the MAX_ACTIVE_INVITE_CODES rule — see OnlineGameService.assertNoActiveInviteCode and createGame error handler.';

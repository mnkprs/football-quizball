-- Post-v2 hardening (surfaced by the Supabase security advisor after the
-- monetization-v2 migrations were applied; already executed on the remote DB
-- as `cleanup_commit_overloads_and_lock_duel_grant`, prod history version
-- 20260730161725 — this file keeps the repo's migration chain in sync).
--
-- Filed as 20260714000000 (not 20260707000000, which PR #336 originally
-- used): that prefix collided with 20260707000000_solo_split.sql, and new
-- files must sort after the chain's current max anyway.
--
-- 1) Drop the stale 7-arg and 8-arg overloads of the commit_*_answer RPCs.
--    20260705000000_powers.sql replaced the 9-arg versions with 10-arg
--    (p_power_used) ones; these older overloads (from 20260318100000 /
--    20260610000001-2) are dead — no caller — and carry a role-mutable
--    search_path (advisor WARN function_search_path_mutable), exactly the
--    class 20260618000001_security_definer_search_path.sql exists to prevent.
--
-- 2) Lock grant_duel_bonus_from_ad to the service role. It rode Postgres'
--    default PUBLIC EXECUTE, so any authenticated client could call
--    /rest/v1/rpc/grant_duel_bonus_from_ad directly and mint the +1 daily
--    duel without watching an ad — violating the "no client-callable duel
--    grant" invariant (the backend's SSV callback uses the service role).

DROP FUNCTION IF EXISTS commit_solo_answer(uuid, int, int, int, text, boolean, boolean);
DROP FUNCTION IF EXISTS commit_solo_answer(uuid, int, int, int, text, boolean, boolean, uuid);
DROP FUNCTION IF EXISTS commit_logo_quiz_answer(uuid, int, int, int, text, boolean, boolean);
DROP FUNCTION IF EXISTS commit_logo_quiz_answer(uuid, int, int, int, text, boolean, boolean, uuid);
DROP FUNCTION IF EXISTS commit_logo_quiz_hardcore_answer(uuid, int, int, int, text, boolean, boolean);
DROP FUNCTION IF EXISTS commit_logo_quiz_hardcore_answer(uuid, int, int, int, text, boolean, boolean, uuid);

REVOKE EXECUTE ON FUNCTION grant_duel_bonus_from_ad(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_duel_bonus_from_ad(uuid, text)
  TO service_role;

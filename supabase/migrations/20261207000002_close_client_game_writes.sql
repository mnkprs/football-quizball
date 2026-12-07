-- Close the remaining client write paths into game tables (found with the
-- profiles lock, 2026-12-07). No client, in any released version, writes these
-- tables: the backend (service_role) does. But their policies let a signed-in
-- player do it through PostgREST:
--
--   duel_games            duel_host_insert       INSERT own host_id
--   online_games          host_insert            INSERT own host_id
--   battle_royale_rooms   br_rooms_host_insert   INSERT own host_id
--   battle_royale_players br_players_self_insert INSERT own user_id
--     -> a forged row with status 'finished' and scores counts as a win on the
--        Duel and Logo Duel boards (get_duel_leaderboard counts every finished
--        row), and gives another player a loss.
--   user_daily_progress   "own rows"  FOR ALL
--   user_news_progress    "own rows"  FOR ALL
--     -> delete the day's answer rows and answer again (the backend treats
--        "the insert returned a row" as "first answer"), farming XP and stats.
--
-- Reads stay as they are: the clients subscribe to duel, online-game and
-- battle-royale rows over realtime, which needs SELECT only, and the two
-- progress policies still let a player read their own rows.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.duel_games,
     public.online_games,
     public.battle_royale_rooms,
     public.battle_royale_players,
     public.user_daily_progress,
     public.user_news_progress
  FROM PUBLIC, anon, authenticated;

-- The insert policies have no legitimate user left; drop them so a later
-- blanket GRANT cannot reopen the path.
DROP POLICY IF EXISTS duel_host_insert ON public.duel_games;
DROP POLICY IF EXISTS host_insert ON public.online_games;
DROP POLICY IF EXISTS br_rooms_host_insert ON public.battle_royale_rooms;
DROP POLICY IF EXISTS br_players_self_insert ON public.battle_royale_players;

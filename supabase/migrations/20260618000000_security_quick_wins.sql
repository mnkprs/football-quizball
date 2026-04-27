-- Security & RLS quick wins (defensive variant).
--
-- Sources (audit findings):
--   1. handle_new_user() is SECURITY DEFINER without SET search_path
--      (20260309000000_create_profiles_table.sql) - shadow-object hijack risk
--      on every signup.
--   2. admin_error_logs, admin_audit_log (20260501000000_admin_dashboard.sql)
--      and game_sessions (20260408000000_create_game_sessions.sql) are
--      reachable via PostgREST by authenticated/anon roles. Revoke all.
--   3. RLS policies across many tables evaluate auth.uid() per row. Wrap in
--      (select auth.uid()) so Postgres caches the value once per statement.
--
-- This migration is DEFENSIVE: each table block is guarded by to_regclass()
-- so missing tables (e.g. dropped in untracked migrations) are skipped with
-- a NOTICE rather than aborting the whole transaction.

DO $mig$
DECLARE
  -- Each row: (table_name, policy_name, command, qual, with_check)
  -- qual / with_check are NULL when not applicable for that command.
  rec record;
BEGIN
  -- 1. handle_new_user() ----------------------------------------------------
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
             WHERE n.nspname='public' AND p.proname='handle_new_user') THEN
    EXECUTE 'ALTER FUNCTION public.handle_new_user() SET search_path = public, pg_temp';
    RAISE NOTICE 'Pinned search_path on public.handle_new_user()';
  ELSE
    RAISE NOTICE 'Skipped handle_new_user() — function not present';
  END IF;

  -- 2. Revoke public access on service-role-only tables ---------------------
  -- service_role bypasses RLS and grants, so backend access is unaffected.
  FOR rec IN SELECT unnest(ARRAY[
    'admin_error_logs', 'admin_audit_log', 'game_sessions'
  ]) AS t LOOP
    IF to_regclass(format('public.%I', rec.t)) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated, anon', rec.t);
      RAISE NOTICE 'Revoked access on public.%', rec.t;
    ELSE
      RAISE NOTICE 'Skipped REVOKE on % — table not present', rec.t;
    END IF;
  END LOOP;

  -- 3. Wrap auth.uid() in (select ...) on RLS policies ---------------------
  FOR rec IN
    SELECT * FROM (VALUES
      -- (table, policy, command, qual, with_check)
      ('duel_games',             'duel_players_select',                'SELECT', '(select auth.uid()) = host_id OR (select auth.uid()) = guest_id', NULL),
      ('duel_games',             'duel_host_insert',                   'INSERT', NULL, '(select auth.uid()) = host_id'),
      ('online_games',           'players_select',                     'SELECT', '(select auth.uid()) = host_id OR (select auth.uid()) = guest_id', NULL),
      ('online_games',           'host_insert',                        'INSERT', NULL, '(select auth.uid()) = host_id'),
      ('match_history',          'Players can read own matches',       'SELECT', '(select auth.uid()) = player1_id OR (select auth.uid()) = player2_id', NULL),
      ('notifications',          'Users can read own notifications',   'SELECT', '(select auth.uid()) = user_id', NULL),
      ('notifications',          'Users can update own notifications', 'UPDATE', '(select auth.uid()) = user_id', '(select auth.uid()) = user_id'),
      ('profiles',               'profiles_own_update',                'UPDATE', '(select auth.uid()) = id', NULL),
      ('elo_history',            'elo_history_own_read',               'SELECT', '(select auth.uid()) = user_id', NULL),
      ('blitz_scores',           'Users can read own blitz scores',    'SELECT', '(select auth.uid()) = user_id', NULL),
      ('user_question_history',  'Users can read own question history','SELECT', '(select auth.uid()) = user_id', NULL),
      ('battle_royale_rooms',    'br_rooms_host_insert',               'INSERT', NULL, '(select auth.uid()) = host_id'),
      ('battle_royale_players',  'br_players_self_insert',             'INSERT', NULL, '(select auth.uid()) = user_id'),
      ('user_news_progress',     'own rows',                           'ALL',    '(select auth.uid()) = user_id', NULL),
      ('solo_session_summaries', 'solo_session_summaries_own_read',    'SELECT', '(select auth.uid()) = user_id', NULL),
      ('user_news_streaks',      'own rows',                           'SELECT', '(select auth.uid()) = user_id', NULL),
      ('xp_history',             'Users can read own xp_history',      'SELECT', '(select auth.uid()) = user_id', NULL),
      ('device_tokens',          'Users can read own tokens',          'SELECT', '(select auth.uid()) = user_id', NULL),
      ('device_tokens',          'Users can insert own tokens',        'INSERT', NULL, '(select auth.uid()) = user_id'),
      ('device_tokens',          'Users can update own tokens',        'UPDATE', '(select auth.uid()) = user_id', NULL),
      ('device_tokens',          'Users can delete own tokens',        'DELETE', '(select auth.uid()) = user_id', NULL)
    ) AS t(tbl, pol, cmd, q, wc)
  LOOP
    IF to_regclass(format('public.%I', rec.tbl)) IS NULL THEN
      RAISE NOTICE 'Skipped policy "%" on % — table not present', rec.pol, rec.tbl;
      CONTINUE;
    END IF;

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', rec.pol, rec.tbl);

    IF rec.q IS NOT NULL AND rec.wc IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR %s USING (%s) WITH CHECK (%s)',
        rec.pol, rec.tbl, rec.cmd, rec.q, rec.wc
      );
    ELSIF rec.q IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR %s USING (%s)',
        rec.pol, rec.tbl, rec.cmd, rec.q
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR %s WITH CHECK (%s)',
        rec.pol, rec.tbl, rec.cmd, rec.wc
      );
    END IF;
    RAISE NOTICE 'Recreated policy "%" on %', rec.pol, rec.tbl;
  END LOOP;
END
$mig$;

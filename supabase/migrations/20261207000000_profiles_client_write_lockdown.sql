-- Close the client write hole on public.profiles (found 2026-12-07).
--
-- Before: policy profiles_own_update (UPDATE, auth.uid() = id) has no column
-- limit, and anon + authenticated held table-level INSERT/UPDATE/DELETE. So any
-- signed-in player, anonymous sign-ins (Guests) included, could write every
-- column of their own row through PostgREST: stepovr_points, is_pro, elo,
-- leaderboard_consent_at, the streak columns. spend_points / grant_points read
-- profiles.stepovr_points as the balance, so that was free Stepover Points.
--
-- The only client write that ever shipped is the web app's avatar upload:
--   supabase.from('profiles').update({ avatar_url }).eq('id', userId)
-- (frontend/src/app/core/auth.service.ts, unchanged since the first release).
-- Every other write goes through the backend (service_role) or a
-- SECURITY DEFINER function, and new rows come from the handle_new_user
-- trigger (SECURITY DEFINER), so none of them needs these grants.
--
-- After: clients can read as before and update avatar_url on their own row
-- (the RLS policy still limits it to their own row). Nothing else.
-- A column added later is closed by default: grant it here on purpose if a
-- client must ever write it.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.profiles FROM PUBLIC, anon, authenticated;

GRANT UPDATE (avatar_url) ON public.profiles TO authenticated;

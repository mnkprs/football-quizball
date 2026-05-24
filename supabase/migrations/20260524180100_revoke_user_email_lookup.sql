-- Revoke EXECUTE on public.get_user_id_by_email from anon and authenticated.
--
-- This function is SECURITY DEFINER and reads auth.users by email. With
-- EXECUTE granted to anon, /rest/v1/rpc/get_user_id_by_email becomes a
-- user-enumeration oracle: any unauthenticated client can probe whether
-- an email address is registered.
--
-- Verified zero callers in backend/ and frontend/ on 2026-05-24. The
-- backend exclusively uses the service-role key, which bypasses these
-- grants. Future server-side callers should hit auth.admin.listUsers()
-- or the service-role REST endpoint instead.

REVOKE EXECUTE ON FUNCTION public.get_user_id_by_email(text) FROM anon, authenticated, public;

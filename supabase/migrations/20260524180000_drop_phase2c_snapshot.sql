-- Drop the _phase2c_id_remapping rollback snapshot now that retention has expired.
--
-- 20260615000011 was the original drop, gated to fire after 2026-05-20. It ran
-- before that date and left the table in place. Today is past the retention
-- cutoff and the Supabase security advisor still flags this as the only
-- ERROR-level lint (rls_disabled_in_public, 2206 rows).
--
-- Idempotent: DROP TABLE IF EXISTS.

DROP TABLE IF EXISTS public._phase2c_id_remapping;

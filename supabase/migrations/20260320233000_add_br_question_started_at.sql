-- Replay-order note (2026-08-09, genesis-baseline work): this file's authored
-- timestamp sorts BEFORE 20260410000001_create_battle_royale.sql, but in
-- production it was applied AFTER it in real time (apply order differs from
-- authored order — see backend/scripts/verify-migrations-applied.ts). On a
-- filename-ordered fresh replay the table does not exist yet, so this is
-- guarded; 20260410000001 re-adds the column right after creating the table.
DO $$
BEGIN
  IF to_regclass('public.battle_royale_players') IS NOT NULL THEN
    ALTER TABLE battle_royale_players
      ADD COLUMN IF NOT EXISTS question_started_at TIMESTAMPTZ;
  END IF;
END;
$$;

-- ── Fresh-replay parity + tail-end hardening ────────────────────────────────
-- Adversarial-sweep fixes (PR #382 findings 1-4). The genesis-rebuilt chain
-- replays in filename order, which diverges from the order production
-- actually applied — so a fresh replay came up (a) with SECURITY DEFINER
-- functions created AFTER the 20260525145609 revoke sweep still carrying
-- default PUBLIC EXECUTE, (b) with match_history.game_ref_id as uuid where
-- production has text, (c) without the avatars storage bucket, and
-- (d) with question_pool.created_at nullable where production is NOT NULL.
--
-- This migration runs at the TAIL of the chain (per the sweep guidance:
-- never edit already-applied historical files) and converges any database —
-- fresh replay or production — onto production's verified state. Every step
-- is idempotent; on production itself steps 2-4 are no-ops.
-- Production ground truth captured 2026-08-11 via live catalog inspection.

-- ── 1. SECURITY DEFINER functions are service-only, search_path pinned ──────
-- Production already satisfies this for every prosecdef function except the
-- legacy draw_questions (whose lingering client EXECUTE predates the sweep
-- and nothing client-side calls — the backend goes through service_role).
-- Dynamic: also future-proofs functions added after this file.
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      fn.sig
    );
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
    EXECUTE format(
      'ALTER FUNCTION %s SET search_path = public, pg_temp',
      fn.sig
    );
  END LOOP;
END $$;

-- ── 2. match_history.game_ref_id: converge on production's TEXT ─────────────
-- The replay shim hard-coded uuid; production stores text (with non-UUID
-- values possible), so a production dump would not restore into a rebuilt
-- schema. uuid → text never loses data.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'match_history'
      AND column_name = 'game_ref_id'
      AND data_type = 'uuid'
  ) THEN
    ALTER TABLE match_history
      ALTER COLUMN game_ref_id TYPE text USING game_ref_id::text;
  END IF;
END $$;

-- ── 3. question_pool.created_at NOT NULL (production parity) ────────────────
-- NULL timestamps silently evade expire_news_questions (its age predicate
-- never matches NULL). Production already enforces this.
ALTER TABLE question_pool ALTER COLUMN created_at SET NOT NULL;

-- ── 4. avatars storage bucket (config mirrored from production) ─────────────
-- A fresh replay passed every migration while avatar uploads 404'd on a
-- missing bucket. Bucket OBJECTS are user data and restore separately; this
-- only guarantees the container + its production settings exist.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars', 'avatars', true, 5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

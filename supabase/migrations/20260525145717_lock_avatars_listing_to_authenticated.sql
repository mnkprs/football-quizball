-- ============================================================================
-- BACKFILL of a dashboard-applied migration (no repo file existed).
-- Applied in production as (20260525145717, lock_avatars_listing_to_authenticated)
-- — the version/name pair in supabase_migrations.schema_migrations.
-- Reconstructed 2026-08-09 from the live catalog; see also
-- docs/ops/2026-08-09-db-load-test-report.md (finding 5, orphan migrations).
--
-- The dashboard migration's signature change: the avatars read policy gained an
-- `auth.role() = 'authenticated'` conjunct, locking bucket LISTING to signed-in
-- users. The avatars policies were themselves created out of band (no repo
-- migration touches storage), so this backfill drops-and-recreates all three
-- with their captured production quals — giving a fresh replay the same
-- storage.objects policy surface prod has. The avatars BUCKET is data, not
-- schema, and is not created here.
-- ============================================================================

DROP POLICY IF EXISTS "Public read avatars" ON storage.objects;
CREATE POLICY "Public read avatars"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'avatars' AND auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Users can upload own avatar" ON storage.objects;
CREATE POLICY "Users can upload own avatar"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (auth.uid())::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "Users can update own avatar" ON storage.objects;
CREATE POLICY "Users can update own avatar"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (auth.uid())::text = (storage.foldername(name))[1]
  );

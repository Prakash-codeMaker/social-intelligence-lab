-- Run once as the database owner on the isolated SIL Preview database.
-- This is the minimum table scope required by createNeonIngestStore().
-- Deliberately do not grant DELETE or access to research_snapshots.
BEGIN;

GRANT USAGE ON SCHEMA public TO sil_preview_feed_worker;

-- The newer-observation upsert requires SELECT/INSERT/UPDATE on the
-- aggregate-only observation table. The role cannot delete observations.
GRANT SELECT, INSERT, UPDATE
  ON TABLE public.feed_observations
  TO sil_preview_feed_worker;

-- The worker creates and completes run records, and reads the per-day count.
GRANT SELECT, INSERT, UPDATE
  ON TABLE public.feed_runs
  TO sil_preview_feed_worker;

-- Source configuration is read-only to the worker.
GRANT SELECT
  ON TABLE public.feed_sources
  TO sil_preview_feed_worker;

COMMIT;

-- SIL isolated Neon Data API: use the JWT-aware Managed Auth identity helper.
-- Apply to the dedicated feature/staging branch only after review.
-- The Data API exposes only the sil schema; this grants schema usage to the
-- authenticated role so the existing wrapper can call auth.user_id().
-- No auth tables are exposed and no RLS policy is weakened.

BEGIN;

DO $migration$
BEGIN
  IF to_regprocedure('auth.user_id()') IS NULL THEN
    RAISE EXCEPTION 'Neon Managed Auth helper auth.user_id() is required';
  END IF;
END
$migration$;

GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT EXECUTE ON FUNCTION auth.user_id() TO authenticated;

CREATE OR REPLACE FUNCTION sil.current_user_id()
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT NULLIF(auth.user_id(), '')
$function$;

-- Preserve the narrow caller surface for RLS expressions.
GRANT EXECUTE ON FUNCTION sil.current_user_id() TO authenticated;

COMMIT;

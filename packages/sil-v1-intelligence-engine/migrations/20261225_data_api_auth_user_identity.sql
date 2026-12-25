-- SIL isolated Neon Data API: use the JWT-aware Managed Auth identity helper.
-- Apply to the dedicated feature/staging branch only after review.
-- auth is a Neon-managed schema owned by cloud_admin. Keep it private to the
-- app role; the narrow wrapper runs as sil_staging_owner, which can call it.
-- No auth tables are exposed and no RLS policy is weakened.

BEGIN;

DO $migration$
BEGIN
  IF to_regprocedure('auth.user_id()') IS NULL THEN
    RAISE EXCEPTION 'Neon Managed Auth helper auth.user_id() is required';
  END IF;
  IF NOT has_function_privilege('sil_staging_owner', 'auth.user_id()', 'EXECUTE') THEN
    RAISE EXCEPTION 'sil_staging_owner must be able to execute auth.user_id()';
  END IF;
END
$migration$;

CREATE OR REPLACE FUNCTION sil.current_user_id()
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
  SELECT NULLIF(auth.user_id(), '')
$function$;

-- Preserve the existing narrow RLS helper API.
GRANT EXECUTE ON FUNCTION sil.current_user_id() TO authenticated;

COMMIT;

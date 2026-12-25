-- SIL Agency Desk pilot: use Neon Managed Auth's JWT-aware identity helper.
-- Apply only to the dedicated sil-agency-desk-pilot Neon branch.
-- Keep the managed auth schema private to the application role; the wrapper
-- runs as sil_staging_owner and exposes only the authenticated subject.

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

GRANT EXECUTE ON FUNCTION sil.current_user_id() TO authenticated;

COMMIT;

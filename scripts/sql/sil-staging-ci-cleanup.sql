-- Staging-only cleanup helper for SIL authenticated API acceptance fixtures.
-- Do not install this helper in production. It never grants table DELETE privileges.
-- SECURITY DEFINER is narrowly constrained to deleting the caller's own, recent
-- synthetic acceptance organization. Cascading FKs remove its child test rows.

CREATE OR REPLACE FUNCTION sil._ci_cleanup_test_org(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'sil'
AS $function$
DECLARE
  v_deleted integer := 0;
  v_subject text := sil.current_user_id();
BEGIN
  IF v_subject IS NULL OR p_org_id IS NULL THEN
    RETURN false;
  END IF;

  DELETE FROM sil.organizations
  WHERE org_id = p_org_id
    AND owner_subject = v_subject
    AND name LIKE 'SIL API Acceptance %'
    AND slug LIKE 'sil-api-%'
    AND created_at >= clock_timestamp() - interval '1 day';

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted = 1;
END
$function$;

REVOKE ALL ON FUNCTION sil._ci_cleanup_test_org(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sil._ci_cleanup_test_org(uuid) FROM anonymous;
GRANT EXECUTE ON FUNCTION sil._ci_cleanup_test_org(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Staging-only cleanup helper for SIL authenticated API acceptance fixtures.
-- Do not install this helper in production. It never grants table DELETE privileges.
-- SECURITY DEFINER is narrowly constrained to recent synthetic acceptance
-- organizations owned by the caller. Dataset rows are removed only after the
-- required data.deletion.requested event, then marked completed.

CREATE OR REPLACE FUNCTION sil.ci_cleanup_test_org(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'sil'
AS $function$
DECLARE
  v_subject text := sil.current_user_id();
  v_org sil.organizations%ROWTYPE;
  v_dataset record;
  v_requested_at timestamptz;
  v_records integer;
  v_imports integer;
  v_datasets integer;
  v_orgs integer;
BEGIN
  IF v_subject IS NULL OR p_org_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT *
    INTO v_org
  FROM sil.organizations
  WHERE org_id = p_org_id
    AND owner_subject = v_subject
    AND name LIKE 'SIL API Acceptance %'
    AND slug LIKE 'sil-api-%'
    AND created_at >= clock_timestamp() - interval '1 day'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  FOR v_dataset IN
    SELECT dataset_id, workspace_id
    FROM sil.datasets
    WHERE org_id = v_org.org_id
    ORDER BY created_at DESC, dataset_id
  LOOP
    v_requested_at := clock_timestamp();

    INSERT INTO sil.audit_events (
      org_id, workspace_id, actor_subject, action, target_type, target_id, metadata
    ) VALUES (
      v_org.org_id,
      v_dataset.workspace_id,
      v_subject,
      'data.deletion.requested',
      'dataset',
      v_dataset.dataset_id::text,
      jsonb_build_object(
        'schema', 'sil/dataset-deletion-request/v1',
        'requested_at', v_requested_at,
        'requested_scope', 'dataset_records_and_linked_import_metadata',
        'status', 'pending_operator_review',
        'execution_mode', 'manual_operator_required',
        'customer_data_copied_into_request', false,
        'note', 'Automated cleanup of an explicitly synthetic CI acceptance fixture.'
      )
    );

    DELETE FROM sil.dataset_records
    WHERE org_id = v_org.org_id
      AND workspace_id = v_dataset.workspace_id
      AND dataset_id = v_dataset.dataset_id;
    GET DIAGNOSTICS v_records = ROW_COUNT;

    DELETE FROM sil.dataset_imports
    WHERE org_id = v_org.org_id
      AND workspace_id = v_dataset.workspace_id
      AND dataset_id = v_dataset.dataset_id;
    GET DIAGNOSTICS v_imports = ROW_COUNT;

    DELETE FROM sil.datasets
    WHERE org_id = v_org.org_id
      AND workspace_id = v_dataset.workspace_id
      AND dataset_id = v_dataset.dataset_id;
    GET DIAGNOSTICS v_datasets = ROW_COUNT;

    IF v_datasets <> 1 THEN
      RAISE EXCEPTION 'Synthetic acceptance dataset cleanup did not remove exactly one dataset'
        USING ERRCODE = '55000';
    END IF;

    INSERT INTO sil.audit_events (
      org_id, workspace_id, actor_subject, action, target_type, target_id, metadata
    ) VALUES (
      v_org.org_id,
      v_dataset.workspace_id,
      v_subject,
      'data.deletion.completed',
      'dataset',
      v_dataset.dataset_id::text,
      jsonb_build_object(
        'schema', 'sil/dataset-deletion-request/v1',
        'completed_at', clock_timestamp(),
        'status', 'completed',
        'execution_mode', 'automated_synthetic_fixture_cleanup',
        'deleted_record_count', v_records,
        'deleted_import_count', v_imports,
        'deleted_dataset_count', v_datasets
      )
    );
  END LOOP;

  DELETE FROM sil.organizations
  WHERE org_id = v_org.org_id
    AND owner_subject = v_subject
    AND name LIKE 'SIL API Acceptance %'
    AND slug LIKE 'sil-api-%';
  GET DIAGNOSTICS v_orgs = ROW_COUNT;

  RETURN v_orgs = 1;
END
$function$;

REVOKE ALL ON FUNCTION sil.ci_cleanup_test_org(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.ci_cleanup_test_org(uuid) FROM anonymous;
GRANT EXECUTE ON FUNCTION sil.ci_cleanup_test_org(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

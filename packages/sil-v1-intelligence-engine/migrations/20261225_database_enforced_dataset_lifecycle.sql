-- SIL pilot: database-enforced retention and deletion-request guardrails.
-- Apply only to the isolated sil-agency-desk-pilot Neon branch.
-- No purge/delete worker is installed by this migration.

CREATE OR REPLACE FUNCTION sil.dataset_deletion_is_pending(
  p_org_id uuid, p_workspace_id uuid, p_dataset_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
  SELECT COALESCE((
    SELECT ae.action = 'data.deletion.requested'
    FROM sil.audit_events ae
    WHERE ae.org_id = p_org_id
      AND ae.workspace_id = p_workspace_id
      AND ae.target_type = 'dataset'
      AND ae.target_id = p_dataset_id::text
      AND ae.action IN (
        'data.deletion.requested',
        'data.deletion.cancelled',
        'data.deletion.completed',
        'data.deletion.rejected'
      )
    ORDER BY ae.occurred_at DESC, ae.audit_event_id DESC
    LIMIT 1
  ), false);
$$;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_retention_policy_admin()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
DECLARE
  v_policy jsonb;
BEGIN
  v_policy := NEW.methodology -> 'retention_policy';
  IF v_policy IS NOT NULL AND v_policy <> 'null'::jsonb THEN
    IF v_policy ->> 'schema' <> 'sil/dataset-retention/v1'
       OR v_policy ->> 'effective_scope' <> 'future_imports_only'
       OR COALESCE((v_policy ->> 'retention_days')::integer, 0) NOT BETWEEN 30 AND 3650 THEN
      RAISE EXCEPTION 'Invalid dataset retention policy' USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM sil.workspace_members wm
      WHERE wm.org_id = NEW.org_id
        AND wm.workspace_id = NEW.workspace_id
        AND wm.user_subject = sil.current_user_id()
        AND wm.member_role = 'workspace_admin'
    ) THEN
      RAISE EXCEPTION 'Only a workspace administrator can configure dataset retention'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (OLD.methodology -> 'retention_policy') IS DISTINCT FROM v_policy
     AND v_policy IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM sil.workspace_members wm
       WHERE wm.org_id = NEW.org_id
         AND wm.workspace_id = NEW.workspace_id
         AND wm.user_subject = sil.current_user_id()
         AND wm.member_role = 'workspace_admin'
     ) THEN
    RAISE EXCEPTION 'Only a workspace administrator can change dataset retention'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_import_lifecycle()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
DECLARE
  v_methodology jsonb;
  v_policy jsonb;
  v_days integer;
BEGIN
  IF NEW.dataset_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT d.methodology
    INTO v_methodology
  FROM sil.datasets d
  WHERE d.dataset_id = NEW.dataset_id
    AND d.org_id = NEW.org_id
    AND d.workspace_id = NEW.workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset is not available in the active workspace'
      USING ERRCODE = '23503';
  END IF;

  IF sil.dataset_deletion_is_pending(NEW.org_id, NEW.workspace_id, NEW.dataset_id) THEN
    RAISE EXCEPTION 'Dataset has a pending deletion request; new imports are blocked'
      USING ERRCODE = '55000';
  END IF;

  v_policy := v_methodology -> 'retention_policy';
  IF v_policy IS NOT NULL AND v_policy <> 'null'::jsonb THEN
    v_days := (v_policy ->> 'retention_days')::integer;
    NEW.retention_expires_at := COALESCE(
      NEW.retention_expires_at,
      NEW.created_at + make_interval(days => v_days)
    );
  ELSE
    NEW.retention_expires_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_record_lifecycle()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
DECLARE
  v_methodology jsonb;
  v_policy jsonb;
  v_import_expiry timestamptz;
  v_days integer;
BEGIN
  SELECT d.methodology
    INTO v_methodology
  FROM sil.datasets d
  WHERE d.dataset_id = NEW.dataset_id
    AND d.org_id = NEW.org_id
    AND d.workspace_id = NEW.workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset is not available in the active workspace'
      USING ERRCODE = '23503';
  END IF;

  IF sil.dataset_deletion_is_pending(NEW.org_id, NEW.workspace_id, NEW.dataset_id) THEN
    RAISE EXCEPTION 'Dataset has a pending deletion request; record writes are blocked'
      USING ERRCODE = '55000';
  END IF;

  v_policy := v_methodology -> 'retention_policy';
  IF v_policy IS NOT NULL AND v_policy <> 'null'::jsonb THEN
    v_days := (v_policy ->> 'retention_days')::integer;
    IF NEW.import_id IS NULL THEN
      RAISE EXCEPTION 'Retention-controlled observations must reference their import batch'
        USING ERRCODE = '23514';
    END IF;

    SELECT di.retention_expires_at
      INTO v_import_expiry
    FROM sil.dataset_imports di
    WHERE di.import_id = NEW.import_id
      AND di.org_id = NEW.org_id
      AND di.workspace_id = NEW.workspace_id
      AND di.dataset_id = NEW.dataset_id;

    IF NOT FOUND OR v_import_expiry IS NULL THEN
      RAISE EXCEPTION 'Import batch is missing its required retention expiry'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.expires_at IS DISTINCT FROM v_import_expiry THEN
      RAISE EXCEPTION 'Observation expiry must match its import batch expiry'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_deletion_audit_event()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
DECLARE
  v_dataset sil.datasets%ROWTYPE;
  v_pending boolean;
BEGIN
  IF NEW.action NOT IN ('data.deletion.requested', 'data.deletion.cancelled') THEN
    RETURN NEW;
  END IF;

  IF NEW.target_type <> 'dataset' OR NEW.target_id IS NULL OR NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'Dataset deletion events require an explicit dataset and workspace'
      USING ERRCODE = '23514';
  END IF;

  SELECT d.*
    INTO v_dataset
  FROM sil.datasets d
  WHERE d.dataset_id = NEW.target_id::uuid
    AND d.org_id = NEW.org_id
    AND d.workspace_id = NEW.workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset not found in the requested workspace'
      USING ERRCODE = '23503';
  END IF;

  IF NEW.actor_subject IS DISTINCT FROM sil.current_user_id()
     OR NOT EXISTS (
       SELECT 1 FROM sil.workspace_members wm
       WHERE wm.org_id = NEW.org_id
         AND wm.workspace_id = NEW.workspace_id
         AND wm.user_subject = sil.current_user_id()
         AND wm.member_role = 'workspace_admin'
     ) THEN
    RAISE EXCEPTION 'Only the authenticated workspace administrator can change deletion-request state'
      USING ERRCODE = '42501';
  END IF;

  v_pending := sil.dataset_deletion_is_pending(NEW.org_id, NEW.workspace_id, v_dataset.dataset_id);

  IF NEW.action = 'data.deletion.requested' AND v_pending THEN
    RAISE EXCEPTION 'A dataset deletion request is already pending'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.action = 'data.deletion.cancelled' AND NOT v_pending THEN
    RAISE EXCEPTION 'Only a pending dataset deletion request can be cancelled'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.metadata ->> 'schema' <> 'sil/dataset-deletion-request/v1'
     OR NEW.metadata ->> 'execution_mode' <> 'manual_operator_required'
     OR COALESCE((NEW.metadata ->> 'customer_data_copied_into_request')::boolean, true) THEN
    RAISE EXCEPTION 'Deletion audit metadata must remain metadata-only and manual'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS datasets_retention_policy_admin_guard ON sil.datasets;
CREATE TRIGGER datasets_retention_policy_admin_guard
BEFORE INSERT OR UPDATE OF methodology ON sil.datasets
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_retention_policy_admin();

DROP TRIGGER IF EXISTS dataset_imports_lifecycle_guard ON sil.dataset_imports;
CREATE TRIGGER dataset_imports_lifecycle_guard
BEFORE INSERT OR UPDATE OF dataset_id, retention_expires_at ON sil.dataset_imports
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_import_lifecycle();

DROP TRIGGER IF EXISTS dataset_records_lifecycle_guard ON sil.dataset_records;
CREATE TRIGGER dataset_records_lifecycle_guard
BEFORE INSERT ON sil.dataset_records
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_record_lifecycle();

DROP TRIGGER IF EXISTS dataset_deletion_audit_guard ON sil.audit_events;
CREATE TRIGGER dataset_deletion_audit_guard
BEFORE INSERT ON sil.audit_events
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_deletion_audit_event();

GRANT EXECUTE ON FUNCTION sil.dataset_deletion_is_pending(uuid, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_retention_policy_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_import_lifecycle() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_record_lifecycle() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_deletion_audit_event() TO authenticated;

-- SIL pilot lifecycle hardening v2.
-- Apply only to the isolated sil-agency-desk-pilot Neon branch.
-- This migration adds DB-authoritative timestamps, immutable import retention metadata,
-- admin-only request state changes, operator-only deletion, and completion verification.
-- It does not install an automatic purge worker or touch backups/object storage.

CREATE INDEX IF NOT EXISTS idx_sil_dataset_deletion_state
ON sil.audit_events (org_id, workspace_id, target_id, occurred_at DESC, audit_event_id DESC)
WHERE target_type = 'dataset'
  AND action IN (
    'data.deletion.requested',
    'data.deletion.cancelled',
    'data.deletion.completed',
    'data.deletion.rejected'
  );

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
  v_policy_changed boolean;
  v_days_text text;
  v_days integer;
BEGIN
  v_policy := NEW.methodology -> 'retention_policy';

  IF TG_OP = 'INSERT' THEN
    v_policy_changed := v_policy IS NOT NULL AND v_policy <> 'null'::jsonb;
  ELSE
    v_policy_changed := (OLD.methodology -> 'retention_policy') IS DISTINCT FROM v_policy;
  END IF;

  IF v_policy_changed THEN
    IF v_policy IS NOT NULL AND v_policy <> 'null'::jsonb THEN
      v_days_text := v_policy ->> 'retention_days';
      IF v_policy ->> 'schema' IS DISTINCT FROM 'sil/dataset-retention/v1'
         OR v_policy ->> 'effective_scope' IS DISTINCT FROM 'future_imports_only'
         OR v_days_text IS NULL
         OR v_days_text !~ '^[0-9]{1,4}$' THEN
        RAISE EXCEPTION 'Invalid dataset retention policy' USING ERRCODE = '23514';
      END IF;
      v_days := v_days_text::integer;
      IF v_days NOT BETWEEN 30 AND 3650 THEN
        RAISE EXCEPTION 'Retention must be between 30 and 3,650 days' USING ERRCODE = '23514';
      END IF;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM sil.workspace_members wm
      WHERE wm.org_id = NEW.org_id
        AND wm.workspace_id = NEW.workspace_id
        AND wm.user_subject = sil.current_user_id()
        AND wm.member_role = 'workspace_admin'
    ) THEN
      RAISE EXCEPTION 'Only a workspace administrator can configure or remove dataset retention'
        USING ERRCODE = '42501';
    END IF;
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
  v_days_text text;
  v_days integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.dataset_id IS DISTINCT FROM OLD.dataset_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.retention_expires_at IS DISTINCT FROM OLD.retention_expires_at THEN
      IF current_user <> 'sil_staging_owner'
         OR OLD.dataset_id IS NULL
         OR NOT sil.dataset_deletion_is_pending(OLD.org_id, OLD.workspace_id, OLD.dataset_id) THEN
        RAISE EXCEPTION 'Import dataset linkage, creation time and retention expiry are immutable'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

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
  v_days_text := v_policy ->> 'retention_days';
  IF v_policy IS NULL OR v_policy = 'null'::jsonb
     OR v_policy ->> 'schema' IS DISTINCT FROM 'sil/dataset-retention/v1'
     OR v_policy ->> 'effective_scope' IS DISTINCT FROM 'future_imports_only'
     OR v_days_text IS NULL OR v_days_text !~ '^[0-9]{1,4}$' THEN
    RAISE EXCEPTION 'Configure a valid dataset retention policy before importing observations'
      USING ERRCODE = '23514';
  END IF;

  v_days := v_days_text::integer;
  IF v_days NOT BETWEEN 30 AND 3650 THEN
    RAISE EXCEPTION 'Dataset retention policy is outside the supported range'
      USING ERRCODE = '23514';
  END IF;

  -- Ignore caller-supplied created_at/expiry: the database is authoritative.
  NEW.created_at := clock_timestamp();
  NEW.retention_expires_at := NEW.created_at + make_interval(days => v_days);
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
  v_days_text text;
  v_days integer;
  v_import_expiry timestamptz;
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
  v_days_text := v_policy ->> 'retention_days';
  IF v_policy IS NULL OR v_policy = 'null'::jsonb
     OR v_policy ->> 'schema' IS DISTINCT FROM 'sil/dataset-retention/v1'
     OR v_policy ->> 'effective_scope' IS DISTINCT FROM 'future_imports_only'
     OR v_days_text IS NULL OR v_days_text !~ '^[0-9]{1,4}$' THEN
    RAISE EXCEPTION 'A valid dataset retention policy is required before observations can be written'
      USING ERRCODE = '23514';
  END IF;
  v_days := v_days_text::integer;
  IF v_days NOT BETWEEN 30 AND 3650 THEN
    RAISE EXCEPTION 'Dataset retention policy is outside the supported range'
      USING ERRCODE = '23514';
  END IF;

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

  IF v_import_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION 'Cannot add observations to an expired import batch'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.expires_at IS DISTINCT FROM v_import_expiry THEN
    RAISE EXCEPTION 'Observation expiry must match its database-generated import expiry'
      USING ERRCODE = '23514';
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
  v_prior_request_id uuid;
BEGIN
  IF NEW.action NOT IN (
    'data.deletion.requested',
    'data.deletion.cancelled',
    'data.deletion.completed',
    'data.deletion.rejected'
  ) THEN
    RETURN NEW;
  END IF;

  IF NEW.target_type IS DISTINCT FROM 'dataset' OR NEW.target_id IS NULL OR NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'Dataset deletion events require an explicit dataset and workspace'
      USING ERRCODE = '23514';
  END IF;

  -- Caller-supplied timestamps cannot reorder the deletion state machine.
  NEW.occurred_at := clock_timestamp();

  IF NEW.action IN ('data.deletion.requested', 'data.deletion.cancelled') THEN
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

    IF NEW.action = 'data.deletion.cancelled' THEN
      IF NOT v_pending THEN
        RAISE EXCEPTION 'Only a pending dataset deletion request can be cancelled'
          USING ERRCODE = '55000';
      END IF;

      SELECT ae.audit_event_id
        INTO v_prior_request_id
      FROM sil.audit_events ae
      WHERE ae.org_id = NEW.org_id
        AND ae.workspace_id = NEW.workspace_id
        AND ae.target_type = 'dataset'
        AND ae.target_id = NEW.target_id
        AND ae.action = 'data.deletion.requested'
      ORDER BY ae.occurred_at DESC, ae.audit_event_id DESC
      LIMIT 1;

      IF NEW.metadata ->> 'prior_request_event_id' IS DISTINCT FROM v_prior_request_id::text THEN
        RAISE EXCEPTION 'Cancellation must reference the current pending request'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF NEW.metadata ->> 'schema' IS DISTINCT FROM 'sil/dataset-deletion-request/v1'
       OR NEW.metadata ->> 'execution_mode' IS DISTINCT FROM 'manual_operator_required' THEN
      RAISE EXCEPTION 'Deletion request metadata must use the supported manual workflow'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.action = 'data.deletion.requested'
       AND (NEW.metadata ->> 'status' IS DISTINCT FROM 'pending_operator_review'
         OR COALESCE((NEW.metadata ->> 'customer_data_copied_into_request')::boolean, true)) THEN
      RAISE EXCEPTION 'Deletion request must be metadata-only and pending operator review'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- Only the isolated database operator can close/reject a request.
  IF current_user <> 'sil_staging_owner' THEN
    RAISE EXCEPTION 'Only the isolated database operator can complete or reject deletion'
      USING ERRCODE = '42501';
  END IF;

  v_pending := sil.dataset_deletion_is_pending(NEW.org_id, NEW.workspace_id, NEW.target_id::uuid);
  IF NOT v_pending THEN
    RAISE EXCEPTION 'Only a pending deletion request can be completed or rejected'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.metadata ->> 'schema' IS DISTINCT FROM 'sil/dataset-deletion-operator/v1'
     OR NEW.metadata ->> 'execution_mode' IS DISTINCT FROM 'manual_operator'
     OR COALESCE((NEW.metadata ->> 'manual_verification')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Operator outcome requires a verified manual deletion record'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.action = 'data.deletion.completed' THEN
    IF EXISTS (
      SELECT 1 FROM sil.datasets d
      WHERE d.dataset_id = NEW.target_id::uuid
        AND d.org_id = NEW.org_id
        AND d.workspace_id = NEW.workspace_id
    ) OR EXISTS (
      SELECT 1 FROM sil.dataset_records r
      WHERE r.dataset_id = NEW.target_id::uuid
        AND r.org_id = NEW.org_id
        AND r.workspace_id = NEW.workspace_id
    ) OR EXISTS (
      SELECT 1 FROM sil.dataset_imports i
      WHERE i.dataset_id = NEW.target_id::uuid
        AND i.org_id = NEW.org_id
        AND i.workspace_id = NEW.workspace_id
    ) OR COALESCE((NEW.metadata ->> 'backup_and_external_copy_reviewed')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Cannot complete deletion until dataset, records, imports and copy review are verified'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM sil.datasets d
      WHERE d.dataset_id = NEW.target_id::uuid
        AND d.org_id = NEW.org_id
        AND d.workspace_id = NEW.workspace_id
    ) THEN
      RAISE EXCEPTION 'A rejected deletion request must leave the dataset available'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  NEW.actor_subject := current_user;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_delete_operator()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, sil
AS $$
DECLARE
  v_dataset_id uuid;
BEGIN
  IF current_user <> 'sil_staging_owner' THEN
    RAISE EXCEPTION 'Dataset deletion is restricted to the isolated database operator'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'datasets' THEN
    v_dataset_id := OLD.dataset_id;
    IF EXISTS (
      SELECT 1 FROM sil.dataset_records r
      WHERE r.dataset_id = v_dataset_id
        AND r.org_id = OLD.org_id
        AND r.workspace_id = OLD.workspace_id
    ) OR EXISTS (
      SELECT 1 FROM sil.dataset_imports i
      WHERE i.dataset_id = v_dataset_id
        AND i.org_id = OLD.org_id
        AND i.workspace_id = OLD.workspace_id
    ) THEN
      RAISE EXCEPTION 'Delete and verify linked observations and import metadata before deleting the dataset'
        USING ERRCODE = '55000';
    END IF;
  ELSIF TG_TABLE_NAME = 'dataset_records' THEN
    v_dataset_id := OLD.dataset_id;
  ELSE
    v_dataset_id := OLD.dataset_id;
  END IF;

  IF v_dataset_id IS NULL
     OR NOT sil.dataset_deletion_is_pending(OLD.org_id, OLD.workspace_id, v_dataset_id) THEN
    RAISE EXCEPTION 'A current pending deletion request is required before removing dataset data'
      USING ERRCODE = '55000';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS datasets_retention_policy_admin_guard ON sil.datasets;
CREATE TRIGGER datasets_retention_policy_admin_guard
BEFORE INSERT OR UPDATE OF methodology ON sil.datasets
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_retention_policy_admin();

DROP TRIGGER IF EXISTS dataset_imports_lifecycle_guard ON sil.dataset_imports;
CREATE TRIGGER dataset_imports_lifecycle_guard
BEFORE INSERT OR UPDATE ON sil.dataset_imports
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_import_lifecycle();

DROP TRIGGER IF EXISTS dataset_records_lifecycle_guard ON sil.dataset_records;
CREATE TRIGGER dataset_records_lifecycle_guard
BEFORE INSERT ON sil.dataset_records
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_record_lifecycle();

DROP TRIGGER IF EXISTS dataset_deletion_audit_guard ON sil.audit_events;
CREATE TRIGGER dataset_deletion_audit_guard
BEFORE INSERT ON sil.audit_events
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_deletion_audit_event();

DROP TRIGGER IF EXISTS dataset_records_delete_guard ON sil.dataset_records;
CREATE TRIGGER dataset_records_delete_guard
BEFORE DELETE ON sil.dataset_records
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_delete_operator();

DROP TRIGGER IF EXISTS dataset_imports_delete_guard ON sil.dataset_imports;
CREATE TRIGGER dataset_imports_delete_guard
BEFORE DELETE ON sil.dataset_imports
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_delete_operator();

DROP TRIGGER IF EXISTS datasets_delete_guard ON sil.datasets;
CREATE TRIGGER datasets_delete_guard
BEFORE DELETE ON sil.datasets
FOR EACH ROW EXECUTE FUNCTION sil.enforce_dataset_delete_operator();

REVOKE ALL ON FUNCTION sil.dataset_deletion_is_pending(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.enforce_dataset_retention_policy_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.enforce_dataset_import_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.enforce_dataset_record_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.enforce_dataset_deletion_audit_event() FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.enforce_dataset_delete_operator() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sil.dataset_deletion_is_pending(uuid, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_retention_policy_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_import_lifecycle() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_record_lifecycle() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_deletion_audit_event() TO authenticated;
GRANT EXECUTE ON FUNCTION sil.enforce_dataset_delete_operator() TO authenticated;

-- Restore only the column-level updates used by the browser workflow.
-- Existing RLS UPDATE policies still scope rows to editable workspaces.
-- The retention trigger further restricts retention_policy changes to workspace admins.
GRANT UPDATE (methodology) ON sil.datasets TO authenticated;
GRANT UPDATE (import_status, imported_rows, rejected_rows, completed_at, validation_report)
  ON sil.dataset_imports TO authenticated;

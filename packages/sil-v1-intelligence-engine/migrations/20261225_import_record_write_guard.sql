-- SIL prevent observation writes into closed or foreign-owned import batches.
-- The record lifecycle trigger is INSERT-only. This closes the batch when its
-- state leaves queued and binds writes to the authenticated import creator.

BEGIN;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_record_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'sil'
AS $function$
DECLARE
  v_methodology jsonb;
  v_policy jsonb;
  v_days_text text;
  v_days integer;
  v_import_expiry timestamptz;
  v_import_status text;
  v_import_created_by text;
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

  SELECT di.retention_expires_at, di.import_status, di.created_by
    INTO v_import_expiry, v_import_status, v_import_created_by
  FROM sil.dataset_imports di
  WHERE di.import_id = NEW.import_id
    AND di.org_id = NEW.org_id
    AND di.workspace_id = NEW.workspace_id
    AND di.dataset_id = NEW.dataset_id;

  IF NOT FOUND OR v_import_expiry IS NULL THEN
    RAISE EXCEPTION 'Import batch is missing its required retention expiry'
      USING ERRCODE = '23514';
  END IF;

  IF v_import_status IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Observations can only be added to a queued import; completed and failed imports are closed'
      USING ERRCODE = '55000';
  END IF;

  IF v_import_created_by IS DISTINCT FROM sil.current_user_id() THEN
    RAISE EXCEPTION 'Only the authenticated creator of the queued import may add its observations'
      USING ERRCODE = '42501';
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
$function$;

COMMIT;

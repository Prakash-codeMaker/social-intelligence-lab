-- SIL immutable import state transitions and completion-count integrity.
-- Apply only to the isolated SIL pilot/data-engine Neon branches.
-- A queued import may become failed, or become completed only when the database
-- can reconcile the exact reviewed row count to rows stored under that batch.
-- Terminal import manifests are immutable to ordinary authenticated users.

BEGIN;

CREATE OR REPLACE FUNCTION sil.enforce_dataset_import_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'sil'
AS $function$
DECLARE
  v_methodology jsonb;
  v_policy jsonb;
  v_days_text text;
  v_days integer;
  v_expected_rows_text text;
  v_expected_rows integer;
  v_actual_rows bigint;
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

    IF OLD.import_status = 'queued'
       AND NEW.import_status IS NOT DISTINCT FROM OLD.import_status
       AND NEW.validation_report IS DISTINCT FROM OLD.validation_report THEN
      RAISE EXCEPTION 'The reviewed import manifest is immutable while an import is queued'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.import_status IS DISTINCT FROM OLD.import_status THEN
      IF OLD.import_status IS DISTINCT FROM 'queued'
         OR NEW.import_status IS NULL
         OR NEW.import_status NOT IN ('completed', 'failed') THEN
        RAISE EXCEPTION 'Import state is terminal after completion or failure; only queued imports may transition to completed or failed'
          USING ERRCODE = '55000';
      END IF;

      IF NEW.import_status = 'completed' THEN
        IF NEW.validation_report ->> 'new_rows' IS DISTINCT FROM OLD.validation_report ->> 'new_rows' THEN
          RAISE EXCEPTION 'The reviewed new-row count cannot change when an import is completed'
            USING ERRCODE = '23514';
        END IF;
        v_expected_rows_text := NEW.validation_report ->> 'new_rows';
        IF v_expected_rows_text IS NULL
           OR v_expected_rows_text !~ '^[0-9]{1,4}$' THEN
          RAISE EXCEPTION 'A completed import must retain its reviewed new-row count'
            USING ERRCODE = '23514';
        END IF;

        v_expected_rows := v_expected_rows_text::integer;
        IF v_expected_rows NOT BETWEEN 0 AND 2000
           OR NEW.imported_rows IS DISTINCT FROM v_expected_rows
           OR NEW.completed_at IS NULL THEN
          RAISE EXCEPTION 'Completed import counts and completion timestamp must match the reviewed manifest'
            USING ERRCODE = '23514';
        END IF;

        SELECT count(*)
          INTO v_actual_rows
        FROM sil.dataset_records dr
        WHERE dr.org_id = NEW.org_id
          AND dr.workspace_id = NEW.workspace_id
          AND dr.dataset_id = NEW.dataset_id
          AND dr.import_id = NEW.import_id;

        IF v_actual_rows <> v_expected_rows THEN
          RAISE EXCEPTION 'An import cannot complete until every reviewed observation is committed under its batch'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF OLD.import_status IN ('completed', 'failed')
       AND (
         NEW.imported_rows IS DISTINCT FROM OLD.imported_rows
         OR NEW.rejected_rows IS DISTINCT FROM OLD.rejected_rows
         OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
         OR NEW.validation_report IS DISTINCT FROM OLD.validation_report
       ) THEN
      IF current_user <> 'sil_staging_owner'
         OR OLD.dataset_id IS NULL
         OR NOT sil.dataset_deletion_is_pending(OLD.org_id, OLD.workspace_id, OLD.dataset_id) THEN
        RAISE EXCEPTION 'Completed and failed import manifests are immutable'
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
    RAISE EXCEPTION 'Retention must be between 30 and 3,650 days'
      USING ERRCODE = '23514';
  END IF;

  -- Ignore caller-supplied created_at/expiry: the database is authoritative.
  NEW.created_at := clock_timestamp();
  NEW.retention_expires_at := NEW.created_at + make_interval(days => v_days);
  RETURN NEW;
END;
$function$;

COMMIT;

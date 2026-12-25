-- SIL atomic aggregate import completion.
-- Every normalized observation insert and the import status transition happen
-- in one PostgreSQL transaction. A failure rolls back the entire batch.
-- SECURITY INVOKER keeps RLS, grants and the authenticated JWT in force.

BEGIN;

CREATE OR REPLACE FUNCTION sil.complete_dataset_import(
  p_import_id uuid,
  p_records jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'sil'
AS $function$
DECLARE
  v_import sil.dataset_imports%ROWTYPE;
  v_inserted integer := 0;
  v_expected integer;
BEGIN
  IF p_import_id IS NULL THEN
    RAISE EXCEPTION 'An import batch ID is required' USING ERRCODE = '22023';
  END IF;
  IF p_records IS NULL OR jsonb_typeof(p_records) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Import observations must be supplied as a JSON array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_records) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'An atomic import must contain between 1 and 2,000 new observations' USING ERRCODE = '22023';
  END IF;
  IF sil.current_user_id() IS NULL THEN
    RAISE EXCEPTION 'A valid authenticated Neon session is required' USING ERRCODE = '42501';
  END IF;

  SELECT di.*
    INTO v_import
  FROM sil.dataset_imports di
  WHERE di.import_id = p_import_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch is unavailable in the active workspace' USING ERRCODE = '42501';
  END IF;
  IF v_import.created_by IS DISTINCT FROM sil.current_user_id()
     OR NOT sil.can_edit_workspace(v_import.org_id, v_import.workspace_id) THEN
    RAISE EXCEPTION 'Only the user who created this import may complete it in an editable workspace' USING ERRCODE = '42501';
  END IF;
  IF v_import.import_status IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Only a queued import batch can be completed' USING ERRCODE = '55000';
  END IF;

  v_expected := NULLIF(v_import.validation_report ->> 'new_rows', '')::integer;
  IF v_expected IS NULL OR v_expected <> jsonb_array_length(p_records) THEN
    RAISE EXCEPTION 'The submitted observation count does not match the reviewed import manifest' USING ERRCODE = '23514';
  END IF;

  INSERT INTO sil.dataset_records (
    org_id, workspace_id, dataset_id, client_id, import_id, source_connection_id,
    record_fingerprint, platform, entity_type, entity_key, entity_name, topic_key,
    metric_key, metric_value, metric_unit, period_start, period_end, observed_at,
    sample_size, data_scope, collection_method, coverage_note, quality_score,
    rights_status, permitted_uses, license_reference, source_reference,
    raw_content_retained, expires_at, dimensions, quality_flags
  )
  SELECT
    v_import.org_id,
    v_import.workspace_id,
    v_import.dataset_id,
    v_import.client_id,
    v_import.import_id,
    NULL,
    x.record_fingerprint,
    x.platform,
    x.entity_type,
    x.entity_key,
    x.entity_name,
    x.topic_key,
    x.metric_key,
    x.metric_value,
    x.metric_unit,
    x.period_start,
    x.period_end,
    x.observed_at,
    x.sample_size,
    x.data_scope,
    x.collection_method,
    x.coverage_note,
    x.quality_score,
    x.rights_status,
    ARRAY(SELECT jsonb_array_elements_text(COALESCE(x.permitted_uses, '[]'::jsonb))),
    x.license_reference,
    x.source_reference,
    x.raw_content_retained,
    x.expires_at,
    COALESCE(x.dimensions, '{}'::jsonb),
    COALESCE(x.quality_flags, '{}'::jsonb)
  FROM jsonb_to_recordset(p_records) AS x(
    record_fingerprint text,
    platform text,
    entity_type text,
    entity_key text,
    entity_name text,
    topic_key text,
    metric_key text,
    metric_value numeric,
    metric_unit text,
    period_start date,
    period_end date,
    observed_at timestamptz,
    sample_size integer,
    data_scope text,
    collection_method text,
    coverage_note text,
    quality_score numeric,
    rights_status text,
    permitted_uses jsonb,
    license_reference text,
    source_reference text,
    raw_content_retained boolean,
    expires_at timestamptz,
    dimensions jsonb,
    quality_flags jsonb
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> jsonb_array_length(p_records) THEN
    RAISE EXCEPTION 'The database did not insert every reviewed observation' USING ERRCODE = '23514';
  END IF;

  UPDATE sil.dataset_imports
  SET import_status = 'completed',
      imported_rows = v_inserted,
      completed_at = clock_timestamp(),
      validation_report = COALESCE(validation_report, '{}'::jsonb) ||
        jsonb_build_object('imported_rows', v_inserted, 'atomic_completion', true)
  WHERE import_id = v_import.import_id
    AND org_id = v_import.org_id
    AND workspace_id = v_import.workspace_id
    AND import_status = 'queued';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import completion state could not be committed' USING ERRCODE = '55000';
  END IF;

  RETURN v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION sil.complete_dataset_import(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION sil.complete_dataset_import(uuid, jsonb) FROM anonymous;
GRANT EXECUTE ON FUNCTION sil.complete_dataset_import(uuid, jsonb) TO authenticated;

COMMIT;

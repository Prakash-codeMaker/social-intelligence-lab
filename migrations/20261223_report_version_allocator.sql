-- Staging-only schema change for the SIL Agency Desk report version allocator.
-- Apply to the isolated sil-agency-desk-pilot branch, not production.
--
-- This function validates the signed-in actor and the report/dataset/tenant
-- binding, serializes writers with a transaction-scoped advisory lock, derives
-- the next version and predecessor hashes, and appends one audit event in the
-- same database statement. The full Evidence Passport is hashed server-side
-- and only its identifier and digest are retained in the audit event.

CREATE OR REPLACE FUNCTION sil.append_report_passport_version(
  p_org_id uuid, p_workspace_id uuid, p_report_id uuid, p_passport jsonb, p_record_count integer, p_partial boolean
)
RETURNS TABLE (audit_event_id uuid, action text, target_id text, metadata jsonb, occurred_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
  WITH request AS MATERIALIZED (
    SELECT p_org_id AS org_id, p_workspace_id AS workspace_id, p_report_id AS report_id,
      sil.current_user_id() AS actor_subject, p_passport AS passport,
      p_record_count AS record_count, p_partial AS partial
    WHERE p_org_id IS NOT NULL AND p_workspace_id IS NOT NULL AND p_report_id IS NOT NULL
      AND p_passport IS NOT NULL AND p_record_count IS NOT NULL AND p_record_count >= 0
      AND p_partial IS NOT NULL AND sil.current_user_id() IS NOT NULL
      AND sil.can_edit_workspace(p_org_id, p_workspace_id)
      AND p_passport->>'passport_schema' = 'social-intelligence-lab/evidence-passport/v1'
      AND NULLIF(p_passport->>'passport_id', '') IS NOT NULL
      AND p_passport->>'generated_at' IS NOT NULL
      AND p_passport->'organization'->>'organization_id' = p_org_id::text
      AND p_passport->'workspace'->>'workspace_id' = p_workspace_id::text
      AND p_passport->'report'->>'report_id' = p_report_id::text
      AND NULLIF(p_passport->'dataset'->>'dataset_id', '') IS NOT NULL
      AND CASE
        WHEN jsonb_typeof(p_passport->'records') = 'array'
          THEN jsonb_array_length(p_passport->'records')
        ELSE -1
      END = p_record_count
      AND p_passport->'verification'->>'manifest_sha256' ~ '^[0-9a-f]{64}$'
      AND EXISTS (
        SELECT 1 FROM sil.saved_reports r
        WHERE r.org_id = p_org_id AND r.workspace_id = p_workspace_id AND r.report_id = p_report_id
          AND r.report_config->>'dataset_id' = p_passport->'dataset'->>'dataset_id'
      )
  ),
  lock_guard AS MATERIALIZED (
    SELECT pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(org_id::text || ':' || workspace_id::text || ':' || report_id::text, 0)
    ) AS lock_acquired
    FROM request
  ),
  previous AS MATERIALIZED (
    SELECT e.metadata
    FROM sil.audit_events e CROSS JOIN request q CROSS JOIN lock_guard
    WHERE e.org_id = q.org_id AND e.workspace_id = q.workspace_id
      AND e.target_type = 'saved_report' AND e.target_id = q.report_id::text
      AND e.action = 'report.passport.generated'
    ORDER BY
      CASE WHEN e.metadata->>'version_number' ~ '^[0-9]+$'
        THEN (e.metadata->>'version_number')::bigint ELSE 0 END DESC,
      e.occurred_at DESC, e.audit_event_id DESC
    LIMIT 1
  ),
  versioned AS (
    SELECT q.*,
      COALESCE(CASE WHEN p.metadata->>'version_number' ~ '^[0-9]+$'
        THEN (p.metadata->>'version_number')::bigint ELSE 0 END, 0) + 1 AS version_number,
      p.metadata->>'manifest_sha256' AS previous_manifest_sha256,
      p.metadata->>'chain_sha256' AS previous_chain_sha256
    FROM request q LEFT JOIN previous p ON true
  ),
  dossier AS (
    SELECT v.*, v.passport->>'passport_id' AS research_dossier_id,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v.passport::text, 'UTF8')), 'hex')
        AS research_dossier_sha256
    FROM versioned v
  ),
  receipt AS (
    SELECT d.*,
      pg_catalog.jsonb_build_object(
        'report_id', d.report_id::text,
        'version_number', d.version_number,
        'passport_id', d.passport->>'passport_id',
        'manifest_sha256', d.passport->'verification'->>'manifest_sha256',
        'research_dossier_id', d.research_dossier_id,
        'research_dossier_sha256', d.research_dossier_sha256,
        'previous_manifest_sha256', d.previous_manifest_sha256,
        'previous_chain_sha256', d.previous_chain_sha256,
        'review_snapshot_sha256', d.passport->'analyst_review'->>'dataset_snapshot_sha256',
        'review_event_id', d.passport->'analyst_review'->>'review_event_id',
        'generated_at', d.passport->>'generated_at'
      ) AS receipt
    FROM dossier d
  ),
  event_payload AS (
    SELECT r.*,
      r.receipt || pg_catalog.jsonb_build_object(
        'chain_sha256', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(r.receipt::text, 'UTF8')), 'hex'),
        'research_dossier_id', r.research_dossier_id,
        'research_dossier_sha256', r.research_dossier_sha256,
        'research_dossier_type', 'evidence_passport',
        'dataset_id', r.passport->'dataset'->>'dataset_id',
        'record_count', r.record_count,
        'partial', r.partial,
        'version_lock_strategy', 'database_advisory_xact_lock',
        'chain_hash_canonicalization', 'PostgreSQL jsonb::text UTF-8 SHA-256',
        'history_schema', 'social-intelligence-lab/report-version/v2'
      ) AS event_metadata
    FROM receipt r
  ),
  inserted AS (
    INSERT INTO sil.audit_events (org_id, workspace_id, actor_subject, action, target_type, target_id, metadata)
    SELECT e.org_id, e.workspace_id, e.actor_subject, 'report.passport.generated', 'saved_report',
      e.report_id::text, e.event_metadata
    FROM event_payload e
    RETURNING audit_event_id, action, target_id, metadata, occurred_at
  )
  SELECT i.audit_event_id, i.action, i.target_id, i.metadata, i.occurred_at
  FROM inserted i
$function$;

CREATE INDEX IF NOT EXISTS idx_sil_report_version_history
  ON sil.audit_events (org_id, workspace_id, target_id, occurred_at DESC, audit_event_id DESC)
  WHERE action = 'report.passport.generated' AND target_type = 'saved_report';

REVOKE ALL ON FUNCTION sil.append_report_passport_version(uuid, uuid, uuid, jsonb, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sil.append_report_passport_version(uuid, uuid, uuid, jsonb, integer, boolean) TO authenticated;

-- Report-version events must pass through the database-owned allocator.
-- Ordinary authenticated audit inserts remain available for other audit actions.
ALTER POLICY audit_report_version_insert_guard ON sil.audit_events
WITH CHECK (
  action <> 'report.passport.generated'
  OR (
    current_user = 'sil_staging_owner'
    AND workspace_id IS NOT NULL
    AND sil.can_edit_workspace(org_id, workspace_id)
    AND target_type = 'saved_report'
    AND target_id IS NOT NULL
    AND metadata->>'history_schema' = 'social-intelligence-lab/report-version/v2'
    AND NULLIF(metadata->>'research_dossier_id', '') IS NOT NULL
    AND metadata->>'research_dossier_sha256' ~ '^[0-9a-f]{64}$'
    AND metadata->>'version_lock_strategy' = 'database_advisory_xact_lock'
  )
);

NOTIFY pgrst, 'reload schema';

    AND metadata->>'version_lock_strategy' = 'database_advisory_xact_lock'
  )
);

NOTIFY pgrst, 'reload schema';

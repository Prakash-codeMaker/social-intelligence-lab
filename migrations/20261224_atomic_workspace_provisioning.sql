-- Atomic, retry-safe first-run Agency Desk workspace provisioning.
-- Apply only to the isolated sil-agency-desk-pilot branch after review.
-- This replaces four independent browser writes with one authenticated,
-- SECURITY DEFINER function. All inserts run in one PostgreSQL transaction.

CREATE OR REPLACE FUNCTION sil.create_agency_workspace(
  p_org_id uuid,
  p_organization_name text,
  p_workspace_name text,
  p_timezone text DEFAULT 'Asia/Kolkata'
)
RETURNS TABLE (organization_id uuid, workspace_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_actor text;
  v_org_id uuid;
  v_workspace_id uuid;
  v_org_name text := pg_catalog.btrim(COALESCE(p_organization_name, ''));
  v_workspace_name text := pg_catalog.btrim(COALESCE(p_workspace_name, ''));
  v_timezone text := COALESCE(NULLIF(pg_catalog.btrim(p_timezone), ''), 'Asia/Kolkata');
  v_base_slug text;
  v_slug text;
  v_suffix integer;
BEGIN
  v_actor := sil.current_user_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'A signed-in user is required to create a workspace.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.char_length(v_workspace_name) < 2 OR pg_catalog.char_length(v_workspace_name) > 120 THEN
    RAISE EXCEPTION 'Workspace name must contain between 2 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF p_org_id IS NULL AND (
    pg_catalog.char_length(v_org_name) < 2 OR pg_catalog.char_length(v_org_name) > 120
  ) THEN
    RAISE EXCEPTION 'Organization name must contain between 2 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_timezone
  ) THEN
    RAISE EXCEPTION 'The requested workspace time zone is invalid.'
      USING ERRCODE = '22023';
  END IF;

  -- First serialize organization resolution, including simultaneous tabs
  -- choosing different first-workspace names for the same new organization.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_actor || ':organization:' ||
      COALESCE(p_org_id::text, 'new:' || pg_catalog.lower(v_org_name)),
      0
    )
  );

  IF p_org_id IS NULL THEN
    -- Reuse an organization created by a previous successful request whose
    -- response may have been lost before the browser received its IDs.
    SELECT o.org_id
      INTO v_org_id
    FROM sil.organizations o
    WHERE o.owner_subject = v_actor
      AND pg_catalog.lower(o.name) = pg_catalog.lower(v_org_name)
    ORDER BY o.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF v_org_id IS NULL THEN
      v_base_slug := pg_catalog.btrim(
        pg_catalog.regexp_replace(pg_catalog.lower(v_org_name), '[^a-z0-9]+', '-', 'g'),
        '-'
      );
      IF pg_catalog.char_length(v_base_slug) < 2 THEN
        v_base_slug := 'agency';
      END IF;

      v_suffix := 0;
      LOOP
        IF v_suffix = 0 THEN
          v_slug := pg_catalog.left(v_base_slug, 63);
        ELSE
          v_slug := pg_catalog.left(
            v_base_slug,
            GREATEST(2, 62 - pg_catalog.char_length(v_suffix::text))
          ) || '-' || v_suffix::text;
        END IF;

        INSERT INTO sil.organizations AS created_org (name, slug, owner_subject, plan_key)
        VALUES (v_org_name, v_slug, v_actor, 'free')
        ON CONFLICT (slug) DO NOTHING
        RETURNING created_org.org_id INTO v_org_id;

        EXIT WHEN v_org_id IS NOT NULL;
        v_suffix := v_suffix + 1;
        IF v_suffix > 1000000 THEN
          RAISE EXCEPTION 'Could not allocate a unique organization slug.'
            USING ERRCODE = '23505';
        END IF;
      END LOOP;
    END IF;

    -- Repairs a legacy/partial first-run state and is a no-op after success.
    INSERT INTO sil.organization_members (org_id, user_subject, member_role, joined_at)
    VALUES (v_org_id, v_actor, 'owner', pg_catalog.now())
    ON CONFLICT (org_id, user_subject) DO NOTHING;
  ELSE
    SELECT o.org_id
      INTO v_org_id
    FROM sil.organizations o
    WHERE o.org_id = p_org_id
    FOR UPDATE;

    IF v_org_id IS NULL OR NOT sil.can_manage_org(v_org_id) THEN
      RAISE EXCEPTION 'You do not have permission to create a workspace in this organization.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Serialize the workspace name after the organization has been resolved.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_actor || ':workspace:' || v_org_id::text || ':' || pg_catalog.lower(v_workspace_name),
      0
    )
  );

  -- Reuse a workspace from an earlier committed attempt; otherwise create it.
  SELECT w.workspace_id
    INTO v_workspace_id
  FROM sil.workspaces w
  WHERE w.org_id = v_org_id
    AND w.created_by = v_actor
    AND pg_catalog.lower(w.name) = pg_catalog.lower(v_workspace_name)
  ORDER BY w.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_workspace_id IS NULL THEN
    v_base_slug := pg_catalog.btrim(
      pg_catalog.regexp_replace(pg_catalog.lower(v_workspace_name), '[^a-z0-9]+', '-', 'g'),
      '-'
    );
    IF pg_catalog.char_length(v_base_slug) < 2 THEN
      v_base_slug := 'workspace';
    END IF;

    v_suffix := 0;
    LOOP
      IF v_suffix = 0 THEN
        v_slug := pg_catalog.left(v_base_slug, 63);
      ELSE
        v_slug := pg_catalog.left(
          v_base_slug,
          GREATEST(2, 62 - pg_catalog.char_length(v_suffix::text))
        ) || '-' || v_suffix::text;
      END IF;

      INSERT INTO sil.workspaces AS created_workspace (org_id, name, slug, timezone, created_by)
      VALUES (v_org_id, v_workspace_name, v_slug, v_timezone, v_actor)
      ON CONFLICT (org_id, slug) DO NOTHING
      RETURNING created_workspace.workspace_id INTO v_workspace_id;

      EXIT WHEN v_workspace_id IS NOT NULL;
      v_suffix := v_suffix + 1;
      IF v_suffix > 1000000 THEN
        RAISE EXCEPTION 'Could not allocate a unique workspace slug.'
          USING ERRCODE = '23505';
      END IF;
    END LOOP;
  END IF;

  -- Repairs a workspace whose old browser flow stopped between its two writes.
  INSERT INTO sil.workspace_members (org_id, workspace_id, user_subject, member_role, added_by)
  VALUES (v_org_id, v_workspace_id, v_actor, 'workspace_admin', v_actor)
  ON CONFLICT ON CONSTRAINT workspace_members_pkey DO NOTHING;

  RETURN QUERY SELECT v_org_id, v_workspace_id;
END
$function$;

ALTER FUNCTION sil.create_agency_workspace(uuid, text, text, text) OWNER TO sil_staging_owner;
REVOKE ALL ON FUNCTION sil.create_agency_workspace(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sil.create_agency_workspace(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- SIL staging-only, transaction-scoped RLS acceptance probe.
--
-- Run against the non-production sil-data-engine-v1 branch using a database
-- role with fixture-seeding privileges and membership in the authenticated
-- role (the configured sil_staging_owner role has both).
--
-- This test injects controlled request.jwt.claims values to exercise PostgreSQL
-- row policies under the real authenticated role. It does NOT mint or verify
-- Neon Auth JWT signatures, exercise email OTP, or prove browser sign-in.
--
-- Every fixture insert is rolled back before COMMIT. Do not run this against
-- production or a customer database.

BEGIN;
SAVEPOINT sil_rls_acceptance_probe;

INSERT INTO sil.organizations (org_id, name, slug, owner_subject, plan_key)
VALUES (
  'f2000000-0000-4000-8000-000000000001',
  'SIL Temporary RLS Probe',
  'sil-rls-probe-20261225',
  'sil-rls-test-identity-a',
  'free'
);

INSERT INTO sil.organization_members (org_id, user_subject, member_role, joined_at)
VALUES (
  'f2000000-0000-4000-8000-000000000001',
  'sil-rls-test-identity-a',
  'owner',
  now()
);

INSERT INTO sil.workspaces (workspace_id, org_id, name, slug, timezone, created_by)
VALUES (
  'f2000000-0000-4000-8000-000000000002',
  'f2000000-0000-4000-8000-000000000001',
  'SIL Temporary RLS Workspace',
  'sil-rls-probe-workspace',
  'Asia/Kolkata',
  'sil-rls-test-identity-a'
);

INSERT INTO sil.workspace_members (org_id, workspace_id, user_subject, member_role, added_by)
VALUES (
  'f2000000-0000-4000-8000-000000000001',
  'f2000000-0000-4000-8000-000000000002',
  'sil-rls-test-identity-a',
  'workspace_admin',
  'sil-rls-test-identity-a'
);

INSERT INTO sil.clients (
  client_id, org_id, workspace_id, name, industry, market_region, created_by
)
VALUES (
  'f2000000-0000-4000-8000-000000000003',
  'f2000000-0000-4000-8000-000000000001',
  'f2000000-0000-4000-8000-000000000002',
  'SIL Temporary RLS Client',
  'CI test only',
  'Non-customer',
  'sil-rls-test-identity-a'
);

SET LOCAL ROLE authenticated;

DO $test$
DECLARE
  visible_rows integer;
  cross_tenant_write_denied boolean := false;
  denial_reason text := '';
  own_inserted_client_id uuid;
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"sil-rls-test-identity-a","role":"authenticated"}',
    true
  );

  IF sil.current_user_id() <> 'sil-rls-test-identity-a' THEN
    RAISE EXCEPTION 'FAIL: the authenticated test subject was not resolved';
  END IF;

  INSERT INTO sil.clients (
    org_id, workspace_id, name, industry, market_region, created_by
  )
  VALUES (
    'f2000000-0000-4000-8000-000000000001',
    'f2000000-0000-4000-8000-000000000002',
    'SIL A-Authorized Client Insert',
    'CI test only',
    'Non-customer',
    sil.current_user_id()
  )
  RETURNING client_id INTO own_inserted_client_id;

  SELECT count(*) INTO visible_rows
  FROM sil.clients
  WHERE client_id IN (
    'f2000000-0000-4000-8000-000000000003',
    own_inserted_client_id
  );

  IF visible_rows <> 2 THEN
    RAISE EXCEPTION 'FAIL: identity A expected two visible clients, got %', visible_rows;
  END IF;

  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"sil-rls-test-identity-b","role":"authenticated"}',
    true
  );

  SELECT count(*) INTO visible_rows
  FROM sil.clients
  WHERE client_id = 'f2000000-0000-4000-8000-000000000003';

  IF visible_rows <> 0 THEN
    RAISE EXCEPTION 'FAIL: identity B read identity A client (count=%)', visible_rows;
  END IF;

  SELECT count(*) INTO visible_rows
  FROM sil.organizations
  WHERE org_id = 'f2000000-0000-4000-8000-000000000001';

  IF visible_rows <> 0 THEN
    RAISE EXCEPTION 'FAIL: identity B read identity A organization (count=%)', visible_rows;
  END IF;

  BEGIN
    INSERT INTO sil.clients (
      org_id, workspace_id, name, industry, market_region, created_by
    )
    VALUES (
      'f2000000-0000-4000-8000-000000000001',
      'f2000000-0000-4000-8000-000000000002',
      'SIL Unauthorized Cross-Tenant Write',
      'CI probe',
      'Must fail',
      sil.current_user_id()
    );
  EXCEPTION WHEN insufficient_privilege THEN
    cross_tenant_write_denied := true;
    denial_reason := SQLERRM;
  END;

  IF NOT cross_tenant_write_denied THEN
    RAISE EXCEPTION 'FAIL: identity B cross-tenant client insert was not denied';
  END IF;

  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"sil-rls-test-identity-a","role":"authenticated"}',
    true
  );

  SELECT count(*) INTO visible_rows
  FROM sil.clients
  WHERE name = 'SIL Unauthorized Cross-Tenant Write';

  IF visible_rows <> 0 THEN
    RAISE EXCEPTION 'FAIL: denied cross-tenant row persisted (count=%)', visible_rows;
  END IF;

  RAISE NOTICE 'PASS: identity A inserted and read a client in its own workspace';
  RAISE NOTICE 'PASS: identity B could not read identity A organization/client';
  RAISE NOTICE 'PASS: identity B cross-tenant insert was denied (%); no row persisted', denial_reason;
END
$test$;

ROLLBACK TO SAVEPOINT sil_rls_acceptance_probe;
RELEASE SAVEPOINT sil_rls_acceptance_probe;

SELECT count(*) AS persisted_probe_organizations
FROM sil.organizations
WHERE org_id = 'f2000000-0000-4000-8000-000000000001';

SELECT count(*) AS persisted_probe_clients
FROM sil.clients
WHERE client_id = 'f2000000-0000-4000-8000-000000000003'
   OR name IN (
     'SIL A-Authorized Client Insert',
     'SIL Unauthorized Cross-Tenant Write'
   );

COMMIT;

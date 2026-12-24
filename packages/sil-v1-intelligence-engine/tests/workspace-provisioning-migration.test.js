import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);

test("workspace setup uses the named membership primary key to avoid RETURNS TABLE name ambiguity", async () => {
  const migration = await readFile(
    new URL("migrations/20261224_atomic_workspace_provisioning.sql", root),
    "utf8"
  );

  assert.match(
    migration,
    /ON CONFLICT ON CONSTRAINT workspace_members_pkey DO NOTHING/
  );
  assert.doesNotMatch(
    migration,
    /ON CONFLICT\s*\(\s*workspace_id\s*,\s*user_subject\s*\)/
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { withReportVersionLock } from "../../../src/report-version-lock.js";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("report-version fallback serializes concurrent writes for the same report", async () => {
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const order = [];
  const first = withReportVersionLock("org-a:workspace-a:report-a", async () => {
    order.push("first:start");
    await firstGate;
    order.push("first:end");
  }, null);
  const second = withReportVersionLock("org-a:workspace-a:report-a", async () => {
    order.push("second:start");
    order.push("second:end");
  }, null);

  await nextTurn();
  assert.deepEqual(order, ["first:start"]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first:start", "first:end", "second:start", "second:end"]);
});

test("report-version fallback permits independent reports to progress concurrently", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let started = 0;
  const hold = scope => withReportVersionLock(scope, async () => {
    started++;
    await gate;
  }, null);

  const one = hold("org-a:workspace-a:report-one");
  const two = hold("org-a:workspace-a:report-two");
  await nextTurn();
  assert.equal(started, 2);
  release();
  await Promise.all([one, two]);
});

test("report-version fallback releases its queue after a failed write", async () => {
  await assert.rejects(
    withReportVersionLock("org-a:workspace-a:report-a", async () => {
      throw new Error("simulated persistence failure");
    }, null),
    /simulated persistence failure/
  );
  let completed = false;
  await withReportVersionLock("org-a:workspace-a:report-a", async () => {
    completed = true;
  }, null);
  assert.equal(completed, true);
});

test("report-version lock delegates to the browser Web Locks API when available", async () => {
  const calls = [];
  const lockManager = {
    async request(name, options, task) {
      calls.push({ name, options });
      return task();
    }
  };
  const result = await withReportVersionLock("sil-report-version:org:workspace:report",
    async () => "persisted", lockManager);

  assert.equal(result, "persisted");
  assert.deepEqual(calls, [{
    name: "sil-report-version:org:workspace:report",
    options: { mode: "exclusive" }
  }]);
});

test("Agency Desk wraps report-history read-and-insert in a tenant-scoped lock", async () => {
  const [agency, preview, helper, previewHelper, packageCheck, migration] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/report-version-lock.js"),
    read("agency-preview/report-version-lock.js"),
    read("scripts/check-agency-preview.mjs"),
    read("migrations/20261223_report_version_allocator.sql")
  ]);
  assert.equal(agency, preview, "Agency Desk source and preview must match");
  assert.equal(helper, previewHelper, "Report-version lock source and preview must match");
  assert.match(agency, /import \{ withReportVersionLock \} from "\.\/report-version-lock\.js"/);
  assert.match(agency, /\["sil-report-version",context\.orgId,context\.workspaceId,report\.report_id\]\.join\(":"\)/);
  assert.match(agency, /return withReportVersionLock\(lockName,async\(\)=>\{/);
  assert.match(agency, /neon\.rpc\("append_report_passport_version"/);
  assert.match(agency, /metadata\.research_dossier_id!==passport\.passport_id/);
  assert.match(agency, /history_chain_canonicalization=metadata\.chain_hash_canonicalization/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION sil\.append_report_passport_version/);
  assert.match(migration, /pg_catalog\.pg_advisory_xact_lock/);
  assert.match(migration, /sil\.can_edit_workspace\(p_org_id, p_workspace_id\)/);
  assert.match(migration, /sil\.saved_reports/);
  assert.match(migration, /research_dossier_id/);
  assert.match(migration, /research_dossier_sha256/);
  assert.match(migration, /previous_chain_sha256/);
  assert.match(migration, /research_dossier_sha256', d\.research_dossier_sha256/);
  assert.match(migration, /history_schema', 'social-intelligence-lab\/report-version\/v2'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated/);
  assert.match(migration, /ALTER POLICY audit_report_version_insert_guard/);
  assert.match(migration, /current_user = 'sil_staging_owner'/);
  assert.match(migration, /version_lock_strategy' = 'database_advisory_xact_lock'/);
  assert.match(migration, /CASE[\s\S]*jsonb_array_length/);
  assert.match(packageCheck, /"report-version-lock\.js"/);
  assert.match(packageCheck, /\["report-version-lock\.js",\s*"src\/report-version-lock\.js"\]/);
});

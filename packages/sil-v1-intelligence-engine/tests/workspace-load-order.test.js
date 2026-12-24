import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);

test("workspace report events are queried only after the report list is loaded", async () => {
  const [source, preview] = await Promise.all([
    readFile(new URL("src/agency.js", root), "utf8"),
    readFile(new URL("agency-preview/agency.js", root), "utf8")
  ]);

  assert.equal(source, preview, "Agency Desk preview must mirror the reviewed source");
  const start = source.indexOf("async function loadWorkspaceData()");
  assert.notEqual(start, -1, "Workspace loader must exist");

  const firstQueryBlockEnd = source.indexOf("reportEvents=reports.some", start);
  assert.ok(firstQueryBlockEnd > start, "Report-event lookup must be present");

  const firstQueryBlock = source.slice(start, firstQueryBlockEnd);
  assert.match(firstQueryBlock, /\[clients,datasets,metrics,imports,reports,sources,records,members\]\s*=\s*await Promise\.all/);
  assert.doesNotMatch(firstQueryBlock, /reports\.some\s*\(/,
    "The reports array must not be read while the Promise.all request list is being constructed");

  const eventLookup = source.slice(firstQueryBlockEnd, firstQueryBlockEnd + 900);
  assert.match(eventLookup, /if\s*\(loadSequence\s*!==\s*workspaceLoadSequence\)\s*return/);
  assert.match(eventLookup, /reports\.some\s*\(/,
    "Audit events must be loaded after the current workspace report list resolves");
});

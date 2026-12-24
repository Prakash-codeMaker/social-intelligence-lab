import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const read = (path) => readFile(join(ROOT, path), "utf8");

test("Agency Desk offers a first-import guide and template before dataset creation", async () => {
  const [preview, source] = await Promise.all([
    read("agency-preview/agency.js"),
    read("src/agency.js")
  ]);
  assert.equal(preview, source, "the staging Agency Desk source and protected preview must stay identical");

  const start = preview.indexOf("function renderDataStudio()");
  const end = preview.indexOf("function isMonitoringRule(", start);
  assert.ok(start >= 0 && end > start, "Data Studio renderer must be present");
  const view = preview.slice(start, end);
  const guide = view.indexOf('id="dataStudioImportGuide"');
  const templateAction = view.indexOf('data-action="download-template"', guide);
  const datasetConditional = view.indexOf("state.datasets.length?", guide);
  assert.ok(guide >= 0, "Data Studio must expose its first-import guide");
  assert.ok(templateAction > guide, "the guide must expose the existing CSV template action");
  assert.ok(datasetConditional > templateAction, "the template action must appear before the dataset-dependent upload form");
  assert.match(view, /Set the scope/);
  assert.match(view, /Prepare aggregate observations/);
  assert.match(view, /Review before confirming/);
  assert.match(view, /blank permitted-use values default to workspace analysis only/);
  assert.match(view, /client reporting must be explicit/);
});

test("Reports links to the local Evidence Passport verifier with accurate limits", async () => {
  const [preview, verifier] = await Promise.all([
    read("agency-preview/agency.js"),
    read("agency-preview/verify.html")
  ]);
  const start = preview.indexOf("function renderReports()");
  const end = preview.indexOf("function latestMonitoringAlertEvents(", start);
  assert.ok(start >= 0 && end > start, "Reports renderer must be present");
  const view = preview.slice(start, end);
  const reportFormEnd = view.indexOf("</form>");
  const passportHandoff = view.indexOf('id="passportVerifierHandoff"');
  const historyPanel = view.indexOf('id="reportHistoryPanel"');
  assert.ok(reportFormEnd >= 0 && passportHandoff > reportFormEnd, "Passport handoff must sit outside the report brief form");
  assert.ok(historyPanel > passportHandoff, "Passport handoff must appear before report history");
  assert.match(view, /id="passportVerifierHandoff"/);
  assert.match(view, /href="\/verify\.html"/);
  assert.match(view, /ordered-record manifest/);
  assert.match(view, /does not prove/);
  assert.match(view, /not a tamper-proof certificate/);
  assert.match(verifier, /Your file stays on this device/);
  assert.match(verifier, /original Evidence Passport dossier digest/);
  assert.match(verifier, /report-version receipt digest/);
  assert.match(verifier, /does not authenticate the source platform/);
  assert.doesNotMatch(verifier, /fetch\s*\(/);
});

test("workspace guidance styles stay mirrored and responsive", async () => {
  const [preview, source] = await Promise.all([
    read("agency-preview/agency-premium.css"),
    read("src/agency-premium.css")
  ]);
  assert.equal(preview, source, "the Agency Desk premium stylesheet mirrors must stay identical");
  for (const selector of [
    ".ag-data-import-guide",
    ".ag-data-import-steps",
    ".ag-passport-verifier-card",
    ".ag-passport-verifier-limit"
  ]) assert.ok(preview.includes(selector), "missing style: " + selector);
  assert.match(preview, /@media\(max-width:760px\)[\s\S]*?\.ag-data-import-steps\{grid-template-columns:1fr/);
});

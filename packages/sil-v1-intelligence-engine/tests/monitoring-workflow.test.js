import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("Agency Desk monitoring uses existing tenant-scoped saved reports and append-only audit events", async () => {
  const [agency, preview, html, previewHtml, engine, previewEngine] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/agency.html"),
    read("agency-preview/agency.html"),
    read("src/monitoring-engine.js"),
    read("agency-preview/monitoring-engine.js")
  ]);

  assert.equal(agency, preview, "protected Agency Desk preview must match source");
  assert.equal(html, previewHtml, "protected Agency Desk HTML must match source");
  assert.equal(engine, previewEngine, "protected Agency Desk evaluator must match source");
  assert.match(html, /data-tab="monitoring"/);
  assert.match(agency, /from "\.\/monitoring-engine\.js"/);
  assert.match(agency, /schema:"sil\/monitoring-rule\/v1"/);
  assert.match(agency, /neon\.from\("saved_reports"\)\.insert/);
  assert.match(agency, /report_status:rule\.cadence==="manual"\?"draft":"scheduled"/);
  assert.match(agency, /monitoring\.alert\.detected/);
  assert.match(agency, /monitoring\.alert\.reviewed/);
  assert.match(agency, /monitoring\.alert\.resolved/);
  assert.match(agency, /monitoring\.run\.completed/);
  assert.match(agency, /\.eq\("org_id",state\.organization\.org_id\)\.eq\("workspace_id",state\.workspace\.workspace_id\)/);
  assert.match(agency, /Automatic background execution is not enabled yet/);
  assert.match(agency, /live_collection_performed:false/);
});

test("monitor rules are hidden from the report-delivery list", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /function isMonitoringRule\(report\)/);
  assert.match(agency, /state\.reports\.filter\(r=>!isMonitoringRule\(r\)\)/);
});

test("monitor alert events retain deterministic series and period identity", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /report\.report_id,alert\.entity_type,alert\.entity_key,alert\.platform,alert\.metric_key/);
  assert.match(agency, /alert\.latestPeriod\.start,alert\.latestPeriod\.end/);
  assert.match(agency, /audit_event_id:alertEventId/);
  assert.match(agency, /deterministicMonitoringEventId\\(alertKey\\)/);
  assert.match(agency, /action:"monitoring\\.alert\\.detected",target_type:"monitoring_alert"/);
  assert.match(agency, /if\\(existing\\.length\\)continue/);
});

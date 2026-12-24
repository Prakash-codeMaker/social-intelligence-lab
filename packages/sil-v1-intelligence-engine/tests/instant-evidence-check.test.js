import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  parseEvidenceCsv,
  suggestEvidenceMapping,
  assessEvidenceCsv,
  formatEvidenceCheckMarkdown,
  formatEvidenceDiagnosticsCsv,
  createEvidenceReviewPack
} from "../../../demo-preview/instant-evidence-check.mjs";

const standardCsv = [
  "entity_name,metric_name,metric_value,metric_unit,period_start,period_end,platform,source_reference,permitted_uses,data_scope,collection_method,sample_size",
  "Meridian Foods,post_views,1250,views,2026-11-02,2026-11-08,Instagram,export-001,internal_analysis,account_total,platform_export,100",
  "Meridian Foods,post_views,1410,views,2026-11-09,2026-11-15,Instagram,export-002,internal_analysis,account_total,platform_export,110",
  "Meridian Foods,post_views,1410,views,2026-11-09,2026-11-15,Instagram,export-002,internal_analysis,account_total,platform_export,110",
  "Meridian Foods,likes,not-a-number,likes,2026-11-09,2026-11-15,Instagram,export-003,internal_analysis,account_total,platform_export,110"
].join("\n");

test("parses quoted commas, escaped quotes and line breaks", () => {
  const parsed = parseEvidenceCsv(
    'entity_name,metric,value,unit,date\n"North, Star","post_views",10,views,2026-11-02\n"Line one\nLine ""two""",likes,12,likes,2026-11-03'
  );
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.records[0].entity_name, "North, Star");
  assert.equal(parsed.records[1].entity_name, 'Line one\nLine "two"');
});

test("removes a UTF-8 BOM from the first header and infers common export fields", () => {
  const parsed = parseEvidenceCsv(
    "\uFEFFAccount,Metric,Value,Unit,Date\nMeridian,Views,10,views,2026-11-02"
  );
  const mapping = suggestEvidenceMapping(parsed);
  assert.equal(parsed.headers[0], "Account");
  assert.equal(mapping.entity, 0);
  assert.equal(mapping.metric, 1);
  assert.equal(mapping.value, 2);
  assert.equal(mapping.unit, 3);
  assert.equal(mapping.period_start, 4);
});

test("rejects duplicate headers and unclosed quoted fields", () => {
  assert.throws(
    () => parseEvidenceCsv("Metric,metric,value\nviews,views,10"),
    /duplicate column names/
  );
  assert.throws(
    () => parseEvidenceCsv('entity,metric,value,unit,date\n"Meridian,views,10,views,2026-11-02'),
    /unclosed quoted field/
  );
});

test("enforces file and row limits before assessment", () => {
  assert.throws(
    () => parseEvidenceCsv("a,b\n1,2", { maxBytes: 2 }),
    /up to 5 MB/
  );
  assert.throws(
    () => parseEvidenceCsv("a,b\n1,2\n3,4", { maxRows: 1 }),
    /more than 1 data rows/
  );
});

test("assesses accepted rows, duplicates, rejected rows and comparable series", () => {
  const parsed = parseEvidenceCsv(standardCsv);
  const mapping = suggestEvidenceMapping(parsed);
  const result = assessEvidenceCsv(parsed, mapping);
  assert.equal(result.rowCount, 4);
  assert.equal(result.acceptedRows, 2);
  assert.equal(result.duplicateRows, 1);
  assert.equal(result.rejectedRows, 1);
  assert.equal(result.comparableSeriesCount, 1);
  assert.equal(result.sourceReferenceRows, 2);
  assert.equal(result.permittedUseRows, 2);
  assert.equal(result.metadataComplete, false);
  assert.match(result.readinessLabel, /Evidence follow-up/);
});

test("requires entity, metric, value, unit and period start mappings", () => {
  const parsed = parseEvidenceCsv(
    "entity,metric,value,unit,date\nMeridian,views,10,views,2026-11-02"
  );
  const mapping = suggestEvidenceMapping(parsed);
  mapping.unit = null;
  const result = assessEvidenceCsv(parsed, mapping);
  assert.deepEqual(result.mappingErrors, ["Unit"]);
});

test("does not compare observations with different scopes or methods", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,platform,scope,method",
    "Meridian,views,10,views,2026-11-02,Instagram,total,export",
    "Meridian,views,12,views,2026-11-09,Instagram,sample,export"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.comparableSeriesCount, 0);
});

test("reports invalid period ordering and invalid sample-size metadata", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,period_start,period_end,sample_size",
    "Meridian,views,10,views,2026-11-09,2026-11-02,0"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.rejectedRows, 1);
  assert.equal(result.acceptedRows, 0);
});

test("summary export contains aggregate findings but never original source references", () => {
  const parsed = parseEvidenceCsv(standardCsv.replaceAll("export-001", "private-source-token"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const markdown = formatEvidenceCheckMarkdown(result, "client-export.csv");
  assert.match(markdown, /NOT AN APPROVAL/);
  assert.match(markdown, /Accepted unique observations: 2/);
  assert.match(markdown, /does not verify source authenticity/);
  assert.doesNotMatch(markdown, /private-source-token/);
  assert.doesNotMatch(markdown, /Meridian Foods/);
});

test("identifies sensitive column names without including their values in results", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,caption,access_token",
    'Meridian,views,10,views,2026-11-02,"customer caption","secret-value"'
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.deepEqual(result.sensitiveHeaders, ["caption", "access_token"]);
  const markdown = formatEvidenceCheckMarkdown(result);
  assert.doesNotMatch(markdown, /customer caption|secret-value/);
});


test("treats placeholder rights and scope values as missing metadata", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,source_reference,permitted_uses,scope,method",
    "Meridian,views,10,views,2026-11-02,unknown,not permitted,unknown,not provided",
    "Meridian,views,12,views,2026-11-09,export-2,internal_analysis,account_total,platform_export"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.sourceReferenceRows, 1);
  assert.equal(result.permittedUseRows, 1);
  assert.equal(result.scopeRows, 1);
  assert.equal(result.methodRows, 1);
  assert.match(result.readinessLabel, /Evidence follow-up/);
});

test("does not classify ordinary email marketing metrics as sensitive columns", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,email_clicks",
    "Meridian,email_clicks,14,clicks,2026-11-02,14"
  ].join("\n"));
  assert.deepEqual(parsed.sensitiveHeaders, []);
});


test("rejects inconsistent row widths instead of silently shifting CSV values", () => {
  assert.throws(
    () => parseEvidenceCsv("entity,metric,value,unit,date\nMeridian,views,1,000,views,2026-11-02"),
    /has 6 columns but the header has 5/
  );
});

test("rejects every row in a conflicting duplicate observation group", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,platform,scope,method",
    "Meridian,views,10,views,2026-11-02,Instagram,total,export",
    "Meridian,views,12,views,2026-11-02,Instagram,total,export",
    "Meridian,views,10,views,2026-11-02,Instagram,total,export"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.acceptedRows, 0);
  assert.equal(result.rejectedRows, 3);
  assert.equal(result.conflictingDuplicateRows, 3);
  assert.equal(result.conflictingDuplicateGroups, 1);
  assert.equal(result.duplicateRows, 0);
  assert.ok(result.issues.some(issue => /Conflicting duplicate/.test(issue.label)));
});


test("reports strong metadata coverage without implying verification or approval", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,platform,source_reference,permitted_uses,scope,method",
    "Meridian,views,10,views,2026-11-02,Instagram,export-1,internal_analysis,account_total,platform_export",
    "Meridian,views,12,views,2026-11-09,Instagram,export-2,internal_analysis,account_total,platform_export"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.acceptedRows, 2);
  assert.equal(result.comparableSeriesCount, 1);
  assert.equal(result.metadataComplete, true);
  assert.match(result.readinessLabel, /analyst review still required/);
});

test("flags unit conflicts instead of combining values with different units", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,platform",
    "Meridian,engagement,10,percent,2026-11-02,Instagram",
    "Meridian,engagement,12,ratio,2026-11-09,Instagram"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  assert.equal(result.unitConflictCount, 1);
  assert.equal(result.comparableSeriesCount, 0);
  assert.ok(result.issues.some(issue => /Unit conflicts/.test(issue.label)));
});


test("provides value-free record diagnostics for rejected, duplicate and conflicting records", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,source_reference,permitted_uses,scope,method,sample_size",
    "Meridian,views,12345,views,2026-11-02,DO_NOT_EXPORT_REF,internal_analysis,account_total,platform_export,100",
    "Meridian,views,12345,views,2026-11-02,DO_NOT_EXPORT_REF,internal_analysis,account_total,platform_export,100",
    "Meridian,likes,not-a-number,likes,2026-11-09,DO_NOT_EXPORT_REF,internal_analysis,account_total,platform_export,100",
    "Meridian,comments,5,comments,2026-11-02,DO_NOT_EXPORT_REF,internal_analysis,account_total,platform_export,100",
    "Meridian,comments,7,comments,2026-11-02,DO_NOT_EXPORT_REF,internal_analysis,account_total,platform_export,100"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const byRecord = new Map(result.rowDiagnostics.map(entry => [entry.recordNumber, entry]));

  assert.equal(byRecord.get(3).status, "duplicate");
  assert.equal(byRecord.get(4).status, "rejected");
  assert.equal(byRecord.get(5).status, "conflicting_duplicate");
  assert.equal(byRecord.get(6).status, "conflicting_duplicate");
  assert.equal(result.rejectedRows, 3);
  assert.equal(result.conflictingDuplicateRows, 2);
  assert.ok(byRecord.get(4).issues.some(issue => issue.code === "VALUE_NOT_NUMERIC"));
  assert.ok(byRecord.get(5).issues.some(issue => issue.code === "CONFLICTING_DUPLICATE"));
});

test("flags accepted observations with missing provenance metadata without rejecting them", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date",
    "Meridian,views,10,views,2026-11-02"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const record = result.rowDiagnostics[0];

  assert.equal(result.acceptedRows, 1);
  assert.equal(record.status, "accepted_with_warnings");
  assert.ok(record.issues.some(issue => issue.code === "SOURCE_REFERENCE_MISSING"));
  assert.ok(record.issues.some(issue => issue.code === "PERMITTED_USE_MISSING"));
  assert.ok(record.issues.some(issue => issue.code === "DATA_SCOPE_MISSING"));
});

test("exports row numbers and recommended fixes without original CSV values", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,source_reference,permitted_uses,scope,method",
    "PrivateBrand,views,987654,views,2026-11-02,PRIVATE_SOURCE_TOKEN,internal_analysis,account_total,platform_export",
    "PrivateBrand,views,not-a-number,views,2026-11-09,PRIVATE_SOURCE_TOKEN,internal_analysis,account_total,platform_export"
  ].join("\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const csv = formatEvidenceDiagnosticsCsv(result);

  assert.match(csv, /record_number/);
  assert.match(csv, /VALUE_NOT_NUMERIC/);
  assert.match(csv, /Use a numeric value/);
  assert.doesNotMatch(csv, /PrivateBrand|987654|PRIVATE_SOURCE_TOKEN/);
});


test("reclassifies earlier exact duplicates when a later value conflict invalidates the observation group", () => {
  const parsed = parseEvidenceCsv([
    "entity,metric,value,unit,date,scope,method",
    "Meridian,views,10,views,2026-11-02,total,export",
    "Meridian,views,10,views,2026-11-02,total,export",
    "Meridian,views,12,views,2026-11-02,total,export"
  ].join("\\n"));
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const statuses = new Map(result.rowDiagnostics.map(entry => [entry.recordNumber, entry.status]));

  assert.equal(statuses.get(2), "conflicting_duplicate");
  assert.equal(statuses.get(3), "conflicting_duplicate");
  assert.equal(statuses.get(4), "conflicting_duplicate");
  assert.equal(result.duplicateRows, 0);
  assert.equal(result.rejectedRows, 3);
  assert.equal(result.conflictingDuplicateRows, 3);
});


test("builds an integrity-checked analyst handoff with accepted aggregate rows and explicit delivery blockers", async () => {
  const parsed = parseEvidenceCsv(standardCsv);
  const result = assessEvidenceCsv(parsed, suggestEvidenceMapping(parsed));
  const pack = await createEvidenceReviewPack(
    result,
    { decisionQuestion: "Which weekly content format should we test next?" },
    webcrypto
  );
  const { integrity, ...body } = pack;
  const expectedDigest = Array.from(
    new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))),
    byte => byte.toString(16).padStart(2, "0")
  ).join("");

  assert.equal(pack.schema_version, "sil.evidence-review-pack/1.0");
  assert.equal(pack.workflow_status, "awaiting_analyst_review");
  assert.equal(pack.decision.question, "Which weekly content format should we test next?");
  assert.equal(pack.normalized_aggregate_observations.length, 2);
  assert.equal(pack.assessment.accepted_unique_observations, 2);
  assert.equal(pack.delivery_gate.analyst_review, "required");
  assert.equal(pack.delivery_gate.client_delivery, "blocked_pending_analyst_review");
  assert.equal(integrity.algorithm, "SHA-256");
  assert.equal(integrity.digest, expectedDigest);
  assert.match(JSON.stringify(pack), /export-001/);
  assert.doesNotMatch(JSON.stringify(pack), /not-a-number/);
  assert.doesNotMatch(JSON.stringify(pack), /PRIVATE_SOURCE_TOKEN/);
});

test("rejects analyst handoff generation when no completed assessment is supplied", async () => {
  await assert.rejects(
    createEvidenceReviewPack({ acceptedRows: 1 }, {}, webcrypto),
    /Run the evidence check/
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateMonitoringAssignment, latestMonitoringAlertState } from "../../../src/monitoring-engine.js";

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
  assert.match(agency, /report\.report_id,alert\.entityType,alert\.entityKey,alert\.platform,alert\.metricKey/);
  assert.match(agency, /alert\.latestPeriod\.start,alert\.latestPeriod\.end/);
  assert.match(agency, /audit_event_id:alertEventId/);
  assert.match(agency, /deterministicMonitoringEventId\(alertKey\)/);
  assert.match(agency, /action:"monitoring\.alert\.detected",target_type:"monitoring_alert"/);
  assert.match(agency, /if\(existing\.length\)continue/);
});


test("monitoring assignments are restricted to exact current-workspace membership", () => {
  const members = [
    { user_subject: "user-a", member_role: "workspace_admin" },
    { user_subject: "user-b", member_role: "analyst" }
  ];
  assert.deepEqual(validateMonitoringAssignment({ assignedSubject: "user-b" }, members), {
    assignedSubject: "user-b", assignedRole: "analyst"
  });
  assert.throws(() => validateMonitoringAssignment({ assignedSubject: "user-outside" }, members),
    /not a member of this workspace/);
  assert.throws(() => validateMonitoringAssignment({ assignedSubject: "" }, members),
    /Select a valid workspace analyst/);
});

test("monitoring alert state derives latest assignment, outcome and review status from append-only events", () => {
  const detection = { audit_event_id: "d1", target_type: "monitoring_alert", target_id: "alert-1",
    action: "monitoring.alert.detected", occurred_at: "2026-12-01T00:00:00Z", metadata: { alert: {} } };
  const olderAssignment = { target_type: "monitoring_alert", target_id: "alert-1",
    action: "monitoring.alert.assigned", occurred_at: "2026-12-02T00:00:00Z", metadata: { assigned_subject: "user-a" } };
  const newerAssignment = { target_type: "monitoring_alert", target_id: "alert-1",
    action: "monitoring.alert.assigned", occurred_at: "2026-12-03T00:00:00Z", metadata: { assigned_subject: "user-b" } };
  const review = { target_type: "monitoring_alert", target_id: "alert-1",
    action: "monitoring.alert.reviewed", occurred_at: "2026-12-04T00:00:00Z", metadata: { notes: "Reviewed with source context." } };
  const outcome = { target_type: "monitoring_alert", target_id: "alert-1",
    action: "monitoring.alert.outcome_recorded", occurred_at: "2026-12-05T00:00:00Z", metadata: { outcome: "achieved" } };
  const states = latestMonitoringAlertState([detection, olderAssignment, newerAssignment, review, outcome]);
  assert.equal(states.length, 1);
  assert.equal(states[0].status, "reviewed");
  assert.equal(states[0].assignmentEvent.metadata.assigned_subject, "user-b");
  assert.equal(states[0].outcomeEvent.metadata.outcome, "achieved");
  assert.equal(states[0].statusEvent.action, "monitoring.alert.reviewed");
});

test("Agency Desk exposes assignment and measurement feedback as workspace audit events", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /neon\.from\("workspace_members"\)\.select\("user_subject,member_role"\)/);
  assert.match(agency, /validateMonitoringAssignment\(/);
  assert.match(agency, /action:"monitoring\.alert\.assigned",target_type:"monitoring_alert"/);
  assert.match(agency, /action:"monitoring\.alert\.outcome_recorded",target_type:"monitoring_alert"/);
  assert.match(agency, /data-monitoring-form="assignment"/);
  assert.match(agency, /data-monitoring-form="outcome"/);
  assert.match(agency, /latestMonitoringAlertState\(state\.monitorEvents\)/);
});

test("staging scheduler cannot target production and writes only the isolated staging schema", async () => {
  const runner = await read("packages/sil-v1-intelligence-engine/scripts/monitoring-staging-runner.js");
  const agency = await read("src/agency.js");
  assert.match(runner, /const SCHEMA = "sil_monitoring_staging"/);
  assert.match(runner, /SIL_MONITORING_STAGING_MODE !== "true"/);
  assert.match(runner, /url\.hostname !== expectedHost/);
  assert.match(runner, /identity\.current_user !== RUNNER_SUBJECT/);
  assert.match(runner, /LIMIT \$4/);
  assert.match(runner, /ON CONFLICT \(audit_event_id\) DO NOTHING/);
  assert.match(runner, /live_collection_performed: false/);
  assert.match(agency, /alert\.entityType/);
  assert.match(agency, /alert\.entityKey/);
  assert.match(agency, /alert\.metricKey/);
});

test("scheduled runner validates cadence and makes run-summary inserts concurrency-idempotent", async () => {
  const runner = await read("packages/sil-v1-intelligence-engine/scripts/monitoring-staging-runner.js");
  assert.match(runner, /schedule\.cadence !== config\.cadence/);
  assert.match(runner, /runFingerprint = sha256/);
  assert.match(runner, /const runEventId = deterministicMonitoringEventId\(runFingerprint\)/);
  assert.match(runner, /ON CONFLICT \(audit_event_id\) DO NOTHING/);
  assert.match(runner, /returning audit_event_id/i);
});

test("standalone Vercel staging runner is a separate daily India-time schedule", async () => {
  const config = JSON.parse(await read("monitoring-runner/vercel.json"));
  const route = await read("monitoring-runner/api/monitoring-runner.js");
  const engine = await read("monitoring-runner/lib/monitoring-engine.js");
  const mainEngine = await read("src/monitoring-engine.js");
  assert.equal(engine, mainEngine);
  assert.equal(Object.keys(config.schedules || {}).length, 1);
  const schedule = config.schedules["sil-daily-monitoring"];
  assert.equal(schedule.schedule, "0 10 * * *");
  assert.equal(schedule.timezone, "Asia/Kolkata");
  assert.equal(schedule.function, "api/monitoring-runner");
  assert.match(route, /handleSchedule\(/);
  assert.match(route, /metadata\.executionId/);
  assert.match(route, /runStagingMonitoring\(/);
  assert.match(route, /metadata\.scheduledAt\.toISOString\(\)/);
});

test("Vercel runner project has no feed-ingestion route or production-data capability", async () => {
  const runner = await read("monitoring-runner/lib/runner.js");
  const route = await read("monitoring-runner/api/monitoring-runner.js");
  assert.match(runner, /const SCHEMA = "sil_monitoring_staging"/);
  assert.match(runner, /SIL_MONITORING_STAGING_MODE/);
  assert.match(runner, /SIL_STAGING_DB_HOST/);
  assert.match(runner, /sil_monitor_runner/);
  assert.match(runner, /live_collection_performed: false/);
  assert.doesNotMatch(runner, /feed_sources|feed_runs|runEnabledSources|collectSource/);
  assert.doesNotMatch(route, /INGEST_CRON_SECRET|FEED_DATABASE_URL|feed_sources/);
});

test("staging runner uses a private Vercel function target rather than a public cron route", async () => {
  const config = JSON.parse(await read("monitoring-runner/vercel.json"));
  const route = await read("monitoring-runner/api/monitoring-runner.js");
  const pkg = JSON.parse(await read("monitoring-runner/package.json"));
  assert.equal(config.functions["api/monitoring-runner.js"].experimentalTriggers[0].type, "schedule/v1beta");
  assert.equal(config.schedules["sil-daily-monitoring"].function, "api/monitoring-runner");
  assert.equal(config.schedules["sil-daily-monitoring"].path, undefined);
  assert.equal(pkg.dependencies["@vercel/schedules"], "^0.0.3");
  assert.match(route, /handleSchedule/);
  assert.match(route, /runStagingMonitoring/);
  assert.doesNotMatch(route, /CRON_SECRET|authorization|Bearer/);
});

test("both staging runner SQL projections include dataset_id for evaluator-level dataset verification", async () => {
  const [cliRunner, deployedRunner] = await Promise.all([
    read("packages/sil-v1-intelligence-engine/scripts/monitoring-staging-runner.js"),
    read("monitoring-runner/lib/runner.js")
  ]);
  assert.match(cliRunner, /SELECT dataset_id, entity_type, entity_key/);
  assert.match(deployedRunner, /SELECT dataset_id, entity_type, entity_key/);
});

test("Agency Desk staging handoff is explicit, authenticated and synthetic-only", async () => {
  const agency = await read("src/agency.js");
  const bridge = await read("monitoring-runner/lib/monitoring-bridge.js");
  assert.match(agency, /MONITORING_BRIDGE_URL = "https:\/\/sil-monitoring-staging-runner\.vercel\.app\/api\/monitoring-bridge"/);
  assert.match(agency, /monitorStagingBridgeForm/);
  assert.match(agency, /billingAuthHeaders/);
  assert.match(agency, /crypto\.randomUUID\(\)/);
  assert.match(agency, /synthetic staging observations only/);
  assert.match(bridge, /Accept-Profile": "sil"/);
  assert.match(bridge, /workspace_members/);
  assert.match(bridge, /ALLOWED_MEMBER_ROLES/);
  assert.match(bridge, /STAGING_DATASET_ID/);
  assert.match(bridge, /MAX_REQUESTS_PER_DAY = 10/);
  assert.match(bridge, /pg_advisory_xact_lock/);
  assert.doesNotMatch(bridge, /FEED_DATABASE_URL|production_dataset|raw_content/);
  assert.match(agency, /const MONITORING_BRIDGE_ENABLED = false/);
  assert.match(agency, /Bridge deployment pending/);
});

test("Agency Desk preserves staging bridge idempotency across a failed status fetch", async () => {
  const source = await read("src/agency.js");
  const reset = source.indexOf("delete form.dataset.idempotencyKey;");
  const refresh = source.indexOf("await fetchMonitoringBridgeRequest(data.request_id);");
  assert.ok(refresh >= 0 && reset > refresh, "clear the idempotency key only after status refresh succeeds");
});

test("Agency Desk enables the synthetic staging handoff only for workspace admins or analysts after bridge deployment", async () => {
  const source = await read("src/agency.js");
  assert.match(source, /const bridgeRoleAllowed=\["workspace_admin","analyst"\]/);
  assert.match(source, /const bridgeAvailable=MONITORING_BRIDGE_ENABLED&&bridgeRoleAllowed/);
  assert.match(source, /Only workspace administrators and analysts can submit staging requests/);
  assert.match(source, /bridgeAvailable\?"Send synthetic staging rule/);
  assert.match(source, /MONITORING_BRIDGE_ENABLED = false/);
});

test("Agency Desk supports multi-organization and multi-workspace navigation without stale cross-workspace renders", async () => {
  const [agency, preview, html, previewHtml, styles, previewStyles] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/agency.html"),
    read("agency-preview/agency.html"),
    read("src/agency-premium.css"),
    read("agency-preview/agency-premium.css")
  ]);

  assert.equal(agency, preview, "protected Agency Desk preview must match the source implementation");
  assert.equal(html, previewHtml, "Agency Desk HTML must stay in sync");
  assert.equal(styles, previewStyles, "Agency Desk presentation must stay in sync");
  assert.match(html, /id="agencyHero"/);
  assert.match(html, /id="organizationSwitcher"/);
  assert.match(html, /id="workspaceSwitcher"/);
  assert.match(html, /id="workspaceRoleChip"/);
  assert.match(agency, /\$\("agencyHero"\)\.hidden = name!=="auth";/);
  assert.match(agency, /async function loadOrganizationWorkspaces\(/);
  assert.match(agency, /async function switchOrganization\(/);
  assert.match(agency, /async function switchWorkspace\(/);
  assert.match(agency, /workspaceSelectionSequence/);
  assert.match(agency, /workspaceLoadSequence/);
  assert.match(agency, /if\(loadSequence!==workspaceLoadSequence\) return;/);
  assert.match(agency, /currentMemberRole=String\(members\.find/);
  assert.match(styles, /\.ag-workspace-pickers/);
  assert.match(styles, /\.ag-access-chip/);
});

test("Agency Desk presents the first report workflow before activity metrics and uses plain-language report actions", async () => {
  const [agency, workflow] = await Promise.all([
    read("src/agency.js"),
    read("src/client-workflow.js")
  ]);
  const overview = agency.slice(agency.indexOf("function renderOverview()"), agency.indexOf("function renderClients()"));
  const reports = agency.slice(agency.indexOf("function renderReports()"), agency.indexOf("function latestMonitoringAlertEvents()"));
  assert.ok(overview.indexOf("${onboardingHtml}") < overview.indexOf("ag-card-grid"),
    "the first-report checklist should be the first major dashboard content");
  assert.match(overview, /Your brief is saved\. Review the evidence, approve the current snapshot and generate its Evidence Passport/);
  assert.match(workflow, /title: "Approve and generate the report"/);
  assert.match(agency, /buildAgencyOnboardingProgress\(/);
  assert.match(agency, /reportEvents:state\.reportEvents/);
  assert.match(reports, /Review evidence/);
  assert.match(reports, /Generate client report/);
  assert.match(reports, /approve the current dataset snapshot/i);
});

test("workspace context changes never leave data from the previous workspace visible after a failed load", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /function renderWorkspaceLoadError\(\)/);
  assert.match(agency, /state\.clients=\[\]; state\.datasets=\[\]; state\.metrics=\[\]/);
  assert.match(agency, /state\.monitorEvents=\[\]; state\.monitorMembers=\[\]; state\.reportEvents=\[\]; state\.currentMemberRole=""/);
  assert.match(agency, /Nothing from another workspace will be shown here/);
  assert.match(agency, /data-action="retry-workspace-load"/);
  assert.match(agency, /if\(loadSequence===workspaceLoadSequence\) renderWorkspaceLoadError\(\)/);
  assert.match(agency, /selectionSequence===workspaceSelectionSequence&&state\.organization\?\.org_id===requestedOrgId/);
});

test("workspace membership is not presented as verified until a matching membership row is loaded", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /roleLabels\[state\.currentMemberRole\]\|\|"Access not verified"/);
  assert.match(agency, /const bridgeAvailable=MONITORING_BRIDGE_ENABLED&&bridgeRoleAllowed/);
  assert.match(agency, /MONITORING_BRIDGE_ENABLED = false/);
});

test("monitoring and exports describe deferred automation and row caps accurately", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /Schedule saved · automation pending/);
  assert.match(agency, /Automatic background execution is not enabled yet/);
  assert.match(agency, /Export up to 500 latest rows/);
});

test("long-running report and monitoring actions remain bound to their initiating workspace", async () => {
  const [agency, preview, workflow] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/client-workflow.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /function captureWorkspaceContext\(\)/);
  assert.match(agency, /function assertWorkspaceContext\(context\)/);
  assert.match(agency, /assertWorkspaceContextMatches\(context,captureWorkspaceContext\(\)\)/);
  assert.match(workflow, /This action was interrupted because the active workspace changed/);
  assert.match(workflow, /export function assertWorkspaceContextMatches\(expected, current\)/);
  assert.match(agency, /async function openClientWorkflow\(reportId\)[\s\S]*?assertWorkspaceContext\(context\)[\s\S]*?renderClientWorkflow/);
  assert.match(agency, /async function recordAnalystReview\(form\)[\s\S]*?assertWorkspaceContext\(context\)[\s\S]*?action:"report\.analyst\.reviewed"/);
  assert.match(agency, /async function generateReport\(reportId\)[\s\S]*?runApprovedReportDelivery\([\s\S]*?persistPassport:[\s\S]*?persistReportVersion\(reportRecord,passport,rows,truncated,workspaceContext\)/);
  assert.match(agency, /async function persistReportVersion\([\s\S]*?neon\.rpc\("append_report_passport_version"/);
  assert.match(agency, /p_org_id:context\.orgId[\s\S]*?p_workspace_id:context\.workspaceId[\s\S]*?p_report_id:report\.report_id[\s\S]*?p_passport:passport/);
  assert.match(agency, /async function viewReportHistory\(reportId\)[\s\S]*?\.eq\("org_id",context\.orgId\)\.eq\("workspace_id",context\.workspaceId\)/);
  assert.match(agency, /async function runMonitoringRule\(reportId\)[\s\S]*?assertWorkspaceContext\(context\)[\s\S]*?monitoring\.run\.completed/);
  assert.match(agency, /async function recordMonitoringAssignment\(form\)[\s\S]*?assertWorkspaceContext\(context\)[\s\S]*?action:"monitoring\.alert\.assigned"/);
  assert.match(agency, /async function submitMonitoringBridgeRule\(form\)[\s\S]*?assertWorkspaceContext\(context\)[\s\S]*?MONITORING_BRIDGE_URL/);
});

test("organization switching clears prior workspace choices before loading the new organization", async () => {
  const agency = await read("src/agency.js");
  const start = agency.indexOf("async function switchOrganization(");
  const end = agency.indexOf("\nasync function switchWorkspace(", start);
  const block = agency.slice(start, end);
  assert.match(block, /state\.workspaces=\[\]/);
  assert.match(block, /state\.workspace=null/);
  assert.match(block, /workspaceSelectionSequence\+\+; workspaceLoadSequence\+\+/);
  assert.match(block, /await loadOrganizationWorkspaces\(null\)/);
});

test("workspace and organization labels update immediately while their data is loading", async () => {
  const agency = await read("src/agency.js");
  const orgStart = agency.indexOf("async function switchOrganization(");
  const orgEnd = agency.indexOf("\nasync function switchWorkspace(", orgStart);
  const orgSwitch = agency.slice(orgStart, orgEnd);
  const workspaceStart = orgEnd;
  const workspaceEnd = agency.indexOf("\nfunction renderWorkspaceLoadError(", workspaceStart);
  const workspaceSwitch = agency.slice(workspaceStart, workspaceEnd);
  assert.match(orgSwitch, /syncWorkspaceSelectors\(\); syncWorkspaceIdentity\(\);/);
  assert.match(workspaceSwitch, /syncWorkspaceSelectors\(\); syncWorkspaceIdentity\(\);/);
  assert.match(agency, /state\.workspace=workspaces\.find\(item=>item\.workspace_id===preferredWorkspaceId\)\|\|workspaces\[0\];\s*state\.monitoringBridgeRequest=null;\s*syncWorkspaceSelectors\(\); syncWorkspaceIdentity\(\);/);
});


test("all protected Agency Desk JavaScript helpers remain byte-for-byte aligned with source", async () => {
  const pairs = [
    ["src/agency.js", "agency-preview/agency.js"],
    ["src/client-workflow.js", "agency-preview/client-workflow.js"],
    ["src/csv-preflight.js", "agency-preview/csv-preflight.js"],
    ["src/report-insights.js", "agency-preview/report-insights.js"],
    ["src/monitoring-engine.js", "agency-preview/monitoring-engine.js"],
    ["src/report-version-lock.js", "agency-preview/report-version-lock.js"]
  ];
  const contents = await Promise.all(pairs.flatMap(pair => pair.map(read)));
  for (let index = 0; index < pairs.length; index += 1) {
    assert.equal(
      contents[index * 2],
      contents[index * 2 + 1],
      pairs[index][1] + " must match " + pairs[index][0]
    );
  }
});

test("customer report review and passport reads are scoped to the active tenant and report", async () => {
  const agency = await read("src/agency.js");
  const loadStart = agency.indexOf("async function loadWorkspaceData()");
  const loadEnd = agency.indexOf("\nfunction syncWorkspaceSelectors()", loadStart);
  const load = agency.slice(loadStart, loadEnd);
  assert.match(load, /neon\.from\("audit_events"\)[\s\S]*?\.eq\("org_id",state\.organization\.org_id\)\.eq\("workspace_id",state\.workspace\.workspace_id\)/);
  assert.match(load, /\.eq\("target_type","saved_report"\)/);
  assert.match(load, /\.in\("target_id",reports\.filter\(report=>report\.report_config\?\.schema !== "sil\/monitoring-rule\/v1"\)/);
  assert.match(load, /\.in\("action",\["report\.analyst\.reviewed","report\.passport\.generated"\]\)/);

  const reviewStart = agency.indexOf("async function recordAnalystReview(");
  const reviewEnd = agency.indexOf("\nasync function ", reviewStart + 10);
  const review = agency.slice(reviewStart, reviewEnd);
  assert.match(review, /org_id:context\.orgId,workspace_id:context\.workspaceId/);
  assert.match(review, /action:"report\.analyst\.reviewed",target_type:"saved_report",target_id:reportId/);

  const generationStart = agency.indexOf("async function generateReport(");
  const generationEnd = agency.indexOf("\nasync function persistReportVersion(", generationStart);
  const generation = agency.slice(generationStart, generationEnd);
  assert.match(generation, /loadReviewEvents:[\s\S]*?\.eq\("org_id",workspaceContext\.orgId\)\.eq\("workspace_id",workspaceContext\.workspaceId\)/);
  assert.match(generation, /\.eq\("target_type","saved_report"\)\.eq\("target_id",targetReportId\)/);
  assert.match(generation, /\.eq\("action","report\.analyst\.reviewed"\)/);
});

test("client report download fails closed when private Evidence Passport history cannot persist", async () => {
  const [agency, preview, workflow] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/client-workflow.js")
  ]);
  assert.equal(agency, preview);
  const start = agency.indexOf("async function generateReport(");
  const end = agency.indexOf("\nasync function persistReportVersion(", start);
  const generate = agency.slice(start, end);
  assert.match(generate, /persistPassport:[\s\S]*?persistReportVersion\(/);
  assert.match(generate, /deliverArtifact:[\s\S]*?downloadFile\(/);
  assert.match(workflow, /catch \(error\)[\s\S]*?Report generation was stopped because its Evidence Passport could not be saved[\s\S]*?No report was downloaded/);
  assert.ok(workflow.indexOf("await persistPassport") < workflow.indexOf("await deliverArtifact"),
    "the Evidence Passport history must persist before the report can be downloaded");
  assert.doesNotMatch(workflow, /historySaved|Report downloaded, but its private version-history entry could not be saved/);
});

test("persisted Evidence Passports preserve the review event and snapshot digest used for approval", async () => {
  const agency = await read("src/agency.js");
  const start = agency.indexOf("async function persistReportVersion(");
  const end = agency.indexOf("\nasync function ", start + 10);
  const persist = agency.slice(start, end);
  assert.match(persist, /p_passport:passport/);
  assert.match(persist, /metadata\.previous_chain_sha256/);
  assert.match(persist, /metadata\.research_dossier_sha256/);
  assert.match(persist, /metadata\.chain_hash_canonicalization/);
  assert.match(persist, /version_lock_strategy:metadata\.version_lock_strategy/);
  assert.doesNotMatch(persist, /neon\.from\("audit_events"\)\.insert/);
});

test("report and monitoring workflows use a tenant-scoped bounded row loader", async () => {
  const agency = await read("src/agency.js");
  const declaration = agency.indexOf("async function fetchReportRows(");
  assert.ok(declaration >= 0, "fetchReportRows must be implemented in the Agency Desk module");
  assert.ok(declaration < agency.indexOf("async function runMonitoringRule("),
    "the shared row loader must be declared before its consumers");
  const start = declaration;
  const end = agency.indexOf("\nfunction slugify(", start);
  const loader = agency.slice(start, end);
  assert.match(loader, /state\.datasets\.find\([\s\S]*?item\.org_id[\s\S]*?item\.workspace_id/);
  assert.match(loader, /\.eq\("org_id",context\.orgId\)[\s\S]*?\.eq\("workspace_id",context\.workspaceId\)[\s\S]*?\.eq\("dataset_id",dataset\.dataset_id\)/);
  assert.match(loader, /\.order\("period_start",\{ascending:true\}\)[\s\S]*?\.order\("record_id",\{ascending:true\}\)/);
  assert.match(loader, /\.select\(REPORT_RECORD_SELECT\)/);
  assert.match(agency, /const REPORT_RECORD_SELECT = \[[\s\S]*?record_id[\s\S]*?record_fingerprint[\s\S]*?rights_status[\s\S]*?permitted_uses[\s\S]*?expires_at[\s\S]*?dimensions[\s\S]*?join/);
  assert.doesNotMatch(loader, /\.select\("\*"\)/, "report reads must select only required aggregate and provenance fields");
  assert.match(loader, /\.limit\(limit\+1\)/);
  assert.match(loader, /const truncated=fetched\.length>limit/);
  assert.match(loader, /assertWorkspaceContext\(context\);[\s\S]*?const fetched=await query[\s\S]*?assertWorkspaceContext\(context\)/);

  const usages = [...agency.matchAll(/fetchReportRows\(/g)].map(match =>
    agency.slice(match.index, agency.indexOf(")", match.index) + 1)
  );
  assert.equal(usages.length, 5, "one declaration and four workflow call sites are expected");
  for (const usage of usages.slice(1)) {
    assert.match(usage, /,context\)/, "every workflow must pass its captured tenant context");
  }
});

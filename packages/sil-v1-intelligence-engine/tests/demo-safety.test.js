import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("the public product demo is client-side only and cannot write workspace data", async () => {
  const [html, script, data] = await Promise.all([
    read("src/demo.html"),
    read("src/demo.js"),
    read("src/demo-data.js")
  ]);
  assert.match(html, /FICTIONAL SAMPLE DATA/);
  assert.match(html, /No account, upload or database write is created/);
  assert.match(script, /from "\.\/demo-data\.js"/);
  assert.match(data, /data_scope: "synthetic_demo_only"/);
  assert.match(data, /SYNTHETIC-DEMO-NOT-REAL/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.doesNotMatch(script, /neon\.from|neon\.auth|\.insert\s*\(/i);
});

test("the isolated preview demo is an exact copy of the tested source assets", async () => {
  const paths = ["demo.html", "demo.css", "demo.js", "demo-data.js"];
  for (const path of paths) {
    const [source, preview] = await Promise.all([
      read("src/" + path),
      read("agency-preview/" + path)
    ]);
    assert.equal(preview, source, path + " must stay in sync with the isolated preview");
  }
});

test("the marketing homepage routes visitors into the no-sign-up demo and Agency Desk", async () => {
  const [agency, agencyPreview, homepage, homepagePreview] = await Promise.all([
    read("src/agency.html"),
    read("agency-preview/agency.html"),
    read("src/index.html"),
    read("agency-preview/index.html")
  ]);
  assert.match(agency, /href="\/demo\.html"/);
  assert.equal(agencyPreview, agency);
  assert.equal(homepagePreview, homepage);
  assert.match(homepage, /href="\/agency\.html"/);
  assert.match(homepage, /href="\/demo\.html"/);
  assert.match(homepage, /href="\/workspace\.html"/);
  assert.match(homepage, /href="\/csv-preflight\.html"/);
  assert.match(homepage, /href="\/demo-report\.html"/);
  assert.match(homepage, /href="\/growth-workspace\.html"/);
  assert.match(homepage, /Know what to change/);
  assert.match(homepage, /Try the Growth Decision Workspace/);
  assert.match(homepage, /href="\/verify\.html"/);
  assert.match(homepage, /id="first-session"/);
  assert.match(homepage, /Run the CSV readiness audit/);
  assert.match(homepage, /Inspect the sample report/);
  assert.match(homepage, /Explore the evidence/);
  assert.match(homepage, /Keep the data boundary clear/);
  assert.match(homepage, /first-session\.css/);
});


test("the first-visit journey guides visitors through the fictional demo before workspace creation", async () => {
  const [homepage, demo, demoScript, report] = await Promise.all([
    read("src/index.html"),
    read("src/demo.html"),
    read("src/demo.js"),
    read("src/demo-report.html")
  ]);
  assert.ok(homepage.includes('href="/demo.html">Explore the interactive demo'));
  assert.ok(homepage.includes("NO SIGN-UP REQUIRED"));
  assert.ok(homepage.includes('href="/agency.html">request beta workspace access'));
  assert.ok(demo.includes('id="demoStartTour"'));
  assert.ok(demo.includes("Fictional sample only. Nothing is uploaded, saved to an account or approved"));
  assert.ok(demoScript.includes('$("demoStartTour").addEventListener("click", startTour);'));
  assert.ok(demo.includes('href="/demo-report.html"'));
  assert.ok(report.includes('href="/demo.html">Interactive demo'));
  assert.ok(report.includes('id="nextStepTitle"'));
});

test("the first-visit source and preview files stay byte-identical", async () => {
  const paths = ["index.html", "demo.html", "demo.js", "demo-report.html", "experience-overhaul.css", "first-session.css", "workspace.html", "app.js", "research-onboarding.css", "growth-workspace.html", "growth-workspace.css", "growth-workspace.js"];
  for (const path of paths) {
    const [source, preview] = await Promise.all([
      read("src/" + path),
      read("agency-preview/" + path)
    ]);
    assert.equal(preview, source, path + " must stay in sync with the isolated preview");
  }
});

test("the Research Workspace guides users into evidence review without inventing unavailable data", async () => {
  const [app, appPreview, workspace, workspacePreview, styles, stylesPreview] = await Promise.all([
    read("src/app.js"),
    read("agency-preview/app.js"),
    read("src/workspace.html"),
    read("agency-preview/workspace.html"),
    read("src/research-onboarding.css"),
    read("agency-preview/research-onboarding.css")
  ]);
  assert.equal(appPreview, app);
  assert.equal(workspacePreview, workspace);
  assert.equal(stylesPreview, styles);
  assert.match(app, /A useful next step/);
  assert.match(app, /Historical snapshot not loaded/);
  assert.match(app, /Decision Brief not loaded/);
  assert.match(app, /local watch rule/);
  assert.match(workspace, /research-onboarding\.css/);
});


test("the Growth Decision Workspace is a browser-local decision workflow with explicit boundaries", async () => {
  const [html, script, styles] = await Promise.all([
    read("src/growth-workspace.html"),
    read("src/growth-workspace.js"),
    read("src/growth-workspace.css")
  ]);
  assert.match(html, /LOCAL PILOT TOOL/);
  assert.match(html, /not connected to your SIL account, customer database, analytics platforms or live collectors/);
  assert.match(html, /Define the goal/);
  assert.match(html, /Record the evidence/);
  assert.match(html, /Plan the next action/);
  assert.match(html, /Measure the outcome/);
  assert.match(script, /sil\/growth-decision-plan\/0\.1/);
  assert.match(script, /localStorage\.setItem/);
  assert.match(script, /Descriptive change/);
  assert.match(html, /does not, by itself, prove that the action caused the change/);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB)\b/i);
  assert.doesNotMatch(script, /neon\.from|neon\.auth|\.insert\s*\(/i);
  assert.match(styles, /@media\(max-width:620px\)/);
});


test("the authenticated Growth Decision workflow is tenant-scoped and snapshot-bound", async () => {
  const [agency, agencyPreview, workflow, workflowPreview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/client-workflow.js"),
    read("agency-preview/client-workflow.js")
  ]);
  assert.equal(agencyPreview, agency);
  assert.equal(workflowPreview, workflow);
  assert.ok(agency.includes("report.growth.plan_saved"));
  assert.match(agency, /dataset_snapshot_sha256:snapshotHash/);
  assert.match(agency, /currentSnapshotHash/);
  assert.ok(agency.includes("growth_plan_event_id:linkedPlanEvent.audit_event_id"));
  assert.match(agency, /Only a workspace admin or analyst can save a growth plan/);
  assert.match(agency, /Only a workspace admin or analyst can record a linked growth outcome/);
  assert.ok(workflow.includes("sil/growth-plan/v1"));
  assert.match(workflow, /assessGrowthOutcome/);
  assert.match(agency, /does not establish that the report or action caused the change/);
});


test("authenticated report workflow initializes outcome history before building its form", async () => {
  const [agency, agencyPreview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agencyPreview, agency);
  const historyDeclaration = agency.indexOf("  const outcomeHistory=outcomeEvents.map(event=>{");
  const formDeclaration = agency.indexOf("  const outcomeFormHtml=");
  assert.ok(historyDeclaration >= 0, "outcome history declaration must exist");
  assert.ok(formDeclaration >= 0, "outcome form declaration must exist");
  assert.ok(historyDeclaration < formDeclaration, "outcome history must be initialized before the outcome form reads it");
});

test("growth-plan submit button renders the role-based disabled attribute as an expression", async () => {
  const agency = await read("src/agency.js");
  assert.ok(
    agency.includes("type=\\\"submit\\\" \" +\n    (canManageGrowthPlan ? \"\" : \"disabled\") + \">Save growth plan"),
    "the role gate must concatenate a real disabled attribute"
  );
  assert.ok(
    !agency.includes("type=\\\"submit\\\" \\\"+(canManageGrowthPlan"),
    "the role gate must not be emitted as literal text"
  );
});


test("the Research Workspace iterates DOM collections with querySelectorAll", async () => {
  const [app, appPreview] = await Promise.all([
    read("src/app.js"),
    read("agency-preview/app.js")
  ]);
  assert.equal(appPreview, app);
  assert.match(app, /const candidates=\$\$\("#pageContent/);
  assert.match(app, /\$\$\("\.nav-item"\)\.forEach/);
  assert.ok(!app.split("\n").some(line => line.trimStart().startsWith('$(".nav-item")')), "single-element querySelector must not be used to iterate nav items");
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("public demo preview is a self-contained, read-only sample experience", async () => {
  const [index, demo, script, data, css, names, evidenceCheck] = await Promise.all([
    read("demo-preview/index.html"),
    read("demo-preview/demo.html"),
    read("demo-preview/demo.js"),
    read("demo-preview/demo-data.js"),
    read("demo-preview/demo.css"),
    readdir(new URL("demo-preview/", root)),
    read("demo-preview/instant-evidence-check.mjs")
  ]);
  assert.equal(index, demo, "the root route must open the demo directly");
  assert.match(index, /FICTIONAL SAMPLE DATA/);
  assert.match(index, /No account, upload or database write is created/);
  assert.match(index, /href="\/demo.css"/);
  assert.match(index, /src="\/demo.js"/);
  assert.doesNotMatch(index, /\/agency\.html|authForm|otpForm/i);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.doesNotMatch(evidenceCheck, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.match(evidenceCheck, /formatEvidenceDiagnosticsCsv/);
  assert.match(evidenceCheck, /createEvidenceReviewPack/);
  assert.match(index, /id="evidenceDecisionQuestion"/);
  assert.match(index, /id="exportEvidencePack"/);
  assert.doesNotMatch(script, /neon\.from|neon\.auth|\.insert\s*\(/i);
  assert.match(data, /data_scope: "synthetic_demo_only"/);
  assert.match(data, /SYNTHETIC-DEMO-NOT-REAL/);
  assert.ok(css.includes(".demo-shell"));
  assert.deepEqual(names.sort(), ["README.md", "demo-analytics.js", "demo.css", "demo.html", "demo.js", "demo-data.js", "index.html", "instant-evidence-check.mjs"].sort());
  const clientCards = [...index.matchAll(/<article class="client-card">([\s\S]*?)<\/article>/g)];
  assert.equal(clientCards.length, 3, "all three sample client cards must be present");
  for (const [indexInList, card] of clientCards.entries()) {
    assert.equal((card[1].match(/<div\b/g) || []).length, (card[1].match(/<\/div>/g) || []).length,
      `client card ${indexInList + 1} must have balanced div elements`);
  }
  assert.match(index, /Across 3 industries/);
  assert.match(index, /id="reviewGateDetails" hidden/);
  assert.match(index, /aria-controls="reviewGateDetails"/);
  assert.match(index, /Delivery gate: blocked/);
  assert.match(index, /synthetic_demo_only/);
  assert.match(index, /No approval, client record or audit event is written/);
  assert.match(script, /const panel = \$\("reviewGateDetails"\)/);
  assert.match(script, /setAttribute\("aria-expanded", String\(open\)\)/);
  assert.match(index, /id="comparisonMetric"/);
  assert.match(index, /id="comparisonRows"/);
  assert.match(index, /id="exportComparison"/);
  assert.match(index, /id="decisionBriefForm"/);
  assert.match(index, /id="decisionBriefOutput" hidden/);
  assert.match(index, /id="downloadDecisionBrief"/);
  assert.match(index, /id="copyDecisionBrief"/);
  assert.match(script, /formatDecisionBriefMarkdown\(latestDecisionBrief\)/);
  assert.match(script, /downloadDecisionBrief.*addEventListener\("click"/s);
  assert.match(script, /copyDecisionBrief.*addEventListener\("click"/s);
  assert.match(index, /Generate evidence brief/);
  assert.match(script, /buildDecisionBrief\(/);
  assert.match(script, /decisionBriefForm.*addEventListener\("submit"/s);
  assert.match(script, /serializeComparisonCsv\(metricKey\)/);
  assert.match(script, /exportComparison.*addEventListener\("click"/s);
  assert.match(index, /id="view-signals"/);
  assert.match(index, /id="watchRuleForm"/);
  assert.match(index, /id="watchThreshold"/);
  assert.match(index, /id="watchResultRows"/);
  assert.match(index, /id="watchAlertQueue"/);
  assert.match(index, /id="exportWatchCsv"/);
  assert.match(script, /buildSignalWatch\(/);
  assert.match(script, /serializeSignalWatchCsv\(/);
  assert.match(script, /watchRuleForm.*addEventListener\("submit"/s);
  assert.match(script, /data-watch-review/);
  assert.match(index, /synthetic_demo_only/);
  assert.match(index, /does not poll social platforms or run in the background/);
  assert.match(index, /Review status exists only in this page session/);
  assert.match(index, /id="overviewBars"/);
  assert.match(index, /id="overviewChange"/);
  assert.match(script, /function renderOverviewSignal\(\)/);
  assert.match(script, /overviewBars.*innerHTML/s);
  const analytics = await read("demo-preview/demo-analytics.js");
  assert.doesNotMatch(analytics, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.match(script, /buildComparison\(metricKey\)/);
  assert.match(script, /comparisonMetric.*addEventListener\("change"/s);
  const links = [...index.matchAll(/href=["']([^"']+)["']/g)].map(match => match[1]);
  assert.ok(links.every(link => link.startsWith("/") || link.startsWith("#") || link.startsWith("https://github.com/Prakash-codeMaker/social-intelligence-lab")),
    "public demo links must be local assets or the repository source");
});

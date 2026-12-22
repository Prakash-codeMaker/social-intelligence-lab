import { sampleRows, sampleEntities, serializeSampleCsv } from "./demo-data.js";
import { buildComparison, buildDecisionBrief, formatDecisionBriefMarkdown, serializeComparisonCsv, buildSignalWatch, serializeSignalWatchCsv } from "./demo-analytics.js";
const $ = (id) => document.getElementById(id);
const titles = {
  overview: ["Make better decisions<br><em>with evidence.</em>", "Bring client data, competitor context and business outcomes into one clear workflow."],
  clients: ["Keep every client<br><em>in context.</em>", "Separate client relationships, datasets and reporting history without losing the bigger picture."],
  data: ["Turn messy exports<br><em>into usable evidence.</em>", "Validate the structure, preserve the source context and understand what is missing before analysis."],
  signals: ["Watch the signals<br><em>worth investigating.</em>", "Run transparent threshold rules against normalized observations and review candidate movements before acting."],
  reports: ["Make the evidence<br><em>ready for a decision.</em>", "Define the business question, inspect comparable observations and review the exact snapshot before delivery."]
};
const tour = [
  { view: "overview", title: "Start with the business question", copy: "The overview tells your team what exists, what changed and which step will move the work forward." },
  { view: "clients", title: "Keep client work separated", copy: "Each client has its own context, so reports and evidence can be traced to the right engagement." },
  { view: "data", title: "Prepare evidence before analysis", copy: "CSV preflight checks structure, dates, units and duplicates before a record is imported." },
  { view: "reports", title: "Review before client delivery", copy: "The approval process is tied to the exact report and evidence snapshot. If the data changes, approval becomes stale." }
];
let currentTourStep = 0;
let tourOpen = false;
let toastTimer;
let latestDecisionBrief = null;
let latestSignalWatch = null;
let reviewedSignalEntities = new Set();


function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}
function showToast(message) {
  const toast = $("demoToast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3400);
}
function setView(view) {
  if (!titles[view]) return;
  document.querySelectorAll(".view-panel").forEach(panel => {
    const active = panel.id === "view-" + view;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  });
  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
    button.setAttribute("aria-current", button.dataset.view === view ? "page" : "false");
  });
  $("crumbLabel").textContent = view === "data" ? "Data Studio" : view.charAt(0).toUpperCase() + view.slice(1);
  $("viewTitle").innerHTML = titles[view][0];
  $("viewSubtitle").textContent = titles[view][1];
  if (tourOpen) renderTour();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function renderSampleRows() {
  const body = $("sampleRows");
  body.innerHTML = sampleRows.slice(0, 9).map(row =>
    '<tr><td>' + escapeHtml(row.platform.charAt(0).toUpperCase() + row.platform.slice(1)) + '</td><td><b>' + escapeHtml(row.entity_name) + '</b></td><td>' + escapeHtml(row.metric_key.replaceAll("_", " ")) + '</td><td>' + Number(row.metric_value).toLocaleString("en-IN") + ' ' + escapeHtml(row.metric_unit) + '</td><td>' + escapeHtml(row.period_start) + ' – ' + escapeHtml(row.period_end) + '</td><td><span class="scope-pill">Synthetic demo</span></td><td>Fictional sample</td></tr>'
  ).join("");
}
function renderOverviewSignal() {
  const comparison = buildComparison("post_views");
  const primary = comparison.series[0];
  const values = [primary.baselineValue, primary.latestValue];
  $("overviewBaseline").textContent = values[0].toLocaleString("en-IN");
  $("overviewLatest").textContent = values[1].toLocaleString("en-IN");
  $("overviewChange").textContent = primary.changePercent === null
    ? "—"
    : (primary.changePercent > 0 ? "+" : "") + primary.changePercent.toFixed(1) + "%";
  const maxValue = Math.max(...values, 1);
  $("overviewBars").innerHTML = values.map((value, index) => {
    const height = Math.max(8, Math.round((value / maxValue) * 84));
    const label = index === 0 ? "02–08 Nov" : "09–15 Nov";
    return '<div><i style="height:' + height + '%"></i><small>' + label + '</small></div>';
  }).join("");
  $("overviewBars").setAttribute(
    "aria-label",
    "Fictional Instagram post views: " + values[0].toLocaleString("en-IN") + " in the first week and " + values[1].toLocaleString("en-IN") + " in the second week."
  );
}

function renderActionPlan(result) {
  let panel = $("decisionActionPlan");
  if (!panel) {
    panel = document.createElement("section");
    panel.id = "decisionActionPlan";
    panel.setAttribute("aria-labelledby", "decisionActionPlanTitle");
    panel.style.cssText = "margin-top:20px;padding:20px;border:1px solid #d9dfd2;border-radius:14px;background:#f7f8f3";
    panel.innerHTML = '<div style="margin-bottom:14px"><span class="answer-label">TURN INSIGHT INTO WORK</span><h4 id="decisionActionPlanTitle" style="margin:6px 0">Create a validation task</h4><p style="margin:0;color:#626b60">Convert the suggested next step into an owned task. This public demo keeps it in your browser and does not create a client record.</p></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px"><label style="display:grid;gap:6px;font-size:13px">Task owner<select id="decisionActionOwner" style="padding:10px;border:1px solid #cbd2c5;border-radius:8px;background:white"><option>Agency analyst</option><option>Client lead</option><option>Data owner</option></select></label><label style="display:grid;gap:6px;font-size:13px">Target date<input id="decisionActionDue" type="date" style="padding:10px;border:1px solid #cbd2c5;border-radius:8px;background:white"></label></div><label style="display:grid;gap:6px;margin-top:12px;font-size:13px">Validation task<textarea id="decisionActionTask" rows="3" style="padding:10px;border:1px solid #cbd2c5;border-radius:8px;background:white;font:inherit;resize:vertical"></textarea></label><div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px"><button class="secondary-button" id="downloadDecisionAction" type="button">Export action plan (.md) ↓</button><span id="decisionActionStatus" role="status" aria-live="polite" style="font-size:12px;color:#586253"></span></div>';
    $("decisionBriefOutput").appendChild(panel);
    $("downloadDecisionAction").addEventListener("click", () => {
      if (!latestDecisionBrief) return;
      const owner = $("decisionActionOwner").value;
      const due = $("decisionActionDue").value || "Not scheduled";
      const task = $("decisionActionTask").value.trim();
      if (!task) {
        $("decisionActionStatus").textContent = "Add a validation task before exporting.";
        $("decisionActionTask").focus();
        return;
      }
      const safe = value => String(value).replace(/[\\\r\n]+/g, " ").trim();
      const markdown = [
        "# SIL — Evidence validation action plan", "",
        "> SYNTHETIC DEMO CONTEXT — NOT CLIENT EVIDENCE — NOT DELIVERABLE", "",
        "## Decision context", "",
        "- Question: " + safe(latestDecisionBrief.question),
        "- Entity: " + safe(latestDecisionBrief.entityName),
        "- Metric: " + safe(latestDecisionBrief.metricLabel),
        "- Observed change: " + (latestDecisionBrief.change === null ? "Unavailable" : String(latestDecisionBrief.change)),
        "- Completeness: " + (latestDecisionBrief.complete ? "2 / 2 periods" : "1 / 2 periods"),
        "", "## Action", "",
        "- Owner: " + safe(owner),
        "- Target date: " + safe(due),
        "- Status: Not started",
        "- Task: " + safe(task),
        "", "## Acceptance criteria", "",
        "- Obtain authorized, non-synthetic source evidence.",
        "- Verify source reference, permitted use, metric unit, scope and reporting period.",
        "- Resolve missing or invalid observations; never replace missing values with zero.",
        "- Rebuild the evidence snapshot and obtain analyst review before client delivery.",
        "", "## Guardrail", "",
        "This export is a planning aid from fictional demo data. It creates no assignment, approval, audit event or client record."
      ].join("\n");
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "SIL-evidence-action-plan.md";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      $("decisionActionStatus").textContent = "Action plan exported. No task was saved or assigned.";
    });
  }
  $("decisionActionTask").value = result.nextStep;
  $("decisionActionOwner").value = "Agency analyst";
  $("decisionActionDue").value = "";
  $("decisionActionStatus").textContent = "Generated from the current brief. Export to keep a local task handoff.";
}
function renderDecisionBrief() {
  const result = buildDecisionBrief({
    question: $("decisionQuestion").value,
    entityKey: $("decisionEntity").value,
    metricKey: $("decisionMetric").value
  });
  const formatValue = value => value === null ? "Unavailable" : value.toLocaleString("en-IN") + " " + result.unit;
  const formatChange = () => {
    if (!result.complete) return "Unavailable";
    const amount = (result.change > 0 ? "+" : "") + result.change.toLocaleString("en-IN") + " " + result.unit;
    return result.changePercent === null ? amount : amount + " (" + (result.changePercent > 0 ? "+" : "") + result.changePercent.toFixed(1) + "%)";
  };
  latestDecisionBrief = result;
  $("decisionBriefActionStatus").textContent = "";
  $("decisionBriefQuestion").textContent = result.question;
  $("decisionBriefStatus").textContent = "SYNTHETIC · NOT DELIVERABLE";
  $("decisionBriefScope").textContent = result.entityName + " · Instagram · " + result.metricLabel + " · " + result.periods[0].start + " to " + result.periods[1].end;
  $("decisionBriefBaseline").textContent = formatValue(result.baselineValue);
  $("decisionBriefLatest").textContent = formatValue(result.latestValue);
  $("decisionBriefChange").textContent = formatChange();
  $("decisionBriefCompleteness").textContent = result.complete ? "2 / 2 periods" : "1 / 2 periods";
  $("decisionBriefFinding").textContent = result.finding;
  $("decisionBriefNextStep").textContent = result.nextStep;
  $("decisionBriefLimitations").textContent = result.limitations;
  renderActionPlan(result);
  $("decisionBriefOutput").hidden = false;
  $("decisionBriefOutput").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function downloadDecisionBrief() {
  if (!latestDecisionBrief) {
    showToast("Generate an evidence brief before downloading.");
    return;
  }
  const markdown = formatDecisionBriefMarkdown(latestDecisionBrief);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const entitySlug = latestDecisionBrief.entityName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  link.href = url;
  link.download = "SIL-decision-brief-" + entitySlug + ".md";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  $("decisionBriefActionStatus").textContent = "Markdown brief downloaded.";
  showToast("Downloaded the brief with its evidence scope and delivery limitations.");
}
async function copyDecisionBrief() {
  if (!latestDecisionBrief) {
    showToast("Generate an evidence brief before copying.");
    return;
  }
  const markdown = formatDecisionBriefMarkdown(latestDecisionBrief);
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable.");
    await navigator.clipboard.writeText(markdown);
    $("decisionBriefActionStatus").textContent = "Brief copied to clipboard.";
    showToast("Evidence brief copied. Its synthetic-data warning is included.");
  } catch {
    $("decisionBriefActionStatus").textContent = "Copy unavailable in this browser. Use Download brief instead.";
    showToast("Clipboard access is unavailable here. Download the Markdown brief instead.");
  }
}
function downloadComparisonCsv() {
  const metricKey = $("comparisonMetric").value;
  const csv = serializeComparisonCsv(metricKey);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "SIL-synthetic-comparison-" + metricKey + ".csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("Downloaded the selected synthetic comparison. Missing periods remain blank; this is not client evidence.");
}
function renderComparison(metricKey = $("comparisonMetric").value) {
  const comparison = buildComparison(metricKey);
  const completeLabel = comparison.completeSeries + " of " + comparison.totalSeries;
  $("comparisonComplete").textContent = completeLabel;
  $("comparisonWindow").textContent = comparison.periods[0].label.split("–")[0] + "–" + comparison.periods[1].label.split("–")[1] + " 2026";
  $("comparisonUnit").textContent = comparison.unit.charAt(0).toUpperCase() + comparison.unit.slice(1);
  $("comparisonRows").innerHTML = comparison.series.map(item => {
    const baseline = item.baselineValue === null ? "Unavailable" : item.baselineValue.toLocaleString("en-IN") + " " + comparison.unit;
    const latest = item.latestValue === null ? "Unavailable" : item.latestValue.toLocaleString("en-IN") + " " + comparison.unit;
    const change = item.change === null
      ? "—"
      : (item.change > 0 ? "+" : "") + item.change.toLocaleString("en-IN") + " " + comparison.unit
        + (item.changePercent === null ? "" : " (" + (item.changePercent > 0 ? "+" : "") + item.changePercent.toFixed(1) + "%)");
    const coverage = item.complete ? '<span class="coverage-pill complete">2 / 2 periods</span>' : '<span class="coverage-pill incomplete">1 / 2 periods</span>';
    return '<tr><td><b>' + escapeHtml(item.entityName) + '</b></td><td>' + baseline + '</td><td>' + latest + '</td><td>' + change + '</td><td>' + coverage + '</td></tr>';
  }).join("");
  $("comparisonInterpretation").textContent = comparison.completeSeries === comparison.totalSeries
    ? "All " + comparison.totalSeries + " entities have both accepted weekly observations. Change is descriptive only; the sample is not statistically representative."
    : comparison.completeSeries + " of " + comparison.totalSeries + " entities have a complete two-period series. Incomplete entities are excluded from movement calculations rather than filled with zero.";
}

function renderSignalWatch() {
  if (!latestSignalWatch) return;
  const watch = latestSignalWatch;
  $("watchOutput").hidden = false;
  $("watchEvaluated").textContent = String(watch.total);
  $("watchTriggered").textContent = String(watch.triggered);
  $("watchInsufficient").textContent = String(watch.insufficient);
  $("watchRunDescription").textContent = watch.metricLabel + " · " + watch.direction + " · "
    + watch.thresholdPercent + "% threshold · " + watch.periods[0].start + " to " + watch.periods[1].end;
  $("watchResultRows").innerHTML = watch.results.map(item => {
    const value = number => number === null ? "Unavailable" : Number(number).toLocaleString("en-IN") + " " + watch.unit;
    const change = item.changePercent === null ? "Unavailable" : (item.changePercent > 0 ? "+" : "") + item.changePercent.toFixed(1) + "%";
    const label = item.status === "within-threshold" ? "Within threshold"
      : item.status === "insufficient-data" ? "Insufficient data"
      : item.status === "not-evaluable" ? "Not evaluable" : "Threshold crossed";
    const isReviewed = reviewedSignalEntities.has(item.entityName);
    return "<tr><td><b>" + escapeHtml(item.entityName) + "</b></td><td>" + escapeHtml(value(item.baselineValue))
      + "</td><td>" + escapeHtml(value(item.latestValue)) + "</td><td>" + escapeHtml(change)
      + "</td><td><span class='watch-status " + item.status + "'>" + label + "</span></td><td><button class='watch-review-button' type='button' data-watch-review='" + escapeHtml(item.entityName) + "'"
      + (isReviewed ? " disabled" : "") + ">" + (isReviewed ? "Reviewed ✓" : "Mark reviewed") + "</button></td></tr>";
  }).join("");
  const alerts = watch.results.filter(item => item.status === "triggered");
  $("watchQueueCount").textContent = alerts.length + " candidate" + (alerts.length === 1 ? "" : "s");
  $("watchAlertQueue").innerHTML = alerts.length ? alerts.map(item => {
    const entity = sampleEntities.find(candidate => candidate.name === item.entityName);
    const change = (item.changePercent > 0 ? "+" : "") + item.changePercent.toFixed(1) + "%";
    const reviewedText = reviewedSignalEntities.has(item.entityName) ? "Reviewed in this session" : "Awaiting review";
    return "<article class='watch-alert-card'><div><b>" + escapeHtml(item.entityName) + " · " + escapeHtml(watch.metricLabel)
      + " <span class='watch-status triggered'>" + escapeHtml(change) + "</span></b><p>" + escapeHtml(item.reason)
      + " " + escapeHtml(reviewedText) + "</p></div><div class='watch-alert-actions'>"
      + "<button type='button' data-watch-review='" + escapeHtml(item.entityName) + "'" + (reviewedSignalEntities.has(item.entityName) ? " disabled" : "") + ">Mark reviewed</button>"
      + "<button class='primary' type='button' data-watch-build-brief='" + escapeHtml(entity?.key ?? "") + "' data-watch-metric='" + escapeHtml(watch.metricKey) + "' data-watch-entity-name='" + escapeHtml(item.entityName) + "'>Investigate in Reports →</button></div></article>";
  }).join("") : "<div class='watch-empty'>No candidate signals crossed this rule. You can adjust the threshold or metric and run another check.</div>";
}
function runSignalWatch(event) {
  event.preventDefault();
  try {
    latestSignalWatch = buildSignalWatch({
      entityKey: $("watchEntity").value,
      metricKey: $("watchMetric").value,
      thresholdPercent: $("watchThreshold").value,
      direction: $("watchDirection").value
    });
    reviewedSignalEntities = new Set();
    renderSignalWatch();
    $("watchOutput").scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The signal check could not be completed.");
  }
}
function downloadSignalWatchCsv() {
  if (!latestSignalWatch) {
    showToast("Run a signal check before exporting its results.");
    return;
  }
  const reviewed = Object.fromEntries([...reviewedSignalEntities].map(name => [name, true]));
  const csv = serializeSignalWatchCsv(latestSignalWatch, reviewed);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "SIL-synthetic-signal-watch-" + latestSignalWatch.metricKey + ".csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("Exported the rule results with their review state and synthetic-only evidence boundary.");
}
function renderTour() {
  const step = tour[currentTourStep];
  $("tourCallout").hidden = !tourOpen;
  if (!tourOpen) return;
  $("tourStepNumber").textContent = String(currentTourStep + 1).padStart(2, "0");
  $("tourStepTitle").textContent = step.title;
  $("tourStepCopy").textContent = step.copy;
  $("tourProgress").textContent = (currentTourStep + 1) + " of " + tour.length;
  $("tourPrev").disabled = currentTourStep === 0;
  $("tourPrev").style.opacity = currentTourStep === 0 ? ".35" : "1";
  $("tourNext").textContent = currentTourStep === tour.length - 1 ? "Finish tour ✓" : "Next step →";
  setViewWithoutTourRender(step.view);
}
function setViewWithoutTourRender(view) {
  document.querySelectorAll(".view-panel").forEach(panel => {
    const active = panel.id === "view-" + view;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  });
  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
    button.setAttribute("aria-current", button.dataset.view === view ? "page" : "false");
  });
  $("crumbLabel").textContent = view === "data" ? "Data Studio" : view.charAt(0).toUpperCase() + view.slice(1);
  $("viewTitle").innerHTML = titles[view][0];
  $("viewSubtitle").textContent = titles[view][1];
}
function startTour() {
  currentTourStep = 0;
  tourOpen = true;
  renderTour();
  $("tourCallout").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function closeTour() {
  tourOpen = false;
  $("tourCallout").hidden = true;
}
function downloadSampleCsv() {
  const csv = serializeSampleCsv();
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "SIL-fictional-demo-data-NOT-REAL.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("Downloaded 18 fictional rows. They are labelled synthetic_demo_only and are not client evidence.");
}
function openSampleReport() {
  $("reportPreview").hidden = false;
  $("reportPreview").scrollIntoView({ behavior: "smooth", block: "start" });
}
document.addEventListener("click", event => {
  const nav = event.target.closest("[data-view]");
  if (nav) {
    closeTour();
    setView(nav.dataset.view);
    return;
  }
  const reviewSignal = event.target.closest("[data-watch-review]");
  if (reviewSignal) {
    reviewedSignalEntities.add(reviewSignal.dataset.watchReview);
    renderSignalWatch();
    return;
  }
  const buildBriefFromSignal = event.target.closest("[data-watch-build-brief]");
  if (buildBriefFromSignal) {
    $("decisionEntity").value = buildBriefFromSignal.dataset.watchBuildBrief;
    $("decisionMetric").value = buildBriefFromSignal.dataset.watchMetric;
    $("decisionQuestion").value = "What explains the threshold-crossing movement for " + buildBriefFromSignal.dataset.watchEntityName + " in " + $("watchMetric").selectedOptions[0].text + "?";
    closeTour();
    setView("reports");
    $("decisionBriefForm").scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("Decision brief prepared for investigation. Verify the source before drawing conclusions.");
    return;
  }
  const openView = event.target.closest("[data-open-view]");
  if (openView) {
    closeTour();
    setView(openView.dataset.openView);
    return;
  }
  const openReport = event.target.closest("[data-open-report]");
  if (openReport || event.target.closest("#openReport")) {
    closeTour();
    setView("reports");
    openSampleReport();
    return;
  }
});
$("tourButton").addEventListener("click", () => tourOpen ? closeTour() : startTour());
$("tourNext").addEventListener("click", () => {
  if (currentTourStep === tour.length - 1) {
    closeTour();
    setView("overview");
    showToast("Tour complete. Explore the sample workspace or create your own.");
    return;
  }
  currentTourStep += 1;
  renderTour();
});
$("tourPrev").addEventListener("click", () => {
  if (currentTourStep > 0) currentTourStep -= 1;
  renderTour();
});
$("tourClose").addEventListener("click", closeTour);
$("runPreflight").addEventListener("click", () => {
  const panel = $("preflightDetails");
  const open = panel.hidden;
  panel.hidden = !open;
  $("runPreflight").setAttribute("aria-expanded", String(open));
  $("runPreflight").textContent = open ? "Hide sample preflight ↑" : "View sample preflight details ↓";
  if (open) showToast("Sample checks are illustrative. Your own CSV is checked locally before import.");
});
$("downloadCsv").addEventListener("click", downloadSampleCsv);
$("openReport").addEventListener("click", () => {
  openSampleReport();
  showToast("This sample report is fictional. Its review state is illustrative, not an approval.");
});
$("reviewSample").addEventListener("click", () => {
  openSampleReport();
  showToast("The report preview shows the review context. No approval is recorded in this public demo.");
});
$("downloadDecisionBrief").addEventListener("click", downloadDecisionBrief);
$("copyDecisionBrief").addEventListener("click", copyDecisionBrief);
$("watchRuleForm").addEventListener("submit", runSignalWatch);
$("exportWatchCsv").addEventListener("click", downloadSignalWatchCsv);
$("decisionBriefForm").addEventListener("submit", event => {
  event.preventDefault();
  try {
    renderDecisionBrief();
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The brief could not be generated.");
  }
});
$("reviewFromReport").addEventListener("click", () => {
  const panel = $("reviewGateDetails");
  const open = panel.hidden;
  panel.hidden = !open;
  $("reviewFromReport").setAttribute("aria-expanded", String(open));
  $("reviewFromReport").textContent = open ? "Hide delivery gates ↑" : "Inspect delivery gates →";
  if (open) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
});
$("closeReport").addEventListener("click", () => {
  $("reportPreview").hidden = true;
});
renderSampleRows();
renderOverviewSignal();
renderComparison();
$("comparisonMetric").addEventListener("change", event => renderComparison(event.target.value));
$("exportComparison").addEventListener("click", downloadComparisonCsv);
setView("overview");

const sampleWeeks = [
  { start: "2026-11-02", end: "2026-11-08", observed: "2026-11-08T23:00:00Z" },
  { start: "2026-11-09", end: "2026-11-15", observed: "2026-11-15T23:00:00Z" }
];
const sampleEntities = [
  { name: "Meridian Foods", key: "meridian-foods", values: [{ post_views: 1250, likes: 94, comments: 11 }, { post_views: 1410, likes: 108, comments: 13 }] },
  { name: "Rival Harvest", key: "rival-harvest", values: [{ post_views: 1190, likes: 90, comments: 10 }, { post_views: 1320, likes: 99, comments: 12 }] },
  { name: "Green Table", key: "green-table", values: [{ post_views: 1010, likes: 80, comments: 8 }, { post_views: 1140, likes: 88, comments: 9 }] }
];
const metricUnits = { post_views: "views", likes: "likes", comments: "comments" };
const sampleRows = [];
for (const entity of sampleEntities) {
  for (const [weekIndex, week] of sampleWeeks.entries()) {
    for (const [metric, value] of Object.entries(entity.values[weekIndex])) {
      sampleRows.push({
        platform: "Instagram",
        entity_type: "brand",
        entity_name: entity.name,
        entity_key: entity.key,
        topic_key: "seasonal_launch",
        metric_key: metric,
        metric_value: value,
        metric_unit: metricUnits[metric],
        period_start: week.start,
        period_end: week.end,
        observed_at: week.observed,
        sample_size: 1,
        data_scope: "synthetic_demo_only",
        collection_method: "customer_upload",
        source_reference: "SYNTHETIC-DEMO-NOT-REAL"
      });
    }
  }
}
const duplicateKeys = new Set([
  "Rival Harvest|comments|2026-11-09",
  "Green Table|comments|2026-11-09"
]);
sampleRows.splice(0, sampleRows.length, ...sampleRows.filter(row =>
  !duplicateKeys.has([row.entity_name, row.metric_key, row.period_start].join("|"))
));
const duplicateSampleRows = [
  sampleRows.find(row => row.entity_name === "Meridian Foods" && row.metric_key === "likes" && row.period_start === "2026-11-02"),
  sampleRows.find(row => row.entity_name === "Green Table" && row.metric_key === "post_views" && row.period_start === "2026-11-09")
].filter(Boolean);
const sampleCsvRows = [...sampleRows, ...duplicateSampleRows];
const $ = (id) => document.getElementById(id);
const titles = {
  overview: ["Make better decisions<br><em>with evidence.</em>", "Bring client data, competitor context and business outcomes into one clear workflow."],
  clients: ["Keep every client<br><em>in context.</em>", "Separate client relationships, datasets and reporting history without losing the bigger picture."],
  data: ["Turn messy exports<br><em>into usable evidence.</em>", "Validate the structure, preserve the source context and understand what is missing before analysis."],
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
    '<tr><td>Instagram</td><td><b>' + escapeHtml(row.entity_name) + '</b></td><td>' + escapeHtml(row.metric_key.replaceAll("_", " ")) + '</td><td>' + Number(row.metric_value).toLocaleString("en-IN") + ' ' + escapeHtml(row.metric_unit) + '</td><td>' + escapeHtml(row.period_start) + ' – ' + escapeHtml(row.period_end) + '</td><td><span class="scope-pill">Synthetic demo</span></td><td>Fictional sample</td></tr>'
  ).join("");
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
  const headers = ["platform", "entity_type", "entity_name", "entity_key", "topic_key", "metric_key", "metric_value", "metric_unit", "period_start", "period_end", "observed_at", "sample_size", "data_scope", "source_reference"];
  const quote = value => {
    const text = String(value ?? "");
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const csv = [headers.join(","), ...sampleCsvRows.map(row => headers.map(header => quote(row[header])).join(","))].join("\r\n") + "\r\n";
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
$("reviewFromReport").addEventListener("click", () => {
  showToast("In a real workspace, approval is saved to the private audit log and bound to this exact evidence snapshot.");
});
$("closeReport").addEventListener("click", () => {
  $("reportPreview").hidden = true;
});
renderSampleRows();
setView("overview");

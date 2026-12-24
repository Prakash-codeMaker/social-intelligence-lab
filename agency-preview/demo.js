import { sampleRows, serializeSampleCsv } from "./demo-data.js";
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
let reportOpener = null;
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
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  $("crumbLabel").textContent = view === "data" ? "Data Studio" : view.charAt(0).toUpperCase() + view.slice(1);
  $("viewTitle").innerHTML = titles[view][0];
  $("viewSubtitle").textContent = titles[view][1];
  if (tourOpen) renderTour();
  window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
function renderSampleRows() {
  const body = $("sampleRows");
  body.innerHTML = sampleRows.slice(0, 9).map(row =>
    '<tr><td>' + escapeHtml(row.platform.charAt(0).toUpperCase() + row.platform.slice(1)) + '</td><td><b>' + escapeHtml(row.entity_name) + '</b></td><td>' + escapeHtml(row.metric_key.replaceAll("_", " ")) + '</td><td>' + Number(row.metric_value).toLocaleString("en-IN") + ' ' + escapeHtml(row.metric_unit) + '</td><td>' + escapeHtml(row.period_start) + ' – ' + escapeHtml(row.period_end) + '</td><td><span class="scope-pill">Synthetic demo</span></td><td>Fictional sample</td></tr>'
  ).join("");
}
function renderTour() {
  const step = tour[currentTourStep];
  $("tourCallout").hidden = !tourOpen;
  $("tourButton").setAttribute("aria-expanded", String(tourOpen));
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
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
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
  const restoreFocus = $("tourCallout").contains(document.activeElement);
  tourOpen = false;
  $("tourCallout").hidden = true;
  $("tourButton").setAttribute("aria-expanded", "false");
  if (restoreFocus) $("tourButton").focus();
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
function openSampleReport(opener = document.activeElement) {
  const panel = $("reportPreview");
  reportOpener = opener instanceof HTMLElement ? opener : $("openReport");
  panel.hidden = false;
  if (reportOpener) reportOpener.setAttribute("aria-expanded", "true");
  const heading = $("reportPreviewTitle");
  if (heading) heading.focus({ preventScroll: true });
  panel.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}
function closeSampleReport() {
  const panel = $("reportPreview");
  if (panel.hidden) return;
  panel.hidden = true;
  document.querySelectorAll("[data-open-report], #openReport, #reviewSample").forEach(button => button.setAttribute("aria-expanded", "false"));
  const target = reportOpener && document.contains(reportOpener) ? reportOpener : $("openReport");
  reportOpener = null;
  if (target) target.focus();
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
    openSampleReport(openReport || $("openReport"));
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
$("openReport").addEventListener("click", (event) => {
  openSampleReport(event.currentTarget);
  showToast("This sample report is fictional. Its review state is illustrative, not an approval.");
});
$("reviewSample").addEventListener("click", (event) => {
  openSampleReport(event.currentTarget);
  showToast("The report preview shows the review context. No approval is recorded in this public demo.");
});
$("reviewFromReport").addEventListener("click", () => {
  showToast("In a real workspace, approval is saved to the private audit log and bound to this exact evidence snapshot.");
});
$("closeReport").addEventListener("click", () => {
  closeSampleReport();
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  if (tourOpen) closeTour();
  else if (!$("reportPreview").hidden) closeSampleReport();
});
renderSampleRows();
setView("overview");

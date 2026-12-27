import { sampleRows, serializeSampleCsv } from "./demo-data.js";
const $ = (id) => document.getElementById(id);
const titles = {
  overview: ["Make better decisions<br><em>with evidence.</em>", "Explore a fictional agency workspace: client context, structured aggregate data, preflight checks and report review."],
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
    '<tr><td>' + escapeHtml(row.platform.charAt(0).toUpperCase() + row.platform.slice(1)) + '</td><td><b>' + escapeHtml(row.entity_name) + '</b></td><td>' + escapeHtml(row.metric_key.replaceAll("_", " ")) + '</td><td>' + Number(row.metric_value).toLocaleString("en-IN") + ' ' + escapeHtml(row.metric_unit) + '</td><td>' + escapeHtml(row.period_start) + ' – ' + escapeHtml(row.period_end) + '</td><td><span class="scope-pill">Synthetic demo</span></td><td>Fictional sample</td></tr>'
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

const commandDialog = $("commandDialog");
const commandSearch = $("commandSearch");
const commandList = $("commandList");
let filteredCommands = [];
let selectedCommandIndex = 0;
const commandCatalog = [
  { id: "overview", title: "Open overview", detail: "Return to your agency workspace summary", group: "NAVIGATE", icon: "◫", keywords: "home dashboard start", run: () => { closeTour(); setView("overview"); } },
  { id: "clients", title: "Open clients", detail: "Review client workspaces and ownership", group: "NAVIGATE", icon: "▦", keywords: "accounts customers brands", run: () => { closeTour(); setView("clients"); } },
  { id: "data", title: "Open Data Studio", detail: "Inspect the synthetic dataset and preflight checks", group: "NAVIGATE", icon: "⌘", keywords: "csv imports metrics evidence", run: () => { closeTour(); setView("data"); } },
  { id: "reports", title: "Open reports", detail: "Review the sample brief and report workflow", group: "NAVIGATE", icon: "▤", keywords: "insights brief delivery", run: () => { closeTour(); setView("reports"); } },
  { id: "tour", title: "Start guided tour", detail: "Walk through the four core product stages", group: "LEARN", icon: "✧", keywords: "help onboarding walkthrough", run: startTour },
  { id: "csv", title: "Download sample CSV", detail: "Export 18 clearly labelled fictional rows", group: "ACTIONS", icon: "↓", keywords: "download export spreadsheet data", run: downloadSampleCsv },
  { id: "report", title: "Open sample report", detail: "See the evidence summary and its limitations", group: "ACTIONS", icon: "↗", keywords: "preview analyst review", run: () => { closeTour(); setView("reports"); openSampleReport(); showToast("This report is fictional. No approval or client record is created."); } },
  { id: "workspace", title: "Create your workspace", detail: "Go to the private Agency Desk sign-in", group: "WORKSPACE", icon: "＋", keywords: "account sign in register own data", run: () => { window.location.href = "/agency.html"; } }
];
function setCommandSelection(index) {
  const options = Array.from(commandList.querySelectorAll("[data-command-index]"));
  if (!options.length) {
    selectedCommandIndex = 0;
    commandSearch.removeAttribute("aria-activedescendant");
    return;
  }
  selectedCommandIndex = (index + options.length) % options.length;
  options.forEach((option, optionIndex) => option.setAttribute("aria-selected", String(optionIndex === selectedCommandIndex)));
  commandSearch.setAttribute("aria-activedescendant", options[selectedCommandIndex].id);
}
function renderCommandList(query = "") {
  const needle = query.trim().toLowerCase();
  filteredCommands = commandCatalog.filter(command =>
    [command.title, command.detail, command.group, command.keywords].join(" ").toLowerCase().includes(needle)
  );
  commandList.innerHTML = filteredCommands.length
    ? filteredCommands.map((command, index) =>
      '<button class="command-option" id="command-option-' + index + '" type="button" role="option" aria-selected="' + String(index === 0) + '" data-command-index="' + index + '">' +
        '<span class="command-option-icon" aria-hidden="true">' + escapeHtml(command.icon) + '</span>' +
        '<span class="command-option-copy"><b>' + escapeHtml(command.title) + '</b><small>' + escapeHtml(command.detail) + '</small></span>' +
        '<span class="command-option-group">' + escapeHtml(command.group) + '</span>' +
      '</button>'
    ).join("")
    : '<div class="command-empty"><b>No matching actions</b><span>Try “reports”, “tour” or “CSV”.</span></div>';
  setCommandSelection(0);
}
function closeCommandPalette() {
  if (commandDialog?.open) commandDialog.close();
}
function openCommandPalette() {
  if (!commandDialog || commandDialog.open || typeof commandDialog.showModal !== "function") return;
  commandDialog.showModal();
  commandSearch.value = "";
  renderCommandList();
  $("commandTrigger").setAttribute("aria-expanded", "true");
  commandSearch.focus();
}
function runCommand(index) {
  const command = filteredCommands[index];
  if (!command) return;
  closeCommandPalette();
  command.run();
}
$("commandTrigger").addEventListener("click", openCommandPalette);
$("commandClose").addEventListener("click", closeCommandPalette);
commandSearch.addEventListener("input", () => renderCommandList(commandSearch.value));
commandSearch.addEventListener("keydown", event => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    setCommandSelection(selectedCommandIndex + 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    setCommandSelection(selectedCommandIndex - 1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    runCommand(selectedCommandIndex);
  }
});
commandList.addEventListener("click", event => {
  const option = event.target.closest("[data-command-index]");
  if (option) runCommand(Number(option.dataset.commandIndex));
});
commandDialog.addEventListener("click", event => {
  if (event.target === commandDialog) closeCommandPalette();
});
commandDialog.addEventListener("close", () => {
  $("commandTrigger").setAttribute("aria-expanded", "false");
  $("commandTrigger").focus({ preventScroll: true });
});
const commandPlatform = navigator.userAgentData?.platform || navigator.platform || "";
if (/Mac|iPhone|iPad/i.test(commandPlatform)) $("commandShortcut").textContent = "⌘ K";
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (commandDialog.open) closeCommandPalette();
    else openCommandPalette();
  }
});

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
$("demoStartTour").addEventListener("click", startTour);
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

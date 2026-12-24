import { createClient } from "https://esm.sh/@neon/neon-js@0.10.3?bundle";
import { buildReportInsights } from "./report-insights.js";
import { withReportVersionLock } from "./report-version-lock.js";
import { worldLandPath, WORLD_LAND_VIEWBOX } from "./world-land.js";
import { prepareCsvImport, buildDatasetExportCsv } from "./csv-preflight.js";
import { evaluateMonitoringRule, validateMonitoringRule, validateMonitoringAssignment, latestMonitoringAlertState } from "./monitoring-engine.js";
import {
  assertWorkspaceContextMatches,
  evaluateReportHistoryLinks,
  buildReportHistoryCursorFilter,
  verifyReportHistoryReceiptDigests,
  buildCompetitorComparisons,
  buildEvidenceNetwork,
  buildGeographicCoverage,
  buildEligibleMonthlyBuckets,
  summarizeRecordUseEligibility,
  parseCompetitorNames,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  buildAgencyOnboardingProgress,
  validateOutcomeRecord,
  runApprovedReportDelivery
} from "./client-workflow.js";

const AUTH_URL = "https://ep-morning-queen-bi9rvpd6.neonauth.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/auth";
const DATA_API_URL = "https://ep-morning-queen-bi9rvpd6.apirest.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/rest/v1";
const MONITORING_BRIDGE_URL = "https://sil-monitoring-staging-runner.vercel.app/api/monitoring-bridge";
const MONITORING_BRIDGE_ENABLED = false;
const neon = createClient({
  auth: { url: AUTH_URL },
  dataApi: { url: DATA_API_URL, options: { db: { schema: "sil" } } }
});

const state = {
  user: null, organization: null, workspace: null, organizations: [], workspaces: [],
  currentMemberRole: "", sessionToken: "", tab: "overview",
  clients: [], datasets: [], metrics: [], imports: [], reports: [], sources: [],
  monitorEvents: [], monitorMembers: [], reportEvents: [], monitoringBridgeRequest: null,
  recordCount: 0, latestRecords: [], authMode: "signup", pendingEmail: ""
};
const $ = (id) => document.getElementById(id);
let activeCsvPreflight = null;
let csvPreflightSequence = 0;
let workspaceLoadSequence = 0;
let workspaceSelectionSequence = 0;
let activeReportHistory = null;
let reportHistoryLoadSequence = 0;
const REPORT_HISTORY_PAGE_SIZE = 100;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch]));
function toast(message, isError=false) {
  const el=$("agencyToast"); el.textContent=message; el.classList.toggle("error",isError); el.classList.add("show");
  window.clearTimeout(toast.timer); toast.timer=window.setTimeout(()=>el.classList.remove("show"),4200);
}
function resultData(result) {
  if (result?.error) throw new Error(result.error.message || "The data request failed.");
  return result?.data ?? [];
}
async function query(promise) { return resultData(await promise); }

const REPORT_RECORD_LIMIT = 10000;
const REPORT_RECORD_SELECT = [
  "record_id","record_fingerprint","org_id","workspace_id","dataset_id","import_id","source_connection_id",
  "platform","entity_type","entity_key","entity_name","topic_key","metric_key","metric_value","metric_unit",
  "period_start","period_end","observed_at","collected_at","sample_size","data_scope","collection_method",
  "coverage_note","quality_score","quality_flags","rights_status","permitted_uses","license_reference",
  "source_reference","raw_content_retained","expires_at","dimensions","created_at"
].join(",");

/**
 * Loads one complete, deterministic report snapshot from the active tenant.
 * Fetches one extra row so the caller can distinguish exactly-at-limit from
 * truncated data instead of silently approving a partial snapshot.
 */
async function fetchReportRows(datasetId, requestedLimit=REPORT_RECORD_LIMIT, context=captureWorkspaceContext()) {
  if(!context?.orgId||!context?.workspaceId||!context?.userId) {
    throw new Error("A signed-in workspace is required to read report observations.");
  }
  const requested=Number(requestedLimit);
  if(!Number.isSafeInteger(requested)||requested<1) {
    throw new TypeError("Report row limit must be a positive whole number.");
  }
  const limit=Math.min(requested,REPORT_RECORD_LIMIT);
  const dataset=state.datasets.find(item=>
    String(item.dataset_id)===String(datasetId)&&
    String(item.org_id)===context.orgId&&
    String(item.workspace_id)===context.workspaceId
  );
  if(!dataset) {
    throw new Error("The requested dataset is not available in the active organization and workspace.");
  }
  assertWorkspaceContext(context);
  const fetched=await query(neon.from("dataset_records")
    .select(REPORT_RECORD_SELECT)
    .eq("org_id",context.orgId)
    .eq("workspace_id",context.workspaceId)
    .eq("dataset_id",dataset.dataset_id)
    .order("period_start",{ascending:true})
    .order("record_id",{ascending:true})
    .limit(limit+1));
  assertWorkspaceContext(context);
  const truncated=fetched.length>limit;
  return {rows:truncated?fetched.slice(0,limit):fetched,truncated};
}
function slugify(value) {
  return value.toLowerCase().trim().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,48) || "workspace";
}
function uniqueSlug(base) { return base.slice(0,48) + "-" + Math.random().toString(36).slice(2,7); }
function formatDate(value) {
  if(!value) return "—";
  const d=new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"});
}
function showSection(name) {
  $("agencyHero").hidden = name!=="auth";
  $("authScreen").hidden = name!=="auth";
  $("setupScreen").hidden = name!=="setup";
  $("workspaceScreen").hidden = name!=="workspace";
  $("signOutButton").hidden = !state.user;
}
function setBusy(button,busy,label) {
  if(!button) return;
  button.disabled=busy;
  if(busy) { button.dataset.originalLabel=button.textContent; button.textContent=label||"Please wait…"; }
  else if(button.dataset.originalLabel) { button.textContent=button.dataset.originalLabel; delete button.dataset.originalLabel; }
}
async function getSessionUser() {
  const res=await neon.auth.getSession();
  if(res?.error) throw res.error;
  state.sessionToken=res?.data?.session?.token || res?.data?.token || res?.session?.token || "";
  return res?.data?.user || res?.user || null;
}
async function billingAuthHeaders(extra={}) {
  const res=await neon.auth.getSession();
  if(res?.error) throw res.error;
  const token=res?.data?.session?.token || res?.data?.token || res?.session?.token || state.sessionToken;
  if(!token) throw new Error("Your secure sign-in session could not be verified. Sign out and sign in again.");
  state.sessionToken=token;
  return {...extra,Authorization:"Bearer "+token};
}
function renderAuthMode() {
  const signUp=state.authMode==="signup";
  $("authTitle").textContent=signUp?"Create your account":"Welcome back";
  $("authNameWrap").hidden=!signUp;
  $("authPassword").autocomplete=signUp?"new-password":"current-password";
  $("authSubmit").innerHTML=signUp?'Create private workspace <span>→</span>':'Sign in to workspace <span>→</span>';
  document.querySelectorAll("[data-auth-mode]").forEach(btn=>btn.classList.toggle("active",btn.dataset.authMode===state.authMode));
}
async function refreshSession() {
  state.user=await getSessionUser();
  $("signOutButton").hidden=!state.user;
  if(!state.user) { showSection("auth"); return; }
  await loadWorkspace();
}
function captureWorkspaceContext() {
  return {
    orgId:String(state.organization?.org_id||""),
    workspaceId:String(state.workspace?.workspace_id||""),
    userId:String(state.user?.id||"")
  };
}
function assertWorkspaceContext(context) {
  return assertWorkspaceContextMatches(context,captureWorkspaceContext());
}
async function loadWorkspace() {
  showSection("workspace");
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Loading your organization…</div>';
  let organizations;
  try {
    organizations=await query(neon.from("organizations").select("org_id,name,created_at")
      .order("created_at",{ascending:false}).limit(100));
  } catch(error) {
    renderWorkspaceLoadError();
    throw error;
  }
  state.organizations=organizations;
  if(!organizations.length) {
    state.organization=null; state.workspace=null; state.workspaces=[];
    renderSetup(); return;
  }
  const preferredOrgId=state.organization?.org_id;
  state.organization=organizations.find(item=>item.org_id===preferredOrgId)||organizations[0];
  await loadOrganizationWorkspaces(state.workspace?.workspace_id||null);
}
async function loadOrganizationWorkspaces(preferredWorkspaceId=null) {
  if(!state.organization?.org_id) { renderSetup(); return; }
  const requestedOrgId=state.organization.org_id;
  const selectionSequence=++workspaceSelectionSequence;
  let workspaces;
  try {
    workspaces=await query(neon.from("workspaces").select("workspace_id,org_id,name,slug,timezone,created_at")
      .eq("org_id",requestedOrgId).order("created_at",{ascending:true}).limit(100));
  } catch(error) {
    if(selectionSequence===workspaceSelectionSequence&&state.organization?.org_id===requestedOrgId) renderWorkspaceLoadError();
    throw error;
  }
  if(selectionSequence!==workspaceSelectionSequence||state.organization?.org_id!==requestedOrgId) return;
  state.workspaces=workspaces;
  if(!workspaces.length) {
    state.workspace=null; state.currentMemberRole=""; syncWorkspaceSelectors(); syncWorkspaceIdentity();
    renderSetup(); return;
  }
  state.workspace=workspaces.find(item=>item.workspace_id===preferredWorkspaceId)||workspaces[0];
  state.monitoringBridgeRequest=null;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  await loadWorkspaceData();
}
async function loadWorkspaceData() {
  if(!state.organization?.org_id||!state.workspace?.workspace_id) return;
  const loadSequence=++workspaceLoadSequence;
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Loading '+esc(state.workspace.name)+'…</div>';
  let clients,datasets,metrics,imports,reports,sources,records,members,reportEvents;
  try {
    [clients,datasets,metrics,imports,reports,sources,records,members,reportEvents]=await Promise.all([
      query(neon.from("clients").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
      query(neon.from("datasets").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
      query(neon.from("metric_definitions").select("*").eq("active",true).order("display_name")),
      query(neon.from("dataset_imports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(30)),
      query(neon.from("saved_reports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
      query(neon.from("source_connections").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
      query(neon.from("dataset_records").select("record_id").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).limit(500)),
      query(neon.from("workspace_members").select("user_subject,member_role").eq("org_id",state.organization.org_id)
        .eq("workspace_id",state.workspace.workspace_id).order("member_role",{ascending:true}).limit(200)),
      reports.some(report => report.report_config?.schema !== "sil/monitoring-rule/v1")
        ? query(neon.from("audit_events").select("audit_event_id,action,target_id,metadata,occurred_at")
            .eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id)
            .eq("target_type","saved_report")
            .in("target_id",reports.filter(report=>report.report_config?.schema !== "sil/monitoring-rule/v1").map(report=>report.report_id))
            .in("action",["report.analyst.reviewed","report.passport.generated"])
            .order("occurred_at",{ascending:false}).limit(250))
        : Promise.resolve([])
    ]);
  } catch(error) {
    if(loadSequence===workspaceLoadSequence) renderWorkspaceLoadError();
    throw error;
  }
  if(loadSequence!==workspaceLoadSequence) return;
  state.clients=clients; state.datasets=datasets; state.metrics=metrics; state.imports=imports; state.reports=reports; state.sources=sources;
  state.reportEvents=reportEvents; state.monitorEvents=[]; state.monitorMembers=members;
  state.currentMemberRole=String(members.find(member=>String(member.user_subject)===String(state.user?.id||""))?.member_role||"");
  state.recordCount=records.length;
  syncWorkspaceSelectors();
  syncWorkspaceIdentity();
  renderWorkspace();
}
function syncWorkspaceSelectors() {
  const orgSelect=$("organizationSwitcher");
  if(orgSelect) {
    orgSelect.innerHTML=state.organizations.map(item=>'<option value="'+esc(item.org_id)+'">'+esc(item.name)+'</option>').join("");
    orgSelect.value=state.organization?.org_id||"";
    orgSelect.hidden=state.organizations.length<2;
  }
  const workspaceSelect=$("workspaceSwitcher");
  if(workspaceSelect) {
    workspaceSelect.innerHTML=state.workspaces.map(item=>'<option value="'+esc(item.workspace_id)+'">'+esc(item.name)+'</option>').join("");
    workspaceSelect.value=state.workspace?.workspace_id||"";
    workspaceSelect.hidden=state.workspaces.length<2;
  }
}
function syncWorkspaceIdentity() {
  $("workspaceHeading").textContent=state.workspace?.name||"Agency workspace";
  $("workspaceCrumb").textContent=state.workspace?.name||"Workspace";
  $("organizationCrumb").textContent=state.organization?.name||"Organization";
  $("userEmailChip").textContent=state.user?.email||"Signed in";
  const roleLabels={owner:"Owner",workspace_admin:"Workspace admin",analyst:"Analyst",editor:"Editor",viewer:"Viewer"};
  $("workspaceRoleChip").textContent=roleLabels[state.currentMemberRole]||"Access not verified";
}
async function switchOrganization(organizationId) {
  activeReportHistory=null;reportHistoryLoadSequence++;
  const next=state.organizations.find(item=>item.org_id===organizationId);
  if(!next||next.org_id===state.organization?.org_id) return;
  state.organization=next; state.workspace=null; state.currentMemberRole=""; state.tab="overview";
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[]; state.recordCount=0;
  state.workspaces=[]; state.monitoringBridgeRequest=null; state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[];
  workspaceSelectionSequence++; workspaceLoadSequence++;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Opening '+esc(next.name)+'…</div>';
  await loadOrganizationWorkspaces(null);
  if(state.organization?.org_id===next.org_id&&state.workspace) toast("Opened "+next.name+".");
}
async function switchWorkspace(workspaceId) {
  activeReportHistory=null;reportHistoryLoadSequence++;
  const next=state.workspaces.find(item=>item.workspace_id===workspaceId);
  if(!next||next.workspace_id===state.workspace?.workspace_id) return;
  state.workspace=next; state.currentMemberRole=""; state.tab="overview";
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[]; state.recordCount=0;
  state.monitoringBridgeRequest=null; state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[];
  workspaceSelectionSequence++; workspaceLoadSequence++;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Opening '+esc(next.name)+'…</div>';
  await loadWorkspaceData();
  if(state.workspace?.workspace_id===next.workspace_id) toast("Switched to "+next.name+".");
}
function renderWorkspaceLoadError() {
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[];
  state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[]; state.currentMemberRole=""; state.recordCount=0;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-section-card ag-workspace-load-error" role="alert"><span class="ag-kicker">WORKSPACE DATA UNAVAILABLE</span><h3>We could not load this workspace.</h3><p>Nothing from another workspace will be shown here. Check your connection or access, then try again.</p><button class="ag-button ag-button-primary" data-action="retry-workspace-load" type="button">Try again →</button></div>';
  $("workspaceContent").setAttribute("aria-busy","false");
  const announcement=$("workspaceAnnouncement");if(announcement)announcement.textContent="Workspace data unavailable.";

}
function renderSetup() {
  showSection("setup");
  $("orgNameWrap").hidden=!!state.organization;
  $("orgName").required=!state.organization;
  $("setupForm").querySelector("button").textContent=state.organization?"Create first workspace →":"Create organization & workspace →";
}
async function createOrganizationAndWorkspace(form) {
  const btn=form.querySelector("button[type=submit]"); setBusy(btn,true,"Creating secure workspace…");
  try {
    const workspaceName=$("workspaceName").value.trim();
    if(!workspaceName) throw new Error("Enter a workspace name.");
    if(!state.organization) {
      const orgName=$("orgName").value.trim();
      if(orgName.length<2) throw new Error("Enter an organization name.");
      const org=await query(neon.from("organizations").insert({
        name:orgName, slug:uniqueSlug(slugify(orgName)), owner_subject:state.user.id, plan_key:"free"
      }).select("*").single());
      state.organization=org;
      await query(neon.from("organization_members").insert({
        org_id:org.org_id,user_subject:state.user.id,member_role:"owner",joined_at:new Date().toISOString()
      }).select("*"));
    }
    const ws=await query(neon.from("workspaces").insert({
      org_id:state.organization.org_id,name:workspaceName,slug:uniqueSlug(slugify(workspaceName)),
      timezone:"Asia/Kolkata",created_by:state.user.id
    }).select("*").single());
    state.workspace=ws;
    await query(neon.from("workspace_members").insert({
      org_id:state.organization.org_id,workspace_id:ws.workspace_id,
      user_subject:state.user.id,member_role:"workspace_admin",added_by:state.user.id
    }).select("*"));
    toast("Your private agency workspace is ready.");
    await loadWorkspace();
  } catch(error) { toast(error.message||"Could not create the workspace.",true); }
  finally { setBusy(btn,false); }
}
function navTo(tab) {
  activeReportHistory=null;reportHistoryLoadSequence++;
  activeCsvPreflight=null;csvPreflightSequence++;
  state.tab=tab;
  document.querySelectorAll(".ag-nav-item").forEach(btn=>{const active=btn.dataset.tab===tab;btn.classList.toggle("active",active);if(active)btn.setAttribute("aria-current","page");else btn.removeAttribute("aria-current");});
  renderWorkspace();
}
function statCard(label,value,note) {
  return '<div class="ag-stat-card"><div class="ag-stat-label">'+esc(label)+'</div><div class="ag-stat-value">'+esc(value)+'</div><div class="ag-stat-note">'+esc(note)+'</div></div>';
}
function empty(title,copy) {
  return '<div class="ag-empty"><strong>'+esc(title)+'</strong>'+esc(copy)+'</div>';
}
function renderWorkspace() {
  showSection("workspace");
  syncWorkspaceSelectors();
  syncWorkspaceIdentity();
  document.querySelectorAll(".ag-nav-item").forEach(btn=>{const active=btn.dataset.tab===state.tab;btn.classList.toggle("active",active);if(active)btn.setAttribute("aria-current","page");else btn.removeAttribute("aria-current");});
  const views={overview:renderOverview,clients:renderClients,data:renderDataStudio,reports:renderReports,monitoring:renderMonitoring,api:renderApi};
  const content=$("workspaceContent");
  content.innerHTML=(views[state.tab]||renderOverview)();
  content.setAttribute("aria-busy","false");
  const tabLabels={overview:"Overview",clients:"Clients",data:"Data Studio",reports:"Reports",monitoring:"Monitoring",api:"API and billing"};
  const announcement=$("workspaceAnnouncement");
  if(announcement)announcement.textContent=(tabLabels[state.tab]||"Workspace")+" view loaded.";
  if(state.tab==="api") refreshBillingStatus();
  if(state.tab==="monitoring") refreshMonitoringEvents().catch(error=>toast(error.message||"Could not load monitoring history.",true));
}
function renderOverview() {
  const readyImports=state.imports.filter(x=>x.import_status==="completed").length;
  const pendingSources=state.sources.filter(x=>x.permission_status!=="authorized").length;
  const onboarding=buildAgencyOnboardingProgress({
    clients:state.clients,
    datasets:state.datasets,
    imports:state.imports,
    reports:state.reports,
    reportEvents:state.reportEvents
  });
  const setupSteps=onboarding.steps;
  const setupDone=onboarding.completedCount;
  const setupPercent=onboarding.percent;
  const deliveryCopy=onboarding.hasCurrentGeneratedReport
    ?"A current approval is linked to the latest generated Evidence Passport."
    :state.reports.some(report=>!isMonitoringRule(report))
      ?"Your brief is saved. Review the evidence, approve the current snapshot and generate its Evidence Passport to complete setup."
      :"Once your report brief is saved, review the evidence and generate an approved client report.";
  const onboardingHtml='<div class="ag-section-card ag-onboarding"><div class="ag-section-title"><div><h4>Your first evidence-backed report</h4><small>'+setupDone+' of '+onboarding.total+' setup steps complete</small></div><span class="ag-pill">'+setupDone+'/'+onboarding.total+'</span></div><div class="ag-onboard-track"><span style="width:'+setupPercent+'%"></span></div><div class="ag-onboard-list">'+setupSteps.map((step,index)=>'<div class="ag-onboard-step '+(step.done?'is-done':'')+'"><span class="ag-onboard-index">'+(step.done?'&#10003;':String(index+1).padStart(2,"0"))+'</span><div><b>'+esc(step.title)+'</b><small>'+esc(step.copy)+'</small></div><button class="ag-button ag-button-quiet" data-action="'+step.action+'" type="button">'+(step.done?'Review':'Continue')+' &rarr;</button></div>').join("")+'</div><p class="ag-help">'+esc(deliveryCopy)+'</p></div>';
  return `
    <div class="ag-view-head"><div><h3>Workspace overview</h3><p>Your client portfolio, structured datasets and recent research activity.</p></div><span class="ag-pill">PRIVATE WORKSPACE</span></div>
    ${onboardingHtml}
    <div class="ag-card-grid">
      ${statCard("CLIENTS",state.clients.length,"Managed in this workspace")}
      ${statCard("DATASETS",state.datasets.length,"Customer-owned collections")}
      ${statCard("DATA RECORDS",state.recordCount>=500?"500+":String(state.recordCount),state.recordCount>=500?"At least 500 loaded; more may exist":"Stored aggregate records")}
      ${statCard("COMPLETED IMPORTS",readyImports,"Validated CSV import jobs")}
    </div>
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Recent data activity</h4><small>${state.imports.length} recent imports</small></div>
        ${state.imports.length?'<div class="ag-activity">'+state.imports.slice(0,5).map(x=>'<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(x.file_name)+'</strong><small>'+formatDate(x.created_at)+' · '+Number(x.imported_rows||0)+' imported · '+Number(x.validation_report?.duplicate_rows_skipped||0)+' duplicates skipped · '+Number(x.rejected_rows||0)+' rejected</small></div><span class="ag-pill '+(x.import_status==="completed"?"":"warn")+'">'+esc(x.import_status)+'</span></div>').join("")+'</div>':empty("No imports yet","Create a dataset and upload an aggregate CSV to start building your customer data history.")}
      </div>
      <div class="ag-section-card"><div class="ag-section-title"><h4>Data governance</h4><span class="ag-pill">ACTIVE</span></div>
        <div class="ag-activity">
          <div class="ag-activity-row"><div class="ag-activity-main"><strong>Tenant separation</strong><small>Organization and workspace-scoped access policies</small></div><span class="ag-pill">On</span></div>
          <div class="ag-activity-row"><div class="ag-activity-main"><strong>Metric dictionary</strong><small>${state.metrics.length} defined metric types</small></div><span class="ag-pill">On</span></div>
          <div class="ag-activity-row"><div class="ag-activity-main"><strong>Raw post retention</strong><small>Customer CSV imports store normalized metrics only</small></div><span class="ag-pill">Off</span></div>
          <div class="ag-activity-row"><div class="ag-activity-main"><strong>Source permission review</strong><small>${pendingSources} source connection requests not authorized</small></div><span class="ag-pill warn">Review</span></div>
        </div>
      </div>
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Start a workflow</h4><small>Choose the next action</small></div>
      <div class="ag-form-row">
        <button class="ag-button ag-button-secondary" data-action="go-clients" type="button">＋ Add a client</button>
        <button class="ag-button ag-button-secondary" data-action="go-data" type="button">＋ Create a dataset</button>
      </div>
    </div>`;
}
function renderClients() {
  const rows=state.clients.map(c=>'<tr><td><b>'+esc(c.name)+'</b><small>'+esc(c.website||"No website added")+'</small></td><td>'+esc(c.industry||"—")+'</td><td>'+esc(c.market_region||"—")+'</td><td>'+formatDate(c.created_at)+'</td></tr>').join("");
  return `
    <div class="ag-view-head"><div><h3>Client portfolio</h3><p>Keep each brand or customer organized inside your agency workspace.</p></div><span class="ag-pill">${state.clients.length} CLIENTS</span></div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Add a client</h4><small>Private to your organization</small></div>
      <form id="clientForm" class="ag-inline-form">
        <label class="ag-field">Client or brand name<input name="name" required placeholder="e.g. Meridian Foods"></label>
        <label class="ag-field">Website<input name="website" type="url" placeholder="https://example.com"></label>
        <label class="ag-field">Industry<input name="industry" placeholder="Consumer goods"></label>
        <label class="ag-field">Market region<input name="market_region" placeholder="India / Maharashtra"></label>
        <div class="span-two ag-form-actions"><span class="ag-help">Client records are separated by organization and workspace.</span><button class="ag-button ag-button-primary" type="submit">Add client →</button></div>
      </form>
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Your clients</h4><small>Name, category and market</small></div>
      ${rows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Client</th><th>Industry</th><th>Region</th><th>Added</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty("No clients added","Create your first client to start organizing research and datasets by brand.")}
    </div>`;
}
function metricOptions() {
  return state.metrics.map(m=>'<option value="'+esc(m.metric_key)+'">'+esc(m.display_name)+' · '+esc(m.metric_key)+'</option>').join("");
}
function datasetOptions() {
  return state.datasets.map(d=>'<option value="'+esc(d.dataset_id)+'">'+esc(d.name)+'</option>').join("");
}
function clientOptions(includeAll=false) {
  return (includeAll?'<option value="">No specific client</option>':"")+state.clients.map(c=>'<option value="'+esc(c.client_id)+'">'+esc(c.name)+'</option>').join("");
}
function renderDataStudio() {
  const dsRows=state.datasets.map(d=>'<tr><td><b>'+esc(d.name)+'</b><small>'+esc(d.dataset_kind)+' · '+esc(d.status)+'</small></td><td>'+esc(d.client_id? (state.clients.find(c=>c.client_id===d.client_id)?.name||"Client"):"Workspace")+'</td><td>'+formatDate(d.created_at)+'</td><td><button class="ag-button ag-button-quiet" data-action="export-dataset" data-id="'+esc(d.dataset_id)+'" type="button">Export up to 500 latest rows</button></td></tr>').join("");
  const importRows=state.imports.map(i=>{
    const datasetName=state.datasets.find(d=>d.dataset_id===i.dataset_id)?.name||"Dataset";
    const duplicateCount=Number(i.validation_report?.duplicate_rows_skipped||0);
    const statusClass=i.import_status==="completed"?"":"warn";
    return '<tr><td><b>'+esc(i.file_name)+'</b><small>'+esc(datasetName)+' · '+formatDate(i.created_at)+'</small></td><td><span class="ag-pill '+statusClass+'">'+esc(i.import_status)+'</span></td><td>'+Number(i.imported_rows||0)+'</td><td>'+duplicateCount+'</td><td>'+Number(i.rejected_rows||0)+'</td></tr>';
  }).join("");
  return `
    <div class="ag-view-head"><div><h3>Data studio</h3><p>Create structured datasets and import customer-owned aggregate metrics.</p></div><span class="ag-pill">SCHEMA VALIDATED</span></div>
    <div class="ag-import-note"><span>✳</span><div><b>Upload aggregate data only.</b> The import accepts a normalized CSV template. Unknown columns are discarded; raw post text, captions, comments, passwords and access tokens are never saved. Imported rows are marked customer-owned and are not treated as independently verified. <button class="ag-text-button" type="button" data-action="download-demo-csv">Download synthetic demo CSV ↓</button> <span class="ag-help">18 fabricated rows for workflow testing only; not real performance data.</span></div></div>
    <section class="ag-data-import-guide" id="dataStudioImportGuide" aria-labelledby="dataStudioImportGuideTitle">
      <div class="ag-data-import-guide-head">
        <div><span class="ag-kicker">FIRST IMPORT</span><h4 id="dataStudioImportGuideTitle">Start with these three steps</h4><small>Prepare your source before importing it into a workspace dataset.</small></div>
        <button class="ag-button ag-button-secondary" type="button" data-action="download-template">Download full CSV template <span>↓</span></button>
      </div>
      <ol class="ag-data-import-steps">
        <li><span class="ag-data-import-step-index">01</span><div><b>Set the scope</b><small>Create a dataset and attach it to a client when the observations belong to that engagement. Keep unrelated sources or reporting scopes separate.</small></div></li>
        <li><span class="ag-data-import-step-index">02</span><div><b>Prepare aggregate observations</b><small>Use one row per entity, metric and period. Keep the platform, metric key, numeric value, unit, dates and data scope explicit. Add source references and sample sizes where available.</small></div></li>
        <li><span class="ag-data-import-step-index">03</span><div><b>Review before confirming</b><small>Choose the CSV to run a browser-local preflight. Inspect rejected rows, duplicates, rights, permitted uses, expiry and optional geography before you confirm the import.</small></div></li>
      </ol>
      <p class="ag-data-import-guide-note"><b>Sharing boundary:</b> blank permitted-use values default to workspace analysis only; client reporting must be explicit. Geographic permission does not grant record-level sharing rights. Only import data you are authorized to provide, and never include raw post text, captions, comments, credentials or access tokens.</p>
    </section>
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Create a dataset</h4><small>Customer-owned</small></div>
        <form id="datasetForm">
          <label class="ag-field">Dataset name<input name="name" required placeholder="e.g. Q4 Instagram performance"></label>
          <label class="ag-field">Client<select name="client_id" class="ag-select"><option value="">Workspace-level dataset</option>${clientOptions()}</select></label>
          <label class="ag-field">Description<textarea name="description" placeholder="Scope, source and reporting period"></textarea></label>
          <div class="ag-form-actions"><span class="ag-help">License or provider datasets require separate review.</span><button class="ag-button ag-button-primary" type="submit">Create dataset →</button></div>
        </form>
      </div>
      <div class="ag-section-card"><div class="ag-section-title"><h4>Import aggregate CSV</h4><small>Up to 2,000 rows per file</small></div>
        ${state.datasets.length?'<form id="importForm"><label class="ag-field">Target dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><div class="ag-field"><label for="csvImportFile">CSV file</label><div class="ag-drop"><input id="csvImportFile" type="file" name="file" accept=".csv,text/csv" required><div class="ag-help" style="margin-top:8px">Choose a file for local preflight. Nothing is imported until you confirm. Blank permitted_uses defaults to workspace_analysis only; client reporting requires an explicit client_reporting value. Geographic permission never grants record-level sharing rights.</div></div></div><div id="csvPreflight" class="ag-csv-preflight" hidden aria-live="polite"></div><div class="ag-form-actions"><button class="ag-text-button" type="button" data-action="download-template">Download CSV template ↓</button><button class="ag-button ag-button-primary" id="importSubmitButton" type="submit" disabled>Review a CSV first</button></div></form>':empty("Create a dataset first","Once you create a dataset, this panel will let you import an aggregate CSV.")}
      </div>
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Datasets</h4><small>${state.datasets.length} collections</small></div>
      ${dsRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Dataset</th><th>Client</th><th>Created</th><th>Action</th></tr></thead><tbody>'+dsRows+'</tbody></table></div>':empty("No datasets yet","Create a customer-owned dataset before importing metrics.")}
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Import history</h4><small>${state.imports.length} recent jobs</small></div>
      ${importRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>File / dataset</th><th>Status</th><th>Imported</th><th>Duplicates skipped</th><th>Rejected</th></tr></thead><tbody>'+importRows+'</tbody></table></div>':empty("No imports yet","Every upload will appear here with its accepted, duplicate and rejected row counts.")}
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Metric dictionary</h4><small>Platform-specific definitions preserved</small></div>
      <div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Metric</th><th>Unit</th><th>Denominator</th><th>Cross-platform comparison</th></tr></thead><tbody>${state.metrics.map(m=>'<tr><td><b>'+esc(m.display_name)+'</b><small>'+esc(m.metric_key)+'</small></td><td>'+esc(m.unit_family)+'</td><td>'+esc(m.denominator||"—")+'</td><td><span class="ag-pill warn">Not assumed</span></td></tr>').join("")}</tbody></table></div>
    </div>`;
}
function isMonitoringRule(report) {
  return report?.report_config?.schema === "sil/monitoring-rule/v1"
    && report?.report_config?.monitoring_rule
    && typeof report.report_config.monitoring_rule === "object";
}
function getMonitoringRules() {
  return state.reports.filter(isMonitoringRule);
}
function renderReports() {
  const reportRows=state.reports.filter(r=>!isMonitoringRule(r));
  const rows=reportRows.map(r=>'<tr><td><b>'+esc(r.report_name)+'</b><small>'+esc(r.report_type)+'</small></td><td>'+esc(r.report_status)+'</td><td>'+formatDate(r.created_at)+'</td><td>'+esc(r.report_config?.dataset_name||"—")+'</td><td><div class="ag-report-actions"><button class="ag-button ag-button-secondary" data-action="open-client-workflow" data-id="'+esc(r.report_id)+'" type="button">Review evidence</button><button class="ag-button ag-button-primary" data-action="generate-report" data-id="'+esc(r.report_id)+'" type="button">Generate client report →</button><button class="ag-button ag-button-quiet" data-action="view-report-history" data-id="'+esc(r.report_id)+'" type="button">Version history</button></div></td></tr>').join("");
  return `
    <div class="ag-view-head"><div><h3>Research reports</h3><p>Review the evidence behind each report, approve the current dataset snapshot, then deliver a client-ready report with its Evidence Passport.</p></div><span class="ag-pill">${reportRows.length} REPORTS</span></div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Create a report brief</h4><small>Saved as a draft</small></div>
      ${state.datasets.length?'<form id="reportForm" class="ag-inline-form"><label class="ag-field">Report name<input name="report_name" required placeholder="e.g. Monthly brand performance"></label><label class="ag-field">Report type<select name="report_type" class="ag-select"><option value="brand_performance">Brand performance</option><option value="competitor_intelligence">Competitor intelligence</option><option value="category_trends">Category trends</option><option value="creator_be    <section class="ag-passport-verifier-card" id="passportVerifierHandoff" aria-labelledby="passportVerifierTitle">
      <div class="ag-passport-verifier-heading">
        <div><span class="ag-kicker">AFTER REPORT GENERATION</span><h4 id="passportVerifierTitle">Verify the Evidence Passport</h4><small>Check the downloaded JSON locally before you hand it to someone else.</small></div>
        <span class="ag-pill">ON-DEVICE</span>
      </div>
      <p>Open the Passport JSON included with a generated report in the local verifier. It recomputes the ordered-record manifest SHA-256, reconstructs and checks the original Evidence Passport dossier digest, validates the report-version receipt digest when its required fields are present, and checks the record count. The selected file stays on this device; the verifier does not upload it.</p>
      <div class="ag-passport-verifier-limit"><b>What this does not prove:</b> source-platform authenticity, the original CSV, legal data rights, the issuer or author identity, or a digital signature. A matching digest is an internal-consistency check, not a tamper-proof certificate.</div>
      <a class="ag-button ag-button-secondary" href="/verify.html">Open local Passport verifier <span aria-hidden="true">↗</span></a>
    </section>
nchmark">Creator benchmark</option><option value="custom_research">Custom research</option></select></label><label class="ag-field span-two">Dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><label class="ag-field span-two">Business question<input name="business_question" maxlength="500" placeholder="e.g. Which content themes are associated with stronger qualified enquiries?"></label><label class="ag-field">Primary brand/entity name<input name="primary_entity" maxlength="100" placeholder="Must match entity name in the dataset"></label><label class="ag-field">Competitor names<input name="competitor_names" maxlength="800" placeholder="Comma-separated; max 8"></label><div class="span-two ag-form-actions"><span class="ag-help">Competitor comparisons require exact metric, platform, unit, scope, method and period matches. Reviews and outcomes are stored as private audit events.</span><button class="ag-button ag-button-primary" type="submit">Save client brief →</button></div></form>':empty("No dataset available","Create a dataset in Data Studio before saving a report brief.")}
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Saved report briefs</h4><small>Approval is bound to the current dataset snapshot</small></div>
      <p class="ag-help">A report can be delivered only after an analyst approves the exact dataset and brief. New imports or edits reset that approval, so the current version must be reviewed again.</p>
      ${rows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Report</th><th>Status</th><th>Created</th><th>Dataset</th><th>Actions</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty("No saved reports","Create a report brief to store the scope and dataset for future analysis.")}
    </div>
    <div class="ag-section-card" id="reportHistoryPanel" hidden aria-live="polite"></div>`;
}

function latestMonitoringAlertEvents() {
  return latestMonitoringAlertState(state.monitorEvents);
}
async function refreshMonitoringEvents() {
  if(!state.organization?.org_id||!state.workspace?.workspace_id)return;
  const select="audit_event_id,actor_subject,action,target_type,target_id,metadata,occurred_at";
  const [alerts,runs,members]=await Promise.all([
    query(neon.from("audit_events").select(select).eq("org_id",state.organization.org_id)
      .eq("workspace_id",state.workspace.workspace_id).eq("target_type","monitoring_alert")
      .order("occurred_at",{ascending:false}).limit(500)),
    query(neon.from("audit_events").select(select).eq("org_id",state.organization.org_id)
      .eq("workspace_id",state.workspace.workspace_id).eq("target_type","monitoring_rule")
      .order("occurred_at",{ascending:false}).limit(500)),
    query(neon.from("workspace_members").select("user_subject,member_role")
      .eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id)
      .order("member_role",{ascending:true}).limit(200))
  ]);
  state.monitorEvents=[...alerts,...runs].sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  state.monitorMembers=members;
  state.currentMemberRole=String(members.find(member=>String(member.user_subject)===String(state.user?.id||""))?.member_role||"");
  syncWorkspaceIdentity();
  if(state.tab==="monitoring") $("workspaceContent").innerHTML=renderMonitoring();
}
async function getMonitoringBridgeHeaders(json=false) {
  return billingAuthHeaders(json?{"Content-Type":"application/json"}:{});
}
async function fetchMonitoringBridgeRequest(requestId) {
  if(!MONITORING_BRIDGE_ENABLED) throw new Error("The isolated staging bridge has not been deployed yet.");
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId) throw new Error("Select an authenticated workspace first.");
  const headers=await getMonitoringBridgeHeaders(false);
  assertWorkspaceContext(context);
  const params=new URLSearchParams({
    org_id:context.orgId,
    workspace_id:context.workspaceId,
    request_id:requestId
  });
  const response=await fetch(MONITORING_BRIDGE_URL+"?"+params.toString(),{
    method:"GET",headers,credentials:"omit",cache:"no-store"
  });
  const data=await response.json().catch(()=>({}));
  assertWorkspaceContext(context);
  if(!response.ok) throw new Error(data.error||"Could not read the staging request status.");
  state.monitoringBridgeRequest={
    ...data,source_org_id:context.orgId,source_workspace_id:context.workspaceId
  };
  if(state.tab==="monitoring") $("workspaceContent").innerHTML=renderMonitoring();
  return data;
}
async function submitMonitoringBridgeRule(form) {
  if(!MONITORING_BRIDGE_ENABLED) throw new Error("The isolated staging bridge is not deployed yet. No request has been sent.");
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId) throw new Error("Select an authenticated workspace first.");
  const fd=new FormData(form);
  const body={
    org_id:context.orgId,
    workspace_id:context.workspaceId,
    idempotency_key:form.dataset.idempotencyKey||(form.dataset.idempotencyKey=crypto.randomUUID()),
    rule_name:String(fd.get("rule_name")||"Synthetic staging watch").trim(),
    threshold_percent:Number(fd.get("threshold_percent")),
    direction:String(fd.get("direction")||"either"),
    baseline_periods:Number(fd.get("baseline_periods")||3),
    minimum_sample_size:Number(fd.get("minimum_sample_size")||30),
    cadence:String(fd.get("cadence")||"daily")
  };
  const button=form.querySelector('button[type="submit"]');
  setBusy(button,true,"Sending synthetic rule…");
  try {
    const headers=await getMonitoringBridgeHeaders(true);
    assertWorkspaceContext(context);
    const response=await fetch(MONITORING_BRIDGE_URL,{
      method:"POST",headers,body:JSON.stringify(body),credentials:"omit",cache:"no-store"
    });
    const data=await response.json().catch(()=>({}));
    assertWorkspaceContext(context);
    if(!response.ok) throw new Error(data.error||"The synthetic staging request could not be submitted.");
    state.monitoringBridgeRequest={
      ...data,source_org_id:context.orgId,source_workspace_id:context.workspaceId,
      runs:[],alerts:[]
    };
    await fetchMonitoringBridgeRequest(data.request_id);
    delete form.dataset.idempotencyKey;
    toast(data.idempotent_replay?"Existing staging request restored.":"Synthetic staging request queued.");
  } finally {
    setBusy(button,false);
  }
}
function renderMonitoring() {
  const rules=getMonitoringRules();
  const alerts=latestMonitoringAlertEvents();
  const openAlerts=alerts.filter(item=>item.status==="open");
  const reviewedAlerts=alerts.filter(item=>item.status==="reviewed");
  const resolvedAlerts=alerts.filter(item=>item.status==="resolved");
  const ruleRows=rules.map(rule=>{
    const config=rule.report_config.monitoring_rule||{};
    const dataset=state.datasets.find(item=>item.dataset_id===config.dataset_id);
    const cadence=config.cadence||"manual";
    const status=rule.report_status==="archived"?"Paused":cadence==="manual"?"Manual":"Schedule saved · automation pending";
    const statusClass=rule.report_status==="archived"?"warn":"";
    const cadenceLabel=cadence==="daily"?"Daily · 09:00 workspace time":cadence==="weekly"?"Weekly · Monday 09:00 workspace time":"Manual only";
    const runButton=rule.report_status==="archived"?"":'<button class="ag-button ag-button-primary" data-action="run-monitoring-rule" data-id="'+esc(rule.report_id)+'" type="button">Run check now</button>';
    const toggle=rule.report_status==="archived"
      ?'<button class="ag-button ag-button-quiet" data-action="resume-monitoring-rule" data-id="'+esc(rule.report_id)+'" type="button">Resume</button>'
      :'<button class="ag-button ag-button-quiet" data-action="pause-monitoring-rule" data-id="'+esc(rule.report_id)+'" type="button">Pause</button>';
    return '<tr><td><b>'+esc(rule.report_name)+'</b><small>'+esc(config.metric_key||"Metric")+' · '+esc(config.entity_filter||"All entities")+'</small></td>'
      +'<td>'+esc(dataset?.name||config.dataset_name||"Dataset unavailable")+'</td>'
      +'<td>'+esc(Number(config.threshold_percent||0))+'% · '+esc(config.direction||"either")+'</td>'
      +'<td>'+esc(cadenceLabel)+'</td><td><span class="ag-pill '+statusClass+'">'+esc(status)+'</span></td>'
      +'<td><div class="ag-report-actions">'+runButton+toggle+'</div></td></tr>';
  }).join("");
  const memberOptions=state.monitorMembers.map(member=>{
    const subject=String(member.user_subject||"");
    const role=String(member.member_role||"member");
    const label=subject===String(state.user?.id||"")
      ?(state.user?.email||"Current user")+" · "+role
      :"Member "+subject.slice(0,8)+"… · "+role;
    return '<option value="'+esc(subject)+'">'+esc(label)+'</option>';
  }).join("");
  const alertCard=item=>{
    const m=item.event.metadata||{}, alert=m.alert||{};
    const pct=Number(alert.change_percent||0);
    const statusLabel=item.status==="open"?"Needs review":item.status==="reviewed"?"Reviewed":"Resolved";
    const statusClass=item.status==="open"?"warn":"";
    const severity=String(alert.severity||"low");
    const severityClass=["low","medium","high"].includes(severity)?severity:"low";
    const reviewNote=item.statusEvent?.metadata?.notes||"";
    const assignment=item.assignmentEvent?.metadata||{};
    const outcome=item.outcomeEvent?.metadata||{};
    const assignedLabel=assignment.assigned_label||assignment.assigned_subject||"Not assigned";
    const assignmentForm=state.monitorMembers.length
      ?'<form data-monitoring-form="assignment" data-alert-id="'+esc(item.id)+'" class="ag-inline-form"><label class="ag-field">Assign analyst<select class="ag-select" name="assigned_subject" required><option value="">Select workspace member</option>'+memberOptions+'</select></label><button class="ag-button ag-button-secondary" type="submit">Save assignment</button></form>'
      :'<p class="ag-help">No workspace members are available for assignment.</p>';
    const outcomeForm='<form data-monitoring-form="outcome" data-alert-id="'+esc(item.id)+'" class="ag-inline-form">'
      +'<label class="ag-field">Outcome status<select class="ag-select" name="outcome" required><option value="">Select outcome</option><option value="achieved">Achieved</option><option value="partially_achieved">Partially achieved</option><option value="not_achieved">Not achieved</option><option value="inconclusive">Inconclusive</option></select></label>'
      +'<label class="ag-field">Measured metric<input name="metric" maxlength="120" required placeholder="e.g. Weekly qualified enquiries"></label>'
      +'<label class="ag-field">Baseline value<input name="baseline" type="number" min="0" step="any" required></label>'
      +'<label class="ag-field">Current value<input name="current" type="number" min="0" step="any" required></label>'
      +'<label class="ag-field">Measured on<input name="measured_on" type="date" required></label>'
      +'<label class="ag-field">Analyst notes<textarea name="notes" maxlength="2000" placeholder="Context, source and limitations"></textarea></label>'
      +'<div class="span-two ag-form-actions"><span class="ag-help">A before/after result is recorded as reported feedback; it does not prove causation.</span><button class="ag-button ag-button-secondary" type="submit">Record outcome</button></div>'
      +'</form>';
    const outcomeSummary=item.outcomeEvent
      ?'<p class="ag-monitor-review-note"><b>Latest outcome:</b> '+esc(outcome.outcome||"—")+' · '+esc(outcome.metric||"Metric")+' · '+esc(outcome.baseline??"—")+' → '+esc(outcome.current??"—")+' · '+esc(outcome.measured_on||"")+'</p>'
      :"";
    const actions=item.status==="resolved"?"":item.status==="reviewed"
      ?'<button class="ag-button ag-button-quiet" data-action="resolve-monitoring-alert" data-id="'+esc(item.id)+'" type="button">Resolve</button>'
      :'<button class="ag-button ag-button-secondary" data-action="review-monitoring-alert" data-id="'+esc(item.id)+'" type="button">Mark reviewed</button><button class="ag-button ag-button-quiet" data-action="resolve-monitoring-alert" data-id="'+esc(item.id)+'" type="button">Resolve</button>';
    return '<article class="ag-monitor-alert"><div class="ag-monitor-alert-head"><div><span class="ag-kicker">'+esc(alert.platform||"Source")+' · '+esc(alert.metricKey||"Metric")+'</span><h5>'+esc(alert.entity_name||alert.entityKey||"Entity")+'</h5><p>'+esc(alert.latest_period?.start||"")+" to "+esc(alert.latest_period?.end||"")+'</p></div><span class="ag-pill '+statusClass+'">'+statusLabel+'</span><span class="ag-monitor-severity '+severityClass+'">'+severity.toUpperCase()+' MOVEMENT</span></div>'
      +'<div class="ag-monitor-alert-stats"><div><small>BASELINE</small><b>'+esc(alert.baseline_value??"—")+' '+esc(alert.metric_unit||"")+'</b></div><div><small>LATEST</small><b>'+esc(alert.latest_value??"—")+' '+esc(alert.metric_unit||"")+'</b></div><div><small>MOVEMENT</small><b>'+(pct>0?"+":"")+esc(pct.toFixed(2))+'%</b></div></div>'
      +'<p class="ag-help">'+esc(alert.reason||"The configured threshold was crossed.")+' '+(alert.confidence==="supported_for_review"?"Sample-size checks passed for the selected periods.":"Review source quality before acting.")+'</p>'
      +'<p class="ag-help">Severity is relative to the configured threshold; business impact has not been assessed.</p>'
      +(reviewNote?'<p class="ag-monitor-review-note"><b>Latest review:</b> '+esc(reviewNote)+'</p>':"")
      +'<p class="ag-help"><b>Assigned analyst:</b> '+esc(assignedLabel)+(assignment.assigned_role?" · "+esc(assignment.assigned_role):"")+'</p>'
      +(outcomeSummary||"")+'<div class="ag-report-actions">'+actions+'</div>'
      +'<div class="ag-section-card"><div class="ag-section-title"><h4>Ownership</h4><small>Workspace members only</small></div>'+assignmentForm+'</div>'
      +'<div class="ag-section-card"><div class="ag-section-title"><h4>Outcome feedback</h4><small>Append-only measurement history</small></div>'+outcomeForm+'</div></article>';
  };
  const bridgeRequest=state.monitoringBridgeRequest
    &&state.monitoringBridgeRequest.source_org_id===state.organization?.org_id
    &&state.monitoringBridgeRequest.source_workspace_id===state.workspace?.workspace_id
      ?state.monitoringBridgeRequest:null;
  const currentBridgeMember=state.monitorMembers.find(member=>String(member.user_subject)===String(state.user?.id||""));
  const bridgeRoleAllowed=["workspace_admin","analyst"].includes(String(currentBridgeMember?.member_role||""));
  const bridgeAvailable=MONITORING_BRIDGE_ENABLED&&bridgeRoleAllowed;
  const bridgeUnavailableText=!MONITORING_BRIDGE_ENABLED
    ?"Bridge deployment pending. No request will be sent until the isolated service is deployed."
    :"Only workspace administrators and analysts can submit staging requests.";
  const bridgeRunCount=Array.isArray(bridgeRequest?.runs)?bridgeRequest.runs.length:0;
  const bridgeAlertCount=Array.isArray(bridgeRequest?.alerts)?bridgeRequest.alerts.length:0;
  const bridgeResult=bridgeRequest
    ?'<div class="ag-monitor-review-note"><b>Staging request:</b> '+esc(bridgeRequest.rule_name||"Synthetic watch")+' · '+esc(bridgeRequest.status||"scheduled")+' · '+esc(bridgeRequest.schedule||"Schedule pending")+'<br><b>Runner history:</b> '+bridgeRunCount+' run(s), '+bridgeAlertCount+' alert(s)<br><small>Dataset: synthetic staging observations only · Request ID: '+esc(bridgeRequest.request_id||"")+'</small><p><button class="ag-button ag-button-quiet" data-action="refresh-monitoring-staging" data-id="'+esc(bridgeRequest.request_id||"")+'" type="button">Refresh staging status</button></p></div>'
    :"";
  const recentRuns=state.monitorEvents.filter(event=>event.target_type==="monitoring_rule"&&event.action==="monitoring.run.completed").slice(0,8);
  const runRows=recentRuns.map(event=>{
    const m=event.metadata||{};
    return '<tr><td>'+formatDate(event.occurred_at)+'</td><td>'+esc(m.rule_name||"Monitoring rule")+'</td><td>'+Number(m.series_evaluated||0)+'</td><td>'+Number(m.new_alerts||0)+'</td><td>'+Number(m.insufficient_series||0)+'</td></tr>';
  }).join("");
  const metricOptions=state.metrics.map(metric=>'<option value="'+esc(metric.metric_key)+'">'+esc(metric.display_name||metric.metric_key)+' · '+esc(metric.metric_key)+'</option>').join("");
  return '<div class="ag-view-head"><div><h3>Intelligence monitoring</h3><p>Persist client-scoped watch rules, evaluate approved aggregate observations and maintain a reviewable alert history.</p></div><span class="ag-pill">WORKSPACE SCOPED</span></div>'
    +'<div class="ag-monitor-notice"><b>Scheduling status:</b> rules and intended cadence are saved in this workspace. Automatic background execution is not enabled yet; use <b>Run check now</b> until a dedicated staging scheduler and least-privilege database role are configured. No live source collection is performed by this module.</div>'
    +'<div class="ag-card-grid">'+statCard("WATCH RULES",rules.length,"Saved in this workspace")+statCard("OPEN SIGNALS",openAlerts.length,"Awaiting analyst review")+statCard("REVIEWED",reviewedAlerts.length,"Review event recorded")+statCard("RESOLVED",resolvedAlerts.length,"Resolution event recorded")+'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Create a monitoring rule</h4><small>Saved privately under this workspace</small></div>'
    +(state.datasets.length&&state.metrics.length?'<form id="monitorRuleForm" class="ag-inline-form">'
      +'<label class="ag-field">Rule name<input name="rule_name" required maxlength="100" placeholder="e.g. Meridian engagement watch"></label>'
      +'<label class="ag-field">Dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label>'
      +'<label class="ag-field">Metric<select name="metric_key" class="ag-select" required>'+metricOptions+'</select></label>'
      +'<label class="ag-field">Entity filter <small>(optional exact entity key or name)</small><input name="entity_filter" maxlength="120" placeholder="e.g. meridian-foods"></label>'
      +'<label class="ag-field">Threshold (%)<input name="threshold_percent" type="number" min="0.1" max="500" step="0.1" value="20" required></label>'
      +'<label class="ag-field">Alert direction<select name="direction" class="ag-select"><option value="either">Increase or decrease</option><option value="increase">Increase only</option><option value="decrease">Decrease only</option></select></label>'
      +'<label class="ag-field">Baseline periods<input name="baseline_periods" type="number" min="2" max="6" step="1" value="3" required></label>'
      +'<label class="ag-field">Minimum sample size<input name="minimum_sample_size" type="number" min="1" max="1000000" step="1" value="30" required></label>'
      +'<label class="ag-field">Intended cadence<select name="cadence" class="ag-select"><option value="manual">Manual checks only</option><option value="daily">Daily · 09:00 workspace time</option><option value="weekly">Weekly · Monday 09:00 workspace time</option></select></label>'
      +'<div class="span-two ag-form-actions"><span class="ag-help">A rule compares the latest period with the median of the preceding periods, while keeping platform, unit, entity, scope, method and dimensions separate.</span><button class="ag-button ag-button-primary" type="submit">Save monitoring rule →</button></div>'
      +'</form>':empty("No dataset or metric available","Create a dataset and confirm the metric dictionary before configuring monitoring."))
    +'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Isolated staging handoff</h4><small>Authenticated · synthetic only</small></div>'
    +'<p class="ag-help">Send a controlled test rule from this signed-in workspace to the separate staging runner. Only workspace administrators and analysts can submit. The bridge verifies your membership, but never copies your datasets, customer observations, client names or production monitoring rules. The test uses only fabricated Instagram post-view periods and is limited to 10 requests per user per day.</p>'
    +'<form id="monitorStagingBridgeForm" class="ag-inline-form">'
    +'<label class="ag-field">Staging test name<input name="rule_name" maxlength="100" value="Synthetic trend watch" required></label>'
    +'<label class="ag-field">Movement threshold (%)<input name="threshold_percent" type="number" min="0.1" max="500" step="0.1" value="20" required></label>'
    +'<label class="ag-field">Direction<select name="direction" class="ag-select"><option value="either">Increase or decrease</option><option value="increase">Increase only</option><option value="decrease">Decrease only</option></select></label>'
    +'<label class="ag-field">Baseline periods<input name="baseline_periods" type="number" min="2" max="6" step="1" value="3" required></label>'
    +'<label class="ag-field">Minimum sample size<input name="minimum_sample_size" type="number" min="1" max="1000000" step="1" value="30" required></label>'
    +'<label class="ag-field">Test cadence<select name="cadence" class="ag-select"><option value="daily">Daily · 09:00 India time</option><option value="weekly">Weekly · Monday 09:00 India time</option></select></label>'
    +'<div class="span-two ag-form-actions"><span class="ag-help">'+(bridgeAvailable?"This submits a synthetic-only rule to the isolated staging runner.":bridgeUnavailableText)+'</span><button class="ag-button ag-button-primary" type="submit" '+(bridgeAvailable?"":"disabled")+'>'+ (bridgeAvailable?"Send synthetic staging rule →":!MONITORING_BRIDGE_ENABLED?"Staging bridge not deployed":"Admin or analyst required")+'</button></div>'
    +'</form>'+bridgeResult
    +'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Saved watch rules</h4><small>'+rules.length+' rules</small></div>'
    +(rules.length?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Rule</th><th>Dataset</th><th>Movement</th><th>Cadence</th><th>Status</th><th>Actions</th></tr></thead><tbody>'+ruleRows+'</tbody></table></div>':empty("No monitoring rules yet","Create a rule to start building a durable, workspace-scoped signal history."))
    +'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Open alert queue</h4><small>'+openAlerts.length+' awaiting review</small></div>'
    +(openAlerts.length?openAlerts.map(alertCard).join(""):empty("No open alerts","Run a monitoring rule. New threshold crossings will appear here; repeated runs for the same rule and period will be deduplicated."))
    +'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Reviewed and resolved signals</h4><small>'+(reviewedAlerts.length+resolvedAlerts.length)+' records</small></div>'
    +([...reviewedAlerts,...resolvedAlerts].length?[...reviewedAlerts,...resolvedAlerts].map(alertCard).join(""):empty("No reviewed alerts","Analyst review and resolution actions are appended to the workspace audit log."))
    +'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Recent monitoring runs</h4><small>Append-only run history</small></div>'
    +(runRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Run date</th><th>Rule</th><th>Series checked</th><th>New alerts</th><th>Insufficient data</th></tr></thead><tbody>'+runRows+'</tbody></table></div>':empty("No runs yet","Run a saved rule to record its evaluation summary and period coverage."))
    +'</div>';
}
async function createMonitoringRule(form) {
  const fd=new FormData(form);
  const datasetId=String(fd.get("dataset_id")||"");
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset)throw new Error("Select a dataset for this rule.");
  const name=String(fd.get("rule_name")||"").trim();
  if(name.length<3||name.length>100)throw new Error("Rule name must be between 3 and 100 characters.");
  const rule=validateMonitoringRule({
    dataset_id:datasetId,metric_key:String(fd.get("metric_key")||""),
    entity_filter:String(fd.get("entity_filter")||""),
    threshold_percent:fd.get("threshold_percent"),direction:fd.get("direction"),
    baseline_periods:fd.get("baseline_periods"),minimum_sample_size:fd.get("minimum_sample_size"),
    cadence:fd.get("cadence"),enabled:true
  });
  const timezone=String(state.workspace?.timezone||"UTC");
  const scheduleSpec=rule.cadence==="daily"?"daily@09:00 "+timezone
    :rule.cadence==="weekly"?"weekly@Mon-09:00 "+timezone:null;
  const reportConfig={
    schema:"sil/monitoring-rule/v1",
    dataset_id:dataset.dataset_id,dataset_name:dataset.name,
    created_from:"agency_desk",
    monitoring_rule:{...rule,timezone,version:1}
  };
  await query(neon.from("saved_reports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,
    client_id:dataset.client_id||null,report_name:name,report_type:"custom_research",
    report_config:reportConfig,report_status:rule.cadence==="manual"?"draft":"scheduled",
    schedule_spec:scheduleSpec,created_by:state.user.id
  }).select("report_id").single());
  await loadWorkspace();
  navTo("monitoring");
  toast("Monitoring rule saved. Run it now to create the first evaluation record.");
}
async function refreshMonitoringRule(reportId) {
  await loadWorkspace();
  navTo("monitoring");
  return state.reports.find(item=>item.report_id===reportId);
}
async function setMonitoringRulePaused(reportId,paused) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!isMonitoringRule(report))throw new Error("Monitoring rule not found.");
  const nextStatus=paused?"archived":(report.report_config.monitoring_rule.cadence==="manual"?"draft":"scheduled");
  await query(neon.from("saved_reports").update({report_status:nextStatus})
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
    .eq("report_id",reportId).select("report_id").single());
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:paused?"monitoring.rule.paused":"monitoring.rule.resumed",
    target_type:"monitoring_rule",target_id:reportId,
    metadata:{schema:"sil/monitoring-event/v1",rule_name:report.report_name,report_status:nextStatus}
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await loadWorkspace();
  assertWorkspaceContext(context);
  navTo("monitoring");
}
async function loadMonitoringEvents() {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A verified workspace is required to load monitoring history.");
  const fields="audit_event_id,actor_subject,action,target_type,target_id,metadata,occurred_at";
  const [alertEvents,ruleEvents,members]=await Promise.all([
    query(neon.from("audit_events").select(fields).eq("org_id",state.organization.org_id)
      .eq("workspace_id",state.workspace.workspace_id).eq("target_type","monitoring_alert")
      .order("occurred_at",{ascending:false}).limit(500)),
    query(neon.from("audit_events").select(fields).eq("org_id",state.organization.org_id)
      .eq("workspace_id",state.workspace.workspace_id).eq("target_type","monitoring_rule")
      .order("occurred_at",{ascending:false}).limit(500)),
    query(neon.from("workspace_members").select("user_subject,member_role")
      .eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id)
      .order("member_role",{ascending:true}).limit(200))
  ]);
  assertWorkspaceContext(context);
  state.monitorEvents=[...alertEvents,...ruleEvents].sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  state.monitorMembers=members;
}
function deterministicMonitoringEventId(digest) {
  const hex=String(digest).slice(0,32).split("");
  if(hex.length!==32||hex.some(ch=>!/[0-9a-f]/i.test(ch)))throw new Error("Invalid alert fingerprint.");
  hex[12]="5";
  hex[16]="89ab"[parseInt(hex[16],16)&3];
  const value=hex.join("").toLowerCase();
  return value.slice(0,8)+"-"+value.slice(8,12)+"-"+value.slice(12,16)+"-"+value.slice(16,20)+"-"+value.slice(20);
}
async function runMonitoringRule(reportId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!isMonitoringRule(report))throw new Error("Monitoring rule not found.");
  if(report.report_status==="archived")throw new Error("This monitoring rule is paused.");
  const config=report.report_config.monitoring_rule;
  const dataset=state.datasets.find(item=>item.dataset_id===config.dataset_id);
  if(!dataset)throw new Error("The dataset connected to this rule is no longer available.");
  const result=await fetchReportRows(dataset.dataset_id,10000,context);
  assertWorkspaceContext(context);
  if(result.truncated)throw new Error("This dataset exceeds the 10,000-row evaluation cap. Narrow the dataset before running this rule.");
  const evaluated=evaluateMonitoringRule({rule:config,rows:result.rows,now:new Date()});
  await loadMonitoringEvents();
  assertWorkspaceContext(context);
  let newAlerts=0;
  for(const alert of evaluated.alerts){
    const alertIdentity=[
      report.report_id,alert.entityType,alert.entityKey,alert.platform,alert.metricKey,
      alert.metricUnit,alert.dataScope,alert.collectionMethod,alert.dimensions,
      config.threshold_percent,config.direction,alert.latestPeriod.start,alert.latestPeriod.end
    ].join("|");
    const alertKey=await sha256(alertIdentity);
    assertWorkspaceContext(context);
    const alertEventId=deterministicMonitoringEventId(alertKey);
    const existing=await query(neon.from("audit_events").select("audit_event_id")
      .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
      .eq("audit_event_id",alertEventId).limit(1));
    assertWorkspaceContext(context);
    if(existing.length)continue;
    const payload={
      alert_key:alertKey,rule_id:report.report_id,rule_name:report.report_name,
      dataset_id:dataset.dataset_id,entity_type:alert.entityType,entity_key:alert.entityKey,
      entity_name:alert.entityName,platform:alert.platform,metric_key:alert.metricKey,
      metric_unit:alert.metricUnit,data_scope:alert.dataScope,collection_method:alert.collectionMethod,
      baseline_value:alert.baselineValue,latest_value:alert.latestValue,change_absolute:alert.changeAbsolute,
      change_percent:alert.changePercent,threshold_percent:config.threshold_percent,
      direction:config.direction,signal_band:alert.signalBand,confidence:alert.confidence,
      severity:alert.severity,threshold_multiple:alert.thresholdMultiple,
      impact_assessment:alert.impactAssessment,
      dimensions:alert.dimensions,latest_period:alert.latestPeriod,
      baseline_periods:alert.baselinePeriods,reason:alert.reason
    };
    try {
      assertWorkspaceContext(context);
      await query(neon.from("audit_events").insert({
        audit_event_id:alertEventId,org_id:context.orgId,workspace_id:context.workspaceId,
        actor_subject:context.userId,action:"monitoring.alert.detected",target_type:"monitoring_alert",
        target_id:alertKey,metadata:{schema:"sil/monitoring-alert/v1",alert:payload}
      }).select("audit_event_id").single());
      assertWorkspaceContext(context);
      newAlerts+=1;
    } catch(error) {
      assertWorkspaceContext(context);
      const duplicate=await query(neon.from("audit_events").select("audit_event_id")
        .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
        .eq("audit_event_id",alertEventId).limit(1));
      assertWorkspaceContext(context);
      if(!duplicate.length)throw error;
    }
  }
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"monitoring.run.completed",target_type:"monitoring_rule",target_id:report.report_id,
    metadata:{
      schema:"sil/monitoring-run/v1",rule_name:report.report_name,dataset_id:dataset.dataset_id,
      evaluated_at:evaluated.evaluatedAt,series_evaluated:evaluated.totalSeries,
      candidate_alerts:evaluated.triggered,new_alerts:newAlerts,
      insufficient_series:evaluated.insufficient,excluded_rows:evaluated.excludedRows,
      invalid_rows:evaluated.invalidRows,periods_required:config.baseline_periods+1,
      synthetic_rows_included:0,live_collection_performed:false
    }
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await refreshMonitoringRule(reportId);
  assertWorkspaceContext(context);
  toast("Signal check complete: "+evaluated.totalSeries+" series evaluated; "+newAlerts+" new alert(s).");
}
async function recordMonitoringAlertAction(alertId,action) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  if(!["reviewed","resolved"].includes(action))throw new Error("Invalid alert action.");
  const note=window.prompt(action==="resolved"?"Add a resolution note (at least 10 characters):":"Add an analyst review note (at least 10 characters):");
  if(note===null)return;
  const notes=String(note).trim();
  if(notes.length<10||notes.length>1000)throw new Error("Notes must be between 10 and 1,000 characters.");
  const detection=state.monitorEvents.find(item=>item.target_type==="monitoring_alert"
    &&item.target_id===alertId&&item.action==="monitoring.alert.detected");
  if(!detection)throw new Error("The alert could not be found in this workspace.");
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:action==="reviewed"?"monitoring.alert.reviewed":"monitoring.alert.resolved",
    target_type:"monitoring_alert",target_id:alertId,
    metadata:{schema:"sil/monitoring-alert-review/v1",notes,alert_event_id:detection.audit_event_id,
      reviewer_label:state.user.email||"Workspace analyst"}
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await refreshMonitoringEvents();
  assertWorkspaceContext(context);
  toast(action==="reviewed"?"Alert review recorded.":"Alert resolution recorded.");
}

async function recordMonitoringAssignment(form) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const alertId=String(form.dataset.alertId||"");
  const detection=state.monitorEvents.find(item=>item.target_type==="monitoring_alert"
    &&item.target_id===alertId&&item.action==="monitoring.alert.detected");
  if(!detection)throw new Error("The alert could not be found in this workspace.");
  const fd=new FormData(form);
  const members=await query(neon.from("workspace_members").select("user_subject,member_role")
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).limit(200));
  assertWorkspaceContext(context);
  const assignment=validateMonitoringAssignment({assignedSubject:fd.get("assigned_subject")},members);
  const assignedMember=members.find(member=>String(member.user_subject)===assignment.assignedSubject);
  const assignedLabel=assignment.assignedSubject===String(state.user?.id||"")
    ?(state.user?.email||"Current user")
    :"Member "+assignment.assignedSubject.slice(0,8)+"…";
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"monitoring.alert.assigned",target_type:"monitoring_alert",target_id:alertId,
    metadata:{
      schema:"sil/monitoring-assignment/v1",alert_event_id:detection.audit_event_id,
      assigned_subject:assignment.assignedSubject,assigned_role:assignment.assignedRole,
      assigned_label:assignedLabel,assigned_at:new Date().toISOString()
    }
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await refreshMonitoringEvents();
  assertWorkspaceContext(context);
  toast("Alert assigned to a verified workspace member.");
}

async function recordMonitoringOutcome(form) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const alertId=String(form.dataset.alertId||"");
  const detection=state.monitorEvents.find(item=>item.target_type==="monitoring_alert"
    &&item.target_id===alertId&&item.action==="monitoring.alert.detected");
  if(!detection)throw new Error("The alert could not be found in this workspace.");
  const fd=new FormData(form);
  const outcome=validateOutcomeRecord({
    outcome:fd.get("outcome"),metric:fd.get("metric"),baseline:fd.get("baseline"),
    current:fd.get("current"),measuredOn:fd.get("measured_on"),notes:fd.get("notes")
  });
  const difference=outcome.current-outcome.baseline;
  const percent=outcome.baseline>0?Number((difference/outcome.baseline*100).toFixed(2)):null;
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"monitoring.alert.outcome_recorded",target_type:"monitoring_alert",target_id:alertId,
    metadata:{
      outcome_schema:"sil/monitoring-alert-outcome/v1",alert_event_id:detection.audit_event_id,
      ...outcome,measured_on:outcome.measuredOn,absolute_change:Number(difference.toFixed(4)),
      percent_change:percent,evidence_type:"analyst_reported_measurement",
      attribution_note:"This before/after measurement does not establish that the alert or any subsequent action caused the change."
    }
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await refreshMonitoringEvents();
  assertWorkspaceContext(context);
  toast("Alert outcome recorded in the workspace audit history.");
}
function renderApi() {
  return `
    <div class="ag-view-head"><div><h3>API & billing</h3><p>Usage-based data access is part of the product direction. Some commercial features remain in build.</p></div><span class="ag-pill warn">BETA SETUP</span></div>
    <div class="ag-section-card" id="billingPanel" style="margin-bottom:14px">
      <div class="ag-section-title"><h4>Agency Pilot subscription</h4><span class="ag-pill warn" id="billingStatusPill">Checking status</span></div>
      <p id="billingStatusCopy" class="ag-muted">Secure billing status is loading for this organization.</p>
      <div class="ag-form-row" style="margin-top:14px;align-items:center">
        <div><div class="ag-stat-label">MONTHLY SUBSCRIPTION</div><div class="ag-stat-value">₹4,999</div><div class="ag-stat-note">INR · monthly through Razorpay</div></div>
        <div style="display:flex;gap:9px;flex-wrap:wrap">
          <button class="ag-button ag-button-primary" id="billingStart" data-action="billing-start" type="button" disabled>Checking checkout… →</button>
          <button class="ag-button ag-button-secondary" id="billingCancel" data-action="billing-cancel" type="button" hidden>Cancel renewal</button>
        </div>
      </div>
      <p class="ag-help" id="billingDetails" aria-live="polite">Payment methods and mandates stay with Razorpay; SIL does not store card details.</p>
    </div>
    <div class="ag-api-card">
      <span class="ag-kicker">DATA ACCESS LAYER</span><h4>Your data belongs in your tools, too.</h4>
      <p>The database schema, source provenance, tenant boundaries and usage-event ledger are in place. Public API-key issuance, rate limiting and a developer portal remain disabled. Billing is handled by server-side routes; checkout stays disabled until Razorpay merchant settings are added.</p>
      <div class="ag-form-row"><div><div class="ag-stat-label">API gateway</div><div class="ag-stat-value" style="font-size:18px">Not enabled</div><div class="ag-stat-note">Private beta only</div></div><div><div class="ag-stat-label">Payment checkout</div><div class="ag-stat-value" style="font-size:18px">Server-side</div><div class="ag-stat-note">Merchant setup pending</div></div></div>
    </div>
    <div class="ag-pricing">
      <div class="ag-price-card"><span class="ag-pill muted">EXPLORER</span><div class="price">Free</div><strong>Research preview</strong><p>Free CSV audit, fictional sample report, Passport verifier and historical research preview.</p></div>
      <div class="ag-price-card"><span class="ag-pill">AGENCY PILOT</span><div class="price">₹4,999<span style="font-size:10px;color:#91a3aa"> / month*</span></div><strong>Agency reporting workflow</strong><p>Private agency workspace, clients and datasets, aggregate CSV validation, saved report briefs, generated HTML reports, Evidence Passports and version history. Checkout requires Razorpay merchant setup.</p></div>
      <div class="ag-price-card"><span class="ag-pill muted">ENTERPRISE</span><div class="price">Custom</div><strong>Data infrastructure</strong><p>Future API access, licensed-source agreements, enterprise security and custom governance - only after those services are production-ready.</p></div>
    </div>
    <div class="ag-section-card" style="margin-top:14px"><div class="ag-section-title"><h4>What must be ready before accepting payment?</h4><span class="ag-pill warn">OPEN ITEMS</span></div>
      <div class="ag-activity">
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Custom email delivery</strong><small>Replace rate-limited shared email delivery for reliable verification.</small></div><span class="ag-pill warn">Pending</span></div>
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Server-side API key service</strong><small>One-time key display, hashed storage, scopes, revocation and request quotas.</small></div><span class="ag-pill warn">Pending</span></div>
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Payment and subscription lifecycle</strong><small>Checkout, invoicing, plan entitlement and usage limits.</small></div><span class="ag-pill warn">Pending</span></div>
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Platform connector review</strong><small>Platform-by-platform commercial rights and source coverage.</small></div><span class="ag-pill warn">Pending</span></div>
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Customer terms and data-processing documents</strong><small>Publish reviewed terms, privacy notice, retention policy, support contact and a data-processing agreement where required.</small></div><span class="ag-pill warn">Pending</span></div>
        <div class="ag-activity-row"><div class="ag-activity-main"><strong>Invoices, taxes and cancellation handling</strong><small>Confirm GST treatment, receipts, plan changes, failed payments, cancellations and refund policy before charging customers.</small></div><span class="ag-pill warn">Pending</span></div>
      </div>
    </div>
    <p class="ag-help">*₹4,999/month. Payment collection remains disabled until Razorpay test configuration is complete and verified.</p>`;
}
async function createClientRecord(form) {
  const fd=new FormData(form), name=String(fd.get("name")||"").trim();
  if(name.length<2) throw new Error("Client name must contain at least 2 characters.");
  await query(neon.from("clients").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,
    name,website:String(fd.get("website")||"").trim()||null,
    industry:String(fd.get("industry")||"").trim()||null,
    market_region:String(fd.get("market_region")||"").trim()||null,
    created_by:state.user.id
  }).select("client_id"));
  await loadWorkspace(); navTo("clients"); toast("Client added.");
}
async function createDataset(form) {
  const fd=new FormData(form), name=String(fd.get("name")||"").trim();
  if(name.length<2) throw new Error("Dataset name must contain at least 2 characters.");
  const clientId=String(fd.get("client_id")||"")||null;
  await query(neon.from("datasets").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,client_id:clientId,
    name,description:String(fd.get("description")||"").trim()||null,
    dataset_kind:"customer_owned",access_scope:"workspace",status:"active",
    methodology:{origin:"customer_upload",created_in:"agency_desk",raw_content_stored:false},
    created_by:state.user.id
  }).select("dataset_id"));
  await loadWorkspace(); navTo("data"); toast("Customer-owned dataset created.");
}
async function sha256(value) {
  const bytes=new TextEncoder().encode(value);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
}
function canonicalSnapshotValue(value) {
  if(Array.isArray(value))return value.map(canonicalSnapshotValue);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalSnapshotValue(value[key])]));
  return value??null;
}
async function buildWorkflowSnapshotHash(report,dataset,rows) {
  const payload={
    schema:"sil/report-review-snapshot/v1",
    report:{report_id:report.report_id,report_name:report.report_name,report_type:report.report_type,report_config:report.report_config||{}},
    dataset:{dataset_id:dataset.dataset_id,name:dataset.name,description:dataset.description||null,dataset_kind:dataset.dataset_kind||null,status:dataset.status||null,access_scope:dataset.access_scope||null,license_reference:dataset.license_reference||null,methodology:dataset.methodology||{},updated_at:dataset.updated_at||null},
    records:buildReviewSnapshotManifest(rows)
  };
  return sha256(JSON.stringify(canonicalSnapshotValue(payload)));
}
const CSV_CORRECTION_FIELDS = {
  platform:["Platform","Example: instagram, tiktok or youtube"],
  entity_type:["Entity type","Choose the type of entity being measured"],
  entity_name:["Entity name","Use a clear brand, creator or topic name"],
  metric_key:["Metric definition","Choose a key from this workspace's metric dictionary"],
  metric_value:["Metric value","Enter a numeric value; zero is valid"],
  metric_unit:["Metric unit","Use the unit defined for the metric"],
  period_start:["Period start","Use a real calendar date"],
  period_end:["Period end","Must be the same as or later than the start date"],
  data_scope:["Data scope","Describe the customer-authorized export scope"],
  observed_at:["Observed at","Optional date-time, e.g. 2026-11-15T23:00:00Z"],
  sample_size:["Sample size","Optional non-negative whole number"],
  source_reference:["Source reference","Optional export file, source URL or other record reference"],
  rights_status:["Record rights status","Choose authorized, restricted, research_only, customer_owned or expired"],
  permitted_uses:["Record permitted uses","Use workspace_analysis;client_reporting, workspace_analysis, client_reporting or none. Client reporting must be explicit."],
  license_reference:["License reference","Optional source license or authorization reference (up to 500 characters)"],
  expires_at:["Record expiry","Optional ISO date or ISO date-time with timezone. Date-only means 00:00 UTC at the start of that date; expired records are withheld."],
  raw_content_retained:["Raw content retained","Must be false. SIL accepts aggregate records only; any retained raw content is rejected."],
  geo_country_code:["Country code","Two-letter ISO-style country code from the source export"],
  geo_country_name:["Country name","Country label supplied by the source"],
  geo_admin1_name:["Region / state","Region or first-level administrative name supplied by the source"],
  geo_admin1_code:["Region code","Optional source-supplied region code"],
  geo_locality_name:["Locality","City or locality label supplied by the source"],
  geo_latitude:["Centroid latitude","WGS84 source-supplied centroid only; range -90 to 90, max 3 decimals"],
  geo_longitude:["Centroid longitude","WGS84 source-supplied centroid only; range -180 to 180, max 3 decimals"],
  geo_precision:["Coordinate precision","Declare whether coordinates represent a country, region or locality centroid"],
  geo_source_type:["Geography source type","Choose customer_export, platform_export or licensed_dataset"],
  geo_source_reference:["Geography source reference","Required export reference, source URL or licensed dataset reference"],
  geo_observed_at:["Geography observed at","Date or date-time from the source; not the upload time"],
  geo_usage_permission:["Geography usage permission","Choose none, workspace_analysis or client_reporting explicitly"]
};
const CSV_ENTITY_TYPES=["brand","product","creator","topic","campaign","content_group","audience_segment","other"];
function serializePreflightCsv(rows) {
  const headers=[...(rows.headers||[])];
  for(const key of Object.keys(CSV_CORRECTION_FIELDS))if(!headers.includes(key))headers.push(key);
  const quote=value=>{const text=String(value??"");return /[",\n\r]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;};
  return [headers.map(quote).join(","),...rows.map(row=>headers.map(header=>quote(row[header]??"")).join(","))].join("\r\n")+"\r\n";
}
function renderCsvCorrectionEditors(review) {
  const rejected=review.rejectedRows||[];
  if(!rejected.length)return "";
  return '<div class="ag-preflight-corrections"><div class="ag-section-title"><div><h5>Fix rejected rows</h5><small>Edit the highlighted fields and rerun the full validation.</small></div><span class="ag-pill warn">'+rejected.length+' rows</span></div>'+
    rejected.slice(0,12).map(issue=>{
      const reason=issue.problems.join("; ");
      const fields=issue.fields.map(key=>{
        const config=CSV_CORRECTION_FIELDS[key];if(!config)return "";
        const value=String(issue.row[key]??"");
        let control="";
        if(key==="entity_type"){
          control='<select data-csv-field="'+key+'"><option value="">Choose entity type</option>'+CSV_ENTITY_TYPES.map(option=>'<option value="'+option+'" '+(value===option?'selected':'')+'>'+option+'</option>').join("")+'</select>';
        }else if(key==="metric_key"){
          control='<select data-csv-field="'+key+'"><option value="">Choose metric definition</option>'+(value&&!state.metrics.some(metric=>metric.metric_key===value)?'<option value="'+esc(value)+'" selected>Current value: '+esc(value)+' (not recognized)</option>':'')+state.metrics.map(metric=>'<option value="'+esc(metric.metric_key)+'" '+(value===metric.metric_key?'selected':'')+'>'+esc(metric.display_name)+' / '+esc(metric.metric_key)+'</option>').join("")+'</select>';
        }else if(["geo_precision","geo_source_type","geo_usage_permission","rights_status","raw_content_retained"].includes(key)){
          const options=key==="geo_precision"?["country_centroid","region_centroid","locality_centroid"]
            :key==="geo_source_type"?["customer_export","platform_export","licensed_dataset"]
              :key==="geo_usage_permission"?["none","workspace_analysis","client_reporting"]
                :key==="rights_status"?["authorized","restricted","research_only","customer_owned","expired"]
                  :["false"];
          control='<select data-csv-field="'+key+'"><option value="">Choose '+esc(config[0].toLowerCase())+'</option>'+options.map(option=>'<option value="'+option+'" '+(value===option?'selected':'')+'>'+option+'</option>').join("")+'</select>';
        }else{
          const isCoordinate=key==="geo_latitude"||key==="geo_longitude";
          const type=key==="period_start"||key==="period_end"?"date":key==="metric_value"||key==="sample_size"||isCoordinate?"number":"text";
          const step=key==="metric_value"||isCoordinate?"any":key==="sample_size"?"1":"";
          const minimum=key==="sample_size"?"0":key==="geo_latitude"?"-90":key==="geo_longitude"?"-180":"";
          const maximum=key==="geo_latitude"?"90":key==="geo_longitude"?"180":"";
          control='<input type="'+type+'" '+(step?'step="'+step+'"':'')+' '+(minimum?'min="'+minimum+'"':'')+' '+(maximum?'max="'+maximum+'"':'')+' data-csv-field="'+key+'" value="'+esc(value)+'" placeholder="'+esc(config[1])+'">';
        }
        return '<label class="ag-correction-field"><span>'+esc(config[0])+'</span>'+control+'<small>'+esc(config[1])+'</small></label>';
      }).join("");
      return '<details class="ag-correction-row" data-preflight-editor data-row-index="'+issue.rowIndex+'"><summary><b>CSV row '+issue.line+'</b><span>'+esc(reason)+'</span></summary><div class="ag-correction-grid">'+fields+'</div><div class="ag-correction-actions"><small>Only this row is being edited. Other rows remain unchanged.</small><button class="ag-button ag-button-secondary" type="button" data-preflight-fix="'+issue.rowIndex+'">Save correction and recheck</button></div></details>';
    }).join("")+(rejected.length>12?'<p class="ag-preflight-note">Showing the first 12 rejected rows. Correct and recheck these, then review the remaining rows.</p>':'')+'</div>';
}
function renderCsvMetadataEditors(review) {
  const items=review.metadataRows||[];
  if(!items.length)return "";
  return '<div class="ag-preflight-metadata"><div class="ag-section-title"><div><h5>Complete optional evidence metadata</h5><small>These records can be imported already; adding context makes later reviews stronger.</small></div><span class="ag-pill">'+items.length+' rows</span></div><p class="ag-preflight-note">Only add source references and sample sizes that you can support. SIL records these as customer-supplied context; it does not authenticate a source or prove representativeness.</p>'+
    items.slice(0,12).map(issue=>'<details class="ag-correction-row" data-preflight-editor data-row-index="'+issue.rowIndex+'"><summary><b>CSV row '+issue.line+'</b><span>'+esc(issue.problems.join("; "))+'</span></summary><div class="ag-correction-grid">'+issue.fields.map(key=>{
      const config=CSV_CORRECTION_FIELDS[key],value=String(issue.row[key]??"");
      if(!config)return "";
      const type=key==="sample_size"?"number":"text",step=key==="sample_size"?'step="1" min="0"':"";
      return '<label class="ag-correction-field"><span>'+esc(config[0])+'</span><input type="'+type+'" '+step+' data-csv-field="'+key+'" value="'+esc(value)+'" placeholder="'+esc(config[1])+'"><small>'+esc(config[1])+'</small></label>';
    }).join("")+'</div><div class="ag-correction-actions"><small>Optional metadata only; this does not change the measured value.</small><button class="ag-button ag-button-secondary" type="button" data-preflight-fix="'+issue.rowIndex+'">Save metadata and recheck</button></div></details>').join("")+
    (items.length>12?'<p class="ag-preflight-note">Showing the first 12 rows with optional metadata gaps.</p>':'')+'</div>';
}
function renderCsvPreflight(review,file,preflight=null) {
  const s=review.stats;
  const eligibleRows=s.validUniqueRows+s.duplicateRowsInFile;
  const passedShare=s.totalRows?Math.round(eligibleRows/s.totalRows*1000)/10:0;
  const cards=[["Unique rows ready",s.validUniqueRows],["Repeated in file",s.duplicateRowsInFile],["Rejected rows",s.rejectedRows],["Passed validation",passedShare+"%"],["Rows reviewed",s.totalRows]];
  const summary=cards.map(([label,value])=>'<div class="ag-preflight-stat"><small>'+esc(label)+'</small><b>'+esc(typeof value==="number"?value.toLocaleString("en-IN"):String(value))+'</b></div>').join("");
  const alerts=s.alerts.map(a=>'<div class="ag-preflight-alert '+esc(a.severity)+'"><b>'+esc(a.title)+'</b><span>'+esc(a.detail)+'</span></div>').join("");
  const sourceCoverage=eligibleRows?Math.max(0,Math.round((eligibleRows-s.missingSourceReference)/eligibleRows*100)):0;
  const sampleCoverage=eligibleRows?Math.max(0,Math.round((eligibleRows-s.missingSampleSize)/eligibleRows*100)):0;
  const healthChecks=[
    {label:"Source references",value:sourceCoverage+"%",detail:s.missingSourceReference+" valid rows missing a source reference",warn:s.missingSourceReference>0},
    {label:"Sample-size context",value:sampleCoverage+"%",detail:s.missingSampleSize+" valid rows missing sample size",warn:s.missingSampleSize>0},
    {label:"Potential outliers",value:Number(s.potentialOutliers||0).toLocaleString("en-IN"),detail:"Rows flagged for analyst review, not auto-rejected",warn:s.potentialOutliers>0},
    {label:"Synthetic demo rows",value:Number(s.syntheticDemoRows||0).toLocaleString("en-IN"),detail:"Fabricated records; not valid client evidence",warn:s.syntheticDemoRows>0},
    {label:"Ignored columns",value:Number(s.unknownColumns?.length||0).toLocaleString("en-IN"),detail:"Columns outside the import schema",warn:(s.unknownColumns?.length||0)>0}
  ];
  const healthHtml=healthChecks.map(item=>'<div class="ag-import-health-card '+(item.warn?"warn":"")+'"><div><b>'+esc(item.label)+'</b><span>'+esc(item.value)+'</span></div><small>'+esc(item.detail)+'</small></div>').join("");
  const rows=s.previewRows.map(r=>'<tr><td>'+r.line+'</td><td>'+esc(r.platform)+'</td><td>'+esc(r.entity)+'</td><td>'+esc(r.metric)+'</td><td>'+esc(r.value)+' '+esc(r.unit)+'</td><td>'+esc(r.period)+'</td><td>'+esc(r.source)+'</td></tr>').join("");
  const errors=review.errors.slice(0,12).map(e=>'<li>'+esc(e)+'</li>').join("");
  const canProceed=s.validUniqueRows+s.duplicateRowsInFile>0;
  return '<div class="ag-preflight-head"><div><span class="ag-kicker">LOCAL CSV PREFLIGHT</span><h4>Review before import</h4><p>'+esc(file.name)+' / '+(file.size/1024).toFixed(1)+' KB / parsed in this browser</p></div><span class="ag-pill '+(s.rejectedRows?'warn':'')+'">'+(s.rejectedRows?'REVIEW REQUIRED':'SCHEMA CHECK COMPLETE')+'</span></div>'+
    '<div class="ag-preflight-stats">'+summary+'</div>'+(alerts?'<div class="ag-preflight-alerts">'+alerts+'</div>':'<div class="ag-preflight-alert info"><b>No structural issues detected</b><span>Required fields passed the import rules. Source truth and rights still require your own verification.</span></div>')+
    '<div class="ag-import-health"><div class="ag-import-health-heading"><b>Import health</b><small>Metadata and review checks across '+eligibleRows+' structurally valid rows, including repeated rows.</small></div><div class="ag-import-health-grid">'+healthHtml+'</div></div>'+
    '<div class="ag-preflight-table"><div class="ag-section-title"><h5>Normalized row preview</h5><small>First '+s.previewRows.length+' accepted rows</small></div><div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Line</th><th>Platform</th><th>Entity</th><th>Metric</th><th>Value</th><th>Period</th><th>Source reference</th></tr></thead><tbody>'+(rows||'<tr><td colspan="7">No accepted records to preview.</td></tr>')+'</tbody></table></div></div>'+
    (errors?'<div class="ag-preflight-errors"><b>Validation details</b><ul>'+errors+'</ul>'+(review.errors.length>12?'<small>Showing first 12 of '+review.errors.length+' errors.</small>':'')+'</div>':'')+
    renderCsvCorrectionEditors(review)+
    renderCsvMetadataEditors(review)+
    (preflight?.correctionCount?'<div class="ag-preflight-correction-success"><div><b>Corrections rechecked / '+preflight.correctionCount+' field edits</b><span>These exact changes are in the local working copy. The original CSV has not been changed.</span><ul>'+(preflight.correctionLog||[]).slice(-12).map(change=>'<li><b>Row '+change.line+' / '+esc(CSV_CORRECTION_FIELDS[change.field]?.[0]||change.field)+'</b><span>'+esc(change.before||"(blank)")+' <span aria-hidden="true">to</span> '+esc(change.after||"(blank)")+'</span></li>').join("")+'</ul>'+(preflight.correctionLog?.length>12?'<small>Showing the latest 12 of '+preflight.correctionLog.length+' edits.</small>':'')+'</div></div>':'')+
    '<p class="ag-preflight-note">The original CSV stays in your browser. Corrections create a local working copy; only normalized aggregate records and import metadata are sent after confirmation. Existing dataset duplicates are checked again during import.</p>'+
    (canProceed?'<label class="ag-preflight-confirm"><input type="checkbox" id="importReviewConfirmed"><span><b>I reviewed this preview and confirm I am authorized to import these aggregate metrics and have accurately supplied their record-level rights and permitted uses.</b><small>client_reporting must be explicit in permitted_uses; geography permission alone does not authorize client sharing. Declarations are not independently verified by SIL. Rejected rows will not be imported; repeated rows in this file will be skipped.</small></span></label>':'<div class="ag-preflight-alert hold"><b>No importable records</b><span>Correct the file or choose a different CSV before continuing.</span></div>');
}
function updateImportReviewButton(form) {
  const button=form?.querySelector("#importSubmitButton"),check=form?.querySelector("#importReviewConfirmed");
  const ready=Boolean(activeCsvPreflight&&activeCsvPreflight.review.prepared.length+activeCsvPreflight.review.duplicateRowsInFile>0);
  if(button){
    button.disabled=!(ready&&check?.checked);
    button.textContent=ready?(check?.checked?"Import reviewed rows":"Confirm review to continue"):(activeCsvPreflight?"No importable rows":"Review a CSV first");
  }
}
async function previewCsvSelection(form) {
  const panel=form.querySelector("#csvPreflight"),button=form.querySelector("#importSubmitButton");
  const file=form.querySelector('input[type="file"][name="file"]')?.files?.[0];
  const datasetId=String(form.querySelector('select[name="dataset_id"]')?.value||"");
  const context=captureWorkspaceContext();
  const requestId=++csvPreflightSequence;
  activeCsvPreflight=null;if(button)button.disabled=true;if(!panel)return;
  if(!file){panel.hidden=true;panel.innerHTML="";return;}
  panel.hidden=false;panel.innerHTML='<div class="ag-preflight-loading">Reading and checking the CSV locally...</div>';
  try {
    assertWorkspaceContext(context);
    if(file.size>5*1024*1024)throw new Error("CSV files are limited to 5 MB in this beta.");
    const dataset=state.datasets.find(d=>String(d.dataset_id)===datasetId&&
      String(d.org_id)===context.orgId&&String(d.workspace_id)===context.workspaceId);
    if(!dataset)throw new Error("Choose a dataset in the active workspace before reviewing the CSV.");
    const csvText=await file.text();
    assertWorkspaceContext(context);
    const review=await prepareCsvImport(csvText,dataset,{metrics:state.metrics,organization:state.organization,workspace:state.workspace});
    assertWorkspaceContext(context);
    if(requestId!==csvPreflightSequence||!form.isConnected||form.querySelector('input[type="file"][name="file"]')?.files?.[0]!==file||String(form.querySelector('select[name="dataset_id"]')?.value||"")!==datasetId)return;
    activeCsvPreflight={file,datasetId,context:{...context},originalCsvText:csvText,csvText,review,correctionCount:0};
    panel.innerHTML=renderCsvPreflight(review,file,activeCsvPreflight);updateImportReviewButton(form);
  } catch(error) {
    if(requestId!==csvPreflightSequence||!form.isConnected)return;
    activeCsvPreflight=null;
    if(button){button.disabled=true;button.textContent="Fix the CSV to continue";}
    panel.innerHTML='<div class="ag-preflight-alert hold"><b>CSV could not be reviewed</b><span>'+esc(error.message||"Check the file and try again.")+'</span></div><p class="ag-preflight-note">Nothing has been uploaded or imported.</p>';
  }
}
async function applyCsvCorrection(button) {
  const form=button.closest("#importForm"),preflight=activeCsvPreflight;
  if(!form||!preflight)throw new Error("Run the CSV preflight again before editing.");
  assertWorkspaceContext(preflight.context);
  const file=form.querySelector('input[type="file"][name="file"]')?.files?.[0];
  const datasetId=String(form.querySelector('select[name="dataset_id"]')?.value||"");
  if(file!==preflight.file||datasetId!==preflight.datasetId)throw new Error("The selected file or dataset changed. Review it again before correcting rows.");
  const rowIndex=Number(button.dataset.preflightFix);
  const issue=[...(preflight.review.rejectedRows||[]),...(preflight.review.metadataRows||[])].find(item=>item.rowIndex===rowIndex);
  const editor=button.closest("[data-preflight-editor]");
  if(!issue||!editor)throw new Error("This row is no longer available to edit.");
  const currentRow=preflight.review.rawRows[rowIndex];
  const workingRows=preflight.review.rawRows.map(row=>Object.assign(Object.create(null),row));
  if(preflight.review.rawRows.headers)Object.defineProperty(workingRows,"headers",{value:[...preflight.review.rawRows.headers],enumerable:false});
  let changed=0;
  const changes=[];
  editor.querySelectorAll("[data-csv-field]").forEach(input=>{
    const key=input.dataset.csvField,value=String(input.value??"").trim(),before=String(currentRow[key]??"");
    if(before!==value){workingRows[rowIndex][key]=value;changed++;changes.push({line:issue.line,field:key,before,after:value});}
  });
  if(!changed){toast("No field changes were made.");return;}
  const requestId=++csvPreflightSequence;
  button.disabled=true;button.textContent="Rechecking...";
  const csvText=serializePreflightCsv(workingRows);
  if(new Blob([csvText]).size>5*1024*1024)throw new Error("The corrected working copy would exceed the 5 MB import limit.");
  const dataset=state.datasets.find(item=>String(item.dataset_id)===datasetId&&
    String(item.org_id)===preflight.context.orgId&&String(item.workspace_id)===preflight.context.workspaceId);
  if(!dataset)throw new Error("Select a valid dataset in the reviewed workspace.");
  const review=await prepareCsvImport(csvText,dataset,{metrics:state.metrics,organization:state.organization,workspace:state.workspace});
  assertWorkspaceContext(preflight.context);
  if(activeCsvPreflight!==preflight||requestId!==csvPreflightSequence||!form.isConnected||form.querySelector('input[type="file"][name="file"]')?.files?.[0]!==file||String(form.querySelector('select[name="dataset_id"]')?.value||"")!==datasetId)return;
  preflight.csvText=csvText;
  preflight.review=review;
  preflight.correctionCount=(preflight.correctionCount||0)+changed;
  preflight.correctionLog=[...(preflight.correctionLog||[]),...changes];
  const panel=form.querySelector("#csvPreflight");
  panel.innerHTML=renderCsvPreflight(review,file,preflight);
  updateImportReviewButton(form);
  toast("Correction saved locally. All rows were revalidated.");
}
document.addEventListener("click",event=>{
  const button=event.target.closest("[data-preflight-fix]");
  if(!button)return;
  event.preventDefault();
  applyCsvCorrection(button).catch(error=>{
    button.disabled=false;button.textContent="Retry correction";
    toast(error.message||"Could not recheck the correction.",true);
  });
});
document.addEventListener("change",event=>{
  const form=event.target.closest("#importForm");if(!form)return;
  if(event.target.matches('input[type="file"][name="file"]')||event.target.matches('select[name="dataset_id"]')){previewCsvSelection(form);return;}
  if(event.target.id==="importReviewConfirmed")updateImportReviewButton(form);
});
async function importCSV(form,preflight) {
  const context=captureWorkspaceContext();
  assertWorkspaceContext(context);
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||"");
  const file=fd.get("file");
  if(!file||!file.name) throw new Error("Choose a CSV file.");
  if(file.size>5*1024*1024) throw new Error("CSV files are limited to 5 MB in this beta.");
  if(!preflight||preflight.file!==file||preflight.datasetId!==datasetId||
      !preflight.context||!assertWorkspaceContextMatches(preflight.context,context)) {
    throw new Error("The file, dataset or active workspace changed after review. Please run the preflight again.");
  }
  const originalCsvText=await file.text();
  assertWorkspaceContext(context);
  const dataset=state.datasets.find(x=>String(x.dataset_id)===datasetId&&
    String(x.org_id)===context.orgId&&String(x.workspace_id)===context.workspaceId);
  if(!dataset) throw new Error("Select a valid dataset in the active workspace.");
  if(preflight.originalCsvText!==originalCsvText)throw new Error("The selected file changed after review. Please run the preflight again.");

  const csvText=preflight.csvText;
  const {rawRows,prepared,errors,duplicateRowsInFile}=preflight.review;
  const importHash=await sha256(csvText);
  assertWorkspaceContext(context);
  const validRowsBeforeDatabaseCheck=prepared.length+duplicateRowsInFile;
  const candidates=[...prepared];
  const alreadyPresent=new Set();
  let alreadyImportedRows=0;
  let duplicateRowsSkipped=0;
  let importRow=null;
  let imported=0;

  try {
    for(let i=0;i<candidates.length;i+=100){
      assertWorkspaceContext(context);
      const fingerprints=candidates.slice(i,i+100).map(record=>record.record_fingerprint);
      const existing=await query(neon.from("dataset_records").select("record_fingerprint")
        .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
        .eq("dataset_id",dataset.dataset_id).in("record_fingerprint",fingerprints));
      assertWorkspaceContext(context);
      for(const record of existing)alreadyPresent.add(record.record_fingerprint);
    }
    alreadyImportedRows=alreadyPresent.size;
    const newRecords=candidates.filter(record=>!alreadyPresent.has(record.record_fingerprint));
    duplicateRowsSkipped=duplicateRowsInFile+alreadyImportedRows;

    assertWorkspaceContext(context);
    importRow=await query(neon.from("dataset_imports").insert({
      org_id:context.orgId,workspace_id:context.workspaceId,
      client_id:dataset.client_id||null,dataset_id:dataset.dataset_id,created_by:context.userId,
      file_name:file.name.slice(0,240),file_sha256:importHash,file_format:"csv",
      import_status:"queued",total_rows:rawRows.length,imported_rows:0,rejected_rows:errors.length,
      validation_report:{
        valid_rows:validRowsBeforeDatabaseCheck,
        new_rows:newRecords.length,
        duplicate_rows_in_file:duplicateRowsInFile,
        duplicate_rows_already_in_dataset:alreadyImportedRows,
        duplicate_rows_skipped:duplicateRowsSkipped,
        rejected_rows:errors.length,
        preview_errors:errors.slice(0,20),
        raw_csv_not_stored:true
      }
    }).select("*").single());
    assertWorkspaceContext(context);

    if(!newRecords.length){
      await query(neon.from("dataset_imports").update({
        import_status:"completed",
        completed_at:new Date().toISOString(),
        validation_report:{
          valid_rows:validRowsBeforeDatabaseCheck,
          imported_rows:0,
          duplicate_rows_in_file:duplicateRowsInFile,
          duplicate_rows_already_in_dataset:alreadyImportedRows,
          duplicate_rows_skipped:duplicateRowsSkipped,
          rejected_rows:errors.length,
          preview_errors:errors.slice(0,20),
          raw_csv_not_stored:true
        }
      }).eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("import_id",importRow.import_id).select("import_id"));
    } else {
      for(let i=0;i<newRecords.length;i+=100){
        assertWorkspaceContext(context);
        const batch=newRecords.slice(i,i+100).map(record=>({
          ...record,org_id:context.orgId,workspace_id:context.workspaceId,
          dataset_id:dataset.dataset_id,import_id:importRow.import_id
        }));
        const inserted=await query(neon.from("dataset_records").insert(batch).select("record_id"));
        imported+=inserted.length;
        assertWorkspaceContext(context);
      }
      await query(neon.from("dataset_imports").update({
        import_status:"completed",imported_rows:imported,rejected_rows:errors.length,
        completed_at:new Date().toISOString(),
        validation_report:{
          valid_rows:validRowsBeforeDatabaseCheck,
          imported_rows:imported,
          duplicate_rows_in_file:duplicateRowsInFile,
          duplicate_rows_already_in_dataset:alreadyImportedRows,
          duplicate_rows_skipped:duplicateRowsSkipped,
          rejected_rows:errors.length,
          preview_errors:errors.slice(0,20),
          raw_csv_not_stored:true
        }
      }).eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("import_id",importRow.import_id).select("import_id"));
    }
  } catch(error) {
    if(importRow?.import_id){
      try{
        await query(neon.from("dataset_imports").update({
          import_status:"failed",imported_rows:imported,rejected_rows:errors.length,
          validation_report:{
            reason:String(error?.message||"Import interrupted").slice(0,1000),
            imported_rows:imported,
            duplicate_rows_skipped:duplicateRowsSkipped,
            rejected_rows:errors.length,
            partial_import_failure:imported>0,
            interrupted_by_workspace_change:
              String(state.organization?.org_id||"")!==context.orgId||
              String(state.workspace?.workspace_id||"")!==context.workspaceId||
              String(state.user?.id||"")!==context.userId
          }
        }).eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("import_id",importRow.import_id));
      }catch(statusError){
        // Do not replace the original import failure with a secondary status-write failure.
      }
    }
    throw new Error("Import stopped after "+imported+" rows: "+String(error?.message||"Unknown import error"));
  }

  const stillInOriginalWorkspace=
    String(state.organization?.org_id||"")===context.orgId&&
    String(state.workspace?.workspace_id||"")===context.workspaceId&&
    String(state.user?.id||"")===context.userId;
  if(stillInOriginalWorkspace){
    await loadWorkspace();
    if(String(state.organization?.org_id||"")===context.orgId&&
        String(state.workspace?.workspace_id||"")===context.workspaceId)navTo("data");
    if(newRecords.length)toast("Imported "+imported+" new records. "+duplicateRowsSkipped+" duplicates skipped; "+errors.length+" invalid rows were rejected.");
    else toast("Nothing new to import. "+duplicateRowsSkipped+" duplicate rows were skipped and "+errors.length+" invalid rows were rejected.");
  }else{
    toast("The import completed in its original workspace. Switch back to that workspace to review its import history.");
  }
}
function downloadTemplate() {
  const header="platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,sample_size,data_scope,rights_status,permitted_uses,license_reference,expires_at,raw_content_retained,source_reference,geo_country_code,geo_country_name,geo_admin1_name,geo_admin1_code,geo_locality_name,geo_latitude,geo_longitude,geo_precision,geo_source_type,geo_source_reference,geo_observed_at,geo_usage_permission";
  downloadFile("social-intelligence-import-template.csv",header+"\n","text/csv;charset=utf-8");
}
function downloadDemoCSV() {
  const headers=["platform","entity_type","entity_name","entity_key","topic_key","metric_key","metric_value","metric_unit","period_start","period_end","observed_at","sample_size","data_scope","source_reference"];
  const rows=[];
  const weeks=[
    {start:"2026-11-02",end:"2026-11-08",observed:"2026-11-08T23:00:00Z",values:{instagram:{post_views:1100,likes:86,comments:9},tiktok:{post_views:1450,likes:132,comments:14},youtube:{post_views:980,likes:74,comments:6}}},
    {start:"2026-11-09",end:"2026-11-15",observed:"2026-11-15T23:00:00Z",values:{instagram:{post_views:1250,likes:94,comments:11},tiktok:{post_views:1380,likes:126,comments:12},youtube:{post_views:1050,likes:81,comments:7}}}
  ];
  const units={post_views:"views",likes:"likes",comments:"comments"};
  for(const week of weeks) for(const platform of Object.keys(week.values)) for(const metric of Object.keys(units)) {
    rows.push([platform,"brand","Demo Brand (synthetic)","demo-brand-synthetic","launch",metric,week.values[platform][metric],units[metric],week.start,week.end,week.observed,1,"synthetic_demo_only","SYNTHETIC-DEMO-NOT-REAL"]);
  }
  const quote=value=>{const s=String(value??"");return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;};
  const csv=[headers.join(","),...rows.map(row=>row.map(quote).join(","))].join("\n")+"\n";
  downloadFile("social-intelligence-synthetic-demo-NOT-REAL.csv",csv,"text/csv;charset=utf-8");
  toast("Downloaded 18 fabricated demo rows. These are not real platform metrics or benchmarks.");
}
function downloadFile(name,content,type) {
  const blob=new Blob([content],{type}), url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
  // Some browsers begin consuming the Blob after the click handler returns.
  window.setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function exportDataset(datasetId) {
  const organizationId=state.organization?.org_id;
  const workspaceId=state.workspace?.workspace_id;
  const dataset=state.datasets.find(x=>String(x.dataset_id)===String(datasetId));
  if(!dataset||!organizationId||!workspaceId||
      String(dataset.org_id)!==String(organizationId)||
      String(dataset.workspace_id)!==String(workspaceId)) {
    throw new Error("The selected dataset is not available in the active workspace.");
  }
  const rows=await query(neon.from("dataset_records")
    .select("platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,sample_size,data_scope,rights_status,permitted_uses,license_reference,expires_at,raw_content_retained,source_reference,dimensions")
    .eq("org_id",organizationId)
    .eq("workspace_id",workspaceId)
    .eq("dataset_id",datasetId)
    .order("period_start",{ascending:false})
    .limit(500));
  if(String(state.organization?.org_id)!==String(organizationId)||
      String(state.workspace?.workspace_id)!==String(workspaceId)) {
    throw new Error("The active workspace changed during export. No file was downloaded; reopen the dataset and try again.");
  }
  const csv=buildDatasetExportCsv(rows);
  downloadFile(slugify(dataset.name||"dataset")+"-latest-500.csv",csv,"text/csv;charset=utf-8");
  toast("Exported "+rows.length+" records with rights, permitted-use, expiry and source-geography metadata.");
}
function uniqueValues(values) {
  return Array.from(new Set(values.filter(v=>v!==null&&v!==undefined&&v!=="").map(v=>String(v)))).sort();
}
function passportCoverage(rows) {
  const total=rows.length, count=fn=>rows.filter(fn).length;
  const ratio=n=>total?Number((n/total*100).toFixed(1)):0;
  return {
    records:total,
    source_reference:{records_present:count(r=>!!r.source_reference),coverage_percent:ratio(count(r=>!!r.source_reference))},
    source_connection:{records_present:count(r=>!!r.source_connection_id),coverage_percent:ratio(count(r=>!!r.source_connection_id))},
    sample_size:{records_present:count(r=>r.sample_size!==null&&r.sample_size!==undefined),coverage_percent:ratio(count(r=>r.sample_size!==null&&r.sample_size!==undefined))},
    observed_at:{records_present:count(r=>!!r.observed_at),coverage_percent:ratio(count(r=>!!r.observed_at))},
    collected_at:{records_present:count(r=>!!r.collected_at),coverage_percent:ratio(count(r=>!!r.collected_at))},
    rights_status:{records_present:count(r=>!!r.rights_status),coverage_percent:ratio(count(r=>!!r.rights_status))},
    permitted_uses:{records_present:count(r=>Array.isArray(r.permitted_uses)&&r.permitted_uses.length>0),coverage_percent:ratio(count(r=>Array.isArray(r.permitted_uses)&&r.permitted_uses.length>0))},
    license_reference:{records_present:count(r=>!!r.license_reference),coverage_percent:ratio(count(r=>!!r.license_reference))},
    quality_score:{records_present:count(r=>r.quality_score!==null&&r.quality_score!==undefined),coverage_percent:ratio(count(r=>r.quality_score!==null&&r.quality_score!==undefined))},
    quality_flags:{records_present:count(r=>r.quality_flags!==null&&r.quality_flags!==undefined),coverage_percent:ratio(count(r=>r.quality_flags!==null&&r.quality_flags!==undefined))},
    raw_content_retained_records:count(r=>r.raw_content_retained===true)
  };
}
async function buildEvidencePassport(report,dataset,client,rows,truncated,deliveryEligibility=null,workspaceContext=captureWorkspaceContext()) {
  assertWorkspaceContext(workspaceContext);
  const generatedAt=new Date().toISOString();
  const mapAsOf=deliveryEligibility?.evaluated_at||generatedAt;
  const recordManifest=rows.map(r=>({
    record_id:r.record_id||null,record_fingerprint:r.record_fingerprint||null,
    import_id:r.import_id||null,source_connection_id:r.source_connection_id||null,
    platform:r.platform||null,entity_type:r.entity_type||null,entity_key:r.entity_key||null,
    entity_name:r.entity_name||null,topic_key:r.topic_key||null,metric_key:r.metric_key||null,
    metric_value:r.metric_value??null,metric_unit:r.metric_unit||null,
    period_start:r.period_start||null,period_end:r.period_end||null,
    observed_at:r.observed_at||null,collected_at:r.collected_at||null,sample_size:r.sample_size??null,
    data_scope:r.data_scope||null,collection_method:r.collection_method||null,
    coverage_note:r.coverage_note||null,quality_score:r.quality_score??null,quality_flags:r.quality_flags??null,
    rights_status:r.rights_status||null,permitted_uses:Array.isArray(r.permitted_uses)?r.permitted_uses:[],
    license_reference:r.license_reference||null,source_reference:r.source_reference||null,
    raw_content_retained:r.raw_content_retained??null,expires_at:r.expires_at||null,
    dimensions:canonicalSnapshotValue(r.dimensions||{}),
    record_created_at:r.created_at||null
  })).sort((a,b)=>String(a.record_fingerprint||a.record_id||"").localeCompare(String(b.record_fingerprint||b.record_id||"")));
  const geographicCoverage=buildGeographicCoverage(rows,{purpose:"workspace_analysis",asOf:mapAsOf});
  const clientGeographicCoverage=buildGeographicCoverage(rows,{purpose:"client_reporting",asOf:mapAsOf});
  const manifestSha256=await sha256(JSON.stringify(recordManifest));
  const allImports=await query(neon.from("dataset_imports")
    .select("import_id,file_name,file_sha256,file_format,import_status,total_rows,imported_rows,rejected_rows,validation_report,retention_expires_at,created_at,completed_at")
    .eq("org_id",workspaceContext.orgId).eq("workspace_id",workspaceContext.workspaceId)
    .eq("dataset_id",dataset.dataset_id)
    .order("created_at",{ascending:false}).limit(100));
  assertWorkspaceContext(workspaceContext);
  const referencedImportIds=new Set(rows.map(r=>r.import_id).filter(Boolean));
  const imports=allImports.filter(batch=>referencedImportIds.has(batch.import_id));
  const referencedConnectionIds=new Set(rows.map(r=>r.source_connection_id).filter(Boolean));
  const sourceConnections=(state.sources||[]).filter(s=>
    String(s.org_id||"")===workspaceContext.orgId &&
    String(s.workspace_id||"")===workspaceContext.workspaceId &&
    referencedConnectionIds.has(s.source_connection_id)
  ).map(s=>({
    source_connection_id:s.source_connection_id,platform:s.platform||null,connector_key:s.connector_key||null,
    source_mode:s.source_mode||null,connection_status:s.connection_status||null,
    permission_status:s.permission_status||null,permitted_uses:Array.isArray(s.permitted_uses)?s.permitted_uses:[],
    terms_url:s.terms_url||null,rights_reference:s.rights_reference||null,
    permission_reviewed_at:s.permission_reviewed_at||null,retention_days:s.retention_days??null,
    last_sync_at:s.last_sync_at||null,config_public:s.config_public||{},
    created_at:s.created_at||null,updated_at:s.updated_at||null
  })).sort((a,b)=>String(a.source_connection_id).localeCompare(String(b.source_connection_id)));
  const metricKeys=uniqueValues(rows.map(r=>r.metric_key));
  const metricDefinitions=state.metrics.filter(m=>metricKeys.includes(m.metric_key)).map(m=>({
    metric_key:m.metric_key,display_name:m.display_name,description:m.description||null,
    value_type:m.value_type||null,unit_family:m.unit_family||null,denominator:m.denominator||null,
    scope_definition:m.scope_definition||null,formula_description:m.formula_description||null,
    cross_platform_comparable:m.cross_platform_comparable===true,version:m.version??null
  }));
  const periods=rows.flatMap(r=>[r.period_start,r.period_end]).filter(Boolean).sort();
  const importedRows=imports.reduce((sum,x)=>sum+Number(x.imported_rows||0),0);
  const rightsStatuses={};const qualityFlagCounts={};
  for(const r of rows){
    const k=r.rights_status||"not_specified";rightsStatuses[k]=(rightsStatuses[k]||0)+1;
    const flags=Array.isArray(r.quality_flags)?r.quality_flags:(r.quality_flags&&typeof r.quality_flags==="object"?Object.keys(r.quality_flags).filter(k=>r.quality_flags[k]):[]);
    for(const flag of flags)qualityFlagCounts[String(flag)]=(qualityFlagCounts[String(flag)]||0)+1;
  }
  const manifestId=(await sha256([report.report_id,dataset.dataset_id,generatedAt,manifestSha256].join("|"))).slice(0,24);
  assertWorkspaceContext(workspaceContext);
  return {
    passport_schema:"social-intelligence-lab/evidence-passport/v1",
    passport_id:"SIL-EP-"+manifestId.toUpperCase(),generated_at:generatedAt,
    product:{name:"Social Intelligence Lab",artifact_type:"customer_report_evidence_passport",product_release:"agency_workspace_beta"},
    organization:{organization_id:state.organization?.org_id||null,name:state.organization?.name||null},
    workspace:{workspace_id:state.workspace?.workspace_id||null,name:state.workspace?.name||null,timezone:state.workspace?.timezone||null},
    client:client?{client_id:client.client_id||null,name:client.name||null,website:client.website||null,industry:client.industry||null,market_region:client.market_region||null}:null,
    report:{report_id:report.report_id||null,name:report.report_name||null,type:report.report_type||null,status:report.report_status||null,configuration:report.report_config||{}},
    dataset:{dataset_id:dataset.dataset_id,name:dataset.name,description:dataset.description||null,kind:dataset.dataset_kind||null,status:dataset.status||null,access_scope:dataset.access_scope||null,license_reference:dataset.license_reference||null,methodology:dataset.methodology||{},created_at:dataset.created_at||null,updated_at:dataset.updated_at||null},
    reporting_period:{start:periods[0]||null,end:periods[periods.length-1]||null,distinct_periods:uniqueValues(rows.map(r=>String(r.period_start||"")+" / "+String(r.period_end||""))).length},
    coverage:{
      ...passportCoverage(rows),truncated_at_product_limit:truncated,
      completeness_statement:truncated?"At least the listed records were included; the dataset contains more than the report retrieval cap.":"All records returned by the dataset query were included.",
      geography:{workspace_analysis:geographicCoverage,client_reporting:clientGeographicCoverage},
      platform_values:uniqueValues(rows.map(r=>r.platform)),metric_keys:metricKeys,
      entity_types:uniqueValues(rows.map(r=>r.entity_type)),data_scopes:uniqueValues(rows.map(r=>r.data_scope)),
      collection_methods:uniqueValues(rows.map(r=>r.collection_method)),
      rights_status_counts:rightsStatuses,quality_flag_counts:qualityFlagCounts,
      distinct_record_fingerprints:uniqueValues(rows.map(r=>r.record_fingerprint)).length
    },
    source_connections:sourceConnections,
    imports:imports.map(x=>({
      import_id:x.import_id,file_name:x.file_name||null,file_sha256:x.file_sha256||null,file_format:x.file_format||null,
      status:x.import_status||null,total_rows:x.total_rows??null,imported_rows:x.imported_rows??null,
      rejected_rows:x.rejected_rows??null,validation_report:x.validation_report||null,
      retention_expires_at:x.retention_expires_at||null,created_at:x.created_at||null,completed_at:x.completed_at||null
    })),
    import_summary:{batches:imports.length,imports_at_passport_limit:imports.length===100,imported_rows_recorded:importedRows,source_file_hashes_available:imports.filter(x=>!!x.file_sha256).length},
    metric_definitions:metricDefinitions,
    transformations:[
      {step:"CSV normalization",detail:"Headers are trimmed, lower-cased and a UTF-8 BOM is removed. Unsupported columns are not part of the normalized observation schema."},
      {step:"Validation",detail:"Required fields, date validity, supported metric keys, numeric rules and row structure are checked at import."},
      {step:"Deduplication",detail:"Repeated fingerprints in a single upload and records already present in the selected dataset are skipped."},
      {step:"Grouping",detail:"Report summaries are grouped by platform, metric key, unit, data scope and collection method."},
      {step:"Aggregation",detail:"Displayed means are unweighted arithmetic means of rows within each matching group. Minimum and maximum are observed row values."},
      {step:"Monthly view",detail:"Monthly groupings use period_start month and preserve platform, metric, unit, scope and method. At most 250 grouped month rows are displayed."},
      {step:"Source geography",detail:"Optional geographic fields are accepted only when supplied with country code, source type, source reference, observation date and explicit usage permission. Coordinates are WGS84 centroids, limited to three decimal places. SIL does not geocode entity names."},
      {step:"Content minimization",detail:"The customer import schema prohibits raw post text retention. The passport lists the raw_content_retained flag for each included record."}
    ],
    verification:{
      manifest_hash_algorithm:"SHA-256",manifest_sha256:manifestSha256,
      manifest_canonicalization:"JSON serialization of the ordered record manifest in this passport.",
      hash_scope:"Included normalized record manifest only; not a hash or signature of the original customer CSV, report HTML or source platform response.",
      digitally_signed:false,source_platform_independently_verified:false,
      source_claims_independently_verified:false,customer_data_rights_independently_verified:false,
      sample_representativeness_assessed:false,cross_platform_metric_equivalence_established:false
    },
    limitations:[
      "A matching manifest hash can help detect changes to this manifest; it does not prove that source data is authentic or accurate.",
      "The passport is not digitally signed by Social Intelligence Lab and does not certify a customer's rights or licenses.",
      "Source files and platform exports are customer-supplied; source claims and coverage are not independently verified.",
      "Sample-size presence does not establish adequacy or representativeness.",
      "Geographic values are customer-declared source metadata and are not independently verified by SIL. Coordinates represent source-declared centroids, not precise entity or person locations.",
      "No causal inference, population estimate, purchase intent or willingness-to-pay conclusion is established.",
      "Metrics are not pooled across platforms or incompatible scopes, units, denominators or collection methods.",
      ...(truncated?["Record retrieval reached the current report limit; the passport is marked partial."]:[])
    ],
    records:recordManifest
  };
}
function buildEvidencePassportSection(passport) {
  const h=reportHtmlEscape,v=passport.verification,c=passport.coverage;
  const json=JSON.stringify(passport).replace(/</g,"\\u003c").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");
  const delivery=passport.delivery_eligibility||{};
  const deliveryReasons=Object.entries(delivery.reasons||{}).map(([reason,count])=>
    "<li>"+h(reason.replace(/_/g," "))+": <b>"+h(count)+"</b></li>"
  ).join("");
  const values=[
    ["Passport ID",passport.passport_id],
    ["Report version",passport.report_version?.version_number??"History not saved"],
    ["Dataset ID",passport.dataset.dataset_id],
    ["Included records",c.records],
    ["Source records assessed",delivery.total_rows??passport.analyst_review?.snapshot_record_count??c.records],
    ["Client-eligible records",delivery.eligible_rows??c.records],
    ["Source records withheld",delivery.withheld_rows??0],
    ["Eligibility evaluated at",delivery.evaluated_at||"—"],
    ["Source-reference coverage",c.source_reference.coverage_percent+"%"],
    ["Sample-size coverage",c.sample_size.coverage_percent+"%"],
    ["Source-connection coverage",c.source_connection.coverage_percent+"%"],
    ["Collection timestamps",c.collected_at.coverage_percent+"%"],
    ["Rights labels",c.rights_status.coverage_percent+"%"],
    ["Manifest SHA-256",v.manifest_sha256],
    ["Analyst review",passport.analyst_review?"Approved by "+(passport.analyst_review.reviewer_label||"Workspace analyst"):"No matching approval recorded"],
    ["Review recorded at",passport.analyst_review?.reviewed_at||"—"],
    ["Reviewed snapshot SHA-256",passport.analyst_review?.dataset_snapshot_sha256||"—"],
    ["Review audit event",passport.analyst_review?.review_event_id||"—"],
    ["Version receipt digest",passport.report_version?.chain_sha256||"Not recorded"],
    ["Research dossier ID",passport.report_version?.research_dossier_id||"—"],
    ["Research dossier SHA-256",passport.report_version?.research_dossier_sha256||"—"],
    ["Digital signature",v.digitally_signed?"Signed":"Not signed"]
  ];
  const table=values.map(([k,val])=>"<tr><td>"+h(k)+"</td><td>"+h(val)+"</td></tr>").join("");
  const limits=passport.limitations.map(x=>"<li>"+h(x)+"</li>").join("");
  const withheldHtml=Number(delivery.withheld_rows||0)>0
    ? "<h3>Client-delivery exclusions</h3><p>Withheld observations are not included in this report or its record manifest. Only aggregate reason counts are disclosed here.</p><ul>"+deliveryReasons+"</ul>"
    : "";
  const importRows=(passport.imports||[]).map(batch=>{
    const validation=batch.validation_report||{};
    const linked=(passport.records||[]).filter(record=>record.import_id===batch.import_id).length;
    const shortHash=batch.file_sha256?String(batch.file_sha256).slice(0,20)+"…":"Not recorded";
    return "<tr><td><code>"+h(batch.import_id)+"</code></td><td>"+h(batch.file_name||"—")+"</td><td>"+h(batch.status||"—")+"</td><td>"+linked+"</td><td>"+h(validation.valid_rows??"—")+"</td><td>"+h(validation.duplicate_rows_skipped??"—")+"</td><td>"+h(batch.rejected_rows??"—")+"</td><td><code title=\""+h(batch.file_sha256||"")+"\">"+h(shortHash)+"</code></td></tr>";
  }).join("");
  const connectionRows=(passport.source_connections||[]).map(connection=>
    "<tr><td><code>"+h(connection.source_connection_id)+"</code></td><td>"+h(connection.platform||"—")+"</td><td>"+h([connection.connector_key,connection.source_mode].filter(Boolean).join(" · ")||"—")+"</td><td>"+h(connection.connection_status||"—")+" / "+h(connection.permission_status||"—")+"</td><td>"+h((connection.permitted_uses||[]).join(", ")||"—")+"</td><td>"+h(connection.permission_reviewed_at||"—")+"</td><td>"+h(connection.retention_days??"—")+"</td></tr>"
  ).join("");
  const metricRows=(passport.metric_definitions||[]).map(metric=>
    "<tr><td><code>"+h(metric.metric_key)+"</code><br>"+h(metric.display_name||"")+"</td><td>"+h(metric.description||"—")+"</td><td>"+h(metric.formula_description||metric.denominator||"—")+"</td><td>"+h(metric.scope_definition||"—")+"</td><td>"+(metric.cross_platform_comparable===true?"Yes (dictionary flag)":"No / not established")+"</td></tr>"
  ).join("");
  const importHtml="<h3>Import and validation trail</h3><p>Each observation references its import batch. Original CSVs are not stored in this report; the file SHA-256 and retained validation summary identify the imported artifact and its checks.</p><div class=\"table-wrap\"><table><thead><tr><th>Import ID</th><th>File</th><th>Status</th><th>Linked records</th><th>Valid rows</th><th>Duplicates skipped</th><th>Rejected</th><th>Original CSV SHA-256</th></tr></thead><tbody>"+(importRows||"<tr><td colspan=\"8\">No import batches were found for this dataset.</td></tr>")+"</tbody></table></div>";
  const connectionHtml="<h3>Source connector and permission trail</h3><div class=\"table-wrap\"><table><thead><tr><th>Connection ID</th><th>Platform</th><th>Connector / mode</th><th>Connection / permission</th><th>Permitted uses</th><th>Permission reviewed</th><th>Retention days</th></tr></thead><tbody>"+(connectionRows||"<tr><td colspan=\"7\">No source-connection records are linked to the included observations.</td></tr>")+"</tbody></table></div>";
  const metricHtml="<h3>Metric definition trail</h3><div class=\"table-wrap\"><table><thead><tr><th>Metric</th><th>Description</th><th>Formula / denominator</th><th>Scope definition</th><th>Cross-platform flag</th></tr></thead><tbody>"+(metricRows||"<tr><td colspan=\"5\">No active metric definitions matched the included observations.</td></tr>")+"</tbody></table></div>";
  return '<section class="section passport"><h2>Evidence Passport</h2><p>A machine-readable record of the dataset, import batches, normalized observations, metric definitions, transformations, coverage and verification boundaries associated with this report.</p><div class="passport-banner"><b>Integrity check available · Source authenticity not certified.</b><br>The SHA-256 digest covers the included client-eligible normalized record manifest only. The analyst review digest still binds the complete source snapshot. This passport is not digitally signed by Social Intelligence Lab.</div><div class="table-wrap"><table><tbody>'+table+'</tbody></table></div>'+withheldHtml+importHtml+connectionHtml+metricHtml+'<h3>What was and was not verified</h3><ul><li>Included records and manifest digest were generated from the selected customer dataset.</li><li>Source platform authenticity: not independently verified.</li><li>Data rights and license claims: not independently verified.</li><li>Sample representativeness: not assessed.</li><li>Cross-platform equivalence: not established.</li></ul><h3>Interpretation limits</h3><ul>'+limits+'</ul><div class="passport-actions"><button id="downloadEvidencePassport" type="button">Download machine-readable Evidence Passport (.json)</button> <a href="/verify.html" target="_blank" rel="noopener noreferrer">Verify this passport ↗</a></div></section><script type="application/json" id="sil-evidence-passport">'+json+'</script><script>(function(){var b=document.getElementById("downloadEvidencePassport"),n=document.getElementById("sil-evidence-passport");if(!b||!n)return;b.addEventListener("click",function(){var blob=new Blob([JSON.stringify(JSON.parse(n.textContent),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="social-intelligence-evidence-passport.json";document.body.appendChild(a);a.click();a.remove();window.setTimeout(function(){URL.revokeObjectURL(url);},60000);});})();</script>';
}
function reportNumber(n) {
  return Number(n).toLocaleString("en-IN",{maximumFractionDigits:4});
}
function reportHtmlEscape(value) {
  return String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}
function buildReportHtml(report,dataset,client,rows,truncated,passport,competitorComparisons=[]) {
  const groups=new Map(),months=new Map(),platforms=new Set(),entities=new Set(),scopes=new Set(),methods=new Set(),rights=new Map();
  let sampleRows=0,sourceRows=0,syntheticDemoRows=0;
  let minDate="",maxDate="";
  for(const r of rows){
    platforms.add(r.platform);entities.add((r.entity_type||"other")+":"+(r.entity_key||r.entity_name||"unknown"));
    scopes.add(r.data_scope||"unspecified");methods.add(r.collection_method||"unspecified");
    if(r.sample_size!==null&&r.sample_size!==undefined)sampleRows++;
    if(r.source_reference)sourceRows++;
    if(r.data_scope==="synthetic_demo_only"||String(r.source_reference||"").startsWith("SYNTHETIC-DEMO-NOT-REAL"))syntheticDemoRows++;
    rights.set(r.rights_status,(rights.get(r.rights_status)||0)+1);
    if(!minDate||r.period_start<minDate)minDate=r.period_start;
    if(!maxDate||r.period_end>maxDate)maxDate=r.period_end;
    const key=[r.platform,r.metric_key,r.metric_unit,r.data_scope,r.collection_method].join("¦");
    if(!groups.has(key))groups.set(key,{platform:r.platform,metric:r.metric_key,unit:r.metric_unit,scope:r.data_scope,method:r.collection_method,count:0,sum:0,min:Infinity,max:-Infinity,entities:new Set(),sampleCount:0,periodStart:r.period_start,periodEnd:r.period_end});
    const g=groups.get(key),v=Number(r.metric_value);
    g.count++;g.sum+=v;g.min=Math.min(g.min,v);g.max=Math.max(g.max,v);
    g.entities.add((r.entity_type||"other")+":"+(r.entity_key||r.entity_name||"unknown"));
    if(r.sample_size!==null&&r.sample_size!==undefined)g.sampleCount++;
    if(r.period_start<g.periodStart)g.periodStart=r.period_start;
    if(r.period_end>g.periodEnd)g.periodEnd=r.period_end;
    const month=String(r.period_start||"").slice(0,7);
    const mk=[r.platform,r.metric_key,r.metric_unit,r.data_scope,r.collection_method,month].join("¦");
    if(!months.has(mk))months.set(mk,{platform:r.platform,metric:r.metric_key,unit:r.metric_unit,scope:r.data_scope,month,count:0,sum:0});
    const m=months.get(mk);m.count++;m.sum+=v;
  }
  const metricNames=new Map(state.metrics.map(m=>[m.metric_key,m.display_name]));
  const groupRows=Array.from(groups.values()).sort((a,b)=>a.platform.localeCompare(b.platform)||a.metric.localeCompare(b.metric)||a.scope.localeCompare(b.scope));
  const groupIndexes=new Map(groupRows.map((g,index)=>[[g.platform,g.metric,g.unit,g.scope,g.method].join("¦"),index]));
  const monthRows=Array.from(months.values()).sort((a,b)=>b.month.localeCompare(a.month)||a.platform.localeCompare(b.platform)||a.metric.localeCompare(b.metric)).slice(0,250);
  const h=reportHtmlEscape;
  const insights=buildReportInsights({rows,monthBuckets:Array.from(months.values()),metricDefinitions:state.metrics,truncated});
  const coverageHtml=insights.fields.map(item=>{
    const width=item.percent===null?0:item.percent;
    const label=item.percent===null?"No rows":item.percent+"%";
    return '<div class="coverage-row"><div class="coverage-copy"><b>'+h(item.label)+'</b><small>'+h(item.note)+'</small></div><div class="coverage-value"><strong>'+item.present.toLocaleString("en-IN")+' / '+insights.total.toLocaleString("en-IN")+'</strong><div class="coverage-meter"><span style="width:'+width+'%"></span></div><small>'+label+'</small></div></div>';
  }).join("");
  const warningsHtml=insights.warnings.map(item=>'<div class="review-warning '+h(item.severity)+'"><b>'+h(item.title)+'</b><span>'+h(item.detail)+'</span></div>').join("");
  const deliveryEligibility=passport.delivery_eligibility||{};
  const deliveryReasonRows=Object.entries(deliveryEligibility.reasons||{}).map(([reason,count])=>
    '<li>'+h(reason.replace(/_/g," "))+' · '+h(count.toLocaleString("en-IN"))+'</li>'
  ).join("");
  const deliveryBoundaryHtml=deliveryEligibility.total_rows!==undefined
    ? '<div class="brief-panel delivery-eligibility"><h3>Client-sharing eligibility</h3><p>All '+Number(deliveryEligibility.total_rows).toLocaleString("en-IN")+' source rows were covered by the analyst-approved snapshot. Only observations that independently passed record rights, client_reporting permitted use and retention checks are included in this deliverable.</p><div class="delivery-eligibility-stats"><span><b>'+Number(deliveryEligibility.eligible_rows||0).toLocaleString("en-IN")+'</b><small>included</small></span><span><b>'+Number(deliveryEligibility.withheld_rows||0).toLocaleString("en-IN")+'</b><small>withheld</small></span></div>'+(deliveryReasonRows?'<ul>'+deliveryReasonRows+'</ul>':'<p class="brief-footnote">No source rows were withheld by the record-level client-sharing gate.</p>')+'<small class="brief-footnote">Withheld record details are not copied into this client report or its machine-readable Passport.</small></div>'
    : "";
  const competitorNames=Array.isArray(report.report_config?.competitor_names)?report.report_config.competitor_names:[];
  const competitorRowsHtml=competitorComparisons.map(item=>{
    const percent=item.percentDifference===null?"Not calculated":(item.percentDifference>0?"+":"")+reportNumber(item.percentDifference)+"%";
    return '<tr><td>'+h(item.competitor)+'</td><td>'+h(metricNames.get(item.metricKey)||item.metricKey)+'<small>'+h(item.platform)+' · '+h(item.unit)+'</small></td><td>'+h(item.periodStart)+' to '+h(item.periodEnd)+'</td><td>'+reportNumber(item.primaryMean)+' ('+item.primaryRecordCount+' rows)</td><td>'+reportNumber(item.competitorMean)+' ('+item.competitorRecordCount+' rows)</td><td><b>'+h(percent)+'</b></td></tr>';
  }).join("");
  const competitorHtml=competitorNames.length
    ? '<section class="section"><h2>Competitor comparison</h2><p>Requested entities: '+h(competitorNames.join(", "))+'. The comparison includes only exact matches for platform, metric, unit, data scope, collection method and reporting period. Means are descriptive averages of customer-supplied rows, not market share, ranking or causal performance estimates.</p><div class="table-wrap"><table><thead><tr><th>Competitor</th><th>Comparable metric</th><th>Period</th><th>'+h(report.report_config?.primary_entity||client?.name||"Primary entity")+'</th><th>Competitor</th><th>Difference vs competitor</th></tr></thead><tbody>'+(competitorRowsHtml||'<tr><td colspan="6">No exact comparable records were found. No cross-platform, cross-unit or cross-period estimate was substituted.</td></tr>')+'</tbody></table></div><p class="note">Rows are paired only when the data dimensions and reporting window match exactly. A missing comparison is not evidence of zero activity.</p></section>'
    : "";
  const actionPlanHtml=insights.actions.map(item=>'<div class="plan-item '+h(item.priority)+'"><div><b>'+h(item.title)+'</b><small>'+h(item.evidence)+'</small></div><p><b>Next step:</b> '+h(item.nextStep)+'</p></div>').join("");
  const movementRows=insights.movements.map(item=>{
    const delta=(item.delta>0?"+":"")+reportNumber(item.delta)+" "+item.unit;
    const change=item.percentChange===null?"Not calculated":(item.percentChange>0?"+":"")+reportNumber(item.percentChange)+"%";
    const points=item.points||[];
    const values=points.map(point=>point.mean);
    const minimum=Math.min(...values),maximum=Math.max(...values);
    const bars=points.map(point=>{
      const height=maximum>minimum?18+((point.mean-minimum)/(maximum-minimum))*82:50;
      return '<span style="height:'+height.toFixed(1)+'%" title="'+h(point.month)+': '+h(reportNumber(point.mean))+' '+h(item.unit)+'"></span>';
    }).join("");
    const sparkline='<div class="movement-sparkline" role="img" aria-label="Monthly means from '+h(item.firstMonth)+' to '+h(item.latestMonth)+'">'+bars+'</div>';
    return '<tr><td><b>'+h(metricNames.get(item.metricKey)||item.metricKey)+'</b><small>'+h(item.platform)+' / '+h(item.scope)+'</small></td><td>'+h(item.firstMonth)+' to '+h(item.latestMonth)+'</td><td>'+sparkline+'</td><td>'+reportNumber(item.startMean)+' '+h(item.unit)+' to '+reportNumber(item.latestMean)+' '+h(item.unit)+'</td><td><b>'+h(delta)+'</b><small>'+h(change)+' relative change</small></td><td>'+item.startCount+' to '+item.latestCount+'</td></tr>';
  }).join("");
  const evidenceReviewHtml='<section class="section evidence-review"><div class="brief-intro"><div><div class="eyebrow">QUALITY CONTROL / REPORT INTERPRETATION</div><h2>Evidence review</h2><p>Start here before interpreting or sharing this report. These checks describe the metadata supplied with the observations; they do not certify source truth.</p></div><div class="brief-stamp"><b>Customer-supplied data</b><span>Source authenticity not independently verified</span></div></div>'+deliveryBoundaryHtml+'<div class="brief-columns"><div class="brief-panel"><h3>Evidence metadata coverage</h3><p>Presence checks across the '+insights.total.toLocaleString("en-IN")+' included observation records.</p><div class="coverage-list">'+coverageHtml+'</div></div><div class="brief-panel"><h3>Review before sharing</h3><div class="review-list">'+warningsHtml+'</div><p class="brief-footnote">A complete metadata record can still contain inaccurate or unrepresentative data. Confirm source rights and client-sharing permission independently.</p></div></div><div class="brief-panel plan-panel"><h3>Recommended review actions</h3><p>These are investigation steps tied to metadata gaps and observed group movement, not automated strategy recommendations.</p><div class="plan-list">'+(actionPlanHtml||'<div class="plan-item"><b>No immediate action triggered</b><small>Continue independent source, rights and representativeness checks.</small></div>')+'</div></div><div class="brief-panel movement-panel"><h3>Observed movement within comparable groups</h3><p>Earliest and latest available monthly means are compared only within the same platform, metric, unit, data scope and collection method. Change is descriptive, not a performance verdict.</p><div class="table-wrap"><table><thead><tr><th>Metric group</th><th>Periods</th><th>Monthly shape</th><th>Observed mean</th><th>Difference</th><th>Rows in first to last month</th></tr></thead><tbody>'+(movementRows||'<tr><td colspan="6">No metric group has two or more distinct monthly observations. A single period is not treated as a trend.</td></tr>')+'</tbody></table></div></div></section>';
  const aggregateHtml=groupRows.map((g,index)=>'<tr><td>'+h(g.platform)+'</td><td>'+h(metricNames.get(g.metric)||g.metric)+'</td><td>'+h(g.scope)+'</td><td>'+h(g.method)+'</td><td>'+g.count.toLocaleString("en-IN")+'</td><td>'+reportNumber(g.sum/g.count)+' '+h(g.unit)+'</td><td>'+reportNumber(g.min)+'–'+reportNumber(g.max)+' '+h(g.unit)+'</td><td>'+g.entities.size.toLocaleString("en-IN")+'</td><td><button class="trace-action" type="button" data-trace-group="'+index+'">Trace '+g.count+' rows ↓</button></td></tr>').join("");
  const monthlyHtml=monthRows.map(m=>'<tr><td>'+h(m.month)+'</td><td>'+h(m.platform)+'</td><td>'+h(metricNames.get(m.metric)||m.metric)+'</td><td>'+h(m.scope)+'</td><td>'+m.count+'</td><td>'+reportNumber(m.sum/m.count)+' '+h(m.unit)+'</td></tr>').join("");
  const detailRows=rows.map(r=>{
    const key=[r.platform,r.metric_key,r.metric_unit,r.data_scope,r.collection_method].join("¦");
    const groupIndex=groupIndexes.get(key);
    const flags=r.quality_flags&&typeof r.quality_flags==="object"?JSON.stringify(r.quality_flags):String(r.quality_flags??"—");
    const permitted=Array.isArray(r.permitted_uses)?r.permitted_uses.join(", "):"—";
    return '<tr data-group-index="'+h(groupIndex??"")+'"><td><code title="'+h(r.record_id||"")+'">'+h(r.record_id||"—")+'</code></td><td><code title="'+h(r.record_fingerprint||"")+'">'+h(r.record_fingerprint?String(r.record_fingerprint).slice(0,18)+"…":"—")+'</code></td><td><code>'+h(r.import_id||"—")+'</code></td><td><code>'+h(r.source_connection_id||"—")+'</code></td><td>'+h(r.period_start)+' → '+h(r.period_end)+'</td><td>'+h(r.platform)+'</td><td>'+h(r.entity_type)+' · '+h(r.entity_name)+'</td><td>'+h(metricNames.get(r.metric_key)||r.metric_key)+'</td><td>'+reportNumber(r.metric_value)+' '+h(r.metric_unit)+'</td><td>'+h(r.sample_size??"—")+'</td><td>'+h(r.data_scope)+'</td><td>'+h(r.collection_method)+'</td><td>'+h(r.observed_at||"—")+'</td><td>'+h(r.collected_at||"—")+'</td><td>'+h(r.rights_status||"—")+'</td><td>'+h(permitted)+'</td><td>'+h(r.source_reference||"—")+'</td><td>'+h(flags)+'</td></tr>';
  }).join("");
  const rightRows=Array.from(rights.entries()).map(([k,v])=>'<li>'+h(k)+': <b>'+v.toLocaleString("en-IN")+'</b></li>').join("");
  const generated=new Date().toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"});
  const reportType=(report.report_type||"custom_research").replace(/_/g," ");
  const evidencePassportSection=buildEvidencePassportSection(passport);
  const clientGeographicCoverage=buildGeographicCoverage(rows,{
    purpose:"client_reporting",
    asOf:passport.delivery_eligibility?.evaluated_at||new Date()
  });
  const geographyPlaceRows=clientGeographicCoverage.points.map(point=>'<li>'+h([point.locality_name,point.admin1_name,point.country_name||point.country_code].filter(Boolean).join(", "))+' · '+point.record_count.toLocaleString("en-IN")+' records · '+h(point.precision)+'</li>').join("");
  const geographyReportHtml=clientGeographicCoverage.map_available
    ? '<section class="section geography-report"><h2>Geographic coverage</h2><p>Only source-provided WGS84 centroids explicitly permitted for client reporting are included. SIL does not infer locations from entity names, addresses or account context. These source declarations have not been independently verified.</p><div class="geography-report-map">'+renderGeographySvg(clientGeographicCoverage,{interactive:false,report:true})+'</div><ul class="geography-report-places">'+geographyPlaceRows+'</ul><p class="note">'+clientGeographicCoverage.map_eligible_rows.toLocaleString("en-IN")+' eligible records · '+clientGeographicCoverage.unique_points+' unique centroid locations · '+clientGeographicCoverage.unique_countries+' countries · '+clientGeographicCoverage.permission_denied_rows.toLocaleString("en-IN")+' rows withheld by map permissions · '+clientGeographicCoverage.expired_rows_excluded.toLocaleString("en-IN")+' expired or invalid-expiry rows excluded. Centroids are not exact addresses or person-level positions.</p></section>'
    : '<section class="section geography-report"><h2>Geographic coverage</h2><p>No source-provided centroids are currently eligible for client reporting.</p><p class="note">'+clientGeographicCoverage.rows_with_geography.toLocaleString("en-IN")+' rows contain geographic metadata; '+clientGeographicCoverage.rows_without_coordinates.toLocaleString("en-IN")+' are country/region-only, '+clientGeographicCoverage.permission_denied_rows.toLocaleString("en-IN")+' are withheld by usage or rights permissions, '+clientGeographicCoverage.expired_rows_excluded.toLocaleString("en-IN")+' have expired or invalid expiry metadata, '+clientGeographicCoverage.invalid_geography_rows.toLocaleString("en-IN")+' are invalid and '+clientGeographicCoverage.synthetic_rows_excluded.toLocaleString("en-IN")+' synthetic rows are excluded. No locations were inferred.</p></section>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(report.report_name)} · Social Intelligence Lab</title>
<style>
:root{font-family:Inter,Arial,sans-serif;color:#17212b;background:#f5f7f8}*{box-sizing:border-box}body{margin:0;padding:36px;line-height:1.5}.page{max-width:1200px;margin:auto;background:#fff;padding:42px;border:1px solid #e0e7e9;border-radius:18px}.top{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #17212b;padding-bottom:22px}.eyebrow{font-size:11px;letter-spacing:.15em;text-transform:uppercase;color:#52706b;font-weight:800}.brand{font-size:12px;font-weight:800;letter-spacing:.12em}.top small,.muted{color:#62717a}.top h1{font-size:34px;line-height:1.15;margin:12px 0 8px}.meta{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}.stat{padding:16px;background:#f1f5f4;border:1px solid #e0e8e5;border-radius:12px}.stat small{display:block;color:#60716d;font-size:10px;letter-spacing:.1em;text-transform:uppercase}.stat b{display:block;font-size:23px;margin-top:6px}.evidence-review{padding:24px;border:1px solid #dce6df;border-radius:18px;background:#f8faf7}.brief-intro{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-bottom:18px}.brief-intro h2{font-size:24px;margin:7px 0}.brief-intro p{max-width:680px}.brief-stamp{min-width:190px;padding:13px 15px;border:1px solid #d9e5da;border-radius:10px;background:#fff}.brief-stamp b,.brief-stamp span{display:block}.brief-stamp b{font-size:11px;color:#315e4b}.brief-stamp span{font-size:10px;color:#69777a;margin-top:4px}.brief-columns{display:grid;grid-template-columns:1.15fr .85fr;gap:14px}.brief-panel{min-width:0;padding:17px;border:1px solid #e0e8e2;border-radius:12px;background:#fff}.brief-panel h3{font-size:14px;margin:0 0 5px}.brief-panel>p{margin:0 0 12px}.coverage-list{display:grid;gap:12px}.coverage-row{display:grid;grid-template-columns:1fr minmax(110px,150px);gap:12px;align-items:center}.coverage-copy b,.coverage-copy small,.coverage-value strong,.coverage-value small{display:block}.coverage-copy b{font-size:11px}.coverage-copy small,.coverage-value small{font-size:9px;color:#738078;margin-top:2px}.coverage-value{text-align:right}.coverage-value strong{font-size:10px}.coverage-meter{height:5px;background:#edf1ed;border-radius:99px;overflow:hidden;margin-top:5px}.coverage-meter span{display:block;height:100%;background:#668b70;border-radius:99px}.review-list{display:grid;gap:8px}.review-warning{padding:10px 11px;border:1px solid #e6e9e6;border-left:3px solid #82928a;border-radius:8px;background:#fbfcfa}.review-warning b,.review-warning span{display:block}.review-warning b{font-size:10px;margin-bottom:3px}.review-warning span{font-size:10px;color:#68756f}.review-warning.hold{border-left-color:#bd8051;background:#fffaf5}.review-warning.review{border-left-color:#9a9861;background:#fffdf4}.review-warning.context{border-left-color:#7892a1;background:#f8fbfc}.review-warning.note{border-left-color:#668b70;background:#f8fbf8}.brief-footnote{font-size:10px!important;color:#748078!important;margin:12px 0 0!important}.movement-panel{margin-top:14px}.movement-panel td small{display:block;color:#6d7973;margin-top:3px;font-size:9px}.movement-panel td b{font-size:11px}.movement-sparkline{height:38px;min-width:92px;display:flex;align-items:flex-end;gap:3px}.movement-sparkline span{display:block;flex:1;min-width:3px;background:#668b70;border-radius:3px 3px 0 0}.plan-list{display:grid;gap:8px}.plan-item{padding:10px 12px;border:1px solid #e0e8e2;border-left:3px solid #7892a1;border-radius:8px;background:#fff}.plan-item.blocker{border-left-color:#bd8051}.plan-item.review{border-left-color:#9a9861}.plan-item.investigate{border-left-color:#668b70}.plan-item b,.plan-item small{display:block}.plan-item b{font-size:10px}.plan-item small,.plan-item p{font-size:10px;color:#68756f;margin:4px 0 0}.plan-item p{line-height:1.45}@media print{.evidence-review{background:#fff;border-color:#cbd5ce;padding:16px}.brief-panel{break-inside:avoid}.review-warning{break-inside:avoid}}@media(max-width:720px){.brief-intro{flex-direction:column}.brief-stamp{width:100%}.brief-columns{grid-template-columns:1fr}.coverage-row{grid-template-columns:1fr 110px}.evidence-review{padding:16px}.movement-panel .table-wrap{overflow:visible}.movement-panel table{font-size:9px}}.section{margin:30px 0}.section h2{font-size:17px;margin:0 0 12px}.section p,.note{font-size:12px;color:#52616a}.table-wrap{overflow:auto;border:1px solid #e3e9eb;border-radius:10px}table{border-collapse:collapse;width:100%;font-size:11px}th{text-align:left;background:#eef2f2;color:#43525a;font-size:9px;letter-spacing:.08em;text-transform:uppercase}th,td{padding:9px 10px;border-bottom:1px solid #e7edef;vertical-align:top}tr:last-child td{border-bottom:0}.quality{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.quality>div{padding:15px;border:1px solid #e1e8e9;border-radius:10px}.quality ul{margin:8px 0 0;padding-left:18px;font-size:11px}.callout{padding:15px;background:#fff8e9;border:1px solid #ead9af;border-radius:10px;font-size:12px;color:#5d4c27}.trace-action{background:#edf5ef;border:1px solid #c7d9ca;color:#244a35;border-radius:7px;padding:7px 10px;font-size:10px;font-weight:800;cursor:pointer;white-space:nowrap}.trace-control{margin:0 0 12px}.trace-action:hover{background:#dcebe0}.passport{border:1px solid #cfded1;background:#f7faf6;padding:18px;border-radius:12px}.passport h3{font-size:13px;margin:18px 0 6px}.passport ul{font-size:11px;color:#52616a;padding-left:18px}.passport-banner{background:#eef5ed;border:1px solid #d7e4d6;border-radius:8px;padding:12px;margin:12px 0;font-size:11px;color:#425e48}.passport-actions button{background:#244a35;color:#fff;border:0;border-radius:7px;padding:11px 15px;font-weight:750;cursor:pointer;margin-top:9px}.actions{display:flex;justify-content:flex-end;margin-bottom:18px}.actions button{background:#17212b;color:white;border:0;border-radius:8px;padding:11px 16px;font-weight:700;cursor:pointer}@media print{body{padding:0;background:#fff}.page{border:0;border-radius:0;padding:0;max-width:none}.actions,.passport-actions,.trace-control,.trace-action{display:none}.section{break-inside:avoid}.table-wrap{overflow:visible}table{font-size:8px}th,td{padding:5px}.detail{break-before:page}}@media(max-width:720px){body{padding:10px}.page{padding:18px}.top{flex-direction:column}.meta{grid-template-columns:repeat(2,1fr)}.quality{grid-template-columns:1fr}}
.geography-report-map{border:1px solid #dce6df;border-radius:12px;background:#f4f8f1;overflow:hidden;padding:12px;margin:14px 0}.geography-report-map .ag-geography-svg{display:block;width:100%;height:auto;max-height:380px}.geography-report-map .ag-geography-land{fill:#dce8d4;stroke:#b8c8ad;stroke-width:.7}.geography-report-map .ag-geography-graticule path{stroke:#d9e3d5;stroke-width:.6;fill:none}.geography-report-map .ag-geography-marker circle{fill:#587b52;stroke:#fff;stroke-width:1.8}.geography-report-places{columns:2;column-gap:24px;color:#52645a;font-size:11px;line-height:1.8}.geography-report .note{color:#748477;font-size:10px;line-height:1.6}@media(max-width:720px){.geography-report-places{columns:1}}</style></head><body><main class="page">
<div class="actions"><button id="printReport" type="button">Print / Save as PDF</button></div>
<header class="top"><div><div class="eyebrow">Social Intelligence Lab · Research report</div><h1>${h(report.report_name)}</h1><div class="muted">${h(reportType)} · ${h(client?.name||dataset?.name||"Workspace dataset")}</div></div><div style="text-align:right"><div class="brand">SOCIAL INTELLIGENCE LAB</div><small>Generated ${h(generated)}</small><br><small>Customer workspace report</small></div></header>
<div class="meta">
<div class="stat"><small>Observations included</small><b>${rows.length.toLocaleString("en-IN")}${truncated?"+":""}</b></div>
<div class="stat"><small>Platforms observed</small><b>${platforms.size}</b></div>
<div class="stat"><small>Distinct entities</small><b>${entities.size.toLocaleString("en-IN")}</b></div>
<div class="stat"><small>Reporting period</small><b style="font-size:15px">${h(minDate||"—")}<br>to ${h(maxDate||"—")}</b></div>
</div>
${evidenceReviewHtml}
${competitorHtml}
<section class="section"><h2>Executive data summary</h2><p>${report.report_config?.business_question?'<b>Business question:</b> '+h(report.report_config.business_question)+' ':''}This report summarizes ${rows.length.toLocaleString("en-IN")}${truncated?" or more":""} normalized observations from dataset <b>${h(dataset?.name||"Unnamed dataset")}</b>. Measurements are grouped within the same platform, metric, unit, data scope and collection method. Means are unweighted averages of observed rows; they are not population estimates.</p></section>
<section class="section"><h2>Metric breakdown</h2><p>Every aggregate is traceable to its constituent normalized observations. Use “Trace rows” to filter the register to the exact group behind a number.</p><div class="table-wrap"><table><thead><tr><th>Platform</th><th>Metric</th><th>Data scope</th><th>Method</th><th>Rows</th><th>Mean observed value</th><th>Min–max</th><th>Entities</th><th>Lineage</th></tr></thead><tbody>${aggregateHtml||'<tr><td colspan="9">No observations are available in this dataset.</td></tr>'}</tbody></table></div></section>
<section class="section"><h2>Monthly observations</h2><p>Monthly averages are shown only within the matching platform, metric and scope groups. No cross-platform pooling is performed.</p><div class="table-wrap"><table><thead><tr><th>Month</th><th>Platform</th><th>Metric</th><th>Scope</th><th>Rows</th><th>Mean observed value</th></tr></thead><tbody>${monthlyHtml||'<tr><td colspan="6">No monthly observations.</td></tr>'}</tbody></table></div>${months.size>250?'<p class="note">Showing the latest 250 grouped month rows.</p>':""}</section>
<section class="section"><h2>Data coverage and provenance</h2><div class="quality">
<div><b>Source coverage</b><ul><li>Sample size supplied: ${sampleRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Source reference supplied: ${sourceRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Distinct data scopes: ${scopes.size}</li><li>Collection methods: ${methods.size}</li><li>Synthetic demo rows: ${syntheticDemoRows.toLocaleString("en-IN")}</li></ul></div>
<div><b>Rights labels in supplied records</b><ul>${rightRows||"<li>Not specified</li>"}</ul></div>
</div></section>
${geographyReportHtml}
${evidencePassportSection}
<section class="section"><h2>Methodology and interpretation</h2>${syntheticDemoRows?'<div class="callout"><b>SYNTHETIC DEMO DATA — NOT REAL PERFORMANCE.</b> '+syntheticDemoRows.toLocaleString("en-IN")+' included rows are fabricated solely to test the import and reporting workflow. They are not observed platform data, benchmarks, estimates or recommendations.</div>':""}<div class="callout"><b>Evidence limitation.</b> These observations were supplied by the customer and are marked customer-owned. The source claims and collection coverage have not been independently verified by Social Intelligence Lab. A sampled social metric is not equivalent to total platform activity, market size, demand or purchase intent.</div><p>Metrics are kept separate by platform, metric key, unit, data scope and collection method. Mean values are unweighted and descriptive only. The report does not infer causation, sentiment, audience representativeness or willingness to pay.</p></section>
<section class="section detail" id="observationRegister"><h2>Observation register and lineage</h2><p id="traceStatus">Showing all ${rows.length.toLocaleString("en-IN")} normalized observation rows. Raw post text, captions and comments are not included.</p><button class="trace-action trace-control" id="clearTraceFilter" type="button">Clear group filter</button><div class="table-wrap"><table><thead><tr><th>Record ID</th><th>Fingerprint</th><th>Import batch ID</th><th>Source connection ID</th><th>Period</th><th>Platform</th><th>Entity</th><th>Metric</th><th>Value</th><th>Sample size</th><th>Scope</th><th>Collection method</th><th>Observed at</th><th>Collected at</th><th>Rights</th><th>Permitted uses</th><th>Source reference</th><th>Quality flags</th></tr></thead><tbody id="observationRows">${detailRows||'<tr><td colspan="18">No observation records.</td></tr>'}</tbody></table></div></section>
<footer class="section note">Social Intelligence Lab · Generated from customer workspace data · Generated ${h(generated)} · This report preserves the supplied record values and does not certify the underlying source.</footer>
</main><script>(function(){
const rows=Array.from(document.querySelectorAll("#observationRows tr[data-group-index]"));
const status=document.getElementById("traceStatus"),clear=document.getElementById("clearTraceFilter"),print=document.getElementById("printReport");if(print)print.addEventListener("click",()=>window.print());
document.querySelectorAll("[data-trace-group]").forEach(button=>button.addEventListener("click",()=>{
 const group=button.getAttribute("data-trace-group");let count=0;
 rows.forEach(row=>{const match=row.getAttribute("data-group-index")===group;row.hidden=!match;if(match)count++;});
 if(status)status.textContent="Showing "+count+" source records for the selected platform, metric, unit, scope and collection method group.";
 const target=document.getElementById("observationRegister");if(target)target.scrollIntoView({behavior:"smooth",block:"start"});
}));
if(clear)clear.addEventListener("click",()=>{rows.forEach(row=>row.hidden=false);if(status)status.textContent="Showing all "+rows.length.toLocaleString("en-IN")+" normalized observation rows.";});
})();</script></body></html>`;
}
async function generateReport(reportId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const report=state.reports.find(r=>r.report_id===reportId);
  if(!report) throw new Error("Saved report not found.");
  const datasetId=report.report_config?.dataset_id;
  const dataset=state.datasets.find(d=>d.dataset_id===datasetId);
  if(!dataset) throw new Error("The source dataset for this report is no longer available.");
  const client=state.clients.find(c=>c.client_id===dataset.client_id)||null;
  toast("Preparing report and recording its version…");

  const delivery=await runApprovedReportDelivery({
    context,report,dataset,client,metricDefinitions:state.metrics,
    assertWorkspaceContext,
    loadRows:requestedDatasetId=>fetchReportRows(requestedDatasetId,10000,context),
    loadReviewEvents:(targetReportId,workspaceContext)=>query(neon.from("audit_events")
      .select("audit_event_id,action,metadata,occurred_at")
      .eq("org_id",workspaceContext.orgId).eq("workspace_id",workspaceContext.workspaceId)
      .eq("target_type","saved_report").eq("target_id",targetReportId)
      .eq("action","report.analyst.reviewed").order("occurred_at",{ascending:false}).limit(100)),
    buildSnapshotHash:buildWorkflowSnapshotHash,
    buildInsights:buildReportInsights,
    buildPassport:buildEvidencePassport,
    persistPassport:(reportRecord,passport,rows,truncated,workspaceContext)=>
      persistReportVersion(reportRecord,passport,rows,truncated,workspaceContext),
    renderArtifact:({report:reportRecord,dataset:datasetRecord,client:clientRecord,rows,truncated,passport})=>{
      const workflowConfig=reportRecord.report_config||{};
      const competitorComparisons=buildCompetitorComparisons({
        rows,
        primaryEntityName:workflowConfig.primary_entity||clientRecord?.name||"",
        competitors:Array.isArray(workflowConfig.competitor_names)?workflowConfig.competitor_names:[],
        purpose:"client_reporting"
      });
      assertWorkspaceContext(context);
      return buildReportHtml(reportRecord,datasetRecord,clientRecord,rows,truncated,passport,competitorComparisons);
    },
    deliverArtifact:(html)=>{
      assertWorkspaceContext(context);
      downloadFile(slugify(report.report_name||"social-intelligence-report")+".html",html,"text/html;charset=utf-8");
    }
  });
  toast("Report generated with "+delivery.recordCount+" client-eligible records; "+delivery.withheldRecordCount+" source rows withheld. Passport and version "+delivery.passport.report_version.version_number+" recorded in private history.");
}


async function persistReportVersion(report,passport,rows,truncated,context=captureWorkspaceContext()) {
  const lockName=["sil-report-version",context.orgId,context.workspaceId,report.report_id].join(":");
  return withReportVersionLock(lockName,async()=>{
    assertWorkspaceContext(context);
    const response=await query(neon.rpc("append_report_passport_version",{
      p_org_id:context.orgId,
      p_workspace_id:context.workspaceId,
      p_report_id:report.report_id,
      p_passport:passport,
      p_record_count:rows.length,
      p_partial:truncated===true
    }));
    assertWorkspaceContext(context);
    const inserted=Array.isArray(response)?response[0]:response;
    if(!inserted?.audit_event_id||!inserted?.metadata) {
      throw new Error("The database could not verify your workspace access or append the Evidence Passport version. No report was downloaded.");
    }
    const metadata=inserted.metadata;
    const versionNumber=Number(metadata.version_number);
    if(!Number.isSafeInteger(versionNumber)||versionNumber<1||
       metadata.history_schema!=="social-intelligence-lab/report-version/v2"||
       metadata.research_dossier_id!==passport.passport_id||
       !/^[0-9a-f]{64}$/.test(String(metadata.research_dossier_sha256||""))||
       !/^[0-9a-f]{64}$/.test(String(metadata.chain_sha256||""))||
       metadata.chain_hash_canonicalization!=="PostgreSQL jsonb::text UTF-8 SHA-256") {
      throw new Error("The database returned an invalid Evidence Passport version receipt. No report was downloaded.");
    }
    state.reportEvents.unshift(inserted);
    passport.report_version={report_id:report.report_id,version_number:versionNumber,
      previous_manifest_sha256:metadata.previous_manifest_sha256||null,
      previous_chain_sha256:metadata.previous_chain_sha256||null,
      chain_sha256:metadata.chain_sha256,history_persisted:true,
      history_event_id:inserted.audit_event_id,history_storage:"private_workspace_audit_log",
      version_lock_strategy:metadata.version_lock_strategy,
      research_dossier_id:metadata.research_dossier_id,
      research_dossier_sha256:metadata.research_dossier_sha256,
      chain_hash_canonicalization:metadata.chain_hash_canonicalization};
    passport.verification.history_chain_sha256=metadata.chain_sha256;
    passport.verification.history_chain_canonicalization=metadata.chain_hash_canonicalization;
    return passport;
  });
}

async function fetchReportHistoryPage(reportId, context, cursor=null) {
  assertWorkspaceContext(context);
  let request=neon.from("audit_events").select("audit_event_id,metadata,occurred_at")
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
    .eq("target_type","saved_report").eq("target_id",reportId)
    .eq("action","report.passport.generated");
  if(cursor)request=request.or(buildReportHistoryCursorFilter(cursor));
  const fetched=await query(request
    .order("occurred_at",{ascending:false})
    .order("audit_event_id",{ascending:false})
    .limit(REPORT_HISTORY_PAGE_SIZE+1));
  assertWorkspaceContext(context);
  const hasMore=fetched.length>REPORT_HISTORY_PAGE_SIZE;
  const events=fetched.slice(0,REPORT_HISTORY_PAGE_SIZE);
  const last=events[events.length-1]||null;
  if(hasMore&&(!last?.occurred_at||!last?.audit_event_id)) {
    throw new Error("The database returned an incomplete report-history cursor. No older page was loaded.");
  }
  return {
    events,
    hasMore,
    cursor:last?{occurred_at:last.occurred_at,audit_event_id:last.audit_event_id}:null
  };
}

function renderReportHistoryPanel(panel, history) {
  const {report,events,hasMore,loading,error}=history;
  if(!events.length) {
    if(loading) {
      panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>Loading private audit records…</small></div>';
      return;
    }
    panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>No generated passports recorded yet</small></div><p class="ag-help">'+(error?esc(error):'Generate the first report to start a version history. Earlier report downloads made before version tracking was enabled are not included.')+'</p><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button>';
    return;
  }
  const integrity=evaluateReportHistoryLinks(events,{hasMore});
  const integrityLabel=integrity.status==="linked"?"CHAIN LINKS MATCH":
    integrity.status==="broken"?"CHAIN LINK MISMATCH":"CHAIN INCOMPLETE";
  const integrityClass=integrity.status==="linked"?"ag-pill":"ag-pill warn";
  const digestChecks=Array.isArray(history.digestChecks)?history.digestChecks:[];
  const digestByEvent=new Map(digestChecks.map(item=>[String(item.audit_event_id),item]));
  const mismatchCount=digestChecks.filter(item=>item.status==="mismatch").length;
  const matchCount=digestChecks.filter(item=>item.status==="match").length;
  const digestUnverifiableCount=Math.max(0,events.length-matchCount-mismatchCount);
  const digestLabel=mismatchCount
    ? "RECEIPT DIGEST MISMATCH"
    : history.digestError
      ? "DIGEST CHECK UNAVAILABLE"
      : digestUnverifiableCount
        ? "DIGEST CHECK INCOMPLETE"
        : "RECEIPT DIGESTS MATCH";
  const digestClass=mismatchCount||history.digestError||digestUnverifiableCount
    ? "ag-pill warn":"ag-pill";
  const orderedEvents=[...events].sort((a,b)=>{
    const versionDifference=Number(b.metadata?.version_number||0)-Number(a.metadata?.version_number||0);
    if(versionDifference!==0)return versionDifference;
    const timeDifference=Date.parse(b.occurred_at||"")-Date.parse(a.occurred_at||"");
    if(Number.isFinite(timeDifference)&&timeDifference!==0)return timeDifference;
    return String(b.audit_event_id||"").localeCompare(String(a.audit_event_id||""));
  });
  const rows=orderedEvents.map((event,index)=>{
    const m=event.metadata||{};
    const parsedDate=event.occurred_at?new Date(event.occurred_at):null;
    const when=parsedDate&&!Number.isNaN(parsedDate.getTime())?parsedDate.toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"}):"—";
    const manifest=String(m.manifest_sha256||""),review=String(m.review_snapshot_sha256||""),reviewEvent=String(m.review_event_id||""),previous=String(m.previous_manifest_sha256||""),previousChain=String(m.previous_chain_sha256||""),chain=String(m.chain_sha256||"");
    const check=digestByEvent.get(String(event.audit_event_id));
    const digestStatus=check?.status==="match"
      ? '<span class="ag-pill">MATCH</span>'
      : check?.status==="mismatch"
        ? '<span class="ag-pill warn">MISMATCH</span>'
        : '<span class="ag-pill muted">NOT AVAILABLE</span>';
    return '<tr><td><b>v'+esc(m.version_number??"—")+'</b>'+(index===0?' <span class="ag-pill">LATEST</span>':"")+'</td><td>'+esc(when)+'</td><td>'+esc(m.passport_id||"—")+'</td><td>'+esc(Number(m.record_count||0).toLocaleString("en-IN"))+(m.partial?' <span class="ag-pill warn">PARTIAL</span>':"")+'</td><td><code title="'+esc(manifest)+'">'+esc(manifest?manifest.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(review)+'">'+esc(review?review.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(reviewEvent)+'">'+esc(reviewEvent?reviewEvent.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(previous)+'">'+esc(previous?previous.slice(0,18)+"…":"Initial version")+'</code></td><td><code title="'+esc(previousChain)+'">'+esc(previousChain?previousChain.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(chain)+'">'+esc(chain?chain.slice(0,18)+"…":"—")+'</code></td><td>'+digestStatus+'</td></tr>';
  }).join("");
  const pageStatus=hasMore
    ? "Showing "+events.length+" loaded receipts · older versions are available."
    : "All available report-history pages have been loaded.";
  const olderButton=hasMore
    ? '<button class="ag-button ag-button-secondary" data-action="load-older-report-history" type="button" '+(loading?'disabled':'')+'>'+(loading?'Loading older versions…':'Load older versions')+'</button>'
    : '<span class="ag-pill muted">END OF HISTORY</span>';
  panel.innerHTML='<div class="ag-section-title"><div><h4>Version history · '+esc(report.report_name)+'</h4><small>'+events.length+' loaded version'+(events.length===1?"":"s")+' · <span class="'+integrityClass+'" title="'+esc(integrity.message)+'">'+integrityLabel+'</span> · <span class="'+digestClass+'" title="Recomputed SHA-256 over the canonical PostgreSQL jsonb::text receipt payload">'+digestLabel+'</span></small></div><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button></div><div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Version</th><th>Generated</th><th>Passport</th><th>Records</th><th>Manifest digest</th><th>Review snapshot</th><th>Review event</th><th>Previous manifest digest</th><th>Previous receipt digest</th><th>Receipt digest</th><th>Digest recomputation</th></tr></thead><tbody>'+rows+'</tbody></table></div><div class="ag-section-title"><small>'+esc(pageStatus)+'</small>'+olderButton+'</div>'+(history.digestError?'<p class="ag-help" role="alert">'+esc(history.digestError)+'</p>':'')+(error?'<p class="ag-help" role="alert">'+esc(error)+'</p>':'')+'<p class="ag-help">'+esc(integrity.message)+' Each v2 receipt digest is recomputed using the canonical PostgreSQL jsonb::text receipt fields. Legacy or unsupported receipts are left unverified. The Evidence Passport dossier digest cannot be recomputed from history alone because the Passport contents are not stored in the audit event. Matching receipt digests do not establish a digital signature or authenticate the original source data.</p>';
}

async function viewReportHistory(reportId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const panel=$("reportHistoryPanel");
  if(!panel)throw new Error("Report history panel is unavailable. Reopen the Reports tab.");
  const report=state.reports.find(r=>r.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  const history={
    reportId,report,context,events:[],cursor:null,hasMore:false,
    loading:true,error:null,sequence:++reportHistoryLoadSequence
  };
  activeReportHistory=history;
  panel.hidden=false;
  renderReportHistoryPanel(panel,history);
  try {
    const page=await fetchReportHistoryPage(reportId,context);
    if(activeReportHistory!==history)return;
    assertWorkspaceContext(context);
    history.events=page.events;
    history.cursor=page.cursor;
    history.hasMore=page.hasMore;
    try {
      history.digestChecks=await verifyReportHistoryReceiptDigests(history.events,sha256);
    } catch(digestError) {
      history.digestError="Receipt digest recomputation was unavailable: "+(digestError.message||"cryptographic check failed")+".";
      history.digestChecks=[];
    }
    if(activeReportHistory!==history)return;
    assertWorkspaceContext(context);
  } catch(error) {
    if(activeReportHistory!==history)return;
    history.error=error.message||"Could not load report history.";
  } finally {
    if(activeReportHistory===history) {
      history.loading=false;
      renderReportHistoryPanel(panel,history);
    }
  }
}

async function loadOlderReportHistory() {
  const history=activeReportHistory;
  if(!history||!history.hasMore||history.loading)return;
  const panel=$("reportHistoryPanel");
  if(!panel)return;
  assertWorkspaceContext(history.context);
  history.loading=true;
  history.error=null;
  renderReportHistoryPanel(panel,history);
  try {
    const page=await fetchReportHistoryPage(history.reportId,history.context,history.cursor);
    if(activeReportHistory!==history)return;
    assertWorkspaceContext(history.context);
    const knownIds=new Set(history.events.map(event=>String(event.audit_event_id)));
    const duplicates=page.events.filter(event=>knownIds.has(String(event.audit_event_id)));
    if(duplicates.length) {
      throw new Error("The report-history page repeated previously loaded events. The cursor was not advanced; retry this page.");
    }
    if(history.hasMore&&!page.events.length) {
      throw new Error("The report-history page was empty while the database indicated older events. The cursor was not advanced.");
    }
    const combinedEvents=[...history.events,...page.events];
    let digestChecks=[];
    let digestError=null;
    try {
      digestChecks=await verifyReportHistoryReceiptDigests(combinedEvents,sha256);
    } catch(checkError) {
      digestError="Receipt digest recomputation was unavailable: "+(checkError.message||"cryptographic check failed")+".";
    }
    if(activeReportHistory!==history)return;
    assertWorkspaceContext(history.context);
    history.events=combinedEvents;
    history.digestChecks=digestChecks;
    history.digestError=digestError;
    history.cursor=page.cursor;
    history.hasMore=page.hasMore;
  } catch(error) {
    if(activeReportHistory!==history)return;
    history.error=error.message||"Could not load older report versions.";
    toast(history.error,true);
  } finally {
    if(activeReportHistory===history) {
      history.loading=false;
      renderReportHistoryPanel(panel,history);
    }
  }
}

async function createReport(form) {
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||""), ds=state.datasets.find(d=>d.dataset_id===datasetId);
  if(!ds) throw new Error("Select a dataset.");
  const type=String(fd.get("report_type")||"custom_research");
  const name=String(fd.get("report_name")||"").trim();
  await query(neon.from("saved_reports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,client_id:ds.client_id||null,
    report_name:name,report_type:type,report_config:{dataset_id:ds.dataset_id,dataset_name:ds.name,created_from:"agency_desk",output:"data_export",narrative_generated:false,workflow_schema:"sil/client-workflow/v1",workflow_status:"draft",business_question:String(fd.get("business_question")||"").trim().slice(0,500),primary_entity:String(fd.get("primary_entity")||"").trim().slice(0,100),competitor_names:parseCompetitorNames(String(fd.get("competitor_names")||""))},
    report_status:"draft",created_by:state.user.id
  }).select("report_id"));
  await loadWorkspace();navTo("reports");toast("Report brief saved as draft.");
}

function workflowNumber(value) {
  return Number(value).toLocaleString("en-IN",{maximumFractionDigits:2});
}

function truncateEvidenceLabel(value, limit = 24) {
  const text = String(value ?? "");
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}

function renderEvidenceNetwork(rows) {
  const network = buildEvidenceNetwork({ rows, maxEntities: 8, maxMetricGroups: 10, maxPlatforms: 6 });
  if (!network.representedRecords || !network.entities.length || !network.metricGroups.length || !network.platforms.length) {
    return '<div class="ag-evidence-network-empty">' + empty(
      "Not enough structured evidence to draw a network",
      "SIL needs a numeric observation with an entity, metric and platform. Missing links are not inferred."
    ) + '</div>';
  }

  const width = 960, nodeWidth = 226, nodeHeight = 46, step = 66;
  const columns = [
    { key: "entities", title: "ENTITIES", x: 24 },
    { key: "metricGroups", title: "METRIC GROUPS", x: 367 },
    { key: "platforms", title: "PLATFORMS", x: 710 }
  ];
  const maxCount = Math.max(1, ...network.links.map(link => link.count));
  const maxNodes = Math.max(network.entities.length, network.metricGroups.length, network.platforms.length);
  const height = Math.max(220, 90 + maxNodes * step);
  const positions = { entities: new Map(), metricGroups: new Map(), platforms: new Map() };

  for (const column of columns) {
    network[column.key].forEach((item, index) => {
      positions[column.key].set(item.id, { x: column.x, y: 48 + index * step + nodeHeight / 2 });
    });
  }

  const pathFor = (source, target) => {
    const bend = Math.max(28, (target.x - (source.x + nodeWidth)) * .42);
    return "M " + (source.x + nodeWidth) + " " + source.y
      + " C " + (source.x + nodeWidth + bend) + " " + source.y
      + ", " + (target.x - bend) + " " + target.y
      + ", " + target.x + " " + target.y;
  };
  const links = network.links.map(link => {
    const source = link.kind === "entity-metric"
      ? positions.entities.get(link.source) : positions.metricGroups.get(link.source);
    const target = link.kind === "entity-metric"
      ? positions.metricGroups.get(link.target) : positions.platforms.get(link.target);
    if (!source || !target) return "";
    const stroke = link.kind === "entity-metric" ? "#8da66d" : "#83a3a0";
    const strokeWidth = Math.min(5.5, 1.2 + Math.log2(link.count + 1) * 1.3);
    const title = link.count + " observed record" + (link.count === 1 ? "" : "s");
    return '<path class="ag-evidence-edge ' + link.kind + '" d="' + pathFor(source, target)
      + '" stroke="' + stroke + '" stroke-width="' + strokeWidth.toFixed(1) + '"><title>'
      + esc(title) + '</title></path>';
  }).join("");

  const nodeMarkup = (column, item) => {
    const pos = positions[column.key].get(item.id);
    const x = pos.x, y = pos.y - nodeHeight / 2;
    const subtitle = item.count + " observed record" + (item.count === 1 ? "" : "s");
    let detail = item.label + " · " + subtitle;
    if (column.key === "entities") {
      detail += " · Entity type: " + JSON.parse(item.id)[0];
    } else if (column.key === "metricGroups") {
      const parts = JSON.parse(item.id);
      detail += " · Scope: " + parts[2] + " · Collection method: " + parts[3]
        + " · Platform: " + parts[4] + " · Period: " + parts[5] + " to " + parts[6];
    } else {
      detail += " · Platform appearing in the selected evidence rows";
    }
    const label = truncateEvidenceLabel(item.label, column.key === "metricGroups" ? 27 : 25);
    const accessibleColumnLabel = column.key === "entities" ? "Entity"
      : column.key === "metricGroups" ? "Metric group" : "Platform";
    const aria = accessibleColumnLabel + ": " + detail;
    return '<g class="ag-evidence-node ' + column.key + '" role="button" tabindex="0" aria-pressed="false"'
      + ' data-evidence-node="' + column.key + '" data-evidence-detail="' + esc(detail) + '" aria-label="' + esc(aria) + '">'
      + '<rect x="' + x + '" y="' + y + '" width="' + nodeWidth + '" height="' + nodeHeight + '" rx="10"></rect>'
      + '<circle cx="' + (x + 17) + '" cy="' + pos.y + '" r="4.5"></circle>'
      + '<text class="ag-evidence-node-label" x="' + (x + 30) + '" y="' + (y + 19) + '">' + esc(label) + '</text>'
      + '<text class="ag-evidence-node-meta" x="' + (x + 30) + '" y="' + (y + 34) + '">' + esc(subtitle) + '</text>'
      + '<title>' + esc(detail) + '</title></g>';
  };
  const headings = columns.map(column =>
    '<text class="ag-evidence-column-label" x="' + column.x + '" y="22">' + column.title + '</text>'
  ).join("");
  const nodes = columns.map(column => network[column.key].map(item => nodeMarkup(column, item)).join("")).join("");
  const svg = '<svg class="ag-evidence-network-svg" viewBox="0 0 ' + width + ' ' + height
    + '" role="group" aria-label="Evidence coverage network. Select a node to inspect its observed records.">'
    + headings + '<g aria-hidden="true">' + links + '</g>' + nodes + '</svg>';
  const omissions = network.omittedRecords
    ? " · " + network.omittedRecords + " lower-volume records are outside this compact view" : "";
  return '<div class="ag-evidence-network"><div class="ag-network-legend">'
    + '<span><i class="entity"></i> Entity</span><span><i class="metric"></i> Metric group</span><span><i class="platform"></i> Platform</span></div>'
    + '<div class="ag-evidence-network-scroll">' + svg + '</div>'
    + '<p class="ag-evidence-network-selection" data-evidence-selection role="status" aria-live="polite">Select any node to inspect its record count and evidence dimensions.</p>'
    + '<div class="ag-network-footnote">' + network.representedRecords.toLocaleString("en-IN") + " records represented"
    + omissions + ". Synthetic rows excluded: " + network.syntheticRowsExcluded
    + ". Rights, permitted-use or retention exclusions: " + network.policyExcludedRows
    + ". Incomplete rows excluded: " + network.incompleteRowsExcluded
    + ". Invalid metric values excluded: " + network.invalidMetricRowsExcluded + '.</div></div>';
}

function geographyLabel(point) {
  return [point.locality_name,point.admin1_name,point.country_name||point.country_code].filter(Boolean).join(', ');
}

function geographyProject(latitude,longitude) {
  return {x:(Number(longitude)+180)/360*960,y:(90-Number(latitude))/180*480};
}

function renderGeographySvg(coverage,{interactive=true,report=false}={}) {
  const markers=coverage.points.map((point,index)=>{
    const position=geographyProject(point.latitude,point.longitude);
    const radius=Math.min(8,3.2+Math.log2(Number(point.record_count||1)+1));
    const label=geographyLabel(point)+' · '+point.record_count+' records · '+point.precision;
    const attrs=interactive?'class="ag-geography-marker" role="button" tabindex="0" aria-pressed="false" data-geo-point="'+index+'" data-geo-detail="'+esc(label)+'"':'class="ag-geography-marker report-marker"';
    return '<g '+attrs+' aria-label="'+esc(label)+'"><circle cx="'+position.x.toFixed(2)+'" cy="'+position.y.toFixed(2)+'" r="'+radius.toFixed(2)+'"><title>'+esc(label)+'</title></circle></g>';
  }).join('');
  const graticule=[];
  for(let lon=-150;lon<=150;lon+=30){const x=(lon+180)/360*960;graticule.push('<path d="M '+x.toFixed(1)+' 0 V 480"/>');}
  for(let lat=-60;lat<=60;lat+=30){const y=(90-lat)/180*480;graticule.push('<path d="M 0 '+y.toFixed(1)+' H 960"/>');}
  return '<svg class="ag-geography-svg'+(report?' report-geography-svg':'')+'" viewBox="'+WORLD_LAND_VIEWBOX+'" role="'+(interactive?'group':'img')+'" aria-label="Source-provided geographic centroids on a world map">'
    +'<g class="ag-geography-graticule" aria-hidden="true">'+graticule.join('')+'</g>'
    +'<path class="ag-geography-land" d="'+worldLandPath+'" aria-hidden="true"/>'+markers+'</svg>';
}

function renderGeographyReadiness(rows) {
  const coverage=buildGeographicCoverage(rows,{purpose:'workspace_analysis'});
  const reasons=[];
  if(coverage.rows_with_geography===0)reasons.push('No normalized records contain source-declared geography.');
  if(coverage.rows_without_coordinates)reasons.push(coverage.rows_without_coordinates+' rows contain country or region context but no centroid coordinates.');
  if(coverage.permission_denied_rows)reasons.push(coverage.permission_denied_rows+' rows are withheld because the requested purpose is not permitted by both geography metadata and record rights.');
  if(coverage.expired_rows_excluded)reasons.push(coverage.expired_rows_excluded+' rows are withheld because their record rights or expiry timestamp has expired or is invalid.');
  if(coverage.invalid_geography_rows)reasons.push(coverage.invalid_geography_rows+' rows contain invalid or incomplete geographic metadata.');
  if(coverage.synthetic_rows_excluded)reasons.push(coverage.synthetic_rows_excluded+' synthetic demo rows were excluded.');
  if(!coverage.map_available){
    const explanation=reasons.length?reasons.join(' '):'No source-provided centroid coordinates are currently eligible for workspace analysis.';
    return '<div class="ag-geo-readiness"><div class="ag-geo-readiness-art" aria-hidden="true"><svg viewBox="0 0 320 150" role="presentation"><g fill="none" stroke="#aebfa3" stroke-width="1.5"><ellipse cx="160" cy="75" rx="104" ry="60"/><path d="M56 75 H264 M160 15 C115 40 115 110 160 135 M160 15 C205 40 205 110 160 135 M68 50 Q160 35 252 50 M68 100 Q160 115 252 100"/></g><text x="160" y="79" text-anchor="middle" fill="#81966e" font-size="9">NO ELIGIBLE CENTROIDS</text></svg></div>'
      +'<div class="ag-geo-readiness-copy"><div class="ag-geo-readiness-title"><b>Geographic intelligence</b><span class="ag-pill muted">No map points</span></div><p>'+esc(explanation)+'</p><small>Use the optional geo_* CSV columns for source-provided centroids. SIL does not infer coordinates, geocode names or turn client/brand addresses into locations.</small></div></div>';
  }
  const placeRows=coverage.points.map((point,index)=>'<button class="ag-geography-place" type="button" data-geo-point="'+index+'"><span><b>'+esc(geographyLabel(point))+'</b><small>'+esc(point.precision)+' · '+esc(point.source_types.join(', '))+'</small></span><strong>'+point.record_count+'</strong></button>').join('');
  const selected=coverage.points[0];
  return '<div class="ag-geo-readiness"><div class="ag-geography-summary"><span><b>'+coverage.map_eligible_rows.toLocaleString('en-IN')+'</b><small>map-eligible records</small></span><span><b>'+coverage.unique_points+'</b><small>unique centroids</small></span><span><b>'+coverage.unique_countries+'</b><small>countries</small></span></div>'
    +'<div class="ag-geography-map-wrap"><div class="ag-geography-map-controls"><span>Source-provided WGS84 centroids</span><button type="button" data-geo-view="global">Global view</button><button type="button" data-geo-view="fit">Fit points</button></div>'+renderGeographySvg(coverage,{interactive:true})+'</div>'
    +'<p class="ag-geography-selection" data-geo-selection role="status" aria-live="polite">Selected: '+esc(geographyLabel(selected))+' · '+selected.record_count+' records · '+esc(selected.precision)+'. Source assertions are not independently verified.</p>'
    +'<div class="ag-geography-place-list">'+placeRows+'</div>'
    +(reasons.length?'<p class="ag-geography-policy-summary">'+esc(reasons.join(' '))+'</p>':'')
    +'<small class="ag-geography-disclaimer">Only rows permitted for workspace analysis are plotted. Markers are aggregated source-declared centroids, not exact addresses or person-level locations.</small></div>';
}
function selectGeographyPoint(indexValue) {
  const root=document.querySelector('.ag-geo-readiness');if(!root)return;
  const index=Number(indexValue);const svg=root.querySelector('.ag-geography-svg');const pointNodes=Array.from(svg?.querySelectorAll('[data-geo-point]')||[]);
  const placeNodes=Array.from(root.querySelectorAll('.ag-geography-place'));
  const point=placeNodes[index];if(!point)return;
  pointNodes.forEach(node=>{const selected=Number(node.dataset.geoPoint)===index;node.classList.toggle('selected',selected);node.setAttribute('aria-pressed',selected?'true':'false');});
  placeNodes.forEach((node,i)=>node.classList.toggle('selected',i===index));
  const output=root.querySelector('[data-geo-selection]');if(output)output.textContent='Selected: '+point.querySelector('b').textContent+' · '+point.querySelector('strong').textContent+' records. Source assertions are not independently verified.';
}
function setGeographyView(mode) {
  const root=document.querySelector('.ag-geo-readiness');const svg=root?.querySelector('.ag-geography-svg');if(!svg)return;
  if(mode!=='fit'){svg.setAttribute('viewBox',WORLD_LAND_VIEWBOX);return;}
  const markers=Array.from(svg.querySelectorAll('.ag-geography-marker circle'));if(!markers.length)return;
  const xs=markers.map(node=>Number(node.getAttribute('cx'))),ys=markers.map(node=>Number(node.getAttribute('cy')));
  let minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  const pad=Math.max(28,Math.max(maxX-minX,maxY-minY)*.35);
  let width=Math.max(80,maxX-minX+pad*2),height=Math.max(60,maxY-minY+pad*2);
  const ratio=960/480;if(width/height>ratio)height=width/ratio;else width=height*ratio;
  const centerX=(minX+maxX)/2,centerY=(minY+maxY)/2;
  const x=Math.max(0,Math.min(960-width,centerX-width/2)),y=Math.max(0,Math.min(480-height,centerY-height/2));
  svg.setAttribute('viewBox',[x,y,width,height].map(value=>value.toFixed(1)).join(' '));
}
function selectEvidenceNetworkNode(node) {
  const graph = node?.closest(".ag-evidence-network");
  if (!graph) return;
  graph.querySelectorAll("[data-evidence-node]").forEach(item => {
    const selected = item === node;
    item.classList.toggle("selected", selected);
    item.setAttribute("aria-pressed", selected ? "true" : "false");
  });
  const output = graph.querySelector("[data-evidence-selection]");
  if (output) output.textContent = node.dataset.evidenceDetail || "Selected evidence node.";
}

function renderClientWorkflow(report, dataset, client, records, comparisons, events, snapshotHash) {
  const panel=$("reportHistoryPanel");
  const config=report.report_config||{};
  const reviewEvents=events.filter(event=>event.action==="report.analyst.reviewed");
  const outcomeEvents=events.filter(event=>event.action==="report.outcome.recorded");
  const latestReview=latestWorkflowReview(events);
  const workspaceMonthlyBuckets=buildEligibleMonthlyBuckets(records.rows,{purpose:"workspace_analysis"});
  const insights=buildReportInsights({
    rows:records.rows,
    monthBuckets:workspaceMonthlyBuckets,
    metricDefinitions:state.metrics,
    truncated:records.truncated
  });
  const clientEligibility=summarizeRecordUseEligibility(records.rows,{purpose:"client_reporting"});
  const clientEligibilityReasons=Object.entries(clientEligibility.reasons).map(([reason,count])=>
    esc(reason.replace(/_/g," "))+" · "+esc(count.toLocaleString("en-IN"))
  ).join(", ");
  const clientEligibilityHtml='<div class="ag-preflight-alert '+(clientEligibility.eligible_rows>0?"info":"hold")+'"><b>Client-sharing eligibility · '+clientEligibility.eligible_rows+' of '+clientEligibility.total_rows+' records</b><span>'+clientEligibility.withheld_rows+' source rows are withheld by independent rights, permitted-use or retention checks. '+(clientEligibilityReasons?'Reasons: '+clientEligibilityReasons+'. ':'')+'A map permission does not grant record-level client_reporting. The report generator repeats this check immediately before creating the client artifact.</span></div>';
  const evidenceNetworkHtml=renderEvidenceNetwork(records.rows);
  const reviewState=reviewStatusForSnapshot(events,snapshotHash,{
    truncated:records.truncated,syntheticDemoRows:insights.syntheticDemoRows
  });
  const reviewLabels={
    pending_review:"pending review",
    changes_requested:"changes requested",
    stale_review:"review stale · evidence changed",
    incomplete_snapshot:"incomplete evidence snapshot",
    synthetic_data:"synthetic evidence · delivery blocked",
    approved:"approved for current snapshot"
  };
  const workflowStatus=reviewState.status;
  const workflowLabel=reviewLabels[workflowStatus]||"review required";
  const reviewGuidance=workflowStatus==="approved"
    ?"This approval matches the current report brief and complete dataset snapshot."
    :workflowStatus==="stale_review"
      ?"The brief or dataset changed after the last approval. Record a new review before generating a client report."
      :workflowStatus==="incomplete_snapshot"
        ?"The dataset retrieval is incomplete. Client delivery stays locked until the full evidence set can be reviewed."
        :workflowStatus==="changes_requested"
          ?"The latest review requested changes. Record a new approval after addressing them."
          :workflowStatus==="synthetic_data"
            ?"This dataset contains fabricated sample records. Remove synthetic rows before it can be approved for client delivery."
            :"No current approval exists. Review the evidence and record a decision before generating a client report.";
  const coverageKeys=["source_reference","sample_size","rights_status","permitted_uses","metric_definition"];
  const coverage=coverageKeys.map(key=>insights.fields.find(item=>item.key===key)).filter(Boolean);
  const coverageHtml=coverage.map(item=>'<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(item.label)+'</strong><small>'+esc(item.present)+' / '+esc(insights.total)+' records · '+esc(item.note)+'</small></div><span class="ag-pill '+(item.percent!==100?"warn":"")+'">'+(item.percent===null?"No rows":esc(item.percent)+"%")+'</span></div>').join("");
  const actionHtml=insights.actions.map(item=>'<article class="ag-action-card '+esc(item.priority)+'"><div class="ag-action-heading"><b>'+esc(item.title)+'</b><span class="ag-pill '+(item.priority==="blocker"?"warn":"muted")+'">'+esc(item.priority)+'</span></div><p>'+esc(item.evidence)+'</p><small><b>Next step:</b> '+esc(item.nextStep)+'</small></article>').join("");
  const trendHtml=insights.movements.map(item=>{
    const points=item.points||[];
    const values=points.map(point=>point.mean);
    const minimum=Math.min(...values),maximum=Math.max(...values);
    const bars=points.map(point=>{
      const height=maximum>minimum?18+((point.mean-minimum)/(maximum-minimum))*82:50;
      return '<span class="ag-trend-bar" style="height:'+height.toFixed(1)+'%" title="'+esc(point.month)+': '+esc(workflowNumber(point.mean))+' '+esc(item.unit)+' ('+point.count+' rows)"></span>';
    }).join("");
    const direction=item.direction==="increase"?"increased":item.direction==="decrease"?"decreased":"was unchanged";
    return '<article class="ag-trend-card"><div class="ag-trend-heading"><b>'+esc(item.metricKey)+' · '+esc(item.platform)+'</b><span class="ag-pill muted">'+esc(direction)+'</span></div><div class="ag-trend-bars" role="img" aria-label="Monthly mean values for '+esc(item.metricKey)+' on '+esc(item.platform)+'">'+bars+'</div><div class="ag-trend-meta"><span>'+esc(points[0]?.month||item.firstMonth)+' → '+esc(points[points.length-1]?.month||item.latestMonth)+'</span><b>'+esc(workflowNumber(item.startMean))+' → '+esc(workflowNumber(item.latestMean))+' '+esc(item.unit)+'</b></div><small>'+points.length+' monthly points · same metric, platform, unit, scope and collection method</small></article>';
  }).join("");
  const compareRows=comparisons.map(item=>{
    const delta=item.percentDifference===null?"Not calculable":(item.percentDifference>0?"+":"")+workflowNumber(item.percentDifference)+"%";
    return '<tr><td>'+esc(item.competitor)+'</td><td>'+esc(item.platform)+' · '+esc(item.metricKey)+' ('+esc(item.unit)+')</td><td>'+esc(item.periodStart)+' → '+esc(item.periodEnd)+'</td><td>'+workflowNumber(item.primaryMean)+' <small>'+item.primaryRecordCount+' rows</small></td><td>'+workflowNumber(item.competitorMean)+' <small>'+item.competitorRecordCount+' rows</small></td><td><b>'+esc(delta)+'</b></td></tr>';
  }).join("");
  const reviewHistory=reviewEvents.map(event=>{
    const meta=event.metadata||{};
    return '<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(String(meta.decision||"review").replaceAll("_"," "))+'</strong><small>'+formatDate(event.occurred_at)+' · '+esc(meta.notes||"No reviewer note")+'</small></div><span class="ag-pill">'+esc(meta.reviewer_label||"Analyst")+'</span></div>';
  }).join("");
  const outcomeHistory=outcomeEvents.map(event=>{
    const meta=event.metadata||{};
    const change=meta.percent_change===null||meta.percent_change===undefined?"Not calculated":(Number(meta.percent_change)>0?"+":"")+workflowNumber(meta.percent_change)+"%";
    return '<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(meta.metric||"Outcome metric")+' · '+esc(String(meta.outcome||"").replaceAll("_"," "))+'</strong><small>'+esc(meta.baseline)+' → '+esc(meta.current)+' · '+esc(meta.measured_on)+' · '+esc(change)+'</small><small>'+esc(meta.notes||"No outcome note")+'</small></div><span class="ag-pill muted">Client-reported</span></div>';
  }).join("");
  panel.hidden=false;
  panel.innerHTML=`
    <div class="ag-section-title"><div><span class="ag-kicker">CLIENT DELIVERY / CONTROL ROOM</span><h4>Client intelligence workflow · ${esc(report.report_name)}</h4><small>${esc(client?.name||"Workspace report")} · ${esc(dataset?.name||"Dataset")} · ${records.rows.length}${records.truncated?"+":""} observations</small></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="ag-pill ${workflowStatus==="approved"?"":"warn"}">${esc(workflowLabel)}</span><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button></div></div>
    <div class="ag-section-card ag-action-section"><div class="ag-section-title"><h4>Next actions</h4><span class="ag-pill">'+insights.actions.length+' evidence-led items</span></div>
      ${actionHtml?'<div class="ag-action-list">'+actionHtml+'</div>':empty("No immediate actions triggered","No metadata blockers or non-zero monthly movements were detected in the checks shown. Continue to validate source authenticity and usage rights independently.")}
    </div>
    <div class="ag-section-card ag-trend-section"><div class="ag-section-title"><h4>Monthly movement</h4><span class="ag-pill muted">'+insights.movements.length+' comparable groups</span></div>
      <p class="ag-help">Bars show monthly means for the same platform, metric, unit, scope and collection method. Direction is descriptive only and is not a performance verdict.</p>
      ${trendHtml?'<div class="ag-trend-grid">'+trendHtml+'</div>':empty("Not enough monthly history","A metric group needs at least two distinct months before SIL describes movement.")}
    </div>
    <div class="ag-grid-two ag-evidence-intelligence-grid">
      <div class="ag-section-card ag-evidence-network-card"><div class="ag-section-title"><div><h4>Evidence coverage network</h4><small>Observed links across entities, metric groups and platforms</small></div><span class="ag-pill muted">Evidence only</span></div>
        <p class="ag-help">A connection means at least one normalized record contains this entity, metric group and platform combination. It is not a claim of affiliation, influence, causation or a real-world relationship.</p>
        ${evidenceNetworkHtml}
      </div>
      <div class="ag-section-card ag-geography-card"><div class="ag-section-title"><h4>Location coverage</h4><span class="ag-pill muted">Centroids only</span></div>
        ${renderGeographyReadiness(records.rows)}
      </div>
    </div>
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Brief definition</h4><span class="ag-pill muted">Saved scope</span></div>
        <p class="ag-help"><b>Business question:</b> ${esc(config.business_question||"Not specified")}</p>
        <p class="ag-help"><b>Primary entity:</b> ${esc(config.primary_entity||client?.name||"Not specified")}</p>
        <p class="ag-help"><b>Competitors requested:</b> ${esc((config.competitor_names||[]).join(", ")||"None")}</p>
        <p class="ag-help"><b>Evidence set:</b> ${insights.total} records · ${insights.platformCount} platforms · ${insights.entityCount} entities · ${records.truncated?"Review limit reached":"Complete within current retrieval limit"}</p>
        <p class="ag-help"><b>Current snapshot:</b> <code>${esc(snapshotHash.slice(0,20))}…</code></p>
      </div>
      <div class="ag-section-card"><div class="ag-section-title"><h4>Evidence coverage</h4><span class="ag-pill">${coverage.length} checks</span></div>
        <div class="ag-activity">${coverageHtml}</div>
        <p class="ag-help">Coverage measures whether metadata is present. It does not certify data authenticity, rights, quality or representativeness.</p>
      </div>
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Competitor comparison</h4><span class="ag-pill">${comparisons.length} matched comparisons</span></div>
      <p class="ag-help">Only exact matches for platform, metric, unit, scope, collection method and reporting period are compared. Means are descriptive of supplied rows, not market share or causal performance.</p>
      ${compareRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Competitor</th><th>Metric group</th><th>Period</th><th>'+esc(config.primary_entity||client?.name||"Primary entity")+'</th><th>Competitor mean</th><th>Difference</th></tr></thead><tbody>'+compareRows+'</tbody></table></div>':empty("No comparable competitor observations","No exact matching entity, metric, platform, unit, scope, method and period pair was found. No substitute estimate was created.")}
    </div>
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Analyst review</h4><span class="ag-pill ${workflowStatus==="approved"?"":"warn"}">${esc(workflowLabel)}</span></div>
        <div class="ag-preflight-alert ${workflowStatus==="approved"?"info":"review"}"><b>Snapshot-bound approval</b><span>${esc(reviewGuidance)} Approval covers the report configuration and every included normalized record, including its measurement and provenance fields.</span></div>
        ${clientEligibilityHtml}
        <form id="analystReviewForm" class="ag-form">
          <input type="hidden" name="report_id" value="${esc(report.report_id)}">
          <label class="ag-field">Decision<select name="decision" class="ag-select" required><option value="changes_requested">Request changes</option><option value="approved">Approve for client delivery</option></select></label>
          <label class="ag-field">Reviewer notes<textarea name="notes" required minlength="10" maxlength="2000" placeholder="Explain why the evidence is ready, or what must be corrected."></textarea></label>
          <label class="ag-preflight-confirm"><input type="checkbox" name="approval_acknowledged" value="yes"><span><b>I checked the source context, usage rights, limitations and comparison eligibility.</b><small>Required only when approving. This is an analyst attestation, not an independent verification by SIL.</small></span></label>
          <div class="ag-form-actions"><span class="ag-help">Approval is internal only; it does not publish or email the report. New imports or changes invalidate it.</span><button class="ag-button ag-button-primary" type="submit">Record review →</button></div>
        </form>
        <div class="ag-activity">${reviewHistory||empty("No review recorded","An analyst must review evidence limitations and comparison eligibility before client delivery.")}</div>
      </div>
      <div class="ag-section-card"><div class="ag-section-title"><h4>Track business outcome</h4><span class="ag-pill muted">Post-delivery</span></div>
        <form id="outcomeForm" class="ag-form">
          <input type="hidden" name="report_id" value="${esc(report.report_id)}">
          <label class="ag-field">Outcome<select name="outcome" class="ag-select" required><option value="achieved">Achieved</option><option value="partially_achieved">Partially achieved</option><option value="not_achieved">Not achieved</option><option value="inconclusive">Inconclusive</option></select></label>
          <label class="ag-field">First-party KPI<input name="metric" required maxlength="120" placeholder="e.g. Qualified enquiries"></label>
          <div class="ag-form-row"><label class="ag-field">Baseline<input name="baseline" type="number" min="0" step="any" required></label><label class="ag-field">Current result<input name="current" type="number" min="0" step="any" required></label></div>
          <label class="ag-field">Measurement date<input name="measured_on" type="date" required value="${new Date().toISOString().slice(0,10)}"></label>
          <label class="ag-field">Outcome notes<textarea name="notes" maxlength="2000" placeholder="Source of measurement, context and caveats."></textarea></label>
          <div class="ag-form-actions"><span class="ag-help">Client-reported measurement; association does not prove causation.</span><button class="ag-button ag-button-primary" type="submit">Record outcome →</button></div>
        </form>
        <div class="ag-activity">${outcomeHistory||empty("No outcome tracked yet","Record a first-party KPI after the client acts on the report. Keep attribution claims conservative.")}</div>
      </div>
    </div>
    <p class="ag-help">Reviews and outcome entries are appended to the private workspace audit log. This workflow does not send client communications or grant external sharing access.</p>
  `;
}

async function openClientWorkflow(reportId) {
  activeReportHistory=null;reportHistoryLoadSequence++;
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const panel=$("reportHistoryPanel");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
  if(!dataset)throw new Error("The source dataset for this report is no longer available.");
  const client=state.clients.find(item=>item.client_id===dataset.client_id)||null;
  panel.hidden=false;
  panel.innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Loading evidence, comparisons and review history…</div>';
  const [records,events]=await Promise.all([
    fetchReportRows(dataset.dataset_id,10000,context),
    query(neon.from("audit_events").select("audit_event_id,action,metadata,occurred_at,actor_subject")
      .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
      .eq("target_type","saved_report").eq("target_id",reportId)
      .order("occurred_at",{ascending:false}).limit(100))
  ]);
  assertWorkspaceContext(context);
  const config=report.report_config||{};
  const comparisons=buildCompetitorComparisons({
    rows:records.rows,
    primaryEntityName:config.primary_entity||client?.name||"",
    competitors:Array.isArray(config.competitor_names)?config.competitor_names:[]
  });
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows);
  assertWorkspaceContext(context);
  renderClientWorkflow(report,dataset,client,records,comparisons,events,snapshotHash);
}

async function recordAnalystReview(form) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const fd=new FormData(form);
  const reportId=String(fd.get("report_id")||"");
  const report=state.reports.find(item=>item.report_id===reportId);
  const decision=String(fd.get("decision")||"");
  const notes=String(fd.get("notes")||"").trim();
  if(!report||!["approved","changes_requested"].includes(decision))throw new Error("Select a valid report decision.");
  if(notes.length<10||notes.length>2000)throw new Error("Reviewer notes must be between 10 and 2,000 characters.");
  const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
  if(!dataset)throw new Error("The source dataset for this report is no longer available.");
  const records=await fetchReportRows(dataset.dataset_id,10000,context);
  assertWorkspaceContext(context);
  if(decision==="approved"&&(records.truncated||records.rows.length===0)){
    throw new Error(records.truncated
      ?"A report with an incomplete retrieval snapshot cannot be approved. Reduce the dataset size or use a complete reporting slice."
      :"A report with no observations cannot be approved for client delivery.");
  }
  if(decision==="approved"&&fd.get("approval_acknowledged")!=="yes"){
    throw new Error("Confirm that you checked the source context, usage rights, limitations and comparison eligibility before approving.");
  }
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows);
  assertWorkspaceContext(context);
  const client=state.clients.find(item=>item.client_id===dataset?.client_id)||null;
  const comparisons=buildCompetitorComparisons({
    rows:records.rows,primaryEntityName:report.report_config?.primary_entity||client?.name||"",
    competitors:Array.isArray(report.report_config?.competitor_names)?report.report_config.competitor_names:[]
  });
  const evidence=buildReportInsights({rows:records.rows,metricDefinitions:state.metrics,truncated:records.truncated});
  if(decision==="approved"&&evidence.syntheticDemoRows>0){
    throw new Error("Synthetic demo observations cannot be approved for client delivery. Remove the fabricated rows, then rerun the evidence review.");
  }
  assertWorkspaceContext(context);
  const reviewEvent=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.analyst.reviewed",target_type:"saved_report",target_id:reportId,
    metadata:{
      review_schema:"sil/analyst-review/v1",decision,notes,
      reviewer_label:state.user.email||"Workspace analyst",
      dataset_id:dataset.dataset_id,
      dataset_snapshot_sha256:snapshotHash,
      snapshot_schema:"sil/report-review-snapshot/v1",
      snapshot_record_count:records.rows.length,
      approval_acknowledged:decision==="approved",
      record_count:records.rows.length,partial:records.truncated,
      matched_comparison_groups:comparisons.length,
      evidence_coverage:Object.fromEntries(evidence.fields.map(item=>[item.key,item.percent]))
    }
  }).select("audit_event_id,action,target_id,metadata,occurred_at").single());
  state.reportEvents.unshift(reviewEvent);
  assertWorkspaceContext(context);
  await openClientWorkflow(reportId);
  toast(decision==="approved"?"Internal analyst approval recorded.":"Changes requested and recorded.");
}

async function recordOutcome(form) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const fd=new FormData(form);
  const reportId=String(fd.get("report_id")||"");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  const outcome=validateOutcomeRecord({
    outcome:fd.get("outcome"),metric:fd.get("metric"),baseline:fd.get("baseline"),
    current:fd.get("current"),measuredOn:fd.get("measured_on"),notes:fd.get("notes")
  });
  const difference=outcome.current-outcome.baseline;
  const percent=outcome.baseline>0?Number((difference/outcome.baseline*100).toFixed(2)):null;
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.outcome.recorded",target_type:"saved_report",target_id:reportId,
    metadata:{
      outcome_schema:"sil/client-outcome/v1",...outcome,measured_on:outcome.measuredOn,
      absolute_change:Number(difference.toFixed(4)),percent_change:percent,
      evidence_type:"client_reported_first_party_kpi",
      attribution_note:"This is a reported before/after measurement. It does not establish that the report or action caused the change."
    }
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await openClientWorkflow(reportId);
  toast("Client outcome recorded in the private audit history.");
}

async function refreshBillingStatus() {
  const pill=$("billingStatusPill"),copy=$("billingStatusCopy"),details=$("billingDetails"),start=$("billingStart"),cancel=$("billingCancel");
  if(!pill)return;

  // Billing is deliberately disabled for the current private beta. Keep this
  // state explicit in the UI and do not call unavailable payment endpoints.
  pill.textContent="Private beta";
  pill.className="ag-pill muted";
  if(copy)copy.textContent="Paid subscriptions and payment checkout are not active. Workspace access is free during the private beta; no charge will be made.";
  if(details)details.textContent="The proposed ₹4,999/month Agency Pilot price is for planning only, not a live offer. Payment activation remains gated behind merchant verification, test transactions and policy review.";
  if(start){start.disabled=true;start.textContent="Checkout not active";}
  if(cancel)cancel.hidden=true;
}

function loadRazorpayCheckout() {
  if(window.Razorpay)return Promise.resolve();
  if(window.razorpayCheckoutPromise)return window.razorpayCheckoutPromise;
  window.razorpayCheckoutPromise=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://checkout.razorpay.com/v1/checkout.js";script.async=true;
    script.onload=resolve;script.onerror=()=>reject(new Error("Could not load Razorpay Checkout."));
    document.head.appendChild(script);
  });
  return window.razorpayCheckoutPromise;
}

async function startAgencySubscription() {
  const btn=$("billingStart");
  if(!btn||!state.organization?.org_id)return;
  setBusy(btn,true,"Preparing checkout…");
  try {
    const response=await fetch("/api/billing/checkout",{method:"POST",credentials:"same-origin",headers:await billingAuthHeaders({"Content-Type":"application/json"}),body:JSON.stringify({org_id:state.organization.org_id})});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||"Checkout could not be started.");
    await loadRazorpayCheckout();
    const checkout=new window.Razorpay({
      key:data.key_id,subscription_id:data.subscription_id,name:data.name,description:data.description,
      prefill:data.prefill,theme:{color:"#315e4b"},
      handler:async result=>{
        try{
          const verify=await fetch("/api/billing/verify",{method:"POST",credentials:"same-origin",headers:await billingAuthHeaders({"Content-Type":"application/json"}),body:JSON.stringify({...result,org_id:state.organization.org_id})});
          const checked=await verify.json();
          if(!verify.ok)throw new Error(checked.error||"Payment verification failed.");
          toast(checked.entitlement_active?"Agency Pilot is active.":"Payment verified. Activation is awaiting Razorpay.");
          await refreshBillingStatus();await loadWorkspace();
        }catch(error){toast(error.message||"Payment confirmation is pending.",true);await refreshBillingStatus();}
      },
      modal:{ondismiss:()=>refreshBillingStatus()}
    });
    checkout.open();
  }catch(error){toast(error.message||"Could not open secure checkout.",true);await refreshBillingStatus();}
  finally{setBusy(btn,false);}
}
async function cancelAgencySubscription() {
  if(!state.organization?.org_id||!window.confirm("Schedule cancellation at the end of the current billing cycle?"))return;
  const btn=$("billingCancel");setBusy(btn,true,"Scheduling…");
  try{
    const response=await fetch("/api/billing/cancel",{method:"POST",credentials:"same-origin",headers:await billingAuthHeaders({"Content-Type":"application/json"}),body:JSON.stringify({org_id:state.organization.org_id})});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||"Cancellation could not be scheduled.");
    toast("Renewal cancellation scheduled.");await refreshBillingStatus();
  }catch(error){toast(error.message||"Could not cancel renewal.",true);}
  finally{setBusy(btn,false);}
}

function handleClick(event) {
  const evidenceNode=event.target.closest("[data-evidence-node]");
  if(evidenceNode){selectEvidenceNetworkNode(evidenceNode);return;}
  const geoView=event.target.closest("[data-geo-view]");
  if(geoView){setGeographyView(geoView.dataset.geoView);return;}
  const geoPoint=event.target.closest("[data-geo-point]");
  if(geoPoint){selectGeographyPoint(geoPoint.dataset.geoPoint);return;}
  const mode=event.target.closest("[data-auth-mode]");
  if(mode){state.authMode=mode.dataset.authMode;renderAuthMode();return;}
  const tab=event.target.closest("[data-tab]");
  if(tab){navTo(tab.dataset.tab);return;}
  const action=event.target.closest("[data-action]");
  if(!action)return;
  const name=action.dataset.action;
  if(name==="retry-workspace-load")loadWorkspace().catch(error=>toast(error.message||"Could not load this workspace.",true));
  if(name==="go-clients")navTo("clients");
  if(name==="go-data")navTo("data");
  if(name==="go-reports")navTo("reports");
  if(name==="run-monitoring-rule")runMonitoringRule(action.dataset.id).catch(e=>toast(e.message||"Monitoring check failed.",true));
  if(name==="refresh-monitoring-staging")fetchMonitoringBridgeRequest(action.dataset.id).then(()=>toast("Staging status refreshed.")).catch(e=>toast(e.message||"Could not refresh staging status.",true));
  if(name==="pause-monitoring-rule")setMonitoringRulePaused(action.dataset.id,true).catch(e=>toast(e.message||"Could not pause rule.",true));
  if(name==="resume-monitoring-rule")setMonitoringRulePaused(action.dataset.id,false).catch(e=>toast(e.message||"Could not resume rule.",true));
  if(name==="review-monitoring-alert")recordMonitoringAlertAction(action.dataset.id,"reviewed").catch(e=>toast(e.message||"Could not record review.",true));
  if(name==="resolve-monitoring-alert")recordMonitoringAlertAction(action.dataset.id,"resolved").catch(e=>toast(e.message||"Could not resolve alert.",true));
  if(name==="download-template")downloadTemplate();
  if(name==="download-demo-csv")downloadDemoCSV();
  if(name==="export-dataset")exportDataset(action.dataset.id).catch(e=>toast(e.message,true));
  if(name==="generate-report")generateReport(action.dataset.id).catch(e=>toast(e.message||"Report generation failed.",true));
  if(name==="view-report-history")viewReportHistory(action.dataset.id).catch(e=>toast(e.message||"Could not load report history.",true));
  if(name==="load-older-report-history")loadOlderReportHistory().catch(e=>toast(e.message||"Could not load older report versions.",true));
  if(name==="open-client-workflow")openClientWorkflow(action.dataset.id).catch(e=>toast(e.message||"Could not open client workflow.",true));
  if(name==="close-report-history"){activeReportHistory=null;reportHistoryLoadSequence++;const panel=$("reportHistoryPanel");if(panel)panel.hidden=true;}
  if(name==="billing-start") startAgencySubscription().catch(e=>toast(e.message||"Checkout could not start.",true));
  if(name==="billing-cancel") cancelAgencySubscription().catch(e=>toast(e.message||"Cancellation failed.",true));
}
document.addEventListener("click",handleClick);
document.addEventListener("keydown",event=>{
  if(event.key!=="Enter"&&event.key!==" ")return;
  const node=event.target.closest?.("[data-evidence-node]");
  if(!node)return;
  event.preventDefault();
  selectEvidenceNetworkNode(node);
});
document.addEventListener("keydown",event=>{if(event.key!=="Enter"&&event.key!==" ")return;const node=event.target.closest?.(".ag-geography-marker");if(!node)return;event.preventDefault();selectGeographyPoint(node.dataset.geoPoint);});
document.addEventListener("submit",async event=>{
  const form=event.target;
  if(!["authForm","otpForm","setupForm","clientForm","datasetForm","importForm","reportForm","monitorRuleForm","monitorStagingBridgeForm","analystReviewForm","outcomeForm"].includes(form.id)&&!form.dataset.monitoringForm)return;
  event.preventDefault();
  try {
    if(form.id==="authForm") {
      const btn=$("authSubmit");setBusy(btn,true,"Connecting…");
      const email=$("authEmail").value.trim().toLowerCase(),password=$("authPassword").value;
      if(state.authMode==="signup") {
        await neon.auth.signUp.email({name:$("authName").value.trim(),email,password});
        state.pendingEmail=email;
        $("authEmailLabel");
        $("authEmail").value=email;
        $("otpEmailLabel").textContent=email;
        $("authForm").hidden=true;$("otpForm").hidden=false;
        toast("Verification code requested. Check your email.");
      } else {
        const res=await neon.auth.signIn.email({email,password});
        if(res?.error)throw res.error;
        await refreshSession();
        toast("Signed in successfully.");
      }
      setBusy(btn,false);
    } else if(form.id==="otpForm") {
      const btn=form.querySelector('button[type="submit"]');setBusy(btn,true,"Verifying…");
      const email=state.pendingEmail||$("authEmail").value.trim().toLowerCase();
      await neon.auth.emailOtp.verifyEmail({email,otp:$("otpCode").value.trim()});
      await refreshSession();
      if(!state.user)toast("Email verified. Please sign in to continue.");
      else toast("Email verified. Welcome to your workspace.");
      setBusy(btn,false);
    } else if(form.id==="setupForm") await createOrganizationAndWorkspace(form);
    else if(form.id==="clientForm") await createClientRecord(form);
    else if(form.id==="datasetForm") await createDataset(form);
    else if(form.id==="importForm") {
      const btn=form.querySelector('button[type="submit"]');
      const file=form.querySelector('input[type="file"][name="file"]')?.files?.[0];
      const datasetId=String(form.querySelector('select[name="dataset_id"]')?.value||"");
      if(!activeCsvPreflight||activeCsvPreflight.file!==file||activeCsvPreflight.datasetId!==datasetId)throw new Error("Select a CSV and review its preflight before importing.");
      if(!form.querySelector("#importReviewConfirmed")?.checked)throw new Error("Confirm that you reviewed the preview and are authorized to import this aggregate data.");
      setBusy(btn,true,"Importing reviewed rows...");
      await importCSV(form,activeCsvPreflight);
      activeCsvPreflight=null;
      setBusy(btn,false);
    } else if(form.id==="reportForm") await createReport(form);
    else if(form.id==="monitorRuleForm") await createMonitoringRule(form);
    else if(form.id==="monitorStagingBridgeForm") await submitMonitoringBridgeRule(form);
    else if(form.id==="analystReviewForm") await recordAnalystReview(form);
    else if(form.id==="outcomeForm") await recordOutcome(form);
    else if(form.dataset.monitoringForm==="assignment") await recordMonitoringAssignment(form);
    else if(form.dataset.monitoringForm==="outcome") await recordMonitoringOutcome(form);
  } catch(error) {
    toast(error.message||"Something went wrong. Please try again.",true);
    const btn=form.querySelector('button[type="submit"]');if(btn)setBusy(btn,false);
  }
});
$("organizationSwitcher").addEventListener("change",event=>{
  switchOrganization(event.target.value).catch(error=>toast(error.message||"Could not switch organization.",true));
});
$("workspaceSwitcher").addEventListener("change",event=>{
  switchWorkspace(event.target.value).catch(error=>toast(error.message||"Could not switch workspace.",true));
});
$("resendOtp").addEventListener("click",async()=>{
  try{
    const email=state.pendingEmail||$("authEmail").value.trim().toLowerCase();
    await neon.auth.emailOtp.sendVerificationOtp({email,type:"email-verification"});
    toast("A new verification code was requested.");
  }catch(error){toast(error.message||"Could not request a new code.",true);}
});
$("signOutButton").addEventListener("click",async()=>{
  try{await neon.auth.signOut();state.user=null;state.organization=null;state.workspace=null;state.sessionToken="";state.monitoringBridgeRequest=null;showSection("auth");$("authForm").hidden=false;$("otpForm").hidden=true;toast("Signed out.");}
  catch(error){toast(error.message||"Sign out failed.",true);}
});
(async()=>{
  try {
    $("authForm").hidden=false;$("otpForm").hidden=true;renderAuthMode();
    await refreshSession();
  } catch(error) {
    showSection("auth");
    toast(error.message||"Could not connect to the account service.",true);
  }
})();
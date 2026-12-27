import { createClient } from "https://esm.sh/@neon/neon-js@0.10.3?bundle";
import { buildReportInsights } from "./report-insights.js";
import { buildDatasetEvidenceProfile } from "./dataset-evidence-profile.js";
import { prepareCsvImport } from "./csv-preflight.js";
import { verifyEvidenceReviewPack, evidenceReviewPackToCsv } from "./evidence-review-pack.js";
import { DATASET_EXPORT_FIELDS, loadAllDatasetRows, buildDatasetExportCsv, buildDatasetExportPackage } from "./dataset-portability.js";
import { validateRetentionDays, buildDatasetRetentionPolicy, datasetRetentionDays, applyRetentionExpiry, excludeExpiredObservations, excludeUncompletedImportObservations, latestDatasetDeletionRequest, buildDatasetDeletionRequestMetadata, buildDatasetDeletionCancellationMetadata } from "./data-lifecycle.js";
import { evaluateMonitoringRule, validateMonitoringRule, validateMonitoringAssignment, latestMonitoringAlertState } from "./monitoring-engine.js";
import {
  buildCompetitorComparisons,
  buildComparabilityMatrix,
  parseCompetitorNames,
  buildAnalystReadinessChecklist,
  validateAnalystReadinessAcknowledgements,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  buildAgencyOnboardingProgress,
  validateOutcomeRecord,
  validateCustomerValueRecord,
  validateGrowthPlan,
  assessGrowthOutcome,
  validateReportPeriod,
  runApprovedReportDelivery
} from "./client-workflow.js";
import { buildReportVersionEvidenceSummary, buildEvidenceVersionDiff, evidenceGraphStagesForDiff } from "./evidence-diff.js";
import { buildReportEvidenceGraph, findEvidenceGraphSeriesTargets } from "./evidence-graph.js";
import { buildEvidenceImpactAnalysis, buildFindingEvidenceDetail } from "./evidence-impact.js";

const AUTH_URL = "https://ep-old-waterfall-bilhkvhk.neonauth.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/auth";
const DATA_API_URL = "https://ep-old-waterfall-bilhkvhk.apirest.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/rest/v1";
const MONITORING_BRIDGE_URL = "https://sil-monitoring-staging-runner.vercel.app/api/monitoring-bridge";
const MONITORING_BRIDGE_ENABLED = false;
// Neon Auth and the Data API trust only the protected Agency Desk Preview origin.
// Public static previews must remain read-only and must not even attempt a session lookup.
const AUTHORIZED_AGENCY_ORIGIN = "https://sil-agency-ui-preview.vercel.app";
const AUTH_ORIGIN_ALLOWED = window.location.origin === AUTHORIZED_AGENCY_ORIGIN;
const neon = AUTH_ORIGIN_ALLOWED ? createClient({
  auth: { url: AUTH_URL },
  dataApi: { url: DATA_API_URL, options: { db: { schema: "sil" } } }
}) : null;

const state = {
  user: null, organization: null, workspace: null, organizations: [], workspaces: [],
  currentMemberRole: "", sessionToken: "", tab: "overview",
  clients: [], datasets: [], metrics: [], imports: [], reports: [], sources: [],
  monitorEvents: [], monitorMembers: [], reportEvents: [], lifecycleEvents: [], monitoringBridgeRequest: null,
  recordCount: 0, latestRecords: [], authMode: "signup", pendingEmail: "", evidenceInvestigation: null
};
const $ = (id) => document.getElementById(id);
let activeCsvPreflight = null;
let activeEvidencePackPreflight = null;
let evidencePackSequence = 0;
let datasetEvidenceSequence = 0;
let csvPreflightSequence = 0;
let workspaceLoadSequence = 0;
let workspaceSelectionSequence = 0;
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
  const publicIntro = $("publicIntro");
  if (publicIntro) publicIntro.hidden = name !== "auth";
  const publicNav = document.querySelector(".ag-public-nav");
  if (publicNav) publicNav.hidden = name !== "auth";
  const headerCta = document.querySelector(".ag-header-cta");
  if (headerCta) headerCta.hidden = name !== "auth";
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
  if(!context||context.orgId!==String(state.organization?.org_id||"")
    ||context.workspaceId!==String(state.workspace?.workspace_id||"")
    ||context.userId!==String(state.user?.id||"")) {
    throw new Error("This action was interrupted because the active workspace changed. Reopen the item in the current workspace and try again.");
  }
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
  let clients,datasets,metrics,imports,reports,sources,records,members,reportEvents,lifecycleEvents;
  try {
    [clients,datasets,metrics,imports,reports,sources,records,members]=await Promise.all([
      query(neon.from("clients").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
      query(neon.from("datasets").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
      query(neon.from("metric_definitions").select("*").eq("active",true).order("display_name")),
      query(neon.from("dataset_imports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(30)),
      query(neon.from("saved_reports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
      query(neon.from("source_connections").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
      query(neon.from("dataset_records").select("record_id").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).limit(500)),
      query(neon.from("workspace_members").select("user_subject,member_role").eq("org_id",state.organization.org_id)
        .eq("workspace_id",state.workspace.workspace_id).order("member_role",{ascending:true}).limit(200))
    ]);
    [reportEvents,lifecycleEvents]=await Promise.all([
      reports.some(report => report.report_config?.schema !== "sil/monitoring-rule/v1")
        ? query(neon.from("audit_events").select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject")
            .eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id)
            .eq("target_type","saved_report")
            .in("target_id",reports.filter(report=>report.report_config?.schema !== "sil/monitoring-rule/v1").map(report=>report.report_id))
            .in("action",["report.analyst.reviewed","report.passport.generated","report.outcome.recorded"])
            .order("occurred_at",{ascending:false}).limit(250))
        : Promise.resolve([]),
      datasets.length
        ? query(neon.from("audit_events").select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject")
            .eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id)
            .eq("target_type","dataset")
            .in("target_id",datasets.map(dataset=>dataset.dataset_id))
            .in("action",["data.deletion.requested","data.deletion.cancelled","data.deletion.completed","data.deletion.rejected"])
            .order("occurred_at",{ascending:false}).limit(250))
        : Promise.resolve([])
    ]);
  } catch(error) {
    if(loadSequence===workspaceLoadSequence) renderWorkspaceLoadError();
    throw error;
  }
  if(loadSequence!==workspaceLoadSequence) return;
  state.clients=clients; state.datasets=datasets; state.metrics=metrics; state.imports=imports; state.reports=reports; state.sources=sources;
  state.reportEvents=reportEvents; state.lifecycleEvents=lifecycleEvents; state.monitorEvents=[]; state.monitorMembers=members;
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
  const next=state.organizations.find(item=>item.org_id===organizationId);
  if(!next||next.org_id===state.organization?.org_id) return;
  state.organization=next; state.workspace=null; state.currentMemberRole=""; state.tab="overview"; state.evidenceInvestigation=null;
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[]; state.recordCount=0;
  state.workspaces=[]; state.monitoringBridgeRequest=null; state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[]; state.lifecycleEvents=[];
  workspaceSelectionSequence++; workspaceLoadSequence++;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Opening '+esc(next.name)+'…</div>';
  await loadOrganizationWorkspaces(null);
  if(state.organization?.org_id===next.org_id&&state.workspace) toast("Opened "+next.name+".");
}
async function switchWorkspace(workspaceId) {
  const next=state.workspaces.find(item=>item.workspace_id===workspaceId);
  if(!next||next.workspace_id===state.workspace?.workspace_id) return;
  state.workspace=next; state.currentMemberRole=""; state.tab="overview"; state.evidenceInvestigation=null;
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[]; state.recordCount=0;
  state.monitoringBridgeRequest=null; state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[]; state.lifecycleEvents=[];
  workspaceSelectionSequence++; workspaceLoadSequence++;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Opening '+esc(next.name)+'…</div>';
  await loadWorkspaceData();
  if(state.workspace?.workspace_id===next.workspace_id) toast("Switched to "+next.name+".");
}
function renderWorkspaceLoadError() {
  state.clients=[]; state.datasets=[]; state.metrics=[]; state.imports=[]; state.reports=[]; state.sources=[];
  state.monitorEvents=[]; state.monitorMembers=[]; state.reportEvents=[]; state.lifecycleEvents=[]; state.currentMemberRole=""; state.recordCount=0;
  syncWorkspaceSelectors(); syncWorkspaceIdentity();
  $("workspaceContent").innerHTML='<div class="ag-section-card ag-workspace-load-error" role="alert"><span class="ag-kicker">WORKSPACE DATA UNAVAILABLE</span><h3>We could not load this workspace.</h3><p>Nothing from another workspace will be shown here. Check your connection or access, then try again.</p><button class="ag-button ag-button-primary" data-action="retry-workspace-load" type="button">Try again →</button></div>';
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
    // The workspace SELECT policy is membership-scoped. Insert without RETURNING,
    // add the creator as workspace admin, then read the row back after access exists.
    const workspaceId=crypto.randomUUID();
    await query(neon.from("workspaces").insert({
      workspace_id:workspaceId,
      org_id:state.organization.org_id,name:workspaceName,slug:uniqueSlug(slugify(workspaceName)),
      timezone:"Asia/Kolkata",created_by:state.user.id
    }));
    await query(neon.from("workspace_members").insert({
      org_id:state.organization.org_id,workspace_id:workspaceId,
      user_subject:state.user.id,member_role:"workspace_admin",added_by:state.user.id
    }).select("*"));
    const ws=await query(neon.from("workspaces").select("*").eq("workspace_id",workspaceId).single());
    state.workspace=ws;
    toast("Your private agency workspace is ready.");
    await loadWorkspace();
  } catch(error) { toast(error.message||"Could not create the workspace.",true); }
  finally { setBusy(btn,false); }
}
function navTo(tab) {
  activeCsvPreflight=null;csvPreflightSequence++;
  activeEvidencePackPreflight=null;evidencePackSequence++;
  state.tab=tab;
  document.querySelectorAll(".ag-nav-item").forEach(btn=>btn.classList.toggle("active",btn.dataset.tab===tab));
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
  document.querySelectorAll(".ag-nav-item").forEach(btn=>btn.classList.toggle("active",btn.dataset.tab===state.tab));
  const views={overview:renderOverview,clients:renderClients,data:renderDataStudio,reports:renderReports,monitoring:renderMonitoring,api:renderApi};
  $("workspaceContent").innerHTML=(views[state.tab]||renderOverview)();
  applyWorkspaceFilters();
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
  const deliveryCopy=onboarding.hasRecordedClientOutcome
    ?"A client-reported KPI outcome is recorded. Review the confounders and decide what to test next; before/after movement is descriptive, not causal."
    :onboarding.hasCurrentGeneratedReport
      ?"Your report and Evidence Passport are ready. Close the loop by recording the client's first-party KPI result and any other changes during the measurement period."
      :state.reports.some(report=>!isMonitoringRule(report))
        ?"Your brief is saved. Review the evidence, approve the current snapshot and generate its Evidence Passport to complete setup."
        :"Once your report brief is saved, review the evidence and generate an approved client report.";
  const onboardingHtml='<div class="ag-section-card ag-onboarding"><div class="ag-section-title"><div><h4>Your evidence-to-outcome workflow</h4><small>'+setupDone+' of '+onboarding.total+' setup steps complete</small></div><span class="ag-pill">'+setupDone+'/'+onboarding.total+'</span></div><div class="ag-onboard-track"><span style="width:'+setupPercent+'%"></span></div><div class="ag-onboard-list">'+setupSteps.map((step,index)=>'<div class="ag-onboard-step '+(step.done?'is-done':'')+'"><span class="ag-onboard-index">'+(step.done?'&#10003;':String(index+1).padStart(2,"0"))+'</span><div><b>'+esc(step.title)+'</b><small>'+esc(step.copy)+'</small></div><button class="ag-button ag-button-quiet" data-action="'+step.action+'" type="button">'+(step.done?'Review':'Continue')+' &rarr;</button></div>').join("")+'</div><p class="ag-help">'+esc(deliveryCopy)+'</p></div>';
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
function renderClientDetails(clientId) {
  const panel=$("clientDetailPanel");
  const client=state.clients.find(item=>String(item.client_id)===String(clientId));
  if(!panel||!client){toast("That client is no longer available in this workspace.",true);return;}
  const datasets=state.datasets.filter(item=>String(item.client_id||"")===String(client.client_id));
  const datasetIds=new Set(datasets.map(item=>String(item.dataset_id)));
  const imports=state.imports.filter(item=>datasetIds.has(String(item.dataset_id)));
  const reports=state.reports.filter(item=>!isMonitoringRule(item)&&datasetIds.has(String(item.report_config?.dataset_id||"")));
  const importedRows=imports.reduce((sum,item)=>sum+Number(item.imported_rows||0),0);
  const pendingImports=imports.filter(item=>item.import_status!=="completed").length;
  const datasetHtml=datasets.length?datasets.map(dataset=>{
    const retention=datasetRetentionDays(dataset);
    const latestImport=imports.find(item=>String(item.dataset_id)===String(dataset.dataset_id));
    return '<div class="ag-detail-list-row"><div><b>'+esc(dataset.name)+'</b><small>'+esc(dataset.dataset_kind||"Customer-owned")+' · '+esc(dataset.status||"status unavailable")+'</small></div><div class="ag-detail-row-meta"><small>'+(retention?retention+' days retention':'Retention not configured')+'</small><small>'+(latestImport?'Last import: '+formatDate(latestImport.created_at):'No imports yet')+'</small></div><button class="ag-button ag-button-quiet" data-action="open-dataset-details" data-id="'+esc(dataset.dataset_id)+'" type="button">Details →</button></div>';
  }).join(""):empty("No linked datasets","Create a dataset and connect it to this client to build a traceable research history.");
  const reportHtml=reports.length?reports.slice(0,6).map(report=>'<div class="ag-detail-list-row"><div><b>'+esc(report.report_name)+'</b><small>'+esc(report.report_type||"Research report")+'</small></div><div class="ag-detail-row-meta"><span class="ag-pill">'+esc(report.report_status||"draft")+'</span><small>'+formatDate(report.created_at)+'</small></div><button class="ag-button ag-button-quiet" data-action="open-client-workflow" data-id="'+esc(report.report_id)+'" type="button">Review →</button></div>').join(""):empty("No saved report briefs","Create a brief against one of this client's datasets to connect analysis to the engagement.");
  panel.innerHTML='<div class="ag-detail-header"><div><span class="ag-kicker">CLIENT / WORKSPACE RECORD</span><h3>'+esc(client.name)+'</h3><p>'+esc([client.industry,client.market_region].filter(Boolean).join(" · ")||"Industry and market not specified")+'</p></div><button class="ag-button ag-button-quiet" data-action="close-record-detail" data-panel="clientDetailPanel" type="button" aria-label="Close client details">Close ×</button></div>'+
    '<div class="ag-detail-stats"><div><small>LINKED DATASETS (LOADED)</small><b>'+datasets.length+'</b></div><div><small>LOADED REPORT BRIEFS</small><b>'+reports.length+'</b></div><div><small>ROWS IN LOADED IMPORTS</small><b>'+importedRows.toLocaleString("en-IN")+'</b></div><div><small>NON-COMPLETED IMPORTS</small><b>'+pendingImports+'</b></div></div>'+
    '<div class="ag-detail-grid"><div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Client context</h4><span class="ag-pill">CLIENT RECORD</span></div><dl class="ag-detail-facts"><div><dt>Website</dt><dd>'+esc(client.website||"Not provided")+'</dd></div><div><dt>Industry</dt><dd>'+esc(client.industry||"Not provided")+'</dd></div><div><dt>Market / region</dt><dd>'+esc(client.market_region||"Not provided")+'</dd></div><div><dt>Added</dt><dd>'+formatDate(client.created_at)+'</dd></div></dl></div><div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Linked datasets</h4><small>'+datasets.length+' collections</small></div>'+datasetHtml+'</div></div>'+
    '<div class="ag-detail-block ag-detail-reports"><div class="ag-detail-block-head"><h4>Research reports</h4><small>'+reports.length+' briefs</small></div>'+reportHtml+'</div>';
  panel.hidden=false;panel.scrollIntoView({behavior:"smooth",block:"nearest"});
}
function renderDatasetDetails(datasetId) {
  const panel=$("datasetDetailPanel");
  const dataset=state.datasets.find(item=>String(item.dataset_id)===String(datasetId));
  if(!panel||!dataset){toast("That dataset is no longer available in this workspace.",true);return;}
  const client=state.clients.find(item=>String(item.client_id)===String(dataset.client_id));
  const imports=state.imports.filter(item=>String(item.dataset_id)===String(dataset.dataset_id));
  const reports=state.reports.filter(item=>!isMonitoringRule(item)&&String(item.report_config?.dataset_id||"")===String(dataset.dataset_id));
  const retention=datasetRetentionDays(dataset);
  const deletion=latestDatasetDeletionRequest(state.lifecycleEvents,dataset.dataset_id);
  const importedRows=imports.reduce((sum,item)=>sum+Number(item.imported_rows||0),0);
  const duplicateRows=imports.reduce((sum,item)=>sum+Number(item.validation_report?.duplicate_rows_skipped||0),0);
  const rejectedRows=imports.reduce((sum,item)=>sum+Number(item.rejected_rows||0),0);
  const importHtml=imports.length?imports.slice(0,6).map(item=>'<div class="ag-detail-list-row"><div><b>'+esc(item.file_name)+'</b><small>'+formatDate(item.created_at)+' · '+Number(item.imported_rows||0).toLocaleString("en-IN")+' imported</small></div><div class="ag-detail-row-meta"><span class="ag-pill '+(item.import_status==="completed"?"":"warn")+'">'+esc(item.import_status)+'</span><small>'+Number(item.rejected_rows||0)+' rejected · '+Number(item.validation_report?.duplicate_rows_skipped||0)+' duplicates</small></div></div>').join(""):empty("No import history","No aggregate CSV imports have been recorded for this dataset.");
  const reportHtml=reports.length?reports.slice(0,6).map(report=>'<div class="ag-detail-list-row"><div><b>'+esc(report.report_name)+'</b><small>'+esc(report.report_type||"Research report")+'</small></div><div class="ag-detail-row-meta"><span class="ag-pill">'+esc(report.report_status||"draft")+'</span><small>'+formatDate(report.created_at)+'</small></div><button class="ag-button ag-button-quiet" data-action="open-client-workflow" data-id="'+esc(report.report_id)+'" type="button">Review →</button></div>').join(""):empty("No reports use this dataset","Create a report brief to connect a business question to this collection.");
  panel.dataset.datasetId=String(datasetId);
  panel.innerHTML='<div class="ag-detail-header"><div><span class="ag-kicker">DATA / COLLECTION RECORD</span><h3>'+esc(dataset.name)+'</h3><p>'+esc(client?.name||"Workspace-level dataset")+' · '+esc(dataset.dataset_kind||"Customer-owned")+'</p></div><button class="ag-button ag-button-quiet" data-action="close-record-detail" data-panel="datasetDetailPanel" type="button" aria-label="Close dataset details">Close ×</button></div>'+
    '<div class="ag-detail-stats"><div><small>ROWS IN LOADED IMPORTS</small><b>'+importedRows.toLocaleString("en-IN")+'</b></div><div><small>RECENT IMPORTS</small><b>'+imports.length+'</b></div><div><small>DUPLICATES IN LOADED IMPORTS</small><b>'+duplicateRows.toLocaleString("en-IN")+'</b></div><div><small>REJECTED IN LOADED IMPORTS</small><b>'+rejectedRows.toLocaleString("en-IN")+'</b></div></div>'+
    '<div class="ag-detail-grid"><div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Collection context</h4><span class="ag-pill">'+esc(dataset.status||"status unavailable")+'</span></div><dl class="ag-detail-facts"><div><dt>Client</dt><dd>'+esc(client?.name||"Workspace-level")+'</dd></div><div><dt>Created</dt><dd>'+formatDate(dataset.created_at)+'</dd></div><div><dt>Description</dt><dd>'+esc(dataset.description||"No description provided")+'</dd></div><div><dt>Access scope</dt><dd>'+esc(dataset.access_scope||"Not recorded")+'</dd></div><div><dt>Retention policy</dt><dd>'+(retention?retention+' days for future imports':'Not configured')+'</dd></div><div><dt>Deletion workflow</dt><dd>'+esc(deletion.status||"No request")+'</dd></div></dl></div><div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Import history</h4><small>'+imports.length+' recent jobs</small></div>'+importHtml+'</div></div>'+
    '<div class="ag-detail-block ag-detail-reports"><div class="ag-detail-block-head"><h4>Linked reports</h4><small>'+reports.length+' briefs</small></div>'+reportHtml+'</div>'+
    '<div class="ag-detail-actions"><button class="ag-button ag-button-secondary" data-action="export-dataset" data-id="'+esc(dataset.dataset_id)+'" type="button">Export dataset →</button><span class="ag-help">Exports remain workspace-scoped and use the existing export controls.</span></div>'+
    '<div class="ag-detail-block" id="datasetEvidenceProfile" aria-live="polite"><div class="ag-detail-block-head"><h4>Dataset evidence profile</h4><small>Preparing a complete, bounded scan…</small></div></div>';
  panel.hidden=false;panel.scrollIntoView({behavior:"smooth",block:"nearest"});
}

function renderDatasetEvidenceProfile(profile) {
  const coverageRows=profile.coverage.map(field=>
    '<tr><td><b>'+esc(field.label)+'</b><small>'+field.weight+'% score weight</small></td>'
    +'<td>'+field.records_present.toLocaleString("en-IN")+' / '+profile.records_assessed.toLocaleString("en-IN")+'</td>'
    +'<td>'+field.coverage_percent.toFixed(1)+'%</td>'
    +'<td>'+field.missing.toLocaleString("en-IN")+' missing'+(field.invalid?' · '+field.invalid.toLocaleString("en-IN")+' invalid':'')+'</td></tr>'
  ).join("");
  const imports=profile.import_reconciliation;
  const recordLinks=imports.records;
  const signals=profile.quality_signals;
  const remediation=profile.remediation_plan;
  const priorityLabel={P0:"P0 · Resolve before use",P1:"P1 · Reconcile integrity",P2:"P2 · Improve metadata"};
  const remediationHtml=remediation.items.length
    ?'<div class="ag-detail-block"><div class="ag-detail-block-head"><div><h4>Prioritized analyst action plan</h4><small>'+remediation.total_actions+' actions · '+remediation.priority_counts.P0+' P0 · '+remediation.priority_counts.P1+' P1 · '+remediation.priority_counts.P2+' P2</small></div><span class="ag-pill warn">ACTION REQUIRED</span></div>'
      +'<ol class="ag-remediation-list">'+remediation.items.map(item=>
        '<li class="ag-detail-block"><div class="ag-detail-block-head"><div><h5>'+esc(item.title)+'</h5><small>'+esc(item.suggested_owner)+'</small></div><span class="ag-pill warn">'+esc(priorityLabel[item.priority]||item.priority)+'</span></div>'
        +'<p><b>Why this is flagged:</b> '+esc(item.why)+'</p>'
        +'<p><b>Next action:</b> '+esc(item.next_step)+'</p>'
        +'<p><b>Close when:</b> '+esc(item.close_when)+'</p>'
        +'<small>'+item.flag_count.toLocaleString("en-IN")+' flag counts · '+esc(Object.entries(item.flag_counts).map(([key,count])=>key.replace(/_/g," ")+": "+count).join(" · "))+'</small></li>'
      ).join("")+'</ol>'
      +'<p class="ag-help">'+esc(remediation.interpretation_boundary)+'</p></div>'
    :'<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Prioritized analyst action plan</h4><small>No configured actions</small></div><p class="ag-help">No configured remediation flags were found. This is not independent source verification, legal clearance, or analyst approval.</p></div>';
  const scanWindow=profile.assessment_window;
  const scanWindowHtml=scanWindow
    ?'<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Assessment read window</h4><small>Best-effort · non-atomic</small></div>'
      +'<dl class="ag-detail-facts"><div><dt>Started</dt><dd>'+esc(scanWindow.started_at)+'</dd></div>'
      +'<div><dt>Completed</dt><dd>'+esc(scanWindow.completed_at)+'</dd></div>'
      +'<div><dt>Elapsed</dt><dd>'+Math.round(scanWindow.duration_ms/1000).toLocaleString("en-IN")+' seconds</dd></div>'
      +'<div><dt>Observations / imports / source connections</dt><dd>'+scanWindow.read_counts.records.toLocaleString("en-IN")+' / '+scanWindow.read_counts.import_batches.toLocaleString("en-IN")+' / '+scanWindow.read_counts.source_connections.toLocaleString("en-IN")+'</dd></div></dl>'
      +'<p class="ag-help">This is a read-only scan across separate database requests, not an atomic point-in-time snapshot. Concurrent changes may fall within the scan window and may not be represented consistently. Re-run after active imports or edits have settled.</p></div>'
    :'<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Assessment read window</h4><small>Not recorded</small></div><p class="ag-help">This profile does not include read-window metadata; do not treat it as a point-in-time snapshot.</p></div>';
  const signalItems=[
    ["Failed import batches",imports.statuses.failed],
    ["Cancelled import batches",imports.statuses.cancelled],
    ["Restricted-rights rows",signals.restricted_rights_rows],
    ["Research-only rights rows",signals.research_only_rights_rows],
    ["Expired-rights rows",signals.expired_rights_rows],
    ["Unknown rights status",signals.unknown_rights_status_rows],
    ["Missing rights status",signals.missing_rights_status_rows],
    ["Missing permitted-use labels",signals.missing_permitted_use_rows],
    ["Malformed permitted-use labels",signals.invalid_permitted_use_rows],
    ["Records missing linked source connections",signals.records_missing_source_connection],
    ["Records with non-authorized source permission",signals.records_linked_to_non_authorized_permission],
    ["Records linked to revoked source connections",signals.records_linked_to_revoked_connection],
    ["Records linked to source connection errors",signals.records_linked_to_error_connection],
    ["Records with unknown source connection status",signals.records_linked_to_unknown_connection_status],
    ["Records exceeding source permitted-use declarations",signals.records_with_use_scope_exceeding_source_connection],
    ["Invalid source permission attestations",signals.records_linked_to_invalid_permission_attestation],
    ["Synthetic demonstration rows",signals.synthetic_demo_rows],
    ["Raw-content-retained rows",signals.raw_content_retained_rows],
    ["Invalid sample sizes",signals.invalid_sample_size_rows],
    ["Invalid measurement windows",signals.invalid_measurement_window_rows],
    ["Unmatched metric definitions",signals.missing_metric_definition_rows],
    ["Expired rows",signals.expired_rows],
    ["Duplicate record IDs",signals.duplicate_record_ids],
    ["Duplicate fingerprints",signals.duplicate_fingerprints]
  ].filter(([,count])=>count>0);
  const status=profile.status==="empty"?"NO OBSERVATIONS":profile.review_required?"REVIEW REQUIRED":"NO PROFILE FLAGS";
  const reviewHtml=signalItems.length
    ?'<ul>'+signalItems.map(([label,count])=>'<li><b>'+count.toLocaleString("en-IN")+'</b> '+esc(label.toLowerCase())+'</li>').join("")+'</ul>'
    :'<p class="ag-help">No configured anomaly flags were found in this profile. This is not an approval or verification result.</p>';
  const rights=profile.rights_summary;
  const rightsStatusRows=Object.entries(rights.status_counts)
    .map(([status,count])=>'<div><dt>'+esc(status.replace(/_/g," "))+'</dt><dd>'+count.toLocaleString("en-IN")+'</dd></div>').join("");
  const permittedUseRows=rights.permitted_use_labels.length
    ?'<ul>'+rights.permitted_use_labels.map(item=>'<li><b>'+item.record_count.toLocaleString("en-IN")+'</b> '+esc(item.label)+'</li>').join("")+'</ul>'
    :'<p class="ag-help">No structurally valid permitted-use labels were declared.</p>';
  const rightsHtml='<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Rights &amp; permitted-use declarations</h4><small>Declared record metadata</small></div>'
    +'<dl class="ag-detail-facts">'+rightsStatusRows+'</dl>'
    +'<div class="ag-detail-facts"><div><dt>Missing rights status</dt><dd>'+rights.missing_rights_status_rows+'</dd></div><div><dt>Missing use labels</dt><dd>'+rights.missing_permitted_use_rows+'</dd></div><div><dt>Malformed use labels</dt><dd>'+rights.invalid_permitted_use_rows+'</dd></div></div>'
    +'<div class="ag-detail-block-head"><h4>Declared permitted uses</h4></div>'+permittedUseRows
    +'<p class="ag-help">These are customer/source declarations. SIL checks label structure, not the legal meaning, authenticity, or applicability of the permission.</p></div>';
  const sources=profile.source_connection_summary;
  const sourceRecords=sources.record_linkage;
  const connectionStatusRows=Object.entries(sources.connection_statuses)
    .map(([status,count])=>'<div><dt>'+esc(status.replace(/_/g," "))+'</dt><dd>'+count.toLocaleString("en-IN")+'</dd></div>').join("");
  const sourcePermissionRows=Object.entries(sources.permission_statuses)
    .map(([status,count])=>'<div><dt>'+esc(status.replace(/_/g," "))+'</dt><dd>'+count.toLocaleString("en-IN")+'</dd></div>').join("");
  const sourceHtml='<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Linked source-connection review</h4><small>'+(sources.complete?"References reconciled":"Review required")+'</small></div>'
    +'<div class="ag-detail-grid"><div><h5>Connection status</h5><dl class="ag-detail-facts">'+connectionStatusRows+'</dl></div>'
    +'<div><h5>Permission status</h5><dl class="ag-detail-facts">'+sourcePermissionRows+'</dl></div></div>'
    +'<dl class="ag-detail-facts"><div><dt>Observation links</dt><dd>'+sourceRecords.records_with_source_connection+'</dd></div>'
    +'<div><dt>Missing connection records</dt><dd>'+sourceRecords.records_missing_source_connection+'</dd></div>'
    +'<div><dt>Non-authorized permission links</dt><dd>'+sourceRecords.records_linked_to_non_authorized_permission+'</dd></div>'
    +'<div><dt>Revoked / errored connections</dt><dd>'+sourceRecords.records_linked_to_revoked_connection+' / '+sourceRecords.records_linked_to_error_connection+'</dd></div>'
    +'<div><dt>Invalid authorization review timestamp</dt><dd>'+sourceRecords.records_linked_to_invalid_permission_attestation+'</dd></div></dl>'
    +'<p class="ag-help">Only status, permission labels and review timestamps are read. Credentials and secret references are excluded. An “authorized” status is an internal declaration, not independent verification of provider terms or legal rights.</p></div>';
  return '<div class="ag-detail-block ag-dataset-evidence-profile">'
    +'<div class="ag-detail-block-head"><div><h4>Dataset evidence profile</h4><small>Complete dataset scan · '+profile.records_assessed.toLocaleString("en-IN")+' observations</small></div><span class="ag-pill '+(profile.review_required?"warn":"")+'">'+status+'</span></div>'
    +scanWindowHtml
    +remediationHtml
    +'<div class="ag-detail-stats"><div><small>METADATA COVERAGE SCORE</small><b>'+profile.metadata_coverage_score+'/100</b></div>'
    +'<div><small>FULLY DESCRIBED RECORDS</small><b>'+profile.fully_described_records.toLocaleString("en-IN")+' / '+profile.records_assessed.toLocaleString("en-IN")+'</b></div>'
    +'<div><small>RECORDS FROM COMPLETED IMPORTS</small><b>'+recordLinks.linked_to_completed.toLocaleString("en-IN")+' / '+profile.records_assessed.toLocaleString("en-IN")+'</b></div>'
    +'<div><small>UNRESOLVED IMPORT LINKS</small><b>'+imports.unresolved_records.toLocaleString("en-IN")+'</b></div></div>'
    +'<p class="ag-help"><b>What the score means:</b> '+esc(profile.score_definition)+' The score weights are shown beside each dimension below.</p>'
    +'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Evidence dimension</th><th>Records covered</th><th>Coverage</th><th>Gaps</th></tr></thead><tbody>'+coverageRows+'</tbody></table></div>'
    +'<div class="ag-detail-grid"><div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Import reconciliation</h4><small>'+(imports.reconciled?"Links reconciled":"Needs reconciliation")+'</small></div>'
    +'<dl class="ag-detail-facts"><div><dt>Import batches</dt><dd>'+imports.import_batch_count+'</dd></div>'
    +'<div><dt>Completed / pending / failed / cancelled / unknown</dt><dd>'+imports.statuses.completed+' / '+imports.statuses.pending+' / '+imports.statuses.failed+' / '+imports.statuses.cancelled+' / '+imports.statuses.unknown+'</dd></div>'
    +'<div><dt>Linked to pending imports</dt><dd>'+recordLinks.linked_to_pending+'</dd></div>'
    +'<div><dt>Linked to failed imports</dt><dd>'+recordLinks.linked_to_failed+'</dd></div>'
    +'<div><dt>Linked to cancelled imports</dt><dd>'+recordLinks.linked_to_cancelled+'</dd></div>'
    +'<div><dt>Linked to unknown imports</dt><dd>'+recordLinks.linked_to_unknown+'</dd></div>'
    +'<div><dt>Missing import ID / missing batch</dt><dd>'+recordLinks.missing_import_id+' / '+recordLinks.missing_import_batch+'</dd></div>'
    +'<div><dt>Missing / duplicate registry IDs</dt><dd>'+imports.registry_integrity.missing_import_id_batches+' / '+imports.registry_integrity.duplicate_import_id_groups+'</dd></div>'
    +'<div><dt>Unresolved import batches</dt><dd>'+imports.unresolved_batches.toLocaleString("en-IN")+'</dd></div>'
    +'<div><dt>Import registry</dt><dd>'+(imports.registry_complete?"Complete within scan limit":"Incomplete — assessment held")+'</dd></div></dl></div>'
    +'<div class="ag-detail-block"><div class="ag-detail-block-head"><h4>Quality signals</h4><small>'+signalItems.length+' signal types</small></div>'+reviewHtml+'</div></div>'
    +rightsHtml
    +sourceHtml
    +'<p class="ag-help"><b>Independent source verification:</b> Not performed. Source references, collection methods, rights labels and permitted-use labels are declarations or links supplied to SIL; their presence does not prove source authenticity, accuracy, representativeness or legal permission. Review the underlying agreement before client sharing.</p>'
    +'</div>';
}

async function openDatasetDetails(datasetId) {
  renderDatasetDetails(datasetId);
  const panel=$("datasetDetailPanel");
  const target=$("datasetEvidenceProfile");
  const dataset=state.datasets.find(item=>String(item.dataset_id)===String(datasetId));
  if(!panel||!target||!dataset)return;
  const sequence=++datasetEvidenceSequence;
  const context=captureWorkspaceContext();
  const assessmentStartedAt=new Date().toISOString();
  target.innerHTML='<div class="ag-detail-block-head"><h4>Dataset evidence profile</h4><small>Loading all records and import history…</small></div>';
  try {
    const rows=await loadAllDatasetRows({
      fetchPage:(offset,size)=>{
        assertWorkspaceContext(context);
        return query(neon.from("dataset_records").select(DATASET_EXPORT_FIELDS.join(","))
          .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("dataset_id",datasetId)
          .order("record_id",{ascending:true}).range(offset,offset+size-1));
      }
    });
    const importBatches=[];
    const importPageSize=500;
    let registryComplete=false;
    for(let offset=0;offset<5000;offset+=importPageSize) {
      assertWorkspaceContext(context);
      const page=await query(neon.from("dataset_imports").select("import_id,import_status")
        .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("dataset_id",datasetId)
        .order("created_at",{ascending:true}).order("import_id",{ascending:true})
        .range(offset,offset+importPageSize-1));
      importBatches.push(...page);
      if(page.length<importPageSize){registryComplete=true;break;}
    }
    if(!registryComplete) {
      assertWorkspaceContext(context);
      const boundary=await query(neon.from("dataset_imports").select("import_id")
        .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId).eq("dataset_id",datasetId)
        .order("created_at",{ascending:true}).order("import_id",{ascending:true})
        .range(5000,5000));
      if(boundary.length)throw new Error("This dataset has more than 5,000 import batches. Its evidence profile is held rather than reporting partial import history.");
      registryComplete=true;
    }
    const sourceIds=Array.from(new Set(rows.map(row=>String(row.source_connection_id||"").trim()).filter(Boolean)));
    if(sourceIds.length>5000) {
      throw new Error("This dataset references more than 5,000 source connections. Its evidence profile is held rather than reporting a partial permission review.");
    }
    const sourceConnections=[];
    for(let offset=0;offset<sourceIds.length;offset+=500) {
      assertWorkspaceContext(context);
      const ids=sourceIds.slice(offset,offset+500);
      const page=await query(neon.from("source_connections")
        .select("source_connection_id,connection_status,permission_status,permitted_uses,permission_reviewed_at")
        .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
        .in("source_connection_id",ids)
        .order("source_connection_id",{ascending:true}));
      sourceConnections.push(...page);
    }
    assertWorkspaceContext(context);
    const assessmentCompletedAt=new Date().toISOString();
    const profile=buildDatasetEvidenceProfile({
      rows,importBatches,sourceConnections,metricDefinitions:state.metrics,registryComplete,
      assessmentWindow:{startedAt:assessmentStartedAt,completedAt:assessmentCompletedAt},
      assessedAt:assessmentCompletedAt
    });
    if(sequence!==datasetEvidenceSequence||panel.hidden||panel.dataset.datasetId!==String(datasetId))return;
    target.innerHTML=renderDatasetEvidenceProfile(profile);
  } catch(error) {
    if(sequence!==datasetEvidenceSequence||panel.hidden||panel.dataset.datasetId!==String(datasetId))return;
    const message=String(error?.message||"The full dataset evidence scan could not be completed.");
    const detail=message.includes("50,000-record self-serve export limit")
      ?"This dataset exceeds the 50,000-observation profile limit. No partial score was calculated. Split the dataset before retrying."
      :message;
    target.innerHTML='<div class="ag-detail-block-head"><h4>Dataset evidence profile unavailable</h4><span class="ag-pill warn">NOT ASSESSED</span></div><p class="ag-help">'+esc(detail)+' No partial score has been calculated. Reopen the dataset and retry after resolving the issue.</p>';
  }
}

function applyWorkspaceFilters() {
  const clientSearch=$("clientSearch");
  if(clientSearch){
    const query=clientSearch.value.trim().toLowerCase(),industry=$("clientIndustryFilter")?.value||"";
    const rows=Array.from(document.querySelectorAll('[data-filter-row="client"]'));let visible=0;
    rows.forEach(row=>{const match=(!query||String(row.dataset.filterText||"").toLowerCase().includes(query))&&(!industry||row.dataset.filterIndustry===industry);row.hidden=!match;if(match)visible++;});
    const count=$("clientFilterCount");if(count)count.textContent=visible+" of "+rows.length+" shown";
    const emptyState=$("clientFilterEmpty");if(emptyState)emptyState.hidden=visible>0||rows.length===0;
  }
  const datasetSearch=$("datasetSearch");
  if(datasetSearch){
    const query=datasetSearch.value.trim().toLowerCase(),clientId=$("datasetClientFilter")?.value||"",status=$("datasetStatusFilter")?.value||"";
    const rows=Array.from(document.querySelectorAll('[data-filter-row="dataset"]'));let visible=0;
    rows.forEach(row=>{const match=(!query||String(row.dataset.filterText||"").toLowerCase().includes(query))&&(!clientId||row.dataset.filterClient===clientId)&&(!status||row.dataset.filterStatus===status);row.hidden=!match;if(match)visible++;});
    const count=$("datasetFilterCount");if(count)count.textContent=visible+" of "+rows.length+" shown";
    const emptyState=$("datasetFilterEmpty");if(emptyState)emptyState.hidden=visible>0||rows.length===0;
  }
  const reportSearch=$("reportSearch");
  if(reportSearch){
    const query=reportSearch.value.trim().toLowerCase(),clientId=$("reportClientFilter")?.value||"",type=$("reportTypeFilter")?.value||"",status=$("reportStatusFilter")?.value||"";
    const rows=Array.from(document.querySelectorAll('[data-filter-row="report"]'));let visible=0;
    rows.forEach(row=>{
      const match=(!query||String(row.dataset.filterText||"").toLowerCase().includes(query))
        &&(!clientId||row.dataset.filterClient===clientId)
        &&(!type||row.dataset.filterType===type)
        &&(!status||row.dataset.filterStatus===status);
      row.hidden=!match;if(match)visible++;
    });
    const count=$("reportFilterCount");if(count)count.textContent=visible+" of "+rows.length+" shown";
    const emptyState=$("reportFilterEmpty");if(emptyState)emptyState.hidden=visible>0||rows.length===0;
  }
}
function renderClients() {
  const industries=[...new Set(state.clients.map(client=>String(client.industry||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const industryOptions=industries.map(industry=>'<option value="'+esc(industry)+'">'+esc(industry)+'</option>').join("");
  const rows=state.clients.map(c=>{
    const filterText=[c.name,c.website,c.industry,c.market_region].filter(Boolean).join(" ");
    return '<tr data-filter-row="client" data-filter-text="'+esc(filterText)+'" data-filter-industry="'+esc(c.industry||"")+'" data-palette-record="client" data-palette-id="'+esc(c.client_id)+'" tabindex="-1"><td><b>'+esc(c.name)+'</b><small>'+esc(c.website||"No website added")+'</small></td><td>'+esc(c.industry||"—")+'</td><td>'+esc(c.market_region||"—")+'</td><td>'+formatDate(c.created_at)+'</td><td><button class="ag-button ag-button-quiet" data-action="open-client-details" data-id="'+esc(c.client_id)+'" type="button">Open details</button></td></tr>';
  }).join("");
  const datasetCount=state.datasets.filter(dataset=>Boolean(dataset.client_id&&state.clients.some(client=>client.client_id===dataset.client_id))).length;
  const reportCount=state.reports.filter(report=>!isMonitoringRule(report)&&state.datasets.some(dataset=>dataset.client_id&&report.report_config?.dataset_id===dataset.dataset_id)).length;
  return `
    <div class="ag-view-head"><div><h3>Client portfolio</h3><p>Keep every brand, dataset and report connected to the right client engagement.</p></div><span class="ag-pill">${state.clients.length} CLIENTS</span></div>
    <div class="ag-card-grid ag-portfolio-stats">${statCard("CLIENTS",state.clients.length,"In this workspace")}${statCard("CLIENT DATASETS",datasetCount,"Linked to a client")}${statCard("CLIENT REPORTS",reportCount,"Saved report briefs")}</div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Add a client</h4><small>Private to your organization</small></div>
      <form id="clientForm" class="ag-inline-form">
        <label class="ag-field">Client or brand name<input name="name" required placeholder="e.g. Meridian Foods"></label>
        <label class="ag-field">Website<input name="website" type="url" placeholder="https://example.com"></label>
        <label class="ag-field">Industry<input name="industry" placeholder="Consumer goods"></label>
        <label class="ag-field">Market region<input name="market_region" placeholder="India / Maharashtra"></label>
        <div class="span-two ag-form-actions"><span class="ag-help">Client records are separated by organization and workspace.</span><button class="ag-button ag-button-primary" type="submit">Add client →</button></div>
      </form>
    </div>
    <div class="ag-section-card">
      <div class="ag-section-title"><div><h4>Your clients</h4><small>Search and narrow the client portfolio</small></div><span class="ag-filter-count" id="clientFilterCount" aria-live="polite">${state.clients.length} shown</span></div>
      <div class="ag-filter-bar"><label class="ag-filter-search"><span aria-hidden="true">⌕</span><input id="clientSearch" type="search" placeholder="Search client, website, industry or region…" autocomplete="off"></label><label class="ag-filter-select"><span>Industry</span><select id="clientIndustryFilter" class="ag-select"><option value="">All industries</option>${industryOptions}</select></label></div>
      ${rows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Client</th><th>Industry</th><th>Region</th><th>Added</th><th>Details</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="ag-filter-empty" id="clientFilterEmpty" hidden>No clients match these filters. Try a different search or industry.</p>':empty("No clients added","Create your first client to start organizing research and datasets by brand.")}
    </div>
    <section class="ag-record-detail" id="clientDetailPanel" hidden role="region" aria-live="polite" aria-label="Client details"></section>`;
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
  const datasetClientOptions=state.clients.map(client=>'<option value="'+esc(client.client_id)+'">'+esc(client.name)+'</option>').join("");
  const datasetStatusOptions=[...new Set(state.datasets.map(dataset=>String(dataset.status||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b)).map(status=>'<option value="'+esc(status)+'">'+esc(status)+'</option>').join("");
  const dsRows=state.datasets.map(d=>{
    const retentionDays=datasetRetentionDays(d);
    const deletion=latestDatasetDeletionRequest(state.lifecycleEvents,d.dataset_id);
    const deletionLabel=deletion.status==="pending_operator_review"?"Deletion request pending · operator action required":
      deletion.status==="completed"?"Deletion marked complete":
      deletion.status==="rejected"?"Deletion request rejected":
      deletion.status==="cancelled"?"Previous request cancelled":"No deletion request";
    const canRequest=state.currentMemberRole==="workspace_admin"&&
      !["pending_operator_review","completed"].includes(deletion.status);
    const canCancel=state.currentMemberRole==="workspace_admin"&&deletion.status==="pending_operator_review";
    const clientName=state.clients.find(c=>c.client_id===d.client_id)?.name||"Workspace";
    const filterText=[d.name,d.dataset_kind,d.status,clientName,deletionLabel].filter(Boolean).join(" ");
    return '<tr data-filter-row="dataset" data-filter-text="'+esc(filterText)+'" data-filter-client="'+esc(d.client_id||"")+'" data-filter-status="'+esc(d.status||"")+'" data-palette-record="dataset" data-palette-id="'+esc(d.dataset_id)+'" tabindex="-1"><td><b>'+esc(d.name)+'</b><small>'+esc(d.dataset_kind)+' · '+esc(d.status)+' · '+esc(deletionLabel)+'</small></td><td>'+esc(clientName)+'</td><td>'+formatDate(d.created_at)+'</td><td>'+ (retentionDays?retentionDays+' days · future imports': '<span class="ag-pill warn">Not configured</span>')+'</td><td><div class="ag-dataset-row-actions"><button class="ag-button ag-button-quiet" data-action="open-dataset-details" data-id="'+esc(d.dataset_id)+'" type="button">Details</button><button class="ag-button ag-button-quiet" data-action="export-dataset" data-id="'+esc(d.dataset_id)+'" type="button">Export</button> '+(canRequest?'<button class="ag-button ag-button-quiet" data-action="request-dataset-deletion" data-id="'+esc(d.dataset_id)+'" type="button">Request deletion</button>':deletion.status==="pending_operator_review"?(canCancel?'<button class="ag-button ag-button-quiet" data-action="cancel-dataset-deletion" data-id="'+esc(d.dataset_id)+'" type="button">Cancel request</button>':'<button class="ag-button ag-button-quiet" type="button" disabled>Awaiting operator</button>'):state.currentMemberRole==="workspace_admin"&&deletion.status==="completed"?'<span class="ag-pill">Completed</span>':'<span class="ag-help">Admin request only</span>')+'</div></td></tr>';
  }).join("");
  const retentionPolicyForms=state.datasets.map(d=>{
    const currentDays=datasetRetentionDays(d)||365;
    return '<form class="ag-inline-form ag-retention-form" data-lifecycle-form="retention"><input type="hidden" name="dataset_id" value="'+esc(d.dataset_id)+'"><label class="ag-field">Retention · '+esc(d.name)+'<input name="retention_days" type="number" min="30" max="3650" step="1" value="'+currentDays+'" required></label><button class="ag-button ag-button-secondary" type="submit" '+(state.currentMemberRole==="workspace_admin"?"":"disabled")+'>Save for future imports</button></form>';
  }).join("");
  const importRows=state.imports.map(i=>{
    const datasetName=state.datasets.find(d=>d.dataset_id===i.dataset_id)?.name||"Dataset";
    const duplicateCount=Number(i.validation_report?.duplicate_rows_skipped||0);
    const statusClass=i.import_status==="completed"?"":"warn";
    const expiry=i.retention_expires_at?new Date(i.retention_expires_at):null;
    const expiryPassed=expiry&&Number.isFinite(expiry.getTime())&&expiry.getTime()<=Date.now();
    const expiryLabel=!expiry?"Not recorded":formatDate(i.retention_expires_at)+(expiryPassed?" · review due; not auto-deleted":"");
    return '<tr><td><b>'+esc(i.file_name)+'</b><small>'+esc(datasetName)+' · '+formatDate(i.created_at)+'</small></td><td><span class="ag-pill '+statusClass+'">'+esc(i.import_status)+'</span></td><td>'+Number(i.imported_rows||0)+'</td><td>'+duplicateCount+'</td><td>'+Number(i.rejected_rows||0)+'</td><td>'+esc(expiryLabel)+'</td></tr>';
  }).join("");
  const handoffImportCard='<div class="ag-section-card ag-evidence-pack-import"><div class="ag-section-title"><div><h4>Import SIL analyst handoff</h4><small>Verified JSON · workspace-scoped import</small></div><span class="ag-pill">SHA-256 CHECK</span></div>'+
    (state.datasets.length
      ? '<form id="evidencePackForm"><label class="ag-field">Target dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><div class="ag-field"><label for="evidencePackFile">Evidence Review Pack (.json)</label><div class="ag-drop"><input id="evidencePackFile" type="file" name="file" accept=".json,application/json" required><div class="ag-help" style="margin-top:8px">Choose the JSON handoff downloaded from SIL Instant Evidence Check. The checksum and workspace metric definitions are verified locally before you confirm the import.</div></div></div><div id="evidencePackPreflight" class="ag-csv-preflight" hidden aria-live="polite"></div></form>'
      : empty("Create a dataset first","Create a workspace dataset before importing an analyst handoff."))+
    '<p class="ag-help">The handoff does not prove source authenticity or legal rights. Its permitted-use note is kept as unverified context; imported rows retain the workspace analysis permission. Analyst review and report approval remain separate required steps.</p></div>';
  return `
    <div class="ag-view-head"><div><h3>Data studio</h3><p>Create structured datasets and import customer-owned aggregate metrics. Export all records as CSV plus a checksummed JSON archive (up to 50,000 records / 100 MB); verify it offline. The JSON keeps exact values; formula-like text is neutralized in the spreadsheet CSV.</p></div><span class="ag-pill">SCHEMA VALIDATED</span></div>
    <div class="ag-import-note"><span>✳</span><div><b>Upload aggregate data only.</b> The import accepts a normalized CSV template. Unknown columns are discarded; raw post text, captions, comments, passwords and access tokens are never saved. Imported rows are marked customer-owned and are not treated as independently verified. <button class="ag-text-button" type="button" data-action="download-demo-csv">Download synthetic demo CSV ↓</button> <span class="ag-help">18 fabricated rows for workflow testing only; not real performance data.</span></div></div>
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Create a dataset</h4><small>Customer-owned</small></div>
        <form id="datasetForm">
          <label class="ag-field">Dataset name<input name="name" required placeholder="e.g. Q4 Instagram performance"></label>
          <label class="ag-field">Client<select name="client_id" class="ag-select"><option value="">Workspace-level dataset</option>${clientOptions()}</select></label>
          <label class="ag-field">Description<textarea name="description" placeholder="Scope, source and reporting period"></textarea></label>
          <label class="ag-field">Data retention period (days)<input name="retention_days" type="number" min="30" max="3650" step="1" value="365" required></label>
          <div class="ag-form-actions"><span class="ag-help">Choose the period agreed with the client and any source provider. Applies to future imports; expiry does not automatically delete data.</span><button class="ag-button ag-button-primary" type="submit">Create dataset →</button></div>
        </form>
      </div>
      <div class="ag-section-card"><div class="ag-section-title"><h4>Import aggregate CSV</h4><small>Up to 2,000 rows per file</small></div>
        ${state.datasets.length?'<form id="importForm"><label class="ag-field">Target dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><div class="ag-field"><label for="csvImportFile">CSV file</label><div class="ag-drop"><input id="csvImportFile" type="file" name="file" accept=".csv,text/csv" required><div class="ag-help" style="margin-top:8px">Choose a file to run a local preflight. Nothing is imported until you review and confirm.</div></div></div><div id="csvPreflight" class="ag-csv-preflight" hidden aria-live="polite"></div><div class="ag-form-actions"><button class="ag-text-button" type="button" data-action="download-template">Download CSV template ↓</button><button class="ag-button ag-button-primary" id="importSubmitButton" type="submit" disabled>Review a CSV first</button></div></form>':empty("Create a dataset first","Once you create a dataset, this panel will let you import an aggregate CSV.")}
      </div>
    </div>
${handoffImportCard}    <div class="ag-section-card"><div class="ag-section-title"><h4>Retention and deletion controls</h4><small>Workspace administrator</small></div>
      <p class="ag-help">Retention dates are recorded on future imports and observations. Expired data is flagged for operator review; no automatic purge is enabled. A deletion request records intent only and does not erase data or backups.</p>
      ${retentionPolicyForms||empty("No datasets available","Create a dataset to configure a retention period.")}
    </div>
    <div class="ag-section-card">
      <div class="ag-section-title"><div><h4>Datasets</h4><small>${state.datasets.length} collections · search by name, client or status</small></div><span class="ag-filter-count" id="datasetFilterCount" aria-live="polite">${state.datasets.length} shown</span></div>
      <div class="ag-filter-bar"><label class="ag-filter-search"><span aria-hidden="true">⌕</span><input id="datasetSearch" type="search" placeholder="Search dataset, client or status…" autocomplete="off"></label><label class="ag-filter-select"><span>Client</span><select id="datasetClientFilter" class="ag-select"><option value="">All clients</option>${datasetClientOptions}</select></label><label class="ag-filter-select"><span>Status</span><select id="datasetStatusFilter" class="ag-select"><option value="">All statuses</option>${datasetStatusOptions}</select></label></div>
      ${dsRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Dataset</th><th>Client</th><th>Created</th><th>Retention</th><th>Actions</th></tr></thead><tbody>'+dsRows+'</tbody></table></div><p class="ag-filter-empty" id="datasetFilterEmpty" hidden>No datasets match these filters. Try a different search, client or status.</p>':empty("No datasets yet","Create a customer-owned dataset before importing metrics.")}
    </div>
    <section class="ag-record-detail" id="datasetDetailPanel" hidden role="region" aria-live="polite" aria-label="Dataset details"></section>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Import history</h4><small>${state.imports.length} recent jobs</small></div>
      ${importRows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>File / dataset</th><th>Status</th><th>Imported</th><th>Duplicates skipped</th><th>Rejected</th><th>Retention expiry</th></tr></thead><tbody>'+importRows+'</tbody></table></div>':empty("No imports yet","Every upload will appear here with its accepted, duplicate and rejected row counts.")}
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
  const typeLabels={brand_performance:"Brand performance",competitor_intelligence:"Competitor intelligence",category_trends:"Category trends",creator_benchmark:"Creator benchmark",custom_research:"Custom research"};
  const reportTypes=[...new Set(reportRows.map(report=>String(report.report_type||"custom_research")))].sort((a,b)=>a.localeCompare(b));
  const reportStatuses=[...new Set(reportRows.map(report=>String(report.report_status||"draft")))].sort((a,b)=>a.localeCompare(b));
  const linkedClients=new Set(reportRows.map(report=>{
    const dataset=state.datasets.find(item=>String(item.dataset_id)===String(report.report_config?.dataset_id||""));
    return dataset?.client_id||report.client_id||"";
  }).filter(Boolean));
  const draftCount=reportRows.filter(report=>String(report.report_status||"draft")==="draft").length;
  const rows=reportRows.map(report=>{
    const config=report.report_config||{};
    const dataset=state.datasets.find(item=>String(item.dataset_id)===String(config.dataset_id||""));
    const client=state.clients.find(item=>String(item.client_id)===String(dataset?.client_id||report.client_id||""));
    const clientName=client?.name||"Workspace";
    const datasetName=dataset?.name||config.dataset_name||"Dataset unavailable";
    const type=String(report.report_type||"custom_research"),status=String(report.report_status||"draft");
    const typeLabel=typeLabels[type]||type.replaceAll("_"," ");
    const period=[config.report_period_start,config.report_period_end].filter(Boolean).join(" ");
    const searchText=[report.report_name,typeLabel,status,clientName,datasetName,config.business_question,config.primary_entity,...(Array.isArray(config.competitor_names)?config.competitor_names:[]),config.report_period_start,config.report_period_end].filter(Boolean).join(" ");
    return '<tr data-filter-row="report" data-filter-text="'+esc(searchText)+'" data-filter-client="'+esc(dataset?.client_id||report.client_id||"")+'" data-filter-type="'+esc(type)+'" data-filter-status="'+esc(status)+'" data-palette-record="report" data-palette-id="'+esc(report.report_id)+'" tabindex="-1">'
      +'<td><b>'+esc(report.report_name)+'</b><small>'+esc(typeLabel)+' · '+esc(config.business_question||"Business question not recorded")+'</small></td>'
      +'<td>'+esc(clientName)+'</td><td>'+esc(period||"Period not set")+'</td>'
      +'<td><span class="ag-pill '+(status==="draft"?"muted":"")+'">'+esc(status.replaceAll("_"," "))+'</span></td>'
      +'<td>'+formatDate(report.created_at)+'</td><td>'+esc(datasetName)+'</td>'
      +'<td><div class="ag-report-actions"><button class="ag-button ag-button-secondary" data-action="open-client-workflow" data-id="'+esc(report.report_id)+'" type="button">Review evidence</button><button class="ag-button ag-button-primary" data-action="generate-report" data-id="'+esc(report.report_id)+'" type="button">Generate client report →</button><button class="ag-button ag-button-quiet" data-action="view-report-history" data-id="'+esc(report.report_id)+'" type="button">Version history</button></div></td></tr>';
  }).join("");
  const clientOptions=state.clients.map(client=>'<option value="'+esc(client.client_id)+'">'+esc(client.name)+'</option>').join("");
  const typeOptions=reportTypes.map(type=>'<option value="'+esc(type)+'">'+esc(typeLabels[type]||type.replaceAll("_"," "))+'</option>').join("");
  const statusOptions=reportStatuses.map(status=>'<option value="'+esc(status)+'">'+esc(status.replaceAll("_"," "))+'</option>').join("");
  return '<div class="ag-view-head"><div><h3>Research reports</h3><p>Review the evidence, approve the current dataset snapshot, then deliver a client-ready report with its Evidence Passport. Use the filters below to find the right brief.</p></div><span class="ag-pill">'+reportRows.length+' LOADED BRIEFS</span></div>'
    +'<div class="ag-card-grid ag-report-stats">'+statCard("LOADED REPORT BRIEFS",reportRows.length,"Most recent 50 workspace records")+statCard("DRAFT BRIEFS",draftCount,"Saved scope awaiting review")+statCard("CLIENT ENGAGEMENTS",linkedClients.size,"Distinct linked client records")+statCard("REPORT TYPES",reportTypes.length,"Types represented in loaded briefs")+'</div>'
    +'<div class="ag-section-card"><div class="ag-section-title"><h4>Create a report brief</h4><small>Saved as a draft</small></div>'
    +(state.datasets.length?'<form id="reportForm" class="ag-inline-form"><label class="ag-field">Report name<input name="report_name" required placeholder="e.g. Monthly brand performance"></label><label class="ag-field">Report type<select name="report_type" class="ag-select"><option value="brand_performance">Brand performance</option><option value="competitor_intelligence">Competitor intelligence</option><option value="category_trends">Category trends</option><option value="creator_benchmark">Creator benchmark</option><option value="custom_research">Custom research</option></select></label><label class="ag-field span-two">Dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><label class="ag-field">Reporting window start<input name="report_period_start" type="date" required></label><label class="ag-field">Reporting window end<input name="report_period_end" type="date" required></label><label class="ag-field span-two">Business question<input name="business_question" maxlength="500" placeholder="e.g. Which content themes are associated with stronger qualified enquiries?"></label><label class="ag-field">Primary brand/entity name<input name="primary_entity" maxlength="100" placeholder="Must match entity name in the dataset"></label><label class="ag-field">Competitor names<input name="competitor_names" maxlength="800" placeholder="Comma-separated; max 8"></label><div class="span-two ag-form-actions"><span class="ag-help">Competitor comparisons require exact metric, platform, unit, scope, method and period matches. Reviews and outcomes are stored as private audit events.</span><button class="ag-button ag-button-primary" type="submit">Save client brief →</button></div></form>':empty("No dataset available","Create a dataset in Data Studio before saving a report brief."))
    +'</div><div class="ag-section-card"><div class="ag-section-title"><div><h4>Saved research briefs</h4><small>Find the right client scope, reporting period or workflow state</small></div><span class="ag-filter-count" id="reportFilterCount" aria-live="polite">'+reportRows.length+' shown</span></div>'
    +'<p class="ag-help">A report can be delivered only after an analyst approves the exact dataset and brief. New imports or edits reset that approval, so the current version must be reviewed again.</p>'
    +'<div class="ag-filter-bar ag-report-filter-bar"><label class="ag-filter-search"><span aria-hidden="true">⌕</span><input id="reportSearch" type="search" placeholder="Search brief, client, dataset, question or entity…" autocomplete="off"></label>'
    +'<label class="ag-filter-select"><span>Client</span><select id="reportClientFilter" class="ag-select"><option value="">All clients</option>'+clientOptions+'</select></label>'
    +'<label class="ag-filter-select"><span>Report type</span><select id="reportTypeFilter" class="ag-select"><option value="">All types</option>'+typeOptions+'</select></label>'
    +'<label class="ag-filter-select"><span>Status</span><select id="reportStatusFilter" class="ag-select"><option value="">All statuses</option>'+statusOptions+'</select></label></div>'
    +(rows?'<div class="ag-table-wrap"><table class="ag-table ag-report-table"><thead><tr><th>Research brief</th><th>Client</th><th>Reporting window</th><th>Status</th><th>Created</th><th>Dataset</th><th>Workflow</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="ag-filter-empty" id="reportFilterEmpty" hidden>No report briefs match these filters. Try a broader search or another client, type or status.</p>':empty("No saved reports","Create a report brief to store the business question, reporting window and dataset scope for future analysis."))
    +'</div><div class="ag-section-card" id="reportHistoryPanel" hidden aria-live="polite"></div>';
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
  const result=await fetchReportRows(dataset.dataset_id,10000);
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
  const retentionDays=validateRetentionDays(fd.get("retention_days"));
  const retentionPolicy=buildDatasetRetentionPolicy({
    retentionDays,configuredAt:new Date().toISOString(),configuredBy:state.user.email||state.user.id
  });
  await query(neon.from("datasets").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,client_id:clientId,
    name,description:String(fd.get("description")||"").trim()||null,
    dataset_kind:"customer_owned",access_scope:"workspace",status:"active",
    methodology:{origin:"customer_upload",created_in:"agency_desk",raw_content_stored:false,retention_policy:retentionPolicy},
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
async function buildWorkflowSnapshotHash(report,dataset,rows,importDiagnostics={}) {
  const payload={
    schema:"sil/report-review-snapshot/v2",
    report:{report_id:report.report_id,report_name:report.report_name,report_type:report.report_type,report_config:report.report_config||{}},
    dataset:{dataset_id:dataset.dataset_id,name:dataset.name,description:dataset.description||null,dataset_kind:dataset.dataset_kind||null,status:dataset.status||null,access_scope:dataset.access_scope||null,license_reference:dataset.license_reference||null,methodology:dataset.methodology||{},updated_at:dataset.updated_at||null},
    import_registry:{
      sha256:String(importDiagnostics.import_registry_sha256||""),
      total_import_batches:Number(importDiagnostics.total_import_batches)||0,
      completed_import_batches:Number(importDiagnostics.completed_import_batches)||0,
      failed_import_batches:Number(importDiagnostics.failed_import_batches)||0,
      pending_import_batches:Number(importDiagnostics.pending_import_batches)||0,
      unknown_import_batches:Number(importDiagnostics.unknown_import_batches)||0,
      uncompleted_import_rows_excluded:Number(importDiagnostics.uncompleted_import_rows_excluded)||0,
      orphan_records_excluded:Number(importDiagnostics.orphan_records_excluded)||0,
      registry_truncated:importDiagnostics.registry_truncated===true
    },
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
  source_reference:["Source reference","Optional export file, source URL or other record reference"]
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
        }else{
          const type=key==="period_start"||key==="period_end"?"date":key==="metric_value"?"number":key==="sample_size"?"number":"text";
          const step=key==="metric_value"?"any":key==="sample_size"?"1":"";
          control='<input type="'+type+'" '+(step?'step="'+step+'"':'')+' '+(key==="sample_size"?'min="0"':'')+' data-csv-field="'+key+'" value="'+esc(value)+'" placeholder="'+esc(config[1])+'">';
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
    {label:"Observations after period",value:Number(s.observationAfterPeriod||0).toLocaleString("en-IN"),detail:"Observation timestamps later than the declared reporting window",warn:s.observationAfterPeriod>0},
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
    (canProceed?'<label class="ag-preflight-confirm"><input type="checkbox" id="importReviewConfirmed"><span><b>I reviewed this preview and confirm I am authorized to import these aggregate metrics.</b><small>Rejected rows will not be imported. Repeated rows in this file will be skipped.</small></span></label>':'<div class="ag-preflight-alert hold"><b>No importable records</b><span>Correct the file or choose a different CSV before continuing.</span></div>');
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
  const requestId=++csvPreflightSequence;
  activeCsvPreflight=null;if(button)button.disabled=true;if(!panel)return;
  if(!file){panel.hidden=true;panel.innerHTML="";return;}
  panel.hidden=false;panel.innerHTML='<div class="ag-preflight-loading">Reading and checking the CSV locally...</div>';
  try {
    if(file.size>5*1024*1024)throw new Error("CSV files are limited to 5 MB in this beta.");
    const dataset=state.datasets.find(d=>d.dataset_id===datasetId);
    if(!dataset)throw new Error("Choose a target dataset before reviewing the CSV.");
    const csvText=await file.text();
    const review=await prepareCsvImport(csvText,dataset,{metrics:state.metrics,organization:state.organization,workspace:state.workspace});
    if(requestId!==csvPreflightSequence||!form.isConnected||form.querySelector('input[type="file"][name="file"]')?.files?.[0]!==file||String(form.querySelector('select[name="dataset_id"]')?.value||"")!==datasetId)return;
    activeCsvPreflight={file,datasetId,originalCsvText:csvText,csvText,review,correctionCount:0};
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
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset)throw new Error("Select a valid dataset.");
  const review=await prepareCsvImport(csvText,dataset,{metrics:state.metrics,organization:state.organization,workspace:state.workspace});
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
document.addEventListener("input",event=>{
  if(event.target.matches("#clientSearch,#datasetSearch,#reportSearch"))applyWorkspaceFilters();
});
document.addEventListener("change",event=>{
  if(event.target.matches("#clientIndustryFilter,#datasetClientFilter,#datasetStatusFilter,#reportClientFilter,#reportTypeFilter,#reportStatusFilter"))applyWorkspaceFilters();
  const packForm=event.target.closest("#evidencePackForm");
  if(packForm){
    if(event.target.matches('input[type="file"][name="file"]')||event.target.matches('select[name="dataset_id"]')){previewEvidencePackSelection(packForm);return;}
    if(event.target.id==="evidencePackReviewConfirmed")updateEvidencePackReviewButton(packForm);
    return;
  }
  const form=event.target.closest("#importForm");if(!form)return;
  if(event.target.matches('input[type="file"][name="file"]')||event.target.matches('select[name="dataset_id"]')){previewCsvSelection(form);return;}
  if(event.target.id==="importReviewConfirmed")updateImportReviewButton(form);
});
function updateEvidencePackReviewButton(form) {
  const button=form?.querySelector("#evidencePackSubmitButton");
  const check=form?.querySelector("#evidencePackReviewConfirmed");
  const ready=Boolean(activeEvidencePackPreflight&&activeEvidencePackPreflight.review.prepared.length>0);
  if(button){
    button.disabled=!(ready&&check?.checked);
    button.textContent=ready?(check?.checked?"Import reviewed observations":"Confirm review to continue"):(activeEvidencePackPreflight?"No importable observations":"Verify the handoff first");
  }
}
function renderEvidencePackPreflight(preflight) {
  const review=preflight.review,pack=preflight.verified.pack;
  const stats=review.stats||{};
  const errors=review.errors||[];
  const usable=review.prepared.length;
  const tiles=[
    ["PACK OBSERVATIONS",preflight.verified.observations.length],
    ["WORKSPACE-VALID",usable],
    ["DUPLICATES",review.duplicateRowsInFile],
    ["REJECTED",errors.length]
  ];
  const tileHtml=tiles.map(([label,value])=>'<div class="ag-preflight-stat"><small>'+esc(label)+'</small><b>'+Number(value||0)+'</b></div>').join("");
  const sample=(stats.previewRows||[]).slice(0,5).map(row=>
    '<tr><td>'+esc(row.platform)+'</td><td>'+esc(row.entity)+'</td><td>'+esc(row.metric)+'</td><td>'+esc(row.value)+' '+esc(row.unit)+'</td><td>'+esc(row.period)+'</td></tr>'
  ).join("");
  const issueHtml=errors.length
    ?'<div class="ag-preflight-alert hold"><b>'+errors.length+' record(s) need workspace-specific correction</b><span>'+errors.slice(0,8).map(esc).join("<br>")+'</span></div>'
    :'<div class="ag-preflight-alert"><b>Workspace preflight passed</b><span>Every accepted handoff observation passed the current workspace metric dictionary and required import checks.</span></div>';
  const diagnostics=preflight.verified.recordDiagnostics;
  const diagnosticStatuses=[
    ["accepted_with_warnings","Accepted · follow-up",diagnostics.filter(item=>item.status==="accepted_with_warnings").length],
    ["duplicate","Duplicate excluded",diagnostics.filter(item=>item.status==="duplicate").length],
    ["conflicting_duplicate","Conflicting duplicate",diagnostics.filter(item=>item.status==="conflicting_duplicate").length],
    ["rejected","Rejected",diagnostics.filter(item=>item.status==="rejected").length]
  ];
  const diagnosticCounts=diagnosticStatuses.filter(item=>item[2]>0).map(([status,label,count])=>
    '<span class="ag-source-diagnostic-count '+status+'"><b>'+count+'</b> '+esc(label)+'</span>'
  ).join("");
  const diagnosticItems=diagnostics.slice(0,20).map(item=>
    '<li class="ag-source-diagnostic '+item.status+'"><div class="ag-source-diagnostic-head"><b>Source row '+item.source_record_number+'</b><span>'+esc(diagnosticStatuses.find(row=>row[0]===item.status)?.[1]||item.status)+'</span></div>'+
    '<ul>'+item.issues.map(issue=>'<li><b class="'+issue.severity+'">'+esc(issue.issue)+'</b><span>'+esc(issue.recommended_action)+'</span></li>').join("")+'</ul></li>'
  ).join("");
  const diagnosticPanel=diagnostics.length
    ?'<details class="ag-source-diagnostics"><summary><b>Inspect source preflight diagnostics</b><span>'+diagnostics.length+' row(s) · value-free reasons</span></summary>'+
      '<p>These are source-side preflight findings. They do not reveal source-cell values. Accepted rows with warnings remain eligible for workspace preflight; duplicate, conflicting and rejected rows are not imported.</p>'+
      '<div class="ag-source-diagnostic-counts">'+diagnosticCounts+'</div>'+
      '<ol class="ag-source-diagnostic-list">'+diagnosticItems+'</ol>'+
      (diagnostics.length>20?'<small class="ag-source-diagnostic-more">Showing the first 20 of '+diagnostics.length+' diagnostics. The downloaded source correction checklist contains the full row-level list.</small>':'')+
      '</details>'
    :'<p class="ag-preflight-note">The source handoff contains no row-level follow-up diagnostics.</p>';
  return '<div class="ag-preflight-summary"><div class="ag-preflight-heading"><div><b>Checksum verified · schema recognized</b><small>'+esc(pack.schema_version)+' · SHA-256 '+esc(preflight.verified.digest.slice(0,16))+'…</small></div><span class="ag-pill">LOCAL CHECK</span></div>'+
    (preflight.verified.decisionQuestion?'<div class="ag-preflight-decision"><b>Decision question</b><p>'+esc(preflight.verified.decisionQuestion)+'</p></div>':'')+
    '<div class="ag-preflight-stats">'+tileHtml+'</div>'+
    '<p class="ag-preflight-note">Only accepted aggregate observations are mapped into the selected dataset. Source diagnostics are shown separately and do not import rejected or duplicate cell values. The package is not an approval, and this import does not create a report.</p>'+
    diagnosticPanel+
    (sample?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Platform</th><th>Entity</th><th>Metric</th><th>Value</th><th>Period</th></tr></thead><tbody>'+sample+'</tbody></table></div>':'')+
    issueHtml+
    (usable?'<label class="ag-preflight-confirm"><input type="checkbox" id="evidencePackReviewConfirmed"><span><b>I reviewed the handoff, its target dataset and the workspace-specific preflight. I am authorized to import these aggregate observations.</b><small>Imported permissions remain limited to workspace analysis. An analyst must separately review evidence and approve any client report.</small></span></label>':'<div class="ag-preflight-alert hold"><b>No importable observations</b><span>Choose a compatible target dataset or resolve the source data before importing.</span></div>')+
    '<div class="ag-form-actions"><span class="ag-help">No database write has occurred yet.</span><button class="ag-button ag-button-primary" id="evidencePackSubmitButton" type="submit" disabled>Verify the handoff first</button></div></div>';
}
async function previewEvidencePackSelection(form) {
  const panel=form.querySelector("#evidencePackPreflight");
  const button=form.querySelector("#evidencePackSubmitButton");
  const file=form.querySelector('input[type="file"][name="file"]')?.files?.[0];
  const datasetId=String(form.querySelector('select[name="dataset_id"]')?.value||"");
  const requestId=++evidencePackSequence;
  const context=captureWorkspaceContext();
  activeEvidencePackPreflight=null;
  if(button)button.disabled=true;
  if(!panel)return;
  if(!file){panel.hidden=true;panel.innerHTML="";return;}
  panel.hidden=false;
  panel.innerHTML='<div class="ag-preflight-loading">Reading and verifying the analyst handoff locally…</div>';
  try {
    if(!file.name.toLowerCase().endsWith(".json")&&file.type!=="application/json")throw new Error("Choose a SIL Evidence Review Pack .json file.");
    if(file.size>5*1024*1024)throw new Error("Analyst handoff files are limited to 5 MB.");
    const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
    if(!dataset)throw new Error("Choose a target dataset before reviewing the handoff.");
    if(dataset.org_id&&dataset.org_id!==context.orgId)throw new Error("The target dataset is outside the active organization.");
    if(dataset.workspace_id&&dataset.workspace_id!==context.workspaceId)throw new Error("The target dataset is outside the active workspace.");
    const originalJson=await file.text();
    const verified=await verifyEvidenceReviewPack(originalJson);
    const csvText=evidenceReviewPackToCsv(verified);
    const review=await prepareCsvImport(csvText,dataset,{
      metrics:state.metrics,
      organization:state.organization,
      workspace:state.workspace
    });
    const fileHash=await sha256(originalJson);
    if(requestId!==evidencePackSequence||!form.isConnected||
       form.querySelector('input[type="file"][name="file"]')?.files?.[0]!==file||
       String(form.querySelector('select[name="dataset_id"]')?.value||"")!==datasetId)return;
    assertWorkspaceContext(context);
    activeEvidencePackPreflight={
      file,datasetId,originalCsvText:originalJson,csvText,review,verified,
      fileHash,workspaceContext:context,fileFormat:"json",
      sourceHandoff:{
        schema_version:verified.pack.schema_version,
        integrity_sha256:verified.digest,
        generated_at:verified.pack.generated_at,
        decision_question:verified.decisionQuestion||null,
        source_observation_count:verified.observations.length,
        source_record_diagnostic_count:verified.recordDiagnostics.length,
        analyst_review_required:true,
        source_authenticity:"not_verified",
        legal_permission:"not_verified",
        permitted_use_note_is_authorization:false
      }
    };
    panel.innerHTML=renderEvidencePackPreflight(activeEvidencePackPreflight);
    updateEvidencePackReviewButton(form);
  } catch(error) {
    if(requestId!==evidencePackSequence||!form.isConnected)return;
    activeEvidencePackPreflight=null;
    panel.innerHTML='<div class="ag-preflight-alert hold"><b>Handoff could not be verified</b><span>'+esc(error.message||"Check the JSON file and try again.")+'</span></div><p class="ag-preflight-note">Nothing has been uploaded or imported. Select a valid, unchanged SIL handoff and review it again.</p>';
    if(button){button.disabled=true;button.textContent="Fix the handoff to continue";}
  }
}
async function importCSV(form,preflight) {
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||"");
  const file=fd.get("file");
  if(!file||!file.name) throw new Error("Choose a CSV or analyst handoff file.");
  if(file.size>5*1024*1024) throw new Error("Import files are limited to 5 MB.");
  const originalFileText=await file.text();
  const dataset=state.datasets.find(x=>x.dataset_id===datasetId);
  if(!dataset) throw new Error("Select a valid dataset.");
  await assertDatasetNotPendingDeletion(dataset,"import new observations into it",preflight?.workspaceContext||captureWorkspaceContext());
  const retentionDays=datasetRetentionDays(dataset);
  if(!retentionDays) throw new Error("Set a valid dataset retention period before importing. Existing datasets without a policy must be configured by a workspace administrator.");
  if(!preflight||preflight.file!==file||preflight.datasetId!==datasetId||preflight.originalCsvText!==originalFileText)throw new Error("The selected file or dataset changed after review. Please run the preflight again.");
  if(preflight.workspaceContext)assertWorkspaceContext(preflight.workspaceContext);
  const csvText=preflight.csvText;
  const {rawRows,prepared,errors,duplicateRowsInFile}=preflight.review;
  const importHash=preflight.fileHash||await sha256(csvText);
  const validRowsBeforeDatabaseCheck=prepared.length+duplicateRowsInFile;
  const importWorkspaceContext=preflight.workspaceContext||captureWorkspaceContext();
  const alreadyPresent=new Set();
  for(let i=0;i<prepared.length;i+=100){
    assertWorkspaceContext(importWorkspaceContext);
    const fingerprints=prepared.slice(i,i+100).map(record=>record.record_fingerprint);
    const existing=await query(neon.from("dataset_records").select("record_fingerprint,import_id")
      .eq("dataset_id",dataset.dataset_id).in("record_fingerprint",fingerprints));
    if(!existing.length)continue;
    const referencedImportIds=Array.from(new Set(existing.map(record=>String(record.import_id||"")).filter(Boolean)));
    const importStatuses=referencedImportIds.length
      ?await query(neon.from("dataset_imports").select("import_id,import_status")
        .eq("dataset_id",dataset.dataset_id).in("import_id",referencedImportIds))
      :[];
    const statusByImportId=new Map(importStatuses.map(item=>[String(item.import_id),String(item.import_status||"").toLowerCase()]));
    const incompleteExisting=existing.filter(record=>statusByImportId.get(String(record.import_id||""))!=="completed");
    if(incompleteExisting.length) {
      throw new Error("This dataset contains "+incompleteExisting.length+" existing row(s) tied to an incomplete or unlinked import. Those rows are excluded from reports. Create a clean dataset for a fresh import or request operator reconciliation; SIL will not silently treat failed-import rows as valid duplicates.");
    }
    for(const record of existing)alreadyPresent.add(record.record_fingerprint);
  }
  const alreadyImportedRows=alreadyPresent.size;
  const newRecords=prepared.filter(record=>!alreadyPresent.has(record.record_fingerprint));
  prepared.length=0; prepared.push(...newRecords);
  const duplicateRowsSkipped=duplicateRowsInFile+alreadyImportedRows;
  const importRow=await query(neon.from("dataset_imports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,
    client_id:dataset.client_id||null,dataset_id:dataset.dataset_id,created_by:state.user.id,
    file_name:file.name.slice(0,240),file_sha256:importHash,file_format:preflight.fileFormat||"csv",
    import_status:"queued",total_rows:rawRows.length,imported_rows:0,rejected_rows:errors.length,
    validation_report:{
      valid_rows:validRowsBeforeDatabaseCheck,
      new_rows:prepared.length,
      duplicate_rows_in_file:duplicateRowsInFile,
      duplicate_rows_already_in_dataset:alreadyImportedRows,
      duplicate_rows_skipped:duplicateRowsSkipped,
      rejected_rows:errors.length,
      preview_errors:errors.slice(0,20),
      raw_csv_not_stored:true,
      ...(preflight.sourceHandoff?{source_handoff:preflight.sourceHandoff}:{})
    }
  }).select("*").single());
  if(!prepared.length){
    assertWorkspaceContext(importWorkspaceContext);
    await query(neon.from("dataset_imports").update({
      import_status:"completed",
      completed_at:new Date().toISOString(),
      validation_report:{
        valid_rows:validRowsBeforeDatabaseCheck,
        new_rows:0,
        imported_rows:0,
        duplicate_rows_in_file:duplicateRowsInFile,
        duplicate_rows_already_in_dataset:alreadyImportedRows,
        duplicate_rows_skipped:duplicateRowsSkipped,
        rejected_rows:errors.length,
        preview_errors:errors.slice(0,20),
        raw_csv_not_stored:true,
        ...(preflight.sourceHandoff?{source_handoff:preflight.sourceHandoff}:{})
      }
    }).eq("import_id",importRow.import_id).select("import_id"));
    assertWorkspaceContext(importWorkspaceContext);
    await loadWorkspace();navTo("data");
    toast("Nothing new to import. "+duplicateRowsSkipped+" duplicate rows were skipped and "+errors.length+" invalid rows were rejected.");
    return;
  }
  let imported=0;
  let atomicCompletionCommitted=false;
  try {
    const persistedRetentionExpiresAt=String(importRow.retention_expires_at||"").trim();
    const persistedExpiryMillis=Date.parse(persistedRetentionExpiresAt);
    if(!persistedRetentionExpiresAt||!Number.isFinite(persistedExpiryMillis)||persistedExpiryMillis<=Date.now()) {
      throw new Error("The database did not return a valid future retention expiry. No observations were inserted.");
    }
    assertWorkspaceContext(importWorkspaceContext);
    const batch=applyRetentionExpiry(prepared,persistedRetentionExpiresAt)
      .map(record=>({...record,import_id:importRow.import_id}));
    const completion=await neon.rpc("complete_dataset_import",{
      p_import_id:importRow.import_id,
      p_records:batch
    });
    if(completion?.error)throw new Error(completion.error.message||"The database could not complete the atomic import.");
    imported=Number(completion?.data);
    if(!Number.isSafeInteger(imported)||imported!==prepared.length) {
      throw new Error("The database did not confirm the full atomic import count. Do not retry blindly; refresh the import history first.");
    }
    atomicCompletionCommitted=true;
    assertWorkspaceContext(importWorkspaceContext);
  } catch(error) {
    if(atomicCompletionCommitted) {
      throw new Error("The import was committed to its original workspace, but the active workspace changed before the screen refreshed. Reopen that workspace and verify the completed import in Data Studio.");
    }
    const failed=await neon.from("dataset_imports").update({
      import_status:"failed",imported_rows:0,rejected_rows:errors.length,
      validation_report:{
        reason:String(error.message||"Atomic import failed").slice(0,1000),
        imported_rows:0,
        duplicate_rows_skipped:duplicateRowsSkipped,
        rejected_rows:errors.length,
        atomic_import_rolled_back:true,
        ...(preflight.sourceHandoff?{source_handoff:preflight.sourceHandoff}:{})
      }
    }).eq("import_id",importRow.import_id);
    if(failed?.error) {
      throw new Error("Atomic import failed and its status could not be finalized. It remains excluded from report evidence; refresh import history before retrying. "+String(error.message||""));
    }
    throw new Error("Atomic import rolled back. No partial observation batch was committed. "+String(error.message||""));
  }
  assertWorkspaceContext(importWorkspaceContext);
  await loadWorkspace(); navTo("data");
  toast("Imported "+imported+" new records. "+duplicateRowsSkipped+" duplicates skipped; "+errors.length+" invalid rows rejected. Analyst review is still required before any client report.");
}
function downloadTemplate() {
  const header="platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,sample_size,data_scope,source_reference";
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
  const a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
}
async function saveDatasetRetentionPolicy(form) {
  const context=captureWorkspaceContext();
  assertWorkspaceContext(context);
  if(state.currentMemberRole!=="workspace_admin") {
    throw new Error("Only a verified workspace administrator can change dataset retention.");
  }
  const fd=new FormData(form);
  const datasetId=String(fd.get("dataset_id")||"");
  const days=validateRetentionDays(fd.get("retention_days"));
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset) throw new Error("Dataset not found in the active workspace.");
  const policy=buildDatasetRetentionPolicy({
    retentionDays:days,
    configuredAt:new Date().toISOString(),
    configuredBy:state.user.email||state.user.id
  });
  const methodology={...(dataset.methodology||{}),retention_policy:policy};
  assertWorkspaceContext(context);
  await query(neon.from("datasets").update({methodology})
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
    .eq("dataset_id",datasetId).select("dataset_id").single());
  assertWorkspaceContext(context);
  await loadWorkspace();navTo("data");
  toast("Retention policy saved for future imports. Existing observations were not changed.");
}

async function refreshDatasetDeletionRequest(dataset,context=captureWorkspaceContext()) {
  if(!dataset?.dataset_id) throw new Error("A saved dataset is required.");
  if(!context.orgId||!context.workspaceId||!context.userId) throw new Error("A signed-in workspace is required.");
  assertWorkspaceContext(context);
  const events=await query(neon.from("audit_events")
    .select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject")
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
    .eq("target_type","dataset").eq("target_id",dataset.dataset_id)
    .in("action",["data.deletion.requested","data.deletion.cancelled","data.deletion.completed","data.deletion.rejected"])
    .order("occurred_at",{ascending:false}).limit(20));
  assertWorkspaceContext(context);
  state.lifecycleEvents=[
    ...state.lifecycleEvents.filter(event=>String(event.target_id)!==String(dataset.dataset_id)),
    ...events
  ].sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  return latestDatasetDeletionRequest(events,dataset.dataset_id);
}

async function assertDatasetNotPendingDeletion(dataset,operation="work with this dataset",context=captureWorkspaceContext()) {
  const latest=await refreshDatasetDeletionRequest(dataset,context);
  if(latest.status==="pending_operator_review") {
    throw new Error("This dataset has a pending deletion request. Cancel the request or wait for operator review before you "+operation+".");
  }
}

async function requestDatasetDeletion(datasetId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId) throw new Error("A signed-in workspace is required.");
  if(state.currentMemberRole!=="workspace_admin") {
    throw new Error("Only a verified workspace administrator can request dataset deletion.");
  }
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset) throw new Error("Dataset not found in the active workspace.");
  const latest=await refreshDatasetDeletionRequest(dataset,context);
  if(latest.status==="pending_operator_review") {
    throw new Error("A deletion request for this dataset is already awaiting operator review.");
  }
  const confirmed=window.confirm(
    "Request deletion of dataset '"+dataset.name+"'? This records a request for manual operator review. It will NOT delete the dataset, reports, audit history or backups."
  );
  if(!confirmed) return;
  const metadata=buildDatasetDeletionRequestMetadata({dataset,requestedAt:new Date().toISOString()});
  assertWorkspaceContext(context);
  const event=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"data.deletion.requested",target_type:"dataset",target_id:datasetId,metadata
  }).select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject").single());
  assertWorkspaceContext(context);
  state.lifecycleEvents.unshift(event);
  if(state.tab==="data") $("workspaceContent").innerHTML=renderDataStudio();
  toast("Deletion request recorded. The dataset remains stored until an authorized operator completes and verifies the manual process.");
}

async function cancelDatasetDeletionRequest(datasetId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId) throw new Error("A signed-in workspace is required.");
  if(state.currentMemberRole!=="workspace_admin") {
    throw new Error("Only a verified workspace administrator can cancel a dataset deletion request.");
  }
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset) throw new Error("Dataset not found in the active workspace.");
  const latest=await refreshDatasetDeletionRequest(dataset,context);
  if(latest.status!=="pending_operator_review"||!latest.event?.audit_event_id) {
    throw new Error("There is no pending deletion request to cancel.");
  }
  if(!window.confirm("Cancel the pending deletion request for '"+dataset.name+"'? This records a cancellation only; it cannot restore data already deleted by an operator.")) return;
  const metadata=buildDatasetDeletionCancellationMetadata({
    dataset,priorRequestEventId:latest.event.audit_event_id,cancelledAt:new Date().toISOString()
  });
  assertWorkspaceContext(context);
  const event=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"data.deletion.cancelled",target_type:"dataset",target_id:datasetId,metadata
  }).select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject").single());
  assertWorkspaceContext(context);
  state.lifecycleEvents.unshift(event);
  if(state.tab==="data") $("workspaceContent").innerHTML=renderDataStudio();
  toast("Deletion request cancellation recorded. No data restore or purge action was performed.");
}

async function exportDataset(datasetId) {
  const dataset=state.datasets.find(item=>item.dataset_id===datasetId);
  if(!dataset)throw new Error("Dataset not found in the active workspace.");
    const context=captureWorkspaceContext();
  assertWorkspaceContext(context);
  const pageOptions={pageSize:500,maxRecords:50000};
  const rows=await loadAllDatasetRows({
    ...pageOptions,
    fetchPage:async(offset,size)=>{
      assertWorkspaceContext(context);
      const page=await query(neon.from("dataset_records")
        .select(DATASET_EXPORT_FIELDS.join(","))
        .eq("org_id",context.orgId)
        .eq("workspace_id",context.workspaceId)
        .eq("dataset_id",datasetId)
        .order("record_id",{ascending:true})
        .range(offset,offset+size-1));
      assertWorkspaceContext(context);
      return page;
    }
  });
  const importBatches=await loadAllDatasetRows({
    pageSize:200,maxRecords:50000,
    fetchPage:async(offset,size)=>{
      assertWorkspaceContext(context);
      const page=await query(neon.from("dataset_imports")
        .select("import_id,file_name,file_sha256,file_format,import_status,total_rows,imported_rows,rejected_rows,retention_expires_at,created_at,completed_at")
        .eq("org_id",context.orgId)
        .eq("workspace_id",context.workspaceId)
        .eq("dataset_id",datasetId)
        .order("import_id",{ascending:true})
        .range(offset,offset+size-1));
      assertWorkspaceContext(context);
      return page;
    }
  });
  const sourceIds=Array.from(new Set(rows.map(row=>row.source_connection_id).filter(Boolean)));
  const sourceConnections=sourceIds.length?await loadAllDatasetRows({
    pageSize:200,maxRecords:50000,
    fetchPage:async(offset,size)=>{
      assertWorkspaceContext(context);
      const page=await query(neon.from("source_connections")
        .select("source_connection_id,platform,connector_key,source_mode,connection_status,permission_status,permitted_uses,permission_reviewed_at,retention_days,created_at")
        .eq("org_id",context.orgId)
        .eq("workspace_id",context.workspaceId)
        .in("source_connection_id",sourceIds)
        .order("source_connection_id",{ascending:true})
        .range(offset,offset+size-1));
      assertWorkspaceContext(context);
      return page;
    }
  }):[];
  const metricKeys=new Set(rows.map(row=>row.metric_key).filter(Boolean));
  const metricDefinitions=state.metrics.filter(metric=>metricKeys.has(metric.metric_key));
  const client=state.clients.find(item=>item.client_id===dataset.client_id)||null;
  const portable=await buildDatasetExportPackage({
    organization:state.organization,
    workspace:state.workspace,
    dataset,
    client,
    rows,
    importBatches,
    sourceConnections,
    metricDefinitions,
    exportedAt:new Date().toISOString()
  });
  assertWorkspaceContext(context);
  const baseName=slugify(dataset.name||"dataset");
  const csv=buildDatasetExportCsv(rows);
  downloadFile(baseName+"-complete.csv",csv,"text/csv;charset=utf-8");
  downloadFile(baseName+".sil-dataset.json",JSON.stringify(portable),"application/json;charset=utf-8");
  toast("Complete export ready: "+rows.length.toLocaleString("en-IN")+" records, "+importBatches.length+" import batch(es), and a checksummed JSON archive. Verify it offline at /verify.html.");
}

async function fetchReportRows(datasetId,cap=10000,reportConfig=null) {
  const fields="record_id,record_fingerprint,import_id,source_connection_id,platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,collected_at,sample_size,data_scope,collection_method,coverage_note,quality_score,quality_flags,rights_status,permitted_uses,license_reference,source_reference,raw_content_retained,expires_at,created_at";
  const periodStart=String(reportConfig?.report_period_start||"").trim();
  const periodEnd=String(reportConfig?.report_period_end||"").trim();
  const period=periodStart||periodEnd?validateReportPeriod(periodStart,periodEnd):null;
  const importBatches=[];
  const importPageSize=500;
  let importRegistryTruncated=false;
  for(let offset=0;offset<5000;offset+=importPageSize){
    const batch=await query(neon.from("dataset_imports").select("import_id,import_status")
      .eq("dataset_id",datasetId)
      .order("created_at",{ascending:true})
      .order("import_id",{ascending:true})
      .range(offset,Math.min(offset+importPageSize,5000)-1));
    importBatches.push(...batch);
    if(batch.length<importPageSize)break;
    if(offset+importPageSize>=5000)importRegistryTruncated=true;
  }

  const rawRows=[];
  const pageSize=500;
  const reportReadAt=new Date().toISOString();
  let rawRowsTruncated=false;
  for(let offset=0;offset<cap;offset+=pageSize){
    let request=neon.from("dataset_records").select(fields)
      .eq("dataset_id",datasetId);
    if(period){
      // Include only observations whose complete measurement period is inside
      // the selected report window; boundary-spanning periods are not prorated.
      request=request.gte("period_start",period.start).lte("period_end",period.end);
    }
    const requestedRows=Math.min(pageSize,cap-offset);
    const page=await query(request
      .order("period_start",{ascending:false})
      .order("observed_at",{ascending:false})
      .range(offset,offset+requestedRows-1));
    rawRows.push(...page);
    if(page.length<requestedRows)break;
    if(offset+requestedRows>=cap)rawRowsTruncated=true;
  }

  const importGate=excludeUncompletedImportObservations(rawRows,importBatches);
  const activeRows=excludeExpiredObservations(importGate.rows,reportReadAt);
  const importRegistryManifest=importBatches.map(batch=>({
    import_id:String(batch.import_id||""),
    import_status:String(batch.import_status||"").toLowerCase()
  })).sort((a,b)=>a.import_id.localeCompare(b.import_id));
  const importDiagnostics={
    total_import_batches:importBatches.length,
    completed_import_batches:importGate.completedImportBatches,
    failed_import_batches:importGate.failedImportBatches,
    pending_import_batches:importGate.pendingImportBatches,
    unknown_import_batches:importGate.unknownImportBatches,
    uncompleted_import_rows_excluded:importGate.excludedRows,
    orphan_records_excluded:importGate.orphanRecordsExcluded,
    excluded_rows_by_status:importGate.excludedRowsByStatus,
    import_registry_sha256:await sha256(JSON.stringify(importRegistryManifest)),
    registry_truncated:importRegistryTruncated
  };
  const importGateUnresolved=importDiagnostics.pending_import_batches>0
    ||importDiagnostics.unknown_import_batches>0
    ||importDiagnostics.orphan_records_excluded>0
    ||importDiagnostics.registry_truncated;
  return {
    rows:activeRows.rows,
    truncated:rawRowsTruncated||importGateUnresolved,
    expiredRowsExcluded:activeRows.expiredRowsExcluded,
    reportReadAt,
    importDiagnostics,
    importBatches
  };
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
async function buildEvidencePassport(report,dataset,client,rows,truncated,expiredRowsExcluded=0,importDiagnostics={}) {
  const generatedAt=new Date().toISOString();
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
    record_created_at:r.created_at||null
  })).sort((a,b)=>String(a.record_fingerprint||a.record_id||"").localeCompare(String(b.record_fingerprint||b.record_id||"")));
  const manifestSha256=await sha256(JSON.stringify(recordManifest));
  const referencedImportIds=uniqueValues(rows.map(r=>r.import_id));
  const imports=referencedImportIds.length?await query(neon.from("dataset_imports")
    .select("import_id,file_name,file_sha256,file_format,import_status,total_rows,imported_rows,rejected_rows,validation_report,retention_expires_at,created_at,completed_at")
    .eq("dataset_id",dataset.dataset_id).in("import_id",referencedImportIds)
    .order("created_at",{ascending:false}).limit(100)):[];
  const referencedConnectionIds=new Set(rows.map(r=>r.source_connection_id).filter(Boolean));
  const sourceConnections=(state.sources||[]).filter(s=>referencedConnectionIds.has(s.source_connection_id)).map(s=>({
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
  return {
    passport_schema:"social-intelligence-lab/evidence-passport/v1",
    passport_id:"SIL-EP-"+manifestId.toUpperCase(),generated_at:generatedAt,
    product:{name:"Social Intelligence Lab",artifact_type:"customer_report_evidence_passport",product_release:"agency_workspace_beta"},
    organization:{organization_id:state.organization?.org_id||null,name:state.organization?.name||null},
    workspace:{workspace_id:state.workspace?.workspace_id||null,name:state.workspace?.name||null,timezone:state.workspace?.timezone||null},
    client:client?{client_id:client.client_id||null,name:client.name||null,website:client.website||null,industry:client.industry||null,market_region:client.market_region||null}:null,
    report:{report_id:report.report_id||null,name:report.report_name||null,type:report.report_type||null,status:report.report_status||null,configuration:report.report_config||{}},
    dataset:{dataset_id:dataset.dataset_id,name:dataset.name,description:dataset.description||null,kind:dataset.dataset_kind||null,status:dataset.status||null,access_scope:dataset.access_scope||null,license_reference:dataset.license_reference||null,methodology:dataset.methodology||{},created_at:dataset.created_at||null,updated_at:dataset.updated_at||null},
    retention:{
      policy_schema:dataset.methodology?.retention_policy?.schema||null,
      retention_days:datasetRetentionDays(dataset),
      expiry_scope:dataset.methodology?.retention_policy?.effective_scope||"not_configured",
      expired_observations_excluded_from_this_report:Number(expiredRowsExcluded)||0,
      automatic_purge_enabled:false
    },
    import_diagnostics:{
      total_import_batches:Number(importDiagnostics.total_import_batches)||0,
      completed_import_batches:Number(importDiagnostics.completed_import_batches)||0,
      failed_import_batches:Number(importDiagnostics.failed_import_batches)||0,
      pending_import_batches:Number(importDiagnostics.pending_import_batches)||0,
      unknown_import_batches:Number(importDiagnostics.unknown_import_batches)||0,
      uncompleted_import_rows_excluded:Number(importDiagnostics.uncompleted_import_rows_excluded)||0,
      orphan_records_excluded:Number(importDiagnostics.orphan_records_excluded)||0,
      excluded_rows_by_status:importDiagnostics.excluded_rows_by_status||{},
      import_registry_sha256:String(importDiagnostics.import_registry_sha256||""),
      registry_truncated:importDiagnostics.registry_truncated===true
    },
    reporting_period:{
      start:report.report_config?.report_period_start||periods[0]||null,
      end:report.report_config?.report_period_end||periods[periods.length-1]||null,
      requested_start:report.report_config?.report_period_start||null,
      requested_end:report.report_config?.report_period_end||null,
      observed_start:periods[0]||null,
      observed_end:periods[periods.length-1]||null,
      selection_rule:"Only observations whose complete measurement period is within the requested reporting window are included; boundary-spanning observations are excluded.",
      distinct_periods:uniqueValues(rows.map(r=>String(r.period_start||"")+" / "+String(r.period_end||""))).length
    },
    coverage:{
      ...passportCoverage(rows),truncated_at_product_limit:truncated,
      completeness_statement:truncated?"At least the listed records were included; the dataset contains more than the report retrieval cap.":"All records returned by the dataset query were included.",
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
      {step:"Report-window selection",detail:"Only observations whose complete period_start and period_end fall inside the requested report window are included. Boundary-spanning rows are excluded rather than prorated."},
      {step:"Monthly view",detail:"Monthly groupings use period_start month and preserve entity, platform, metric, unit, scope and method. At most 250 grouped month rows are displayed."},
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
      ...(Number(expiredRowsExcluded)>0?[Number(expiredRowsExcluded)+" expired observation(s) were excluded from this report's evidence snapshot. Those rows remain stored pending separate operator review; automatic deletion is not enabled."]:[]),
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
  const values=[
    ["Passport ID",passport.passport_id],
    ["Report version",passport.report_version?.version_number??"History not saved"],
    ["Dataset ID",passport.dataset.dataset_id],
    ["Included records",c.records],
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
    ["Digital signature",v.digitally_signed?"Signed":"Not signed"]
  ];
  const table=values.map(([k,val])=>"<tr><td>"+h(k)+"</td><td>"+h(val)+"</td></tr>").join("");
  const limits=passport.limitations.map(x=>"<li>"+h(x)+"</li>").join("");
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
  return '<section class="section passport"><h2>Evidence Passport</h2><p>A machine-readable record of the dataset, import batches, normalized observations, metric definitions, transformations, coverage and verification boundaries associated with this report.</p><div class="passport-banner"><b>Integrity check available · Source authenticity not certified.</b><br>The SHA-256 digest covers the included normalized record manifest only. This passport is not digitally signed by Social Intelligence Lab.</div><div class="table-wrap"><table><tbody>'+table+'</tbody></table></div>'+importHtml+connectionHtml+metricHtml+'<h3>What was and was not verified</h3><ul><li>Included records and manifest digest were generated from the selected customer dataset.</li><li>Source platform authenticity: not independently verified.</li><li>Data rights and license claims: not independently verified.</li><li>Sample representativeness: not assessed.</li><li>Cross-platform equivalence: not established.</li></ul><h3>Interpretation limits</h3><ul>'+limits+'</ul><div class="passport-actions"><button id="downloadEvidencePassport" type="button">Download machine-readable Evidence Passport (.json)</button> <a href="/verify.html" target="_blank" rel="noopener noreferrer">Verify this passport ↗</a></div></section><script type="application/json" id="sil-evidence-passport">'+json+'</script><script>(function(){var b=document.getElementById("downloadEvidencePassport"),n=document.getElementById("sil-evidence-passport");if(!b||!n)return;b.addEventListener("click",function(){var blob=new Blob([JSON.stringify(JSON.parse(n.textContent),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="social-intelligence-evidence-passport.json";document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);});})();</script>';
}
function reportNumber(n) {
  return Number(n).toLocaleString("en-IN",{maximumFractionDigits:4});
}
function reportHtmlEscape(value) {
  return String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}
function buildReportHtml(report,dataset,client,rows,truncated,passport,competitorComparisons=[],expiredRowsExcluded=0,importDiagnostics={}) {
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
    const entityType=r.entity_type||"other";
    const entityKey=r.entity_key||r.entity_name||"unknown";
    const entityName=r.entity_name||r.entity_key||"Unknown entity";
    const mk=[r.platform,r.metric_key,r.metric_unit,r.data_scope,r.collection_method,entityType,entityKey,month].join("¦");
    if(!months.has(mk))months.set(mk,{platform:r.platform,metric:r.metric_key,unit:r.metric_unit,scope:r.data_scope,method:r.collection_method,entityType,entityKey,entityName,month,count:0,sum:0});
    const m=months.get(mk);m.count++;m.sum+=v;
  }
  const metricNames=new Map(state.metrics.map(m=>[m.metric_key,m.display_name]));
  const groupRows=Array.from(groups.values()).sort((a,b)=>a.platform.localeCompare(b.platform)||a.metric.localeCompare(b.metric)||a.scope.localeCompare(b.scope));
  const groupIndexes=new Map(groupRows.map((g,index)=>[[g.platform,g.metric,g.unit,g.scope,g.method].join("¦"),index]));
  const monthRows=Array.from(months.values()).sort((a,b)=>b.month.localeCompare(a.month)||a.platform.localeCompare(b.platform)||a.metric.localeCompare(b.metric)).slice(0,250);
  const h=reportHtmlEscape;
  const insights=buildReportInsights({
    rows,monthBuckets:Array.from(months.values()),metricDefinitions:state.metrics,truncated,
    expectedPeriodStart:report.report_config?.report_period_start||"",
    expectedPeriodEnd:report.report_config?.report_period_end||""
  });
  const expiryReviewHtml=expiredRowsExcluded>0
    ? '<div class="review-warning review"><b>Expired observations excluded</b><span>'+Number(expiredRowsExcluded).toLocaleString("en-IN")+' observation(s) were excluded because their recorded retention deadline had passed. They remain stored and require separate operator review; no automatic purge has run.</span></div>'
    : "";
  const failedImportRows=Number(importDiagnostics.uncompleted_import_rows_excluded||0);
  const failedImportBatches=Number(importDiagnostics.failed_import_batches||0);
  const importReviewHtml=failedImportRows>0||failedImportBatches>0
    ? '<div class="review-warning review"><b>Incomplete import evidence excluded</b><span>'+failedImportRows.toLocaleString("en-IN")+' observation(s) from '+failedImportBatches.toLocaleString("en-IN")+' failed import batch(es) were excluded. Only records linked to completed import batches are used for findings and comparisons.</span></div>'
    : "";
  const coverageHtml=insights.fields.map(item=>{
    const width=item.percent===null?0:item.percent;
    const label=item.percent===null?"No rows":item.percent+"%";
    return '<div class="coverage-row"><div class="coverage-copy"><b>'+h(item.label)+'</b><small>'+h(item.note)+'</small></div><div class="coverage-value"><strong>'+item.present.toLocaleString("en-IN")+' / '+insights.total.toLocaleString("en-IN")+'</strong><div class="coverage-meter"><span style="width:'+width+'%"></span></div><small>'+label+'</small></div></div>';
  }).join("");
  const warningsHtml=insights.warnings.map(item=>'<div class="review-warning '+h(item.severity)+'"><b>'+h(item.title)+'</b><span>'+h(item.detail)+'</span></div>').join("");
  const competitorNames=Array.isArray(report.report_config?.competitor_names)?report.report_config.competitor_names:[];
  const reportComparability=buildComparabilityMatrix({
    rows,primaryEntityName:report.report_config?.primary_entity||client?.name||"",
    competitors:competitorNames,metricDefinitions:state.metrics,
    requestedPeriod:{start:report.report_config?.report_period_start||"",end:report.report_config?.report_period_end||""}
  });
  const comparabilityReportHtml=renderComparabilityMatrixHtml(reportComparability,h,true);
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
    const sparkline='<div class="movement-sparkline" role="img" aria-label="Monthly means for '+h(item.entityName)+' on '+h(item.platform)+' from '+h(item.firstMonth)+' to '+h(item.latestMonth)+'">'+bars+'</div>';
    return '<tr><td><b>'+h(metricNames.get(item.metricKey)||item.metricKey)+'</b><small>'+h(item.entityName)+' / '+h(item.platform)+' / '+h(item.scope)+'</small></td><td>'+h(item.firstMonth)+' to '+h(item.latestMonth)+'</td><td>'+sparkline+'</td><td>'+reportNumber(item.startMean)+' '+h(item.unit)+' to '+reportNumber(item.latestMean)+' '+h(item.unit)+'</td><td><b>'+h(delta)+'</b><small>'+h(change)+' relative change</small></td><td>'+item.startCount+' to '+item.latestCount+'</td></tr>';
  }).join("");
  const evidenceReviewHtml='<section class="section evidence-review"><div class="brief-intro"><div><div class="eyebrow">QUALITY CONTROL / REPORT INTERPRETATION</div><h2>Evidence review</h2><p>Start here before interpreting or sharing this report. These checks describe the metadata supplied with the observations; they do not certify source truth.</p></div><div class="brief-stamp"><b>Customer-supplied data</b><span>Source authenticity not independently verified</span></div></div>'+expiryReviewHtml+importReviewHtml+'<div class="brief-columns"><div class="brief-panel"><h3>Evidence metadata coverage</h3><p>Presence checks across the '+insights.total.toLocaleString("en-IN")+' included observation records.</p><div class="coverage-list">'+coverageHtml+'</div></div><div class="brief-panel"><h3>Review before sharing</h3><div class="review-list">'+warningsHtml+'</div><p class="brief-footnote">A complete metadata record can still contain inaccurate or unrepresentative data. Confirm source rights and client-sharing permission independently.</p></div></div><div class="brief-panel plan-panel"><h3>Recommended review actions</h3><p>These are investigation steps tied to metadata gaps and observed group movement, not automated strategy recommendations.</p><div class="plan-list">'+(actionPlanHtml||'<div class="plan-item"><b>No immediate action triggered</b><small>Continue independent source, rights and representativeness checks.</small></div>')+'</div></div><div class="brief-panel movement-panel"><h3>Observed movement within comparable groups</h3><p>Earliest and latest available monthly means are compared only within the same platform, metric, unit, data scope and collection method. Change is descriptive, not a performance verdict.</p><div class="table-wrap"><table><thead><tr><th>Metric group</th><th>Periods</th><th>Monthly shape</th><th>Observed mean</th><th>Difference</th><th>Rows in first to last month</th></tr></thead><tbody>'+(movementRows||'<tr><td colspan="6">No metric group has two or more distinct monthly observations. A single period is not treated as a trend.</td></tr>')+'</tbody></table></div></div></section>';
  const aggregateHtml=groupRows.map((g,index)=>'<tr><td>'+h(g.platform)+'</td><td>'+h(metricNames.get(g.metric)||g.metric)+'</td><td>'+h(g.scope)+'</td><td>'+h(g.method)+'</td><td>'+g.count.toLocaleString("en-IN")+'</td><td>'+reportNumber(g.sum/g.count)+' '+h(g.unit)+'</td><td>'+reportNumber(g.min)+'–'+reportNumber(g.max)+' '+h(g.unit)+'</td><td>'+g.entities.size.toLocaleString("en-IN")+'</td><td><button class="trace-action" type="button" data-trace-group="'+index+'">Trace '+g.count+' rows ↓</button></td></tr>').join("");
  const monthlyHtml=monthRows.map(m=>'<tr><td>'+h(m.month)+'</td><td>'+h(m.entityName||m.entityKey||"Unknown entity")+'</td><td>'+h(m.platform)+'</td><td>'+h(metricNames.get(m.metric)||m.metric)+'</td><td>'+h(m.unit)+'</td><td>'+h(m.scope)+'</td><td>'+h(m.method)+'</td><td>'+m.count+'</td><td>'+reportNumber(m.sum/m.count)+'</td></tr>').join("");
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
  const requestedPeriodStart=String(report.report_config?.report_period_start||"");
  const requestedPeriodEnd=String(report.report_config?.report_period_end||"");
  const requestedPeriodDisplayStart=requestedPeriodStart||"Not specified";
  const requestedPeriodDisplayEnd=requestedPeriodEnd||"Not specified";
  const observedPeriodStart=minDate||"—";
  const observedPeriodEnd=maxDate||"—";
  const evidencePassportSection=buildEvidencePassportSection(passport);
  const reportFeedbackLink = report.report_id && passport.report_version?.version_number !== undefined
    ? '<p class="section note">Have feedback on this report? <a rel="noopener" href="https://sil-agency-ui-preview.vercel.app/feedback.html?type=report_feedback&report='
      + encodeURIComponent(String(report.report_id)) + '&version=' + encodeURIComponent(String(passport.report_version.version_number))
      + '">Share private feedback for this report version</a>. Useful, partly useful and not useful responses are all welcome.</p>'
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(report.report_name)} · Social Intelligence Lab</title>
<style>
:root{font-family:Inter,Arial,sans-serif;color:#17212b;background:#f5f7f8}*{box-sizing:border-box}body{margin:0;padding:36px;line-height:1.5}.page{max-width:1200px;margin:auto;background:#fff;padding:42px;border:1px solid #e0e7e9;border-radius:18px}.top{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #17212b;padding-bottom:22px}.eyebrow{font-size:11px;letter-spacing:.15em;text-transform:uppercase;color:#52706b;font-weight:800}.brand{font-size:12px;font-weight:800;letter-spacing:.12em}.top small,.muted{color:#62717a}.top h1{font-size:34px;line-height:1.15;margin:12px 0 8px}.meta{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:24px 0}.stat{padding:16px;background:#f1f5f4;border:1px solid #e0e8e5;border-radius:12px}.stat small{display:block;color:#60716d;font-size:10px;letter-spacing:.1em;text-transform:uppercase}.stat b{display:block;font-size:23px;margin-top:6px}.evidence-review{padding:24px;border:1px solid #dce6df;border-radius:18px;background:#f8faf7}.brief-intro{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-bottom:18px}.brief-intro h2{font-size:24px;margin:7px 0}.brief-intro p{max-width:680px}.brief-stamp{min-width:190px;padding:13px 15px;border:1px solid #d9e5da;border-radius:10px;background:#fff}.brief-stamp b,.brief-stamp span{display:block}.brief-stamp b{font-size:11px;color:#315e4b}.brief-stamp span{font-size:10px;color:#69777a;margin-top:4px}.brief-columns{display:grid;grid-template-columns:1.15fr .85fr;gap:14px}.brief-panel{min-width:0;padding:17px;border:1px solid #e0e8e2;border-radius:12px;background:#fff}.brief-panel h3{font-size:14px;margin:0 0 5px}.brief-panel>p{margin:0 0 12px}.coverage-list{display:grid;gap:12px}.coverage-row{display:grid;grid-template-columns:1fr minmax(110px,150px);gap:12px;align-items:center}.coverage-copy b,.coverage-copy small,.coverage-value strong,.coverage-value small{display:block}.coverage-copy b{font-size:11px}.coverage-copy small,.coverage-value small{font-size:9px;color:#738078;margin-top:2px}.coverage-value{text-align:right}.coverage-value strong{font-size:10px}.coverage-meter{height:5px;background:#edf1ed;border-radius:99px;overflow:hidden;margin-top:5px}.coverage-meter span{display:block;height:100%;background:#668b70;border-radius:99px}.review-list{display:grid;gap:8px}.review-warning{padding:10px 11px;border:1px solid #e6e9e6;border-left:3px solid #82928a;border-radius:8px;background:#fbfcfa}.review-warning b,.review-warning span{display:block}.review-warning b{font-size:10px;margin-bottom:3px}.review-warning span{font-size:10px;color:#68756f}.review-warning.hold{border-left-color:#bd8051;background:#fffaf5}.review-warning.review{border-left-color:#9a9861;background:#fffdf4}.review-warning.context{border-left-color:#7892a1;background:#f8fbfc}.review-warning.note{border-left-color:#668b70;background:#f8fbf8}.brief-footnote{font-size:10px!important;color:#748078!important;margin:12px 0 0!important}.movement-panel{margin-top:14px}.movement-panel td small{display:block;color:#6d7973;margin-top:3px;font-size:9px}.movement-panel td b{font-size:11px}.movement-sparkline{height:38px;min-width:92px;display:flex;align-items:flex-end;gap:3px}.movement-sparkline span{display:block;flex:1;min-width:3px;background:#668b70;border-radius:3px 3px 0 0}.plan-list{display:grid;gap:8px}.plan-item{padding:10px 12px;border:1px solid #e0e8e2;border-left:3px solid #7892a1;border-radius:8px;background:#fff}.plan-item.blocker{border-left-color:#bd8051}.plan-item.review{border-left-color:#9a9861}.plan-item.investigate{border-left-color:#668b70}.plan-item b,.plan-item small{display:block}.plan-item b{font-size:10px}.plan-item small,.plan-item p{font-size:10px;color:#68756f;margin:4px 0 0}.plan-item p{line-height:1.45}@media print{.evidence-review{background:#fff;border-color:#cbd5ce;padding:16px}.brief-panel{break-inside:avoid}.review-warning{break-inside:avoid}}@media(max-width:720px){.brief-intro{flex-direction:column}.brief-stamp{width:100%}.brief-columns{grid-template-columns:1fr}.coverage-row{grid-template-columns:1fr 110px}.evidence-review{padding:16px}.movement-panel .table-wrap{overflow:visible}.movement-panel table{font-size:9px}}.section{margin:30px 0}.section h2{font-size:17px;margin:0 0 12px}.section p,.note{font-size:12px;color:#52616a}.table-wrap{overflow:auto;border:1px solid #e3e9eb;border-radius:10px}table{border-collapse:collapse;width:100%;font-size:11px}th{text-align:left;background:#eef2f2;color:#43525a;font-size:9px;letter-spacing:.08em;text-transform:uppercase}th,td{padding:9px 10px;border-bottom:1px solid #e7edef;vertical-align:top}tr:last-child td{border-bottom:0}.quality{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.quality>div{padding:15px;border:1px solid #e1e8e9;border-radius:10px}.quality ul{margin:8px 0 0;padding-left:18px;font-size:11px}.callout{padding:15px;background:#fff8e9;border:1px solid #ead9af;border-radius:10px;font-size:12px;color:#5d4c27}.trace-action{background:#edf5ef;border:1px solid #c7d9ca;color:#244a35;border-radius:7px;padding:7px 10px;font-size:10px;font-weight:800;cursor:pointer;white-space:nowrap}.trace-control{margin:0 0 12px}.trace-action:hover{background:#dcebe0}.passport{border:1px solid #cfded1;background:#f7faf6;padding:18px;border-radius:12px}
.comparability-matrix{margin:16px 0;padding:16px;border:1px solid #dce6df;border-radius:14px;background:#f8faf7}
.comparability-heading{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:8px}
.comparability-heading h2{font-size:16px;margin:0}
.comparability-heading>span{font-size:10px;color:#62716a}
.comparability-muted,.comparability-disclaimer{font-size:10px;line-height:1.55;color:#64736a}
.comparability-pair{margin-top:12px;padding:12px;border:1px solid #e0e8e2;border-radius:10px;background:#fff}
.comparability-pair-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:10px}
.comparability-pair-head b,.comparability-pair-head small{display:block}
.comparability-pair-head b{font-size:11px}
.comparability-pair-head small{font-size:9px;color:#69777a;margin-top:3px}
.comparability-state{display:inline-block;padding:4px 7px;border:1px solid #dce4dd;border-radius:20px;font-size:8px;font-weight:800;text-transform:uppercase}
.comparability-state.state-match{color:#286044;background:#eef7f0}
.comparability-state.state-partial,.comparability-state.state-mismatch{color:#775d22;background:#fff8e9}
.comparability-state.state-blocked,.comparability-state.state-missing,.comparability-state.state-not_assessed{color:#8c4e35;background:#fff3ed}
.comparability-pair table{font-size:9px}
.comparability-pair td:first-child{min-width:125px}
.comparability-pair td small{display:block;margin-top:3px;color:#738078;font-size:8px}
.comparability-matched{margin-top:10px}
.comparability-matched h5{margin:0;padding:8px 10px 0;font-size:9px}
.comparability-reasons{margin-top:8px;font-size:8px;color:#69777a}
.comparability-reasons code{display:inline-block;margin:3px;padding:2px 4px;background:#f2f4f1}
.comparability-next{margin:9px 0 0;padding:9px 10px;border-left:3px solid #809b83;background:#f7faf6;font-size:9px}
.comparability-disclaimer{margin:10px 0 0;padding-top:8px;border-top:1px solid #dce6df}
@media(max-width:720px){.comparability-matrix{padding:12px}.comparability-pair-head{flex-direction:column}}.passport h3{font-size:13px;margin:18px 0 6px}.passport ul{font-size:11px;color:#52616a;padding-left:18px}.passport-banner{background:#eef5ed;border:1px solid #d7e4d6;border-radius:8px;padding:12px;margin:12px 0;font-size:11px;color:#425e48}.passport-actions button{background:#244a35;color:#fff;border:0;border-radius:7px;padding:11px 15px;font-weight:750;cursor:pointer;margin-top:9px}.actions{display:flex;justify-content:flex-end;margin-bottom:18px}.actions button{background:#17212b;color:white;border:0;border-radius:8px;padding:11px 16px;font-weight:700;cursor:pointer}@media print{body{padding:0;background:#fff}.page{border:0;border-radius:0;padding:0;max-width:none}.actions,.passport-actions,.trace-control,.trace-action{display:none}.section{break-inside:avoid}.table-wrap{overflow:visible}table{font-size:8px}th,td{padding:5px}.detail{break-before:page}}@media(max-width:720px){body{padding:10px}.page{padding:18px}.top{flex-direction:column}.meta{grid-template-columns:repeat(2,1fr)}.quality{grid-template-columns:1fr}}
</style></head><body><main class="page">
<div class="actions"><button onclick="window.print()">Print / Save as PDF</button></div>
<header class="top"><div><div class="eyebrow">Social Intelligence Lab · Research report</div><h1>${h(report.report_name)}</h1><div class="muted">${h(reportType)} · ${h(client?.name||dataset?.name||"Workspace dataset")}</div></div><div style="text-align:right"><div class="brand">SOCIAL INTELLIGENCE LAB</div><small>Generated ${h(generated)}</small><br><small>Customer workspace report</small></div></header>
<div class="meta">
<div class="stat"><small>Observations included</small><b>${rows.length.toLocaleString("en-IN")}${truncated?"+":""}</b></div>
<div class="stat"><small>Platforms observed</small><b>${platforms.size}</b></div>
<div class="stat"><small>Distinct entities</small><b>${entities.size.toLocaleString("en-IN")}</b></div>
<div class="stat"><small>Requested report window</small><b style="font-size:15px">${h(requestedPeriodDisplayStart)}<br>to ${h(requestedPeriodDisplayEnd)}</b></div>
<div class="stat"><small>Observed record span</small><b style="font-size:15px">${h(observedPeriodStart)}<br>to ${h(observedPeriodEnd)}</b></div>
</div>
${evidenceReviewHtml}
${competitorHtml}
<section class="section"><h2>Executive data summary</h2><p>${report.report_config?.business_question?'<b>Business question:</b> '+h(report.report_config.business_question)+' ':''}This report summarizes ${rows.length.toLocaleString("en-IN")}${truncated?" or more":""} normalized observations from dataset <b>${h(dataset?.name||"Unnamed dataset")}</b>. Measurements are grouped within the same platform, metric, unit, data scope and collection method. Means are unweighted averages of observed rows; they are not population estimates.</p></section>
<section class="section"><h2>Metric breakdown</h2><p>Every aggregate is traceable to its constituent normalized observations. Use “Trace rows” to filter the register to the exact group behind a number.</p><div class="table-wrap"><table><thead><tr><th>Platform</th><th>Metric</th><th>Data scope</th><th>Method</th><th>Rows</th><th>Mean observed value</th><th>Min–max</th><th>Entities</th><th>Lineage</th></tr></thead><tbody>${aggregateHtml||'<tr><td colspan="9">No observations are available in this dataset.</td></tr>'}</tbody></table></div></section>
<section class="section"><h2>Monthly observations</h2><p>Monthly averages are separated by entity, platform, metric, unit, data scope and collection method. No cross-platform or cross-entity pooling is performed in the trend review.</p><div class="table-wrap"><table><thead><tr><th>Month</th><th>Entity</th><th>Platform</th><th>Metric</th><th>Unit</th><th>Scope</th><th>Method</th><th>Rows</th><th>Mean observed value</th></tr></thead><tbody>${monthlyHtml||'<tr><td colspan="9">No monthly observations.</td></tr>'}</tbody></table></div>${months.size>250?'<p class="note">Showing the latest 250 grouped month rows.</p>':""}</section>
<section class="section"><h2>Data coverage and provenance</h2><div class="quality">
<div><b>Source coverage</b><ul><li>Sample size supplied: ${sampleRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Source reference supplied: ${sourceRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Distinct data scopes: ${scopes.size}</li><li>Collection methods: ${methods.size}</li><li>Synthetic demo rows: ${syntheticDemoRows.toLocaleString("en-IN")}</li></ul></div>
<div><b>Rights labels in supplied records</b><ul>${rightRows||"<li>Not specified</li>"}</ul></div>
</div></section>
${evidencePassportSection}
<section class="section"><h2>Methodology and interpretation</h2>${comparabilityReportHtml}${syntheticDemoRows?'<div class="callout"><b>SYNTHETIC DEMO DATA — NOT REAL PERFORMANCE.</b> '+syntheticDemoRows.toLocaleString("en-IN")+' included rows are fabricated solely to test the import and reporting workflow. They are not observed platform data, benchmarks, estimates or recommendations.</div>':""}<div class="callout"><b>Evidence limitation.</b> These observations were supplied by the customer and are marked customer-owned. The source claims and collection coverage have not been independently verified by Social Intelligence Lab. A sampled social metric is not equivalent to total platform activity, market size, demand or purchase intent.</div><p>Metrics are kept separate by platform, metric key, unit, data scope and collection method. Mean values are unweighted and descriptive only. The report does not infer causation, sentiment, audience representativeness or willingness to pay.</p></section>
<section class="section detail" id="observationRegister"><h2>Observation register and lineage</h2><p id="traceStatus">Showing all ${rows.length.toLocaleString("en-IN")} normalized observation rows. Raw post text, captions and comments are not included.</p><button class="trace-action trace-control" id="clearTraceFilter" type="button">Clear group filter</button><div class="table-wrap"><table><thead><tr><th>Record ID</th><th>Fingerprint</th><th>Import batch ID</th><th>Source connection ID</th><th>Period</th><th>Platform</th><th>Entity</th><th>Metric</th><th>Value</th><th>Sample size</th><th>Scope</th><th>Collection method</th><th>Observed at</th><th>Collected at</th><th>Rights</th><th>Permitted uses</th><th>Source reference</th><th>Quality flags</th></tr></thead><tbody id="observationRows">${detailRows||'<tr><td colspan="18">No observation records.</td></tr>'}</tbody></table></div></section>
${reportFeedbackLink}<footer class="section note">Social Intelligence Lab · Generated from customer workspace data · Generated ${h(generated)} · This report preserves the supplied record values and does not certify the underlying source.</footer>
</main><script>(function(){
const rows=Array.from(document.querySelectorAll("#observationRows tr[data-group-index]"));
const status=document.getElementById("traceStatus"),clear=document.getElementById("clearTraceFilter");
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
  await assertDatasetNotPendingDeletion(dataset,"generate a report from it",context);
  const client=state.clients.find(c=>c.client_id===dataset.client_id)||null;
  toast("Preparing report and recording its version…");

  const delivery=await runApprovedReportDelivery({
    context,report,dataset,client,metricDefinitions:state.metrics,
    assertWorkspaceContext,
    loadRows:async requestedDatasetId=>{
      await assertDatasetNotPendingDeletion(dataset,"generate a report from it",context);
      return fetchReportRows(requestedDatasetId,10000,report.report_config);
    },
    loadReviewEvents:(targetReportId,workspaceContext)=>query(neon.from("audit_events")
      .select("audit_event_id,action,metadata,occurred_at")
      .eq("org_id",workspaceContext.orgId).eq("workspace_id",workspaceContext.workspaceId)
      .eq("target_type","saved_report").eq("target_id",targetReportId)
      .eq("action","report.analyst.reviewed").order("occurred_at",{ascending:false}).limit(100)),
    buildSnapshotHash:buildWorkflowSnapshotHash,
    buildInsights:buildReportInsights,
    buildPassport:buildEvidencePassport,
    persistPassport:async (reportRecord,passport,rows,truncated,workspaceContext)=>{
      await assertDatasetNotPendingDeletion(dataset,"save a report version for it",workspaceContext);
      return persistReportVersion(reportRecord,passport,rows,truncated,workspaceContext);
    },
    renderArtifact:async ({report:reportRecord,dataset:datasetRecord,client:clientRecord,rows,truncated,expiredRowsExcluded,importDiagnostics,passport})=>{
      await assertDatasetNotPendingDeletion(datasetRecord,"render a report for it",context);
      const workflowConfig=reportRecord.report_config||{};
      const competitorComparisons=buildCompetitorComparisons({
        rows,
        primaryEntityName:workflowConfig.primary_entity||clientRecord?.name||"",
        competitors:Array.isArray(workflowConfig.competitor_names)?workflowConfig.competitor_names:[]
      });
      assertWorkspaceContext(context);
      return buildReportHtml(reportRecord,datasetRecord,clientRecord,rows,truncated,passport,competitorComparisons,expiredRowsExcluded,importDiagnostics);
    },
    deliverArtifact:async (html)=>{
      await assertDatasetNotPendingDeletion(dataset,"download a report for it",context);
      assertWorkspaceContext(context);
      downloadFile(slugify(report.report_name||"social-intelligence-report")+".html",html,"text/html;charset=utf-8");
    }
  });
  toast("Report generated. Passport and version "+delivery.passport.report_version.version_number+" recorded in private history.");
}


async function persistReportVersion(report,passport,rows,truncated,context=captureWorkspaceContext()) {
  assertWorkspaceContext(context);
  const prior=await query(neon.from("audit_events").select("audit_event_id,metadata,occurred_at")
    .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
    .eq("target_type","saved_report").eq("target_id",report.report_id)
    .eq("action","report.passport.generated")
    .order("occurred_at",{ascending:false}).limit(100));
  assertWorkspaceContext(context);
  const latest=prior[0]?.metadata||{};
  const versionNumber=(Number(latest.version_number)||0)+1;
  const previousManifestSha256=latest.manifest_sha256||null;
  const receipt={report_id:report.report_id,version_number:versionNumber,passport_id:passport.passport_id,
    manifest_sha256:passport.verification.manifest_sha256,previous_manifest_sha256:previousManifestSha256,
    review_snapshot_sha256:passport.analyst_review?.dataset_snapshot_sha256||null,
    review_event_id:passport.analyst_review?.review_event_id||null,generated_at:passport.generated_at};
  const chainSha256=await sha256(JSON.stringify(receipt));
  const metadata={...receipt,chain_sha256:chainSha256,dataset_id:passport.dataset.dataset_id,
    record_count:rows.length,partial:truncated===true,
    review_snapshot_sha256:passport.analyst_review?.dataset_snapshot_sha256||null,
    review_event_id:passport.analyst_review?.review_event_id||null,
    import_diagnostics:passport.import_diagnostics||{},
    evidence_summary:buildReportVersionEvidenceSummary({
      rows,
      truncated,
      importDiagnostics:passport.import_diagnostics||{},
      manifestSha256:passport.verification.manifest_sha256,
      reportingWindow:{
        start:passport.reporting_period?.requested_start||passport.reporting_period?.start||"",
        end:passport.reporting_period?.requested_end||passport.reporting_period?.end||""
      }
    }),
    evidence_summary_schema:"sil/report-version-evidence-summary/v1",
    history_schema:"social-intelligence-lab/report-version/v1"};
  assertWorkspaceContext(context);
  const inserted=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.passport.generated",target_type:"saved_report",target_id:report.report_id,metadata
  }).select("audit_event_id,action,target_id,metadata,occurred_at").single());
  assertWorkspaceContext(context);
  state.reportEvents.unshift(inserted);
  passport.report_version={report_id:report.report_id,version_number:versionNumber,
    previous_manifest_sha256:previousManifestSha256,chain_sha256:chainSha256,history_persisted:true,
    history_event_id:inserted?.audit_event_id||null,history_storage:"private_workspace_audit_log"};
  passport.verification.history_chain_sha256=chainSha256;
  return passport;
}
function renderEvidenceDiffPanel(previousMetadata,currentMetadata,evidenceGraph=null) {
  const diff=buildEvidenceVersionDiff(previousMetadata,currentMetadata);
  if(!diff.available) {
    return '<section class="ag-section-card ag-evidence-diff-card"><div class="ag-section-title"><div><h4>Evidence Diff</h4><small>Latest version compared with the previous version</small></div><span class="ag-pill muted">NOT AVAILABLE</span></div><p class="ag-help">'+esc(diff.reason)+'</p>' +
      (evidenceGraph?'<p class="ag-help"><a class="ag-eg-jump" href="#sil-eg-graph">Open current Evidence Graph →</a> Historical field-level changes cannot be reconstructed, so no specific node is guessed.</p>':'') +
      '</section>';
  }
  const rows=diff.changes.map(change=>{
    const graphDimensionFields={
      platforms:"platform",metric_keys:"metric_key",units:"metric_unit",
      data_scopes:"data_scope",collection_methods:"collection_method"
    };
    const graphDimension=graphDimensionFields[change.key];
    // Dimension changes link only to exact current metric-series nodes. Removed
    // historical values are not present in graph_values and no broad stage link
    // is offered when the current graph has no exact value match.
    const stageTargets=graphDimension?[]:(evidenceGraph?evidenceGraphStagesForDiff(change.key):[]).map(stage=>
      '<a class="ag-eg-jump" href="#sil-eg-stage-'+esc(stage)+'">'+esc({
        sources:"Source context",imports:"Import batches",observations:"Observation groups",
        series:"Measurement series",findings:"Report findings",reviews:"Reviews and versions",
        outcomes:"Actions and outcomes"
      }[stage]||stage)+'</a>');
    const currentValues=Array.isArray(change.graph_values)?change.graph_values:[];
    if(evidenceGraph&&graphDimension&&currentValues.length){
      const nodeTargets=findEvidenceGraphSeriesTargets(evidenceGraph,{
        dimensions:{[graphDimension]:currentValues},limit:4
      });
      for(const [index,target] of nodeTargets.entries()){
        stageTargets.unshift('<a class="ag-eg-jump" href="#'+esc(target.anchor)+'">Open '+esc(target.label)+(nodeTargets.length>1?' '+(index+1):'')+'</a>');
      }
    }
    const targets=[...new Set(stageTargets)].join(" · ");
    const noTargetLabel=graphDimension?"No exact current series node":"No matching node or stage";
    return '<tr><td><b>'+esc(change.label)+'</b><small>'+esc(change.detail||"")+'</small></td><td>'+esc(change.before)+'</td><td>'+esc(change.after)+'</td><td><span class="ag-pill '+(change.severity==="blocker"?"warn":change.severity==="review"?"muted":"")+'">'+esc(change.severity)+'</span></td><td>'+(targets||'<span class="ag-eg-no-target">'+noTargetLabel+'</span>')+'</td></tr>';
  }).join("");
  const status=diff.changed?"CHANGES DETECTED":"NO CHANGES";
  const intro=diff.changed
    ?"Review these differences before relying on the latest report. A changed manifest is evidence of changed normalized records, not proof that the new data is better."
    :"The stored evidence summary, record manifest and review binding are unchanged between these versions.";
  return '<section class="ag-section-card ag-evidence-diff-card" aria-label="Evidence difference between report versions"><div class="ag-section-title"><div><h4>Evidence Diff</h4><small>v'+esc(diff.previous_version)+' → v'+esc(diff.current_version)+' · latest vs previous</small></div><span class="ag-pill '+(diff.changed?"warn":"")+'">'+status+'</span></div><p class="ag-help">'+intro+'</p>'+
    (rows?'<div class="ag-table-wrap"><table class="ag-table ag-evidence-diff-table"><thead><tr><th>What changed</th><th>Previous</th><th>Latest</th><th>Review</th><th>Trace in Evidence Graph</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<div class="ag-evidence-diff-empty">No differences were found in the recorded summary fields.</div>')+
    (evidenceGraph?'<p class="ag-help ag-evidence-diff-foot"><a class="ag-eg-jump" href="#sil-eg-graph">Open current Evidence Graph →</a> Links target the current workspace snapshot. The graph will mark stale review/version bindings when historical snapshots differ.</p>':'<p class="ag-help ag-evidence-diff-foot">This comparison uses compact metadata saved with each report version. Older versions without that summary cannot be reconstructed. It does not verify source authenticity, legal permission, representativeness or causal impact.</p>')+'</section>';
}
async function viewReportHistory(reportId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const panel=$("reportHistoryPanel");
  if(!panel)throw new Error("Report history panel is unavailable. Reopen the Reports tab.");
  const report=state.reports.find(r=>r.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  panel.hidden=false;
  panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>Loading private audit records…</small></div>';
  const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
  if(!dataset)throw new Error("The source dataset for this report is no longer available.");
  await assertDatasetNotPendingDeletion(dataset,"inspect report version history",context);
  const [records,reportAuditEvents]=await Promise.all([
    fetchReportRows(dataset.dataset_id,10000,report.report_config),
    query(neon.from("audit_events").select("audit_event_id,action,target_type,target_id,metadata,occurred_at,actor_subject")
      .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
      .eq("target_type","saved_report").eq("target_id",reportId)
      .order("occurred_at",{ascending:false}).limit(100))
  ]);
  assertWorkspaceContext(context);
  const events=reportAuditEvents.filter(event=>event.action==="report.passport.generated");
  const reviewEvents=reportAuditEvents.filter(event=>event.action==="report.analyst.reviewed");
  const growthPlanEvents=reportAuditEvents.filter(event=>event.action==="report.growth.plan_saved");
  const outcomeEvents=reportAuditEvents.filter(event=>event.action==="report.outcome.recorded");
  const insights=buildReportInsights({
    rows:records.rows,metricDefinitions:state.metrics,truncated:records.truncated,
    expectedPeriodStart:report.report_config?.report_period_start||"",
    expectedPeriodEnd:report.report_config?.report_period_end||""
  });
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows,records.importDiagnostics);
  assertWorkspaceContext(context);
  const evidenceGraph=buildReportEvidenceGraph({
    report,dataset,rows:records.rows,truncated:records.truncated,
    importDiagnostics:records.importDiagnostics||{},importBatches:records.importBatches||[],
    sourceConnections:state.sources||[],reviewEvents,versionEvents:events,
    growthPlanEvents,outcomeEvents,movements:insights.movements,warnings:insights.warnings,
    snapshotSha256:snapshotHash,tenantContext:context
  });
  const impactVersions=[...events].filter(event=>event.action==="report.passport.generated").sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  const impactDiff=impactVersions.length>=2?buildEvidenceVersionDiff(impactVersions[1]?.metadata||{},impactVersions[0]?.metadata||{}):null;
  state.evidenceInvestigation={reportId:report.report_id,datasetId:dataset.dataset_id,snapshotSha256:snapshotHash,orgId:context.orgId,workspaceId:context.workspaceId,userId:context.userId,graph:evidenceGraph,diff:impactDiff,tenantContext:context,rows:records.rows,recordsTruncated:records.truncated,selectedNodeId:"",reviewFindingNodeId:""};
  const initialImpact=buildEvidenceImpactAnalysis({graph:evidenceGraph,diff:impactDiff,tenantContext:context});
  const evidenceImpactHtml=renderEvidenceImpactHtml(initialImpact);
  const evidenceGraphHtml=renderEvidenceGraphHtml(evidenceGraph);
  if(!events.length){
    panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>No generated passports recorded yet</small></div><p class="ag-help">Generate the first report to start a version history. Earlier report downloads made before version tracking was enabled are not included.</p><div id="silEvidenceImpactMount">'+evidenceImpactHtml+'</div><div id="silEvidenceDetailMount"><section class="ag-section-card ag-finding-investigation ag-finding-investigation-empty"><h4>Guided finding investigation</h4><p class="ag-help">Select a report finding to inspect exact supporting observations. Open the report workflow to record a review.</p></section></div><div id="silEvidenceGraphMount">'+evidenceGraphHtml+'</div>';
    return;
  }
  const rows=events.map((event,index)=>{
    const m=event.metadata||{};
    const when=event.occurred_at?new Date(event.occurred_at).toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"}):"—";
    const manifest=String(m.manifest_sha256||""),review=String(m.review_snapshot_sha256||""),reviewEvent=String(m.review_event_id||""),previous=String(m.previous_manifest_sha256||""),chain=String(m.chain_sha256||"");
    return '<tr><td><b>v'+esc(m.version_number??(events.length-index))+'</b>'+(index===0?' <span class="ag-pill">LATEST</span>':"")+'</td><td>'+esc(when)+'</td><td>'+esc(m.passport_id||"—")+'</td><td>'+esc(Number(m.record_count||0).toLocaleString("en-IN"))+(m.partial?' <span class="ag-pill warn">PARTIAL</span>':"")+'</td><td><code title="'+esc(manifest)+'">'+esc(manifest?manifest.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(review)+'">'+esc(review?review.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(reviewEvent)+'">'+esc(reviewEvent?reviewEvent.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(previous)+'">'+esc(previous?previous.slice(0,18)+"…":"Initial version")+'</code></td><td><code title="'+esc(chain)+'">'+esc(chain?chain.slice(0,18)+"…":"—")+'</code></td></tr>';
  }).join("");
  const diffPanel=events.length>=2
    ?renderEvidenceDiffPanel(events[1]?.metadata||{},events[0]?.metadata||{},evidenceGraph)
    :'<section class="ag-section-card ag-evidence-diff-card"><div class="ag-section-title"><div><h4>Evidence Diff</h4><small>Compare two report versions</small></div><span class="ag-pill muted">WAITING FOR NEXT VERSION</span></div><p class="ag-help">The first report version is the baseline. Generate a later report version to see changed reporting windows, metric dimensions, import diagnostics, metadata coverage and review binding here.</p></section>';
  panel.innerHTML='<div class="ag-section-title"><div><h4>Version history · '+esc(report.report_name)+'</h4><small>'+events.length+' recorded version'+(events.length===1?"":"s")+' · private to this workspace</small></div><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button></div>'+diffPanel+'<div id="silEvidenceImpactMount">'+evidenceImpactHtml+'</div><div id="silEvidenceDetailMount"><section class="ag-section-card ag-finding-investigation ag-finding-investigation-empty"><h4>Guided finding investigation</h4><p class="ag-help">Select a report finding to inspect exact supporting observations. Open the report workflow to record a review.</p></section></div><div id="silEvidenceGraphMount">'+evidenceGraphHtml+'</div>'+'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Version</th><th>Generated</th><th>Passport</th><th>Records</th><th>Manifest digest</th><th>Review snapshot</th><th>Review event</th><th>Previous digest</th><th>Receipt digest</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="ag-help">Each successful generation appends a metadata-only event. The digest chain links recorded versions; it is not a digital signature and does not independently authenticate the underlying source data. Showing the latest 100 events at most.</p>';
}

async function createReport(form) {
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||""), ds=state.datasets.find(d=>d.dataset_id===datasetId);
  if(!ds) throw new Error("Select a dataset.");
  await assertDatasetNotPendingDeletion(ds,"create a report from it",captureWorkspaceContext());
  const type=String(fd.get("report_type")||"custom_research");
  const name=String(fd.get("report_name")||"").trim();
  const reportingPeriod=validateReportPeriod(fd.get("report_period_start"),fd.get("report_period_end"));
  await query(neon.from("saved_reports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,client_id:ds.client_id||null,
    report_name:name,report_type:type,report_config:{dataset_id:ds.dataset_id,dataset_name:ds.name,created_from:"agency_desk",output:"data_export",narrative_generated:false,workflow_schema:"sil/client-workflow/v1",workflow_status:"draft",business_question:String(fd.get("business_question")||"").trim().slice(0,500),report_period_start:reportingPeriod.start,report_period_end:reportingPeriod.end,primary_entity:String(fd.get("primary_entity")||"").trim().slice(0,100),competitor_names:parseCompetitorNames(String(fd.get("competitor_names")||""))},
    report_status:"draft",created_by:state.user.id
  }).select("report_id"));
  await loadWorkspace();navTo("reports");toast("Report brief saved as draft.");
}

function workflowNumber(value) {
  return Number(value).toLocaleString("en-IN",{maximumFractionDigits:2});
}


function comparabilityGraphLinks(graph, entityName, dimensions, label, escapeHtml) {
  if (!graph) return "";
  const targets=findEvidenceGraphSeriesTargets(graph,{entityName,dimensions,limit:3});
  if (!targets.length) {
    return '<a class="ag-eg-jump" href="#sil-eg-stage-series">'+escapeHtml(label)+' · browse series stage</a>';
  }
  return targets.map((target,index)=>'<a class="ag-eg-jump" href="#'+escapeHtml(target.anchor)+'">'+
    escapeHtml(label)+(targets.length>1?' '+(index+1):'')+'</a>').join(" · ");
}
function comparabilityDimensionTargets(dimension, side) {
  const values=side==="primary"?dimension.primaryValues:dimension.comparatorValues;
  if(!Array.isArray(values)||!values.length)return {};
  const keyMap={platform:"platform",metric:"metric_key",unit:"metric_unit",data_scope:"data_scope",collection_method:"collection_method"};
  if(keyMap[dimension.key])return {[keyMap[dimension.key]]:values};
  if(dimension.key==="reporting_period")return {reporting_period:values};
  return {};
}
function renderComparabilityMatrixHtml(matrix, escapeHtml, reportMode = false, evidenceGraph = null) {
  const h = typeof escapeHtml === "function" ? escapeHtml : value => String(value ?? "");
  const outerClass = reportMode ? "comparability-matrix" : "ag-section-card comparability-matrix";
  const headingTag = reportMode ? "h2" : "h4";
  const statusLabel = status => status === "match" ? "EXACT MATCH"
    : status === "partial" ? "PARTIAL MATCH" : "BLOCKED";
  const stateLabel = state => state === "match" ? "Match"
    : state === "mismatch" ? "Mismatch"
      : state === "missing" ? "Missing" : "Not assessed";
  const renderValues = values => {
    if (!Array.isArray(values) || !values.length) return "Not recorded";
    const shown = values.slice(0, 4).map(value => h(value)).join(" · ");
    return shown + (values.length > 4 ? " · +" + (values.length - 4) + " more" : "");
  };
  if (!matrix?.pairs?.length) {
    return '<section class="' + outerClass + '"><div class="comparability-heading"><' + headingTag +
      '>Comparability Matrix</' + headingTag + '></div><p class="comparability-muted">' +
      h(matrix?.message || "No comparator pair was configured for this report.") +
      '</p><p class="comparability-muted">No comparison eligibility is inferred from an empty matrix.</p></section>';
  }

  const pairsHtml = matrix.pairs.map(pair => {
    const dimensionRows = pair.dimensions.map(dimension => {
      const primaryTrace=comparabilityGraphLinks(evidenceGraph,matrix.primary_entity,
        comparabilityDimensionTargets(dimension,"primary"),"Trace primary",h);
      const comparatorTrace=comparabilityGraphLinks(evidenceGraph,pair.competitor,
        comparabilityDimensionTargets(dimension,"comparator"),"Trace comparator",h);
      return '<tr><td><b>' + h(dimension.label) + '</b><small>' + h(dimension.basis) + '</small></td>' +
        '<td>' + renderValues(dimension.primaryValues) +
        (dimension.primaryMissingCount ? '<small>' + dimension.primaryMissingCount + ' missing</small>' : '') +
        (primaryTrace?'<small class="comparability-trace">'+primaryTrace+'</small>':'') +
        '</td><td>' + renderValues(dimension.comparatorValues) +
        (dimension.comparatorMissingCount ? '<small>' + dimension.comparatorMissingCount + ' missing</small>' : '') +
        (comparatorTrace?'<small class="comparability-trace">'+comparatorTrace+'</small>':'') +
        '</td><td><span class="comparability-state state-' + h(dimension.status) + '">' +
        stateLabel(dimension.status) + '</span></td></tr>';
    }).join("");
    const matchedRows = pair.matched_series.slice(0, 10).map(series => {
      const dimensions={
        platform:series.platform,metric_key:series.metric_key,metric_unit:series.unit,
        data_scope:series.data_scope,collection_method:series.collection_method,
        reporting_period:String(series.period_start||"")+" → "+String(series.period_end||"")
      };
      const primaryTrace=comparabilityGraphLinks(evidenceGraph,matrix.primary_entity,dimensions,"Primary evidence",h);
      const comparatorTrace=comparabilityGraphLinks(evidenceGraph,pair.competitor,dimensions,"Comparator evidence",h);
      return '<tr><td>' + h(series.platform) + '</td><td>' + h(series.metric_key) +
        '</td><td>' + h(series.unit) + '</td><td>' + h(series.data_scope) +
        '</td><td>' + h(series.collection_method) + '</td><td>' +
        h(series.period_start) + ' → ' + h(series.period_end) + '</td><td>' +
        h(series.primary_record_count) + ' / ' + h(series.comparator_record_count) +
        (primaryTrace||comparatorTrace?'<small class="comparability-trace">'+(primaryTrace||"")+(primaryTrace&&comparatorTrace?" · ":"")+(comparatorTrace||"")+'</small>':'')+
        '</td></tr>';
    }).join("");
    const matchedHtml = pair.matched_series.length
      ? '<div class="table-wrap comparability-matched"><h5>Exact-match series (' +
        pair.matched_series_count + ')</h5><table><thead><tr><th>Platform</th><th>Metric</th>' +
        '<th>Unit</th><th>Scope</th><th>Method</th><th>Observation period</th>' +
        '<th>Rows · primary / comparator</th></tr></thead><tbody>' + matchedRows +
        '</tbody></table>' + (pair.matched_series.length > 10
          ? '<p class="comparability-muted">Showing 10 of ' + pair.matched_series.length + ' exact-match series.</p>' : '') +
        '</div>'
      : '<p class="comparability-muted">No exact-match series qualified. No substitute estimate was created.</p>';
    const reasons = pair.reason_codes.length
      ? '<div class="comparability-reasons"><b>Reason codes</b> ' +
        pair.reason_codes.map(code => '<code>' + h(code) + '</code>').join(" ") + '</div>'
      : '<div class="comparability-reasons">All assessed dimensions match for the exact-match series shown.</div>';
    return '<article class="comparability-pair"><div class="comparability-pair-head"><div><b>' +
      h(matrix.primary_entity) + ' × ' + h(pair.competitor) + '</b><small>' +
      pair.matched_series_count + ' exact-match series · ' +
      pair.primary_record_count + ' primary rows · ' + pair.comparator_record_count +
      ' comparator rows</small></div><span class="comparability-state state-' + h(pair.status) +
      '">' + statusLabel(pair.status) + '</span></div><div class="table-wrap"><table>' +
      '<thead><tr><th>Dimension</th><th>Primary</th><th>Comparator</th><th>Assessment</th></tr></thead>' +
      '<tbody>' + dimensionRows + '</tbody></table></div>' + matchedHtml + reasons +
      '<p class="comparability-next"><b>Safe next action:</b> ' + h(pair.next_step) + '</p></article>';
  }).join("");

  const requested = matrix.requested_period?.start && matrix.requested_period?.end
    ? '<p class="comparability-muted">Requested report window: ' + h(matrix.requested_period.start) +
      ' → ' + h(matrix.requested_period.end) +
      '. Observation periods are still matched exactly between entities; this requested window is not used to coerce row periods.</p>'
    : '<p class="comparability-muted">Observation periods are matched by exact start and end dates between entities.</p>';
  return '<section class="' + outerClass + '"><div class="comparability-heading"><' +
    headingTag + '>Comparability Matrix</' + headingTag + '><span>' +
    matrix.pairs.length + ' requested pair' + (matrix.pairs.length === 1 ? '' : 's') +
    '</span></div><p class="comparability-muted">The existing exact-match engine determines eligible series. This matrix explains its field-level basis; a partial match does not make the unmatched rows comparable.</p>' +
    requested + pairsHtml + '<p class="comparability-disclaimer">Dimension matching does not verify source authenticity, denominator quality, legal permission, representativeness or statistical equivalence.</p></section>';
}



function renderEvidenceImpactHtml(analysis, selectedNodeId="", selectedNodeLabel="") {
  const summary=analysis?.summary||{};
  const statusLabels={action_required:"REVIEW ACTIONS IDENTIFIED",unknown:"IMPACT PARTLY UNKNOWN",clear:"NO CHANGED PATHS DETECTED",selected:"NODE SELECTED",not_assessed:"VERSION COMPARISON NOT AVAILABLE"};
  const certaintyLabels={exact:"Exact selection",indirect:"Recorded lineage",stale_binding:"Stale binding",unknown:"Unknown"};
  const priorityClass=value=>value==="P0"?"warn":value==="P1"?"muted":"";
  const rows=(analysis?.items||[]).map(item=>{
    const path=String(item.path_display||(Array.isArray(item.path)?item.path.join(" → "):""));
    const direction=item.trace_direction?'<span class="ag-ei-direction">'+esc(item.trace_direction)+'</span>':"";
    const target=item.anchor?'<a class="ag-ei-open ag-eg-jump" href="#'+esc(item.anchor)+'">Inspect graph node →</a>':'<span class="ag-ei-unknown">No exact graph target</span>';
    const investigate=item.node_id?'<button class="ag-eg-investigate" type="button" data-action="investigate-evidence-node" data-node-id="'+esc(item.node_id)+'">Investigate this item</button>':"";
    return '<article class="ag-ei-item status-'+esc(item.status)+'"><div class="ag-ei-item-head"><div><b>'+esc(item.label)+'</b><small>'+esc(item.node_type.replaceAll("_"," "))+' · '+esc(certaintyLabels[item.certainty]||"Unknown")+'</small></div><span class="ag-pill '+priorityClass(item.priority)+'">'+esc(item.priority)+'</span></div>'
      +'<p>'+esc(item.reason)+'</p>'+(path?'<small class="ag-ei-path">'+esc(path)+'</small>':"")
      +direction+'<p><b>Next:</b> '+esc(item.next_step)+'</p><small><b>Close when:</b> '+esc(item.close_condition)+'</small>'+target+investigate+'</article>';
  }).join("");
  const status=analysis?.status||"unknown";
  const intro=analysis?.mode==="selected_node"
    ?"Focused investigation of the selected graph node. Supporting evidence follows recorded incoming edges; downstream decisions follow recorded outgoing edges. No relationship is inferred."
    :status==="action_required"?"These are conservative review paths through recorded Evidence Graph edges. A dependency path is not an automatic decision to change or reject a report."
    :status==="unknown"?"SIL cannot establish a complete impact path from the available snapshot. Unknown dependencies must not be treated as unaffected."
    :status==="clear"?"No changed downstream path was identified in the available graph. This does not independently verify source authenticity, rights or representativeness."
    :"A prior report version is needed for a version-to-version impact comparison. Current graph integrity signals are still shown where available.";
  const selectionHtml=selectedNodeId
    ?'<div class="ag-ei-selection"><span>Investigating</span><b>'+esc(selectedNodeLabel||"Selected evidence node")+'</b><span>Upstream support and downstream decisions are shown separately.</span><button type="button" data-action="clear-evidence-investigation">Clear selection</button></div>'
    :'<p class="ag-ei-empty">Select “Investigate impact” on a graph node to trace its supporting evidence and downstream decisions.</p>';
  return '<section class="ag-section-card ag-evidence-impact" id="sil-evidence-impact" aria-label="Evidence impact analysis"><div class="ag-section-title"><div><h4>Evidence Impact</h4><small>What may need review after an evidence change</small></div><span class="ag-eg-status status-'+esc(status)+'">'+esc(statusLabels[status]||"IMPACT STATUS UNKNOWN")+'</span></div>'
    +'<p class="ag-help">'+intro+'</p>'+selectionHtml
    +'<div class="ag-ei-summary"><div><small>REVIEW ITEMS</small><b>'+Number(summary.total_items||0)+'</b></div><div><small>P0 / P1 / P2</small><b>'+Number(summary.priority_counts?.P0||0)+' / '+Number(summary.priority_counts?.P1||0)+' / '+Number(summary.priority_counts?.P2||0)+'</b></div><div><small>STALE / UNKNOWN</small><b>'+Number(summary.stale_items||0)+' / '+Number(summary.unknown_items||0)+'</b></div><div><small>EXACT / INDIRECT</small><b>'+Number(summary.exact_relationships||0)+' / '+Number(summary.indirect_relationships||0)+'</b></div></div>'
    +(rows?'<div class="ag-ei-list">'+rows+'</div>':'<p class="ag-ei-empty">No current impact items were identified. A clean result is limited to the graph and version evidence currently available.</p>')
    +(Number(summary.omitted_items||0)>0?'<p class="ag-help">Showing '+Number(summary.visible_items||0)+' of '+Number(summary.total_items||0)+' items. Narrow the review or inspect the full graph for the remaining bounded results.</p>':"")
    +'<p class="ag-ei-foot">Read-only analysis. SIL does not rewrite observations, approvals, historical receipts, comparison eligibility or delivery permissions. Unknown lineage remains unknown.</p></section>';
}

function renderEvidenceGraphHtml(graph, selectedNodeId="", relatedNodeIds=[]) {
  const statusLabels = {
    connected: "CONNECTED",
    partial: "PARTIAL SNAPSHOT",
    lineage_gaps: "LINEAGE GAPS",
    stale: "STALE EVIDENCE"
  };
  const stateLabel = status => ({
    recorded: "Recorded", current: "Current", linked: "Linked",
    review: "Review", stale: "Stale", partial: "Partial",
    missing: "Missing", unlinked: "Unlinked", aggregated: "Aggregated",
    unbound: "Unbound"
  }[status] || "Recorded");
  const stageDefinitions = [
    { key:"sources", title: "Source context", description: "Workspace source-connection records and any missing connection links.", types: ["source_context", "missing_source", "aggregated_source_context"] },
    { key:"imports", title: "Import batches", description: "Import-registry entries associated with included observations.", types: ["import_batch", "missing_import", "aggregated_import_batches"] },
    { key:"observations", title: "Normalized observations", description: "Bounded groups of observations. Individual values and raw source references are not shown.", types: ["observation_group", "aggregated_observation_groups"] },
    { key:"series", title: "Measurement series", description: "Exact platform, entity, metric, unit, scope, method and period groupings.", types: ["metric_series", "aggregated_metric_series"] },
    { key:"findings", title: "Report findings", description: "Descriptive movement findings and report-wide evidence quality gates.", types: ["report_finding", "quality_gate", "missing_finding_evidence"] },
    { key:"reviews", title: "Review and report versions", description: "Snapshot-bound analyst reviews, Evidence Passport receipts and missing bindings.", types: ["analyst_review", "report_version", "missing_review_binding"] },
    { key:"outcomes", title: "Actions and outcomes", description: "Analyst-authored growth actions and client-reported outcomes, linked only by exact event IDs and snapshot hashes.", types: ["growth_action", "measured_outcome", "unlinked_outcome"] }
  ];
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const relatedIds = new Set(Array.isArray(relatedNodeIds)?relatedNodeIds:[]);
  const outbound = new Map(), inbound = new Map();
  for (const edge of edges) {
    if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) continue;
    if (!outbound.has(edge.from)) outbound.set(edge.from, []);
    if (!inbound.has(edge.to)) inbound.set(edge.to, []);
    outbound.get(edge.from).push(edge);
    inbound.get(edge.to).push(edge);
  }
  const count = value => Number(value || 0).toLocaleString("en-IN");
  const statusClass = value => ["missing","unlinked","partial","stale","review","unbound","aggregated","current","linked","recorded"].includes(value) ? value : "recorded";
  const renderLinks = (items, direction) => {
    if (!items?.length) return "";
    const shown = items.slice(0, 8).map(edge => {
      const other = nodeMap.get(direction === "out" ? edge.to : edge.from);
      if (!other) return "";
      return '<a href="#' + esc(other.anchor) + '">' + esc(other.label) + '</a>' +
        '<small class="ag-eg-edge-state">' + esc(edge.type.replaceAll("_", " ")) +
        ' · ' + esc(stateLabel(edge.status)) + '</small>';
    }).join("");
    return '<div class="ag-eg-links"><b>' + (direction === "out" ? "Trace to" : "Trace from") +
      '</b><div>' + shown + '</div>' + (items.length > 8 ? '<small>Showing 8 of ' + items.length + ' links.</small>' : '') + '</div>';
  };
  const renderNode = node => {
    const countBadge = node.record_count > 0 ? '<span class="ag-eg-count">' + count(node.record_count) + ' records</span>' : "";
    const reason = node.reason_code ? '<code class="ag-eg-reason">' + esc(node.reason_code) + '</code>' : "";
    const selected = String(node.id)===String(selectedNodeId);
    const nodeClass = selected ? " is-investigation-selected" : selectedNodeId && relatedIds.has(node.id) ? " is-investigation-related" : selectedNodeId ? " is-investigation-dimmed" : "";
    const investigateLabel = selected ? "Investigating this node" : node.type === "report_finding" ? "Inspect supporting evidence" : "Investigate impact";
    const investigateButton = '<button class="ag-eg-investigate" type="button" data-action="investigate-evidence-node" data-node-id="' + esc(node.id) + '" aria-pressed="' + (selected?"true":"false") + '">' + investigateLabel + '</button>';
    return '<details class="ag-eg-node' + nodeClass + '" id="' + esc(node.anchor) + '"><summary>' +
      '<span class="ag-eg-node-title">' + esc(node.label) + '</span>' + countBadge +
      '<span class="ag-eg-state state-' + statusClass(node.status) + '">' + esc(stateLabel(node.status)) +
      '</span></summary><div class="ag-eg-node-body"><p>' + esc(node.detail || "No additional detail recorded.") +
      '</p>' + reason + renderLinks(inbound.get(node.id), "in") +
      renderLinks(outbound.get(node.id), "out") + investigateButton + '</div></details>';
  };
  const renderStage = stage => {
    const items = nodes.filter(node => stage.types.includes(node.type));
    return '<section class="ag-eg-stage" id="sil-eg-stage-' + esc(stage.key) + '" aria-label="' + esc(stage.title) + '">' +
      '<div class="ag-eg-stage-heading"><h5>' + esc(stage.title) + '</h5><span>' +
      items.length + ' node' + (items.length === 1 ? "" : "s") + '</span></div>' +
      '<p>' + esc(stage.description) + '</p><div class="ag-eg-node-list">' +
      (items.length?items.map(renderNode).join(""):'<p class="ag-eg-empty-stage">No nodes recorded for this stage in the current graph.</p>') +
      '</div></section>';
  };
  const summary = graph?.summary || {};
  const alerts = Array.isArray(graph?.alerts) ? graph.alerts : [];
  const alertHtml = alerts.length
    ? '<div class="ag-eg-alert"><b>Traceability limitations</b><div>' +
      alerts.map(item => '<code>' + esc(item) + '</code>').join(" ") +
      '</div><p>These conditions are shown explicitly. The graph does not fill missing links with inferred relationships.</p></div>'
    : '<p class="ag-eg-clear">No structural lineage gaps were detected in the loaded graph. This does not independently verify sources, rights or representativeness.</p>';
  const path = ["Source context","Import batch","Observation group","Metric series","Finding","Analyst review","Report version","Growth action","Measured outcome"]
    .map((item, index) => '<span>' + esc(item) + '</span>' + (index < 8 ? '<i aria-hidden="true">→</i>' : "")).join("");
  const status = statusLabels[graph?.status] || "LINEAGE STATUS UNKNOWN";
  const statusDetail = graph.status === "connected"
    ? "Every displayed link was resolved within the loaded workspace data. Connection and source claims remain unverified."
    : graph.status === "stale"
      ? "At least one review or plan is bound to a different dataset snapshot. Do not treat the historical approval as current."
      : graph.status === "partial"
        ? "The observation snapshot or graph registry is incomplete, or the graph reached a navigation limit. Missing portions are not reconstructed."
        : "Some expected lineage links or review bindings are missing. Inspect reason codes and affected nodes before relying on the trace.";
  return '<section class="ag-section-card ag-evidence-graph" id="sil-eg-graph" aria-label="Report evidence graph">' +
    '<div class="ag-section-title"><div><h4>Evidence Graph</h4><small>Report-scoped lineage · read-only · workspace-private</small></div>' +
    '<span class="ag-eg-status status-' + statusClass(graph.status) + '">' + esc(status) + '</span></div>' +
    '<p class="ag-help">' + esc(statusDetail) + '</p>' +
    '<div class="ag-eg-metrics">' +
    '<div><small>OBSERVATIONS</small><b>' + count(summary.observations_included) + '</b></div>' +
    '<div><small>IMPORT BATCHES</small><b>' + count(summary.import_batches_referenced) + '</b></div>' +
    '<div><small>MEASUREMENT SERIES</small><b>' + count(summary.metric_series) + '</b></div>' +
    '<div><small>FINDINGS</small><b>' + count(summary.findings) + '</b></div>' +
    '<div><small>REVIEW / VERSION</small><b>' + count(summary.analyst_reviews) + ' / ' + count(summary.report_versions) + '</b></div>' +
    '<div><small>ACTIONS / OUTCOMES</small><b>' + count(summary.growth_actions) + ' / ' + count(summary.measured_outcomes) + '</b></div>' +
    '</div>' + alertHtml + '<div class="ag-eg-path" aria-label="Evidence lineage stages">' + path + '</div>' +
    '<div class="ag-eg-stages">' + stageDefinitions.map(renderStage).join("") + '</div>' +
    '<p class="ag-eg-foot">The graph reuses existing report rows and append-only audit events. It is a navigation aid, not a digital signature, source-authenticity check, legal-rights assessment or causal model. Row-level metric values, raw source URLs and reviewer notes are intentionally excluded.</p>' +
    '</section>';
}


function renderFindingEvidenceDetailHtml(detail, reviewPrepared=false) {
  if(!detail) return '<section class="ag-section-card ag-finding-investigation ag-finding-investigation-empty"><div class="ag-section-title"><div><h4>Guided finding investigation</h4><small>Select a report finding in the Evidence Graph to inspect its exact supporting observations.</small></div></div><p class="ag-help">Row-level values are resolved only after a finding has an exact linked metric-series node. Missing, aggregated or truncated lineage is shown as a limitation rather than filled with a guessed match.</p></section>';
  const statusLabels={exact:"EXACT SERIES MATCH",partial:"PARTIAL EVIDENCE VIEW",unknown:"SUPPORTING EVIDENCE UNKNOWN"};
  const seriesHtml=detail.supporting_series.map(series=>
    '<article class="ag-finding-series"><div><b>'+esc(series.label)+'</b><small>'+esc(series.detail)+'</small></div><span class="ag-pill '+(series.status==="recorded"?"":"warn")+'">'+Number(series.record_count||0).toLocaleString("en-IN")+' rows</span></article>'
  ).join("");
  const observations=detail.observations.map(row=>{
    const quality=row.quality_flags.length?row.quality_flags.join(", "):"No flags recorded";
    const context=[row.import_ref?"Import "+row.import_ref:"Import not linked",row.source_ref?"Source "+row.source_ref:"Source not linked"].join(" · ");
    return '<tr><td><code>'+esc(row.record_ref||"—")+'</code><small>'+esc(row.observed_at||"Date not recorded")+'</small></td>'
      +'<td><b>'+esc(row.entity)+'</b><small>'+esc(row.platform)+'</small></td>'
      +'<td><b>'+esc(row.metric)+'</b><small>'+esc(row.data_scope||"Scope not recorded")+' · '+esc(row.collection_method||"Method not recorded")+'</small></td>'
      +'<td><b>'+esc(row.value??"—")+' '+esc(row.unit)+'</b><small>'+esc(row.period_start||"—")+' → '+esc(row.period_end||"—")+'</small></td>'
      +'<td>'+esc(row.sample_size??"—")+'<small>'+esc(context)+'</small></td>'
      +'<td>'+esc(row.rights_status||"Not recorded")+'<small>'+esc(row.permitted_uses||"Permitted use not recorded")+'</small></td>'
      +'<td>'+esc(row.quality_score??"—")+'<small>'+esc(quality)+(row.source_reference_present?" · source reference stored (hidden)":" · no source reference recorded")+'</small></td></tr>';
  }).join("");
  const limitations=detail.limitations.length
    ?'<div class="ag-finding-limitations"><b>Lineage limitations</b><ul>'+detail.limitations.map(item=>'<li>'+esc(item)+'</li>').join("")+'</ul></div>'
    :'<p class="ag-readiness-clear">Every displayed observation matches an exact supporting series and the visible upstream graph path. This does not independently verify source authenticity, legal rights or representativeness.</p>';
  const reviewButton='<div class="ag-finding-review-action"><button class="ag-button ag-button-primary" data-action="prepare-finding-review" data-node-id="'+esc(detail.finding.node_id)+'" type="button">'+(reviewPrepared?"Finding linked to review form":"Use this finding in analyst review")+' →</button><small>The existing report-level Analyst review form remains the only place to record a decision. The finding context is added to the review audit metadata.</small></div>';
  return '<section class="ag-section-card ag-finding-investigation" id="sil-finding-investigation" aria-label="Guided finding investigation">'
    +'<div class="ag-section-title"><div><h4>Guided finding investigation</h4><small>'+esc(detail.finding.label)+'</small></div><span class="ag-eg-status status-'+(detail.status==="exact"?"connected":detail.status==="partial"?"partial":"lineage_gaps")+'">'+esc(statusLabels[detail.status]||"EVIDENCE STATUS UNKNOWN")+'</span></div>'
    +'<p class="ag-help">'+esc(detail.finding.detail||"No additional finding detail is recorded.")+'</p>'
    +'<div class="ag-ei-summary"><div><small>EXACT SUPPORTING SERIES</small><b>'+detail.summary.supporting_series_count+'</b></div><div><small>GRAPH OBSERVATION GROUPS</small><b>'+detail.summary.observation_group_count+'</b></div><div><small>LOADED OBSERVATIONS</small><b>'+Number(detail.summary.matched_observation_count).toLocaleString("en-IN")+'</b></div><div><small>DISPLAYED / OMITTED</small><b>'+detail.summary.displayed_observation_count+' / '+detail.summary.omitted_observation_count+'</b></div></div>'
    +(seriesHtml?'<div class="ag-finding-series-list">'+seriesHtml+'</div>':'<p class="ag-ei-empty">No exact supporting metric series was linked to this finding. SIL will not display a nearest or inferred match.</p>')
    +limitations
    +(observations?'<div class="ag-table-wrap ag-finding-observations"><table class="ag-table"><thead><tr><th>Record / observed</th><th>Entity / platform</th><th>Metric / collection</th><th>Value / period</th><th>Sample / lineage</th><th>Rights / permitted use</th><th>Quality</th></tr></thead><tbody>'+observations+'</tbody></table></div>':'<p class="ag-ei-empty">No loaded observation rows match the exact supporting series.</p>')
    +'<p class="ag-help">Raw source URLs, source-reference contents and license-reference contents are intentionally hidden. Short import/source identifiers are shown only to help navigate workspace records.</p>'
    +(detail.summary.omitted_observation_count?'<p class="ag-help">The table is bounded. '+detail.summary.omitted_observation_count+' additional exact-matching observations were not displayed.</p>':"")
    +reviewButton+'</section>';
}

function refreshEvidenceInvestigation(selectedNodeId="") {
  const current=state.evidenceInvestigation;
  if(!current){toast("Open a report review or version history before investigating a graph node.",true);return;}
  const active=captureWorkspaceContext();
  if(!state.reports.some(report=>String(report.report_id)===String(current.reportId))){
    state.evidenceInvestigation=null;
    toast("This report is no longer available in the active workspace. Reopen it before continuing.",true);
    return;
  }
  if(active.orgId!==current.orgId||active.workspaceId!==current.workspaceId||active.userId!==current.userId){
    state.evidenceInvestigation=null;
    toast("The active workspace changed. Reopen the report before continuing this investigation.",true);
    return;
  }
  const selected=String(selectedNodeId||"");
  const node=selected?current.graph.nodes.find(item=>item.id===selected):null;
  if(selected&&!node){toast("That graph node is not available in the current report snapshot.",true);return;}
  current.selectedNodeId=node?.id||"";
  const analysis=buildEvidenceImpactAnalysis({
    graph:current.graph,
    diff:current.diff,
    selectedNodeId:current.selectedNodeId,
    tenantContext:current.tenantContext
  });
  const impactMount=$("silEvidenceImpactMount");
  const detailMount=$("silEvidenceDetailMount");
  const graphMount=$("silEvidenceGraphMount");
  if(!impactMount||!detailMount||!graphMount){toast("Reopen the current report panel to refresh the investigation.",true);return;}
  impactMount.innerHTML=renderEvidenceImpactHtml(analysis,current.selectedNodeId,node?.label||"");
  let findingDetail=null;
  if(node?.type==="report_finding") {
    findingDetail=buildFindingEvidenceDetail({
      graph:current.graph,rows:current.rows||[],selectedNodeId:node.id,
      truncated:current.recordsTruncated===true,tenantContext:current.tenantContext
    });
  }
  detailMount.innerHTML=renderFindingEvidenceDetailHtml(findingDetail,current.reviewFindingNodeId===node?.id);
  const relatedIds=Array.isArray(analysis.related_node_ids)?analysis.related_node_ids:analysis.items.map(item=>item.node_id).filter(Boolean);
  graphMount.innerHTML=renderEvidenceGraphHtml(current.graph,current.selectedNodeId,relatedIds);
  if(node?.anchor){
    const selectedElement=document.getElementById(node.anchor);
    if(selectedElement){selectedElement.open=true;selectedElement.scrollIntoView({behavior:"smooth",block:"center"});}
  }
}


async function prepareFindingReview(nodeId="") {
  let current=state.evidenceInvestigation;
  if(!current)throw new Error("Open this report's Evidence Graph before preparing a finding review.");
  assertWorkspaceContext({orgId:current.orgId,workspaceId:current.workspaceId,userId:current.userId});
  const selectedId=String(nodeId||current.selectedNodeId||"");
  const finding=current.graph.nodes.find(item=>item.id===selectedId&&item.type==="report_finding");
  if(!finding)throw new Error("Select a report finding before linking it to the analyst review.");
  if(!$("analystReviewForm")) {
    await openClientWorkflow(current.reportId);
    current=state.evidenceInvestigation;
    if(!current)throw new Error("The report review could not be reopened.");
    assertWorkspaceContext({orgId:current.orgId,workspaceId:current.workspaceId,userId:current.userId});
    if(!current.graph.nodes.some(item=>item.id===selectedId&&item.type==="report_finding")) {
      throw new Error("The selected finding is no longer present in the current report graph. Reopen the finding and try again.");
    }
  }
  current.reviewFindingNodeId=selectedId;
  refreshEvidenceInvestigation(selectedId);
  const form=$("analystReviewForm");
  const notes=form?.querySelector('textarea[name="notes"]');
  if(!form||!notes)throw new Error("The existing Analyst review form is unavailable.");
  const detail=buildFindingEvidenceDetail({
    graph:current.graph,rows:current.rows||[],selectedNodeId:selectedId,
    truncated:current.recordsTruncated===true,tenantContext:current.tenantContext
  });
  if(!notes.value.trim()) {
    notes.value="Finding-focused review: "+finding.label+". The current graph links "+detail.summary.supporting_series_count+
      " exact metric series to "+detail.summary.matched_observation_count+
      " loaded observation(s). Evidence detail status: "+detail.status+
      ". Confirm the linked observations and lineage limitations before recording this report-level decision.";
  }
  const contextNote=$("analystFindingReviewContext");
  if(contextNote){contextNote.hidden=false;contextNote.textContent="This report-level review will include finding "+finding.id+
    " and the exact-evidence summary in its append-only audit metadata.";}
  form.scrollIntoView({behavior:"smooth",block:"start"});
  notes.focus({preventScroll:true});
  toast("Finding context linked. Complete the existing checklist and record your report review.");
}

function renderClientWorkflow(report, dataset, client, records, comparisons, comparabilityMatrix, events, snapshotHash, workspaceContext) {
  const panel=$("reportHistoryPanel");
  const config=report.report_config||{};
  const reviewEvents=events.filter(event=>event.action==="report.analyst.reviewed");
  const outcomeEvents=events.filter(event=>event.action==="report.outcome.recorded");
  const growthPlanEvents=events.filter(event=>event.action==="report.growth.plan_saved")
    .sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  const latestGrowthPlanEvent=growthPlanEvents[0]||null;
  const growthPlan=latestGrowthPlanEvent?.metadata?.plan?.schema==="sil/growth-plan/v1"
    ?latestGrowthPlanEvent.metadata.plan:null;
  const growthPlanCurrent=Boolean(growthPlan&&latestGrowthPlanEvent.metadata.dataset_id===dataset.dataset_id
    &&latestGrowthPlanEvent.metadata.dataset_snapshot_sha256===snapshotHash);
  const latestReview=latestWorkflowReview(events);
  const insights=buildReportInsights({
    rows:records.rows,metricDefinitions:state.metrics,truncated:records.truncated,
    expectedPeriodStart:config.report_period_start||"",expectedPeriodEnd:config.report_period_end||""
  });
  const readiness=buildAnalystReadinessChecklist({rows:records.rows,truncated:records.truncated,insights});
  const reviewState=reviewStatusForSnapshot(events,snapshotHash,{
    truncated:records.truncated,syntheticDemoRows:insights.syntheticDemoRows,readiness
  });
  const evidenceGraph=buildReportEvidenceGraph({
    report,dataset,rows:records.rows,truncated:records.truncated,
    importDiagnostics:records.importDiagnostics||{},
    importBatches:records.importBatches||[],
    sourceConnections:state.sources||[],
    reviewEvents,versionEvents:events.filter(event=>event.action==="report.passport.generated"),
    growthPlanEvents,outcomeEvents,movements:insights.movements,warnings:insights.warnings,
    snapshotSha256:snapshotHash,tenantContext:workspaceContext
  });
  const impactVersions=[...events].filter(event=>event.action==="report.passport.generated").sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||"")));
  const impactDiff=impactVersions.length>=2?buildEvidenceVersionDiff(impactVersions[1]?.metadata||{},impactVersions[0]?.metadata||{}):null;
  state.evidenceInvestigation={reportId:report.report_id,datasetId:dataset.dataset_id,snapshotSha256:snapshotHash,orgId:workspaceContext.orgId,workspaceId:workspaceContext.workspaceId,userId:workspaceContext.userId,graph:evidenceGraph,diff:impactDiff,tenantContext:workspaceContext,rows:records.rows,recordsTruncated:records.truncated,selectedNodeId:"",reviewFindingNodeId:""};
  const initialImpact=buildEvidenceImpactAnalysis({graph:evidenceGraph,diff:impactDiff,tenantContext:workspaceContext});
  const evidenceImpactHtml=renderEvidenceImpactHtml(initialImpact);
  const evidenceGraphHtml=renderEvidenceGraphHtml(evidenceGraph);
  const reviewLabels={
    pending_review:"pending review",
    changes_requested:"changes requested",
    stale_review:"review stale · evidence changed",
    incomplete_snapshot:"incomplete evidence snapshot",
    synthetic_data:"synthetic evidence · delivery blocked",
    evidence_blocked:"evidence blocker · delivery blocked",
    review_checklist_incomplete:"analyst checklist incomplete",
    approved:"approved for current snapshot"
  };
  const workflowStatus=reviewState.status;
  const workflowLabel=reviewLabels[workflowStatus]||"review required";
  const expiryNotice=Number(records.expiredRowsExcluded||0)>0
    ? '<div class="ag-preflight-alert review"><b>Expired observations excluded from this review</b><span>'+Number(records.expiredRowsExcluded).toLocaleString("en-IN")+' expired observation(s) were not used in the current evidence snapshot. The rows remain stored; a separate operator process is required to delete them.</span></div>'
    : "";
  const importDiagnostics=records.importDiagnostics||{};
  const failedImportRows=Number(importDiagnostics.uncompleted_import_rows_excluded||0);
  const failedImportBatches=Number(importDiagnostics.failed_import_batches||0);
  const pendingImportBatches=Number(importDiagnostics.pending_import_batches||0);
  const unknownImportBatches=Number(importDiagnostics.unknown_import_batches||0);
  const orphanImportRows=Number(importDiagnostics.orphan_records_excluded||0);
  const unresolvedImportGate=pendingImportBatches>0||unknownImportBatches>0||orphanImportRows>0||importDiagnostics.registry_truncated===true;
  const importNotice=failedImportRows>0||failedImportBatches>0||unresolvedImportGate
    ? '<div class="ag-preflight-alert '+(unresolvedImportGate?"hold":"review")+'"><b>Import integrity review</b><span>'+failedImportRows.toLocaleString("en-IN")+' observation(s) from '+failedImportBatches.toLocaleString("en-IN")+' failed import batch(es) were excluded; '+pendingImportBatches.toLocaleString("en-IN")+' pending, '+unknownImportBatches.toLocaleString("en-IN")+' unknown batch(es) and '+orphanImportRows.toLocaleString("en-IN")+' unlinked observation(s). Only completed imports are evidence-eligible. '+(unresolvedImportGate?"Approval and report generation stay locked until unresolved imports are reconciled.":"Failed-batch rows remain excluded; use a clean dataset or request operator reconciliation before retrying an old partial import.")+'</span></div>'
    : "";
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
            :workflowStatus==="evidence_blocked"
              ?"Resolve every automated delivery blocker shown in the readiness checklist, then reopen this workflow for the new evidence snapshot."
              :workflowStatus==="review_checklist_incomplete"
                ?"The latest approval is missing one or more required analyst checks for this exact snapshot. Complete the checklist and record a fresh review."
                :"No current approval exists. Review the evidence and record a decision before generating a client report.";
  const coverageKeys=["source_reference","sample_size","rights_status","permitted_uses","metric_definition"];
  const coverage=coverageKeys.map(key=>insights.fields.find(item=>item.key===key)).filter(Boolean);
  const coverageHtml=coverage.map(item=>'<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(item.label)+'</strong><small>'+esc(item.present)+' / '+esc(insights.total)+' records · '+esc(item.note)+'</small></div><span class="ag-pill '+(item.percent!==100?"warn":"")+'">'+(item.percent===null?"No rows":esc(item.percent)+"%")+'</span></div>').join("");
  const readinessBlockersHtml=readiness.blockers.map(item=>
    '<article class="ag-readiness-blocker"><b>'+esc(item.title)+' · '+Number(item.count||1)+'</b><p>'+esc(item.detail)+'</p><small>Resolve: '+esc(item.nextStep)+'</small></article>'
  ).join("");
  const readinessItemsHtml=readiness.requiredAcknowledgements.map(item=>
    '<label class="ag-readiness-item"><input type="checkbox" name="readiness_acknowledgements" value="'+esc(item.key)+'"><span><b>'+esc(item.title)+'</b><small>'+esc(item.detail)+'</small><em>Next step: '+esc(item.nextStep)+'</em></span></label>'
  ).join("");
  const readinessPanelHtml='<div class="ag-readiness-panel"><div class="ag-readiness-heading"><div><b>Evidence readiness checklist</b><small>'+readiness.blockerCount+' automated blocker(s) · '+readiness.reviewCount+' analyst check(s)</small></div><span class="ag-pill '+(readiness.canApprove?'':'warn')+'">'+(readiness.canApprove?'REVIEW REQUIRED':'APPROVAL BLOCKED')+'</span></div>'+
    (readiness.blockers.length?'<div class="ag-readiness-blockers">'+readinessBlockersHtml+'</div>':'<p class="ag-readiness-clear">No automated delivery blockers were detected. Complete the analyst checks below; metadata completeness does not certify truth, rights or representativeness.</p>')+
    '<div class="ag-readiness-list">'+readinessItemsHtml+'</div>'+
    '<p class="ag-readiness-foot">Check each item only after verifying it or documenting its limitation in reviewer notes. A checkbox records an analyst attestation; it does not independently verify a source or create legal permission.</p></div>';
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
  const comparabilityHtml=renderComparabilityMatrixHtml(comparabilityMatrix,esc,false,evidenceGraph);
  const reportTypeLabels={brand_performance:"Brand performance",competitor_intelligence:"Competitor intelligence",category_trends:"Category trends",creator_benchmark:"Creator benchmark",custom_research:"Custom research"};
  const reportTypeLabel=reportTypeLabels[report.report_type]||String(report.report_type||"custom_research").replaceAll("_"," ");
  const reportingWindow=config.report_period_start&&config.report_period_end?formatDate(config.report_period_start)+" → "+formatDate(config.report_period_end):"Not specified in the brief";
  const growthObjectiveOptions=[
    ["increase_qualified_leads","Increase qualified leads"],["improve_conversion","Improve conversion rate"],
    ["increase_orders","Increase orders or purchases"],["reduce_acquisition_cost","Reduce acquisition cost"],
    ["improve_retention","Improve customer retention"],["improve_discovery","Improve relevant brand discovery"],
    ["other","Other / exploratory"]
  ].map(([value,label])=>'<option value="'+value+'" '+(growthPlan?.objective===value?"selected":"")+'>'+label+'</option>').join("");
  const growthUnitOptions=[["count","Count"],["percent","Percent (%)"],["currency","INR (₹)"]]
    .map(([value,label])=>'<option value="'+value+'" '+((growthPlan?.unit||"count")===value?"selected":"")+'>'+label+'</option>').join("");
  const growthDirectionOptions=[["increase","Increase is better"],["decrease","Decrease is better"],["monitor","Monitor without a better/worse judgement"]]
    .map(([value,label])=>'<option value="'+value+'" '+((growthPlan?.direction||"increase")===value?"selected":"")+'>'+label+'</option>').join("");
  const growthStatusOptions=[["proposed","Proposed"],["in_progress","In progress"],["completed","Completed"],["not_run","Not run"]]
    .map(([value,label])=>'<option value="'+value+'" '+((growthPlan?.status||"proposed")===value?"selected":"")+'>'+label+'</option>').join("");
  const growthPlanHistory=growthPlanEvents.slice(0,4).map((event,index)=>{
    const meta=event.metadata||{},plan=meta.plan||{};
    const current=meta.dataset_snapshot_sha256===snapshotHash&&meta.dataset_id===dataset.dataset_id;
    return '<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(plan.metric||"Growth plan")+' · '+esc(String(plan.status||"saved").replaceAll("_"," "))+'</strong><small>'+formatDate(event.occurred_at)+' · '+esc(plan.action||"No action description")+'</small><small>Evidence snapshot '+(current?"matches current dataset":"differs from current dataset")+'</small></div><span class="ag-pill '+(index===0&&current?"":"warn")+'">'+(index===0&&current?"CURRENT":"HISTORY")+'</span></div>';
  }).join("");
  const canManageGrowthPlan=["workspace_admin","analyst"].includes(state.currentMemberRole);
  const growthPlanHtml = 
    "<div class=\"ag-section-card ag-growth-plan-section\">" +
    "<div class=\"ag-section-title\"><div><h4>Growth brief & owned action</h4><small>Connect the client objective to this report's exact evidence snapshot.</small></div><span class=\"ag-pill " +
    (growthPlanCurrent?"":"warn") +
    "\">" +
    (growthPlanCurrent?"CURRENT PLAN":growthPlan?"REVIEW PLAN":"PLAN NEEDED") +
    "</span></div>" +
    (growthPlan&&!growthPlanCurrent?'<div class="ag-preflight-alert review"><b>Evidence changed since this plan was saved.</b><span>Recheck the finding and save a new plan against the current report and dataset snapshot before recording a linked outcome.</span></div>':"") +
    "<p class=\"ag-help\">The analyst supplies the interpretation and proposed action. SIL records the plan and its evidence snapshot; it does not independently prove permissions, source authenticity, causality or expected revenue impact.</p>" +
    "<form id=\"growthPlanForm\" class=\"ag-form\"><input type=\"hidden\" name=\"report_id\" value=\"" +
    (esc(report.report_id)) +
    "\">" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">Business objective<select name=\"objective\" class=\"ag-select\" required>" +
    (growthObjectiveOptions) +
    "</select></label><label class=\"ag-field\">Primary KPI<input name=\"metric\" required maxlength=\"120\" value=\"" +
    (esc(growthPlan?.metric||"")) +
    "\" placeholder=\"e.g. Qualified enquiries\"></label></div>" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">KPI unit<select name=\"unit\" class=\"ag-select\" required>" +
    (growthUnitOptions) +
    "</select></label><label class=\"ag-field\">Desired direction<select name=\"direction\" class=\"ag-select\" required>" +
    (growthDirectionOptions) +
    "</select></label></div>" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">Baseline value<input name=\"baseline\" type=\"number\" min=\"0\" step=\"any\" required value=\"" +
    (esc(growthPlan?.baseline??"")) +
    "\" placeholder=\"Measured baseline\"></label><label class=\"ag-field\">Target value<input name=\"target\" type=\"number\" min=\"0\" step=\"any\" value=\"" +
    (esc(growthPlan?.target??"")) +
    "\" placeholder=\"Optional target\"></label></div>" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">Baseline period start<input name=\"period_start\" type=\"date\" value=\"" +
    (esc(growthPlan?.baselinePeriodStart||config.report_period_start||"")) +
    "\"></label><label class=\"ag-field\">Baseline period end<input name=\"period_end\" type=\"date\" value=\"" +
    (esc(growthPlan?.baselinePeriodEnd||config.report_period_end||"")) +
    "\"></label></div>" +
    "<label class=\"ag-field\">What does the dataset show?<textarea name=\"evidence_observation\" rows=\"2\" required minlength=\"10\" maxlength=\"1600\" placeholder=\"Describe the measured observation from this report's dataset.\">" +
    (esc(growthPlan?.evidenceObservation||"")) +
    "</textarea></label>" +
    "<label class=\"ag-field\">Why might it matter?<textarea name=\"evidence_interpretation\" rows=\"2\" required minlength=\"10\" maxlength=\"1200\" placeholder=\"Separate the analyst's interpretation from the measured observation.\">" +
    (esc(growthPlan?.evidenceInterpretation||"")) +
    "</textarea></label>" +
    "<label class=\"ag-field\">Limitations and alternative explanations<textarea name=\"evidence_limitations\" rows=\"2\" required minlength=\"10\" maxlength=\"1200\" placeholder=\"Record source, sampling, seasonality, tracking or other limitations.\">" +
    (esc(growthPlan?.evidenceLimitations||"")) +
    "</textarea></label>" +
    "<label class=\"ag-field\">Recommended next action<textarea name=\"action\" rows=\"2\" required minlength=\"10\" maxlength=\"1200\" placeholder=\"What exactly should the team change or test?\">" +
    (esc(growthPlan?.action||"")) +
    "</textarea></label>" +
    "<label class=\"ag-field\">Hypothesis<textarea name=\"hypothesis\" rows=\"2\" required minlength=\"10\" maxlength=\"1000\" placeholder=\"We believe this action may move the KPI because…\">" +
    (esc(growthPlan?.hypothesis||"")) +
    "</textarea></label>" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">Owner role or team<input name=\"owner\" required maxlength=\"120\" value=\"" +
    (esc(growthPlan?.owner||"")) +
    "\" placeholder=\"e.g. Growth team\"></label><label class=\"ag-field\">Action status<select name=\"status\" class=\"ag-select\" required>" +
    (growthStatusOptions) +
    "</select></label></div>" +
    "<div class=\"ag-form-row\"><label class=\"ag-field\">Action due date<input name=\"due_date\" type=\"date\" value=\"" +
    (esc(growthPlan?.dueDate||"")) +
    "\"></label><label class=\"ag-field\">Outcome review date<input name=\"review_date\" type=\"date\" value=\"" +
    (esc(growthPlan?.reviewDate||"")) +
    "\"></label></div>" +
    "<div class=\"ag-form-actions\"><span class=\"ag-help\">Saving appends a workspace audit event bound to the current dataset snapshot. Saving does not approve or execute the action.</span><button class=\"ag-button ag-button-primary\" type=\"submit\" " +
    (canManageGrowthPlan ? "" : "disabled") + ">Save growth plan →</button></div></form>" +
    "<div class=\"ag-activity\">" +
    (growthPlanHistory||empty("No growth plan yet","Save the objective, evidence notes, recommended action, owner and review date to start an auditable decision loop.")) +
    "</div></div>";

  const outcomeMetricField=growthPlan&&growthPlanCurrent
    ?'<label class="ag-field">First-party KPI<input name="metric" value="'+esc(growthPlan.metric)+'" readonly><small>Locked to the saved growth plan.</small></label>'
    :'<label class="ag-field">First-party KPI<input name="metric" required maxlength="120" placeholder="e.g. Qualified enquiries"></label>';
  const outcomeBaselineField=growthPlan&&growthPlanCurrent
    ?'<label class="ag-field">Baseline<input name="baseline" type="number" min="0" step="any" value="'+esc(growthPlan.baseline)+'" readonly><small>From the saved growth plan.</small></label>'
    :'<label class="ag-field">Baseline<input name="baseline" type="number" min="0" step="any" required></label>';
  const outcomeUnitField=growthPlan&&growthPlanCurrent
    ?'<input type="hidden" name="unit" value="'+esc(growthPlan.unit)+'"><input type="hidden" name="target" value="'+esc(growthPlan.target??"")+'"><input type="hidden" name="direction" value="'+esc(growthPlan.direction)+'"><p class="ag-help">KPI unit: '+esc(growthPlan.unit)+' · target: '+esc(growthPlan.target===null||growthPlan.target===undefined?"Not set":growthPlan.target)+'</p>'
    :'<label class="ag-field">KPI unit<select name="unit" class="ag-select"><option value="count">Count</option><option value="percent">Percent (%)</option><option value="currency">INR (₹)</option></select></label>';
  const outcomeHistory=outcomeEvents.map(event=>{
    const meta=event.metadata||{};
    const change=meta.percent_change===null||meta.percent_change===undefined?"Not calculated":(Number(meta.percent_change)>0?"+":"")+workflowNumber(meta.percent_change)+"% relative";
    const unit=meta.metric_unit==="percent"?" · "+workflowNumber(meta.absolute_change)+" percentage points":meta.metric_unit==="currency"?" · INR":"";
    const target=meta.target_reached===true?" · target reached":meta.target_reached===false?" · target not reached":"";
    const customerValue=meta.customer_value?.schema==="sil/customer-value-ledger/v1"?meta.customer_value:null;
    const valueParts=[];
    if(customerValue?.time){
      const saved=Number(customerValue.time.minutesSaved||0);
      valueParts.push(saved>=0?workflowNumber(saved)+" min less active time":workflowNumber(Math.abs(saved))+" min more active time");
      valueParts.push("timing: "+String(customerValue.time.measurementMethod||"unknown").replaceAll("_"," "));
      if(customerValue.time.silReviewMinutes!==null&&customerValue.time.silReviewMinutes!==undefined)valueParts.push(workflowNumber(customerValue.time.silReviewMinutes)+" min SIL review");
    }
    if(customerValue?.revisionCycles!==null&&customerValue?.revisionCycles!==undefined)valueParts.push(workflowNumber(customerValue.revisionCycles)+" revision cycles");
    if(customerValue?.reconciliationCorrections!==null&&customerValue?.reconciliationCorrections!==undefined)valueParts.push(workflowNumber(customerValue.reconciliationCorrections)+" reconciliation corrections");
    if(customerValue?.clientFeedback?.source==="client_direct"&&customerValue.clientFeedback.usefulness!=="not_collected")valueParts.push("client usefulness: "+String(customerValue.clientFeedback.usefulness).replaceAll("_"," "));
    if(customerValue?.decisionStatus&&customerValue.decisionStatus!=="not_recorded")valueParts.push("decision: "+String(customerValue.decisionStatus).replaceAll("_"," "));
    if(customerValue?.repeatIntent&&customerValue.repeatIntent!=="not_asked")valueParts.push("repeat use: "+String(customerValue.repeatIntent).replaceAll("_"," "));
    const customerValueSummary=valueParts.length?'<small>Customer value · '+esc(valueParts.join(" · "))+'</small>'+(customerValue.notes?'<small>'+esc(customerValue.notes)+'</small>':""):"";
    return '<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(meta.metric||"Outcome metric")+' · '+esc(String(meta.outcome||"").replaceAll("_"," "))+'</strong><small>'+esc(meta.baseline)+' → '+esc(meta.current)+' · '+esc(meta.measured_on)+' · '+esc(change)+esc(unit)+esc(target)+'</small><small>'+esc(meta.notes||"No outcome note")+'</small>'+(meta.confounders?'<small>Other changes: '+esc(meta.confounders)+'</small>':"")+customerValueSummary+'</div><span class="ag-pill muted">Client-reported</span></div>';
  }).join("");
  const outcomeFormHtml='<div class="ag-section-card"><div class="ag-section-title"><h4>Track business outcome</h4><span class="ag-pill muted">'+(growthPlan&&growthPlanCurrent?"Linked to growth plan":"Post-delivery")+'</span></div>'
    +(growthPlan&&!growthPlanCurrent?'<div class="ag-preflight-alert review"><b>Outcome recording paused</b><span>Re-save the growth plan against the current evidence snapshot before recording a linked outcome.</span></div>':"")
    +'<form id="outcomeForm" class="ag-form">'
    +'<input type="hidden" name="report_id" value="'+esc(report.report_id)+'">'
    +'<input type="hidden" name="growth_plan_event_id" value="'+esc(growthPlan&&growthPlanCurrent?latestGrowthPlanEvent.audit_event_id:"")+'">'
    +'<label class="ag-field">Outcome<select name="outcome" class="ag-select" required><option value="achieved">Achieved</option><option value="partially_achieved">Partially achieved</option><option value="not_achieved">Not achieved</option><option value="inconclusive">Inconclusive</option></select></label>'
    +outcomeMetricField
    +'<div class="ag-form-row">'+outcomeBaselineField+'<label class="ag-field">Current result<input name="current" type="number" min="0" step="any" required></label></div>'
    +outcomeUnitField
    +'<label class="ag-field">Measurement date<input name="measured_on" type="date" required value="'+new Date().toISOString().slice(0,10)+'"></label>'
    +'<label class="ag-field">Other changes during the period<textarea name="confounders" rows="2" maxlength="1200" placeholder="Other campaigns, pricing, seasonality, product changes, tracking or external events."></textarea></label>'
    +'<label class="ag-field">Outcome notes<textarea name="notes" maxlength="2000" placeholder="Source of measurement, what happened and what the team learned."></textarea></label>'
    +'<div class="ag-section-card ag-customer-value"><div class="ag-section-title"><h4>Customer value ledger</h4><span class="ag-pill muted">Optional</span></div><p class="ag-help">Record the workflow economics and the client response for this report. Use the same task scope for baseline and SIL time. Enter only observed or directly reported values; a negative time result is valid evidence.</p>'
    +'<div class="ag-form-row"><label class="ag-field">Baseline workflow active minutes<input name="baseline_active_minutes" type="number" min="0" max="1440" step="1" placeholder="e.g. 120"></label><label class="ag-field">SIL workflow active minutes<input name="sil_active_minutes" type="number" min="0" max="1440" step="1" placeholder="e.g. 85"></label></div>'
    +'<div class="ag-form-row"><label class="ag-field">SIL review minutes (included above)<input name="sil_review_minutes" type="number" min="0" max="1440" step="1" placeholder="Optional"></label><label class="ag-field">Timing method<select name="measurement_method" class="ag-select"><option value="">Not measured</option><option value="stopwatch">Stopwatch</option><option value="time_log">Time log</option><option value="retrospective_estimate">Retrospective estimate</option></select></label></div>'
    +'<div class="ag-form-row"><label class="ag-field">Revision cycles<input name="revision_cycles" type="number" min="0" max="1000" step="1" placeholder="Optional"></label><label class="ag-field">Reconciliation corrections<input name="reconciliation_corrections" type="number" min="0" max="10000" step="1" placeholder="Optional"></label></div>'
    +'<div class="ag-form-row"><label class="ag-field">Client usefulness feedback<select name="client_usefulness_source" class="ag-select"><option value="not_collected">Not collected</option><option value="client_direct">Direct from client</option></select></label><label class="ag-field">Client response<select name="client_usefulness" class="ag-select"><option value="not_collected">Not collected</option><option value="useful">Useful</option><option value="partly_useful">Partly useful</option><option value="not_useful">Not useful</option></select></label></div>'
    +'<div class="ag-form-row"><label class="ag-field">Did this report lead to a decision?<select name="decision_status" class="ag-select"><option value="not_recorded">Not recorded</option><option value="decision_made">Decision made</option><option value="experiment_planned">Experiment planned</option><option value="no_action">No action</option></select></label><label class="ag-field">Would the client repeat this workflow?<select name="repeat_intent" class="ag-select"><option value="not_asked">Not asked</option><option value="wants_repeat">Wants to repeat</option><option value="unsure">Unsure</option><option value="declines">Declines</option></select></label></div>'
    +'<label class="ag-field">Customer value notes<textarea name="customer_value_notes" maxlength="500" placeholder="Short, non-sensitive measurement context."></textarea></label></div>'
    +'<div class="ag-form-actions"><span class="ag-help">Before/after movement is descriptive; it does not establish causation or incremental revenue.</span><button class="ag-button ag-button-primary" type="submit" '+(growthPlan&&!growthPlanCurrent?"disabled":"")+'>Record outcome →</button></div></form>'
    +'<div class="ag-activity">'+(outcomeHistory||empty("No outcome tracked yet","Record a first-party KPI after the client acts on the report. Keep attribution claims conservative."))+'</div></div>';
  const reportContextHtml='<div class="ag-report-context-strip">'
    +'<div><small>REPORT TYPE</small><b>'+esc(reportTypeLabel)+'</b></div>'
    +'<div><small>REPORTING WINDOW</small><b>'+esc(reportingWindow)+'</b></div>'
    +'<div><small>CLIENT</small><b>'+esc(client?.name||"Workspace report")+'</b></div>'
    +'<div><small>DATASET</small><b>'+esc(dataset.name)+'</b></div>'
    +'<div><small>SNAPSHOT</small><b>'+records.rows.length+(records.truncated?"+":"")+' observations · '+(records.truncated?"partial":"complete within retrieval limit")+'</b></div>'
    +'</div>';
  const reviewHistory=reviewEvents.map(event=>{
    const meta=event.metadata||{};
    return '<div class="ag-activity-row"><div class="ag-activity-main"><strong>'+esc(String(meta.decision||"review").replaceAll("_"," "))+'</strong><small>'+formatDate(event.occurred_at)+' · '+esc(meta.notes||"No reviewer note")+'</small></div><span class="ag-pill">'+esc(meta.reviewer_label||"Analyst")+'</span></div>';
  }).join("");

  panel.hidden=false;
  panel.innerHTML=`
    <div class="ag-section-title"><div><span class="ag-kicker">CLIENT DELIVERY / CONTROL ROOM</span><h4>Client intelligence workflow · ${esc(report.report_name)}</h4><small>${esc(client?.name||"Workspace report")} · ${esc(dataset?.name||"Dataset")} · ${records.rows.length}${records.truncated?"+":""} observations</small></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="ag-pill ${workflowStatus==="approved"?"":"warn"}">${esc(workflowLabel)}</span><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button></div></div>
    ${reportContextHtml}
    <div id="silEvidenceImpactMount">${evidenceImpactHtml}</div>
    <div id="silEvidenceDetailMount"><section class="ag-section-card ag-finding-investigation ag-finding-investigation-empty"><div class="ag-section-title"><div><h4>Guided finding investigation</h4><small>Select a report finding to inspect exact supporting observations.</small></div></div><p class="ag-help">Only exact metric-series links are used. Raw source references are never displayed here.</p></section></div>
    <div id="silEvidenceGraphMount">${evidenceGraphHtml}</div>
    ${expiryNotice}
    ${importNotice}
    ${growthPlanHtml}
    <div class="ag-section-card ag-action-section"><div class="ag-section-title"><h4>Next actions</h4><span class="ag-pill">'+insights.actions.length+' evidence-led items</span></div>
      ${actionHtml?'<div class="ag-action-list">'+actionHtml+'</div>':empty("No immediate actions triggered","No metadata blockers or non-zero monthly movements were detected in the checks shown. Continue to validate source authenticity and usage rights independently.")}
    </div>
    <div class="ag-section-card ag-trend-section"><div class="ag-section-title"><h4>Monthly movement</h4><span class="ag-pill muted">'+insights.movements.length+' comparable groups</span></div>
      <p class="ag-help">Bars show monthly means for the same platform, metric, unit, scope and collection method. Direction is descriptive only and is not a performance verdict.</p>
      ${trendHtml?'<div class="ag-trend-grid">'+trendHtml+'</div>':empty("Not enough monthly history","A metric group needs at least two distinct months before SIL describes movement.")}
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
    ${comparabilityHtml}
    <div class="ag-grid-two">
      <div class="ag-section-card"><div class="ag-section-title"><h4>Analyst review</h4><span class="ag-pill ${workflowStatus==="approved"?"":"warn"}">${esc(workflowLabel)}</span></div>
        <div class="ag-preflight-alert ${workflowStatus==="approved"?"info":"review"}"><b>Snapshot-bound approval</b><span>${esc(reviewGuidance)} Approval covers the report configuration and every included normalized record, including its measurement and provenance fields.</span></div>
        <form id="analystReviewForm" class="ag-form">
          <p class="ag-help" id="analystFindingReviewContext" aria-live="polite" hidden></p>
          ${readinessPanelHtml}
          <input type="hidden" name="report_id" value="${esc(report.report_id)}">
          <label class="ag-field">Decision<select name="decision" class="ag-select" required><option value="changes_requested">Request changes</option><option value="approved" ${readiness.blockers.length?"disabled":""}>Approve for client delivery</option></select></label>
          <label class="ag-field">Reviewer notes<textarea name="notes" required minlength="10" maxlength="2000" placeholder="For each checklist item, record the evidence/authorization basis or the limitation and how it is handled."></textarea></label>
          <label class="ag-preflight-confirm"><input type="checkbox" name="approval_acknowledged" value="yes"><span><b>I checked the source context, usage rights, limitations and comparison eligibility.</b><small>Required only when approving. This is an analyst attestation, not an independent verification by SIL.</small></span></label>
          <div class="ag-form-actions"><span class="ag-help">Approval is internal only; it does not publish or email the report. New imports or changes invalidate it.</span><button class="ag-button ag-button-primary" type="submit">Record review →</button></div>
        </form>
        <div class="ag-activity">${reviewHistory||empty("No review recorded","An analyst must review evidence limitations and comparison eligibility before client delivery.")}</div>
      </div>
      ${outcomeFormHtml}
    </div>
    <p class="ag-help">Reviews, growth plans and outcome entries are appended to the private workspace audit log. This workflow does not execute campaign changes, send client communications or grant external sharing access.</p>
  `;
}

async function openClientWorkflow(reportId) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  const panel=$("reportHistoryPanel");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
  if(!dataset)throw new Error("The source dataset for this report is no longer available.");
  await assertDatasetNotPendingDeletion(dataset,"review this report",context);
  const client=state.clients.find(item=>item.client_id===dataset.client_id)||null;
  panel.hidden=false;
  panel.innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Loading evidence, comparisons and review history…</div>';
  const [records,events]=await Promise.all([
    fetchReportRows(dataset.dataset_id,10000,report.report_config),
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
  const comparabilityMatrix=buildComparabilityMatrix({
    rows:records.rows,primaryEntityName:config.primary_entity||client?.name||"",
    competitors:Array.isArray(config.competitor_names)?config.competitor_names:[],
    metricDefinitions:state.metrics,
    requestedPeriod:{start:config.report_period_start||"",end:config.report_period_end||""}
  });
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows,records.importDiagnostics);
  assertWorkspaceContext(context);
  renderClientWorkflow(report,dataset,client,records,comparisons,comparabilityMatrix,events,snapshotHash,context);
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
  await assertDatasetNotPendingDeletion(dataset,"record analyst review for it",context);
  const records=await fetchReportRows(dataset.dataset_id,10000,report.report_config);
  assertWorkspaceContext(context);
  if(decision==="approved"&&records.truncated) {
    throw new Error("Approval is blocked because the evidence snapshot is incomplete. Finish pending imports and reconcile unknown or unlinked records before approving this report.");
  }
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows,records.importDiagnostics);
  assertWorkspaceContext(context);
  const client=state.clients.find(item=>item.client_id===dataset?.client_id)||null;
  const comparisons=buildCompetitorComparisons({
    rows:records.rows,primaryEntityName:report.report_config?.primary_entity||client?.name||"",
    competitors:Array.isArray(report.report_config?.competitor_names)?report.report_config.competitor_names:[]
  });
  const comparabilityMatrix=buildComparabilityMatrix({
    rows:records.rows,primaryEntityName:report.report_config?.primary_entity||client?.name||"",
    competitors:Array.isArray(report.report_config?.competitor_names)?report.report_config.competitor_names:[],
    metricDefinitions:state.metrics,
    requestedPeriod:{start:report.report_config?.report_period_start||"",end:report.report_config?.report_period_end||""}
  });
  const evidence=buildReportInsights({
    rows:records.rows,metricDefinitions:state.metrics,truncated:records.truncated,
    expectedPeriodStart:report.report_config?.report_period_start||"",
    expectedPeriodEnd:report.report_config?.report_period_end||""
  });
  const readiness=buildAnalystReadinessChecklist({rows:records.rows,truncated:records.truncated,insights:evidence});
  let readinessReview=null;
  if(decision==="approved") {
    if(fd.get("approval_acknowledged")!=="yes") {
      throw new Error("Confirm that you checked source context, client-sharing permission, limitations and comparison eligibility before approving.");
    }
    readinessReview=validateAnalystReadinessAcknowledgements(
      readiness,
      fd.getAll("readiness_acknowledgements").map(value=>String(value)),
      snapshotHash
    );
  }
  assertWorkspaceContext(context);
  await assertDatasetNotPendingDeletion(dataset,"record analyst review for it",context);
  assertWorkspaceContext(context);
  let findingReviewContext=null;
  const activeFindingId=String(state.evidenceInvestigation?.reviewFindingNodeId||"");
  if(activeFindingId) {
    const active=state.evidenceInvestigation;
    if(active.reportId!==reportId||active.datasetId!==dataset.dataset_id||
       active.orgId!==context.orgId||active.workspaceId!==context.workspaceId||
       active.userId!==context.userId) {
      throw new Error("The finding investigation belongs to a different report or workspace. Reopen the finding before recording this review.");
    }
    if(active.snapshotSha256!==snapshotHash) {
      throw new Error("The dataset changed after this finding was investigated. Reopen the finding against the current evidence snapshot before recording the review.");
    }
    const detail=buildFindingEvidenceDetail({
      graph:active.graph,rows:records.rows,selectedNodeId:activeFindingId,
      truncated:records.truncated,tenantContext:context
    });
    findingReviewContext={
      schema:"sil/finding-investigation-review/v1",
      finding_node_id:detail.finding.node_id,
      finding_label:detail.finding.label,
      evidence_detail_status:detail.status,
      supporting_series_count:detail.summary.supporting_series_count,
      graph_observation_group_count:detail.summary.observation_group_count,
      matched_observation_count:detail.summary.matched_observation_count,
      expected_observation_count:detail.summary.expected_observation_count,
      dataset_snapshot_sha256:snapshotHash
    };
  }
  const reviewEvent=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.analyst.reviewed",target_type:"saved_report",target_id:reportId,
    metadata:{
      review_schema:"sil/analyst-review/v1",decision,notes,
      reviewer_label:state.user.email||"Workspace analyst",
      dataset_id:dataset.dataset_id,
      dataset_snapshot_sha256:snapshotHash,
      import_diagnostics:records.importDiagnostics||{},
      snapshot_schema:"sil/report-review-snapshot/v2",
      snapshot_record_count:records.rows.length,
      approval_acknowledged:decision==="approved",
      ...(readinessReview?{readiness_checklist:readinessReview}:{}),
      record_count:records.rows.length,partial:records.truncated,
      matched_comparison_groups:comparisons.length,
      comparability_matrix:{
        schema:comparabilityMatrix.schema,
        pairs:comparabilityMatrix.pairs.map(pair=>({
          competitor:pair.competitor,status:pair.status,
          matched_series_count:pair.matched_series_count,reason_codes:pair.reason_codes
        }))
      },
      evidence_coverage:Object.fromEntries(evidence.fields.map(item=>[item.key,item.percent])),
      ...(findingReviewContext?{finding_investigation:findingReviewContext}:{})
    }
  }).select("audit_event_id,action,target_id,metadata,occurred_at").single());
  state.reportEvents.unshift(reviewEvent);
  assertWorkspaceContext(context);
  await openClientWorkflow(reportId);
  toast(decision==="approved"?"Internal analyst approval recorded with the current evidence checklist.":"Changes requested and recorded.");
}
async function recordGrowthPlan(form) {
  const context=captureWorkspaceContext();
  if(!context.orgId||!context.workspaceId||!context.userId)throw new Error("A signed-in workspace is required.");
  if(!["workspace_admin","analyst"].includes(state.currentMemberRole)) {
    throw new Error("Only a workspace admin or analyst can save a growth plan.");
  }
  const fd=new FormData(form);
  const reportId=String(fd.get("report_id")||"");
  const report=state.reports.find(item=>item.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
  if(!dataset)throw new Error("The source dataset for this report is no longer available.");
  await assertDatasetNotPendingDeletion(dataset,"save a growth plan for it",context);

  const plan=validateGrowthPlan({
    objective:fd.get("objective"),metric:fd.get("metric"),unit:fd.get("unit"),
    direction:fd.get("direction"),baseline:fd.get("baseline"),target:fd.get("target"),
    periodStart:fd.get("period_start"),periodEnd:fd.get("period_end"),
    evidenceObservation:fd.get("evidence_observation"),
    evidenceInterpretation:fd.get("evidence_interpretation"),
    evidenceLimitations:fd.get("evidence_limitations"),
    action:fd.get("action"),hypothesis:fd.get("hypothesis"),owner:fd.get("owner"),
    status:fd.get("status"),dueDate:fd.get("due_date"),reviewDate:fd.get("review_date")
  });
  const records=await fetchReportRows(dataset.dataset_id,10000,report.report_config);
  assertWorkspaceContext(context);
  if(records.truncated)throw new Error("The current evidence snapshot is incomplete. Reduce the dataset size or narrow the report scope before saving an evidence-linked growth plan.");
  if(!records.rows.length)throw new Error("This report has no observations. Import and review dataset evidence before saving a growth plan.");
  if(records.rows.some(row=>row?.data_scope==="synthetic_demo_only"||String(row?.source_reference||"").startsWith("SYNTHETIC-DEMO-NOT-REAL"))) {
    throw new Error("Synthetic demonstration rows cannot support an authenticated customer growth plan.");
  }
  const snapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows,records.importDiagnostics);
  assertWorkspaceContext(context);
  await assertDatasetNotPendingDeletion(dataset,"save a growth plan for it",context);
  const inserted=await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.growth.plan_saved",target_type:"saved_report",target_id:reportId,
    metadata:{
      growth_plan_schema:"sil/growth-plan/v1",plan,
      dataset_id:dataset.dataset_id,
      dataset_snapshot_sha256:snapshotHash,
      snapshot_schema:"sil/report-review-snapshot/v1",
      snapshot_record_count:records.rows.length,
      actor_role:state.currentMemberRole,
      interpretation_guardrail:"Analyst-authored interpretation and proposed action. This record does not independently verify source authenticity, usage rights, causality or expected revenue impact."
    }
  }).select("audit_event_id,action,target_type,target_id,metadata,occurred_at").single());
  assertWorkspaceContext(context);
  await openClientWorkflow(reportId);
  toast("Growth plan saved and linked to the current evidence snapshot.");
  return inserted;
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
  const confounders=String(fd.get("confounders")||"").trim();
  if(confounders.length>1200)throw new Error("Other-change notes must be 1,200 characters or fewer.");
  const customerValue=validateCustomerValueRecord({
    baselineActiveMinutes:fd.get("baseline_active_minutes"),
    silActiveMinutes:fd.get("sil_active_minutes"),
    silReviewMinutes:fd.get("sil_review_minutes"),
    measurementMethod:fd.get("measurement_method"),
    revisionCycles:fd.get("revision_cycles"),
    reconciliationCorrections:fd.get("reconciliation_corrections"),
    clientUsefulnessSource:fd.get("client_usefulness_source"),
    clientUsefulness:fd.get("client_usefulness"),
    decisionStatus:fd.get("decision_status"),
    repeatIntent:fd.get("repeat_intent"),
    notes:fd.get("customer_value_notes")
  });
  const planEventId=String(fd.get("growth_plan_event_id")||"").trim();
  let linkedPlan=null,linkedPlanEvent=null,assessment=null;
  let metricUnit=String(fd.get("unit")||"count");
  if(!["count","percent","currency"].includes(metricUnit))throw new Error("Choose a valid KPI unit.");

  if(planEventId) {
    if(!["workspace_admin","analyst"].includes(state.currentMemberRole)) {
      throw new Error("Only a workspace admin or analyst can record a linked growth outcome.");
    }
    const planEvents=await query(neon.from("audit_events").select("audit_event_id,action,target_type,target_id,metadata,occurred_at")
      .eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)
      .eq("audit_event_id",planEventId).eq("target_type","saved_report")
      .eq("target_id",reportId).eq("action","report.growth.plan_saved").limit(1));
    assertWorkspaceContext(context);
    linkedPlanEvent=planEvents[0]||null;
    const meta=linkedPlanEvent?.metadata||{};
    linkedPlan=meta.plan?.schema==="sil/growth-plan/v1"?meta.plan:null;
    if(!linkedPlan)throw new Error("The linked growth plan could not be verified in this workspace.");
    const dataset=state.datasets.find(item=>item.dataset_id===report.report_config?.dataset_id);
    if(!dataset||String(meta.dataset_id)!==String(dataset.dataset_id))throw new Error("The growth plan does not belong to this report's current dataset.");
    await assertDatasetNotPendingDeletion(dataset,"record an outcome for it",context);
    const records=await fetchReportRows(dataset.dataset_id,10000,report.report_config);
    assertWorkspaceContext(context);
    if(records.truncated)throw new Error("The current evidence snapshot is incomplete. Refresh or narrow the dataset before recording a linked outcome.");
    const currentSnapshotHash=await buildWorkflowSnapshotHash(report,dataset,records.rows,records.importDiagnostics);
    assertWorkspaceContext(context);
    if(meta.dataset_snapshot_sha256!==currentSnapshotHash) {
      throw new Error("The dataset changed after this growth plan was saved. Reopen the workflow, review the new evidence and save a fresh plan before recording the outcome.");
    }
    if(String(outcome.metric).trim().toLocaleLowerCase("en")!==String(linkedPlan.metric).trim().toLocaleLowerCase("en")) {
      throw new Error("The outcome KPI must match the KPI in the saved growth plan.");
    }
    if(Math.abs(outcome.baseline-Number(linkedPlan.baseline))>1e-9) {
      throw new Error("The outcome baseline must match the baseline in the saved growth plan.");
    }
    metricUnit=linkedPlan.unit;
    if(String(fd.get("unit")||metricUnit)!==metricUnit)throw new Error("The outcome KPI unit must match the saved growth plan.");
    assessment=assessGrowthOutcome(linkedPlan,outcome.current);
  }

  const difference=assessment?.difference??Number((outcome.current-outcome.baseline).toFixed(4));
  const percent=assessment?.relativeChange??(outcome.baseline>0?Number((difference/outcome.baseline*100).toFixed(2)):null);
  assertWorkspaceContext(context);
  await query(neon.from("audit_events").insert({
    org_id:context.orgId,workspace_id:context.workspaceId,actor_subject:context.userId,
    action:"report.outcome.recorded",target_type:"saved_report",target_id:reportId,
    metadata:{
      outcome_schema:"sil/client-outcome/v1",...outcome,measured_on:outcome.measuredOn,
      metric_unit:metricUnit,absolute_change:difference,percent_change:percent,
      ...(assessment?{
        growth_plan_event_id:linkedPlanEvent.audit_event_id,
        growth_plan_snapshot_sha256:linkedPlanEvent.metadata.dataset_snapshot_sha256,
        target:assessment.target,target_reached:assessment.targetReached,
        direction:assessment.direction,movement:assessment.movement,
        percentage_point_change:metricUnit==="percent"?difference:null
      }:{}),
      confounders,
      ...(customerValue?{customer_value_schema:"sil/customer-value-ledger/v1",customer_value:customerValue}:{}),
      evidence_type:"client_reported_first_party_kpi",
      attribution_note:"This is a reported before/after measurement. It does not establish that the report or action caused the change."
    }
  }).select("audit_event_id").single());
  assertWorkspaceContext(context);
  await openClientWorkflow(reportId);
  toast(linkedPlanEvent?"Outcome recorded and linked to the current growth plan.":"Client outcome recorded in the private audit history.");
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

const workspaceCommandDialog = $("workspaceCommandDialog");
const workspaceCommandSearch = $("workspaceCommandSearch");
const workspaceCommandList = $("workspaceCommandList");
let workspaceCommandResults = [];
let workspaceCommandSelection = 0;

function buildWorkspaceCommandCatalog(queryText="") {
  const queryTextLower=queryText.trim().toLowerCase();
  const commands=[
    {id:"overview",title:"Open overview",detail:"Portfolio summary and next steps",group:"NAVIGATE",icon:"◫",type:"navigate",tab:"overview",keywords:"home dashboard"},
    {id:"clients",title:"Open clients",detail:"Browse brands and customer records",group:"NAVIGATE",icon:"▦",type:"navigate",tab:"clients",keywords:"customers accounts"},
    {id:"data",title:"Open Data Studio",detail:"Datasets, imports, metric dictionary and retention",group:"NAVIGATE",icon:"⌘",type:"navigate",tab:"data",keywords:"csv upload evidence metrics"},
    {id:"reports",title:"Open reports",detail:"Briefs, analyst review and client delivery",group:"NAVIGATE",icon:"▤",type:"navigate",tab:"reports",keywords:"intelligence passport"},
    {id:"monitoring",title:"Open monitoring",detail:"Rules, alerts and review history",group:"NAVIGATE",icon:"⌁",type:"navigate",tab:"monitoring",keywords:"signals watch alerts"},
    {id:"api",title:"Open API & billing",detail:"Platform access and account plan",group:"PLATFORM",icon:"↗",type:"navigate",tab:"api",keywords:"subscription payments"},
    {id:"add-client",title:"Add a client",detail:"Create a client record in this workspace",group:"CREATE",icon:"＋",type:"focus",tab:"clients",target:'#clientForm input[name="name"]',keywords:"brand customer account"},
    {id:"create-dataset",title:"Create a dataset",detail:"Set ownership, client scope and retention",group:"CREATE",icon:"＋",type:"focus",tab:"data",target:'#datasetForm input[name="name"]',keywords:"collection csv data"},
    {id:"create-report",title:"Create a report brief",detail:state.datasets.length?"Start a saved research brief":"Create a dataset first",group:"CREATE",icon:"＋",type:"focus",tab:"reports",target:'#reportForm input[name="report_name"]',disabled:!state.datasets.length,keywords:"brief research report"}
  ];
  if(state.datasets.length){
    commands.push({id:"import-csv",title:"Import aggregate CSV",detail:"Choose a dataset and review the local preflight",group:"DATA",icon:"↑",type:"focus",tab:"data",target:'#importForm input[type="file"][name="file"]',keywords:"upload csv spreadsheet"});
  } else {
    commands.push({id:"import-csv",title:"Import aggregate CSV",detail:"Create a dataset before importing",group:"DATA",icon:"↑",type:"navigate",tab:"data",disabled:true,keywords:"upload csv spreadsheet"});
  }

  if(queryTextLower.length>=2){
    state.clients.filter(item=>String(item.name||"").toLowerCase().includes(queryTextLower))
      .slice(0,8).forEach(item=>commands.push({
        id:"record-client-"+item.client_id,title:item.name,detail:[item.industry,item.market_region].filter(Boolean).join(" · ")||"Client record",
        group:"CLIENT",icon:"▦",type:"record",tab:"clients",recordType:"client",recordId:String(item.client_id)
      }));
    state.datasets.filter(item=>String(item.name||"").toLowerCase().includes(queryTextLower))
      .slice(0,8).forEach(item=>commands.push({
        id:"record-dataset-"+item.dataset_id,title:item.name,detail:"Dataset · "+String(item.dataset_kind||"customer-owned"),
        group:"DATASET",icon:"⌘",type:"record",tab:"data",recordType:"dataset",recordId:String(item.dataset_id)
      }));
    state.reports.filter(item=>!isMonitoringRule(item)&&String(item.report_name||"").toLowerCase().includes(queryTextLower))
      .slice(0,8).forEach(item=>commands.push({
        id:"record-report-"+item.report_id,title:item.report_name,detail:"Report · "+String(item.report_status||"draft"),
        group:"REPORT",icon:"▤",type:"record",tab:"reports",recordType:"report",recordId:String(item.report_id)
      }));
  }
  return commands.filter(item=>{
    if(!queryTextLower)return true;
    return [item.title,item.detail,item.group,item.keywords||""].join(" ").toLowerCase().includes(queryTextLower)
      || item.type==="record";
  }).slice(0,30);
}
function setWorkspaceCommandSelection(index){
  const options=Array.from(workspaceCommandList.querySelectorAll("[data-workspace-command-index]"));
  if(!options.length){workspaceCommandSelection=0;workspaceCommandSearch.removeAttribute("aria-activedescendant");return;}
  workspaceCommandSelection=(index+options.length)%options.length;
  options.forEach((option,i)=>option.setAttribute("aria-selected",String(i===workspaceCommandSelection)));
  workspaceCommandSearch.setAttribute("aria-activedescendant",options[workspaceCommandSelection].id);
}
function renderWorkspaceCommandList(queryText=""){
  workspaceCommandResults=buildWorkspaceCommandCatalog(queryText);
  workspaceCommandList.innerHTML=workspaceCommandResults.length
    ?workspaceCommandResults.map((item,index)=>
      '<button class="ag-command-option" id="ag-command-option-'+index+'" type="button" role="option" aria-selected="'+String(index===0)+'" data-workspace-command-index="'+index+'" '+(item.disabled?'disabled':'')+'>'+
      '<span class="ag-command-option-icon" aria-hidden="true">'+esc(item.icon)+'</span>'+
      '<span class="ag-command-option-copy"><b>'+esc(item.title)+'</b><small>'+esc(item.detail)+'</small></span>'+
      '<span class="ag-command-option-group">'+esc(item.group)+'</span></button>'
    ).join("")
    :'<div class="ag-command-empty"><b>No matching workspace results</b><span>Try a client, dataset, report or “CSV”.</span></div>';
  setWorkspaceCommandSelection(0);
}
function openWorkspaceCommandPalette(){
  if(!state.user||!state.workspace||!workspaceCommandDialog||workspaceCommandDialog.open)return;
  if(typeof workspaceCommandDialog.showModal!=="function"){toast("Quick actions are not supported in this browser.",true);return;}
  workspaceCommandDialog.showModal();
  workspaceCommandSearch.value="";
  renderWorkspaceCommandList();
  $("workspaceCommandTrigger").setAttribute("aria-expanded","true");
  workspaceCommandSearch.focus();
}
function closeWorkspaceCommandPalette(){
  if(workspaceCommandDialog?.open)workspaceCommandDialog.close();
}
function executeWorkspaceCommand(index){
  const command=workspaceCommandResults[index];
  if(!command||command.disabled)return;
  closeWorkspaceCommandPalette();
  navTo(command.tab);
  requestAnimationFrame(()=>{
    if(command.type==="focus"){
      const target=document.querySelector(command.target);
      if(target){target.focus({preventScroll:true});target.scrollIntoView({behavior:"smooth",block:"center"});}
      else toast(command.id==="create-report"?"Create a dataset first to start a report brief.":"That action is not available in the current workspace.",true);
      return;
    }
    if(command.type==="record"){
      const row=Array.from(document.querySelectorAll("[data-palette-record]"))
        .find(item=>item.dataset.paletteRecord===command.recordType&&item.dataset.paletteId===command.recordId);
      if(row){
        row.classList.remove("ag-command-match");
        void row.offsetWidth;
        row.classList.add("ag-command-match");
        row.scrollIntoView({behavior:"smooth",block:"center"});
        row.focus({preventScroll:true});
      }else toast("That record is not available in the current workspace. Refresh and try again.",true);
    }
  });
}
$("workspaceCommandTrigger").addEventListener("click",openWorkspaceCommandPalette);
$("workspaceCommandClose").addEventListener("click",closeWorkspaceCommandPalette);
workspaceCommandSearch.addEventListener("input",()=>renderWorkspaceCommandList(workspaceCommandSearch.value));
workspaceCommandSearch.addEventListener("keydown",event=>{
  if(event.key==="ArrowDown"){event.preventDefault();setWorkspaceCommandSelection(workspaceCommandSelection+1);}
  else if(event.key==="ArrowUp"){event.preventDefault();setWorkspaceCommandSelection(workspaceCommandSelection-1);}
  else if(event.key==="Enter"){event.preventDefault();executeWorkspaceCommand(workspaceCommandSelection);}
});
workspaceCommandList.addEventListener("click",event=>{
  const option=event.target.closest("[data-workspace-command-index]");
  if(option&&!option.disabled)executeWorkspaceCommand(Number(option.dataset.workspaceCommandIndex));
});
workspaceCommandDialog.addEventListener("click",event=>{
  if(event.target===workspaceCommandDialog)closeWorkspaceCommandPalette();
});
workspaceCommandDialog.addEventListener("close",()=>{
  const trigger=$("workspaceCommandTrigger");
  if(trigger){trigger.setAttribute("aria-expanded","false");if(!trigger.closest("[hidden]"))trigger.focus({preventScroll:true});}
});
const workspaceCommandPlatform=navigator.userAgentData?.platform||navigator.platform||"";
if(/Mac|iPhone|iPad/i.test(workspaceCommandPlatform))$("workspaceCommandShortcut").textContent="⌘ K";
document.addEventListener("keydown",event=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="k"&&!$("workspaceScreen").hidden){
    event.preventDefault();
    if(workspaceCommandDialog.open)closeWorkspaceCommandPalette();
    else openWorkspaceCommandPalette();
  }
});

function handleClick(event) {
  const mode=event.target.closest("[data-auth-mode]");
  if(mode){state.authMode=mode.dataset.authMode;renderAuthMode();return;}
  const tab=event.target.closest("[data-tab]");
  if(tab){navTo(tab.dataset.tab);return;}
  const action=event.target.closest("[data-action]");
  if(!action)return;
  const name=action.dataset.action;
  if(name==="open-client-details")renderClientDetails(action.dataset.id);
  if(name==="open-dataset-details")openDatasetDetails(action.dataset.id).catch(error=>toast(error.message||"Could not assess this dataset.",true));
  if(name==="close-record-detail"){const panel=$(action.dataset.panel);if(panel){panel.hidden=true;if(panel.id==="datasetDetailPanel")datasetEvidenceSequence++;}}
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
  if(name==="open-client-workflow")openClientWorkflow(action.dataset.id).catch(e=>toast(e.message||"Could not open client workflow.",true));
  if(name==="investigate-evidence-node")refreshEvidenceInvestigation(action.dataset.nodeId||"");
  if(name==="prepare-finding-review")prepareFindingReview(action.dataset.nodeId||"").catch(error=>toast(error.message||"Could not prepare finding review.",true));
  if(name==="clear-evidence-investigation")refreshEvidenceInvestigation("");
  if(name==="close-report-history"){const panel=$("reportHistoryPanel");if(panel)panel.hidden=true;state.evidenceInvestigation=null;}
  if(name==="billing-start") startAgencySubscription().catch(e=>toast(e.message||"Checkout could not start.",true));
  if(name==="billing-cancel") cancelAgencySubscription().catch(e=>toast(e.message||"Cancellation failed.",true));
}
document.addEventListener("click",handleClick);
document.addEventListener("submit",async event=>{
  const form=event.target;
  if(!["authForm","otpForm","setupForm","clientForm","datasetForm","retentionPolicyForm","importForm","evidencePackForm","reportForm","monitorRuleForm","monitorStagingBridgeForm","analystReviewForm","outcomeForm"].includes(form.id)&&!form.dataset.monitoringForm&&!form.dataset.lifecycleForm)return;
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
    } else if(form.id==="evidencePackForm") {
      const btn=form.querySelector("#evidencePackSubmitButton");
      const file=form.querySelector('input[type="file"][name="file"]')?.files?.[0];
      const datasetId=String(form.querySelector('select[name="dataset_id"]')?.value||"");
      if(!activeEvidencePackPreflight||activeEvidencePackPreflight.file!==file||activeEvidencePackPreflight.datasetId!==datasetId)throw new Error("Select and verify an analyst handoff before importing.");
      if(!form.querySelector("#evidencePackReviewConfirmed")?.checked)throw new Error("Confirm that you reviewed the handoff, target dataset and import permission.");
      assertWorkspaceContext(activeEvidencePackPreflight.workspaceContext);
      setBusy(btn,true,"Importing verified observations…");
      await importCSV(form,activeEvidencePackPreflight);
      activeEvidencePackPreflight=null;evidencePackSequence++;
      setBusy(btn,false);
    } else if(form.id==="reportForm") await createReport(form);
    else if(form.id==="monitorRuleForm") await createMonitoringRule(form);
    else if(form.id==="monitorStagingBridgeForm") await submitMonitoringBridgeRule(form);
    else if(form.id==="analystReviewForm") await recordAnalystReview(form);
    else if(form.id==="growthPlanForm") await recordGrowthPlan(form);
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
if (!AUTH_ORIGIN_ALLOWED) {
  const panel = $("authScreen");
  if (panel) {
    panel.innerHTML = `
      <div class="ag-auth-intro">
        <div class="ag-kicker">PUBLIC STATIC PREVIEW</div>
        <h2>Explore the workflow. <span>Keep live workspaces protected.</span></h2>
        <p>This public preview is separate from the authenticated pilot. Account creation, sign-in, workspace reads and customer-data writes are disabled on this origin.</p>
        <div class="ag-value-list">
          <div><b>01</b><span>Explore the product demo and fictional sample reports</span></div>
          <div><b>02</b><span>Try browser-local tools with non-confidential test information</span></div>
          <div><b>03</b><span>Keep customer work inside the protected Agency Desk</span></div>
        </div>
      </div>
      <div class="ag-panel ag-auth-panel" id="publicPreviewOnly" role="status">
        <div class="ag-panel-heading">
          <div><span class="ag-kicker">READ-ONLY PREVIEW</span><h3>Workspace access is disabled here.</h3></div>
          <span class="ag-panel-mark">↗</span>
        </div>
        <p class="ag-auth-foot">This host does not contact Neon Auth or the customer Data API. Use only fictional or non-confidential information on this public site.</p>
        <a class="ag-button ag-button-primary ag-button-full" href="https://sil-agency-ui-preview.vercel.app/agency.html">Open the protected Agency Desk <span aria-hidden="true">↗</span></a>
        <div class="ag-beta-note"><span>i</span><p>Invited pilot users must sign in on the protected Agency Desk origin. No customer data is stored or accessed from this static preview.</p></div>
      </div>`;
  }
  $("signOutButton").hidden = true;
  showSection("auth");
} else {
  (async()=>{
    try {
      $("authForm").hidden=false;$("otpForm").hidden=true;renderAuthMode();
      await refreshSession();
    } catch(error) {
      showSection("auth");
      toast(error.message||"Could not connect to the account service.",true);
    }
  })();
}
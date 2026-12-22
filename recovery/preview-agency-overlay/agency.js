import { createClient } from "https://esm.sh/@neon/neon-js@0.10.3?bundle";
import { buildReportInsights } from "./report-insights.js";
import { prepareCsvImport } from "./csv-preflight.js";
const RESEARCH_MODULE_BASE="https://social-intelligence-pplalf4aa-im-prakashs-projects.vercel.app/src/";
const RESEARCH_MODULE_LOADER_VERSION="1.2.0";
const RESEARCH_MODULE_ALLOWLIST=new Set(["research-workflow.js","research-dossier.js","analyst-audit.js","analyst-insights.js"]);
const RESEARCH_MODULE_MAX_BYTES=1024*1024;
const RESEARCH_MODULE_TIMEOUT_MS=12000;
let researchEngineLoadError=null;
async function readTextLimited(stream,maxBytes,label){
 const reader=stream.getReader(),chunks=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw new Error(label+" exceeds the decompressed response limit.");}chunks.push(value);}}
 finally{try{reader.releaseLock();}catch{}}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
}
async function fetchResearchModule(name){
 if(!RESEARCH_MODULE_ALLOWLIST.has(name))throw new Error("Unapproved research module: "+name);
 const controller=new AbortController();const timer=window.setTimeout(()=>controller.abort(),RESEARCH_MODULE_TIMEOUT_MS);let bytes;
 try{
  const response=await fetch(new URL(name+".gz",RESEARCH_MODULE_BASE),{cache:"no-store",mode:"cors",signal:controller.signal});
  if(!response.ok)throw new Error("Research module "+name+" returned HTTP "+response.status+".");
  const declared=Number(response.headers.get("content-length")||0);
  if(declared>RESEARCH_MODULE_MAX_BYTES)throw new Error("Research module "+name+" exceeds the response limit.");
  bytes=new Uint8Array(await response.arrayBuffer());
 }catch(error){if(controller.signal.aborted)throw new Error("Research module "+name+" timed out after "+RESEARCH_MODULE_TIMEOUT_MS+" ms.");throw error;}
 finally{window.clearTimeout(timer);}
 if(bytes.byteLength>RESEARCH_MODULE_MAX_BYTES)throw new Error("Research module "+name+" exceeds the response limit.");
 if(bytes[0]===0x1f&&bytes[1]===0x8b){
  if(typeof DecompressionStream!=="function")throw new Error("This browser cannot decompress the research modules.");
  return await readTextLimited(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),RESEARCH_MODULE_MAX_BYTES,name);
 }
 return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
}
async function loadResearchModules(){
 const [workflowSource,dossierSource,auditSource,insightsSource]=await Promise.all([
  fetchResearchModule("research-workflow.js"),fetchResearchModule("research-dossier.js"),
  fetchResearchModule("analyst-audit.js"),fetchResearchModule("analyst-insights.js")
 ]);
 const makeModuleUrl=source=>URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
 const auditUrl=makeModuleUrl(auditSource),insightsUrl=makeModuleUrl(insightsSource);
 const workflowText=workflowSource
  .replace(/from\s+(['"])\.\/analyst-audit\.js\1/g,"from "+JSON.stringify(auditUrl))
  .replace(/from\s+(['"])\.\/analyst-insights\.js\1/g,"from "+JSON.stringify(insightsUrl));
 const workflowUrl=makeModuleUrl(workflowText),dossierUrl=makeModuleUrl(dossierSource);
 try{
  const [workflow,dossier]=await Promise.all([import(workflowUrl),import(dossierUrl)]);
  for(const key of ["buildResearchWorkflow","renderResearchWorkflow"])if(typeof workflow[key]!=="function")throw new Error("Research workflow export "+key+" is missing.");
  for(const key of ["buildResearchDossier","renderResearchDossier"])if(typeof dossier[key]!=="function")throw new Error("Research dossier export "+key+" is missing.");
  if(typeof dossier.researchDossierMarkdown!=="function")throw new Error("Research dossier Markdown export is missing.");
  return {buildResearchWorkflow:workflow.buildResearchWorkflow,renderResearchWorkflow:workflow.renderResearchWorkflow,
   buildResearchDossier:dossier.buildResearchDossier,renderResearchDossier:dossier.renderResearchDossier,
   researchDossierMarkdown:dossier.researchDossierMarkdown};
 }finally{[workflowUrl,dossierUrl,auditUrl,insightsUrl].forEach(URL.revokeObjectURL);}
}
let researchEngine=null;
const researchEnginePromise=loadResearchModules().then(modules=>(researchEngineLoadError=null,researchEngine=modules))
 .catch(error=>(researchEngineLoadError=error,console.error("SIL research dossier modules are unavailable:",error),null));

const AUTH_URL = "https://ep-billowing-wind-biexk7kx.neonauth.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/auth";
const DATA_API_URL = "https://ep-billowing-wind-biexk7kx.apirest.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/rest/v1";
const neon = createClient({
  auth: { url: AUTH_URL },
  dataApi: { url: DATA_API_URL, options: { db: { schema: "sil" } } }
});

const state = {
  user: null, organization: null, workspace: null, sessionToken: "", tab: "overview",
  clients: [], datasets: [], metrics: [], imports: [], reports: [], sources: [],
  recordCount: 0, latestRecords: [], authMode: "signup", pendingEmail: "",
  membershipRoles: [], reviewerRole: "member", canReviewClaims: false, canAuthorizePublication: false
};
const REVIEWER_ROLE_KEYS = new Set(["reviewer","analyst","editor","workspace_admin","admin","owner"]);
const PUBLICATION_ROLE_KEYS = new Set(["workspace_admin","admin","owner"]);
const REQUIRED_DISTINCT_REVIEWERS = 2;
const $ = (id) => document.getElementById(id);
let activeCsvPreflight = null;
let csvPreflightSequence = 0;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch]));
function toResearchRows(sourceRows = []) {
  if (!Array.isArray(sourceRows)) throw new TypeError("Research source rows must be an array.");
  return sourceRows.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new TypeError("Research row " + index + " is not a record.");
    const rawValue = row.metric_value ?? row.value;
    const value = rawValue === null || rawValue === undefined || String(rawValue).trim() === "" ? null : Number(rawValue);
    return {...row,entity:String(row.entity_name ?? row.entity_key ?? row.entity ?? "Unspecified"),
      metric:String(row.metric_key ?? row.metric ?? ""),metric_key:String(row.metric_key ?? row.metric ?? ""),
      value,unit:String(row.metric_unit ?? row.unit ?? ""),metric_unit:String(row.metric_unit ?? row.unit ?? "")};
  });
}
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
async function loadWorkspace() {
  showSection("workspace");
  $("workspaceContent").innerHTML='<div class="ag-loading"><span class="ag-spinner"></span>Loading your organization…</div>';
  const orgs=await query(neon.from("organizations").select("*").order("created_at",{ascending:false}).limit(25));
  if(!orgs.length) { state.organization=null; state.workspace=null; renderSetup(); return; }
  state.organization=orgs[0];
  const workspaces=await query(neon.from("workspaces").select("*").eq("org_id",state.organization.org_id).order("created_at",{ascending:true}).limit(50));
  if(!workspaces.length) { state.workspace=null; renderSetup(); return; }
  state.workspace=workspaces[0];
  $("workspaceHeading").textContent=state.organization.name;
  $("workspaceCrumb").textContent=state.workspace.name;
  $("userEmailChip").textContent=state.user.email||"Signed in";
  const [clients,datasets,metrics,imports,reports,sources,records,orgMembershipRows,workspaceMembershipRows]=await Promise.all([
    query(neon.from("clients").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
    query(neon.from("datasets").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(250)),
    query(neon.from("metric_definitions").select("*").eq("active",true).order("display_name")),
    query(neon.from("dataset_imports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(30)),
    query(neon.from("saved_reports").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
    query(neon.from("source_connections").select("*").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).order("created_at",{ascending:false}).limit(50)),
    query(neon.from("dataset_records").select("record_id").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).limit(500)),
    query(neon.from("organization_members").select("member_role").eq("org_id",state.organization.org_id).eq("user_subject",state.user.id).limit(1)),
    query(neon.from("workspace_members").select("member_role").eq("org_id",state.organization.org_id).eq("workspace_id",state.workspace.workspace_id).eq("user_subject",state.user.id).limit(1))
  ]);
  state.membershipRoles=[String(orgMembershipRows[0]?.member_role||(state.organization.owner_subject===state.user.id?"owner":"")).toLowerCase(),
    String(workspaceMembershipRows[0]?.member_role||(state.workspace.created_by===state.user.id?"workspace_admin":"")).toLowerCase()].filter(Boolean);
  state.reviewerRole=state.membershipRoles.find(role=>PUBLICATION_ROLE_KEYS.has(role))||state.membershipRoles.find(role=>REVIEWER_ROLE_KEYS.has(role))||state.membershipRoles[0]||"member";
  state.canReviewClaims=state.membershipRoles.some(role=>REVIEWER_ROLE_KEYS.has(role));
  state.canAuthorizePublication=state.membershipRoles.some(role=>PUBLICATION_ROLE_KEYS.has(role));
  state.clients=clients; state.datasets=datasets; state.metrics=metrics; state.imports=imports; state.reports=reports; state.sources=sources;
  state.recordCount=records.length;
  renderWorkspace();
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
  activeCsvPreflight=null;csvPreflightSequence++;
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
  $("workspaceHeading").textContent=state.organization?.name||"Agency workspace";
  $("workspaceCrumb").textContent=state.workspace?.name||"Workspace";
  $("userEmailChip").textContent=state.user?.email||"Signed in";
  document.querySelectorAll(".ag-nav-item").forEach(btn=>btn.classList.toggle("active",btn.dataset.tab===state.tab));
  const views={overview:renderOverview,clients:renderClients,data:renderDataStudio,reports:renderReports,api:renderApi};
  $("workspaceContent").innerHTML=(views[state.tab]||renderOverview)();
  if(state.tab==="api") refreshBillingStatus();
}
function renderOverview() {
  const readyImports=state.imports.filter(x=>x.import_status==="completed").length;
  const pendingSources=state.sources.filter(x=>x.permission_status!=="authorized").length;

  const setupSteps=[
    {title:"Add your first client",copy:"Create the client record that will own the reporting work.",done:state.clients.length>0,action:"go-clients"},
    {title:"Create a dataset",copy:"Give the authorized aggregate export a clear scope and reporting period.",done:state.datasets.length>0,action:"go-data"},
    {title:"Import and validate a CSV",copy:"Review accepted, duplicate and rejected rows before reporting.",done:readyImports>0,action:"go-data"},
    {title:"Save a report brief",copy:"Choose a dataset and define the client report you want to generate.",done:state.reports.length>0,action:"go-reports"}
  ];
  const setupDone=setupSteps.filter(step=>step.done).length;
  const setupPercent=Math.round(setupDone/setupSteps.length*100);
  const onboardingHtml='<div class="ag-section-card ag-onboarding"><div class="ag-section-title"><div><h4>Your first evidence-backed report</h4><small>'+setupDone+' of '+setupSteps.length+' setup steps complete</small></div><span class="ag-pill">'+setupDone+'/'+setupSteps.length+'</span></div><div class="ag-onboard-track"><span style="width:'+setupPercent+'%"></span></div><div class="ag-onboard-list">'+setupSteps.map((step,index)=>'<div class="ag-onboard-step '+(step.done?'is-done':'')+'"><span class="ag-onboard-index">'+(step.done?'&#10003;':String(index+1).padStart(2,"0"))+'</span><div><b>'+esc(step.title)+'</b><small>'+esc(step.copy)+'</small></div><button class="ag-button ag-button-quiet" data-action="'+step.action+'" type="button">'+(step.done?'Review':'Continue')+' &rarr;</button></div>').join("")+'</div><p class="ag-help">When these are complete, open Reports and choose Generate + passport to create the client-facing deliverable.</p></div>';
  return `
    <div class="ag-view-head"><div><h3>Workspace overview</h3><p>Your client portfolio, structured datasets and recent research activity.</p></div><span class="ag-pill">PRIVATE WORKSPACE</span></div>
    <div class="ag-card-grid">
      ${statCard("CLIENTS",state.clients.length,"Managed in this workspace")}
      ${statCard("DATASETS",state.datasets.length,"Customer-owned collections")}
      ${statCard("OBSERVATIONS",state.recordCount>=500?"500+":String(state.recordCount),state.recordCount>=500?"At least 500 loaded; more may exist":"Stored aggregate records")}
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
${onboardingHtml}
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
  const dsRows=state.datasets.map(d=>'<tr><td><b>'+esc(d.name)+'</b><small>'+esc(d.dataset_kind)+' · '+esc(d.status)+'</small></td><td>'+esc(d.client_id? (state.clients.find(c=>c.client_id===d.client_id)?.name||"Client"):"Workspace")+'</td><td>'+formatDate(d.created_at)+'</td><td><button class="ag-button ag-button-quiet" data-action="export-dataset" data-id="'+esc(d.dataset_id)+'" type="button">Export latest 500</button></td></tr>').join("");
  const importRows=state.imports.map(i=>{
    const datasetName=state.datasets.find(d=>d.dataset_id===i.dataset_id)?.name||"Dataset";
    const duplicateCount=Number(i.validation_report?.duplicate_rows_skipped||0);
    const statusClass=i.import_status==="completed"?"":"warn";
    return '<tr><td><b>'+esc(i.file_name)+'</b><small>'+esc(datasetName)+' · '+formatDate(i.created_at)+'</small></td><td><span class="ag-pill '+statusClass+'">'+esc(i.import_status)+'</span></td><td>'+Number(i.imported_rows||0)+'</td><td>'+duplicateCount+'</td><td>'+Number(i.rejected_rows||0)+'</td></tr>';
  }).join("");
  return `
    <div class="ag-view-head"><div><h3>Data studio</h3><p>Create structured datasets and import customer-owned aggregate metrics.</p></div><span class="ag-pill">SCHEMA VALIDATED</span></div>
    <div class="ag-import-note"><span>✳</span><div><b>Upload aggregate data only.</b> The import accepts a normalized CSV template. Unknown columns are discarded; raw post text, captions, comments, passwords and access tokens are never saved. Imported rows are marked customer-owned and are not treated as independently verified. <button class="ag-text-button" type="button" data-action="download-demo-csv">Download synthetic demo CSV ↓</button> <span class="ag-help">18 fabricated rows for workflow testing only; not real performance data.</span></div></div>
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
        ${state.datasets.length?'<form id="importForm"><label class="ag-field">Target dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><div class="ag-field"><label for="csvImportFile">CSV file</label><div class="ag-drop"><input id="csvImportFile" type="file" name="file" accept=".csv,text/csv" required><div class="ag-help" style="margin-top:8px">Choose a file to run a local preflight. Nothing is imported until you review and confirm.</div></div></div><div id="csvPreflight" class="ag-csv-preflight" hidden aria-live="polite"></div><div class="ag-form-actions"><button class="ag-text-button" type="button" data-action="download-template">Download CSV template ↓</button><button class="ag-button ag-button-primary" id="importSubmitButton" type="submit" disabled>Review a CSV first</button></div></form>':empty("Create a dataset first","Once you create a dataset, this panel will let you import an aggregate CSV.")}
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
function renderReports() {
  const rows=state.reports.map(r=>'<tr><td><b>'+esc(r.report_name)+'</b><small>'+esc(r.report_type)+'</small></td><td>'+esc(r.report_status)+'</td><td>'+formatDate(r.created_at)+'</td><td>'+esc(r.report_config?.dataset_name||"—")+'</td><td><div class="ag-report-actions"><button class="ag-button ag-button-primary" data-action="generate-report" data-id="'+esc(r.report_id)+'" type="button">Generate + passport ↓</button><button class="ag-button ag-button-quiet" data-action="view-report-history" data-id="'+esc(r.report_id)+'" type="button">Version history</button></div></td></tr>').join("");
  return `
    <div class="ag-view-head"><div><h3>Research reports</h3><p>Generate an Evidence Passport and inspect the private, append-only history of each report version.</p></div><span class="ag-pill">${state.reports.length} REPORTS</span></div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Create a report brief</h4><small>Saved as a draft</small></div>
      ${state.datasets.length?'<form id="reportForm" class="ag-inline-form"><label class="ag-field">Report name<input name="report_name" required placeholder="e.g. Monthly brand performance"></label><label class="ag-field">Report type<select name="report_type" class="ag-select"><option value="brand_performance">Brand performance</option><option value="competitor_intelligence">Competitor intelligence</option><option value="category_trends">Category trends</option><option value="creator_benchmark">Creator benchmark</option><option value="custom_research">Custom research</option></select></label><label class="ag-field span-two">Research question<textarea name="research_question" rows="2" placeholder="What changed, where, and what should the analyst investigate?"></textarea></label><label class="ag-field span-two">Dataset<select name="dataset_id" class="ag-select" required>'+datasetOptions()+'</select></label><div class="span-two ag-form-actions"><span class="ag-help">The saved question guides the evidence review, claim register and competing-hypothesis dossier.</span><button class="ag-button ag-button-primary" type="submit">Save report brief →</button></div></form>':empty("No dataset available","Create a dataset in Data Studio before saving a report brief.")}
    </div>
    <div class="ag-section-card"><div class="ag-section-title"><h4>Saved report briefs</h4><small>Configuration and status</small></div>
      ${rows?'<div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Report</th><th>Status</th><th>Created</th><th>Dataset</th><th>Actions</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty("No saved reports","Create a report brief to store the scope and dataset for future analysis.")}
    </div>
    <div class="ag-section-card" id="reportHistoryPanel" hidden aria-live="polite"></div>`;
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
  const cards=[["Valid unique rows",s.validUniqueRows],["Repeated in file",s.duplicateRowsInFile],["Rejected rows",s.rejectedRows],["Rows reviewed",s.totalRows]];
  const summary=cards.map(([label,value])=>'<div class="ag-preflight-stat"><small>'+esc(label)+'</small><b>'+Number(value).toLocaleString("en-IN")+'</b></div>').join("");
  const alerts=s.alerts.map(a=>'<div class="ag-preflight-alert '+esc(a.severity)+'"><b>'+esc(a.title)+'</b><span>'+esc(a.detail)+'</span></div>').join("");
  const rows=s.previewRows.map(r=>'<tr><td>'+r.line+'</td><td>'+esc(r.platform)+'</td><td>'+esc(r.entity)+'</td><td>'+esc(r.metric)+'</td><td>'+esc(r.value)+' '+esc(r.unit)+'</td><td>'+esc(r.period)+'</td><td>'+esc(r.source)+'</td></tr>').join("");
  const errors=review.errors.slice(0,12).map(e=>'<li>'+esc(e)+'</li>').join("");
  const canProceed=s.validUniqueRows+s.duplicateRowsInFile>0;
  return '<div class="ag-preflight-head"><div><span class="ag-kicker">LOCAL CSV PREFLIGHT</span><h4>Review before import</h4><p>'+esc(file.name)+' / '+(file.size/1024).toFixed(1)+' KB / parsed in this browser</p></div><span class="ag-pill '+(s.rejectedRows?'warn':'')+'">'+(s.rejectedRows?'REVIEW REQUIRED':'SCHEMA CHECK COMPLETE')+'</span></div>'+
    '<div class="ag-preflight-stats">'+summary+'</div>'+(alerts?'<div class="ag-preflight-alerts">'+alerts+'</div>':'<div class="ag-preflight-alert info"><b>No structural issues detected</b><span>Required fields passed the import rules. Source truth and rights still require your own verification.</span></div>')+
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
document.addEventListener("change",event=>{
  const form=event.target.closest("#importForm");if(!form)return;
  if(event.target.matches('input[type="file"][name="file"]')||event.target.matches('select[name="dataset_id"]')){previewCsvSelection(form);return;}
  if(event.target.id==="importReviewConfirmed")updateImportReviewButton(form);
});
async function importCSV(form,preflight) {
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||"");
  const file=fd.get("file");
  if(!file||!file.name) throw new Error("Choose a CSV file.");
  if(file.size>5*1024*1024) throw new Error("CSV files are limited to 5 MB in this beta.");
  const originalCsvText=await file.text();
  const dataset=state.datasets.find(x=>x.dataset_id===datasetId);
  if(!dataset) throw new Error("Select a valid dataset.");
  if(!preflight||preflight.file!==file||preflight.datasetId!==datasetId||preflight.originalCsvText!==originalCsvText)throw new Error("The selected file or dataset changed after review. Please run the preflight again.");
  const csvText=preflight.csvText;
  const {rawRows,prepared,errors,duplicateRowsInFile}=preflight.review;
  const importHash=await sha256(csvText);
  const validRowsBeforeDatabaseCheck=prepared.length+duplicateRowsInFile;
  const alreadyPresent=new Set();
  for(let i=0;i<prepared.length;i+=100){
    const fingerprints=prepared.slice(i,i+100).map(record=>record.record_fingerprint);
    const existing=await query(neon.from("dataset_records").select("record_fingerprint").eq("dataset_id",dataset.dataset_id).in("record_fingerprint",fingerprints));
    for(const record of existing) alreadyPresent.add(record.record_fingerprint);
  }
  const alreadyImportedRows=alreadyPresent.size;
  const newRecords=prepared.filter(record=>!alreadyPresent.has(record.record_fingerprint));
  prepared.length=0; prepared.push(...newRecords);
  const duplicateRowsSkipped=duplicateRowsInFile+alreadyImportedRows;
  const importRow=await query(neon.from("dataset_imports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,
    client_id:dataset.client_id||null,dataset_id:dataset.dataset_id,created_by:state.user.id,
    file_name:file.name.slice(0,240),file_sha256:importHash,file_format:"csv",
    import_status:"queued",total_rows:rawRows.length,imported_rows:0,rejected_rows:errors.length,
    validation_report:{
      valid_rows:validRowsBeforeDatabaseCheck,
      new_rows:prepared.length,
      duplicate_rows_in_file:duplicateRowsInFile,
      duplicate_rows_already_in_dataset:alreadyImportedRows,
      duplicate_rows_skipped:duplicateRowsSkipped,
      rejected_rows:errors.length,
      preview_errors:errors.slice(0,20),
      raw_csv_not_stored:true
    }
  }).select("*").single());
  if(!prepared.length){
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
    }).eq("import_id",importRow.import_id).select("import_id"));
    await loadWorkspace();navTo("data");
    toast("Nothing new to import. "+duplicateRowsSkipped+" duplicate rows were skipped and "+errors.length+" invalid rows were rejected.");
    return;
  }
  let imported=0;
  try {
    for(let i=0;i<prepared.length;i+=100){
      const batch=prepared.slice(i,i+100).map(r=>({...r,import_id:importRow.import_id}));
      const inserted=await query(neon.from("dataset_records").insert(batch).select("record_id"));
      imported+=inserted.length;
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
    }).eq("import_id",importRow.import_id).select("import_id"));
  } catch(error) {
    await neon.from("dataset_imports").update({
      import_status:"failed",imported_rows:imported,rejected_rows:errors.length,
      validation_report:{
        reason:error.message,
        imported_rows:imported,
        duplicate_rows_skipped:duplicateRowsSkipped,
        rejected_rows:errors.length,
        partial_import_failure:true
      }
    }).eq("import_id",importRow.import_id);
    throw new Error("Import stopped after "+imported+" rows: "+error.message);
  }
  await loadWorkspace(); navTo("data");
  toast("Imported "+imported+" new records. "+duplicateRowsSkipped+" duplicates skipped; "+errors.length+" invalid rows rejected.");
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
async function exportDataset(datasetId) {
  const dataset=state.datasets.find(x=>x.dataset_id===datasetId);
  const rows=await query(neon.from("dataset_records").select("platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,sample_size,data_scope,rights_status,collection_method,source_reference").eq("dataset_id",datasetId).order("period_start",{ascending:false}).limit(500));
  const headers=["platform","entity_type","entity_name","entity_key","topic_key","metric_key","metric_value","metric_unit","period_start","period_end","observed_at","sample_size","data_scope","rights_status","collection_method","source_reference"];
  const csv=[headers.join(","),...rows.map(r=>headers.map(h=>'"'+String(r[h]??"").replace(/"/g,'""')+'"').join(","))].join("\n");
  downloadFile(slugify(dataset?.name||"dataset")+"-latest-500.csv",csv,"text/csv;charset=utf-8");
  toast("Exported "+rows.length+" records with metric and source metadata.");
}

async function fetchReportRows(datasetId,cap=10000) {
  const fields="record_id,record_fingerprint,import_id,source_connection_id,platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,collected_at,sample_size,data_scope,collection_method,coverage_note,quality_score,quality_flags,rights_status,permitted_uses,license_reference,source_reference,raw_content_retained,expires_at,created_at";
  const rows=[];
  const pageSize=500;
  for(let offset=0;offset<cap;offset+=pageSize){
    const page=await query(neon.from("dataset_records").select(fields)
      .eq("dataset_id",datasetId)
      .order("period_start",{ascending:false})
      .order("observed_at",{ascending:false})
      .range(offset,Math.min(offset+pageSize,cap)-1));
    rows.push(...page);
    if(page.length<pageSize) return {rows,truncated:false};
  }
  return {rows,truncated:true};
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
async function buildEvidencePassport(report,dataset,client,rows,truncated) {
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
  const imports=await query(neon.from("dataset_imports")
    .select("import_id,file_name,file_sha256,file_format,import_status,total_rows,imported_rows,rejected_rows,validation_report,retention_expires_at,created_at,completed_at")
    .eq("dataset_id",dataset.dataset_id)
    .order("created_at",{ascending:false}).limit(100));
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
    reporting_period:{start:periods[0]||null,end:periods[periods.length-1]||null,distinct_periods:uniqueValues(rows.map(r=>String(r.period_start||"")+" / "+String(r.period_end||""))).length},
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
      {step:"Monthly view",detail:"Monthly groupings use period_start month and preserve platform, metric, unit, scope and method. At most 250 grouped month rows are displayed."},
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
function buildReportHtml(report,dataset,client,rows,truncated,passport,workflow,dossier) {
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
  const movementRows=insights.movements.map(item=>{
    const delta=(item.delta>0?"+":"")+reportNumber(item.delta)+" "+item.unit;
    const change=item.percentChange===null?"Not calculated":(item.percentChange>0?"+":"")+reportNumber(item.percentChange)+"%";
    return '<tr><td><b>'+h(metricNames.get(item.metricKey)||item.metricKey)+'</b><small>'+h(item.platform)+' / '+h(item.scope)+'</small></td><td>'+h(item.firstMonth)+' to '+h(item.latestMonth)+'</td><td>'+reportNumber(item.startMean)+' '+h(item.unit)+' to '+reportNumber(item.latestMean)+' '+h(item.unit)+'</td><td><b>'+h(delta)+'</b><small>'+h(change)+' relative change</small></td><td>'+item.startCount+' to '+item.latestCount+'</td></tr>';
  }).join("");
  const evidenceReviewHtml='<section class="section evidence-review"><div class="brief-intro"><div><div class="eyebrow">QUALITY CONTROL / REPORT INTERPRETATION</div><h2>Evidence review</h2><p>Start here before interpreting or sharing this report. These checks describe the metadata supplied with the observations; they do not certify source truth.</p></div><div class="brief-stamp"><b>Customer-supplied data</b><span>Source authenticity not independently verified</span></div></div><div class="brief-columns"><div class="brief-panel"><h3>Evidence metadata coverage</h3><p>Presence checks across the '+insights.total.toLocaleString("en-IN")+' included observation records.</p><div class="coverage-list">'+coverageHtml+'</div></div><div class="brief-panel"><h3>Review before sharing</h3><div class="review-list">'+warningsHtml+'</div><p class="brief-footnote">A complete metadata record can still contain inaccurate or unrepresentative data. Confirm source rights and client-sharing permission independently.</p></div></div><div class="brief-panel movement-panel"><h3>Observed movement within comparable groups</h3><p>Earliest and latest available monthly means are compared only within the same platform, metric, unit, data scope and collection method. Change is descriptive, not a performance verdict.</p><div class="table-wrap"><table><thead><tr><th>Metric group</th><th>Periods</th><th>Observed mean</th><th>Difference</th><th>Rows in first to last month</th></tr></thead><tbody>'+(movementRows||'<tr><td colspan="5">No metric group has two or more distinct monthly observations. A single period is not treated as a trend.</td></tr>')+'</tbody></table></div></div></section>';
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
  const dossierJson=JSON.stringify(dossier).replace(/</g,"\\u003c");
  const dossierMarkdownLines=researchEngine.researchDossierMarkdown(dossier);
  const dossierMarkdown=Array.isArray(dossierMarkdownLines)?dossierMarkdownLines.join("\n"):String(dossierMarkdownLines??"");
  const dossierMarkdownJson=JSON.stringify(dossierMarkdown).replace(/</g,"\\u003c");
  const researchSectionHtml='<style>.ag-analyst-section{margin:24px 0;padding:20px;border:1px solid #dfe7e4;border-radius:14px;background:#fbfcfb}.ag-analyst-section h4{font-size:16px;margin:0}.ag-analyst-section h5{font-size:12px;margin:18px 0 8px;color:#52665d;text-transform:uppercase;letter-spacing:.06em}.ag-analyst-meta{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.ag-analyst-meta span{padding:8px 10px;border:1px solid #e2e8e4;border-radius:8px;background:#fff;font-size:10px}.ag-analyst-warning{display:grid;gap:4px;padding:11px 12px;margin:8px 0;border:1px solid #e2e8e4;border-left:3px solid #9a9a69;border-radius:8px;background:#fff;font-size:11px}.ag-analyst-warning.hold{border-left-color:#b86e4c;background:#fff8f4}.ag-analyst-warning small,.ag-analyst-caution{color:#66736e;font-size:10px}.ag-analyst-coverage{display:grid;gap:10px}.ag-analyst-coverage-row{display:flex;justify-content:space-between;gap:18px;border-bottom:1px solid #edf0ed;padding:7px 0;font-size:11px}.ag-analyst-coverage-row small{display:block;color:#758078;font-size:9px}.ag-analyst-coverage-value{text-align:right;min-width:130px}.ag-analyst-meter{height:5px;background:#eef1ee;border-radius:99px;margin:4px 0;overflow:hidden}.ag-analyst-meter span{display:block;height:100%;background:#688a70}.ag-analyst-table-wrap{overflow:auto}.ag-analyst-table{width:100%;font-size:10px;border-collapse:collapse}.ag-analyst-table th,.ag-analyst-table td{padding:7px;border-bottom:1px solid #e7ece8}.ag-analyst-checks{font-size:11px;padding-left:20px}.ag-analyst-checks li{margin:5px 0}.ag-dossier-export{margin:12px 0}.ag-dossier-export button{background:#244a35;color:#fff;border:0;border-radius:7px;padding:10px 14px;font-weight:700;cursor:pointer}</style>'+researchEngine.renderResearchWorkflow(workflow)+researchEngine.renderResearchDossier(dossier)+'<section class="section ag-dossier-export"><h2>Research dossier file</h2><p>Download the claim register, competing hypotheses, anomaly investigations, evidence manifest and reproducibility details as JSON.</p><button id="downloadResearchDossier" type="button">Download research dossier (.json)</button><button id="downloadResearchDossierMarkdown" type="button">Download editable dossier (.md)</button></section><script type="application/json" id="silResearchDossierPayload">'+dossierJson+'</script><script type="application/json" id="silResearchDossierMarkdownPayload">'+dossierMarkdownJson+'</script>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(report.report_name)} · Social Intelligence Lab</title>
<style>
:root{font-family:Inter,Arial,sans-serif;color:#17212b;background:#f5f7f8}*{box-sizing:border-box}body{margin:0;padding:36px;line-height:1.5}.report-actions{display:flex;flex-wrap:wrap;gap:9px;margin:12px 0 16px}.report-actions button{border:1px solid #ccd8d1;background:#edf3ee;color:#244a35;border-radius:8px;padding:9px 12px;font-weight:700;cursor:pointer}.report-actions button:hover{background:#e1ebe3}@media print{body{padding:0;background:#fff}.page{max-width:none;border:0;border-radius:0;padding:0}.report-actions,.trace-action{display:none!important}.section,.evidence-review{break-inside:avoid}.table-wrap{overflow:visible}.table-wrap table{font-size:8px}}.page{max-width:1200px;margin:auto;background:#fff;padding:42px;border:1px solid #e0e7e9;border-radius:18px}.top{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #17212b;padding-bottom:22px}.eyebrow{font-size:11px;letter-spacing:.15em;text-transform:uppercase;color:#52706b;font-weight:800}.brand{font-size:12px;font-weight:800;letter-spacing:.12em}.top small,.muted{color:#62717a}.top h1{font-size:34px;line-height:1.15;margin:12px 0 8px}.meta{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}.stat{padding:16px;background:#f1f5f4;border:1px solid #e0e8e5;border-radius:12px}.stat small{display:block;color:#60716d;font-size:10px;letter-spacing:.1em;text-transform:uppercase}.stat b{display:block;font-size:23px;margin-top:6px}.evidence-review{padding:24px;border:1px solid #dce6df;border-radius:18px;background:#f8faf7}.brief-intro{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-bottom:18px}.brief-intro h2{font-size:24px;margin:7px 0}.brief-intro p{max-width:680px}.brief-stamp{min-width:190px;padding:13px 15px;border:1px solid #d9e5da;border-radius:10px;background:#fff}.brief-stamp b,.brief-stamp span{display:block}.brief-stamp b{font-size:11px;color:#315e4b}.brief-stamp span{font-size:10px;color:#69777a;margin-top:4px}.brief-columns{display:grid;grid-template-columns:1.15fr .85fr;gap:14px}.brief-panel{min-width:0;padding:17px;border:1px solid #e0e8e2;border-radius:12px;background:#fff}.brief-panel h3{font-size:14px;margin:0 0 5px}.brief-panel>p{margin:0 0 12px}.coverage-list{display:grid;gap:12px}.coverage-row{display:grid;grid-template-columns:1fr minmax(110px,150px);gap:12px;align-items:center}.coverage-copy b,.coverage-copy small,.coverage-value strong,.coverage-value small{display:block}.coverage-copy b{font-size:11px}.coverage-copy small,.coverage-value small{font-size:9px;color:#738078;margin-top:2px}.coverage-value{text-align:right}.coverage-value strong{font-size:10px}.coverage-meter{height:5px;background:#edf1ed;border-radius:99px;overflow:hidden;margin-top:5px}.coverage-meter span{display:block;height:100%;background:#668b70;border-radius:99px}.review-list{display:grid;gap:8px}.review-warning{padding:10px 11px;border:1px solid #e6e9e6;border-left:3px solid #82928a;border-radius:8px;background:#fbfcfa}.review-warning b,.review-warning span{display:block}.review-warning b{font-size:10px;margin-bottom:3px}.review-warning span{font-size:10px;color:#68756f}.review-warning.hold{border-left-color:#bd8051;background:#fffaf5}.review-warning.review{border-left-color:#9a9861;background:#fffdf4}.review-warning.context{border-left-color:#7892a1;background:#f8fbfc}.review-warning.note{border-left-color:#668b70;background:#f8fbf8}.brief-footnote{font-size:10px!important;color:#748078!important;margin:12px 0 0!important}.movement-panel{margin-top:14px}.movement-panel td small{display:block;color:#6d7973;margin-top:3px;font-size:9px}.movement-panel td b{font-size:11px}@media print{.evidence-review{background:#fff;border-color:#cbd5ce;padding:16px}.brief-panel{break-inside:avoid}.review-warning{break-inside:avoid}}@media(max-width:720px){.brief-intro{flex-direction:column}.brief-stamp{width:100%}.brief-columns{grid-template-columns:1fr}.coverage-row{grid-template-columns:1fr 110px}.evidence-review{padding:16px}.movement-panel .table-wrap{overflow:visible}.movement-panel table{font-size:9px}}.section{margin:30px 0}.section h2{font-size:17px;margin:0 0 12px}.section p,.note{font-size:12px;color:#52616a}.table-wrap{overflow:auto;border:1px solid #e3e9eb;border-radius:10px}table{border-collapse:collapse;width:100%;font-size:11px}th{text-align:left;background:#eef2f2;color:#43525a;font-size:9px;letter-spacing:.08em;text-transform:uppercase}th,td{padding:9px 10px;border-bottom:1px solid #e7edef;vertical-align:top}tr:last-child td{border-bottom:0}.quality{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.quality>div{padding:15px;border:1px solid #e1e8e9;border-radius:10px}.quality ul{margin:8px 0 0;padding-left:18px;font-size:11px}.callout{padding:15px;background:#fff8e9;border:1px solid #ead9af;border-radius:10px;font-size:12px;color:#5d4c27}.trace-action{background:#edf5ef;border:1px solid #c7d9ca;color:#244a35;border-radius:7px;padding:7px 10px;font-size:10px;font-weight:800;cursor:pointer;white-space:nowrap}.trace-control{margin:0 0 12px}.trace-action:hover{background:#dcebe0}.passport{border:1px solid #cfded1;background:#f7faf6;padding:18px;border-radius:12px}.passport h3{font-size:13px;margin:18px 0 6px}.passport ul{font-size:11px;color:#52616a;padding-left:18px}.passport-banner{background:#eef5ed;border:1px solid #d7e4d6;border-radius:8px;padding:12px;margin:12px 0;font-size:11px;color:#425e48}.passport-actions button{background:#244a35;color:#fff;border:0;border-radius:7px;padding:11px 15px;font-weight:750;cursor:pointer;margin-top:9px}.actions{display:flex;justify-content:flex-end;margin-bottom:18px}.actions button{background:#17212b;color:white;border:0;border-radius:8px;padding:11px 16px;font-weight:700;cursor:pointer}@media print{body{padding:0;background:#fff}.page{border:0;border-radius:0;padding:0;max-width:none}.actions,.passport-actions,.trace-control,.trace-action{display:none}.section{break-inside:avoid}.table-wrap{overflow:visible}table{font-size:8px}th,td{padding:5px}.detail{break-before:page}}@media(max-width:720px){body{padding:10px}.page{padding:18px}.top{flex-direction:column}.meta{grid-template-columns:repeat(2,1fr)}.quality{grid-template-columns:1fr}}
</style></head><body><main class="page">
<div class="actions"><button onclick="window.print()">Print / Save as PDF</button></div>
<header class="top"><div><div class="eyebrow">Social Intelligence Lab · Research report</div><h1>${h(report.report_name)}</h1><div class="muted">${h(reportType)} · ${h(client?.name||dataset?.name||"Workspace dataset")}</div></div><div style="text-align:right"><div class="brand">SOCIAL INTELLIGENCE LAB</div><small>Generated ${h(generated)}</small><br><small>Customer workspace report</small></div></header>
<div class="meta">
<div class="stat"><small>Observations included</small><b>${rows.length.toLocaleString("en-IN")}${truncated?"+":""}</b></div>
<div class="stat"><small>Platforms observed</small><b>${platforms.size}</b></div>
<div class="stat"><small>Distinct entities</small><b>${entities.size.toLocaleString("en-IN")}</b></div>
<div class="stat"><small>Reporting period</small><b style="font-size:15px">${h(minDate||"—")}<br>to ${h(maxDate||"—")}</b></div>
</div>
${evidenceReviewHtml}
<section class="section"><h2>Executive data summary</h2><p>This report summarizes ${rows.length.toLocaleString("en-IN")}${truncated?" or more":""} normalized observations from dataset <b>${h(dataset?.name||"Unnamed dataset")}</b>. Measurements are grouped within the same platform, metric, unit, data scope and collection method. Means are unweighted averages of observed rows; they are not population estimates.</p></section>
<section class="section"><h2>Metric breakdown</h2><p>Every aggregate is traceable to its constituent normalized observations. Use “Trace rows” to filter the register to the exact group behind a number.</p><div class="table-wrap"><table><thead><tr><th>Platform</th><th>Metric</th><th>Data scope</th><th>Method</th><th>Rows</th><th>Mean observed value</th><th>Min–max</th><th>Entities</th><th>Lineage</th></tr></thead><tbody>${aggregateHtml||'<tr><td colspan="9">No observations are available in this dataset.</td></tr>'}</tbody></table></div></section>
<section class="section"><h2>Monthly observations</h2><p>Monthly averages are shown only within the matching platform, metric and scope groups. No cross-platform pooling is performed.</p><div class="table-wrap"><table><thead><tr><th>Month</th><th>Platform</th><th>Metric</th><th>Scope</th><th>Rows</th><th>Mean observed value</th></tr></thead><tbody>${monthlyHtml||'<tr><td colspan="6">No monthly observations.</td></tr>'}</tbody></table></div>${months.size>250?'<p class="note">Showing the latest 250 grouped month rows.</p>':""}</section>
<section class="section"><h2>Data coverage and provenance</h2><div class="quality">
<div><b>Source coverage</b><ul><li>Sample size supplied: ${sampleRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Source reference supplied: ${sourceRows.toLocaleString("en-IN")} / ${rows.length.toLocaleString("en-IN")} rows</li><li>Distinct data scopes: ${scopes.size}</li><li>Collection methods: ${methods.size}</li><li>Synthetic demo rows: ${syntheticDemoRows.toLocaleString("en-IN")}</li></ul></div>
<div><b>Rights labels in supplied records</b><ul>${rightRows||"<li>Not specified</li>"}</ul></div>
</div></section>
${evidencePassportSection}
 ${researchSectionHtml}
<section class="section"><h2>Methodology and interpretation</h2>${syntheticDemoRows?'<div class="callout"><b>SYNTHETIC DEMO DATA — NOT REAL PERFORMANCE.</b> '+syntheticDemoRows.toLocaleString("en-IN")+' included rows are fabricated solely to test the import and reporting workflow. They are not observed platform data, benchmarks, estimates or recommendations.</div>':""}<div class="callout"><b>Evidence limitation.</b> These observations were supplied by the customer and are marked customer-owned. The source claims and collection coverage have not been independently verified by Social Intelligence Lab. A sampled social metric is not equivalent to total platform activity, market size, demand or purchase intent.</div><p>Metrics are kept separate by platform, metric key, unit, data scope and collection method. Mean values are unweighted and descriptive only. The report does not infer causation, sentiment, audience representativeness or willingness to pay.</p></section>
<section class="section detail" id="observationRegister"><h2>Observation register and lineage</h2><p id="traceStatus">Showing all ${rows.length.toLocaleString("en-IN")} normalized observation rows. Raw post text, captions and comments are not included.</p><div class="report-actions"><button class="trace-action" id="downloadObservationCsv" type="button">Export all observations (.csv)</button><button class="trace-action" id="printReportButton" type="button">Print / save PDF</button></div><button class="trace-action trace-control" id="clearTraceFilter" type="button">Clear group filter</button><div class="table-wrap"><table><thead><tr><th>Record ID</th><th>Fingerprint</th><th>Import batch ID</th><th>Source connection ID</th><th>Period</th><th>Platform</th><th>Entity</th><th>Metric</th><th>Value</th><th>Sample size</th><th>Scope</th><th>Collection method</th><th>Observed at</th><th>Collected at</th><th>Rights</th><th>Permitted uses</th><th>Source reference</th><th>Quality flags</th></tr></thead><tbody id="observationRows">${detailRows||'<tr><td colspan="18">No observation records.</td></tr>'}</tbody></table></div></section>
<footer class="section note">Social Intelligence Lab · Generated from customer workspace data · Generated ${h(generated)} · This report preserves the supplied record values and does not certify the underlying source.</footer>
</main><script>(function(){
const rows=Array.from(document.querySelectorAll("#observationRows tr[data-group-index]"));
const status=document.getElementById("traceStatus"),clear=document.getElementById("clearTraceFilter");
const dossierButton=document.getElementById("downloadResearchDossier");
if(dossierButton)dossierButton.addEventListener("click",()=>{
 const payload=document.getElementById("silResearchDossierPayload")?.textContent;
 if(!payload)return;
 const href=URL.createObjectURL(new Blob([payload],{type:"application/json"}));
 const link=document.createElement("a");link.href=href;link.download="sil-research-dossier.json";
 document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
});
const dossierMarkdownButton=document.getElementById("downloadResearchDossierMarkdown");
if(dossierMarkdownButton)dossierMarkdownButton.addEventListener("click",()=>{
 const raw=document.getElementById("silResearchDossierMarkdownPayload")?.textContent;
 if(!raw)return;
 let markdown;
 try{markdown=JSON.parse(raw);}catch{return;}
 const href=URL.createObjectURL(new Blob([markdown],{type:"text/markdown;charset=utf-8"}));
 const link=document.createElement("a");link.href=href;link.download="sil-research-dossier.md";
 document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
});
const csvButton=document.getElementById("downloadObservationCsv");
if(csvButton)csvButton.addEventListener("click",()=>{
 const headers=Array.from(document.querySelectorAll("#observationRegister thead th")).map(th=>th.textContent||"");
 const escapeCsv=value=>{
  let raw=String(value??"");
  const trimmed=raw.replace(/^\\s+/,"");
  if(/^[=+@-]/.test(trimmed)&&! /^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)$/.test(trimmed))raw="'"+raw;
  return '"'+raw.replace(/"/g,'""')+'"';
 };
 const lines=[headers.map(escapeCsv).join(",")];
 document.querySelectorAll("#observationRows tr").forEach(row=>{
  const cells=Array.from(row.querySelectorAll("td"));
  if(cells.length!==headers.length)return;
  lines.push(cells.map(cell=>{
   const code=cell.querySelector("code");
   const full=code?.getAttribute("title");
   return escapeCsv(full||cell.textContent||"");
  }).join(","));
 });
 const blob=new Blob(["\\uFEFF"+lines.join("\\r\\n")+"\\r\\n"],{type:"text/csv;charset=utf-8"});
 const href=URL.createObjectURL(blob),link=document.createElement("a");
 link.href=href;link.download="social-intelligence-observations.csv";
 document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
});
const printButton=document.getElementById("printReportButton");
if(printButton)printButton.addEventListener("click",()=>window.print());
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
  const report=state.reports.find(r=>r.report_id===reportId);
  if(!report) throw new Error("Saved report not found.");
  const datasetId=report.report_config?.dataset_id;
  const dataset=state.datasets.find(d=>d.dataset_id===datasetId);
  if(!dataset) throw new Error("The source dataset for this report is no longer available.");
  toast("Preparing report and recording its version…");
  const result=await fetchReportRows(datasetId,10000);
  const client=state.clients.find(c=>c.client_id===dataset.client_id)||null;
  const passport=await buildEvidencePassport(report,dataset,client,result.rows,result.truncated);
  const researchEngineLoaded=await researchEnginePromise;
  if(!researchEngineLoaded)throw new Error("The research dossier engine is unavailable: "+(researchEngineLoadError?.message||"unknown loader error")+". No dossier was generated. Reload the Agency Desk and retry.");
  const researchRows=toResearchRows(result.rows);
  const workflow=researchEngineLoaded.buildResearchWorkflow(researchRows,{truncated:result.truncated});
  const expectedRows=researchRows.length;
  if(workflow.summary?.rowsReceived!==expectedRows||workflow.audit?.totalRows!==expectedRows||workflow.insights?.rowsReceived!==expectedRows||
    workflow.audit?.reviewedRows+workflow.audit?.syntheticRows!==expectedRows){
    throw new Error("Research engine row-count reconciliation failed. No dossier was generated; reload and retry with the same dataset snapshot.");
  }
  const dossier=researchEngineLoaded.buildResearchDossier(workflow,{
    rows:researchRows,title:report.report_name||dataset.name,
    researchQuestion:report.report_config?.research_question||null,
    context:dataset.description||"",analyst:state.user?.email||null
  });
  dossier.reproducibility.moduleLoaderVersion=RESEARCH_MODULE_LOADER_VERSION;
  dossier.reproducibility.moduleHost=RESEARCH_MODULE_BASE;
  dossier.reproducibility.agencyDeskRowsReconciled=expectedRows;
  let historySaved=false;
  try {
    await persistReportVersion(report,passport,result.rows,result.truncated,dossier);
    historySaved=true;
  } catch(error) {
    passport.report_version={report_id:report.report_id,version_number:null,history_persisted:false,history_storage:"unavailable"};
    passport.verification.history_chain_sha256=null;
  }
  const html=buildReportHtml(report,dataset,client,result.rows,result.truncated,passport,workflow,dossier);
  downloadFile(slugify(report.report_name||"social-intelligence-report")+".html",html,"text/html;charset=utf-8");
  if(historySaved)toast("Report generated. Passport and version "+passport.report_version.version_number+" recorded in private history.");
  else toast("Report downloaded, but its private version-history entry could not be saved. Try again after checking your workspace connection.",true);
}


async function persistReportVersion(report,passport,rows,truncated,dossier) {
  const prior=await query(neon.from("audit_events").select("audit_event_id,metadata,occurred_at")
    .eq("org_id",state.organization.org_id).eq("target_type","saved_report")
    .eq("target_id",report.report_id).eq("action","report.passport.generated")
    .order("occurred_at",{ascending:false}).limit(100));
  const latest=prior[0]?.metadata||{};
  const versionNumber=(Number(latest.version_number)||0)+1;
  const previousManifestSha256=latest.manifest_sha256||null;
  const receipt={report_id:report.report_id,version_number:versionNumber,passport_id:passport.passport_id,
    manifest_sha256:passport.verification.manifest_sha256,previous_manifest_sha256:previousManifestSha256,
    generated_at:passport.generated_at};
  const chainSha256=await sha256(JSON.stringify(receipt));
  const dossierSha256=await sha256(JSON.stringify(dossier));
  const metadata={...receipt,chain_sha256:chainSha256,dataset_id:passport.dataset.dataset_id,
    record_count:rows.length,partial:truncated===true,
    research_dossier_id:dossier.dossierId,research_dossier_sha256:dossierSha256,
    research_module_loader_version:RESEARCH_MODULE_LOADER_VERSION,research_module_host:RESEARCH_MODULE_BASE,
    research_input_fingerprint:dossier.reproducibility.inputFingerprint,
    research_input_fingerprint_mismatch:dossier.reproducibility.inputFingerprintMismatch,
    research_row_count_mismatch:dossier.scope.rowCountMismatch,
    research_workflow_status:dossier.workflowStatus,
    research_claim_count:dossier.executiveSummary.claimCount,
    research_hypothesis_count:dossier.executiveSummary.hypothesisCount,
    research_anomaly_count:dossier.executiveSummary.anomalyInvestigationCount,
    research_claims:(dossier.claimRegister||[]).map(claim=>({
      claim_id:String(claim.id||"").slice(0,80),
      statement:String(claim.statement||"").slice(0,1200),
      finding_id:String(claim.findingId||"").slice(0,100),
      claim_type:String(claim.claimType||"").slice(0,80),
      priority:String(claim.priority||"").slice(0,40),
      traceability:String(claim.traceability||"").slice(0,240),
      source_references:(Array.isArray(claim.sourceReferences)?claim.sourceReferences:[]).slice(0,25).map(value=>String(value).slice(0,500)),
      source_references_truncated:(claim.sourceReferences||[]).length>25,
      record_ids:(Array.isArray(claim.recordIds)?claim.recordIds:[]).slice(0,50).map(value=>String(value).slice(0,160)),
      record_ids_truncated:(claim.recordIds||[]).length>50,
      caveat:String(claim.caveat||"").slice(0,1000)
    })),
    review_schema:"social-intelligence-lab/claim-review/v1",
    history_schema:"social-intelligence-lab/report-version/v2"};
  const inserted=await query(neon.from("audit_events").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,actor_subject:state.user.id,
    action:"report.passport.generated",target_type:"saved_report",target_id:report.report_id,metadata
  }).select("audit_event_id").single());
  passport.report_version={report_id:report.report_id,version_number:versionNumber,
    previous_manifest_sha256:previousManifestSha256,chain_sha256:chainSha256,history_persisted:true,
    research_dossier_id:dossier.dossierId,research_dossier_sha256:dossierSha256,
    history_event_id:inserted?.audit_event_id||null,history_storage:"private_workspace_audit_log"};
  passport.verification.history_chain_sha256=chainSha256;
  return passport;
}
async function viewReportHistory(reportId) {
  const panel=$("reportHistoryPanel");
  if(!panel)throw new Error("Report history panel is unavailable. Reopen the Reports tab.");
  const report=state.reports.find(r=>r.report_id===reportId);
  if(!report)throw new Error("Saved report not found.");
  panel.hidden=false;
  panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>Loading private audit records…</small></div>';
  const events=await query(neon.from("audit_events").select("audit_event_id,metadata,occurred_at")
    .eq("org_id",state.organization.org_id).eq("target_type","saved_report")
    .eq("target_id",reportId).eq("action","report.passport.generated")
    .order("occurred_at",{ascending:false}).limit(100));
  const reviewEvents=await query(neon.from("audit_events").select("audit_event_id,metadata,occurred_at,actor_subject")
    .eq("org_id",state.organization.org_id).eq("target_type","saved_report")
    .eq("target_id",reportId).eq("action","report.claim.reviewed")
    .order("occurred_at",{ascending:false}).limit(500));
  const publicationEvents=await query(neon.from("audit_events").select("audit_event_id,metadata,occurred_at,actor_subject")
    .eq("org_id",state.organization.org_id).eq("target_type","saved_report")
    .eq("target_id",reportId).eq("action","report.publication.authorized")
    .order("occurred_at",{ascending:false}).limit(100));
  if(!events.length){
    panel.innerHTML='<div class="ag-section-title"><h4>Version history · '+esc(report.report_name)+'</h4><small>No generated passports recorded yet</small></div><p class="ag-help">Generate the first report to start a version history. Earlier report downloads made before version tracking was enabled are not included.</p>';
    return;
  }
  const rows=events.map((event,index)=>{
    const m=event.metadata||{};
    const when=event.occurred_at?new Date(event.occurred_at).toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"}):"—";
    const manifest=String(m.manifest_sha256||""),previous=String(m.previous_manifest_sha256||""),chain=String(m.chain_sha256||"");
    return '<tr><td><b>v'+esc(m.version_number??(events.length-index))+'</b>'+(index===0?' <span class="ag-pill">LATEST</span>':"")+'</td><td>'+esc(when)+'</td><td>'+esc(m.passport_id||"—")+'</td><td>'+esc(Number(m.record_count||0).toLocaleString("en-IN"))+(m.partial?' <span class="ag-pill warn">PARTIAL</span>':"")+'</td><td>'+esc(m.research_claim_count??"—")+'</td><td><code title="'+esc(m.research_dossier_sha256||"")+'">'+esc(m.research_dossier_sha256?String(m.research_dossier_sha256).slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(manifest)+'">'+esc(manifest?manifest.slice(0,18)+"…":"—")+'</code></td><td><code title="'+esc(previous)+'">'+esc(previous?previous.slice(0,18)+"…":"Initial version")+'</code></td><td><code title="'+esc(chain)+'">'+esc(chain?chain.slice(0,18)+"…":"—")+'</code></td></tr>';
  }).join("");
  const latestMeta=events[0]?.metadata||{};
  const latestClaims=Array.isArray(latestMeta.research_claims)?latestMeta.research_claims:[];
  const dossierId=String(latestMeta.research_dossier_id||"");
  const dossierSha=String(latestMeta.research_dossier_sha256||"");
  const versionNumber=Number(latestMeta.version_number)||1;
  const matchingReviews=reviewEvents.filter(event=>{
    const m=event.metadata||{};
    return String(m.research_dossier_id||"")===dossierId&&String(m.research_dossier_sha256||"")===dossierSha;
  });
  const latestByClaim=new Map();
  for(const event of matchingReviews){
    const m=event.metadata||{};
    const claimId=String(m.claim_id||"");
    const reviewerId=String(event.actor_subject||m.reviewer_subject||"");
    if(!claimId||!reviewerId)continue;
    if(!latestByClaim.has(claimId))latestByClaim.set(claimId,new Map());
    const reviewers=latestByClaim.get(claimId);
    if(!reviewers.has(reviewerId))reviewers.set(reviewerId,event);
  }
  const claimSummaries=latestClaims.map(claim=>{
    const reviewers=latestByClaim.get(String(claim.claim_id))||new Map();
    const decisions=Array.from(reviewers.entries()).map(([reviewerId,event])=>({
      reviewerId,event,decision:String(event.metadata?.decision||""),
      label:String(event.metadata?.reviewer_label||"Workspace reviewer"),
      role:String(event.metadata?.reviewer_role||"reviewer"),
      comment:String(event.metadata?.reviewer_comment||""),
      evidence:Array.isArray(event.metadata?.reviewer_evidence_references)?event.metadata.reviewer_evidence_references:[]
    }));
    const approvals=decisions.filter(item=>item.decision==="approved").length;
    const objections=decisions.filter(item=>item.decision!=="approved").length;
    const unanimous=decisions.length>0&&decisions.every(item=>item.decision==="approved");
    const consensus=approvals>=REQUIRED_DISTINCT_REVIEWERS&&unanimous;
    const status=consensus?"Two-reviewer consensus":objections>0&&approvals>0?"Reviewer disagreement":
      decisions.some(item=>item.decision==="needs_revision")?"Needs revision":
      decisions.some(item=>item.decision==="rejected")?"Rejected":
      approvals>0?"Awaiting second reviewer":"Awaiting review";
    return {claim,decisions,approvals,objections,consensus,status};
  });
  const reviewLedgerCore=claimSummaries.map(summary=>({
    claim_id:String(summary.claim.claim_id),
    decisions:summary.decisions.map(item=>({
      reviewer_subject:item.reviewerId,decision:item.decision,
      review_receipt_sha256:String(item.event.metadata?.review_receipt_sha256||"")
    })).sort((a,b)=>a.reviewer_subject.localeCompare(b.reviewer_subject))
  })).sort((a,b)=>a.claim_id.localeCompare(b.claim_id));
  const reviewLedgerSha256=await sha256(JSON.stringify({dossier_id:dossierId,dossier_sha256:dossierSha,claims:reviewLedgerCore}));
  const reviewStatusCounts={
    approved:claimSummaries.filter(item=>item.consensus).length,
    disagreement:claimSummaries.filter(item=>item.status==="Reviewer disagreement").length,
    revision:claimSummaries.filter(item=>item.status==="Needs revision"||item.status==="Rejected").length,
    awaiting:claimSummaries.filter(item=>!item.consensus&&item.status!=="Reviewer disagreement"&&item.status!=="Needs revision"&&item.status!=="Rejected").length
  };
  const workflowStatus=String(latestMeta.research_workflow_status||"UNKNOWN");
  const publicationEligible=workflowStatus==="ANALYST REVIEW"&&claimSummaries.every(item=>item.consensus);
  const matchingAuthorizations=publicationEvents.filter(event=>{
    const m=event.metadata||{};
    return String(m.research_dossier_id||"")===dossierId&&String(m.research_dossier_sha256||"")===dossierSha&&
      String(m.review_ledger_sha256||"")===reviewLedgerSha256;
  });
  const authorization=matchingAuthorizations[0]||null;
  const staleAuthorization=publicationEvents.some(event=>{
    const m=event.metadata||{};
    return String(m.research_dossier_id||"")===dossierId&&String(m.research_dossier_sha256||"")===dossierSha&&
      String(m.review_ledger_sha256||"")!==reviewLedgerSha256;
  });
  const statusLabels={approved:"Approved",needs_revision:"Needs revision",rejected:"Rejected"};
  const reviewCss='<style>.sil-review-wrap{margin-top:24px;padding:18px;border:1px solid var(--ag-border,#dce5df);border-radius:12px;background:var(--ag-card,#fff)}.sil-review-summary{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.sil-review-summary span{padding:7px 10px;border:1px solid var(--ag-border,#dce5df);border-radius:8px;font-size:11px}.sil-review-card{margin:12px 0;padding:15px;border:1px solid var(--ag-border,#dce5df);border-radius:10px;background:var(--ag-surface,#fff)}.sil-review-claim-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.sil-review-kicker{font-size:9px;letter-spacing:.08em;font-weight:800;color:var(--ag-muted,#64756a)}.sil-review-card h5{font-size:13px;line-height:1.45;margin:6px 0}.sil-review-caveat,.sil-review-last{font-size:11px;color:var(--ag-muted,#64756a)}.sil-review-evidence{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0}.sil-review-evidence>div{min-width:0;padding:9px;border:1px solid var(--ag-border,#e3e9e4);border-radius:7px}.sil-review-evidence b{font-size:10px}.sil-review-evidence p{margin:5px 0 0;font-size:10px;overflow-wrap:anywhere}.sil-review-evidence code{display:inline-block;margin:2px;padding:2px 4px;background:var(--ag-muted-bg,#f2f5f2);border-radius:4px}.sil-review-decisions{display:grid;gap:6px;margin:12px 0}.sil-review-decision{padding:8px 10px;border:1px solid var(--ag-border,#e3e9e4);border-radius:7px;font-size:10px}.sil-review-decision b{margin-right:6px}.sil-review-disagreement{border-left:3px solid #b66d4e;background:#fff9f5}.sil-claim-review-form{display:grid;gap:10px;margin-top:10px;padding-top:12px;border-top:1px solid var(--ag-border,#e3e9e4)}.sil-review-form-grid{display:grid;grid-template-columns:minmax(170px,.65fr) minmax(220px,1.35fr);gap:10px}.sil-claim-review-form label{display:grid;gap:5px;font-size:10px;font-weight:700}.sil-claim-review-form select,.sil-claim-review-form textarea{width:100%;min-width:0;border:1px solid var(--ag-border,#d6ded8);border-radius:7px;padding:9px;background:var(--ag-input,#fff);color:var(--ag-text,#1b2922);font:inherit;font-size:11px}.sil-claim-review-form textarea{resize:vertical;line-height:1.45}.sil-review-form-foot{display:flex;justify-content:space-between;gap:12px;align-items:center}.sil-review-form-foot small{font-size:9px;color:var(--ag-muted,#65756c);max-width:520px}.sil-review-empty{padding:14px;border:1px dashed var(--ag-border,#cad5cd);border-radius:9px;font-size:11px;color:var(--ag-muted,#65756c)}.sil-publish-gate{margin-top:18px;padding:15px;border:1px solid var(--ag-border,#dce5df);border-radius:10px;background:var(--ag-surface,#fff)}.sil-publish-gate p{font-size:11px;color:var(--ag-muted,#64756a)}.sil-publish-state{font-size:12px;font-weight:700}.sil-role-note{font-size:10px;color:var(--ag-muted,#65756c)}@media(max-width:680px){.sil-review-evidence,.sil-review-form-grid{grid-template-columns:1fr}.sil-review-form-foot{align-items:flex-start;flex-direction:column}}@media print{.sil-claim-review-form,.sil-review-summary button{display:none!important}}</style>';
  const reviewCards=claimSummaries.map(summary=>{
    const claim=summary.claim;
    const sourceRefs=(claim.source_references||[]).map(value=>'<code>'+esc(value)+'</code>').join(" · ");
    const recordIds=(claim.record_ids||[]).map(value=>'<code>'+esc(value)+'</code>').join(" · ");
    const decisionRows=summary.decisions.map(item=>'<div class="sil-review-decision '+(summary.status==="Reviewer disagreement"?"sil-review-disagreement":"")+'"><b>'+esc(item.label)+'</b><span>'+esc(statusLabels[item.decision]||item.decision)+'</span> · '+esc(item.role)+(item.comment?'<p>'+esc(item.comment)+'</p>':"")+(item.evidence.length?'<small>Reviewer evidence: '+esc(item.evidence.join(" · "))+'</small>':"")+'</div>').join("");
    const current=summary.decisions.find(item=>item.reviewerId===String(state.user?.id||""));
    const formHtml=state.canReviewClaims?'<form class="sil-claim-review-form" data-claim-id="'+esc(claim.claim_id)+'"><div class="sil-review-form-grid"><label>Your decision<select name="decision" required><option value="">Choose a decision</option><option value="approved"'+(current?.decision==="approved"?" selected":"")+'>Approve claim</option><option value="needs_revision"'+(current?.decision==="needs_revision"?" selected":"")+'>Needs revision</option><option value="rejected"'+(current?.decision==="rejected"?" selected":"")+'>Reject claim</option></select></label><label>Your evidence references<textarea name="evidence_references" maxlength="4000" rows="2" placeholder="URLs, document IDs or references you checked">'+esc(current?.evidence?.join("\n")||"")+'</textarea></label></div><label>Reviewer note<textarea name="review_comment" maxlength="2000" rows="2" placeholder="Explain your decision or how to resolve a disagreement">'+esc(current?.comment||"")+'</textarea></label><div class="sil-review-form-foot"><small>At least two distinct reviewers must approve. A new decision replaces your previous decision for consensus; previous events remain in the audit log.</small><button class="ag-button ag-button-primary" type="submit">Save your decision</button></div></form>':'<p class="sil-role-note">Your current workspace role ('+esc(state.reviewerRole)+') does not have claim-review permission.</p>';
    return '<article class="sil-review-card"><div class="sil-review-claim-head"><div><span class="sil-review-kicker">MACHINE-GENERATED CLAIM · '+esc(claim.claim_id)+'</span><h5>'+esc(claim.statement)+'</h5></div><span class="ag-pill">'+esc(claim.priority||"Review")+'</span></div><p class="sil-review-caveat">'+esc(claim.caveat||"No caveat supplied.")+'</p><div class="sil-review-evidence"><div><b>Source references</b><p>'+(sourceRefs||"No source reference supplied.")+(claim.source_references_truncated?' <small>Additional references remain in the source dossier.</small>':"")+'</p></div><div><b>Record IDs</b><p>'+(recordIds||"No record IDs supplied.")+(claim.record_ids_truncated?' <small>Additional record IDs remain in the source dossier.</small>':"")+'</p></div></div><div class="sil-review-decisions"><b>Current reviewer decisions · '+summary.approvals+'/'+REQUIRED_DISTINCT_REVIEWERS+' approvals</b>'+(decisionRows||'<p class="sil-review-last">No reviewer decisions recorded for this dossier version.</p>')+'<p class="sil-review-last">Status: <b>'+esc(summary.status)+'</b></p></div>'+formHtml+'</article>';
  }).join("");
  const claimSummaryHtml='<div class="sil-review-summary"><span>'+latestClaims.length+' candidate claim(s)</span><span>'+reviewStatusCounts.approved+' reached two-reviewer consensus</span><span>'+reviewStatusCounts.disagreement+' disagreement(s)</span><span>'+reviewStatusCounts.revision+' require revision or are rejected</span><span>'+reviewStatusCounts.awaiting+' awaiting review</span><span>Workflow: '+esc(workflowStatus)+'</span><span>Role: '+esc(state.reviewerRole)+'</span></div>';
  const publicationGateHtml='<section class="sil-publish-gate"><div class="ag-section-title"><div><h4>Client-publication gate</h4><small>Two distinct reviewers per claim, followed by owner/admin authorization.</small></div></div>'+
    (authorization?'<p class="sil-publish-state">Authorized for this exact dossier and review-ledger digest.</p><p>Authorized by '+esc(authorization.metadata?.authorizer_label||"Workspace owner")+' · '+esc(authorization.occurred_at?new Date(authorization.occurred_at).toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"}):"time unavailable")+'</p>':
      '<p class="sil-publish-state">'+(publicationEligible?"All review checks passed; final authorization is still required.":"Not ready for publication authorization.")+'</p>'+
      '<p>'+(staleAuthorization?"A previous authorization exists, but newer reviewer decisions changed the review-ledger digest. Fresh authorization is required. ": "A report is eligible only when the research engine reports ANALYST REVIEW with eligible series (not HOLD, REVIEW REQUIRED or NO ELIGIBLE SERIES), each claim has two distinct current approvals, and no reviewer has an outstanding objection. ")+'</p>'+
      (state.canAuthorizePublication?'<button class="ag-button ag-button-primary" id="authorizeClaimPublication" type="button" '+(publicationEligible?"":"disabled")+'>'+(publicationEligible?"Authorize client publication":"Resolve review requirements first")+'</button>':'<p class="sil-role-note">Final authorization requires an owner, admin or workspace_admin role. Current role: '+esc(state.reviewerRole)+'.</p>'))+
    '<p class="sil-role-note">This records a review authorization in the workspace audit log; it does not prevent a previously downloaded local report from being shared. Role checks here are application-level controls and should be backed by database/server authorization policies before production use.</p></section>';
  const reviewHtml='<section class="sil-review-wrap"><div class="ag-section-title"><div><h4>Multi-reviewer claim review</h4><small>Latest dossier version · v'+esc(versionNumber)+' · Human decisions are separate from machine-generated findings.</small></div><button class="ag-button ag-button-quiet" id="exportClaimReviewLedger" type="button">Export review ledger (.json)</button></div>'+claimSummaryHtml+(latestClaims.length?reviewCards:'<div class="sil-review-empty">No candidate claims were produced by this version. The workflow must still pass integrity checks before final authorization.</div>')+publicationGateHtml+'<p class="ag-help">A reviewer decision is an accountable human assessment, not independent proof of source truth. Approvals do not alter the original dossier or machine-generated status. A reviewer resolves disagreement by submitting a later decision with a reason; earlier decisions remain in history.</p></section>';
  panel.innerHTML=reviewCss+'<div class="ag-section-title"><div><h4>Version history · '+esc(report.report_name)+'</h4><small>'+events.length+' recorded version'+(events.length===1?"":"s")+' · private to this organization</small></div><button class="ag-button ag-button-quiet" data-action="close-report-history" type="button">Close</button></div><div class="ag-table-wrap"><table class="ag-table"><thead><tr><th>Version</th><th>Generated</th><th>Passport</th><th>Records</th><th>Claims</th><th>Dossier digest</th><th>Manifest digest</th><th>Previous digest</th><th>Receipt digest</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="ag-help">Each successful generation appends a metadata-only event. The digest chain links recorded versions; it is not a digital signature and does not independently authenticate the underlying source data. Showing the latest 100 events at most.</p>'+reviewHtml;
  const claimById=new Map(latestClaims.map(claim=>[String(claim.claim_id),claim]));
  panel.querySelectorAll(".sil-claim-review-form").forEach(form=>{
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      const button=form.querySelector('button[type="submit"]');
      const decision=String(form.elements.decision?.value||"");
      const comment=String(form.elements.review_comment?.value||"").trim();
      const evidenceText=String(form.elements.evidence_references?.value||"");
      const evidenceReferences=evidenceText.split(/\r?\n|,/).map(value=>value.trim()).filter(Boolean).slice(0,40);
      const claim=claimById.get(String(form.dataset.claimId||""));
      if(!state.canReviewClaims){toast("Your workspace role does not permit claim review.",true);return;}
      if(!["approved","needs_revision","rejected"].includes(decision)){toast("Choose an explicit reviewer decision.",true);return;}
      if(decision!=="approved"&&!comment){toast("Add a reason when requesting revision or rejecting a claim.",true);return;}
      if(comment.length>2000||evidenceText.length>4000){toast("Reviewer notes or evidence references exceed the allowed length.",true);return;}
      if(!claim||!dossierId||!dossierSha){toast("The selected dossier version is missing its identity metadata. Generate a new report version.",true);return;}
      if(!state.user?.id||!state.organization?.org_id||!state.workspace?.workspace_id){toast("Your authenticated workspace session is required to save a review.",true);return;}
      if(button){button.disabled=true;button.textContent="Saving decision…";}
      try{
        const reviewedAt=new Date().toISOString();
        const receipt={review_schema:"social-intelligence-lab/claim-review/v2",report_id:reportId,version_number:versionNumber,
          research_dossier_id:dossierId,research_dossier_sha256:dossierSha,claim_id:claim.claim_id,
          claim_statement:claim.statement,decision,reviewer_comment:comment,
          reviewer_evidence_references:evidenceReferences,reviewer_subject:state.user.id,
          reviewer_label:state.user.email||"Workspace reviewer",reviewer_role:state.reviewerRole,reviewed_at:reviewedAt};
        const reviewReceiptSha256=await sha256(JSON.stringify(receipt));
        await query(neon.from("audit_events").insert({
          org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,actor_subject:state.user.id,
          action:"report.claim.reviewed",target_type:"saved_report",target_id:reportId,
          metadata:{...receipt,review_receipt_sha256:reviewReceiptSha256}
        }).select("audit_event_id").single());
        toast("Reviewer decision appended to the private audit log.");
        await viewReportHistory(reportId);
      }catch(error){
        if(button){button.disabled=false;button.textContent="Save your decision";}
        toast(error.message||"Could not save the reviewer decision.",true);
      }
    });
  });
  const exportButton=panel.querySelector("#exportClaimReviewLedger");
  if(exportButton)exportButton.addEventListener("click",()=>{
    const payload={schema:"social-intelligence-lab/claim-review-ledger/v2",exported_at:new Date().toISOString(),
      report:{report_id:reportId,report_name:report.report_name},
      versions:events.map(event=>({occurred_at:event.occurred_at,version_number:event.metadata?.version_number||null,
        research_dossier_id:event.metadata?.research_dossier_id||null,research_dossier_sha256:event.metadata?.research_dossier_sha256||null,
        claims:event.metadata?.research_claims||[]})),
      review_events:matchingReviews.map(event=>({audit_event_id:event.audit_event_id,actor_subject:event.actor_subject,
        occurred_at:event.occurred_at,metadata:event.metadata||{}})),
      publication_authorizations:publicationEvents.map(event=>({audit_event_id:event.audit_event_id,actor_subject:event.actor_subject,
        occurred_at:event.occurred_at,metadata:event.metadata||{}})),
      current_review_ledger_sha256:reviewLedgerSha256,
      interpretation:"Two distinct reviewers must currently approve every machine-generated claim. Review decisions and owner/admin authorizations are append-only events bound to the dossier digest. This is an audit workflow, not a cryptographic identity service."};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
    const href=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=href;link.download=slugify(report.report_name||"report")+"-claim-review-ledger.json";
    document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
  });
  const authorizeButton=panel.querySelector("#authorizeClaimPublication");
  if(authorizeButton)authorizeButton.addEventListener("click",async()=>{
    if(!state.canAuthorizePublication){toast("Final authorization requires an owner or workspace administrator.",true);return;}
    if(!publicationEligible){toast("Complete two-person review and clear every objection before authorization.",true);return;}
    authorizeButton.disabled=true;authorizeButton.textContent="Recording authorization…";
    try{
      const authorizedAt=new Date().toISOString();
      const receipt={publication_schema:"social-intelligence-lab/publication-authorization/v1",report_id:reportId,
        version_number:versionNumber,research_dossier_id:dossierId,research_dossier_sha256:dossierSha,
        review_ledger_sha256:reviewLedgerSha256,required_distinct_reviewers:REQUIRED_DISTINCT_REVIEWERS,
        workflow_status:workflowStatus,claim_count:latestClaims.length,
        authorizer_subject:state.user.id,authorizer_label:state.user.email||"Workspace owner",
        authorizer_role:state.membershipRoles.join(","),authorized_at:authorizedAt};
      const authorizationSha256=await sha256(JSON.stringify(receipt));
      await query(neon.from("audit_events").insert({
        org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,actor_subject:state.user.id,
        action:"report.publication.authorized",target_type:"saved_report",target_id:reportId,
        metadata:{...receipt,authorization_sha256:authorizationSha256}
      }).select("audit_event_id").single());
      toast("Publication authorization recorded for this exact review ledger.");
      await viewReportHistory(reportId);
    }catch(error){
      authorizeButton.disabled=false;authorizeButton.textContent="Authorize client publication";
      toast(error.message||"Could not record publication authorization.",true);
    }
  });
}
async function createReport(form) {
  const fd=new FormData(form), datasetId=String(fd.get("dataset_id")||""), ds=state.datasets.find(d=>d.dataset_id===datasetId);
  if(!ds) throw new Error("Select a dataset.");
  const type=String(fd.get("report_type")||"custom_research");
  const name=String(fd.get("report_name")||"").trim();
  await query(neon.from("saved_reports").insert({
    org_id:state.organization.org_id,workspace_id:state.workspace.workspace_id,client_id:ds.client_id||null,
    report_name:name,report_type:type,report_config:{dataset_id:ds.dataset_id,dataset_name:ds.name,research_question:String(fd.get("research_question")||"").trim(),created_from:"agency_desk",output:"data_export",narrative_generated:false},
    report_status:"draft",created_by:state.user.id
  }).select("report_id"));
  await loadWorkspace();navTo("reports");toast("Report brief saved as draft.");
}
async function refreshBillingStatus() {
  const pill=$("billingStatusPill"),copy=$("billingStatusCopy"),details=$("billingDetails"),start=$("billingStart"),cancel=$("billingCancel");
  if(!pill||!state.organization?.org_id)return;
  try {
    const response=await fetch("/api/billing/status?org_id="+encodeURIComponent(state.organization.org_id),{credentials:"same-origin",headers:await billingAuthHeaders(),cache:"no-store"});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||"Could not load billing status.");
    const sub=data.subscription;
    if(!sub){
      pill.textContent=data.checkout_configured?"No subscription":"Setup required";
      pill.className="ag-pill "+(data.checkout_configured?"muted":"warn");
      copy.textContent=data.checkout_configured?"No Agency Pilot subscription exists for this organization.":(data.merchant_configured?"Merchant settings are present, but billing remains intentionally disabled until test verification and policy review are complete.":"Your billing service is connected. Razorpay test keys, a monthly plan ID and webhook secret are still required.");
      details.textContent=data.checkout_configured?"The secure Razorpay checkout is ready. Your organization is upgraded only after the provider confirms activation.":"Checkout is safely disabled. After merchant test setup, enable BILLING_ENABLED only after test verification and customer-policy review.";
      start.disabled=!data.checkout_configured;
      start.textContent=data.checkout_configured?"Start subscription →":"Checkout setup pending";
      cancel.hidden=true;
      return;
    }
    const labels={created:"Created",authenticated:"Authenticated",active:"Active",pending:"Payment pending",halted:"Payment needs attention",paused:"Paused",cancelled:"Cancelled",completed:"Completed",expired:"Expired",failed:"Failed"};
    pill.textContent=labels[sub.status]||sub.status;
    pill.className="ag-pill "+(sub.status==="active"?"":"warn");
    copy.textContent=sub.status==="active"?"Agency Pilot is active for this organization.":("Subscription status: "+(labels[sub.status]||sub.status)+". Plan access follows confirmed provider status.");
    details.textContent="₹"+(sub.amount_paise/100).toLocaleString("en-IN")+" "+sub.currency+" per month · "+(sub.cancel_at_cycle_end?"Renewal cancellation is scheduled.":(sub.status==="active"?"Managed through Razorpay.":"Waiting for provider confirmation."));
    const canRestart=["cancelled","completed","expired","failed"].includes(sub.status)&&data.checkout_configured;
    start.disabled=!canRestart;
    start.textContent=canRestart?"Start a new subscription →":(sub.status==="active"?"Subscription active":"Subscription in progress");
    cancel.hidden=!["active","pending","halted","authenticated"].includes(sub.status)||sub.cancel_at_cycle_end;
  } catch(error) {
    pill.textContent="Unavailable";pill.className="ag-pill warn";copy.textContent=error.message;
    details.textContent="Refresh the billing tab to retry.";start.disabled=true;start.textContent="Checkout unavailable";cancel.hidden=true;
  }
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
  const mode=event.target.closest("[data-auth-mode]");
  if(mode){state.authMode=mode.dataset.authMode;renderAuthMode();return;}
  const tab=event.target.closest("[data-tab]");
  if(tab){navTo(tab.dataset.tab);return;}
  const action=event.target.closest("[data-action]");
  if(!action)return;
  const name=action.dataset.action;
  if(name==="go-clients")navTo("clients");
  if(name==="go-data")navTo("data");
  if(name==="go-reports")navTo("reports");
  if(name==="download-template")downloadTemplate();
  if(name==="download-demo-csv")downloadDemoCSV();
  if(name==="export-dataset")exportDataset(action.dataset.id).catch(e=>toast(e.message,true));
  if(name==="generate-report")generateReport(action.dataset.id).catch(e=>toast(e.message||"Report generation failed.",true));
  if(name==="view-report-history")viewReportHistory(action.dataset.id).catch(e=>toast(e.message||"Could not load report history.",true));
  if(name==="close-report-history"){const panel=$("reportHistoryPanel");if(panel)panel.hidden=true;}
  if(name==="billing-start") startAgencySubscription().catch(e=>toast(e.message||"Checkout could not start.",true));
  if(name==="billing-cancel") cancelAgencySubscription().catch(e=>toast(e.message||"Cancellation failed.",true));
}
document.addEventListener("click",handleClick);
document.addEventListener("submit",async event=>{
  const form=event.target;
  if(!["authForm","otpForm","setupForm","clientForm","datasetForm","importForm","reportForm"].includes(form.id))return;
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
  } catch(error) {
    toast(error.message||"Something went wrong. Please try again.",true);
    const btn=form.querySelector('button[type="submit"]');if(btn)setBusy(btn,false);
  }
});
$("resendOtp").addEventListener("click",async()=>{
  try{
    const email=state.pendingEmail||$("authEmail").value.trim().toLowerCase();
    await neon.auth.emailOtp.sendVerificationOtp({email,type:"email-verification"});
    toast("A new verification code was requested.");
  }catch(error){toast(error.message||"Could not request a new code.",true);}
});
$("signOutButton").addEventListener("click",async()=>{
  try{await neon.auth.signOut();state.user=null;state.organization=null;state.workspace=null;state.sessionToken="";showSection("auth");$("authForm").hidden=false;$("otpForm").hidden=true;toast("Signed out.");}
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
import test from "node:test";
import assert from "node:assert/strict";
import { createMonitoringBridgeHandler } from "../lib/monitoring-bridge.js";

const org="11111111-1111-4111-8111-111111111111";
const workspace="22222222-2222-4222-8222-222222222222";
const subject="33333333-3333-4333-8333-333333333333";
const idempotency="44444444-4444-4444-8444-444444444444";
const origin="https://sil-agency-ui-preview.vercel.app";
const stagingOrg="a1111111-1111-4111-8111-111111111111";
const stagingWorkspace="b2222222-2222-4222-8222-222222222222";
const stagingDataset="c3333333-3333-4333-8333-333333333333";

const token=(subjectValue=subject)=> {
 const payload={sub:subjectValue,role:"authenticated",exp:4102444800};
 return "eyJhbGciOiJub25lIn0."+Buffer.from(JSON.stringify(payload)).toString("base64url")+".sig";
};
function response(){
 return {statusCode:200,headers:{},body:null,setHeader(k,v){this.headers[k.toLowerCase()]=v;},
 status(v){this.statusCode=v;return this;},json(v){this.body=v;return this;},end(){this.ended=true;return this;}};
}
function poolClass(state){
 return class FakePool{
  constructor(options){state.options=options;state.ended=0;}
  async query(sql,params=[]){
   state.queries.push(sql);
   if(sql.includes("SELECT current_user AS current_user"))
    return {rows:[{current_user:"sil_monitor_bridge",current_database:"social_intelligence"}],rowCount:1};
   if(["BEGIN","COMMIT","ROLLBACK"].includes(sql))return {rows:[],rowCount:0};
   if(sql.includes("pg_advisory_xact_lock"))return {rows:[{}],rowCount:1};
   if(sql.includes("SELECT report_id, report_name, report_status, schedule_spec, created_at")){
    const [o,w,u,k]=params;
    const row=state.rules.find(x=>x.org_id===o&&x.workspace_id===w&&x.config.requester_subject===u&&x.config.idempotency_key===k);
    return {rows:row?[{report_id:row.report_id,report_name:row.report_name,report_status:row.report_status,schedule_spec:row.schedule_spec,created_at:row.created_at}]:[],rowCount:row?1:0};
   }
   if(sql.includes("SELECT count(*)::int AS request_count"))return {rows:[{request_count:state.rules.length}],rowCount:1};
   if(sql.includes("INSERT INTO sil_monitoring_staging.saved_reports")){
    const [id,o,w,name,cfg,schedule]=params,config=JSON.parse(cfg);
    const row={report_id:id,org_id:o,workspace_id:w,report_name:name,report_status:"scheduled",schedule_spec:schedule,config,created_at:"2026-12-23T04:00:00Z"};
    state.rules.push(row);
    return {rows:[{report_id:id,report_name:name,report_status:"scheduled",schedule_spec:schedule,created_at:row.created_at}],rowCount:1};
   }
   if(sql.includes("INSERT INTO sil_monitoring_staging.audit_events")){
    const [id,o,w,actor,targetId,meta]=params;state.events.push({audit_event_id:id,org_id:o,workspace_id:w,actor_subject:actor,action:"monitoring.bridge.rule.created",target_type:"monitoring_rule",target_id:targetId,metadata:JSON.parse(meta)});
    return {rows:[{audit_event_id:id}],rowCount:1};
   }
   if(sql.includes("SELECT report_id, report_name, report_status, schedule_spec, report_config, created_at")){
    const [o,w,id]=params;const row=state.rules.find(x=>x.org_id===o&&x.workspace_id===w&&x.report_id===id);
    return {rows:row?[{...row,report_config:row.config}]:[],rowCount:row?1:0};
   }
   if(sql.includes("target_type = 'monitoring_alert'")||sql.includes("target_type = 'monitoring_rule'"))return {rows:[],rowCount:0};
   throw new Error("Unexpected SQL: "+sql.slice(0,120));
  }
  async end(){state.ended=(state.ended||0)+1;}
 };
}
function env(){return {
 SIL_MONITORING_STAGING_MODE:"true",
 SIL_MONITORING_BRIDGE_DATABASE_URL:"postgresql://sil_monitor_bridge:fake@stage.example.test/social_intelligence?sslmode=require",
 SIL_MONITORING_BRIDGE_DB_HOST:"stage.example.test",
 SIL_MONITORING_BRIDGE_DB_NAME:"social_intelligence",
 SIL_SOURCE_DATA_API_URL:"https://data.example.test/social_intelligence/rest/v1"
};}
function fetchMember(role="workspace_admin",subjectValue=subject,overrides={}){
 return async(url,init)=>{
  const u=new URL(url);
  assert.equal(u.pathname,"/social_intelligence/rest/v1/workspace_members");
  assert.equal(init.headers["Accept-Profile"],"sil");
  assert.equal(u.searchParams.get("org_id"),"eq."+org);
  assert.equal(u.searchParams.get("workspace_id"),"eq."+workspace);
  assert.equal(u.searchParams.get("user_subject"),"eq."+subjectValue);
  assert.equal(init.headers.Authorization,"Bearer "+token(subjectValue));
  return {ok:true,status:200,json:async()=>role?[{org_id:org,workspace_id:workspace,user_subject:subjectValue,member_role:role,...overrides}]:[]};
 };
}
function request(method="POST",body={},query={},subjectValue=subject){
 return {method,body,query,headers:{origin,authorization:"Bearer "+token(subjectValue),"content-type":"application/json"}};
}
const body={org_id:org,workspace_id:workspace,idempotency_key:idempotency,rule_name:"Staging signal watch",threshold_percent:20,direction:"either",baseline_periods:3,minimum_sample_size:30,cadence:"daily",dataset_id:"caller-supplied-production-dataset"};

test("workspace analyst queues a fixed synthetic staging rule and audit event",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember(),now:()=>new Date("2026-12-23T04:00:00Z")});
 const res=response();await handler(request("POST",body),res);
 assert.equal(res.statusCode,202);
 assert.equal(res.body.dataset,"synthetic staging observations only");
 assert.equal(state.rules.length,1);
 assert.equal(state.rules[0].org_id,stagingOrg);
 assert.equal(state.rules[0].workspace_id,stagingWorkspace);
 assert.equal(state.rules[0].config.monitoring_rule.dataset_id,stagingDataset);
 assert.equal(state.rules[0].config.monitoring_rule.metric_key,"post_views");
 assert.equal(state.events.length,1);
 assert.equal(state.events[0].metadata.source_workspace_id,workspace);
 assert.equal(state.ended,1);
 assert.equal(state.options.ssl.rejectUnauthorized,true);
});

test("same idempotency key replays without a second rule or audit event",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember()});
 const first=response(),second=response();
 await handler(request("POST",body),first);await handler(request("POST",body),second);
 assert.equal(first.body.request_id,second.body.request_id);
 assert.equal(second.body.idempotent_replay,true);
 assert.equal(state.rules.length,1);assert.equal(state.events.length,1);
});

test("viewer role and invalid JWT are rejected before database access",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember("client_viewer")});
 const denied=response();await handler(request("POST",body),denied);
 assert.equal(denied.statusCode,403);
 const bad=request("POST",body);bad.headers.authorization="Bearer not-a-jwt";
 const invalid=response();await handler(bad,invalid);
 assert.equal(invalid.statusCode,401);
 assert.equal(state.queries.length,0);
});

test("status lookup is workspace- and user-scoped",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember()});
 const created=response();await handler(request("POST",body),created);
 const status=response();await handler(request("GET",{}, {org_id:org,workspace_id:workspace,request_id:created.body.request_id}),status);
 assert.equal(status.statusCode,200);
 assert.equal(status.body.request_id,created.body.request_id);
 assert.equal(status.body.dataset,"synthetic staging observations only");
});

test("membership responses for a different organization or workspace are rejected before bridge database access",async()=>{
 const state={rules:[],events:[],queries:[]};
 const foreignOrgHandler=createMonitoringBridgeHandler({
  env:env(),PoolClass:poolClass(state),
  fetchImpl:fetchMember("analyst",subject,{org_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"})
 });
 const foreignOrg=response();await foreignOrgHandler(request("POST",body),foreignOrg);
 assert.equal(foreignOrg.statusCode,403);

 const foreignWorkspaceHandler=createMonitoringBridgeHandler({
  env:env(),PoolClass:poolClass(state),
  fetchImpl:fetchMember("analyst",subject,{workspace_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"})
 });
 const foreignWorkspace=response();await foreignWorkspaceHandler(request("POST",body),foreignWorkspace);
 assert.equal(foreignWorkspace.statusCode,403);
 assert.equal(state.queries.length,0);
});

test("a different authenticated workspace member cannot read another requester's staging status",async()=>{
 const state={rules:[],events:[],queries:[]};
 const creatorHandler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember()});
 const created=response();await creatorHandler(request("POST",body),created);
 assert.equal(created.statusCode,202);

 const otherSubject="55555555-5555-4555-8555-555555555555";
 const otherHandler=createMonitoringBridgeHandler({
  env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember("analyst",otherSubject)
 });
 const hidden=response();
 await otherHandler(request("GET",{},{
  org_id:org,workspace_id:workspace,request_id:created.body.request_id
 },otherSubject),hidden);
 assert.equal(hidden.statusCode,404);
 assert.deepEqual(hidden.body,{error:"Staging request not found."});
});

test("Neon Data API rejection of the JWT prevents any bridge database access",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:async()=>({ok:false,status:401,json:async()=>[]})});
 const res=response();await handler(request("POST",body),res);
 assert.equal(res.statusCode,401);
 assert.equal(state.queries.length,0);
});

test("bridge rejects unknown origins and non-JSON submissions",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember()});
 const badOrigin=request("OPTIONS");badOrigin.headers.origin="https://attacker.example";
 const originResponse=response();await handler(badOrigin,originResponse);
 assert.equal(originResponse.statusCode,403);
 const badType=request("POST",body);badType.headers["content-type"]="text/plain";
 const typeResponse=response();await handler(badType,typeResponse);
 assert.equal(typeResponse.statusCode,415);
 assert.equal(state.queries.length,0);
});

test("bridge rejects non-canonical UUIDs and oversized request bodies before database access",async()=>{
 const state={rules:[],events:[],queries:[]};
 const handler=createMonitoringBridgeHandler({env:env(),PoolClass:poolClass(state),fetchImpl:fetchMember()});
 const invalid=request("POST",{...body,workspace_id:"x".repeat(36)});
 const invalidResponse=response();await handler(invalid,invalidResponse);
 assert.equal(invalidResponse.statusCode,400);
 const oversized=request("POST",body);oversized.headers["content-length"]="9000";
 const oversizedResponse=response();await handler(oversized,oversizedResponse);
 assert.equal(oversizedResponse.statusCode,413);
 assert.equal(state.queries.length,0);
});

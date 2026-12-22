import {db,reply,method,sameOrigin,sessionUser,member,rp} from "./_lib.js";
export default async function handler(req,res){
 if(!method(req,res,["POST"]))return;if(!sameOrigin(req))return reply(res,403,{error:"Request origin could not be verified."});
 try{
  const u=await sessionUser(req);if(!u)return reply(res,401,{error:"Sign in to manage billing."});
  const b=req.body&&typeof req.body==="object"?req.body:{},sql=db(),m=await member(sql,b.org_id,u);if(!m)return reply(res,403,{error:"You do not have billing permission."});
  const r=await sql`SELECT subscription_id,provider_subscription_id,status FROM billing.subscriptions WHERE org_id=${m.org_id} AND status IN ('created','authenticated','active','pending','halted','paused') ORDER BY created_at DESC LIMIT 1`;
  if(!r[0])return reply(res,404,{error:"No active subscription was found."});
  const result=await rp("/subscriptions/"+encodeURIComponent(r[0].provider_subscription_id)+"/cancel",{method:"POST",body:{cancel_at_cycle_end:true}});
  await sql`UPDATE billing.subscriptions SET cancel_at_cycle_end=true,updated_at=now() WHERE subscription_id=${r[0].subscription_id}`;
  return reply(res,200,{cancellation_scheduled:true,status:result.status||r[0].status});
 }catch(e){console.error("billing cancel",e.message);return reply(res,e.status&&e.status<500?e.status:500,{error:e.message||"Could not schedule cancellation."});}
}
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import graphMail from "./lib/microsoft-graph-mail.js";

const TABLE = "clinic_referral_beta";
const VALID_DAYS = 30;
const MAX_PAYLOAD_LENGTH = 75000;
function env(name){return String(Netlify.env.get(name)||"").trim();}
function sha(s){return createHash("sha256").update(String(s),"utf8").digest("hex");}
function validToken(s){return typeof s==="string"&&/^[A-Za-z0-9_-]{40,128}$/.test(s);}
function safeEq(a,b){try{const x=Buffer.from(a,"hex"),y=Buffer.from(b,"hex");return x.length===y.length&&timingSafeEqual(x,y);}catch{return false;}}
function validCase(s){return typeof s==="string"&&/^[A-Z0-9_-]{6,80}$/.test(s);}
function validId(s){return typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);}
function validCipher(s,max=MAX_PAYLOAD_LENGTH){return typeof s==="string"&&s.length>=40&&s.length<=max&&/^[A-Za-z0-9_-]+$/.test(s);}
function j(status,data){return new Response(JSON.stringify(data),{status,headers:{
  "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow, noarchive"
}});}
function h(key,extra={}){return{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",...extra};}
async function db(base,key,route,options={}){
  const res=await fetch(base+"/rest/v1/"+route,{method:options.method||"GET",headers:h(key,options.prefer?{Prefer:options.prefer}:{}),
    body:options.body===undefined?undefined:JSON.stringify(options.body),cache:"no-store"});
  const data=await res.json().catch(()=>null);
  return{res,data};
}
function active(row){return row&&row.status!=="revoked"&&new Date(row.expires_at).getTime()>Date.now();}
async function getByHash(base,key,column,token,fields){
  return db(base,key,TABLE+"?"+column+"=eq."+encodeURIComponent(sha(token))+"&select="+encodeURIComponent(fields)+"&limit=1");
}
function requireAdmin(req,admin){const supplied=req.headers.get("x-admin-token")||"";return validToken(supplied)&&safeEq(sha(supplied),sha(admin));}
async function notify(caseId,callback,urgent){
  const to=env("CLINIC_REFERRAL_NOTIFY_EMAIL")||env("CONSENT_NOTIFY_EMAIL")||env("MS_GRAPH_SENDER");
  if(!to)return"failed";
  const subject=urgent?"Psynovia – Klinische Rückmeldung · Austausch VOR Interview dringend":"Psynovia – Klinische Rückmeldung eingegangen";
  const flags=[callback?"<p><b>Telefonische Rücksprache gewünscht.</b></p>":"",urgent?"<p><b>Austausch VOR dem Interview dringend notwendig.</b></p>":""].join("");
  const html='<p>Eine neue verschlüsselte klinische Rückmeldung liegt vor.</p>'+flags+
    '<p>Bitte den internen, bei der Anfrageerstellung gespeicherten Antwortlink öffnen.</p>'+
    '<p>Diese E-Mail enthält keine personenbezogenen Daten und keinen Entschlüsselungsschlüssel.</p>';
  try{await graphMail.sendGraphMail({to,subject,html});return"accepted";}
  catch(error){console.error("clinic_referral_notification",error?.message||"failed");return error?.message==="graph_send_ambiguous"?"uncertain":"failed";}
}
export default async(req)=>{
 if(req.method!=="POST")return j(405,{ok:false,error:"method_not_allowed"});
 if(Number(req.headers.get("content-length")||0)>100000)return j(413,{ok:false,error:"too_large"});
 const base=env("SUPABASE_URL"),key=env("SUPABASE_SERVICE_ROLE_KEY"),admin=env("PATIENT_REPORT_ADMIN_TOKEN");
 if(!base||!key||!admin)return j(503,{ok:false,error:"server_not_configured"});
 let input;try{input=await req.json();}catch{return j(400,{ok:false,error:"invalid_json"});}
 const action=String(input?.action||"");
 try{
  if(action==="create"){
   if(!requireAdmin(req,admin))return j(403,{ok:false,error:"admin_denied"});
   const caseId=String(input.case_id||"").trim().toUpperCase();
   if(!validCase(caseId)||!validCipher(input.patient_ciphertext,30000))return j(400,{ok:false,error:"invalid_input"});
   const caseRow=await db(base,key,"cases?case_id=eq."+encodeURIComponent(caseId)+"&select=case_id&limit=1");
   if(!caseRow.res.ok||!Array.isArray(caseRow.data))return j(502,{ok:false,error:"case_lookup_failed"});
   if(caseRow.data.length!==1)return j(404,{ok:false,error:"case_not_found"});
   const requestId=randomUUID(),clinicianToken=randomBytes(32).toString("base64url"),adminToken=randomBytes(32).toString("base64url");
   const expiresAt=new Date(Date.now()+VALID_DAYS*86400000).toISOString();
   const row={request_id:requestId,case_id:caseId,clinician_token_hash:sha(clinicianToken),admin_token_hash:sha(adminToken),
     patient_ciphertext:input.patient_ciphertext,expires_at:expiresAt};
   const inserted=await db(base,key,TABLE,{method:"POST",body:row,prefer:"return=minimal"});
   if(!inserted.res.ok)throw Error("create_failed");
   return j(200,{ok:true,request_id:requestId,clinician_token:clinicianToken,admin_token:adminToken,expires_at:expiresAt});
  }
  if(action==="inspect"){
   if(!validToken(input.token))return j(403,{ok:false,error:"invalid_link"});
   const found=await getByHash(base,key,"clinician_token_hash",input.token,"request_id,patient_ciphertext,status,expires_at");
   if(!found.res.ok)throw Error("lookup_failed");
   const row=found.data?.[0];if(!active(row))return j(404,{ok:false,error:"link_unavailable"});
   return j(200,{ok:true,request_id:row.request_id,patient_ciphertext:row.patient_ciphertext,
     submitted:row.status==="submitted",expires_at:row.expires_at});
  }
  if(action==="submit"){
   if(!validToken(input.token)||!validCipher(input.response_ciphertext))return j(400,{ok:false,error:"invalid_submission"});
   // The two non-medical flags are explicit and untrusted: alert metadata only.
   const callback=input.callback===true,urgent=input.urgent===true;
   const found=await getByHash(base,key,"clinician_token_hash",input.token,"request_id,case_id,status,expires_at");
   if(!found.res.ok)throw Error("lookup_failed");
   const row=found.data?.[0];if(!active(row))return j(404,{ok:false,error:"link_unavailable"});
   if(row.status!=="pending")return j(409,{ok:false,error:"already_submitted"});
   // Atomic first-writer wins. No overwrite of a received reply.
   const updated=await db(base,key,TABLE+"?request_id=eq."+encodeURIComponent(row.request_id)+
      "&status=eq.pending&expires_at=gt."+encodeURIComponent(new Date().toISOString())+"&select=request_id",{
      method:"PATCH",prefer:"return=representation",
      body:{status:"submitted",response_ciphertext:input.response_ciphertext,submitted_at:new Date().toISOString(),
        notification_status:"sending"}});
   if(!updated.res.ok)throw Error("submit_failed");
   if(!Array.isArray(updated.data)||updated.data.length!==1)return j(409,{ok:false,error:"already_submitted"});
   const mailStatus=await notify(row.case_id,callback,urgent);
   await db(base,key,TABLE+"?request_id=eq."+encodeURIComponent(row.request_id),{method:"PATCH",prefer:"return=minimal",
     body:{notification_status:mailStatus,notification_sent_at:mailStatus==="accepted"?new Date().toISOString():null}
   }).catch(()=>{});
   return j(200,{ok:true,submitted:true,notification_status:mailStatus});
  }
  if(action==="admin_read"){
   if(!validToken(input.token))return j(403,{ok:false,error:"invalid_link"});
   const found=await getByHash(base,key,"admin_token_hash",input.token,
     "request_id,patient_ciphertext,response_ciphertext,status,created_at,submitted_at,expires_at,notification_status");
   if(!found.res.ok)throw Error("lookup_failed");
   const row=found.data?.[0];if(!row||row.status==="revoked")return j(404,{ok:false,error:"link_unavailable"});
   return j(200,{ok:true,request_id:row.request_id,patient_ciphertext:row.patient_ciphertext,
     response_ciphertext:row.response_ciphertext,status:row.status,created_at:row.created_at,
     submitted_at:row.submitted_at,expires_at:row.expires_at,notification_status:row.notification_status});
  }
  return j(400,{ok:false,error:"unknown_action"});
 }catch(e){console.error("clinic_referral_beta",e?.message||"unexpected");return j(500,{ok:false,error:"temporary_failure"});}
};
import {createHash,timingSafeEqual} from "node:crypto";
const TABLE="clinic_referral_intake_v1";
const RPC="clinic_referral_finalize_v1";
const BUCKET="clinic-documents-encrypted";
const MAX=200000;
const HEX=/^[0-9a-f]{64}$/;
const SECRET=/^[A-Za-z0-9_-]{43}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CASE=/^CHIEM-[0-9]{4}-[A-HJ-NP-Z2-9]{8}$/;
function env(name){return String(Netlify.env.get(name)||"").trim()}
const sha=b=>createHash("sha256").update(b).digest("hex");
function equal(a,b){return HEX.test(a)&&HEX.test(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"))}
function json(status,data){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store, private","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow, noarchive","X-Content-Type-Options":"nosniff"}})}
function accessHeaders(key){return {apikey:key,...(key.startsWith("eyJ")?{Authorization:"Bearer "+key}:{})}}
function encodePath(s){return s.split("/").map(encodeURIComponent).join("/")}
function validEnvelope(bytes){if(bytes.length<100||bytes.length>MAX||bytes.subarray(0,8).toString()!=="PSYDOC01")return false;const wrapped=bytes.readUInt16BE(8);return wrapped>=128&&wrapped<=1024&&22+wrapped+16<bytes.length}
async function db(c,route,options={}){const r=await fetch(c.base+"/rest/v1/"+route,{method:options.method||"GET",headers:{...accessHeaders(c.key),"Content-Type":"application/json",...(options.headers||{})},body:options.body===undefined?undefined:JSON.stringify(options.body),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});return {r,data:await r.json().catch(()=>null)}}
async function notify(c,row,urgent,callback){
 const api=env("RESEND_API_KEY"),from=env("RESEND_FROM_EMAIL");if(!api||!from)return false;
 const prefix=c.test?"[TEST] ":"";
 // No identity, clinical findings, document filename or decryption key in this email.
 const subject=prefix+(urgent?"Psynovia – Dringende klinische Rückmeldung":"Psynovia – Zuweisungsbogen eingegangen");
 const text=(c.test?"FIKTIVE TESTRÜCKMELDUNG – keine Patientendaten.\n\n":"")+"Eine neue verschlüsselte klinische Rückmeldung liegt vor.\nFall-ID: "+row.case_id+"\n"+(urgent?"Rücksprache vor dem Interview erbeten.\n":callback?"Rücksprache erbeten.\n":"")+"Die Datei wird über die sichere Synchronisierung in Psynovia Local übernommen.";
 const r=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+api,"Content-Type":"application/json","Idempotency-Key":"psynovia-referral-"+(c.test?"test-":"")+row.request_id},body:JSON.stringify({from,to:["info@psynovia.de"],subject,text}),signal:AbortSignal.timeout(7000),redirect:"error"});
 if(!r.ok)return false;
 await db(c,c.table+"?request_id=eq."+row.request_id,{method:"PATCH",headers:{Prefer:"return=minimal"},body:{notification_sent_at:new Date().toISOString()}}).catch(()=>{});
 return true;
}
export function createHandler({test=false}={}){
 return async(req,context)=>{
  if(req.method!=="POST")return json(405,{ok:false,error:"method_not_allowed"});
  if(!test&&(context?.deploy?.context!=="production"||context?.deploy?.published!==true))return json(404,{ok:false,error:"not_available"});
  const base=env("SUPABASE_URL").replace(/\/$/,""),key=env("SUPABASE_SERVICE_ROLE_KEY");if(!base||!key)return json(503,{ok:false,error:"unavailable"});
  const c={base,key,test,table:test?"clinic_referral_intake_test_v1":TABLE,rpc:test?"clinic_referral_test_finalize_v1":RPC};
  try{
   if(Number(req.headers.get("content-length")||0)>280000)return json(413,{ok:false,error:"too_large"});
   const raw=await req.text();if(raw.length>280000)return json(413,{ok:false,error:"too_large"});
   let body;try{body=JSON.parse(raw)}catch{return json(400,{ok:false,error:"invalid_json"})}
   const action=body?.action,token=String(body?.token||""),proof=String(body?.key_hash||"");
   if(!SECRET.test(token)||!HEX.test(proof))return json(403,{ok:false,error:"link_unavailable"});
   const th=sha(token);
   const found=await db(c,c.table+"?token_hash=eq."+th+"&select=request_id,case_id,key_hash,prefill_ciphertext,expires_at,submitted_at,notification_sent_at&limit=1");
   const row=found.data?.[0];
   if(!found.r.ok||!row||!equal(row.key_hash,proof)||!UUID.test(row.request_id)||!CASE.test(row.case_id)||new Date(row.expires_at).getTime()<=Date.now())return json(403,{ok:false,error:"link_unavailable"});
   if(!test){
    const t=await db(c,"clinic_document_upload_tokens_v2?token_hash=eq."+th+"&purpose=eq.clinic_collateral&mode=eq.live&select=case_id,expires_at,revoked_at&limit=1");
    const tr=t.data?.[0];
    const cs=await db(c,"cases?case_id=eq."+encodeURIComponent(row.case_id)+"&select=payment_status,status&limit=1");
    if(!t.r.ok||!tr||tr.case_id!==row.case_id||tr.revoked_at||new Date(tr.expires_at).getTime()<=Date.now()||!cs.r.ok||cs.data?.[0]?.payment_status!=="clinic_paid"||!["clinic_ready_for_access","clinic_access_granted","assessment_pending","download_ready","assessment_uploaded","assessment_completed","result_uploaded","completed","active"].includes(cs.data?.[0]?.status))return json(403,{ok:false,error:"link_unavailable"});
   }
   if(action==="inspect")return json(200,{ok:true,request_id:row.request_id,case_id:row.case_id,submitted:!!row.submitted_at,expires_at:row.expires_at,...(!row.submitted_at?{patient_ciphertext:row.prefill_ciphertext}:{})});
   if(action!=="submit")return json(400,{ok:false,error:"unknown_action"});
   if(row.submitted_at)return json(200,{ok:true,submitted:true,already_submitted:true});
   const encoded=String(body.encrypted_document||"");
   if(!/^[A-Za-z0-9_-]+$/.test(encoded)||encoded.length>267000)return json(400,{ok:false,error:"invalid_document"});
   let bytes=Buffer.from(encoded,"base64url");if(!validEnvelope(bytes))return json(400,{ok:false,error:"invalid_document"});
   const path=(test?"__referral_test__/":row.case_id+"/")+row.request_id+".enc";
   const url=base+"/storage/v1/object/"+BUCKET+"/"+encodePath(path);
   const put=await fetch(url,{method:"POST",headers:{...accessHeaders(key),"Content-Type":"application/octet-stream","x-upsert":"false"},body:bytes,signal:AbortSignal.timeout(8000),redirect:"error"});
   if(!put.ok){
    // If a previous attempt stored the immutable ciphertext but lost its response,
    // finalize that same object. Never overwrite another submitted response.
    const get=await fetch(base+"/storage/v1/object/authenticated/"+BUCKET+"/"+encodePath(path),{headers:accessHeaders(key),signal:AbortSignal.timeout(8000),redirect:"error"});
    if(!get.ok)return json(503,{ok:false,error:"storage_failed"});
    const len=Number(get.headers.get("content-length")||0);if(len>MAX)return json(409,{ok:false,error:"storage_conflict"});
    bytes=Buffer.from(await get.arrayBuffer());if(!validEnvelope(bytes))return json(409,{ok:false,error:"storage_conflict"});
   }
   const final=await db(c,"rpc/"+c.rpc,{method:"POST",body:{p_request_id:row.request_id,p_token_hash:th,p_key_hash:proof,p_size:bytes.length,p_sha:sha(bytes)}});
   if(!final.r.ok||final.data?.ok!==true)return json(503,{ok:false,error:"finalize_failed"});
   // Do not block or undo a persisted answer because email sending fails.
   const mail=final.data.already_submitted?false:await notify(c,row,body.urgent===true,body.callback===true).catch(()=>false);
   return json(200,{ok:true,submitted:true,notification_status:mail?"accepted":final.data.already_submitted?"already_handled":"failed"});
  }catch{return json(503,{ok:false,error:"temporary_failure"})}
 }
}
export default createHandler();

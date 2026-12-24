import {dispatch} from './praxiskalender-mail-test.mjs';
import {createHash} from 'node:crypto';
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, TOKEN=/^[A-Za-z0-9_-]{43}$/;
const PROJECT='https://vbwmtfndmechunmehijw.supabase.co';
export default async function handler(req,context){
 if(req.method!=='POST')return reply({error:'Nur POST erlaubt.'},405);
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')return reply({error:'Ungültige Herkunft.'},403);
 if(!req.headers.get('content-type')?.includes('application/json'))return reply({error:'JSON erforderlich.'},415);
 if(Number(req.headers.get('content-length')||0)>4096)return reply({error:'Anfrage zu groß.'},413);
 let p;try{const raw=await req.text();if(raw.length>4096)return reply({error:'Anfrage zu groß.'},413);p=JSON.parse(raw)}catch{return reply({error:'Ungültige Anfrage.'},400)}
 if(!p||typeof p!=='object'||Array.isArray(p))return reply({error:'Ungültige Anfrage.'},400);
 // This deliberately uses the already-configured server-only project credentials.
 // Neither a secret nor any production RPC may be passed or selected by the caller.
 const url=(Netlify.env.get('SUPABASE_URL')||'').replace(/\/$/,'');
 const key=Netlify.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
 const ready=url===PROJECT&&!!key;
 if(p.op==='health')return reply({ok:true,version:1,test:true,backend_configured:ready,public_enabled:false});
 if(p.op==='public_list')return reply({enabled:false,slots:[]});
 if(!['invite_list','invite_book'].includes(p.op)||typeof p.token!=='string'||!TOKEN.test(p.token))return reply({error:'Testlink ungültig oder abgelaufen.'},404);
 if(p.op==='invite_book'&&(typeof p.slot_id!=='string'||!ID.test(p.slot_id)))return reply({error:'Ungültiger Termin.'},400);
 if(!ready)return reply({error:'Test-Backend noch nicht verbunden.'},503);
 const h={'apikey':key,'Content-Type':'application/json','Accept':'application/json'};
 if(key.startsWith('eyJ'))h.Authorization='Bearer '+key;
 const token_hash=createHash('sha256').update(p.token,'ascii').digest('hex');
 const payload={token_hash,...(p.op==='invite_book'?{slot_id:p.slot_id}:{})};
 try{
  const r=await fetch(PROJECT+'/rest/v1/rpc/psycal_test_guest_v1',{method:'POST',headers:h,body:JSON.stringify({p_op:p.op,p_payload:payload}),signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!r.ok)return reply({error:'Testbuchung derzeit nicht verfügbar.'},503);
  const j=await r.json();if(!j||typeof j!=='object'||Array.isArray(j))return reply({error:'Ungültige Serverantwort.'},503);
  const status=[400,404,409,429,503].includes(j.status)?j.status:400;
  if(!j.error && p.op==='invite_book' && j.status==='booked' && ID.test(j.receipt||'')){
   try{const task=dispatch({invitationId:j.receipt,context}).catch(()=>{});if(typeof context?.waitUntil==='function')context.waitUntil(task);else await task;}catch{/* booking remains successful; scheduled worker retries */}
  }
  return j.error?reply({error:String(j.error).slice(0,200)},status):reply(j);
 }catch{return reply({error:'Testbuchung derzeit nicht verfügbar.'},503)}
}
export const config={rateLimit:{action:'rate_limit',aggregateBy:'ip',windowSize:60,windowLimit:25}};

const PROJECT = 'https://vbwmtfndmechunmehijw.supabase.co';
const RECIPIENT = 'info@psynovia.de';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RPC = 'psycal_test_mail_dispatch_v1';
const TEST = true;
function env(name) { return String(Netlify.env.get(name) || '').trim(); }
function settings() {
  const url=env('SUPABASE_URL').replace(/\/$/,'');
  const dbKey=env('SUPABASE_SERVICE_ROLE_KEY'),mailKey=env('RESEND_API_KEY'),from=env('RESEND_FROM_EMAIL');
  if(url!==PROJECT||!dbKey||!mailKey||!from) return null;
  return {dbKey,mailKey,from};
}
async function rpc(c,op,payload) {
  const headers={'apikey':c.dbKey,'Content-Type':'application/json','Accept':'application/json'};
  if(c.dbKey.startsWith('eyJ')) headers.Authorization='Bearer '+c.dbKey;
  const r=await fetch(PROJECT+'/rest/v1/rpc/'+RPC,{method:'POST',headers,body:JSON.stringify({p_op:op,p_payload:payload}),signal:AbortSignal.timeout(6000),redirect:'error'});
  if(!r.ok) throw Error('calendar rpc failed');
  const j=await r.json();if(j.error)throw Error('calendar rpc rejected');
  return j;
}
export function buildMail(job,from) {
  if(!UUID.test(job.invitation_id)||typeof job.case_ref!=='string'||!job.case_ref||job.case_ref.length>128||/[\x00-\x1f\x7f]/.test(job.case_ref))throw Error('invalid reference');
  const locations={Video:'Online-Videotermin',Klinik:'Vor-Ort-Termin · Klinik',Praxis:'Vor-Ort-Termin · Praxis'};
  if(!Object.hasOwn(locations,job.location))throw Error('invalid location');
  const d=new Date(job.start_at),end=new Date(job.end_at);
  if(!Number.isFinite(+d)||!Number.isFinite(+end)||end<=d)throw Error('invalid time');
  const date=new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',weekday:'long',day:'2-digit',month:'2-digit',year:'numeric'}).format(d);
  const time=new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return {from,to:[RECIPIENT],subject:(TEST?'[TEST] ':'')+'Psynovia – Neuer Termin gebucht',
    text:(TEST?'Fiktive Testbuchung – keine Patientendaten.\n\n':'')+'Ein Termin wurde verbindlich gebucht.\n\nFall-ID: '+job.case_ref+'\nDatum: '+date+'\nUhrzeit: '+time.format(d)+'–'+time.format(end)+' Uhr (Europe/Berlin)\nTerminart: '+locations[job.location]+'\n\nDer Kalender in Psynovia Local ist die aktuelle Terminübersicht.'};
}
export async function dispatch({invitationId=null,context,max=1}={}) {
  if(!TEST && (context?.deploy?.context !== 'production' || context?.deploy?.published!==true))return {processed:0,disabled:true};
  if(invitationId!==null&&!UUID.test(invitationId))return {processed:0,disabled:true};
  const c=settings();if(!c)return {processed:0,disabled:true};
  let processed=0;
  for(let i=0;i<Math.min(max,2);i++){
    const {job}=await rpc(c,'claim',invitationId?{invitation_id:invitationId}:{});
    if(!job)break;
    let result='retry';
    try{
      const payload=buildMail(job,c.from);
      const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+c.mailKey,'Content-Type':'application/json','Idempotency-Key':'psynovia-calendar-'+(TEST?'test-':'')+job.invitation_id},body:JSON.stringify(payload),signal:AbortSignal.timeout(7000),redirect:'error'});
      if(r.ok)result='accepted';
      else if([400,401,403,404,422].includes(r.status))result='failed';
      // Other failures (including timeout) retry with the same idempotency key.
    }catch{ /* no response, no provider body, no case reference in logs */ }
    await rpc(c,'finish',{invitation_id:job.invitation_id,claim_id:job.claim_id,result});
    processed++;
  }
  return {processed};
}
export default async function(_req,context){
  // Scheduled functions cannot be invoked through a public HTTP URL.
  // A second context check also prevents the production outbox from previews.
  if(TEST)return new Response('Test queue is dispatched only from a test booking.',{status:200});
  try { const r=await dispatch({context,max:1});return Response.json({processed:r.processed}); }
  catch{return Response.json({error:'Calendar mail worker failed.'},{status:503});}
}
export const config={schedule:'*/10 * * * *'};

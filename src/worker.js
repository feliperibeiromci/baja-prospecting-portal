import { parseCounts } from './counts.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function review(request, env) {
  const fail = (error, code) => json({error}, code);
  if (request.method !== 'POST') return fail('POST required',405);
  if (request.headers.get('Origin') !== new URL(request.url).origin ||
      request.headers.get('Content-Type') !== 'application/json') return fail('Invalid request',403);
  const {REVIEW_PASSWORD:pw, REVIEW_WEBHOOK_KEY:key, REVIEW_WEBHOOK_URL:hook, REVIEW_OWNER:reviewer} = env;
  if (!pw || pw.length < 16 || !key || key.length < 32 || pw === key ||
      key === env.N8N_PORTAL_KEY || pw === env.N8N_PORTAL_KEY ||
      !/^[a-z0-9._+-]+@skaled\.com$/i.test(reviewer || '') ||
      !/^https:\/\/skaledai\.app\.n8n\.cloud\/webhook\/baja-reentry-review-[a-z0-9-]+$/.test(hook || ''))
    return fail('Review is not configured.',503);
  const digest = s => crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  if (!crypto.subtle.timingSafeEqual(await digest(request.headers.get('X-Review-Password') || ''),await digest(pw)))
    return fail('Check your review password.',401);
  const {action,id,version,profile,confirmed} = await request.json().catch(()=>null) || {};
  if (!['list','Approve','Hold','Reject'].includes(action)) return fail('Invalid action',400);
  if (action !== 'list' && (!Number.isSafeInteger(Number(id)) || Number(id)<1 || typeof version !== 'string' || !version))
    return fail('Refresh the queue.',400);
  if (action === 'Approve' && (!['1','2','3'].includes(profile) || confirmed!==true))
    return fail('Verify the evidence and ICP.',400);
  try {
    const response = await fetch(hook,{
      method:'POST',redirect:'manual',
      headers:{'Content-Type':'application/json','X-Baja-Review-Key':key},
      body:JSON.stringify({action,id,version,profile,confirmed,reviewer})
    });
    if (!response.ok) return fail('Review service returned HTTP '+response.status+'. Refresh before retrying.',502);
    const result = await response.json().catch(()=>null);
    if (!result) return fail('No receipt returned. Refresh the queue before retrying.',502);
    if (action==='list' && (result.ok!==true || !Array.isArray(result.rows))) return fail('The queue returned an unexpected response.',502);
    if (!response.ok || result?.ok !== true || (action === 'list' ? !Array.isArray(result.rows) :
        !result.status || String(result.id)!==String(id))) throw Error();
    return json(action==='list' ? {rows:result.rows} : {status:result.status});
  } catch {
    return fail('Could not confirm the result. Refresh before retrying.',502);
  }
}

const reviewPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Re-entry Review | Baja</title>
<style>body{margin:auto;max-width:810px;background:#f2f6fb;color:#132d48;font:16px/1.5 system-ui;padding:6vw}article,form{border:1px solid #dae2ea;border-radius:16px;background:white;padding:24px;margin:18px 0;overflow-wrap:anywhere}button,input,select{font:inherit;border:1px solid #bccddd;border-radius:9px;padding:10px;margin:4px;max-width:95%}button{cursor:pointer;color:#123855;background:#eef4fa}button:first-of-type{background:#006e68;color:white}button:disabled{opacity:.45;cursor:default}a{color:#006863}h2{margin:0}small{font-weight:bold;color:#246169}#msg{font-weight:bold}label{display:block;margin:12px 0}</style>
<a href="/">← Baja prospecting</a><h1>Re-entry Review</h1>
<p>Check the new buying signal and select an ICP. Approval runs qualification again. It won't update the CRM or enroll anyone in a sequence.</p>
<form><label>Reviewer password <input type=password required autocomplete=current-password></label><button>Load queue</button><button type=reset>Lock</button></form>
<p role=status id=msg></p><main></main>
<script>
const form=document.querySelector('form'),pass=form.querySelector('input'),main=document.querySelector('main'),msg=document.querySelector('#msg');
let busy=false,epoch=0;
function lock(){epoch++;pass.value='';main.replaceChildren();msg.textContent=''}
form.onreset=lock;window.onpagehide=lock;
function el(tag,text,parent){const e=document.createElement(tag);e.textContent=text;parent.append(e);return e}
async function call(payload){
 const res=await fetch('/api/re-entry',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Password':pass.value},body:JSON.stringify(payload)});
 const data=await res.json();if(!res.ok)throw Error(data.error);return data
}
async function load(change){
 if(busy)return;busy=true;let token=epoch,receipt='';main.replaceChildren();msg.textContent='Checking…';
 try{
 if(change)receipt=(await call(change)).status+' · ';
 if(token!==epoch)return;
 const {rows}=await call({action:'list'});if(token!==epoch)return;
 msg.textContent=receipt+(rows.length?rows.length+' in review':'No companies waiting for review.');
 for(const row of rows){
 const card=el('article','',main);el('small',row.status.toUpperCase()+' · '+row.domain,card);
 el('h2',row.company,card);el('p','Last reviewed '+row.last+' · Signal '+row.event,card);el('p',row.signal,card);
 try{const u=new URL(row.source);if(['https:','http:'].includes(u.protocol)){const a=el('a','View evidence on '+u.hostname,card);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer'}}catch{}
 const label=el('label','ICP ',card),sel=el('select','',label);
 ['Choose profile','1 · Complex Operations','2 · Retail Entry','3 · Regional Growth'].forEach((s,i)=>sel.add(new Option(s,i||'')));sel.value=row.profile||'';
 const check=el('input','',el('label',row.blocked?'Approval blocked. Check history and signal.':'I verified the new signal and ICP.',card));check.type='checkbox';check.disabled=row.blocked;
 for(const action of ['Approve','Hold','Reject']){
 const b=el('button',action,card);
 if(action==='Approve'){const sync=()=>b.disabled=row.blocked||!check.checked||!sel.value;check.onchange=sel.onchange=sync;sync()}
 b.onclick=()=>{if(confirm(action+' '+row.domain+'?'))load({action,id:row.id,version:row.version,profile:sel.value,confirmed:check.checked})};
 }
 }
 }catch(e){if(epoch===token)msg.textContent=receipt+e.message}finally{busy=false}
}
form.onsubmit=e=>{e.preventDefault();load()};
</script></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/re-entry') return review(request, env);
    if (url.pathname === '/api/review-page') return new Response(reviewPage, {headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    }});
    if (url.pathname === "/api/prospect") {
      if (request.method !== "POST") {
        return json({ error: "Method not allowed" }, 405);
      }

      const body = await request.json().catch(() => null);
      let counts;
      try { counts = parseCounts(body); }
      catch (error) { return json({ error: error.message }, 400); }

      if (!env.N8N_WEBHOOK_URL || !env.N8N_PORTAL_KEY) {
        return json({ error: "Research API is not configured." }, 503);
      }

      try {
        const response = await fetch(env.N8N_WEBHOOK_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Baja-Portal-Key": env.N8N_PORTAL_KEY
          },
          body: JSON.stringify(counts)
        });

        const data = await response.json().catch(() => null);

        if (!response.ok || data?.status !== "accepted") {
          return json({
            error: "The research workflow did not accept the request."
          }, 502);
        }

        return json({
          status: "accepted",
          message: "Research request started successfully.",
          ...counts
        }, 202);
      } catch (error) {
        console.error("n8n connection error", error);
        return json({
          error: "Unable to connect to the research workflow."
        }, 502);
      }
    }

    return env.ASSETS.fetch(request);
  }
};

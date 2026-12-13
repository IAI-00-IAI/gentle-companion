// Screen check for spec S31 (c): an invitation with no address makes the box required, and blocks
// the send. Served statically because the rule is decided in the client, so it needs no daemon:
//
//   node verify/invite-endpoint-required.mjs http://127.0.0.1:<port>
//
// The last two checks are the pair that matters: empty sends nothing, an address sends one. A check
// that only saw the refusal could pass on a page that never sends at all.

// Screen check: an invitation with no address makes the box required, and blocks the send.
import { spawn } from 'node:child_process';
const [url] = process.argv.slice(2);
const PORT = 9359;
const chrome = spawn('chromium', ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function page() { for (let i=0;i<60;i++){ try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const p=j.find(e=>e.type==='page'); if(p) return p; } catch {} await sleep(250);} throw new Error('no devtools'); }
const p = await page(); const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r)=>ws.addEventListener('open', r, {once:true}));
let id=1; const pend=new Map();
ws.addEventListener('message',(e)=>{const m=JSON.parse(e.data); const w=pend.get(m.id); if(w){pend.delete(m.id); w(m);}});
const send=(method,params={})=>{const i=id++; ws.send(JSON.stringify({id:i,method,params})); return new Promise(r=>pend.set(i,r));};
async function ev(expr){ const a=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true}); if(a.result?.exceptionDetails) throw new Error(a.result.exceptionDetails.exception?.description); return a.result?.result?.value; }
const fail=[]; const check=(n,ok,d)=>{ console.log(`  ${ok?'ok  ':'FAIL'}  ${n}${d===undefined?'':` -- ${d}`}`); if(!ok) fail.push(n); };
try {
  await send('Page.enable'); await send('Network.enable');
  // Count POSTs to the invite route: the point is that nothing is sent.
  await send('Page.navigate',{url:`${url}/federation`}); await sleep(2000);
  // Installed AFTER the navigation: a counter set before it is wiped by the very navigation it is
  // meant to measure, and then reads `undefined` -- which is not zero and must not be treated as one.
  await ev(`window.__posts=0; const o=window.fetch.bind(window); window.fetch=(...a)=>{ const u=String(a[0]); const m=(a[1]&&a[1].method)||'GET'; if(u.includes('/api/federation/invite')&&m.toUpperCase()==='POST') window.__posts++; return o(...a); };`);
  // open the invitation sheet and its accept tab
  await ev(`[...document.querySelectorAll('button')].find(b=>/invit/i.test(b.textContent))?.click()`); await sleep(600);
  await ev(`[...document.querySelectorAll('button')].find(b=>/acept|accept/i.test(b.textContent))?.click()`); await sleep(600);
  // an invitation with NO endpoint, which is what the HP emits on a loopback bind
  const invite = JSON.stringify({ kind:'gentle-companion/invite', version:1, label:'HP', signingPublicKey:'ab'.repeat(32), transportKey:'nodekey:'+'cd'.repeat(32), address:'tcpGFwWCCOks6mXDzVy8C28U_X9uz3wTJ9UuwV4Y0aE24dhCyVB2FrWCDGua', endpoint:null, issuedAt:new Date().toISOString(), expiresInHours:1, fingerprint:'ef'.repeat(32) });
  await ev(`(()=>{ const t=document.querySelector('#federation-invite-paste'); const s=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; s.call(t, ${JSON.stringify(invite)}); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await sleep(500);
  const state = await ev(`(()=>{
    const f=document.querySelector('#federation-invite-endpoint');
    const hint=document.querySelector('#federation-invite-endpoint-hint')?.textContent.trim()||'';
    const mark=document.querySelector('.required')!==null;
    return { required:f?.getAttribute('aria-required'), mark, hint };
  })()`);
  check('the field says it is required', state?.required === 'true', `aria-required=${state?.required}`);
  check('and the mark is visible', state?.mark === true);
  check('and the sentence explains why, instead of reproaching', /127\.0\.0\.1/.test(state?.hint||''), state?.hint?.slice(0,60));
  // press accept with the box empty: it must refuse locally and send nothing
  await ev(`[...document.querySelectorAll('button')].find(b=>/acept|accept/i.test(b.textContent) && b.type==='submit')?.click()`); await sleep(800);
  const after = await ev(`(()=>({ posts: window.__posts, alert: document.querySelector('.field-refusal')?.textContent.trim()||'', invalid: document.querySelector('#federation-invite-endpoint')?.classList.contains('invalid') }))()`);
  check('the counter survived the navigation', typeof after?.posts === 'number', `posts=${after?.posts}`);
  check('nothing was sent to the daemon', after?.posts === 0, `posts=${after?.posts}`);
  check('the field is marked invalid', after?.invalid === true);
  check('and a sentence sits next to it', (after?.alert||'').length > 20, (after?.alert||'').slice(0,60));
  // now type an address and press again: it must try to send
  await ev(`(()=>{ const i=document.querySelector('#federation-invite-endpoint'); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(i,'http://192.168.2.20:43724'); i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
  await sleep(300);
  await ev(`[...document.querySelectorAll('button')].find(b=>/acept|accept/i.test(b.textContent) && b.type==='submit')?.click()`); await sleep(1000);
  const sent = await ev(`window.__posts`);
  check('with an address it does send', sent > 0, `posts=${sent}`);
  console.log(fail.length===0?'\nPASS: the requirement follows the document':`\nFAIL: ${fail.join(', ')}`);
  process.exitCode = fail.length===0?0:1;
} catch(e){ console.error('ERROR:', e.message); process.exitCode=1; }
finally { ws.close(); chrome.kill('SIGTERM'); }

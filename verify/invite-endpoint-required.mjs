// Spec S31 (c), on the screen: the address box is required only when the invitation carries none.
//
//   node verify/invite-endpoint-required.mjs <console-url> [carries]
//
//   (no argument)  the document carries no address  -> the box is required and blocks the send
//   carries        the document carries one         -> the box is optional and the document's wins
//
// Both modes matter, and the second is what keeps the rule conditional rather than general: a peer
// reachable only through a tunnel is legitimate, and rejecting it would be the easy wrong answer.
//
// The document's `fingerprint` is the sha256 of its signing key -- what `parse_invite` verifies --
// so it is computed here. A hand-written one is refused by the daemon, which once made a check that
// only counted requests look like a check that a peer was registered.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const [url, mode] = process.argv.slice(2);
if (!url) {
  console.error('usage: node verify/invite-endpoint-required.mjs <console-url> [carries]');
  process.exit(2);
}
const carries = mode === 'carries';
const WAIT = Number(process.env.PROBE_WAIT_MS ?? 15000);

const key = carries ? 'a1'.repeat(32) : 'ab'.repeat(32);
const fingerprint = createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex');
const DOC_ENDPOINT = 'http://10.0.0.7:43724';
const document = {
  kind: 'gentle-companion/invite',
  version: 1,
  label: carries ? 'Con dirección' : 'Sin dirección',
  signingPublicKey: key,
  transportKey: 'nodekey:' + 'cd'.repeat(32),
  address: 'tcp' + 'A'.repeat(43),
  endpoint: carries ? DOC_ENDPOINT : null,
  issuedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  expiresInHours: 1,
  fingerprint
};

const PORT = carries ? 9361 : 9360;
const chrome = spawn('chromium', ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function page() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const found = pages.find((entry) => entry.type === 'page');
      if (found) return found;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('devtools never answered');
}

const target = await page();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => socket.addEventListener('open', r, { once: true }));
let id = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (waiter) { pending.delete(message.id); waiter(message); }
});
const send = (method, params = {}) => {
  const i = id++;
  socket.send(JSON.stringify({ id: i, method, params }));
  return new Promise((r) => pending.set(i, r));
};
async function evaluate(expression) {
  const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (answer.result?.exceptionDetails) throw new Error(answer.result.exceptionDetails.exception?.description ?? 'threw');
  return answer.result?.result?.value;
}

const fail = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail === undefined ? '' : ` -- ${detail}`}`);
  if (!ok) fail.push(name);
};

const setValue = (selector, value, prototype) => `(() => {
  const node = document.querySelector(${JSON.stringify(selector)});
  const setter = Object.getOwnPropertyDescriptor(${prototype}.prototype, 'value').set;
  setter.call(node, ${JSON.stringify(value)});
  node.dispatchEvent(new Event('input', { bubbles: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

try {
  await send('Page.enable');
  await send('Page.navigate', { url: `${url}/federation` });
  await sleep(2000);
  // Installed after the navigation: a counter set before it is wiped by the very navigation it is
  // meant to measure, and then reads `undefined`, which is not zero.
  await evaluate(`window.__posts=0; const o=window.fetch.bind(window); window.fetch=(...a)=>{ const u=String(a[0]); const m=(a[1]&&a[1].method)||'GET'; if(u.includes('/api/federation/invite')&&m.toUpperCase()==='POST') window.__posts++; return o(...a); };`);

  await evaluate(`[...document.querySelectorAll('button')].find(b=>/invit/i.test(b.textContent))?.click()`);
  await sleep(600);
  await evaluate(`[...document.querySelectorAll('button')].find(b=>/acept|accept/i.test(b.textContent))?.click()`);
  await sleep(600);
  await evaluate(setValue('#federation-invite-paste', JSON.stringify(document, null, 2), 'HTMLTextAreaElement'));
  await sleep(500);

  const state = await evaluate(`(() => {
    const field = document.querySelector('#federation-invite-endpoint');
    return {
      required: field?.getAttribute('aria-required'),
      marked: document.querySelector('.required') !== null,
      hint: document.querySelector('#federation-invite-endpoint-hint')?.textContent.trim() ?? ''
    };
  })()`);

  if (carries) {
    check('with an address in the document the box is optional', state.required === 'false', `aria-required=${state.required}`);
    check('and the row says which one it carries', state.hint.includes(DOC_ENDPOINT), state.hint.slice(0, 70));
  } else {
    check('with no address in the document the box is required', state.required === 'true', `aria-required=${state.required}`);
    check('and the mark is visible', state.marked === true);
    check('and the sentence explains why', /127\.0\.0\.1/.test(state.hint), state.hint.slice(0, 60));
  }

  const submit = () => evaluate(`[...document.querySelectorAll('button')].find(b=>/acept|accept/i.test(b.textContent) && b.type==='submit')?.click()`);

  // Accept with the box empty, in both modes.
  await submit();
  await sleep(1200);
  const afterEmpty = await evaluate(`(() => ({
    posts: window.__posts,
    refusal: document.querySelector('.field-refusal')?.textContent.trim() ?? '',
    invalid: document.querySelector('#federation-invite-endpoint')?.classList.contains('invalid') ?? false
  }))()`);
  check('the counter survived the navigation', typeof afterEmpty.posts === 'number', `posts=${afterEmpty.posts}`);

  if (carries) {
    check('an empty box sends anyway, because the document has one', afterEmpty.posts === 1, `posts=${afterEmpty.posts}`);
    check('and no local refusal appears', afterEmpty.refusal === '', afterEmpty.refusal.slice(0, 60));
  } else {
    check('an empty box sends nothing', afterEmpty.posts === 0, `posts=${afterEmpty.posts}`);
    check('and the field is marked', afterEmpty.invalid === true);
    check('and the sentence sits next to it', afterEmpty.refusal.length > 20, afterEmpty.refusal.slice(0, 60));
    await evaluate(setValue('#federation-invite-endpoint', 'http://192.168.2.20:43724', 'HTMLInputElement'));
    await sleep(300);
    await submit();
    await sleep(1500);
    const sent = await evaluate(`window.__posts`);
    check('with an address it does send', sent === 1, `posts=${sent}`);
  }

  // The peer exists, and carries the endpoint the rule promised it would.
  const peers = await evaluate(`fetch('/api/federation/peers').then(r=>r.json()).then(a=>(a.peers||[]).filter(p=>p.fingerprint===${JSON.stringify(fingerprint)}))`);
  check('the peer was registered', peers.length === 1, `found ${peers.length}`);
  check('and it has an endpoint', peers[0]?.has_endpoint === true, `has_endpoint=${peers[0]?.has_endpoint}`);

  console.log(fail.length === 0 ? `\nPASS: ${carries ? 'optional when the document carries one' : 'required only when nothing carries it'}` : `\nFAIL: ${fail.join(', ')}`);
  process.exitCode = fail.length === 0 ? 0 : 1;
} catch (cause) {
  console.error(`\nERROR: ${cause.message}`);
  process.exitCode = 1;
} finally {
  socket.close();
  chrome.kill('SIGTERM');
}

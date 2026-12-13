// Does `watched` follow a live watcher, or is the field decorative?
//
//   node verify/federated-watched-link.mjs <console-url>
//
// The link nobody had measured: `GET /api/federation/sessions` reports `watched`, and the console
// stops polling when it is true. If it never becomes true, the channel is built and the polling
// never stops -- exactly the shape of the defect that shipped a disconnected channel a day ago.
//
// It registers a peer whose invitation carries an address, opens a socket, sends the same
// `federated.watch` the component sends, and reads the aggregate while the watcher is supposed to
// be live. No real remote session is needed: the question is whether the registry reflects the
// watcher, not whether the peer answers.

import { createHash } from 'node:crypto';

const [url] = process.argv.slice(2);
if (!url) {
  console.error('usage: node verify/federated-watched-link.mjs <console-url>');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = '99'.repeat(32);
const fingerprint = createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex');

const document = {
  kind: 'gentle-companion/invite',
  version: 1,
  label: 'watched-link',
  signingPublicKey: key,
  transportKey: 'nodekey:' + 'cd'.repeat(32),
  address: 'tcp' + 'A'.repeat(43),
  endpoint: 'http://127.0.0.1:9',   // port 9 (discard): reachable address shape, nothing listening
  issuedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  expiresInHours: 1,
  fingerprint
};

async function aggregate() {
  const answer = await (await fetch(url + '/api/federation/sessions')).json();
  const row = (answer.peers ?? []).find((p) => p.fingerprint === fingerprint);
  return row === undefined ? null : row.watched;
}

const fail = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail === undefined ? '' : ` -- ${detail}`}`);
  if (!ok) fail.push(name);
};

const registered = await fetch(url + '/api/federation/invite', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ invitation: document })
});
check('the peer is registered with an address', registered.status === 201, `http ${registered.status}`);

const before = await aggregate();
check('before watching, `watched` is not true', before !== true, `watched=${before}`);

const socketUrl = url.replace(/^http/, 'ws') + '/ws/browser';
const socket = new WebSocket(socketUrl);
let opened = false;
await new Promise((resolve) => {
  socket.addEventListener('open', () => { opened = true; resolve(); }, { once: true });
  socket.addEventListener('error', resolve, { once: true });
  setTimeout(resolve, 5000);
});

if (opened) {
  socket.send(JSON.stringify({
    type: 'federated.watch',
    peer: fingerprint,
    session: 'session-that-does-not-need-to-exist'
  }));
}

// Poll for the flip rather than sleeping a fixed time: a sleep long enough for the slowest path
// makes every run slow, and a short one turns a late answer into a failure.
let during = null;
for (let attempt = 0; attempt < 40; attempt += 1) {
  during = await aggregate();
  if (during === true) break;
  await sleep(250);
}
check('while the watcher is live, `watched` becomes true', during === true, `watched=${during}`);

if (opened) {
  socket.send(JSON.stringify({
    type: 'federated.unwatch',
    peer: fingerprint,
    session: 'session-that-does-not-need-to-exist'
  }));
}

let after = null;
for (let attempt = 0; attempt < 40; attempt += 1) {
  after = await aggregate();
  if (after !== true) break;
  await sleep(250);
}
check('and after unwatching it goes back', after !== true, `watched=${after}`);

socket.close();
console.log(fail.length === 0 ? '\nPASS: `watched` follows the watcher' : `\nFAIL: ${fail.join(', ')}`);
process.exitCode = fail.length === 0 ? 0 : 1;

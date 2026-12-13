// Does the channel deliver, or does the feed only look alive because it polls?
//
//   node verify/federated-channel-probe.mjs <console-url> <peer-fingerprint> <session-id> [since-seq]
//
// Why a raw socket and not the console: the feed refreshes every four seconds on its own, so a
// feed that updates proves nothing about the channel. It looks identical whether `federated.event`
// arrives or the poller happened to fire. This opens its own socket, asks to watch, and waits for
// the frame -- so the answer is about the daemon-to-client path and nothing else.
//
// The distinction the probe makes, and neither side could make by looking at the screen:
//
//   frame arrives, feed updates   ->  the channel works, the poller is redundant
//   no frame, feed updates        ->  the poller works and the channel is dead
//   no frame, no update           ->  neither works
//
// It sends the same frame the component sends (`FederatedFeed.svelte`), including `since` when a
// cursor is known, because the watcher forwards it to the peer and without it the peer replays
// its whole log.

import { spawn } from 'node:child_process';

const [url, peer, session, sinceArg] = process.argv.slice(2);
if (!url || !peer || !session) {
  console.error('usage: node verify/federated-channel-probe.mjs <console-url> <peer-fp> <session-id> [since-seq]');
  process.exit(2);
}

const WAIT_MS = Number(process.env.PROBE_WAIT_MS ?? 120000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The socket lives in the page's origin, and the handshake is the console's own: no token on
// loopback, `pi-companion` + `token.<t>` otherwise. A raw Node WebSocket cannot set that
// subprotocol per-connection as easily as the page can, so the probe borrows a page.
const PORT = 9356;
const chrome = spawn(
  'chromium',
  ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' }
);

async function target() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const pages = await response.json();
      const page = pages.find((entry) => entry.type === 'page');
      if (page) return page;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('devtools never answered');
}

const page = await target();
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));

let nextId = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (waiter) {
    pending.delete(message.id);
    waiter(message);
  }
});

function send(method, params = {}) {
  const id = nextId++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
}

async function evaluate(expression) {
  const answer = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (answer.result?.exceptionDetails) {
    throw new Error(answer.result.exceptionDetails.exception?.description ?? 'evaluate threw');
  }
  return answer.result?.result?.value;
}

try {
  await send('Page.enable');
  // Any page on the origin gives us the console's socket and its subprotocol rules. The feed page
  // is used rather than a blank one because it is same-origin and already served.
  await send('Page.navigate', { url: `${url}/federation` });
  await sleep(1500);

  // Install the probe in the page: open a socket, ask to watch, and collect every frame that
  // matters. The page keeps the record so the probe can read it whenever it needs to.
  const since = sinceArg === undefined ? null : Number(sinceArg);
  await evaluate(`
    (() => {
      window.__probe = { events: [], closed: null, opened: false, sent: false, error: null };
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws/browser';
      let socket;
      try {
        socket = new WebSocket(url);
      } catch (cause) {
        window.__probe.error = String(cause);
        return;
      }
      window.__probeSocket = socket;
      socket.addEventListener('open', () => {
        window.__probe.opened = true;
        const frame = { type: 'federated.watch', peer: ${JSON.stringify(peer)}, session: ${JSON.stringify(session)} };
        ${since === null ? '' : 'frame.since = ' + JSON.stringify(since) + ';'}
        socket.send(JSON.stringify(frame));
        window.__probe.sent = true;
      });
      socket.addEventListener('message', (message) => {
        let parsed;
        try { parsed = JSON.parse(message.data); } catch { return; }
        if (parsed.type === 'federated.event') {
          window.__probe.events.push({ at: Date.now(), session: parsed.session, peer: parsed.peer, message: parsed.message });
        }
        if (parsed.type === 'federated.closed') {
          window.__probe.closed = { at: Date.now(), reason: parsed.reason };
        }
      });
      socket.addEventListener('error', () => { window.__probe.error = 'socket error'; });
      return true;
    })()
  `);

  // Wait for the frame, and say how long it took: a frame that arrives only after several poll
  // intervals is worth knowing about even when it arrives.
  const started = Date.now();
  let state = null;
  while (Date.now() - started < WAIT_MS) {
    state = await evaluate(`JSON.parse(JSON.stringify(window.__probe))`);
    if (state?.events?.length > 0 || state?.closed !== null) break;
    await sleep(500);
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  console.log(`  socket opened: ${state?.opened}`);
  console.log(`  watch sent:    ${state?.sent}`);
  console.log(`  error:         ${state?.error ?? 'none'}`);

  if (state?.closed !== null && state?.closed !== undefined) {
    console.log(`  closed:        ${state.closed.reason} after ${elapsed}s`);
  }

  if (state?.events?.length > 0) {
    const first = state.events[0];
    console.log(`  EVENTS:        ${state.events.length} in ${elapsed}s (first session ${first.session})`);
    console.log(`\nPASS: the channel delivered -- federated.event arrived on its own socket.`);
    console.log(`      The poller had nothing to do with this: no page, no feed, no refresh timer.`);
    process.exitCode = 0;
  } else if (state?.closed) {
    console.log(`\nFAIL: the channel closed (${state.closed.reason}) and delivered nothing.`);
    process.exitCode = 1;
  } else {
    console.log(`\nFAIL: no federated.event in ${elapsed}s.`);
    console.log(`      A feed that still updates on screen is the poller, not this.`);
    process.exitCode = 1;
  }
} catch (cause) {
  console.error(`\nERROR: ${cause.message}`);
  process.exitCode = 1;
} finally {
  socket.close();
  chrome.kill('SIGTERM');
}

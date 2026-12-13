// The four steps of the peer-admin flow, against a live console, by driving the real UI.
//
//   node verify/peer-admin-cdp.mjs <console-url> <peer-fingerprint-or-label-substring>
//
// Why CDP and not a unit test: the defect this closes was never in one function. Raising a
// peer's level used to mean deleting it, and deleting lost the `endpoint` -- so the permission
// change broke reachability. A test of the route passes; only the sequence catches it. And the
// sequence, as a person performs it, lives in the DOM.
//
// It reads the endpoint from the peer row before and after, because "the level changed" is the
// claim that would pass with the peer unreachable. The address surviving is the one that matters.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [url, needle, recordPath] = process.argv.slice(2);
if (!url || !needle) {
  console.error('usage: node verify/peer-admin-cdp.mjs <console-url> <fingerprint-or-label> [meta.json]');
  process.exit(2);
}

/**
 * The endpoint as the daemon stored it.
 *
 * It has to be read from the record, not the screen, because `peer_report` does not expose it:
 * the console has no way to show an address it never receives. That is a finding of its own, and
 * it is also why the check below cannot compare two `null`s and call it survival.
 */
function storedEndpoint() {
  if (recordPath === undefined) return undefined;
  return JSON.parse(readFileSync(recordPath, 'utf8')).endpoint ?? null;
}

const PORT = 9355;
const chrome = spawn(
  'chromium',
  ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** Evaluate in the page and return the value, refusing a rejected promise loudly. */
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

const fail = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok    ${name}`);
  else {
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` -- ${detail}`}`);
    fail.push(name);
  }
}

try {
  await send('Page.enable');
  await send('Page.navigate', { url: `${url}/federation` });

  // The page reads the registry on mount; wait for a row rather than a fixed delay, because a
  // sleep long enough for the slowest machine makes every run slower than it needs to be.
  let rows = 0;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    rows = await evaluate(`document.querySelectorAll('.peer-actions').length`);
    if (rows > 0) break;
    await sleep(250);
  }
  check('the peer list rendered', rows > 0, `${rows} rows`);

  // Find the row whose text carries the fingerprint or the label. Both, because a fingerprint is
  // the stable identity and a label is what the operator recognises.
  const found = await evaluate(`
    (() => {
      const needle = ${JSON.stringify(needle)};
      const rows = [...document.querySelectorAll('li, article, .peer')];
      const row = rows.find((candidate) => candidate.querySelector('.peer-actions') && candidate.textContent.includes(needle));
      if (!row) return { ok: false };
      const endpoint = [...row.querySelectorAll('code, .mono, .endpoint')]
        .map((node) => node.textContent.trim())
        .find((text) => /^https?:\\/\\//.test(text)) ?? null;
      const endpointFact = row.querySelector('[data-testid="has-endpoint"]')?.textContent.trim() ?? null;
      const switchGroup = row.querySelector('.level-switch');
      const pressed = switchGroup
        ? [...switchGroup.querySelectorAll('button')].find((button) => button.getAttribute('aria-pressed') === 'true')
        : null;
      return {
        ok: true,
        endpoint,
        level: pressed ? pressed.textContent.trim() : null,
        endpointFact,
        hasSwitch: switchGroup !== null
      };
    })()
  `);

  check('the row was found by that name', found?.ok === true, needle);
  if (!found?.ok) throw new Error('row not found; nothing further can be checked');

  check('the row carries a level switch', found.hasSwitch === true, 'the control this change adds');
  console.log(`        level now: ${found.level} · endpoint now: ${found.endpoint} · says: ${found.endpointFact}`);

  const before = found.endpoint ?? storedEndpoint();
  const wanted = found.level === 'Write' || found.level === 'Escritura' ? 'Read' : 'Write';

  // Step 2: press the other level. The button is the control a person presses; going through the
  // API here would test the route and not the screen.
  const pressed = await evaluate(`
    (() => {
      const needle = ${JSON.stringify(needle)};
      const rows = [...document.querySelectorAll('li, article, .peer')];
      const row = rows.find((candidate) => candidate.querySelector('.peer-actions') && candidate.textContent.includes(needle));
      const group = row?.querySelector('.level-switch');
      if (!group) return { ok: false, why: 'no switch' };
      const buttons = [...group.querySelectorAll('button')];
      const target = buttons.find((button) => button.textContent.trim() === ${JSON.stringify(wanted)});
      if (!target) return { ok: false, why: 'no such level button', seen: buttons.map((b) => b.textContent.trim()) };
      if (target.getAttribute('aria-pressed') === 'true') return { ok: false, why: 'already pressed' };
      target.click();
      return { ok: true };
    })()
  `);
  check(`pressing ${wanted} sent the change`, pressed?.ok === true, JSON.stringify(pressed));

  // Wait for the row to settle: the pressed button moves and no request is in flight. Reading
  // immediately would catch the row mid-update and call a slow answer a wrong one.
  let settled = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    settled = await evaluate(`
      (() => {
        const needle = ${JSON.stringify(needle)};
        const rows = [...document.querySelectorAll('li, article, .peer')];
        const row = rows.find((candidate) => candidate.querySelector('.peer-actions') && candidate.textContent.includes(needle));
        if (!row) return null;
        const group = row.querySelector('.level-switch');
        const buttons = group ? [...group.querySelectorAll('button')] : [];
        const busy = buttons.some((button) => button.disabled);
        const active = buttons.find((button) => button.getAttribute('aria-pressed') === 'true');
        const endpoint = [...row.querySelectorAll('code, .mono, .endpoint')]
          .map((node) => node.textContent.trim())
          .find((text) => /^https?:\\/\\//.test(text)) ?? null;
        const endpointFact = row.querySelector('[data-testid="has-endpoint"]')?.textContent.trim() ?? null;
        return { busy, level: active ? active.textContent.trim() : null, endpoint, endpointFact };
      })()
    `);
    if (settled && settled.busy === false && settled.level === wanted) break;
    await sleep(250);
  }

  check('step 2: the level is now the one asked for', settled?.level === wanted, `saw ${settled?.level}`);
  // The failure this guards against is comparing two absences: with `peer_report` not carrying
  // the endpoint, a screen-only check would see `null` on both sides and call it survival. So the
  // record is consulted when the screen cannot answer, and an unknown before is a failure rather
  // than a pass.
  // The screen can now answer on its own: `has_endpoint` is a boolean the daemon sends precisely
  // so the console does not have to stay silent about an address it cannot show. This is the
  // check the record-based one was standing in for.
  check(
    'step 3a: the row says an address is registered, before and after',
    found.endpointFact !== null && found.endpointFact === settled?.endpointFact,
    `before ${found.endpointFact} · after ${settled?.endpointFact}`
  );

  const after = settled?.endpoint ?? storedEndpoint();
  check(
    'step 3: the endpoint survived the level change',
    before !== null && before !== undefined && after === before,
    `before ${before} · after ${after}`
  );

  const refusal = await evaluate(`document.querySelector('[role="alert"]')?.textContent.trim() ?? null`);
  check('no refusal is showing', refusal === null, refusal);

  console.log(fail.length === 0 ? '\nPASS: four steps, the address survived' : `\nFAIL: ${fail.length} check(s) -- ${fail.join(', ')}`);
  process.exitCode = fail.length === 0 ? 0 : 1;
} catch (cause) {
  console.error(`\nERROR: ${cause.message}`);
  process.exitCode = 1;
} finally {
  socket.close();
  chrome.kill('SIGTERM');
}

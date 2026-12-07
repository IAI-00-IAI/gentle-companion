// Proves, in a real browser, that Page Up / Page Down move the feed with the focus in the
// composer. Driven over CDP because the defect is about focus: no unit test can show that a
// keypress reaches the feed rather than the textarea.
//
// Every measurement is a number read back from the page, not an assumption: the feed's
// scrollTop before and after each press, and where the focus actually was.

const BASE = process.argv[2];
const CDP = 'http://127.0.0.1:48939';

const list = await (await fetch(`${CDP}/json/list`)).json();
let target = list.find((t) => t.type === 'page');
if (!target) {
  const created = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
  target = created;
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 1;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  }
};

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + expression);
  return result.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!ok) failed += 1;
}

await send('Page.enable');
await send('Runtime.enable');

// A session with enough entries that the feed scrolls.
// From Node, not from the page: the tab is still about:blank and its fetch has no base URL.
const listed = await (await fetch(`${BASE}/api/sessions`, { headers: { origin: BASE } })).json();
const sessions = (Array.isArray(listed) ? listed : (listed.sessions ?? [])).map((s) => ({ id: s.id, status: s.status }));
const candidate = sessions.find((s) => s.status === 'running') ?? sessions[0];
if (!candidate) {
  console.log('no sessions on this daemon: cannot scroll a feed');
  process.exit(2);
}

// A phone-sized viewport is the one the report came from, and it makes the feed overflow sooner.
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });

await send('Page.navigate', { url: `${BASE}/sessions/${candidate.id}` });
await sleep(2500);

// The activity arrives over the socket and a fetch; wait for entries to exist rather than
// assuming one delay is enough.
for (let attempt = 0; attempt < 40; attempt += 1) {
  const lines = await evaluate(`document.querySelectorAll('.feed .line').length`);
  if (lines > 5) break;
  await sleep(250);
}

// The feed must exist and be taller than its box, or there is nothing to page.
const geometry = await evaluate(`(() => {
  const feed = document.querySelector('.feed');
  const composer = document.querySelector('#prompt');
  if (!feed) return { error: 'no feed' };
  return {
    scrollHeight: feed.scrollHeight,
    clientHeight: feed.clientHeight,
    scrollTop: feed.scrollTop,
    composerPresent: Boolean(composer),
    activeId: document.activeElement?.id ?? '',
    activeTag: document.activeElement?.tagName ?? ''
  };
})()`);
if (geometry.error) {
  console.log('  FAIL  the feed did not render:', geometry.error);
  process.exit(1);
}
const layout = await evaluate(`(() => {
  const chain = [];
  let node = document.querySelector('.feed');
  while (node && chain.length < 6) {
    const style = getComputedStyle(node);
    chain.push({ tag: node.tagName + (node.id ? '#' + node.id : '') + (node.className ? '.' + String(node.className).split(' ')[0] : ''), ch: node.clientHeight, sh: node.scrollHeight, flex: style.flex, minH: style.minHeight, over: style.overflowY, disp: style.display });
    node = node.parentElement;
  }
  return chain;
})()`);
for (const row of layout) console.log(`        ${row.tag.padEnd(34)} client ${String(row.ch).padStart(5)}  scroll ${String(row.sh).padStart(5)}  flex ${row.flex}  minH ${row.minH}  over ${row.over}`);
console.log(`  feed ${geometry.scrollHeight}px tall in a ${geometry.clientHeight}px box, focus on ${geometry.activeTag}#${geometry.activeId}`);

if (geometry.scrollHeight <= geometry.clientHeight) {
  console.log('  skip  this session does not overflow; nothing to page');
  process.exit(0);
}

// Focus the composer, which is the situation the report describes.
await evaluate(`document.querySelector('#prompt')?.focus()`);
check('the focus is in the composer', 'prompt', await evaluate(`document.activeElement?.id ?? ''`));

// Scroll to the bottom first, so Page Up has room.
await evaluate(`(() => { const f = document.querySelector('.feed'); f.scrollTop = f.scrollHeight; })()`);
await sleep(200);
const before = await evaluate(`document.querySelector('.feed').scrollTop`);

// Page Up through the real key path, not by setting scrollTop.
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
await sleep(300);

const afterUp = await evaluate(`document.querySelector('.feed').scrollTop`);
check('Page Up moved the feed', true, afterUp < before);
console.log(`        ${before} -> ${afterUp} (${before - afterUp}px up)`);

const page = geometry.clientHeight;
const step = before - afterUp;
check('the step is about a page, not a line', true, step > page * 0.5 && step <= page);
check('and it overlaps, so no line is skipped', true, step < page);

await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
await sleep(300);

const afterDown = await evaluate(`document.querySelector('.feed').scrollTop`);
check('Page Down came back', true, afterDown > afterUp);
console.log(`        ${afterUp} -> ${afterDown} (${afterDown - afterUp}px down)`);

// The composer must not have been scrolled or edited by those presses.
const composerIntact = await evaluate(`(() => { const c = document.querySelector('#prompt'); return { value: c.value, scrollTop: c.scrollTop }; })()`);
check('the composer kept its text', '', composerIntact.value);

// A long draft keeps Page Up for itself: the feed must not move.
await evaluate(`(() => {
  const c = document.querySelector('#prompt');
  c.value = Array.from({ length: 40 }, (_, i) => 'line ' + i).join('\\n');
  c.dispatchEvent(new Event('input', { bubbles: true }));
  c.focus();
})()`);
await sleep(200);
const beforeDraft = await evaluate(`document.querySelector('.feed').scrollTop`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
await sleep(300);
const afterDraft = await evaluate(`document.querySelector('.feed').scrollTop`);
check('a long draft keeps Page Up for the composer', beforeDraft, afterDraft);

console.log(failed === 0 ? '  all browser checks passed' : `  ${failed} browser check(s) failed`);
ws.close();
process.exit(failed === 0 ? 0 : 1);

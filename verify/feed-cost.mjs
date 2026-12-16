// Measures what the feed costs in a real browser: DOM nodes per entry and frame time while the
// feed is full. Drives the built bundle over CDP against the fixture server, like feed-keys.
//
// Why a browser and not a unit test: "is virtualization needed" is a question about nodes and
// frames, not about a function. The number that answers it does not exist until the list is
// rendered at its cap — 300 entries today, from MAX_ENTRIES in ui/src/lib/activity.ts.
//
// What it prints is the whole answer: entries rendered, total nodes, nodes inside the feed,
// nodes per entry, and frame timing idle and while scrolling. Nothing is compared against a
// threshold here: the harness measures, the plan decides (odd/tasks/ui-ux-performance.md, T7).
// A frame counts as dropped above 25ms: a 60Hz beat is 16.7ms and the vsync jitter alone would
// report half the frames as drops, which says nothing about the feed.

const BASE = process.argv[2];
const CDP = process.env.CDP ?? 'http://127.0.0.1:48939';
if (!BASE) {
  console.error('usage: node verify/feed-cost.mjs <console-url>');
  process.exit(2);
}

const list = await (await fetch(`${CDP}/json/list`)).json();
let target = list.find((t) => t.type === 'page');
if (!target) {
  target = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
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

await send('Page.enable');
await send('Runtime.enable');

await send('Page.navigate', { url: `${BASE}/sessions/fixture-session` });

// Wait for the feed to render its entries, not for a fixed delay: a fixed delay measures the
// machine's mood. The count is read back until it stops growing.
let entries = 0;
for (let attempt = 0; attempt < 80; attempt += 1) {
  const count = await evaluate("document.querySelectorAll('.feed li.line').length");
  if (count > 0 && count === entries) break;
  entries = count;
  await sleep(250);
}
if (entries === 0) {
  console.error('the feed rendered no entries: the page did not load the fixture activity');
  process.exit(1);
}

const geometry = await evaluate(`(() => {
  const feed = document.querySelector('.feed');
  return {
    entries: document.querySelectorAll('.feed li.line').length,
    totalNodes: document.getElementsByTagName('*').length,
    feedNodes: feed ? feed.getElementsByTagName('*').length : 0,
    feedScrollHeight: feed ? feed.scrollHeight : 0,
    feedClientHeight: feed ? feed.clientHeight : 0
  };
})()`);

async function frames(ms, scroll) {
  return evaluate(`(() => new Promise((resolve) => {
    const feed = document.querySelector('.feed');
    const dts = [];
    let last = performance.now();
    const start = last;
    let y = feed ? feed.scrollTop : 0;
    function tick(now) {
      dts.push(now - last);
      last = now;
      if (${scroll}) {
        y = y <= 0 ? (feed ? feed.scrollHeight : 0) : y - 20;
        if (feed) feed.scrollTop = y;
      }
      if (now - start < ${ms}) requestAnimationFrame(tick);
      else {
        const sorted = dts.slice().sort((a, b) => a - b);
        const avg = sorted.reduce((a, b) => a + b, 0) / Math.max(sorted.length, 1);
        resolve({
          frames: sorted.length,
          avgMs: Math.round(avg * 100) / 100,
          p95Ms: Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 100) / 100,
          maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
          dropped: sorted.filter((d) => d > 25).length
        });
      }
    }
    requestAnimationFrame(tick);
  }))()`);
}

const idle = await frames(1500, false);
const scrolling = await frames(1500, true);

const perEntry = geometry.entries ? geometry.feedNodes / geometry.entries : 0;

console.log(`entries rendered ......... ${geometry.entries}`);
console.log(`DOM nodes total .......... ${geometry.totalNodes}`);
console.log(`DOM nodes inside feed .... ${geometry.feedNodes}`);
console.log(`nodes per entry .......... ${perEntry.toFixed(1)}`);
console.log(`feed scroll/client ....... ${geometry.feedScrollHeight}/${geometry.feedClientHeight} px`);
console.log(`frames idle .............. ${idle.frames} in 1500ms · avg ${idle.avgMs}ms · p95 ${idle.p95Ms}ms · max ${idle.maxMs}ms · dropped(>25ms) ${idle.dropped}`);
console.log(`frames scrolling ......... ${scrolling.frames} in 1500ms · avg ${scrolling.avgMs}ms · p95 ${scrolling.p95Ms}ms · max ${scrolling.maxMs}ms · dropped(>25ms) ${scrolling.dropped}`);

ws.close();

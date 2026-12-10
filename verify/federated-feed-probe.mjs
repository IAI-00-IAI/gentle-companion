// Drives the real console and reports why a federated feed is empty.
//
// The route answers 200 with four messages (measured), the reducer turns them into four lines
// (measured), so the defect is between the click and the DOM. This reads the DOM and the console
// instead of guessing which of the two it is.

const CDP = 'http://127.0.0.1:48939';
const BASE = process.argv[2] ?? 'http://127.0.0.1:43721';

const list = await (await fetch(`${CDP}/json/list`)).json();
let target = list.find((t) => t.type === 'page');
if (!target) target = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let id = 1;
const pending = new Map();
const logs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled') {
    logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  }
};
const send = (method, params = {}) => new Promise((r) => { const i = id++; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });

await send('Page.navigate', { url: `${BASE}/sessions` });
await sleep(3000);

const blocks = await ev(`document.querySelectorAll('.federated-block').length`);
console.log('  secciones federadas en el DOM:', blocks);

const rows = await ev(`document.querySelectorAll('.session-row.federated').length`);
console.log('  filas federadas:', rows);

const openBtn = await ev(`(() => {
  const b = [...document.querySelectorAll('.session-row.federated button')].find((x) => /abrir|open/i.test(x.textContent || ''));
  if (!b) return 'sin botón';
  b.click();
  return 'pulsado';
})()`);
console.log('  botón de abrir:', openBtn);
await sleep(2500);

const after = await ev(`(() => {
  const feed = document.querySelector('.federated-feed');
  if (!feed) return { feed: false };
  return {
    feed: true,
    lineas: feed.querySelectorAll('li.feed-line').length,
    texto: (feed.querySelector('.projection-note')?.textContent || '').slice(0, 40),
    bloqueado: (feed.querySelector('.blocked')?.textContent || '').slice(0, 160),
    vacio: (feed.querySelector('[role=status]')?.textContent || '').slice(0, 120),
    cargando: /asking|Preguntando|pidiendo/i.test(feed.textContent || '')
  };
})()`);
console.log('  feed:', JSON.stringify(after));

if (logs.length) {
  console.log('  consola del navegador:');
  for (const line of logs.slice(-12)) console.log('   ', line.slice(0, 200));
} else {
  console.log('  consola del navegador: sin mensajes');
}

ws.close();
process.exit(0);

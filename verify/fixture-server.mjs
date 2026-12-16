// Serves the built web-dist with fixture data, so the built bundle can be driven in a browser
// without a daemon that has sessions registered by a live Pi.
//
// This is the client under test: server/web-dist is the artifact that ships, and the routes below
// answer exactly the shapes the page asks for.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = process.argv[2];
const PORT = Number(process.argv[3] ?? 48951);
const ENTRIES = Number(process.argv[4] ?? 200);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

/**
 * Enough messages that the feed overflows any viewport it is given.
 *
 * The shape is the BRIDGE message, not a shape invented here: `reduceBridgeMessage` reads
 * `{type: 'event', event, payload}` and ignores anything else, so a fixture built to please the
 * test would render nothing and the page would silently show an empty feed.
 */
function activityPage(count, from = 0) {
  const messages = [];
  for (let index = from; index < from + count; index += 1) {
    messages.push({
      seq: index + 1,
      at: 1_700_000_000_000 + index * 1000,
      type: 'event',
      event: 'user.message',
      payload: {
        text:
          `message ${index + 1}\n` +
          'The quick brown fox jumps over the lazy dog. '.repeat(4) +
          '\nsecond line of the same message, long enough to wrap in a narrow column.'
      }
    });
  }
  return messages;
}

const session = {
  id: 'fixture-session',
  cwd: '/home/ricardo/Trabajo/IAI/gentle-companion-peers',
  title: 'fixture session for keyboard scrolling',
  // Running, not stopped: a stopped session hides the composer, and the composer holding the
  // focus is the exact situation being tested.
  status: 'running',
  ended: false,
  remoteEnabled: true,
  asks: [],
  backgroundWork: { agents: [], shells: [] },
  commands: [],
  permission: { mode: 'default' },
  mode: 'chat',
  model: 'fixture'
};

const routes = {
  '/api/version': () => ({ version: 'fixture' }),
  '/api/context': () => ({ version: 'fixture', remote: false }),
  '/api/sessions': () => ({ sessions: [session], usageSnapshots: [] }),
  '/api/sessions/fixture-session': () => session,
  '/api/sessions/fixture-session/activity': () => ({
    seq: ENTRIES,
    messages: activityPage(ENTRIES),
    hasMore: false,
    oldestSeq: 1,
    next_before_offset: 0
  }),
  '/api/sessions/fixture-session/files': () => ({ files: [] }),
  '/api/sessions/fixture-session/changes': () => ({ files: [] }),
  '/api/sessions/fixture-session/tasks': () => ({ tasks: [] }),
  '/api/sessions/fixture-session/workspace': () => ({ branches: [] }),
  '/api/federation/identity': () => ({
    fingerprint: null,
    publicKey: null,
    address: '',
    listening: false,
    restartRequired: false,
    reason: 'fixture'
  }),
  '/api/federation/peers': () => ({ peers: [] }),
  '/api/settings': () => ({})
};

const server = createServer(async (request, response) => {
  const path = (request.url ?? '/').split('?')[0];

  if (routes[path]) {
    const body = JSON.stringify(routes[path]());
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(body);
    return;
  }

  // Anything else under /api is an empty object, not the SPA: a 200 with HTML is the failure mode
  // this project already spent a night on.
  if (path.startsWith('/api/')) {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end('{}');
    return;
  }

  // `200.html` is the shell: `assets.rs` names it SPA_SHELL, and there is no index.html.
  const relative = path === '/' ? '/200.html' : path;
  const candidate = join(ROOT, normalize(relative).replace(/^(\.\.[/\\])+/, ''));
  try {
    const body = await readFile(candidate);
    response.writeHead(200, { 'content-type': MIME[extname(candidate)] ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    // SPA fallback: a route the client owns, like /sessions/<id>.
    try {
      const html = await readFile(join(ROOT, '200.html'));
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`fixture server on ${PORT}`));

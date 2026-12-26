// Preferred route (F1): the order the client tries routes, the per-device preference, the
// fallback notice and the popover wiring. Run:
// node --test --experimental-strip-types --no-warnings ui/tests/preferred-route.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PREFERRED_ROUTE_KEY,
  ROUTE_ORDER,
  certificateDownloadUrl,
  isCrossOriginRoute,
  routeCertificateDownload,
  tlsRouteNeedsTrust,
  localRoutes,
  mergeRoutes,
  parseRoutes,
  readPreferredRoute,
  routeAttempts,
  routeBaseUrl,
  routeDetail,
  routeFallback,
  routeHealthUrl,
  routeLabelKey,
  routeOrder,
  routeWsUrl,
  writePreferredRoute,
  type Route
} from '../src/lib/preferred-route.ts';

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    has: (key: string) => data.has(key)
  };
}

test('readPreferredRoute defaults to auto when absent, unknown or unreadable', () => {
  assert.equal(readPreferredRoute(null), 'auto');
  assert.equal(readPreferredRoute(storage()), 'auto');
  assert.equal(readPreferredRoute(storage({ [PREFERRED_ROUTE_KEY]: 'nope' })), 'auto');
  assert.equal(readPreferredRoute({ getItem: () => { throw new Error('blocked'); } }), 'auto');
  assert.equal(readPreferredRoute(storage({ [PREFERRED_ROUTE_KEY]: 'tailcat' })), 'tailcat');
});

test('writePreferredRoute stores a route and removes the key for auto', () => {
  const store = storage();
  writePreferredRoute(store, 'tailcat');
  assert.equal(store.getItem(PREFERRED_ROUTE_KEY), 'tailcat');
  writePreferredRoute(store, 'auto');
  assert.equal(store.getItem(PREFERRED_ROUTE_KEY), null);
  // A blocked storage must not throw.
  assert.doesNotThrow(() => writePreferredRoute({ setItem: () => { throw new Error('blocked'); } }, 'direct'));
  assert.doesNotThrow(() => writePreferredRoute(null, 'direct'));
});

test('routeOrder keeps the natural order for auto and moves the preferred route first', () => {
  assert.deepEqual(routeOrder('auto'), ['direct', 'tls', 'tailcat', 'portal', 'ssh']);
  assert.deepEqual(routeOrder('tailcat'), ['tailcat', 'direct', 'tls', 'portal', 'ssh']);
  assert.deepEqual(routeOrder('direct'), ['direct', 'tls', 'tailcat', 'portal', 'ssh']);
  for (const kind of ROUTE_ORDER) {
    const order = routeOrder(kind);
    assert.equal(order.length, ROUTE_ORDER.length);
    assert.equal(new Set(order).size, ROUTE_ORDER.length, 'no duplicates');
    assert.equal(order[0], kind, 'the preferred route is tried first');
  }
});

test('routeAttempts tries only available routes, preferred first, then the natural order', () => {
  const routes: Route[] = [
    { kind: 'direct', available: true },
    { kind: 'tailcat', available: true, addr: 'tc.example', port: 443 },
    { kind: 'portal', available: false, url: 'https://p.example' }
  ];
  assert.deepEqual(routeAttempts(routes, 'auto').map((r) => r.kind), ['direct', 'tailcat']);
  assert.deepEqual(routeAttempts(routes, 'tailcat').map((r) => r.kind), ['tailcat', 'direct']);
  // Preferred route not available: the rest follow in natural order.
  assert.deepEqual(routeAttempts(routes, 'portal').map((r) => r.kind), ['direct', 'tailcat']);
  // Nothing available: no attempts.
  assert.deepEqual(routeAttempts([{ kind: 'direct', available: false }], 'auto'), []);
});

test('localRoutes is direct plus Tailcat when a tunnel is configured', () => {
  assert.deepEqual(localRoutes(null), [{ kind: 'direct', available: true }]);
  const withTunnel = localRoutes({ addr: 'tc.example', port: 443 });
  assert.deepEqual(withTunnel, [
    { kind: 'direct', available: true },
    { kind: 'tailcat', available: true, addr: 'tc.example', port: 443 }
  ]);
});

test('routeDetail shows nothing for direct, the URL for https routes and addr:port for tailcat', () => {
  assert.equal(routeDetail({ kind: 'direct', available: true }), '');
  assert.equal(routeDetail({ kind: 'portal', available: true, url: 'https://p.example' }), 'https://p.example');
  assert.equal(routeDetail({ kind: 'ssh', available: true, url: 'https://ssh.example' }), 'https://ssh.example');
  assert.equal(routeDetail({ kind: 'tailcat', available: true, addr: 'tc.example', port: 443 }), 'tc.example:443');
});

test('routeLabelKey maps each kind to its i18n key', () => {
  for (const kind of ROUTE_ORDER) assert.equal(routeLabelKey(kind), `connection.route.${kind}`);
});

test('routeFallback is only set when the boot used a different route than the preferred one', () => {
  assert.equal(routeFallback('auto', 'direct'), null);
  assert.equal(routeFallback('auto', null), null);
  assert.equal(routeFallback('tailcat', 'tailcat'), null);
  assert.equal(routeFallback('tailcat', null), null);
  assert.deepEqual(routeFallback('tailcat', 'direct'), { preferred: 'tailcat', used: 'direct' });
  assert.deepEqual(routeFallback('portal', 'tailcat'), { preferred: 'portal', used: 'tailcat' });
});

test('the store wires the preference and the boot probes routes in the chosen order', () => {
  const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
  assert.match(companion, /preferredRoute = \$state<RoutePreference>\('auto'\)/);
  assert.match(companion, /setPreferredRoute\(preference: RoutePreference\)/);
  assert.match(companion, /writePreferredRoute\(typeof localStorage === 'undefined' \? null : localStorage, next\)/);
  assert.match(companion, /this\.routes = localRoutes\(tunnelConfig\(\)\);/);
  assert.match(companion, /const candidates = routeAttempts\(this\.routes, this\.preferredRoute\);/);
  assert.match(companion, /route\.kind === 'direct' \? await this\.probeDirect\(\) : await this\.probeTunnel\(\)/);
  // The chosen route decides the transport the rest of the session uses: direct only when it is
  // the one that answered, so `auto` keeps the direct-first policy the client always had.
  assert.match(companion, /this\.directUsable = chosen !== null \? chosen === 'direct' : candidates\[0\]\?\.kind === 'direct';/);
});

test('the connection popover offers the preferred route and announces a fallback', () => {
  const sheet = readFileSync(new URL('../src/lib/AboutSheet.svelte', import.meta.url), 'utf8');
  assert.match(sheet, /role="radiogroup" aria-labelledby="route-title"/);
  assert.match(sheet, /companion\.setPreferredRoute\('auto'\)/);
  assert.match(sheet, /companion\.setPreferredRoute\(route\.kind\)/);
  // The notice reads one of two keys: «did not answer» when it was probed and failed, «is off»
  // when the daemon reports the preferred tunnel configured but not running.
  assert.match(sheet, /role="status">\{t\(companion\.routes\.find\(\(route\) => route\.kind === companion\.routeFallback\?\.preferred\)\?\.available === false \? 'connection\.route\.fallback\.off' : 'connection\.route\.fallback'/);
  assert.match(sheet, /t\('connection\.route\.only_direct'\)/);
});

test('the route strings exist in English and Spanish (neutral, no voseo)', () => {
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  for (const key of ['title', 'auto', 'auto.hint', 'direct', 'tls', 'tailcat', 'portal', 'ssh', 'status.used', 'status.failed', 'fallback', 'only_direct']) {
    const matches = i18n.match(new RegExp(`'connection\\.route\\.${key.replace('.', '\\.')}':`, 'g')) ?? [];
    assert.equal(matches.length, 2, `connection.route.${key} exists in both languages`);
  }
  assert.match(i18n, /'connection\.route\.title': 'Ruta preferida',/);
  assert.match(i18n, /'connection\.route\.title': 'Preferred route',/);
  assert.match(i18n, /'connection\.route\.fallback': 'Se usó \{used\} porque \{preferred\} no respondió\.'/);
});

test('parseRoutes keeps the daemon tunnels it can try and drops everything else', () => {
  const parsed = parseRoutes([
    { kind: 'tls', url: 'https://host:43723', available: true },
    { kind: 'tailcat', addr: 'tc.example', port: 43982, available: false, error: 'tailcat not running' },
    { kind: 'portal', url: 'https://p.example', available: true },
    { kind: 'ssh', url: 'https://ssh.example', available: false },
    { kind: 'direct', available: true },
    { kind: 'bogus', url: 'https://x.example', available: true },
    { kind: 'portal', available: true },
    { kind: 'tailcat', available: true },
    null,
    'nope'
  ]);
  assert.deepEqual(parsed, [
    { kind: 'tls', url: 'https://host:43723', available: true },
    { kind: 'tailcat', addr: 'tc.example', port: 43982, available: false, error: 'tailcat not running' },
    { kind: 'portal', url: 'https://p.example', available: true },
    { kind: 'ssh', url: 'https://ssh.example', available: false }
  ]);
  assert.deepEqual(parseRoutes(undefined), []);
  assert.deepEqual(parseRoutes('routes'), []);
});

test('mergeRoutes puts direct first and keeps the daemon tunnels; without them the local Tailcat fills in', () => {
  const server: Route[] = [{ kind: 'portal', url: 'https://p.example', available: true }];
  assert.deepEqual(mergeRoutes({ addr: 'tc.example', port: 443 }, server), [
    { kind: 'direct', available: true },
    { kind: 'portal', url: 'https://p.example', available: true }
  ]);
  // An older daemon (no routes) or a tokenless remote context keeps the F1 behaviour.
  assert.deepEqual(mergeRoutes({ addr: 'tc.example', port: 443 }, []), [
    { kind: 'direct', available: true },
    { kind: 'tailcat', available: true, addr: 'tc.example', port: 443 }
  ]);
  assert.deepEqual(mergeRoutes(null, []), [{ kind: 'direct', available: true }]);
});

test('cross-origin route helpers: base, health and WebSocket URLs', () => {
  const portal: Route = { kind: 'portal', url: 'https://p.example/', available: true };
  assert.equal(routeBaseUrl(portal), 'https://p.example');
  assert.equal(routeHealthUrl(portal), 'https://p.example/api/health');
  assert.equal(routeWsUrl(portal), 'wss://p.example/ws/browser');
  assert.equal(routeBaseUrl({ kind: 'direct', available: true }), null);
  assert.equal(routeWsUrl({ kind: 'tailcat', addr: 'tc.example', port: 443, available: true }), null);
  assert.equal(routeHealthUrl({ kind: 'tls', url: 'http://host:8443', available: true }), 'http://host:8443/api/health');
  assert.equal(routeWsUrl({ kind: 'tls', url: 'http://host:8443', available: true }), 'ws://host:8443/ws/browser');
  assert.equal(isCrossOriginRoute(portal, 'http://127.0.0.1:43722'), true);
  assert.equal(isCrossOriginRoute(portal, 'https://p.example'), false);
  assert.equal(isCrossOriginRoute({ kind: 'direct', available: true }, 'https://p.example'), false);
});

test('the store consumes the daemon routes only for a remote client and switches to a preferred tunnel', () => {
  const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
  assert.match(companion, /const serverRoutes = this\.remote \? parseRoutes\(context\.routes\) : \[\];/);
  assert.match(companion, /this\.routes = mergeRoutes\(tunnelConfig\(\), serverRoutes\);/);
  assert.match(companion, /private async probeHttpRoute\(route: Route\): Promise<boolean>/);
  assert.match(companion, /const ok = await this\.probeHttpRoute\(preferred\);/);
  assert.match(companion, /this\.activeRoute = preferred;/);
  assert.match(companion, /function httpRouteTransport\(base: string\): RequestTransport/);
  assert.match(companion, /const wsRoute = routeWsUrl\(this\.activeRoute\);/);
  assert.match(companion, /get routeCorsHint\(\): string \| null/);
});

test('the popover marks an off tunnel and names the origin to allow when a cross-origin route failed', () => {
  const sheet = readFileSync(new URL('../src/lib/AboutSheet.svelte', import.meta.url), 'utf8');
  assert.match(sheet, /\{#if !route\.available\}<span class="chip warn" title=\{route\.error\}>\{t\('connection\.route\.status\.off'\)\}<\/span>\{\/if\}/);
  assert.match(sheet, /connection\.route\.fallback\.off/);
  assert.match(sheet, /\{#if companion\.routeCorsHint\}/);
  assert.match(sheet, /t\('connection\.route\.cors\.hint', \{ origin: companion\.routeCorsHint \}\)/);
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal((i18n.match(/'connection\.route\.status\.off':/g) ?? []).length, 2);
  assert.equal((i18n.match(/'connection\.route\.cors\.hint':/g) ?? []).length, 2);
  assert.match(i18n, /'connection\.route\.cors\.hint': 'Si la ruta preferida es de otro origen, añade \{origin\} a los orígenes permitidos en Ajustes\.'/);
});

test('the TLS route points at the certificate download when the page is not already on it', () => {
  assert.equal(certificateDownloadUrl('http://127.0.0.1:43982'), 'http://127.0.0.1:43982/cert.pem');
  assert.equal(certificateDownloadUrl('https://host:43723/'), 'https://host:43723/cert.pem');
  const tls: Route = { kind: 'tls', url: 'https://127.0.0.1:43983', available: true };
  assert.equal(tlsRouteNeedsTrust(tls, 'http://127.0.0.1:43982'), true);
  assert.equal(tlsRouteNeedsTrust(tls, 'https://127.0.0.1:43983'), false, 'already served over the TLS origin');
  assert.equal(tlsRouteNeedsTrust({ kind: 'portal', url: 'https://p.example', available: true }, 'http://127.0.0.1:43982'), false);
  assert.equal(tlsRouteNeedsTrust({ kind: 'direct', available: true }, 'http://127.0.0.1:43982'), false);
  assert.equal(tlsRouteNeedsTrust(null, 'http://127.0.0.1:43982'), false);
  // The daemon can say the listener uses a real CA certificate: no trust note then.
  assert.equal(tlsRouteNeedsTrust({ kind: 'tls', url: 'https://127.0.0.1:43983', available: true, selfSigned: false }, 'http://127.0.0.1:43982'), false);
  assert.equal(tlsRouteNeedsTrust({ kind: 'tls', url: 'https://127.0.0.1:43983', available: true, selfSigned: true }, 'http://127.0.0.1:43982'), true);
  // The link prefers the daemon's certificateUrl only when it is on the page's own origin.
  assert.equal(routeCertificateDownload({ kind: 'tls', url: 'https://h:43983', available: true, certificateUrl: 'http://127.0.0.1:43982/cert.pem' }, 'http://127.0.0.1:43982'), 'http://127.0.0.1:43982/cert.pem');
  assert.equal(routeCertificateDownload({ kind: 'tls', url: 'https://h:43983', available: true, certificateUrl: 'https://h:43983/cert.pem' }, 'http://127.0.0.1:43982'), 'http://127.0.0.1:43982/cert.pem');
  assert.equal(routeCertificateDownload(null, 'http://127.0.0.1:43982'), 'http://127.0.0.1:43982/cert.pem');
});

test('parseRoutes keeps the optional tls selfSigned and certificateUrl fields', () => {
  assert.deepEqual(parseRoutes([{ kind: 'tls', url: 'https://h:43983', available: true, selfSigned: true, certificateUrl: 'https://h:43983/cert.pem' }]), [
    { kind: 'tls', url: 'https://h:43983', available: true, selfSigned: true, certificateUrl: 'https://h:43983/cert.pem' }
  ]);
  assert.deepEqual(parseRoutes([{ kind: 'tls', url: 'https://h:43983', available: true, selfSigned: false }]), [
    { kind: 'tls', url: 'https://h:43983', available: true, selfSigned: false }
  ]);
});

test('a failed TLS route shows the certificate hint instead of the allowlist hint', () => {
  const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
  // The tls origin is always the https twin of an allowed origin, so a tls failure is not CORS.
  assert.match(companion, /if \(!route \|\| route\.kind === 'tls'\) return null;/);
  assert.match(companion, /get routeCertificateHint\(\): boolean \{/);
  assert.match(companion, /return tlsRouteNeedsTrust\(route, location\.origin\);/);
  const sheet = readFileSync(new URL('../src/lib/AboutSheet.svelte', import.meta.url), 'utf8');
  assert.match(sheet, /tlsRouteNeedsTrust\(route, pageOrigin\)/);
  assert.match(sheet, /<a href=\{certificateUrl\} download="companion-cert\.pem">\{t\('connection\.route\.tls\.download'\)\}<\/a>/);
  assert.match(sheet, /\{#if companion\.routeCertificateHint\}/);
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  for (const key of ['tls.trust', 'tls.failed', 'tls.download']) {
    assert.equal((i18n.match(new RegExp(`'connection\\.route\\.${key.replace('.', '\\.')}':`, 'g')) ?? []).length, 2, `connection.route.${key} in both languages`);
  }
  assert.match(i18n, /'connection\.route\.tls\.download': 'Descargar certificado',/);
});

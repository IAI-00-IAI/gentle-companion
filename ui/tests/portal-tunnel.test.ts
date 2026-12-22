// The Portal tunnel section in Settings, and the light that reports it.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/portal-tunnel.test.ts
//
// Behaviour first, where it can be: the four-state light and the status the page seeds from the
// settings GET are pure functions (`ui/src/lib/portal-tunnel.ts`), so they are asserted by calling
// them. The page itself cannot be mounted here, so its wiring -- the five fields, the read-only
// Portal address, the dirty check and the PUT body -- is asserted structurally, the way the rest of
// this suite does it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { portalLight, PORTAL_LIGHT_KEY, seedPortalStatus, type PortalLight } from '../src/lib/portal-tunnel.ts';
import type { PortalStatus } from '../src/lib/types.ts';

const page = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

const status = (overrides: Partial<PortalStatus> = {}): PortalStatus => ({
  enabled: false,
  running: false,
  url: '',
  relayUrl: '',
  name: '',
  error: '',
  ...overrides
});

test('the light is green only when the daemon says it is running and reports a URL', () => {
  assert.equal(portalLight(status({ enabled: true, running: true, url: 'https://companion.relay.example', relayUrl: 'https://relay.example.com', name: 'companion' })), 'ok');
  // Running without a URL is not a working tunnel: the pairing QR and invites would carry nothing.
  assert.equal(portalLight(status({ enabled: true, running: true, url: '' })), 'pending');
});

test('the light is amber while the daemon is starting (enabled, not running, no error)', () => {
  assert.equal(portalLight(status({ enabled: true, running: false, error: '' })), 'pending');
});

test('the light is red for the daemon error, verbatim', () => {
  const error = 'portal binary not found: build portal from https://github.com/gosuda/portal-tunnel';
  assert.equal(portalLight(status({ enabled: true, running: false, error })), 'error');
  assert.equal(portalLight(status({ enabled: true, running: false, error: 'timeout waiting for the portal to report a ready URL' })), 'error');
});

test('the light is grey when the tunnel is off, even with an error left over from a failure', () => {
  assert.equal(portalLight(status({ enabled: false })), 'off');
  // Disabling stops the child; a stale error must not paint a stopped tunnel red.
  assert.equal(portalLight(status({ enabled: false, error: 'failed to spawn portal: ENOENT' })), 'off');
});

test('every light state has a word, and the map is written out so the catalogue can be checked', () => {
  const states: PortalLight[] = ['ok', 'pending', 'error', 'off'];
  assert.deepEqual(Object.keys(PORTAL_LIGHT_KEY).sort(), [...states].sort());
  for (const state of states) assert.match(PORTAL_LIGHT_KEY[state], /^settings\.portal\./);
});

test('the settings GET carries no portal status, so the page seeds one from what the daemon did report', () => {
  // The daemon broadcasts `portal.update` only; the GET answers with `tailcatStatus`/`tailcatQrSvg`
  // and no portal equivalent. `portalUrl` is the URL the relay reported ready, so a non-empty value
  // is the daemon's own evidence that the child was up when it was written.
  const running = seedPortalStatus({ portalEnabled: true, portalUrl: 'https://companion.relay.example', relayUrl: 'https://relay.example.com', portalName: 'companion' });
  assert.deepEqual(running, {
    enabled: true,
    running: true,
    url: 'https://companion.relay.example',
    relayUrl: 'https://relay.example.com',
    name: 'companion',
    error: ''
  });
  assert.equal(portalLight(running), 'ok');

  const starting = seedPortalStatus({ portalEnabled: true, portalUrl: '', relayUrl: 'https://relay.example.com', portalName: '' });
  assert.equal(starting.running, false);
  assert.equal(portalLight(starting), 'pending');

  const off = seedPortalStatus({ portalEnabled: false, portalUrl: '', relayUrl: '', portalName: '' });
  assert.equal(portalLight(off), 'off');
});

test('the five settings fields cross the boundary with the daemon names', () => {
  assert.match(types, /export type Settings = \{[\s\S]*?portalEnabled: boolean;/, 'portalEnabled');
  assert.match(types, /export type Settings = \{[\s\S]*?relayUrl: string;/, 'relayUrl');
  assert.match(types, /export type Settings = \{[\s\S]*?portalName: string;/, 'portalName');
  assert.match(types, /export type Settings = \{[\s\S]*?portalUrl: string;/, 'portalUrl');
  assert.match(types, /export type Settings = \{[\s\S]*?allowedOrigins: string\[\];/, 'allowedOrigins');
});

test('the live status type mirrors the portal.update payload', () => {
  assert.match(types, /export type PortalStatus = \{[\s\S]*?enabled: boolean;[\s\S]*?running: boolean;[\s\S]*?url: string;[\s\S]*?relayUrl: string;[\s\S]*?name: string;[\s\S]*?error: string;[\s\S]*?\};/);
});

test('the socket handles portal.update and hands it to the page like tailcat.update', () => {
  assert.match(companion, /case 'portal\.update':/, 'the case exists');
  assert.match(companion, /onPortalUpdate\?: \(status: PortalStatus\) => void;/, 'an observer, declared beside onTailcatUpdate');
  assert.match(companion, /this\.onPortalUpdate\?\.\(portal\);/, 'and it is called with the frame status');
  assert.match(companion, /import type \{[^}]*PortalStatus[^}]*\} from '\.\/types\.ts';/, 'typed, not any');
});

test('the settings page has the four editable fields and the read-only Portal address', () => {
  assert.match(page, /id="portal-enabled"[^>]*bind:checked=\{draft\.portalEnabled\}/, 'enabled switch');
  assert.match(page, /id="relay-url"[^>]*bind:value=\{draft\.relayUrl\}/, 'relay URL');
  assert.match(page, /id="portal-name"[^>]*bind:value=\{draft\.portalName\}/, 'portal name');
  assert.match(page, /id="portal-origins"[^>]*bind:value=\{originsText\}/, 'extra origins, edited as text like the upload types');
  // Read-only: the daemon discovers it; a page that could type into it would be editing a value
  // the daemon overwrites.
  assert.match(page, /id="portal-url"[^>]*readonly[^>]*value=\{portalStatus\.url\}/, 'Portal address is read-only and shows the live URL');
  assert.match(page, /id="portal-copy"[\s\S]*?navigator\.clipboard\.writeText\(portalStatus\.url\)/, 'with a copy button');
});

test('the portal fields are part of the draft, the response mapping and the dirty check', () => {
  const initial = /let draft = \$state<Settings>\(\{[\s\S]*?\}\);/.exec(page)?.[0] ?? '';
  for (const field of ['portalEnabled: false', "relayUrl: ''", "portalName: ''", "portalUrl: ''", 'allowedOrigins: []']) {
    assert.ok(initial.includes(field), `draft initial state carries ${field}`);
  }
  const dirty = /const dirty = \$derived\([\s\S]*?\n  \);/.exec(page)?.[0] ?? '';
  assert.match(dirty, /draft\.portalEnabled !== data!\.settings\.portalEnabled/, 'enabled in the dirty check');
  assert.match(dirty, /draft\.relayUrl\.trim\(\) !== data!\.settings\.relayUrl/, 'relay URL in the dirty check');
  assert.match(dirty, /draft\.portalName\.trim\(\) !== data!\.settings\.portalName/, 'name in the dirty check');
  assert.match(dirty, /draft\.portalUrl\.trim\(\) !== data!\.settings\.portalUrl/, 'discovered URL round-tripped like tailcatAddress');
  assert.match(dirty, /parseOrigins\(originsText\)\.join\(','\) !== \(data!\.settings\.allowedOrigins \?\? \[\]\)\.join\(','\)/, 'origins in the dirty check');
});

test('save() sends the portal fields in the PUT and applies the response', () => {
  const save = /async function save\(\) \{[\s\S]*?\n  \}/.exec(page)?.[0] ?? '';
  assert.match(save, /portalEnabled: draft\.portalEnabled/);
  assert.match(save, /relayUrl: draft\.relayUrl\.trim\(\)/);
  assert.match(save, /portalName: draft\.portalName\.trim\(\)/);
  assert.match(save, /portalUrl: draft\.portalUrl\.trim\(\)/);
  assert.match(save, /allowedOrigins: parseOrigins\(originsText\)/);
  // The 400 from the daemon is shown verbatim: save() stores the API error text and the save bar
  // renders it as-is, which is how the relay-URL / DNS-label / origin refusals reach the user.
  assert.match(save, /error = errorMessage\(e\);/, 'the daemon message is what is shown');
});

test('the response mapping defaults every portal field instead of leaving it undefined', () => {
  const apply = /function apply\(response: SettingsResponse\) \{[\s\S]*?\n  \}/.exec(page)?.[0] ?? '';
  assert.match(apply, /portalEnabled: response\.settings\?\.portalEnabled \?\? false/);
  assert.match(apply, /relayUrl: response\.settings\?\.relayUrl \?\? ''/);
  assert.match(apply, /portalName: response\.settings\?\.portalName \?\? ''/);
  assert.match(apply, /portalUrl: response\.settings\?\.portalUrl \?\? ''/);
  assert.match(apply, /allowedOrigins: Array\.isArray\(response\.settings\?\.allowedOrigins\)/, 'a missing list is an empty list');
});

test('the page subscribes to the live frame and is unsubscribed on teardown', () => {
  assert.match(page, /companion\.onPortalUpdate = \(status\) => \{ portalStatus = status; \};/);
  assert.match(page, /companion\.onPortalUpdate = undefined;/);
});

test('the section is translated in both catalogues', () => {
  const keys = [
    'settings.portal.title',
    'settings.portal.hint',
    'settings.portal.label',
    'settings.portal.relay.label',
    'settings.portal.relay.hint',
    'settings.portal.name.label',
    'settings.portal.name.hint',
    'settings.portal.origins.label',
    'settings.portal.origins.hint',
    'settings.portal.url.label',
    'settings.portal.url.hint',
    'settings.portal.running',
    'settings.portal.starting',
    'settings.portal.error',
    'settings.portal.disabled',
    'settings.portal.status.hint',
    'settings.portal.install.hint',
    ...Object.values(PORTAL_LIGHT_KEY)
  ];
  for (const key of keys) {
    assert.equal(i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length, 2, `${key} in en and es`);
  }
  assert.match(i18n, /settings\.portal\.title': 'Portal tunnel'/, 'en says Portal tunnel');
  assert.match(i18n, /settings\.portal\.title': 'Túnel Portal'/, 'es says Túnel Portal');
  // The note about the relay points at the README section that documents the binary + systemd unit,
  // and the Spanish catalogue names the Spanish section.
  assert.match(i18n, /Portal tunnel \(own relay\)/, 'en points at README.md «Portal tunnel (own relay)»');
  assert.match(i18n, /Túnel Portal \(relay propio\)/, 'es points at README_es-ES.md «Túnel Portal (relay propio)»');
});

test('the portal address shows its pairing QR when the daemon sends one, and the hint says it expires', () => {
  // CODY added portalQrSvg to GET /api/settings (same contract as tailcatQrSvg: a fresh invite mined
  // per GET, null while the portal has no url). Was: nothing rendered. The QR lives inside the
  // running && url branch, never beside an error or an empty address.
  assert.match(page, /\{#if data\?\.portalQrSvg\}/, 'the QR is painted only when the field comes');
  assert.match(page, /<div class="qr portal-qr">\{@html data\.portalQrSvg\}<\/div>/, 'same treatment as tailcatQrSvg');
  assert.match(page, /\.tailcat-qr,\s*\n\s*\.portal-qr \{/, 'the portal QR shares the tailcat QR box');
  const qrBlock = page.indexOf('portalQrSvg');
  const urlBranch = page.indexOf('{#if portalStatus && portalStatus.running && portalStatus.url}');
  const errorBranch = page.indexOf('{:else if portalStatus && portalStatus.error}');
  assert.ok(urlBranch > 0 && qrBlock > urlBranch && qrBlock < errorBranch, 'the QR sits inside the ready branch only');
  assert.equal(i18n.match(/'settings\.portal\.qr\.hint':/g)?.length, 2, 'the hint exists in en and es');
  // Was: 'Escaneá con el teléfono…' — the es catalogue uses neutral tú forms now (ORQ: «Activa», not «Activá»).
  assert.match(i18n, /settings\.portal\.qr\.hint': 'Escanea con el teléfono[^']*caduca con el TTL de emparejamiento/, 'es says it is a fresh invite that expires');
  const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
  assert.match(types, /portalQrSvg\?: string \| null;/, 'the response type carries the field, nullable');
});

test('the portal light reads the supervised status: a dropped relay leaves green, and the GET seeds it', () => {
  // 8e7e76f supervises the child for its whole life: a portal.update can arrive with running:false
  // and an error («relay reconnecting», «relay failed (…)»), or with url:"" while it restarts.
  // Was: the page seeded only from seedPortalStatus because the GET carried no portal status.
  const down = { enabled: true, running: false, url: '', relayUrl: 'https://relay.example', name: 'companion', error: 'relay reconnecting' };
  assert.equal(portalLight(down as never), 'error', 'an error from the supervisor turns the light red');
  assert.equal(portalLight({ ...down, error: '' } as never), 'pending', 'no url and no error is amber, not green');
  assert.equal(portalLight({ ...down, running: true, url: 'https://a.example', error: '' } as never), 'ok', 'recovered with a url is green again');
  // The ready branch that paints URL + QR keys on running && url, so a down tunnel shows neither.
  assert.match(page, /\{#if portalStatus && portalStatus\.running && portalStatus\.url\}/, 'URL and QR hide while the relay is down');
  assert.match(page, /portalStatus = response\.portalStatus \?\? seedPortalStatus\(settings\);/, 'GET status first, seed as fallback');
  const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
  assert.match(types, /portalStatus\?: PortalStatus;/, 'the response type carries the live portal status');
});

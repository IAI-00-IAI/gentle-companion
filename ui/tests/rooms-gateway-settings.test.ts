// Ajustes → Salas: the daemon gateway block (mode, operator, session, peer prefixes, light).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/rooms-gateway-settings.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  addPeerPrefix,
  gatewaySessionCollides,
  gatewayState,
  intercomContext,
  isValidGatewaySession,
  normalizeGatewayMode,
  normalizePeerPrefix,
  normalizePeerPrefixes,
  removePeerPrefix
} from '../src/lib/rooms.ts';

const page = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');

test('the gateway mode normalises to auto when absent or unknown', () => {
  assert.equal(normalizeGatewayMode('auto'), 'auto');
  assert.equal(normalizeGatewayMode('pi'), 'pi');
  assert.equal(normalizeGatewayMode('daemon'), 'daemon');
  assert.equal(normalizeGatewayMode('nope'), 'auto');
  assert.equal(normalizeGatewayMode(undefined), 'auto');
  assert.equal(normalizeGatewayMode(7), 'auto');
});

test('the gateway session follows the federated session shape and warns on a collision', () => {
  assert.equal(isValidGatewaySession('companion-gateway'), true);
  assert.equal(isValidGatewaySession('a_b-1'), true);
  assert.equal(isValidGatewaySession('bad name'), false);
  assert.equal(isValidGatewaySession('x'.repeat(65)), false);
  assert.equal(isValidGatewaySession(''), false);

  assert.equal(gatewaySessionCollides('companion', 'companion'), true);
  assert.equal(gatewaySessionCollides(' companion ', 'companion'), true);
  assert.equal(gatewaySessionCollides('companion-gateway', 'companion'), false);
  assert.equal(gatewaySessionCollides('', ''), false);
});

test('peer prefixes are 8 lowercase hex characters, unique', () => {
  assert.equal(normalizePeerPrefix(' 1A2B3C4D '), '1a2b3c4d');
  assert.equal(normalizePeerPrefix('1a2b3c4'), '');
  assert.equal(normalizePeerPrefix('1a2b3c4dd'), '');
  assert.equal(normalizePeerPrefix('zzzzzzzz'), '');
  assert.equal(normalizePeerPrefix(7), '');
  assert.deepEqual(normalizePeerPrefixes(['1A2B3C4D', '1a2b3c4d', 'deadbeef', 'nope', 7]), ['1a2b3c4d', 'deadbeef']);
  assert.deepEqual(normalizePeerPrefixes('nope'), []);

  assert.deepEqual(addPeerPrefix(['1a2b3c4d'], 'DEADBEEF'), { ok: true, peers: ['1a2b3c4d', 'deadbeef'] });
  assert.deepEqual(addPeerPrefix(['1a2b3c4d'], '1a2b3c4d'), { ok: false, error: 'settings.rooms.gateway.peers.duplicate' });
  assert.deepEqual(addPeerPrefix(['1a2b3c4d'], 'nope'), { ok: false, error: 'settings.rooms.gateway.peers.invalid' });
  assert.deepEqual(removePeerPrefix(['1a2b3c4d', 'deadbeef'], 'deadbeef'), { ok: true, peers: ['1a2b3c4d'] });
  assert.deepEqual(removePeerPrefix(['1a2b3c4d'], 'ghost'), { ok: true, peers: ['1a2b3c4d'] });
});

test('the gateway light reads the optional status fields and stays unknown when absent', () => {
  assert.equal(gatewayState(null, '', ''), 'unknown');
  assert.equal(gatewayState(true, '', 'daemon'), 'applying');
  assert.equal(gatewayState(false, '', 'pi'), 'paused');
  assert.equal(gatewayState(false, 'boom', ''), 'error');
  assert.equal(gatewayState(true, 'boom', 'daemon'), 'error', 'an error wins over active');
  // Pi mode is paused on purpose: the daemon sends a reason there, and it must not paint red.
  assert.equal(gatewayState(false, 'intercomGatewayMode is pi', 'pi'), 'paused');
  // An empty peer list is the default configuration (fresh install), not an error: neutral.
  assert.equal(gatewayState(false, 'intercomGatewayPeers is empty; no peer may send room envelopes.', 'none'), 'unconfigured');
  // Any other daemon refusal stays red with its verbatim text.
  assert.equal(gatewayState(false, 'intercomGatewaySession collides with a live session.', 'none'), 'error');
});

test('intercomContext carries the optional gateway status without requiring it', () => {
  const legacy = intercomContext({ available: true, operators: ['companion'], defaultOperator: 'companion' });
  assert.equal(legacy.gatewayActive, null);
  assert.equal(legacy.gatewayError, '');
  assert.equal(legacy.gatewayAppliedBy, '');
  const full = intercomContext({ available: true, operators: ['companion'], defaultOperator: 'companion', gatewayActive: true, gatewayError: '', gatewayAppliedBy: 'daemon' });
  assert.equal(full.gatewayActive, true);
  assert.equal(full.gatewayAppliedBy, 'daemon');
  assert.match(companion, /this\.intercomGatewayActive = context\.gatewayActive;/);
  assert.match(companion, /this\.intercomGatewayError = context\.gatewayError;/);
  assert.match(companion, /this\.intercomGatewayAppliedBy = context\.gatewayAppliedBy;/);
});

test('the settings draft sends the gateway fields and compares them for dirty', () => {
  assert.match(types, /intercomGatewayMode\?: 'auto' \| 'pi' \| 'daemon';/);
  assert.match(types, /intercomGatewayOperator\?: string;/);
  assert.match(types, /intercomGatewaySession\?: string;/);
  assert.match(types, /intercomGatewayPeers\?: string\[\];/);
  assert.match(page, /intercomGatewayMode: 'auto', intercomGatewayOperator: 'companion', intercomGatewaySession: 'companion-gateway', intercomGatewayPeers: \[\] \}/);
  assert.match(page, /intercomGatewayMode: normalizeGatewayMode\(draft\.intercomGatewayMode\),/);
  assert.match(page, /intercomGatewayOperator: \(draft\.intercomGatewayOperator \?\? ''\)\.trim\(\),/);
  assert.match(page, /intercomGatewaySession: \(draft\.intercomGatewaySession \?\? ''\)\.trim\(\),/);
  assert.match(page, /intercomGatewayPeers: \[\.\.\.\(draft\.intercomGatewayPeers \?\? \[\]\)\]/);
  assert.match(page, /normalizeGatewayMode\(draft\.intercomGatewayMode\) !== normalizeGatewayMode\(data!\.settings\.intercomGatewayMode\)/);
  assert.match(page, /\(draft\.intercomGatewayPeers \?\? \[\]\)\.join\('\\u0000'\) !== \(data!\.settings\.intercomGatewayPeers \?\? \[\]\)\.join\('\\u0000'\)/);
});

test('the Salas section renders the gateway block with the auto note, conflict warning and light', () => {
  assert.match(page, /<select id="rooms-gateway-mode" class="input" bind:value=\{draft\.intercomGatewayMode\}/);
  assert.match(page, /<option value="auto">\{t\('settings\.rooms\.gateway\.mode\.auto'\)\}<\/option>/);
  assert.match(page, /<option value="pi">\{t\('settings\.rooms\.gateway\.mode\.pi'\)\}<\/option>/);
  assert.match(page, /<option value="daemon">\{t\('settings\.rooms\.gateway\.mode\.daemon'\)\}<\/option>/);
  assert.match(page, /id="rooms-gateway-operator"[^>]*bind:value=\{draft\.intercomGatewayOperator\}/);
  assert.match(page, /id="rooms-gateway-session"[^>]*bind:value=\{draft\.intercomGatewaySession\}/);
  assert.match(page, /gatewaySessionCollides\(draft\.intercomGatewaySession \?\? '', draft\.intercomFederatedSession\)/);
  assert.match(page, /id="rooms-gateway-peer-add"/);
  assert.match(page, /addPeerPrefix\(draft\.intercomGatewayPeers \?\? \[\], peerDraft\)/);
  assert.match(page, /gatewayState\(gatewayStatus\.active, gatewayStatus\.error, gatewayStatus\.appliedBy\)/);
  assert.match(page, /settings\.rooms\.gateway\.status\.\$\{gatewayLight\}/);
  // The light refreshes from every settings read (intercomGateway beside tailcatStatus).
  assert.match(types, /intercomGateway\?: \{ gatewayActive\?: boolean; gatewayError\?: string; gatewayAppliedBy\?: string \};/);
  assert.match(page, /const gateway = response\.intercomGateway;/);
  assert.match(page, /gatewayStatus = gateway\s*\?/);
});

test('the gateway strings exist in English and neutral Spanish', () => {
  for (const key of ['label', 'hint', 'mode.label', 'mode.auto', 'mode.pi', 'mode.daemon', 'mode.hint', 'operator.label', 'operator.hint', 'session.label', 'session.hint', 'session.conflict', 'peers.label', 'peers.hint', 'peers.add.label', 'peers.add.action', 'peers.remove', 'peers.invalid', 'peers.duplicate', 'status.applying', 'status.paused', 'status.error', 'status.unknown']) {
    const escaped = key.replaceAll('.', '\\.');
    const matches = i18n.match(new RegExp(`'settings\\.rooms\\.gateway\\.${escaped}':`, 'g')) ?? [];
    assert.equal(matches.length, 2, `settings.rooms.gateway.${key} exists in both languages`);
  }
  assert.match(i18n, /'settings\.rooms\.gateway\.mode\.hint': 'En modo automático el demonio se aparta mientras haya una sesión Pi de gateway viva en la sala\.'/);
  assert.equal((i18n.match(/'settings\.rooms\.gateway\.status\.unconfigured':/g) ?? []).length, 2);
  assert.match(page, /\.gateway-light\.unconfigured \{ color: var\(--text-2\); \}/);
  assert.match(i18n, /'settings\.rooms\.gateway\.mode\.auto': 'Automático \(cede ante un gateway Pi vivo\)'/);
});

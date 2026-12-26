// Federated rooms (F5): gateway settings, the federated room list, host-scoped requests,
// cached reads, queued writes (202) and the outbox/flush.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/rooms-federated.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  addGateway,
  gatewayLabel,
  isValidFederatedSession,
  isValidGateway,
  normalizeGateway,
  normalizeGatewaysFrom,
  removeGateway,
  federatedKey,
  federatedRoom,
  mergeFederatedGroups,
  parseRememberedFederated,
  serializeRememberedFederated,
  roomAclPath,
  roomEntriesFrom,
  roomEntriesPath,
  roomEntryPostPath,
  roomFlushFrom,
  roomFlushPath,
  roomJoinPath,
  roomLeavePath,
  roomLinksPath,
  roomOutboxFrom,
  roomOutboxPath,
  roomPostOutcome,
  roomsErrorState,
  roomsFederatedListPath,
  roomsPageFrom
} from '../src/lib/rooms.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/rooms/+page.svelte', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

const HOST = 'companion@fed:1a2b3c4d';

test('the federated list path asks for the gateway groups', () => {
  assert.equal(roomsFederatedListPath('companion'), '/api/rooms?operator=companion&include=federated');
  assert.equal(roomsFederatedListPath(''), '/api/rooms?include=federated');
});

test('the room list answer separates local rooms from the federated groups, ok or failed', () => {
  const parsed = roomsPageFrom({
    rooms: [{ room: 'design', members: 2, lastSeq: 4 }],
    federated: [
      { host: HOST, ok: true, rooms: [{ room: 'shared', host: HOST, level: 'decide', lastSeq: 9, members: 3 }, { room: '' }, 'x'] },
      { host: 'other@fed:abcdef01', ok: false, code: 'room_host_offline', error: 'gateway offline' },
      { host: '', ok: true, rooms: [] },
      'nope'
    ]
  });
  assert.deepEqual(parsed.rooms, [{ room: 'design', members: 2, lastSeq: 4 }]);
  assert.deepEqual(parsed.federated, [
    { host: HOST, ok: true, rooms: [{ room: 'shared', host: HOST, level: 'decide', lastSeq: 9, members: 3, federated: true }] },
    { host: 'other@fed:abcdef01', ok: false, code: 'room_host_offline', error: 'gateway offline', rooms: [] }
  ]);
  assert.deepEqual(roomsPageFrom(null), { rooms: [], federated: [] });
  assert.deepEqual(roomsPageFrom({ rooms: [] }).federated, [], 'a daemon without federated groups adds no section');
});

test('every room request carries host when the room is federated, and carries none when it is local', () => {
  assert.equal(roomEntriesPath('shared', { since: 0, limit: 50, operator: 'companion', host: HOST }), '/api/rooms/shared/entries?since=0&limit=50&operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomEntriesPath('design', { operator: 'companion' }), '/api/rooms/design/entries?since=0&operator=companion');
  assert.equal(roomEntryPostPath('shared', 'companion', HOST), '/api/rooms/shared/entries?operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomEntryPostPath('shared', '', HOST), '/api/rooms/shared/entries?host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomEntryPostPath('shared', ''), '/api/rooms/shared/entries', 'with no operator and no host the path stays bare');
  assert.equal(roomAclPath('shared', 'companion', HOST), '/api/rooms/shared/acl?operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomLinksPath('shared', 'companion', HOST), '/api/rooms/shared/links?operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomJoinPath('shared', 'companion', HOST), '/api/rooms/shared/join?operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomLeavePath('shared', 'companion', HOST), '/api/rooms/shared/leave?operator=companion&host=companion%40fed%3A1a2b3c4d');
  assert.equal(roomAclPath('design', 'companion'), '/api/rooms/design/acl?operator=companion');
});

test('a cached read is marked, and a queued write (202) is not a posted entry', () => {
  const cached = roomEntriesFrom({ entries: [], nextSeq: 4, cached: true });
  assert.equal(cached.cached, true);
  assert.equal(roomEntriesFrom({ entries: [], nextSeq: 4 }).cached, false);

  const queued = roomPostOutcome({ queued: true, requestId: 'req-1', room: 'shared', host: HOST, message: 'gateway offline; queued' });
  assert.deepEqual(queued, { kind: 'queued', room: 'shared', host: HOST, requestId: 'req-1', message: 'gateway offline; queued' });
  const posted = roomPostOutcome({ room: 'shared', seq: 5, entryId: 'e5', entry: { seq: 5, id: 'e5', room: 'shared', kind: 'message', from: { id: 'companion' }, ts: 1, text: 'x' } });
  assert.equal(posted.kind, 'posted');
  assert.equal(posted.kind === 'posted' && posted.entry?.id, 'e5');
});

test('the gateway list mirrors the daemon format: <gw>@fed:<fp8>, fp8 lowercased, unique', () => {
  assert.equal(isValidGateway('companion@fed:1a2b3c4d'), true);
  assert.equal(isValidGateway('companion@fed:1A2B3C4D'), true);
  assert.equal(isValidGateway('companion@fed:1a2b3c4'), false, 'fp8 is exactly 8 hex chars');
  assert.equal(isValidGateway('companion@fed:1a2b3c4g'), false);
  assert.equal(isValidGateway('bad name@fed:1a2b3c4d'), false);
  assert.equal(isValidGateway('companion@fed'), false);
  assert.equal(isValidGateway(''), false);
  assert.equal(normalizeGateway(' companion@fed:1A2B3C4D '), 'companion@fed:1a2b3c4d');
  assert.equal(normalizeGateway('nope'), '');
  assert.deepEqual(normalizeGatewaysFrom(['companion@fed:1A2B3C4D', 'companion@fed:1a2b3c4d', 'bad', 7, 'gw@fed:abcdef01']), ['companion@fed:1a2b3c4d', 'gw@fed:abcdef01']);
  assert.deepEqual(addGateway([], 'gw@fed:ABCDEF01'), { ok: true, gateways: ['gw@fed:abcdef01'] });
  assert.deepEqual(addGateway(['gw@fed:abcdef01'], 'gw@fed:abcdef01'), { ok: false, error: 'settings.rooms.gateways.duplicate' });
  assert.deepEqual(addGateway([], 'nope'), { ok: false, error: 'settings.rooms.gateways.invalid' });
  assert.deepEqual(removeGateway(['gw@fed:abcdef01'], 'gw@fed:abcdef01'), { ok: true, gateways: [] });
  assert.equal(gatewayLabel(' ' + HOST + ' '), HOST);

  assert.equal(isValidFederatedSession('companion'), true);
  assert.equal(isValidFederatedSession('companion-1_x'), true);
  assert.equal(isValidFederatedSession('bad name'), false);
  assert.equal(isValidFederatedSession(''), false);
  assert.equal(isValidFederatedSession('x'.repeat(65)), false);
});

test('the outbox and flush answers are read defensively', () => {
  assert.equal(roomOutboxPath('companion'), '/api/rooms/outbox?operator=companion');
  assert.equal(roomFlushPath('companion'), '/api/rooms/flush?operator=companion');
  assert.deepEqual(roomOutboxFrom({ outbox: [{ room: 'shared', host: HOST, envelope: { text: 'x' } }, { room: '' }, 'nope', { room: 'design' }] }), [
    { room: 'shared', host: HOST, envelope: { text: 'x' } },
    { room: 'design', host: '', envelope: null }
  ]);
  assert.deepEqual(roomOutboxFrom(null), []);
  assert.deepEqual(roomFlushFrom({ sent: 2, kept: 1, refused: 0 }), { sent: 2, kept: 1, refused: 0 });
  assert.deepEqual(roomFlushFrom(null), { sent: 0, kept: 0, refused: 0 });
});

test('the federation outcomes map to their keys and keep the daemon sentence', () => {
  const cases: [string, number, string][] = [
    ['gateway_not_configured', 400, 'rooms.error.gateway_not_configured'],
    ['federated_session_conflict', 409, 'rooms.error.federated_session_conflict'],
    ['federated_session_invalid', 400, 'rooms.error.federated_session_invalid'],
    ['room_host_offline', 503, 'rooms.error.room_host_offline'],
    ['room_timeout', 504, 'rooms.error.room_timeout']
  ];
  for (const [outcome, status, key] of cases) {
    const state = roomsErrorState(new ApiError(status, 'x', { outcome, message: 'The daemon said so.' }));
    assert.equal(state.messageKey, key, outcome);
    assert.equal(state.detail, 'The daemon said so.', outcome);
  }
});

test('the rooms page renders federated groups, the host, cached reads, queued writes and the outbox', () => {
  assert.match(page, /roomsFederatedListPath\(operator\)/, 'the list asks for the federated groups');
  assert.match(page, /const page = roomsPageFrom\(answer\)/, 'the page reads rooms and federated groups with their ok/error state');
  assert.match(page, /federatedGroups = applyFederatedGroups\(page\.federated, operator\)/, 'the groups are merged with the remembered rooms and kept for the list');
  assert.match(page, /selectRoom\(info\.room, info\.host\)/, 'a federated room opens with its host');
  assert.match(page, /roomEntriesPath\(room, \{ \.\.\.window, operator, host \}\)/, 'entries are read with the host');
  assert.match(page, /entriesCached = page\.cached/);
  assert.match(page, /rooms\.entries\.cached/, 'a cached read is marked');
  assert.match(page, /rooms\.list\.federated\.offline/, 'an offline gateway shows its error without taking the locals down');
  assert.match(page, /roomPostOutcome\(answer\)/, 'the 202 queued answer is distinguished from a posted entry');
  assert.match(page, /postQueued = \{ room: outcome\.room \|\| room, host: outcome\.host \|\| host, requestId: outcome\.requestId, message: outcome\.message \}/);
  assert.match(page, /rooms\.composer\.queued\.title/, 'the queued write is announced');
  assert.match(page, /roomOutboxPath\(activeOperator\)/, 'the outbox is read with the operator');
  assert.match(page, /roomFlushPath\(activeOperator\)/, 'flush posts with the operator');
  assert.match(page, /roomFlushFrom\(await companion\.request/, 'the flush answer is normalised');
  assert.match(page, /aria-labelledby="outbox-title"/, 'the outbox dialog exists');
  assert.match(page, /t\('rooms\.outbox\.result', outboxResult\)/, 'the flush result is shown');
  // Mutations keep the host of the open room.
  assert.match(page, /roomAclPath\(room, operator, host\)/);
  // A federated ACL lists `operator@fed:<fingerprint>` and the console cannot compute its own
  // fingerprint: the form is offered and the broker decides (its 403 is drawn verbatim).
  assert.match(page, /const aclEditable = \$derived\(selectedHost \? true : canAdministerAcl\(aclLevelOfOperator\)\)/);
  assert.match(page, /roomLinksPath\(room, operator, host\)/);
  assert.match(page, /roomEntryPostPath\(room, operator, host\)/);
});

test('Ajustes → Salas edits the federation session and the gateway list', () => {
  assert.match(types, /intercomFederatedSession: string;/);
  assert.match(types, /intercomGateways: string\[\];/);
  // Was /intercomFederatedSession: 'companion', intercomGateways: \[\] \}\);/ — the draft literal now
  // carries the F5 gateway fields after the gateway list (intercomGatewayMode etc.).
  assert.match(settings, /intercomFederatedSession: 'companion', intercomGateways: \[\], intercomGatewayMode: 'auto'/);
  assert.match(settings, /intercomFederatedSession: response\.settings\?\.intercomFederatedSession \?\? 'companion'/);
  assert.match(settings, /intercomGateways: normalizeGatewaysFrom\(response\.settings\?\.intercomGateways \?\? \[\]\)/);
  assert.match(settings, /draft\.intercomFederatedSession\.trim\(\) !== \(data!\.settings\.intercomFederatedSession \?\? ''\)/);
  assert.match(settings, /\(draft\.intercomGateways \?\? \[\]\)\.join\('\\u0000'\) !== \(data!\.settings\.intercomGateways \?\? \[\]\)\.join\('\\u0000'\)/);
  assert.match(settings, /intercomFederatedSession: draft\.intercomFederatedSession\.trim\(\),/);
  assert.match(settings, /intercomGateways: \[\.\.\.draft\.intercomGateways\]/);
  assert.match(settings, /id="rooms-federated-session"/);
  assert.match(settings, /id="rooms-gateway-add"/);
  assert.match(settings, /onclick=\{addGatewayToDraft\}/);
  assert.match(settings, /removeGatewayFromDraft\(gateway\)/);
  assert.match(settings, /\{t\(gatewayError\)\}/);
});

test('the federated keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'rooms.error.gateway_not_configured',
    'rooms.error.federated_session_conflict',
    'rooms.error.federated_session_invalid',
    'rooms.error.room_host_offline',
    'rooms.error.room_timeout',
    'rooms.list.federated',
    'rooms.list.federated.chip',
    'rooms.list.federated.empty',
    'rooms.list.federated.offline',
    'rooms.entries.cached',
    'rooms.composer.queued.title',
    'rooms.composer.queued.body',
    'rooms.outbox.action',
    'rooms.outbox.title',
    'rooms.outbox.subtitle',
    'rooms.outbox.loading',
    'rooms.outbox.empty',
    'rooms.outbox.close',
    'rooms.outbox.retry',
    'rooms.outbox.flush',
    'rooms.outbox.flushing',
    'rooms.outbox.result',
    'settings.rooms.federated.label',
    'settings.rooms.federated.hint',
    'settings.rooms.gateways.label',
    'settings.rooms.gateways.hint',
    'settings.rooms.gateways.add.label',
    'settings.rooms.gateways.add.placeholder',
    'settings.rooms.gateways.add.action',
    'settings.rooms.gateways.remove',
    'settings.rooms.gateways.invalid',
    'settings.rooms.gateways.duplicate'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  assert.match(t('settings.rooms.gateways.hint'), /@fed:/);
  assert.match(t('rooms.list.federated.offline'), /\{error\}/);
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


test('federated rooms are remembered per gateway so an offline gateway keeps its rooms reachable', () => {
  assert.equal(federatedKey('companion'), 'gentle-companion-rooms-federated:companion');
  const roomA = { room: 'fed-live', host: HOST, level: 'admin', lastSeq: 3, federated: true as const };
  const healthy = { host: HOST, ok: true as const, rooms: [roomA] };
  const first = mergeFederatedGroups([healthy], {});
  assert.deepEqual(first.remembered, { [HOST]: [roomA] }, 'a healthy gateway replaces what was remembered');
  const stored = serializeRememberedFederated(first.remembered);
  assert.deepEqual(parseRememberedFederated(stored), { [HOST]: [roomA] });
  assert.deepEqual(parseRememberedFederated('nope'), {});
  assert.deepEqual(parseRememberedFederated('{"h":[{"room":""},"x"]}'), {});

  // The gateway goes offline: the group loses ok but keeps the remembered rooms, so the open
  // room survives and its cached read is reachable from the list.
  const offlineGroup = { host: HOST, ok: false as const, code: 'room_host_offline', error: 'unreachable', rooms: [] as never[] };
  const offline = mergeFederatedGroups([offlineGroup], first.remembered);
  assert.deepEqual(offline.groups, [{ host: HOST, ok: false, code: 'room_host_offline', error: 'unreachable', rooms: [roomA] }]);
  assert.deepEqual(offline.remembered, { [HOST]: [roomA] }, 'still remembered while offline');
  assert.deepEqual(federatedRoom(offline.groups, 'fed-live', HOST), roomA);
  assert.equal(federatedRoom(offline.groups, 'other', HOST), null);

  // Back online with a different room: the remembered map follows the healthy answer.
  const back = mergeFederatedGroups([{ host: HOST, ok: true, rooms: [{ room: 'nueva', host: HOST, federated: true }] }], offline.remembered);
  assert.deepEqual(back.remembered, { [HOST]: [{ room: 'nueva', host: HOST, federated: true }] });
});

test('the rooms page keeps the remembered rooms of an offline gateway and marks them', () => {
  // Previously this test only checked `federatedGroups = page.federated`; the live H/R test showed
  // a gateway going offline removed its rooms from the list, so the cached copy could not be
  // opened. The page now merges with the remembered rooms and offers them under the error.
  assert.match(page, /localStorage\.getItem\(federatedKey\(operator\)\)/);
  assert.match(page, /localStorage\.setItem\(federatedKey\(operator\), serializeRememberedFederated\(remembered\)\)/);
  assert.match(page, /federatedGroups = applyFederatedGroups\(page\.federated, operator\)/);
  assert.match(page, /selectionExists\(rooms, federatedGroups, selected, selectedHost\)/, 'an offline remembered room keeps the selection');
  assert.match(page, /return groups\.some\(\(group\) => group\.host === host && group\.rooms\.some\(\(item\) => item\.room === room\)\);/);
  assert.match(page, /rooms\.list\.federated\.offline_chip/, 'an offline remembered room is marked offline');
  assert.match(page, /federatedRoom\(federatedGroups, room, host\)\?\.lastSeq/, 'the tail window uses the remembered lastSeq');
  assert.match(page, /group\.rooms\.length/, 'the count includes the remembered rooms');
});

test('the offline-chip key exists in both catalogues and the Spanish is neutral', () => {
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    assert.notEqual(t('rooms.list.federated.offline_chip'), 'rooms.list.federated.offline_chip');
  }
  setLang('es');
  assert.equal(t('rooms.list.federated.offline_chip'), 'sin conexión');
  setLang('en');
  assert.equal(t('rooms.list.federated.offline_chip'), 'offline');
  assert.equal(i18n.match(/'rooms\.list\.federated\.offline_chip':/g)?.length, 2);
});

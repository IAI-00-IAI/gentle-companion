// Unit tests for the federation peers grouping logic (feature federation-peers-ui,
// task T5, specs S2, S3, S9 and S10).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-peers.test.ts
//
// Every rule asserted here exists to keep the console honest about what the backend
// actually measured: a zero group stays visible (S2), `state: null` means "never
// measured" instead of being silently folded into `unknown` (S10), and a state code
// this UI does not know is shown raw rather than renamed into an invented seventh
// state (S9).

import test from 'node:test';
import assert from 'node:assert/strict';
import type { Peer } from '../src/lib/federation-peers.ts';
import {
  GROUP_ORDER,
  canAcceptKey,
  groupOf,
  isNeverMeasured,
  measuredAtMs,
  peersIn,
  stateLabelKey,
  summarise
} from '../src/lib/federation-peers.ts';

// The five peers of the approved artboard (04-escalera-con-resumen.html).
function peer(overrides: Partial<Peer> & Pick<Peer, 'fingerprint'>): Peer {
  return {
    fingerprint: overrides.fingerprint,
    seen_fingerprint: null,
    label: overrides.fingerprint,
    level: null,
    last_seen: null,
    state: null,
    hint: null,
    reachable: null,
    version: null,
    measured_at: null,
    reason: null,
    ...overrides
  };
}

const labUbuntu = peer({
  fingerprint: 'SHA256:labUbuntuAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  seen_fingerprint: 'SHA256:otroPeerBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  label: 'lab-ubuntu',
  level: 'write',
  last_seen: '2026-12-04T09:12:00Z',
  state: 'identity-mismatch',
  measured_at: '2026-12-04T09:12:00Z',
  reason: 'remote fingerprint does not match the registered fingerprint'
});

const oficinaTorre = peer({
  fingerprint: 'SHA256:oficinaTorreCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
  label: 'oficina-torre',
  level: 'read',
  last_seen: '2026-12-04T08:00:00Z',
  state: 'blocked',
  measured_at: '2026-12-04T08:00:00Z',
  reason: 'peer requested a higher level than the granted level'
});

const nodoSandbox = peer({
  fingerprint: 'SHA256:nodoSandboxDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
  label: 'nodo-sandbox',
  state: 'unpaired',
  measured_at: '2026-12-03T22:41:00Z'
});

const casaRicardoHp = peer({
  fingerprint: 'SHA256:casaRicardoHPEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE',
  label: 'casa-ricardoHP',
  level: 'write',
  last_seen: '2026-12-04T09:30:00Z',
  state: 'ready',
  reachable: true,
  version: '1.6.0',
  measured_at: '2026-12-04T09:30:00Z'
});

const nodoAntiguo = peer({
  fingerprint: 'SHA256:nodoAntiguoFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
  label: 'nodo-antiguo',
  state: 'unknown',
  measured_at: '2026-11-20T17:05:00Z'
});

const artboard = [labUbuntu, oficinaTorre, nodoSandbox, casaRicardoHp, nodoAntiguo];

test('summarises five groups in a fixed order with a count for each group', () => {
  const summary = summarise(artboard);
  assert.deepEqual(summary.groups, [
    { id: 'all', count: 5 },
    { id: 'action', count: 3 },
    { id: 'ready', count: 1 },
    { id: 'unanswered', count: 0 },
    { id: 'unmeasured', count: 1 }
  ]);
  assert.deepEqual(summary.groups.map(group => group.id), GROUP_ORDER);
  assert.equal(summary.total, 5);
});

test('keeps a group with no members visible with a count of zero', () => {
  const summary = summarise([casaRicardoHp, oficinaTorre]);
  assert.deepEqual(summary.groups, [
    { id: 'all', count: 2 },
    { id: 'action', count: 1 },
    { id: 'ready', count: 1 },
    { id: 'unanswered', count: 0 },
    { id: 'unmeasured', count: 0 }
  ]);
  // An absent filter would claim the concept does not exist; the zero proves it was checked.
  assert.equal(summary.groups.length, 5);
});

test('counts a null state as unmeasured and keeps it apart from the unknown state', () => {
  const neverMeasured = peer({
    fingerprint: 'SHA256:nuncaMedidoGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG',
    label: 'recien-registrado',
    reason: 'no measurement recorded yet'
  });
  assert.equal(groupOf(neverMeasured), 'unmeasured');
  assert.equal(groupOf(nodoAntiguo), 'unmeasured');
  assert.equal(isNeverMeasured(neverMeasured), true);
  assert.equal(isNeverMeasured(nodoAntiguo), false);
  assert.equal(summarise([neverMeasured, nodoAntiguo]).groups[4].count, 2);
  assert.equal(peersIn([neverMeasured, nodoAntiguo], 'unmeasured').length, 2);
});

test('leaves an unrecognised state out of every group while still counting it', () => {
  const futuro = peer({
    fingerprint: 'SHA256:estadoFuturoHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH',
    label: 'nodo-futuro',
    state: 'rate-limited',
    measured_at: '2026-12-04T07:00:00Z'
  });
  const futuroGemelo = peer({
    fingerprint: 'SHA256:estadoFuturoIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII',
    label: 'nodo-futuro-2',
    state: 'rate-limited',
    measured_at: '2026-12-04T07:01:00Z'
  });
  const peers = [...artboard, futuro, futuroGemelo];
  assert.equal(groupOf(futuro), null);
  // Folding it into 'unmeasured' would claim nobody asked; into 'action' would claim a
  // remedy we cannot name, so it belongs to no group but is still a peer.
  assert.deepEqual(peersIn(peers, 'action').map(p => p.label), ['lab-ubuntu', 'oficina-torre', 'nodo-sandbox']);
  assert.deepEqual(peersIn(peers, 'ready').map(p => p.label), ['casa-ricardoHP']);
  assert.deepEqual(peersIn(peers, 'unanswered'), []);
  assert.deepEqual(peersIn(peers, 'unmeasured').map(p => p.label), ['nodo-antiguo']);
  assert.deepEqual(peersIn(peers, 'all').map(p => p.label), [
    'lab-ubuntu', 'oficina-torre', 'nodo-sandbox', 'casa-ricardoHP', 'nodo-antiguo', 'nodo-futuro', 'nodo-futuro-2'
  ]);
  const summary = summarise(peers);
  assert.equal(summary.total, 7);
  assert.equal(summary.groups.reduce((sum, group) => group.id === 'all' ? sum : sum + group.count, 0), 5);
  assert.deepEqual(summary.unrecognised, ['rate-limited']);
  assert.deepEqual(summarise([futuro, futuro, futuroGemelo]).unrecognised, ['rate-limited']);
});

test('separates the action breakdown between waiting on the owner and needing investigation', () => {
  const action: Peer[] = [
    peer({ fingerprint: 'SHA256:blockedJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJ', label: 'b', state: 'blocked' }),
    peer({ fingerprint: 'SHA256:unpairedKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK', label: 'u', state: 'unpaired' }),
    peer({ fingerprint: 'SHA256:mismatchLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL', label: 'm', state: 'identity-mismatch' }),
    peer({ fingerprint: 'SHA256:readyMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM', label: 'r', state: 'ready' })
  ];
  const summary = summarise(action);
  assert.deepEqual(summary.action, { waitingOnOwner: 2, needsInvestigation: 1 });
  assert.equal(summary.groups[1].count, 3);
  assert.equal(summarise([casaRicardoHp]).action.waitingOnOwner, 0);
  assert.equal(summarise([]).action.needsInvestigation, 0);
});

test('filters peers with the same members the group counts report', () => {
  const summary = summarise(artboard);
  for (const group of summary.groups) {
    assert.equal(peersIn(artboard, group.id).length, group.count, `group ${group.id}`);
  }
  assert.deepEqual(peersIn(artboard, 'action').map(p => p.label), ['lab-ubuntu', 'oficina-torre', 'nodo-sandbox']);
  assert.deepEqual(peersIn(artboard, 'unanswered'), []);
  assert.deepEqual(peersIn(artboard, 'all'), artboard);
});

test('reports no measurement time instead of falling back to the last seen time', () => {
  assert.equal(measuredAtMs(casaRicardoHp), Date.parse('2026-12-04T09:30:00Z'));
  const sinMedida = peer({
    fingerprint: 'SHA256:sinMedidaNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNN',
    label: 'sin-medida',
    state: 'offline',
    last_seen: '2026-12-04T09:00:00Z',
    measured_at: null
  });
  // last_seen is a different fact: using it would claim freshness the data does not support.
  assert.equal(measuredAtMs(sinMedida), null);
  assert.equal(measuredAtMs({ ...casaRicardoHp, measured_at: 'not a date' }), null);
  assert.equal(measuredAtMs({ ...casaRicardoHp, measured_at: '' }), null);
});

test('gives an i18n key for the six known states and no key for any other code', () => {
  assert.equal(stateLabelKey(peer({ fingerprint: 'a', state: 'unknown' })), 'federation.state.unknown');
  assert.equal(stateLabelKey(peer({ fingerprint: 'b', state: 'offline' })), 'federation.state.offline');
  assert.equal(stateLabelKey(peer({ fingerprint: 'c', state: 'blocked' })), 'federation.state.blocked');
  assert.equal(stateLabelKey(peer({ fingerprint: 'd', state: 'unpaired' })), 'federation.state.unpaired');
  assert.equal(stateLabelKey(peer({ fingerprint: 'e', state: 'identity-mismatch' })), 'federation.state.identityMismatch');
  assert.equal(stateLabelKey(peer({ fingerprint: 'f', state: 'ready' })), 'federation.state.ready');
  // A seventh state renders its raw code; a word the UI invented would be a claim we cannot make.
  assert.equal(stateLabelKey(peer({ fingerprint: 'g', state: 'rate-limited' })), null);
  assert.equal(stateLabelKey(peer({ fingerprint: 'h', state: null })), null);
});

// The accept-key control exists only where a rotation can actually be accepted: the peer must be in
// `identity-mismatch` AND the daemon must have recorded the fingerprint that answered, because the
// endpoint checks the new key against that value. Offering it elsewhere invites a request the daemon
// refuses (409) -- a control available on every peer is one used by mistake the day somebody rotates
// on purpose.
test('only a mismatch that named the answering fingerprint can accept a new key', () => {
  const mismatch = peer({ fingerprint: 'a'.repeat(64), state: 'identity-mismatch', seen_fingerprint: 'f'.repeat(64) });
  assert.equal(canAcceptKey(mismatch), true, 'a mismatch with the answered fingerprint is the one case');

  assert.equal(
    canAcceptKey({ ...mismatch, seen_fingerprint: null }),
    false,
    'a mismatch that named no fingerprint cannot be checked, so the daemon would answer 409',
  );
  for (const state of ['ready', 'offline', 'blocked', 'unpaired', 'unknown', 'something-new']) {
    assert.equal(canAcceptKey({ ...mismatch, state }), false, `${state} is not a rotation`);
  }
  assert.equal(canAcceptKey({ ...mismatch, state: null }), false, 'never measured is not a rotation');
});

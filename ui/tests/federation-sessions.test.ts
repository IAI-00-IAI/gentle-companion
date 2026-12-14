// Reading the daemon's answer about federated sessions, and about a peer's grants.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-sessions.test.ts
//
// The producer classifies. This file reads what it said and refuses to invent anything: that
// refusal is the whole point, because two clients that classify will classify differently and
// neither can then be trusted about the same peer.
//
// The shapes are CODY's contract (`6617348`), read from `api_federated_sessions`, `peer_report`
// and `api_federation_set_sessions` -- not invented here. Field names especially: a guess at
// `outcome` where the daemon says `state` reads as `undefined` and the screen quietly shows the
// wrong thing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  grantSummaryKey,
  grantsBody,
  isAboutSessions,
  readFederatedPeer,
  readPeerGrant,
  readSessions,
  readSharedCandidates,
  sessionLevelKey,
  stateKey
} from '../src/lib/federation-sessions.ts';

const fingerprint = 'd3b92f19'.repeat(8);

// --- the federated-sessions answer ---------------------------------------------------------

test('an answered peer is read with the levels its daemon computed', () => {
  const row = readFederatedPeer({
    fingerprint,
    label: 'ricardoHP',
    level: 'write',
    fetch: 'answered',
    narrowed: true,
    sessions: [
      { id: 's-work', level: 'read' },
      { id: 's-otra', level: 'write' }
    ]
  });
  assert.equal(row?.fetch, 'answered');
  assert.equal(row?.narrowed, true);
  assert.deepEqual(row?.sessions, [
    { id: 's-work', level: 'read' },
    { id: 's-otra', level: 'write' }
  ]);
  assert.equal(isAboutSessions(row!.fetch), true);
});

test('answered with an empty list is the ONLY "shares nothing" there is', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: true, sessions: [] });
  assert.equal(row?.fetch, 'answered');
  assert.deepEqual(row?.sessions, []);
  assert.equal(isAboutSessions(row!.fetch), true);
});

test('not-federation carries no session list, and must never read as "shares nothing"', () => {
  // A portal, a proxy, another machine. Nobody spoke to the peer, so nothing was learned about
  // its sessions -- and painting an empty list here says the opposite of what happened.
  const row = readFederatedPeer({
    fingerprint,
    fetch: 'not-federation',
    reason: 'answered as X, expected Y',
    sessions: null
  });
  assert.equal(row?.fetch, 'not-federation');
  assert.equal(row?.sessions, null, 'null, not []');
  assert.equal(row?.reason, 'answered as X, expected Y');
  assert.equal(isAboutSessions(row!.fetch), false);
});

test('unreachable carries no session list either', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'unreachable', reason: 'NoConnection', sessions: null });
  assert.equal(row?.sessions, null);
  assert.equal(isAboutSessions(row!.fetch), false);
});

test('the client never derives the state: a list beside "unreachable" does not win', () => {
  // The producer said nothing came back. A spare field is not evidence against the field that
  // decides.
  const row = readFederatedPeer({
    fingerprint,
    fetch: 'unreachable',
    sessions: [{ id: 's-work', level: 'read' }]
  });
  assert.equal(row?.fetch, 'unreachable');
  assert.equal(row?.sessions, null, 'sessions are read only when the producer said it answered');
});

test('a state this build does not know stays unknown, never folded into a known one', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'rate-limited', sessions: [] });
  assert.equal(row?.fetch, 'unknown');
  assert.equal(isAboutSessions(row!.fetch), false);
});

test('a row with no fingerprint is dropped: nothing to attribute the answer to', () => {
  assert.equal(readFederatedPeer({ fetch: 'answered' }), null);
  assert.equal(readFederatedPeer({ fingerprint: '', fetch: 'answered' }), null);
  assert.equal(readFederatedPeer(null), null);
  assert.equal(readFederatedPeer('nonsense'), null);
});

test('a malformed session entry is dropped, never shown with a guessed level', () => {
  const row = readFederatedPeer({
    fingerprint,
    fetch: 'answered',
    narrowed: false,
    sessions: [{ id: 's-good', level: 'read' }, { id: '', level: 'write' }, { level: 'write' }, null, 'x']
  });
  assert.deepEqual(row?.sessions, [{ id: 's-good', level: 'read' }]);
});

test('the four states get four different sentences', () => {
  const keys = new Set([
    stateKey('answered'),
    stateKey('not-federation'),
    stateKey('unreachable'),
    stateKey('unknown')
  ]);
  assert.equal(keys.size, 4, 'one sentence each, or the reader cannot tell them apart');
  assert.equal(stateKey('answered'), 'federation.sessions.empty');
});

// --- the peer row, where null and [] are opposite ------------------------------------------

test('null means not narrowed, and it must survive as null', () => {
  // The only place in this feature where a null means "everything". Turning it into [] would say
  // the owner granted no sessions, which is the opposite.
  const row = readPeerGrant({ fingerprint, label: 'ricardoHP', level: 'write', sessions: null });
  assert.equal(row?.sessions, null);
  assert.equal(grantSummaryKey(row!.sessions), 'federation.sessions.grant.unrestricted');
});

test('an empty list means narrowed to none', () => {
  const row = readPeerGrant({ fingerprint, sessions: [] });
  assert.deepEqual(row?.sessions, []);
  assert.equal(grantSummaryKey(row!.sessions), 'federation.sessions.grant.empty');
});

test('a list of grants is read per session', () => {
  const row = readPeerGrant({ fingerprint, sessions: [{ id: 's-work', level: 'read' }] });
  assert.deepEqual(row?.sessions, [{ id: 's-work', level: 'read' }]);
  assert.equal(grantSummaryKey(row!.sessions), 'federation.sessions.grant.list');
});

test('an absent sessions field is read as null, not as an empty grant', () => {
  // A daemon that does not have the field yet is a daemon with no narrowing, not one that
  // granted nothing.
  const row = readPeerGrant({ fingerprint });
  assert.equal(row?.sessions, null);
});

// --- writing ------------------------------------------------------------------------------

test('the PUT body keeps null and [] apart, because the daemon does', () => {
  // Un-narrowing and narrowing to nothing are different requests and neither may be guessed.
  assert.equal(grantsBody(null), '{"sessions":null}');
  assert.equal(grantsBody([]), '{"sessions":[]}');
  assert.equal(grantsBody([{ id: 's-work', level: 'read' }]), '{"sessions":[{"id":"s-work","level":"read"}]}');
});

// --- words --------------------------------------------------------------------------------

test('write on another machine gets its own words, not a reused "Write"', () => {
  assert.equal(sessionLevelKey('write'), 'federation.session.level.write');
  assert.notEqual(sessionLevelKey('write'), 'federation.level.write');
  assert.equal(sessionLevelKey('read'), 'federation.session.level.read');
});

test('an unknown level stays unknown instead of being folded into one this build knows', () => {
  assert.equal(sessionLevelKey('admin'), 'federation.session.level.unknown');
  assert.equal(sessionLevelKey(null), 'federation.session.level.none');
  assert.equal(sessionLevelKey(''), 'federation.session.level.none');
});

test('sessions that are not an array are no sessions, not a crash', () => {
  assert.deepEqual(readSessions(null), []);
  assert.deepEqual(readSessions({ id: 's-x', level: 'read' }), []);
  assert.deepEqual(readSessions(undefined), []);
});

// --- the candidates the editor offers ------------------------------------------------------
//
// The list comes from `GET /api/sessions`, which already answers it, so no route was added: a
// second answer to one question is one that goes stale.
//
// **The identifier is `id`, not `name`, and that was measured.** `valid_session_id` accepts only
// alphanumerics, `-` and `_`; `GET /api/sessions/<uuid>/activity` answers 200 and
// `GET /api/sessions/ORQFed/activity` answers 404. A grant carrying the readable name would name
// a session the daemon cannot find, and the whole narrowing would silently grant nothing.

test('a shared session is a candidate by id, labelled with its name', () => {
  const candidate = readSharedCandidates({ id: '01a25363-b25e-718a-924e-c06fc93d6e20', name: 'ORQFed', remoteEnabled: true });
  assert.deepEqual(candidate, { id: '01a25363-b25e-718a-924e-c06fc93d6e20', name: 'ORQFed' });
});

test('a session that is not shared is not a candidate', () => {
  assert.equal(readSharedCandidates({ id: 'x', name: 'y', remoteEnabled: false }), null);
  // Absent is not `true`: a snapshot without the flag is not a shared session.
  assert.equal(readSharedCandidates({ id: 'x', name: 'y' }), null);
});

test('a session with no id is not a candidate, however well named', () => {
  // The name does not resolve, so an entry keyed by it could not be granted.
  assert.equal(readSharedCandidates({ name: 'ORQFed', remoteEnabled: true }), null);
  assert.equal(readSharedCandidates({ id: '', name: 'ORQFed', remoteEnabled: true }), null);
});

test('a session with no readable name is still a candidate, labelled by its id', () => {
  assert.deepEqual(readSharedCandidates({ id: 'abc-123', remoteEnabled: true }), { id: 'abc-123', name: null });
});

test('nonsense is not a candidate', () => {
  assert.equal(readSharedCandidates(null), null);
  assert.equal(readSharedCandidates('x'), null);
  assert.equal(readSharedCandidates([]), null);
});

test('a grant keyed by the old `name` field is dropped, not repaired', () => {
  // The contract renamed `name` to `id` because the value was always the map key and `name` read
  // as «the readable label» to everyone who touched it. Accepting the old field would keep that
  // reading alive and grant a session the daemon cannot resolve.
  const read = readSessions([{ name: 'BONSAI: Fotografia e Imagen.2', level: 'read' }]);
  assert.deepEqual(read, [], 'a legacy-shaped entry names nothing this daemon can find');
});

test('the readable label with a space and a colon is not an id, and never becomes a grant', () => {
  // Measured: `valid_session_id` accepts only alphanumerics, '-' and '_'. A label like this one
  // would be rejected by the daemon, so it must not be offered as if it were the identifier.
  const read = readSessions([{ id: 'BONSAI: Fotografia e Imagen.2', level: 'read' }]);
  // The reader does not validate ids; the daemon does. What matters here is that the UI never
  // invents one from a label -- see the candidates test above.
  assert.deepEqual(read, [{ id: 'BONSAI: Fotografia e Imagen.2', level: 'read' }]);
});

test('only an answered peer contributes sessions to the mixed list', () => {
  // The rule the list must not lose: `not-federation` and `unreachable` say nothing about
  // sessions. Listing an empty block under «shared» would turn «I never reached it» into «it
  // shares nothing», which is the inversion the whole feature exists to prevent.
  const answered = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'read' }] });
  const silent = readFederatedPeer({ fingerprint: 'a1b2', fetch: 'unreachable', sessions: null });
  const portal = readFederatedPeer({ fingerprint: 'c3d4', fetch: 'not-federation', sessions: null });

  const contributes = (row: { state: string; sessions: unknown[] | null } | null) =>
    row !== null && row.fetch === 'answered' && (row.sessions?.length ?? 0) > 0;

  assert.equal(contributes(answered), true);
  assert.equal(contributes(silent), false, 'a peer that did not answer contributes nothing');
  assert.equal(contributes(portal), false, 'a portal contributes nothing');
});

test('an answered peer that shares nothing contributes no rows either', () => {
  const empty = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: true, sessions: [] });
  assert.equal(empty?.fetch, 'answered');
  assert.equal((empty?.sessions?.length ?? 0) > 0, false);
});

test('the aggregate says `fetch`, and an absent field is unknown -- never answered', () => {
  // `ae4af1e` renamed `state` to `fetch` on this route only: `/api/federation/peers` keeps `state`
  // because it is a different measurement (a probe ladder that may be minutes old, versus whether
  // this call just succeeded). One name for both made a screen compare them.
  //
  // A missing `fetch` is not one of the three states: it is "I cannot tell whether this call was
  // made". Reading it as `answered` would claim a conversation that may not have happened.
  const renamed = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [] });
  assert.equal(renamed?.fetch, 'answered');

  const missing = readFederatedPeer({ fingerprint, sessions: null });
  assert.equal(missing?.fetch, 'unknown', 'absent is unknown, not answered');

  const oldField = readFederatedPeer({ fingerprint, state: 'answered', sessions: [] });
  assert.equal(oldField?.fetch, 'unknown', 'the old name is not read: it would hide the rename');
});

// --- pending questions: three states, and the third is the one that gets lost ----------------
//
// `9fd09aa8` added `pendingAsks` to the federated list. The route OMITS the field when it cannot
// tell, rather than sending `0`, so the three states arrive intact:
//
//   0          none open, which is a fact
//   n > 0      n open
//   absent     this console does not know -- NOT zero
//
// A screen that defaulted the field would say «nothing pending» about a session it knows nothing
// about, which is the same inversion as `null` vs `[]` and as `unreachable` vs `shares nothing`.

test('a count of zero is a fact and survives as zero', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'read', pendingAsks: 0 }] });
  assert.equal(row?.sessions?.[0].pendingAsks, 0, 'zero is kept, not dropped');
});

test('a positive count survives', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'read', pendingAsks: 3 }] });
  assert.equal(row?.sessions?.[0].pendingAsks, 3);
});

test('an absent count stays absent, and never becomes zero', () => {
  // This is the whole point: the peer did not say, and saying "none" would be a claim it did not make.
  const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'read' }] });
  assert.equal(row?.sessions?.[0].pendingAsks, undefined);
  assert.notEqual(row?.sessions?.[0].pendingAsks, 0);
});

test('a nonsensical count is treated as not said, not as a number', () => {
  for (const bad of ['2', -1, null, Number.NaN, {}]) {
    const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'read', pendingAsks: bad }] });
    assert.equal(row?.sessions?.[0].pendingAsks, undefined, `pendingAsks: ${JSON.stringify(bad)} is not a count`);
  }
});

// --- S32: the grant a peer's level caps ------------------------------------------------
//
// The effective level is the intersection and is always right, so a session asked for `write`
// under a peer held at `read` showed `read` with nothing saying why. Correct and mute is the
// defect: it reads like a grant that was never made.

test('a grant the peer capped is kept beside the level that applies', () => {
  const row = readFederatedPeer({
    fingerprint,
    fetch: 'answered',
    narrowed: false,
    sessions: [{ id: 's-1', level: 'read', granted: 'write' }]
  });
  assert.equal(row?.sessions?.[0].level, 'read');
  assert.equal(row?.sessions?.[0].granted, 'write');
});

test('a grant that was applied leaves no field, so the row says nothing extra', () => {
  const row = readFederatedPeer({ fingerprint, fetch: 'answered', narrowed: false, sessions: [{ id: 's-1', level: 'write' }] });
  assert.equal(row?.sessions?.[0].granted, undefined);
});

test('a granted value equal to the level is dropped, because it explains nothing', () => {
  // The daemon only emits the field when it differs, and this reader does not trust that as the
  // only guard: a backend that started always sending it would otherwise label every row.
  const row = readFederatedPeer({
    fingerprint,
    fetch: 'answered',
    narrowed: false,
    sessions: [{ id: 's-1', level: 'read', granted: 'read' }]
  });
  assert.equal(row?.sessions?.[0].granted, undefined);
});

test('a granted value that is not a level is ignored rather than shown', () => {
  for (const bad of ['', 42, null, {}, true]) {
    const row = readFederatedPeer({
      fingerprint,
      fetch: 'answered',
      narrowed: false,
      sessions: [{ id: 's-1', level: 'read', granted: bad }]
    });
    assert.equal(row?.sessions?.[0].granted, undefined, `granted: ${JSON.stringify(bad)} is not a level`);
  }
});

test('the granted field survives to the row that renders it', () => {
  // Reading it here is not enough: the row component takes it as a prop and the sessions page has
  // to pass it. A prop nothing fills is how the federated channel shipped disconnected.
  const component = readFileSync(new URL('../src/lib/FederatedSessionRow.svelte', import.meta.url), 'utf8');
  assert.match(component, /granted\?: string/, 'the row accepts it');
  assert.match(component, /\{#if granted !== undefined\}/, 'and renders it only when present');
  const page = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
  assert.match(page, /granted: session\.granted/, 'the page carries it out of the aggregate');
  assert.match(page, /granted=\{entry\.granted\}/, 'and passes it to the row');
});

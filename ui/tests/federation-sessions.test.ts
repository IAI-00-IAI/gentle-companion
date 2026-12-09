// The three ways a peer answers about its sessions, and the words for them.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-sessions.test.ts
//
// ORQ's rule for this feature: a peer that did not answer, a peer that answered something that is
// not federation, and a peer that answered with an empty list look identical on screen, and only
// the third is a statement about sessions. These tests pin that they never collapse.
//
// The shapes below come from the federation route as it exists (`{ "narrowed": …, "sessions": [
// { "name", "level" } ] }`), not from an invention: a fixture built to please this file would
// prove only that this file agrees with itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAboutSessions,
  isFederationReply,
  outcomeKey,
  readPeerSessions,
  sessionLevelKey
} from '../src/lib/federation-sessions.ts';

const reply = { narrowed: false, sessions: [{ name: 'alpha', level: 'write' }, { name: 'beta', level: 'read' }] };

test('a federation reply is read with the levels its daemon computed', () => {
  const read = readPeerSessions(reply);
  assert.equal(read.outcome, 'ok');
  assert.deepEqual(read.sessions, [
    { name: 'alpha', level: 'write' },
    { name: 'beta', level: 'read' }
  ]);
});

test('nothing came back means the connection failed, and says nothing about sessions', () => {
  const read = readPeerSessions(null, 'timeout after 3s');
  assert.equal(read.outcome, 'unreachable');
  assert.deepEqual(read.sessions, []);
  assert.equal(read.detail, 'timeout after 3s');
  assert.equal(isAboutSessions(read.outcome), false, 'this is not a statement about sessions');
});

test('a portal page is not an empty list: it is not federation at all', () => {
  // The case the panel already learned: a 200 with HTML and a 200 with no sessions are different
  // answers, and only one of them is about sessions.
  const html = '<!doctype html><html><body>Please sign in</body></html>';
  const read = readPeerSessions(html);
  assert.equal(read.outcome, 'not-federation');
  assert.equal(isAboutSessions(read.outcome), false);
});

test('a JSON object without `sessions` is not federation', () => {
  // Something answered in JSON, but not this route: a proxy's error, another API.
  const read = readPeerSessions({ error: 'not found' });
  assert.equal(read.outcome, 'not-federation');
});

test('an array is not a federation reply', () => {
  assert.equal(isFederationReply([{ name: 'a', level: 'read' }]), false);
});

test('an empty list IS a statement about sessions, and the only one of the three', () => {
  const read = readPeerSessions({ narrowed: true, sessions: [] });
  assert.equal(read.outcome, 'ok');
  assert.deepEqual(read.sessions, []);
  assert.equal(isAboutSessions(read.outcome), true, 'reached, is who it says, shares nothing');
});

test('a malformed entry is dropped, never rendered with a guessed level', () => {
  // An unknown level shown as "Read" would understate what the peer may do on its own machine.
  const read = readPeerSessions({
    sessions: [
      { name: 'good', level: 'read' },
      { name: '', level: 'write' },
      { name: 'no-level' },
      { level: 'write' },
      null,
      'nonsense'
    ]
  });
  assert.equal(read.outcome, 'ok');
  assert.deepEqual(read.sessions, [{ name: 'good', level: 'read' }]);
});

test('the three outcomes have three different sentences', () => {
  const keys = new Set([outcomeKey('ok'), outcomeKey('unreachable'), outcomeKey('not-federation')]);
  assert.equal(keys.size, 3, 'one sentence each, or the reader cannot tell them apart');
  assert.equal(outcomeKey('ok'), 'federation.sessions.empty');
});

test('write on another machine gets its own words, not a reused "Write"', () => {
  // `write` here runs something on someone else's computer. The key must differ from the peer
  // level's, because that one describes access to MY daemon.
  assert.equal(sessionLevelKey('write'), 'federation.session.level.write');
  assert.notEqual(sessionLevelKey('write'), 'federation.level.write');
  assert.equal(sessionLevelKey('read'), 'federation.session.level.read');
});

test('an unknown level stays unknown instead of being folded into one this build knows', () => {
  assert.equal(sessionLevelKey('admin'), 'federation.session.level.unknown');
  assert.equal(sessionLevelKey(null), 'federation.session.level.none');
  assert.equal(sessionLevelKey(''), 'federation.session.level.none');
});

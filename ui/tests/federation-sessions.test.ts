// Reading the console route's answer about federated sessions.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-sessions.test.ts
//
// The producer classifies. This file only reads what the route said, and refuses to invent an
// outcome the route did not report. That refusal is the whole of it: the day a client derives its
// own classification, two clients disagree about the same peer and neither can be trusted.
//
// The shapes below are the route's (`{ fingerprint, outcome, sessions? }`), not invented here.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAboutSessions,
  outcomeKey,
  readPeerReport,
  readSessions,
  sessionLevelKey
} from '../src/lib/federation-sessions.ts';

const fingerprint = 'e0e77a50'.repeat(8);

test('a federation reply is read with the levels its daemon computed', () => {
  const report = readPeerReport({
    fingerprint,
    outcome: 'ok',
    sessions: [
      { name: 'alpha', level: 'write' },
      { name: 'beta', level: 'read' }
    ]
  });
  assert.equal(report?.outcome, 'ok');
  assert.deepEqual(report?.sessions, [
    { name: 'alpha', level: 'write' },
    { name: 'beta', level: 'read' }
  ]);
});

test('the client never derives the outcome: it takes the route\'s word', () => {
  // An `unreachable` that arrives with a list must NOT become `ok` because a list was seen. The
  // producer said nothing came back; the list is not evidence the client may weigh.
  const report = readPeerReport({ fingerprint, outcome: 'unreachable', sessions: [{ name: 'x', level: 'read' }] });
  assert.equal(report?.outcome, 'unreachable');
  assert.deepEqual(report?.sessions, [], 'sessions are read only when the producer said there are some');
  assert.equal(isAboutSessions(report!.outcome), false);
});

test('nothing came back is about the connection, not about sessions', () => {
  const report = readPeerReport({ fingerprint, outcome: 'unreachable' });
  assert.equal(report?.outcome, 'unreachable');
  assert.equal(isAboutSessions(report!.outcome), false);
});

test('an answer that was not federation is about identity, not about sessions', () => {
  const report = readPeerReport({ fingerprint, outcome: 'not-federation' });
  assert.equal(report?.outcome, 'not-federation');
  assert.equal(isAboutSessions(report!.outcome), false);
});

test('an empty list IS a statement about sessions, and the only one of the three', () => {
  const report = readPeerReport({ fingerprint, outcome: 'ok', sessions: [] });
  assert.equal(report?.outcome, 'ok');
  assert.deepEqual(report?.sessions, []);
  assert.equal(isAboutSessions(report!.outcome), true);
});

test('an outcome this build does not know stays unknown, never folded into a known one', () => {
  // A newer daemon may report a fourth state. Guessing it would put a phrase about sessions on an
  // answer that said nothing about them.
  const report = readPeerReport({ fingerprint, outcome: 'rate-limited' });
  assert.equal(report?.outcome, 'unknown');
  assert.equal(isAboutSessions(report!.outcome), false);
});

test('a report with no outcome at all is unknown, not an empty registry', () => {
  const report = readPeerReport({ fingerprint });
  assert.equal(report?.outcome, 'unknown');
  assert.equal(isAboutSessions(report!.outcome), false);
});

test('an entry with no fingerprint is dropped: nothing to attribute the answer to', () => {
  assert.equal(readPeerReport({ outcome: 'ok', sessions: [] }), null);
  assert.equal(readPeerReport({ fingerprint: '', outcome: 'ok' }), null);
  assert.equal(readPeerReport(null), null);
  assert.equal(readPeerReport('nonsense'), null);
});

test('a malformed session entry is dropped, never rendered with a guessed level', () => {
  // An unknown level shown as "Read" would understate what the peer may do on its own machine, and
  // understating someone else's permission is the dangerous direction.
  const sessions = readSessions([
    { name: 'good', level: 'read' },
    { name: '', level: 'write' },
    { name: 'no-level' },
    { level: 'write' },
    null,
    'nonsense'
  ]);
  assert.deepEqual(sessions, [{ name: 'good', level: 'read' }]);
});

test('sessions that are not an array are no sessions, not a crash', () => {
  assert.deepEqual(readSessions(null), []);
  assert.deepEqual(readSessions({ name: 'x', level: 'read' }), []);
  assert.deepEqual(readSessions(undefined), []);
});

test('the four outcomes have four different sentences', () => {
  const keys = new Set([
    outcomeKey('ok'),
    outcomeKey('unreachable'),
    outcomeKey('not-federation'),
    outcomeKey('unknown')
  ]);
  assert.equal(keys.size, 4, 'one sentence each, or the reader cannot tell them apart');
  assert.equal(outcomeKey('ok'), 'federation.sessions.empty');
});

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

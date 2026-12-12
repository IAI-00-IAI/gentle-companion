// What a failed pairing claim means (feature pairing).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/pairing-refusal.test.ts
//
// Infra's two curls are the whole diagnosis:
//
//   claim, first time   -> 200 {"deviceId":…, "token":…}
//   claim, same invite  -> 401 {"…":"Pairing invitation is invalid or already used."}
//
// The server already says why. The screen said «sin conexión», because the claim is the last call
// of the flow: no token means every following call answers 401 too, and a cascade of 401s was
// summarised as a network state. An error at step 3 reported as "there is no network" at step 5.
//
// These tests pin the two halves: the server's sentence is relayed verbatim, and a response is
// never turned into an outage.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isInvitationProblem, readClaimRefusal, serverSentence } from '../src/lib/pairing-refusal.ts';

const spentBody = { error: 'Pairing invitation is invalid or already used.' };

test('a spent invitation relays the server sentence and says what to do', () => {
  const refusal = readClaimRefusal({ status: 401, body: spentBody, reached: true });
  assert.equal(refusal.serverText, 'Pairing invitation is invalid or already used.');
  assert.equal(refusal.advice, 'ask-for-a-new-link', 'a fresh link is the only thing that works');
});

test('a 401 is never a connection problem', () => {
  // The defect: an answer from the server reported as an outage.
  assert.equal(isInvitationProblem(401), true);
  assert.equal(readClaimRefusal({ status: 401, body: spentBody, reached: true }).advice !== 'fix-the-address', true);
});

test('only a failure that never reached the server is an address problem', () => {
  const refusal = readClaimRefusal({ status: null, body: null, reached: false });
  assert.equal(refusal.advice, 'fix-the-address');
  assert.equal(refusal.serverText, null, 'nothing was said, so nothing is relayed');
});

test('a refusal with no body still says what to do, and claims no sentence', () => {
  const refusal = readClaimRefusal({ status: 401, body: null, reached: true });
  assert.equal(refusal.serverText, null);
  assert.equal(refusal.advice, 'ask-for-a-new-link');
});

test('the sentence is read by field name, in the order the daemon uses', () => {
  assert.equal(serverSentence({ error: 'first' }), 'first');
  assert.equal(serverSentence({ message: 'second' }), 'second');
  assert.equal(serverSentence({ reason: 'third' }), 'third');
  assert.equal(serverSentence({ error: '', message: 'fallback' }), 'fallback', 'an empty field is not a sentence');
});

test('a sentence is never extracted from arbitrary strings in the body', () => {
  // Reading whichever string happens to be there would relay a token or a fingerprint as advice.
  assert.equal(serverSentence({ token: 'secret-value' }), null);
  assert.equal(serverSentence({ deviceId: 'abc' }), null);
  assert.equal(serverSentence(['array', 'of', 'strings']), null);
});

test('a 403 and a 409 are invitation problems too, and the advice matches', () => {
  for (const status of [403, 409]) {
    const refusal = readClaimRefusal({ status, body: { error: 'refused' }, reached: true });
    assert.equal(isInvitationProblem(status), true);
    assert.equal(refusal.advice, 'ask-for-a-new-link');
  }
});

test('a 500 is not an invitation problem: retrying may work', () => {
  const refusal = readClaimRefusal({ status: 500, body: { error: 'boom' }, reached: true });
  assert.equal(isInvitationProblem(500), false);
  assert.equal(refusal.advice, 'retry-later');
  assert.equal(refusal.serverText, 'boom', 'the server sentence is still relayed');
});

test('a plain string body is a sentence, and an empty one is not', () => {
  assert.equal(serverSentence('  already used  '), 'already used');
  assert.equal(serverSentence('   '), null);
  assert.equal(serverSentence(null), null);
  assert.equal(serverSentence(42), null);
});

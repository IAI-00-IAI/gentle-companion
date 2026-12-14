// The peer's traffic light on a federated session row.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federated-light.test.ts
//
// Ricardo: «las sesiones federadas deberían tener un indicador de online y/o desconectadas (un
// semáforo es suficiente)». Structural, and said out loud: the row cannot be mounted here.
//
// What it protects is the honesty of the light, not its colour: the state belongs to the PEER --
// reachability is a property of the machine -- so every row of one peer carries the same light, and
// the accessible name says `peer` rather than implying the session itself went offline.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const row = readFileSync(new URL('../src/lib/FederatedSessionRow.svelte', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the row draws the light from the peer fetch state, never from a guess', () => {
  assert.match(row, /fetch = 'unknown',/, 'a missing field is "I cannot tell", not "online"');
  assert.match(row, /class="badge light \{fetch\}"/, 'the class carries the state');
  // A map of literal keys, not `'…light.' + fetch`: the suite that proves every attribute key
  // exists found the concatenated prefix and nothing after it, and it was right -- a key built at
  // runtime is a key nobody can verify. This assertion moved with the code for the same reason.
  assert.match(row, /aria-label=\{t\(LIGHT_KEY\[fetch\], \{ peer \}\)\}/, 'and the name is in the DOM');
  assert.match(row, /const LIGHT_KEY: Record<PeerSessionsFetch, string>/, 'written out, so it can be checked');
  assert.match(row, /role="img"/, 'a dot is announced as an image with a name');
});

test('the state reaches the row from the aggregate', () => {
  // The pipeline is the assertion: the aggregate has `fetch`, and a field that reaches no row is
  // exactly how `watched` shipped disconnected.
  assert.match(page, /fetch: row\.fetch/, 'carried out of the aggregate');
  assert.match(page, /fetch=\{entry\.fetch\}/, 'and passed to the row');
});

test('all four states have words, in both languages, and none of them says "online" blindly', () => {
  for (const state of ['answered', 'unreachable', 'not-federation', 'unknown']) {
    const key = `'sessions\\.federated\\.light\\.${state.replace('-', '\\-')}'`;
    assert.equal(i18n.match(new RegExp(key, 'g'))?.length, 2, `${state} in en and es`);
  }
  assert.match(i18n, /sessions\.federated\.light\.unknown': 'Unknown: this console has not reached/, 'en says it cannot tell');
  assert.match(i18n, /sessions\.federated\.light\.unreachable': 'Offline: \{peer\} did not answer/, 'en does not call silence a failure of the session');
});

test('the light is not the only carrier: colour alone would exclude a reader', () => {
  assert.match(row, /data-testid="peer-light-\{fingerprint\}"/, 'a stable hook for the test and for the eye');
  assert.doesNotMatch(row, /class="badge light \{fetch\}"[^>]*>\s*<\/span>\s*<span class="badge light/, 'and one light per row, not a second unlabelled dot');
});

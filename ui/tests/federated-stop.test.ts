// The federated Stop control (CODY `713032e`): what it sends, what it claims, and what it refuses.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federated-stop.test.ts
//
// Structural, and said out loud: `FederatedFeed.svelte` cannot be mounted here, so these assertions
// read the source. What they protect is not style -- it is that the control talks to the route that
// exists, survives a 403 and a 404 with the right sentence, and never upgrades "delivered" into
// "stopped", which is the one claim the peer's daemon cannot make.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const feed = readFileSync(new URL('../src/lib/FederatedFeed.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the control calls the interrupt route, not the prompt one', () => {
  assert.match(
    feed,
    /'\/api\/federation\/peers\/' \+ encodeURIComponent\(fingerprint\) \+[\s\S]{0,120}'\/sessions\/' \+ encodeURIComponent\(sessionId\) \+ '\/interrupt'/,
    'the path names both the peer and the session, and ends in interrupt'
  );
  assert.match(feed, /method: 'POST'/, 'and it is a POST');
});

test('it is offered only to a peer we may write to', () => {
  // A `read` peer gets a 403 from the route, so a control there would promise what the door refuses.
  assert.match(feed, /if \(!canWrite \|\| stopping\) return;/, 'the guard');
  assert.match(feed, /\{#if canWrite\}[\s\S]*stop-turn/, 'and the button lives inside the write branch');
});

test('"delivered" is read by equality and never upgraded to "stopped"', () => {
  // A body without the field is "the peer did not say"; truthiness would turn that into a yes.
  assert.match(feed, /stopDelivered = answer\.delivered === true/, 'read by equality');
  assert.doesNotMatch(feed, /stopped = true|stopDelivered = true/, 'nothing sets it unconditionally');
  assert.match(feed, /stopDelivered = answer\.delivered === true[\s\S]{0,200}if \(!stopDelivered\)/, 'and a missing ack is reported, not assumed');
});

test('403 and 404 keep their own sentences, and a 404 re-reads the list', () => {
  assert.match(feed, /status === 403 \? \{ kind: 'needs-write'/, '403 names the level the peer wants');
  assert.match(feed, /status === 404 \? \{ kind: 'gone'/, '404 says the peer no longer offers it');
  assert.match(feed, /if \(status === 404\) void load\(\);/, 'and the row stops offering it');
  assert.match(feed, /'sessions\.federated\.stop\.needs-write'/, 'the 403 has words of its own');
  assert.match(feed, /'sessions\.federated\.stop\.gone'/, 'and so does the 404');
});

test('the wording says it delivered, and that the turn may still be stopping', () => {
  // This is the honest half: see the rendered key, not the code path.
  assert.match(i18n, /'sessions\.federated\.stop\.delivered':[\s\S]{0,220}that is all they reported/, 'en');
  assert.match(i18n, /'sessions\.federated\.stop\.hint':[\s\S]{0,180}cannot see whether a turn is running/, 'en hint');
});

test('both languages carry every key the control can reach', () => {
  for (const key of ['stop', 'stop.hint', 'stop.sending', 'stop.delivered', 'stop.needs-write', 'stop.gone', 'stop.no-ack']) {
    assert.equal(i18n.match(new RegExp(`'sessions\\.federated\\.${key.replace(/\./g, '\\.')}'`, 'g'))?.length, 2, `${key} in en and es`);
  }
});

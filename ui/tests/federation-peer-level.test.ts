// Changing a peer's level without deleting it (feature federation-peers-ui, T14, spec S30).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-peer-level.test.ts
//
// The defect this closes: the level was only settable at registration, so raising a peer meant
// removing it -- and the new registration lost the `endpoint`, so the address had to be retyped.
// A permission change destroyed an address.
//
// Structural, and said out loud: the page is a Svelte component this suite cannot mount, so the
// assertions read the source. Each one names a link in the chain, because a test that reads only
// one link proves the component accepts something, not that anything sends it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../src/routes/federation/+page.svelte', import.meta.url), 'utf8');

test('the level is changed against the route that names the single field', () => {
  assert.match(page, /async function setLevel\(peer: Peer, level: 'read' \| 'write'\)/, 'the handler exists');
  assert.match(page, /'\/api\/federation\/peers\/' \+ encodeURIComponent\(fingerprint\) \+ '\/level'/, 'and targets /level');
  assert.match(page, /method: 'PUT'/, 'with PUT');
  assert.match(page, /body: JSON\.stringify\(\{ level \}\)/, 'and only the level in the body');
});

test('the answer replaces the row in place, so the address survives', () => {
  // The route returns the peer report in the same shape as a row. Replacing wholesale is what
  // makes it impossible for this page to disagree with what the backend stored -- and it is what
  // keeps `endpoint` intact, because nothing here patches fields one by one.
  assert.match(
    page,
    /peers = peers\.map\(\(current\) => \(current\.fingerprint === fingerprint \? updated : current\)\)/,
    'the row is replaced, not patched'
  );
});

test('asking for the level it already has sends nothing', () => {
  // It would rewrite the record for nothing and, on a capped peer, look like the change took
  // effect when the effective level stayed the same.
  assert.match(page, /if \(isLevelling\(fingerprint\) \|\| peer\.level === level\) return;/, 'guarded on both');
});

test('a refusal is kept beside the row, and says which request it answers', () => {
  assert.match(page, /action: 'level'/, 'the refusal names the action');
  assert.match(page, /action: 'measure' \| 'remove' \| 'level'/, 'and the type admits it');
});

test('the control is visible without opening anything, and says which level is current', () => {
  assert.match(page, /class="level-switch" role="group"/, 'a labelled group');
  assert.match(page, /aria-pressed=\{peer\.level === option\}/, 'with the current one pressed');
  assert.match(page, /onclick=\{\(\) => void setLevel\(peer, option\)\}/, 'and each option wired');
  assert.match(page, /disabled=\{[^}]*isLevelling\(peer\.fingerprint\)/, 'disabled while its request is in flight');
});

test('both languages label the switch', () => {
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal(i18n.match(/'federation\.level\.switch'/g)?.length, 2, 'label in en and es');
});

test('the row says whether an address is registered, because the address itself is a secret', () => {
  // The route preserved the endpoint and the report could not mention it, so raising a level
  // looked exactly like losing an address: nothing on screen changed. A boolean is what makes the
  // difference visible without shipping the value.
  const peers = readFileSync(new URL('../src/lib/federation-peers.ts', import.meta.url), 'utf8');
  assert.match(peers, /has_endpoint: boolean/, 'the type carries the fact');
  assert.match(page, /peer\.has_endpoint/, 'and the row reads it');
  assert.match(page, /data-testid="has-endpoint"/, 'in an element the harness can find');
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal(i18n.match(/'federation\.endpoint\.present'/g)?.length, 2, 'both languages say it');
  assert.equal(i18n.match(/'federation\.endpoint\.absent'/g)?.length, 2, 'both directions');
});

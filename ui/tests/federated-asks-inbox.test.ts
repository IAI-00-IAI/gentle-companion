// Questions a peer left for us, on our own session's row.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federated-asks-inbox.test.ts
//
// ORQ's brief, and the trap it named: two fields both called «pending federated questions» that mean
// the opposite. `FederatedSessionRow.pendingAsks` is what the other machine reports about itself --
// waiting on THEM. `snapshot.federatedAsks` is what a peer asked us -- waiting on YOU. Only the
// second asks the reader to act, so only the second may say so on the row.
//
// Structural, and said out loud: the card cannot be mounted here. What these assertions protect is
// the direction of the sentence and the pipeline that carries the field, which is where this repo
// has shipped a field that reached no row.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const card = readFileSync(new URL('../src/lib/SessionCard.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the snapshot type carries the field, and names what the key is', () => {
  assert.match(types, /federatedAsks\?: FederatedAsk\[\]/, 'the field is on Session');
  assert.match(types, /export type FederatedAsk = \{ peer: string; ask: string; session: string \}/, 'and its element');
  assert.match(types, /the id is the peer's, not ours/, 'with the reason it is a second field');
});

test('the reader falls back to nothing, never to a broken list', () => {
  // A session opened before the field existed does not carry it; `Array.isArray` is what keeps that
  // from becoming a crash or a phantom count.
  assert.match(companion, /federatedAsks\(id: string\): FederatedAsk\[\] \{/, 'the getter');
  assert.match(companion, /return Array\.isArray\(session\?\.federatedAsks\) \? session\.federatedAsks : \[\];/, 'read defensively');
});

test('the badge lights only when something is really waiting, and says who waits', () => {
  assert.match(card, /\{#if federatedWaiting\.length > 0\}/, 'empty and absent light nothing');
  assert.match(card, /federatedWaiting\.length === 1 \? 'session\.questions\.federated\.1' : 'session\.questions\.federated\.plural'/, 'one and many');
  assert.match(card, /federatedPeer\.slice\(0, 8\)/, 'the machine that asked is named by fingerprint');
});

test('the two directions do not share a sentence', () => {
  // The whole point of the brief: a reader must be able to tell which badge needs them.
  assert.match(i18n, /'session\.questions\.federated\.1': 'Another machine waits on your answer'/, 'en, ours');
  assert.match(i18n, /'session\.questions\.federated\.plural': 'Other machines wait on your answers'/, 'en, ours plural');
  assert.match(i18n, /'session\.questions\.federated\.1': 'Te espera una pregunta de otra máquina'/, 'es, ours');
  assert.notEqual(
    i18n.match(/'session\.questions\.1': ([^\n]*)/)?.[1],
    i18n.match(/'session\.questions\.federated\.1': ([^\n]*)/)?.[1],
    'and it is not the local question sentence reused'
  );
});

test('every key the badge can reach exists in both languages', () => {
  for (const key of ['1', 'plural']) {
    const literal = `'session\\.questions\\.federated\\.${key}'`;
    assert.equal(i18n.match(new RegExp(literal, 'g'))?.length, 2, `federated ${key} in en and es`);
  }
});

// --- the hole that made the badge invisible on the HP --------------------------------
//
// The home page split sessions in two: those owing an answer (a `SessionCard`, which carries both
// badges) and the rest (a `SessionTable`, which carries neither). The split counted LOCAL questions
// only, so a session where a peer waits on us fell into the table -- and INFRA measured exactly
// that: the field in the snapshot, the build serving it, and nothing on screen.

const home = readFileSync(new URL('../src/routes/+page.svelte', import.meta.url), 'utf8');

test('a session where a peer waits is filed under «owes an answer», not under «running»', () => {
  assert.match(
    home,
    /const owesAnswer = \(session: Session\) =>\s*companion\.pendingAsks\(session\.id\) > 0 \|\| companion\.federatedAsks\(session\.id\)\.length > 0/,
    'the predicate counts both directions'
  );
  assert.match(home, /const needsAnswer = \$derived\(live\.filter\(owesAnswer\)\)/, 'the card section uses it');
  assert.match(home, /live\.filter\(\(session\) => !owesAnswer\(session\) &&/, 'and the table takes the rest');
  assert.doesNotMatch(
    home,
    /const needsAnswer = \$derived\(live\.filter\(\(session\) => companion\.pendingAsks\(session\.id\) > 0\)\)/,
    'the local-only split is gone: it is the one that sent the badge to a table with no badge'
  );
});

test('the card is the component that carries the badge, so the split decides visibility', () => {
  // Documents why the partition matters: this is not a layout preference, it is which component
  // renders the row, and only one of them knows about federated asks.
  const card = readFileSync(new URL('../src/lib/SessionCard.svelte', import.meta.url), 'utf8');
  const table = readFileSync(new URL('../src/lib/SessionTable.svelte', import.meta.url), 'utf8');
  assert.match(card, /federatedWaiting/, 'the card paints it');
  assert.doesNotMatch(table, /federatedWaiting/, 'the table does not, so reaching it means not seeing it');
});
test('the badge is inside a block that renders when nothing else asks for it', () => {
  // ORQ measured this: idle session, no local questions, `federatedAsks` in the snapshot, and
  // nothing on screen. The badge was correct and inside `{#if waiting || stopped}` -- so on that
  // session the whole foot never rendered and the badge did not exist in the DOM at all.
  // Was `session\.status === 'stopped'` in both patterns: Phase 0 renamed that status to `ended`,
  // and only `ended` offers the archive action the foot carries.
  assert.match(
    card,
    /\{#if waiting \|\| session\.status === 'ended' \|\| federatedWaiting\.length > 0\}/,
    'the foot opens for a federated ask too'
  );
  assert.doesNotMatch(
    card,
    /\{#if waiting \|\| session\.status === 'ended'\}/,
    'the two-condition version is gone: it is the one that hid the badge'
  );
});

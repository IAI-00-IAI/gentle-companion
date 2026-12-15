// The id beside the name, in both lists of the federation screen.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federated-session-ids.test.ts
//
// Ricardo: in «Sesiones que este peer puede ver» the name should appear together with the id, and in
// the picker where the name already appears the id should appear too.
//
// Structural, and said out loud: the component cannot be mounted here. What it protects is the
// pairing -- a row addressed by id that shows only a name cannot be matched to anything the daemon
// says, and a picker that shows only a name cannot be checked against a grant.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const view = readFileSync(new URL('../src/lib/FederatedSessions.svelte', import.meta.url), 'utf8');

test('the list of sessions this peer can see shows the id unconditionally', () => {
  // It used to be conditional on the name being an alias typed here. The theory -- an alias of mine
  // is not a fact about their machine -- was right about facts and wrong about the reader, because
  // the id is how a grant is addressed.
  assert.match(
    view,
    /<span class="session-name">\{nameOfSession\(row\.fingerprint, session\.id\)\}<\/span>\s*<span class="subtle mono id-tail" title=\{session\.id\}>\{session\.id\.slice\(0, 8\)\}<\/span>/,
    'name and id together, with the full id in the title'
  );
  assert.doesNotMatch(view, /isLocalAlias\(null, aliases, row\.fingerprint, session\.id\)/, 'no longer gated by who typed the name');
});

test('the picker keeps the id beside the name it offers', () => {
  // This one already did the right thing; it is asserted so a later tidy-up cannot quietly undo it
  // in one of the two lists and leave the pair asymmetric.
  assert.match(view, /\{@const shown = candidates\.find\(\(c\) => c\.id === id\)\?\.name \?\? id\}/, 'the name, or the id when there is none');
  assert.match(view, /\{#if shown !== id\}<span class="subtle mono id-tail">\{id\.slice\(0, 8\)\}<\/span>\{\/if\}/, 'and the id tail beside it');
});

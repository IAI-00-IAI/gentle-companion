// The Stop control and Esc, and the frame they send (composer stop-turn).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/composer-stop.test.ts
//
// Structural, and said out loud: the sessions page is a Svelte component this suite cannot mount,
// so these assertions read the source. They exist because the failure mode that shipped twice in
// this repo is a control wired to nothing -- a prop nobody fills, a frame nobody dispatches -- and
// a source read catches that, while a green unit test of a pure helper does not.
//
// What the frame *does* is tested for real in `test/lifecycle-runtime.test.ts`
// ("remote abort stops the turn instead of submitting anything"): the bridge answers `abort` with
// the session's own abort, which is why this file does not assert it again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');

test('the control sends the abort frame the bridge already answers', () => {
  assert.match(page, /function stopTurn\(\)/, 'the handler exists');
  assert.match(page, /companion\.send\(id, \{ type: 'abort' \}\)/, 'and sends `abort`, the type in src/bridge.ts');
});

test('it is offered only while a turn runs, and never to a spectator', () => {
  // `active` is the only state where stopping means something; `readOnly` is where the transport
  // refuses every command but the ask answers, so a control there would promise a silent no-op.
  assert.match(page, /const canStop = \$derived\(session\?\.status === 'active' && !readOnly\)/, 'the gate');
  assert.match(page, /\{#if canStop\}/, 'and the control follows it');
  assert.match(page, /if \(!canStop\) return;/, 'the handler refuses outside the gate too');
});

test('Esc stops the turn only after the slash picker had its chance', () => {
  // Closing a suggestion list must never abort the agent's work, so order is the assertion.
  const slash = page.indexOf("if (event.key === 'Escape') { event.preventDefault(); slashDismissed = true; return; }");
  const stop = page.indexOf("if (event.key === 'Escape' && !event.isComposing && canStop)");
  assert.ok(slash > 0, 'the picker still handles Esc');
  assert.ok(stop > slash, 'and the stop branch comes after it');
});

test('both languages name it, and the hint says what it does', () => {
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal(i18n.match(/'session\.detail\.stop'/g)?.length, 2, 'label in en and es');
  assert.equal(i18n.match(/'session\.detail\.stop\.hint'/g)?.length, 2, 'hint in en and es');
});

// The authorization code a federation WRITE needs from a paired device (feature remote-auth-code).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-auth-code.test.ts
//
// The server asks for a code on the three federation writes made from a paired device
// (`invite`, `accept`, `remove`) and never on the operator's own machine. So the field belongs to
// the remote surface only: rendered, and sent, behind `companion.remote`.
//
// The refusal is already the daemon's sentence, shown verbatim by `errorMessage(cause)`: a 401 with
// no code says one is required, a 401 with a spent one says so, and a 429 says it saw too many. So
// nothing here blocks an empty box: the button submits, and the server answers.
//
// Structural, and said out loud: a `.svelte` component cannot be mounted under `node --test`, so
// these assertions read the sources. Each one names a link in the chain -- the field, the gate, and
// the body that carries it -- because a control that exists proves nothing about what leaves the
// browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const peerForm = readFileSync(new URL('../src/lib/FederationPeerForm.svelte', import.meta.url), 'utf8');
const inviteSheet = readFileSync(new URL('../src/lib/FederationInvite.svelte', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/routes/federation/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

/**
 * The body of one `{#if …}` block, read from the source.
 *
 * These blocks hold no nested condition, so the first `{/if}` closes the one that was opened. The
 * assertion that the gate exists at all is what keeps a deleted field from passing as "not shown
 * locally": an absent gate would make every `inside` check below fail on an empty slice.
 */
function blockOpenedBy(source: string, gate: string): string {
  const start = source.indexOf(gate);
  assert.ok(start >= 0, `the gate \`${gate}\` exists at all`);
  const end = source.indexOf('{/if}', start);
  assert.ok(end > start, `the gate \`${gate}\` is closed`);
  return source.slice(start + gate.length, end);
}

// --- the enrolment form (operation: invite) ------------------------------------------------

test('the enrolment form has a code box the operator types from the other screen', () => {
  assert.match(peerForm, /let code = \$state\(''\)/, 'the box has state of its own');
  assert.match(peerForm, /id="federation-peer-code"/, 'and an input');
  assert.match(peerForm, /bind:value=\{code\}/, 'wired to that state');
  // A code typed by hand from a screen on the other machine is never autofilled, and it is not
  // prose: the browser must not capitalise or spellcheck it.
  const box = peerForm.slice(peerForm.indexOf('id="federation-peer-code"'), peerForm.indexOf('id="federation-peer-code"') + 400);
  assert.match(box, /autocomplete="off"/, 'no autofill');
  assert.match(box, /spellcheck="false"/, 'and no spellcheck, which would underline a code');
});

test('the enrolment form renders the box only on the remote console', () => {
  // The local console is the operator's own machine, and the daemon never asks it for a code. One
  // gate, and the box inside it -- a second unconditional copy would appear on both.
  assert.equal(peerForm.match(/\{#if companion\.remote\}/g)?.length, 1, 'exactly one gate');
  assert.match(blockOpenedBy(peerForm, '{#if companion.remote}'), /id="federation-peer-code"/, 'the box lives inside it');
});

test('the enrolment form sends the code in the body, and only from the remote console', () => {
  const assignments = peerForm.match(/^.*\bbody\.code\b.*$/gm) ?? [];
  assert.equal(assignments.length, 1, 'one place builds the code field');
  assert.match(assignments[0], /if \(companion\.remote && /, 'and the body never carries it locally');
});

test('an empty box sends nothing, so the daemon’s own 401 is the sentence shown', () => {
  // The refusal already names the remedy («create one on the computer and type it here»). A
  // client-side block would replace that sentence with wording this form never shows.
  assert.match(peerForm, /code\.trim\(\) !== ''/, 'emptiness is decided before the field is sent');
  assert.doesNotMatch(peerForm, /code === ''\) return/, 'and nothing refuses the submit for it');
  // The existing POST is what carries it: no second request, no header-only path.
  assert.match(peerForm, /'\/api\/federation\/peers'/, 'the same write as before');
  assert.match(peerForm, /body: JSON\.stringify\(body\)/, 'the body is what is sent');
});

test('the code is cleared like every other value, so it cannot leak into the next write', () => {
  const reset = peerForm.slice(peerForm.indexOf('function reset()'), peerForm.indexOf('async function submit()'));
  assert.ok(reset.length > 100, 'the reset body was located');
  assert.match(reset, /code = ''/, 'cleared on success');
});

// --- accepting an invitation (operation: accept) -------------------------------------------

test('accepting an invitation has a code box, and it is remote-only', () => {
  assert.match(inviteSheet, /let acceptCode = \$state\(''\)/, 'the box has state of its own');
  assert.match(inviteSheet, /id="federation-invite-code"/, 'and an input');
  assert.match(inviteSheet, /bind:value=\{acceptCode\}/, 'wired to that state');
  assert.equal(inviteSheet.match(/\{#if companion\.remote\}/g)?.length, 1, 'exactly one gate');
  assert.match(blockOpenedBy(inviteSheet, '{#if companion.remote}'), /id="federation-invite-code"/, 'the box lives inside it');
});

test('the acceptance sends the code in the same payload as the invitation', () => {
  const assignments = inviteSheet.match(/^.*\bpayload\.code\b.*$/gm) ?? [];
  assert.equal(assignments.length, 1, 'one place builds the code field');
  assert.match(assignments[0], /if \(companion\.remote && /, 'and the payload never carries it locally');
  assert.match(inviteSheet, /body: JSON\.stringify\(payload\)/, 'one request, one body');
});

test('the accept box is emptied with the rest, so the next invitation starts clean', () => {
  const reset = inviteSheet.slice(inviteSheet.indexOf('if (open === true) return;'));
  assert.ok(reset.length > 50, 'the reset effect was located');
  assert.match(reset.slice(0, reset.indexOf('}') + 1), /acceptCode = ''/, 'cleared whenever the sheet is not open');
});

// --- removing a peer (operation: remove) ----------------------------------------------------

test('the removal confirmation asks for a code when this console is the remote one', () => {
  assert.match(page, /\{#if companion\.remote\}/, 'there is a gate');
  const block = blockOpenedBy(page, '{#if companion.remote}');
  assert.match(block, /bind:value=\{removalCodes\[peer\.fingerprint\]\}/, 'a box, per row, in the confirmation that already exists');
  assert.match(block, /t\('federation\.code\.label'\)/, 'labelled');
  // It has to sit inside the confirmation: a code box elsewhere would authorize the wrong thing.
  const confirmOpen = page.indexOf('{#if confirmingRemoval}');
  assert.ok(confirmOpen > 0 && confirmOpen < page.indexOf('{#if companion.remote}'), 'the box is inside the confirmation block');
});

test('the DELETE carries the code in its body, and only from the remote console', () => {
  const remove = page.slice(page.indexOf('async function remove(peer: Peer)'), page.indexOf('async function remove(peer: Peer)') + 2000);
  assert.match(remove, /method: 'DELETE'/, 'still a DELETE');
  assert.match(remove, /if \(companion\.remote && code !== ''\)/, 'guarded on the remote console and on emptiness');
  assert.match(remove, /JSON\.stringify\(\{ code \}\)/, 'and the code is the body');
  assert.match(remove, /init\.body = /, 'attached to the request that already exists');
  assert.doesNotMatch(remove, /x-federation-code/i, 'the body is the channel this console uses, not the header');
});

test('a removal that cannot be finished forgets the code it was given', () => {
  // Success, refusal, either: the confirmation is answered, and a spent code left in memory would
  // be offered to the next row.
  const remove = page.slice(page.indexOf('async function remove(peer: Peer)'), page.indexOf('async function remove(peer: Peer)') + 2000);
  assert.match(remove, /delete removalCodes\[fingerprint\]/, 'cleared in the finally');
  assert.match(page, /delete removalCodes\[fingerprint\]/, 'and when the confirmation is dismissed');
});

// --- the generator belongs to the console that issues codes --------------------------------

test('the code generator is hidden on the remote console, where the route does not exist', () => {
  // `/api/federation/authorize` is not registered on a paired device: the button would open a
  // dialog whose only possible answer is a 404, and it would read as "issue the code here" on the
  // one machine that cannot.
  assert.equal(page.match(/class="btn-bento authorize-code"/g)?.length, 1, 'one trigger');
  assert.equal(page.match(/<FederationAuthorize/g)?.length, 1, 'one mount');
  const hidden = page.match(/\{#if !companion\.remote\}[\s\S]*?\{\/if\}/g) ?? [];
  assert.equal(hidden.length, 2, 'the trigger and the mount are each behind the gate');
  const gated = hidden.join('\n');
  assert.match(gated, /class="btn-bento authorize-code"/, 'the trigger is inside');
  assert.match(gated, /<FederationAuthorize bind:open=\{authorizeOpen\} \/>/, 'and so is the dialog');
});

// --- the words ----------------------------------------------------------------------------

test('both languages have the label and the hint, and the Spanish says «nodo»', () => {
  assert.equal(i18n.match(/'federation\.code\.label'/g)?.length, 2, 'label in en and es');
  assert.equal(i18n.match(/'federation\.code\.hint'/g)?.length, 2, 'hint in en and es');
  // The es catalogue says «nodo» where the en catalogue says «peer»; a hint that reverts to the
  // English word in Spanish is the drift that has already happened once in this file.
  const esHint = i18n.match(/'federation\.code\.hint': '([^']*)',?\s*$/gm)?.at(-1) ?? '';
  assert.match(esHint, /nodo/, 'the Spanish hint uses «nodo»');
  assert.doesNotMatch(esHint, /peer/i, 'and not the English word');
});

test('the three screens render those keys, so the catalog cannot lose them unnoticed', () => {
  for (const source of [peerForm, inviteSheet, page]) {
    assert.match(source, /t\('federation\.code\.label'\)/, 'the label is rendered');
    assert.match(source, /t\('federation\.code\.hint'\)/, 'and the hint');
  }
});

// --- an authorization-code 401 must not unpair the device -----------------------------------
//
// CODY measured it: the daemon answers 401 BOTH when the device credential is refused (before the
// handler: `Invalid device token.` / `Missing device credential.` / `Invalid authorization header.`)
// and when a handler refuses for its own reason — a missing or spent authorization code is a 401
// too. `companion.request` used to call `forget()` on any 401, so the first typo emptied the
// token and marked the device revoked. Only the credential sentences may cost the pairing.

test('an authorization-code 401 does not unpair the device; a credential 401 does', async () => {
  const { ApiError, isCredentialRefusal } = await import('../src/lib/workspace-connection.ts');
  const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');

  // The two 401s of the authorization code: the handler refused after the token was accepted.
  assert.equal(isCredentialRefusal(new ApiError(401, 'A federation authorization code is required for this operation. Create one on the computer and type it here.')), false);
  assert.equal(isCredentialRefusal(new ApiError(401, 'That authorization code is not valid for this operation (invite), or has already been used. Create one on the computer.')), false);

  // The three credential sentences the daemon sends before the handler runs.
  assert.equal(isCredentialRefusal(new ApiError(401, 'Invalid device token.')), true);
  assert.equal(isCredentialRefusal(new ApiError(401, 'Missing device credential.')), true);
  assert.equal(isCredentialRefusal(new ApiError(401, 'Invalid authorization header.')), true);

  // Not another status with the same text, and not a non-ApiError.
  assert.equal(isCredentialRefusal(new ApiError(403, 'Invalid device token.')), false);
  assert.equal(isCredentialRefusal(new Error('Invalid device token.')), false);

  assert.match(companion, /if \(isCredentialRefusal\(error\) && this\.remote && this\.token === token && path !== '\/api\/pairing\/claim'\) this\.forget\(\);/);
  assert.doesNotMatch(companion, /error\.status === 401 && this\.remote && this\.token === token/);
});

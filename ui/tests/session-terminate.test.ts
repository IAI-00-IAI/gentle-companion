// Stopping a session the daemon manages itself (feature session-terminate-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/session-terminate.test.ts
//
// The wire shape and the outcome table are pure functions and are called; the rendering rules
// (the control is gated on the snapshot flag, it asks first, it posts to the terminate route) are
// properties of the template and are asserted by reading the source.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { terminateAnswerState, terminateErrorState, terminatePath } from '../src/lib/terminate.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the terminate call is POST to the session terminate path', () => {
  assert.equal(terminatePath('abc-123'), '/api/sessions/abc-123/terminate');
  assert.equal(terminatePath('a/b c'), '/api/sessions/a%2Fb%20c/terminate');
});

test('every documented terminate outcome maps to one UI state', () => {
  const cases: [string, string, string][] = [
    ['terminated', 'settled', 'session.terminate.state.terminated'],
    ['not_managed', 'notice', 'session.terminate.state.not_managed'],
    ['not_found', 'error', 'session.terminate.state.not_found'],
    ['headless_disabled', 'error', 'session.terminate.state.headless_disabled'],
    ['terminate_failed', 'error', 'session.terminate.state.terminate_failed'],
  ];
  for (const [outcome, phase, key] of cases) {
    const state = terminateAnswerState({ outcome });
    assert.equal(state.phase, phase, `${outcome} must be ${phase}`);
    assert.equal(state.messageKey, key, `${outcome} must draw ${key}`);
  }
  const unknown = terminateAnswerState({ outcome: 'something_new' });
  assert.equal(unknown.phase, 'error', 'an unknown outcome is a refusal, never success');
  assert.equal(unknown.messageKey, 'session.terminate.state.failed');
  assert.equal(terminateAnswerState(undefined).phase, 'error');
});

test('the daemon sentence and pid survive a refusal read from the transport', () => {
  const answer = terminateAnswerState({ outcome: 'terminated', pid: 4242, message: 'done' });
  assert.equal(answer.pid, 4242);
  assert.equal(answer.detail, 'done');
  const thrown = new ApiError(502, 'The session process did not stop.', { outcome: 'terminate_failed', message: 'The session process did not stop.' });
  const state = terminateErrorState(thrown);
  assert.equal(state.phase, 'error');
  assert.equal(state.detail, 'The session process did not stop.');
  const plain = terminateErrorState(new ApiError(409, 'plain text refusal', null));
  assert.equal(plain.detail, 'plain text refusal', 'a text refusal keeps its sentence');
  assert.equal(terminateErrorState(new Error('boom')).phase, 'error');
});

test('the page posts to the terminate route only from the managed control, after asking', () => {
  assert.match(page, /terminatePath\(id\)/, 'the page calls the terminate route');
  assert.match(page, /method: 'POST'/, 'terminate is a POST');
  assert.match(page, /body: JSON\.stringify\(\{\}\)/, 'the body is an empty object');
  assert.match(page, /session\.managed === true/, 'the control stays gated on the snapshot flag');
  assert.match(page, /terminateConfirm/, 'it asks before stopping the process');
  assert.match(page, /runTerminate\(\)/, 'the confirmation runs the call');
  // The old disabled control and its "action does not exist yet" line are gone.
  assert.doesNotMatch(page, /managed\.end\.unavailable/, 'the unavailable note is gone');
  assert.doesNotMatch(page, /<button[^>]*managed\.end\.aria[^>]*disabled/, 'the terminate button is enabled now');
});

test('the terminate keys exist in both catalogues and read as sentences', () => {
  const keys = ['session.terminate.confirm', 'session.terminate.state.terminated', 'session.terminate.state.not_managed', 'session.terminate.state.not_found', 'session.terminate.state.headless_disabled', 'session.terminate.state.terminate_failed', 'session.terminate.state.failed'];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  assert.doesNotMatch(i18n, /managed\.end\.unavailable/, 'the retired key is gone from both catalogues');
  setLang('en');
});

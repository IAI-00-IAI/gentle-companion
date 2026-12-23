// Handing a daemon-managed session back to the local TUI (feature session-handoff-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/session-handoff.test.ts
//
// The wire shape and the outcome table are pure functions and are called; the rendering rules
// (local console only, gated on the snapshot flag, asks first, posts to the handoff route, keeps
// the command on screen after `managed` clears) are properties of the template and are asserted by
// reading the source.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { handoffAnswerState, handoffErrorState, handoffPath } from '../src/lib/handoff.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the handoff call is POST to the session handoff path', () => {
  assert.equal(handoffPath('abc-123'), '/api/sessions/abc-123/handoff');
  assert.equal(handoffPath('a/b c'), '/api/sessions/a%2Fb%20c/handoff');
});

test('every documented handoff outcome maps to one UI state', () => {
  const cases: [string, string, string][] = [
    ['handed_off', 'handed', 'session.handoff.state.handed_off'],
    ['not_managed', 'notice', 'session.handoff.state.not_managed'],
    ['process_alive', 'notice', 'session.handoff.state.process_alive'],
    ['not_found', 'error', 'session.handoff.state.not_found'],
    ['no_session_file', 'error', 'session.handoff.state.no_session_file'],
    ['terminate_failed', 'error', 'session.handoff.state.terminate_failed'],
    ['bad_request', 'error', 'session.handoff.state.bad_request'],
    ['device_not_allowed', 'error', 'session.handoff.state.device_not_allowed'],
  ];
  for (const [outcome, phase, key] of cases) {
    const state = handoffAnswerState({ outcome, command: 'gentle-shell --session /tmp/x.jsonl', cwd: '/tmp' });
    assert.equal(state.phase, phase, `${outcome} must be ${phase}`);
    assert.equal(state.messageKey, key, `${outcome} must draw ${key}`);
  }
  const unknown = handoffAnswerState({ outcome: 'something_new' });
  assert.equal(unknown.phase, 'error', 'an unknown outcome is a refusal, never success');
  assert.equal(unknown.messageKey, 'session.handoff.state.failed');
  assert.equal(handoffAnswerState(undefined).phase, 'error');
});

test('handed_off carries the command and the directory, and without a command it is a refusal', () => {
  const answer = handoffAnswerState({
    outcome: 'handed_off',
    command: 'gentle-shell --session /home/r/.pi/sessions/abc.jsonl',
    cwd: '/home/r/project',
    name: 'La sesión'
  });
  assert.equal(answer.phase, 'handed');
  assert.equal(answer.command, 'gentle-shell --session /home/r/.pi/sessions/abc.jsonl');
  assert.equal(answer.cwd, '/home/r/project');
  const empty = handoffAnswerState({ outcome: 'handed_off', command: '   ', cwd: '/tmp' });
  assert.equal(empty.phase, 'error', 'a handoff with nothing to paste is not a handoff');
  assert.equal(empty.messageKey, 'session.handoff.state.failed');
  assert.equal(empty.command, '');
  // Only `handed` keeps a command; a refusal never draws one.
  assert.equal(handoffAnswerState({ outcome: 'not_managed', command: 'x', cwd: '/tmp' }).command, '');
});

test('the daemon sentence and pid survive a refusal read from the transport', () => {
  const answer = handoffAnswerState({ outcome: 'process_alive', pid: 4242, message: 'Close it there.' });
  assert.equal(answer.pid, 4242);
  assert.equal(answer.detail, 'Close it there.');
  const thrown = new ApiError(409, 'Close it there.', {
    outcome: 'process_alive',
    pid: 42,
    message: 'The Pi process is still running in another terminal.'
  });
  const state = handoffErrorState(thrown);
  assert.equal(state.phase, 'notice');
  assert.equal(state.detail, 'The Pi process is still running in another terminal.');
  assert.equal(state.pid, 42);
  const forbidden = handoffErrorState(new ApiError(403, 'x', { outcome: 'device_not_allowed', message: 'local only' }));
  assert.equal(forbidden.phase, 'error');
  assert.equal(forbidden.messageKey, 'session.handoff.state.device_not_allowed');
  const plain = handoffErrorState(new ApiError(502, 'plain text refusal', null));
  assert.equal(plain.detail, 'plain text refusal', 'a text refusal keeps its sentence');
  assert.equal(handoffErrorState(new Error('boom')).phase, 'error');
});

test('the page posts to the handoff route only from the local managed control, after asking', () => {
  assert.match(page, /handoffPath\(id\)/, 'the page calls the handoff route');
  assert.match(page, /method: 'POST'/, 'handoff is a POST');
  assert.match(page, /body: JSON\.stringify\(\{\}\)/, 'the body is an empty object');
  assert.match(page, /{#if aclAvailable && session\.managed === true}/, 'local console only, and managed only');
  assert.match(page, /handoffConfirm/, 'it asks before stopping the headless process');
  assert.match(page, /runHandoff\(\)/, 'the confirmation runs the call');
  assert.match(page, /navigator\.clipboard\.writeText\(command\)/, 'the command has a copy button');
  assert.match(page, /handoffState\.command/, 'the command is drawn');
  assert.match(page, /handoffState\.cwd/, 'the directory is drawn');
  assert.match(page, /\{\/if\}\s*\{#if handoffState\}/, 'the result stays on screen after `managed` clears');
});

test('the handoff keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'session.handoff.action',
    'session.handoff.aria',
    'session.handoff.confirm',
    'session.handoff.confirm.action',
    'session.handoff.confirm.cancel',
    'session.handoff.handed.instructions',
    'session.handoff.handed.command',
    'session.handoff.handed.cwd',
    'session.handoff.copy',
    'session.handoff.copied',
    'session.handoff.state.handed_off',
    'session.handoff.state.not_managed',
    'session.handoff.state.process_alive',
    'session.handoff.state.not_found',
    'session.handoff.state.no_session_file',
    'session.handoff.state.terminate_failed',
    'session.handoff.state.bad_request',
    'session.handoff.state.device_not_allowed',
    'session.handoff.state.failed',
  ];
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
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Desmarcá|Probá|Volvé|Pegá|Cerrá|Abrí)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

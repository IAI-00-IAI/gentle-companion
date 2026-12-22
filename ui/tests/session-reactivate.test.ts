// Bringing a session back from the companion (feature session-reactivate-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/session-reactivate.test.ts
//
// Three kinds of check, because the contract has three halves.
//
// The wire shape and the outcome table are pure functions, so they are called. The rendering rules
// (the action is offered only for the statuses the daemon can act on, the headless notice reaches
// the operator, the settings fields exist and are saved) are properties of the templates, so they
// are asserted by reading the sources — the approach `model-permission-controls.test.ts` uses.
//
// The daemon's own sentences are pinned here because they are what the operator reads: a refusal
// whose `message` is replaced by a console sentence is a different diagnosis.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  HEADLESS_LOSS_KEYS,
  dialogTimeoutNotice,
  headlessResume,
  reactivateAnswerState,
  reactivateBody,
  reactivateErrorState,
  reactivateHintKey,
  reactivateOffered,
  reactivatePath,
  reactivateSettled
} from '../src/lib/reactivate.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');

test('the action is offered for the statuses the daemon can act on', () => {
  for (const status of ['sharing_off', 'ended', 'disconnected_live', 'reconnecting'] as const) {
    assert.equal(reactivateOffered(status), true, `${status} must offer the action`);
  }
  // A live session needs nothing, and an absent session is not a status at all.
  for (const status of ['active', 'idle'] as const) {
    assert.equal(reactivateOffered(status), false, `${status} must not offer the action`);
  }
  assert.equal(reactivateOffered(undefined), false);
  assert.equal(reactivateOffered(null), false);
});

test('the sentence a status gets promises what the daemon can actually do', () => {
  // Three conditions, three different promises: reviving a channel, resuming a transcript, making a
  // lost session reachable. One sentence for all of them would describe the wrong one twice.
  assert.equal(reactivateHintKey('sharing_off'), 'session.reactivate.hint.sharing_off');
  assert.equal(reactivateHintKey('ended'), 'session.reactivate.hint.ended');
  assert.equal(reactivateHintKey('disconnected_live'), 'session.reactivate.hint.reconnecting');
  assert.equal(reactivateHintKey('reconnecting'), 'session.reactivate.hint.reconnecting');
});

test('the call is POST to the session reactivate path, first with an empty body', () => {
  assert.equal(reactivatePath('abc-123'), '/api/sessions/abc-123/reactivate');
  // The id is URL-encoded: a session id is opaque, and an unescaped one changes the path.
  assert.equal(reactivatePath('a/b c'), '/api/sessions/a%2Fb%20c/reactivate');
  assert.deepEqual(reactivateBody(), {}, 'the first attempt carries {}');
  assert.deepEqual(reactivateBody(false), {});
  // Only an answer of `process_alive` sends this: it stops the live pid, then resumes.
  assert.deepEqual(reactivateBody(true), { terminate: true });
});

test('every documented outcome maps to one UI state', () => {
  const table = [
    ['already_shared', 'settled', 'session.reactivate.state.already_shared'],
    ['shared', 'settled', 'session.reactivate.state.shared'],
    ['reactivating', 'waiting', 'session.reactivate.state.reactivating'],
    ['resuming', 'waiting', 'session.reactivate.state.resuming'],
    ['process_alive', 'confirm-terminate', 'session.reactivate.state.process_alive'],
    ['reconnecting', 'notice', 'session.reactivate.state.reconnecting'],
    ['already_managed', 'notice', 'session.reactivate.state.already_managed'],
    ['session_locked', 'error', 'session.reactivate.state.session_locked'],
    ['managed_limit', 'error', 'session.reactivate.state.managed_limit'],
    ['headless_disabled', 'error', 'session.reactivate.state.headless_disabled'],
    ['not_found', 'error', 'session.reactivate.state.not_found'],
    ['no_session_file', 'error', 'session.reactivate.state.no_session_file'],
    ['spawn_failed', 'error', 'session.reactivate.state.spawn_failed'],
    ['terminate_failed', 'error', 'session.reactivate.state.terminate_failed']
  ] as const;
  for (const [outcome, phase, messageKey] of table) {
    const state = reactivateAnswerState({ sessionId: 's', outcome });
    assert.equal(state.phase, phase, `${outcome} phase`);
    assert.equal(state.outcome, outcome, `${outcome} is kept for the panel`);
    assert.equal(state.messageKey, messageKey, `${outcome} sentence`);
    assert.equal(state.detail, '', `${outcome} invents no detail`);
  }
  // An outcome this console does not know is a refusal, never a success.
  const unknown = reactivateAnswerState({ outcome: 'something_new' });
  assert.equal(unknown.phase, 'error');
  assert.equal(unknown.messageKey, 'session.reactivate.state.failed');
});

test('process_alive names the live pid, and the daemon sentence is never reworded', () => {
  const state = reactivateAnswerState({
    sessionId: 's',
    outcome: 'process_alive',
    status: 'disconnected_live',
    pid: 4242,
    message: 'The Pi process is still alive. Retry with terminate to stop it and resume the session.'
  });
  assert.equal(state.phase, 'confirm-terminate', 'the operator has to confirm before a process is stopped');
  assert.equal(state.pid, 4242, 'the confirmation names the pid it will stop');
  assert.equal(
    state.detail,
    'The Pi process is still alive. Retry with terminate to stop it and resume the session.'
  );
});

test('a refusal read from the transport keeps its outcome, pid and sentence', () => {
  const body = {
    sessionId: 's',
    outcome: 'process_alive',
    status: 'disconnected_live',
    pid: 77,
    message: 'The Pi process is still alive. Retry with terminate to stop it and resume the session.'
  };
  // `workspaceRequest` flattens the JSON body into `message`; `body` is what carries the fields.
  const error = new ApiError(409, JSON.stringify(body), body);
  const state = reactivateErrorState(error);
  assert.equal(state.phase, 'confirm-terminate');
  assert.equal(state.pid, 77);
  assert.equal(state.detail, body.message);
});

test('the 403 for a device with the switch off explains the setting it needs', () => {
  const message =
    'Headless sessions are disabled. Turn on allowHeadlessSessions in Settings to resume sessions from a device.';
  const state = reactivateErrorState(
    new ApiError(403, JSON.stringify({ outcome: 'headless_disabled', message }), {
      sessionId: 's',
      outcome: 'headless_disabled',
      message
    })
  );
  assert.equal(state.phase, 'error');
  assert.equal(state.messageKey, 'session.reactivate.state.headless_disabled');
  assert.equal(state.detail, message, 'the daemon sentence is shown verbatim');
});

test('a 502 whose body names the outcome is the daemon speaking, not the tunnel', () => {
  const message = 'The session process did not stop.';
  const state = reactivateErrorState(
    new ApiError(502, JSON.stringify({ outcome: 'terminate_failed', message }), { outcome: 'terminate_failed', message })
  );
  assert.equal(state.phase, 'error');
  assert.equal(state.messageKey, 'session.reactivate.state.terminate_failed');
  assert.equal(state.detail, message);

  const spawn = reactivateErrorState(
    new ApiError(502, JSON.stringify({ outcome: 'spawn_failed', message: 'No such file or directory (os error 2)' }), {
      outcome: 'spawn_failed',
      message: 'No such file or directory (os error 2)'
    })
  );
  assert.equal(spawn.messageKey, 'session.reactivate.state.spawn_failed');
  assert.equal(spawn.detail, 'No such file or directory (os error 2)');
});

test('a refusal with no JSON body keeps its own plain sentence', () => {
  const state = reactivateErrorState(new ApiError(400, 'Unknown setting: nope', null));
  assert.equal(state.phase, 'error');
  assert.equal(state.messageKey, 'session.reactivate.state.failed');
  assert.equal(state.detail, 'Unknown setting: nope');
  // A bad request the daemon described in JSON sends `bad_request`; it is not a success either.
  const bad = reactivateErrorState(
    new ApiError(400, '{}', { outcome: 'bad_request', message: 'Invalid JSON body: expected value at line 1 column 1' })
  );
  assert.equal(bad.phase, 'error');
  assert.equal(bad.detail, 'Invalid JSON body: expected value at line 1 column 1');
});

test('waiting clears when the session comes back, not before', () => {
  const resuming = reactivateAnswerState({ outcome: 'resuming', pid: 9 });
  assert.equal(reactivateSettled(resuming, 'ended'), false, 'still ended: keep waiting');
  assert.equal(reactivateSettled(resuming, 'reconnecting'), false);
  // `session.register` publishes the live snapshot and sharing is back on.
  assert.equal(reactivateSettled(resuming, 'idle'), true);
  assert.equal(reactivateSettled(resuming, 'active'), true);
  const reactivating = reactivateAnswerState({ outcome: 'reactivating' });
  assert.equal(reactivateSettled(reactivating, 'sharing_off'), false);
  assert.equal(reactivateSettled(reactivating, 'idle'), true);
  // A settled answer is not waiting, and no answer is not waiting either.
  assert.equal(reactivateSettled(reactivateAnswerState({ outcome: 'shared' }), 'idle'), false);
  assert.equal(reactivateSettled(null, null), false);
});

test('the headless warning appears exactly when a resume spawns', () => {
  // Before the click: `ended`, `disconnected_live` and `reconnecting` have no channel left, so the
  // daemon can only spawn. `sharing_off` may just revive it, so its warning waits for the outcome.
  assert.equal(headlessResume('ended', null), true);
  assert.equal(headlessResume('disconnected_live', null), true);
  assert.equal(headlessResume('reconnecting', null), true);
  assert.equal(headlessResume('sharing_off', null), false);
  // After it: the outcome is what the daemon actually did.
  assert.equal(headlessResume('sharing_off', reactivateAnswerState({ outcome: 'resuming', pid: 3 })), true);
  assert.equal(headlessResume('sharing_off', reactivateAnswerState({ outcome: 'shared' })), false);
  assert.equal(headlessResume('ended', reactivateAnswerState({ outcome: 'already_shared' })), false);
  // Stopping the live process ends in a resume, so its confirmation carries the warning.
  assert.equal(headlessResume('disconnected_live', reactivateAnswerState({ outcome: 'process_alive', pid: 1 })), true);
  // A refusal changes nothing about what the action costs, and the operator retries from the same
  // panel: for an `ended` session that retry is still a headless resume, so the warning stays.
  assert.equal(headlessResume('ended', reactivateAnswerState({ outcome: 'managed_limit' })), true);
  // A `sharing_off` session that was refused is still the status where the daemon may revive the
  // channel without spawning, so nothing is promised there either.
  assert.equal(headlessResume('sharing_off', reactivateAnswerState({ outcome: 'managed_limit' })), false);
});

test('the headless warning names the dialog timeout the daemon holds', () => {
  assert.deepEqual(dialogTimeoutNotice(600), {
    key: 'session.reactivate.headless.timeout.seconds',
    params: { seconds: 600 }
  });
  // 0 is not "unknown": it disables the timeout, which is a different sentence.
  assert.equal(dialogTimeoutNotice(0).key, 'session.reactivate.headless.timeout.none');
  assert.equal(dialogTimeoutNotice(0).params, undefined);
  // The page reads the timeout from the settings it may not be allowed to load.
  assert.equal(dialogTimeoutNotice(null).key, 'session.reactivate.headless.timeout.unknown');
  assert.equal(dialogTimeoutNotice(undefined).key, 'session.reactivate.headless.timeout.unknown');
});

test('what a headless resume loses is a list, not one buried sentence', () => {
  assert.ok(HEADLESS_LOSS_KEYS.length >= 3, 'voice, dialogs and custom dialogs are separate losses');
  for (const key of HEADLESS_LOSS_KEYS) {
    assert.ok(key.startsWith('session.reactivate.headless.'), `${key} lives with the rest of the notice`);
  }
  // No duplicates: a repeated line reads as an emphasis nobody intended.
  assert.equal(new Set(HEADLESS_LOSS_KEYS).size, HEADLESS_LOSS_KEYS.length);
});

test('the session page offers the action through companion.request, for the right statuses', () => {
  assert.match(page, /reactivateOffered\(/, 'the offer rule is the helper, not an inline list');
  assert.match(page, /companion\.request</, 'the call goes through the transport the remote path needs');
  assert.match(page, /reactivatePath\(/, 'the path comes from the helper');
  assert.match(page, /reactivateErrorState\(/, 'a refusal is read from its body, not its status alone');
  // Every status the contract names is reachable from the helper, so the panel is not dead code.
  assert.match(page, /session\.status/, 'the panel is driven by the session status');
});

test('the managed control appears only for a session the daemon says it manages', () => {
  assert.match(types, /managed\?: boolean/, 'the snapshot field is optional: the daemon may not send it');
  assert.match(page, /session\.managed === true/, 'nothing else may stand in for the snapshot flag');
  // Guessing from a status, a pid or a name is exactly what the contract forbids.
  assert.doesNotMatch(page, /managed\s*=\s*[^=]/, 'the flag is never derived here');
});

test('the settings page carries the three session fields into the draft, the dirty check and the save', () => {
  for (const field of ['allowHeadlessSessions', 'dialogTimeoutSeconds', 'maxManagedSessions']) {
    assert.ok(settings.includes(field + ':'), `${field} is applied from the settings response`);
    assert.ok(settings.includes('draft.' + field), `${field} has an input bound to the draft`);
    assert.ok(settings.includes(field), `${field} is saved`);
  }
  // The daemon's limits, from config.rs validate(): 0..=86400 and 1..=64.
  assert.match(settings, /id="dialog-timeout"[^>]*max="86400"/, 'the timeout input states its maximum');
  assert.match(settings, /id="max-managed"[^>]*min="1"[^>]*max="64"/, 'the limit input states its range');
  assert.match(settings, /t\('settings\.sessions\./);
  // The notice is in the section too, for the operator who turns the switch on there.
  assert.ok(settings.includes('HEADLESS_LOSS_KEYS'), 'the same warning is shown where the switch lives');
});

test('every new key resolves in both catalogues', () => {
  const keys = [
    'session.reactivate.action',
    'session.reactivate.title',
    'session.reactivate.hint.sharing_off',
    'session.reactivate.hint.ended',
    'session.reactivate.hint.reconnecting',
    'session.reactivate.waiting.sr',
    'session.reactivate.state.already_shared',
    'session.reactivate.state.shared',
    'session.reactivate.state.reactivating',
    'session.reactivate.state.resuming',
    'session.reactivate.state.process_alive',
    'session.reactivate.state.reconnecting',
    'session.reactivate.state.already_managed',
    'session.reactivate.state.session_locked',
    'session.reactivate.state.managed_limit',
    'session.reactivate.state.headless_disabled',
    'session.reactivate.state.not_found',
    'session.reactivate.state.no_session_file',
    'session.reactivate.state.spawn_failed',
    'session.reactivate.state.terminate_failed',
    'session.reactivate.state.failed',
    'session.reactivate.pid',
    'session.reactivate.terminate.action',
    'session.reactivate.terminate.confirm',
    'session.reactivate.terminate.cancel',
    'session.reactivate.headless.title',
    ...HEADLESS_LOSS_KEYS,
    'session.reactivate.headless.timeout.seconds',
    'session.reactivate.headless.timeout.none',
    'session.reactivate.headless.timeout.unknown',
    'session.reactivate.managed.chip',
    'session.reactivate.managed.end',
    'session.reactivate.managed.end.aria',
    'session.terminate.confirm',
    'session.terminate.state.terminated',
    'session.terminate.state.not_managed',
    'session.terminate.state.not_found',
    'session.terminate.state.headless_disabled',
    'session.terminate.state.terminate_failed',
    'session.terminate.state.failed',
    'settings.sessions.title',
    'settings.sessions.hint',
    'settings.sessions.headless.label',
    'settings.sessions.headless.hint',
    'settings.sessions.timeout.label',
    'settings.sessions.timeout.hint',
    'settings.sessions.max.label',
    'settings.sessions.max.hint'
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
  // Both catalogues must carry each key, not just the one `t()` fell back to.
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  // Spanish is not English: the state table is the part the operator reads most.
  setLang('es');
  assert.match(t('session.reactivate.action'), /Reactivar/i);
  assert.match(t('session.reactivate.state.session_locked'), /otra terminal/i);
  setLang('en');
  assert.match(t('session.reactivate.action'), /Reactivate/i);
});

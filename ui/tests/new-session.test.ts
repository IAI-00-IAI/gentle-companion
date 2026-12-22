// Starting a new shared session from the companion (feature session-new-ui, part 2).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/new-session.test.ts
//
// Two halves, because the contract has two. The wire shape and the outcome table are pure
// functions, so they are called. The dialog's rendering rules (the cwd picker follows the session
// roots, the headless warning reaches the operator, every documented outcome has a sentence) live
// in the template, so they are asserted by reading the sources — the approach
// `session-reactivate.test.ts` uses.
//
// The daemon's own sentences are pinned here because they are what the operator reads: a refusal
// whose `message` is replaced by a console sentence is a different diagnosis.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createSessionAnswerState,
  createSessionBody,
  createSessionErrorState,
  createSessionPath,
  createdSessionVisible,
  cwdPickerMode,
  modelSuggestions,
  sessionRootOptions
} from '../src/lib/new-session.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the call is POST to /api/sessions with only the fields that were filled in', () => {
  assert.equal(createSessionPath(), '/api/sessions');
  // cwd is the one required field; the three others are optional in the daemon's body.
  assert.deepEqual(createSessionBody({ cwd: '  /home/me/project  ' }), { cwd: '/home/me/project' });
  assert.deepEqual(
    createSessionBody({ cwd: '/srv/app', name: ' Fix the parser ', model: 'anthropic/claude', prompt: '  go  ' }),
    { cwd: '/srv/app', name: 'Fix the parser', model: 'anthropic/claude', prompt: 'go' }
  );
  // An empty optional field is left out entirely: the daemon maps it to None anyway, and a body
  // that carries `name: ''` claims the operator chose a name they did not choose.
  assert.deepEqual(createSessionBody({ cwd: '/srv/app', name: '   ', model: '', prompt: '\n' }), { cwd: '/srv/app' });
});

test('the cwd picker is a select only when the daemon has roots to offer', () => {
  assert.equal(cwdPickerMode(['/srv/a', '/srv/b']), 'select');
  // Nothing known: a device cannot read /api/settings, and an older daemon sends no field.
  assert.equal(cwdPickerMode([]), 'text');
  assert.equal(cwdPickerMode(null), 'text');
  assert.equal(cwdPickerMode(undefined), 'text');
  assert.equal(cwdPickerMode('/srv/a'), 'text');
  // A list of junk is not a list of roots.
  assert.equal(cwdPickerMode(['', '   ']), 'text');
  assert.equal(cwdPickerMode([1, {}, null]), 'text');
  assert.deepEqual(sessionRootOptions([' /srv/a ', '/srv/a', '', '/srv/b']), ['/srv/a', '/srv/b']);
  assert.deepEqual(sessionRootOptions(undefined), []);
});

test('model suggestions come from the sessions this console knows, deduplicated', () => {
  const sessions = [
    { availableModels: [{ id: 'claude-sonnet', provider: 'anthropic', name: 'Sonnet' }] },
    {
      availableModels: [
        { id: 'claude-sonnet', provider: 'anthropic', name: 'Sonnet' },
        { id: 'gpt-5', provider: 'openai', name: 'GPT-5' },
        { id: 'gpt-5', provider: 'openai', name: 'GPT-5' }
      ]
    }
  ];
  assert.deepEqual(modelSuggestions(sessions as never), [
    { value: 'anthropic/claude-sonnet', label: 'Sonnet' },
    { value: 'openai/gpt-5', label: 'GPT-5' }
  ]);
  // A machine with no sessions offers nothing, which is why the field stays typeable.
  assert.deepEqual(modelSuggestions([]), []);
  assert.deepEqual(modelSuggestions(undefined), []);
  // A model with no provider keeps its bare id rather than inventing one.
  assert.deepEqual(
    modelSuggestions([{ availableModels: [{ id: 'local-model', provider: '', name: '' }] }] as never),
    [{ value: 'local-model', label: 'local-model' }]
  );
});

test('every documented outcome maps to one dialog state', () => {
  const table = [
    ['created', 'created', 'sessions.new.state.created'],
    ['bad_request', 'error', 'sessions.new.state.bad_request'],
    ['cwd_not_allowed', 'error', 'sessions.new.state.cwd_not_allowed'],
    ['managed_limit', 'error', 'sessions.new.state.managed_limit'],
    ['already_managed', 'error', 'sessions.new.state.already_managed'],
    ['session_locked', 'error', 'sessions.new.state.session_locked'],
    ['spawn_failed', 'error', 'sessions.new.state.spawn_failed'],
    ['prompt_failed', 'error', 'sessions.new.state.prompt_failed'],
    ['device_not_allowed', 'error', 'sessions.new.state.device_not_allowed'],
    ['headless_disabled', 'error', 'sessions.new.state.headless_disabled'],
    ['unauthorized', 'error', 'sessions.new.state.unauthorized']
  ] as const;
  for (const [outcome, phase, messageKey] of table) {
    const state = createSessionAnswerState({ outcome });
    assert.equal(state.phase, phase, `${outcome} phase`);
    assert.equal(state.outcome, outcome, `${outcome} is kept for the dialog`);
    assert.equal(state.messageKey, messageKey, `${outcome} sentence`);
    assert.equal(state.detail, '', `${outcome} invents no detail`);
  }
  // An outcome this console does not know is a refusal, never a created session.
  const unknown = createSessionAnswerState({ outcome: 'something_new' });
  assert.equal(unknown.phase, 'error');
  assert.equal(unknown.messageKey, 'sessions.new.state.failed');
  // No body at all is not a success either.
  assert.equal(createSessionAnswerState(null).phase, 'error');
  assert.equal(createSessionAnswerState({}).phase, 'error');
});

test('a 201 names the session, its pid and its canonical directory', () => {
  const state = createSessionAnswerState({
    sessionId: 'abc-123',
    outcome: 'created',
    pid: 4242,
    cwd: '/srv/app'
  });
  assert.equal(state.phase, 'created');
  assert.equal(state.sessionId, 'abc-123');
  assert.equal(state.pid, 4242);
  // `pid: 0` is how the daemon reports a record before the process exists; it is not a pid.
  assert.equal(createSessionAnswerState({ outcome: 'created', pid: 0 }).pid, undefined);
});

test('the managed-session refusal carries the limit the daemon refused on', () => {
  // server/src/main.rs create_session: 409 {outcome, code, limit, message}.
  const body = {
    outcome: 'managed_limit',
    code: 'managed_limit',
    limit: 4,
    message: 'The managed session limit (4) is reached.'
  };
  const answer = createSessionAnswerState(body);
  assert.equal(answer.phase, 'error');
  assert.equal(answer.limit, 4, 'the sentence can name the limit it hit');
  assert.equal(answer.detail, body.message, 'the daemon sentence is shown verbatim');
  // The same refusal read from the transport keeps outcome, limit and sentence.
  const error = createSessionErrorState(new ApiError(409, JSON.stringify(body), body));
  assert.equal(error.messageKey, 'sessions.new.state.managed_limit');
  assert.equal(error.limit, 4);
  assert.equal(error.detail, body.message);
});

test('the two 403s a device hits keep the daemon sentence that names the switch', () => {
  const device =
    'This device is not allowed to create or manage sessions.';
  const denied = createSessionErrorState(
    new ApiError(403, JSON.stringify({ outcome: 'device_not_allowed', message: device }), {
      outcome: 'device_not_allowed',
      message: device
    })
  );
  assert.equal(denied.messageKey, 'sessions.new.state.device_not_allowed');
  assert.equal(denied.detail, device);

  const headless =
    'Headless sessions are disabled. Turn on allowHeadlessSessions in Settings to manage sessions from a device.';
  const off = createSessionErrorState(
    new ApiError(403, JSON.stringify({ outcome: 'headless_disabled', message: headless }), {
      outcome: 'headless_disabled',
      message: headless
    })
  );
  assert.equal(off.messageKey, 'sessions.new.state.headless_disabled');
  assert.equal(off.detail, headless, 'the daemon sentence is shown verbatim');

  // server/src/main.rs session_cwd_allowed: 403 cwd_not_allowed with its own sentence.
  const cwd = 'No session roots are configured. Add allowed directories in Settings.';
  const outside = createSessionErrorState(
    new ApiError(403, JSON.stringify({ outcome: 'cwd_not_allowed', message: cwd }), {
      outcome: 'cwd_not_allowed',
      message: cwd
    })
  );
  assert.equal(outside.messageKey, 'sessions.new.state.cwd_not_allowed');
  assert.equal(outside.detail, cwd);
});

test('a refusal with no JSON body keeps its own plain sentence', () => {
  // `create_session`'s argument checks answer (StatusCode, message): 400 bad_request, plain text.
  const state = createSessionErrorState(
    new ApiError(400, 'Session name must be at most 120 characters without control characters.', null)
  );
  assert.equal(state.phase, 'error');
  assert.equal(state.messageKey, 'sessions.new.state.failed');
  assert.equal(state.detail, 'Session name must be at most 120 characters without control characters.');
});

test('the dialog navigates only once the session has registered', () => {
  const created = createSessionAnswerState({ sessionId: 'abc-123', outcome: 'created', pid: 9 });
  // The daemon answered 201 before the bridge registered: navigating now lands on "not found".
  assert.equal(createdSessionVisible(created, []), false);
  assert.equal(createdSessionVisible(created, [{ id: 'other' }] as never), false);
  assert.equal(createdSessionVisible(created, [{ id: 'abc-123' }] as never), true);
  // Nothing created, nothing to open.
  assert.equal(createdSessionVisible(createSessionAnswerState({ outcome: 'managed_limit' }), [{ id: 'abc-123' }] as never), false);
  assert.equal(createdSessionVisible(null, [{ id: 'abc-123' }] as never), false);
});

test('the sessions page grows a New session action and a dialog wired to the helper', () => {
  assert.match(page, /t\('sessions\.new\.action'\)/, 'the top action is labelled from the catalogue');
  assert.match(page, /openNew/, 'the action opens the dialog');
  assert.match(page, /<dialog[^>]*new-session/, 'the form is a modal dialog');
  assert.match(page, /companion\.request<CreateSessionAnswer>\(createSessionPath\(\)/, 'the call goes through the transport the remote path needs');
  assert.match(page, /createSessionBody\(\{/, 'the body comes from the helper');
  assert.match(page, /createSessionAnswerState\(/, 'a 201 is read through the outcome table');
  assert.match(page, /createSessionErrorState\(/, 'a refusal is read from its body, not its status alone');
  assert.match(page, /goto\('\/sessions\/' \+ encodeURIComponent\(id\)\)/, 'a created session is opened by id');
  assert.match(page, /createdSessionVisible\(newState, companion\.sessions\)/, 'the jump waits for registration');
  // The cwd control follows the roots this console could read.
  assert.match(page, /cwdMode === 'select'/, 'a select when there are roots');
  assert.match(page, /sessionRootOptions\(response\?\.settings\?\.sessionRoots\)/, 'the roots come from the settings');
  assert.match(page, /companion\.isAdmin/, 'a device is not asked for settings it cannot read');
  assert.match(page, /t\('sessions\.new\.cwd\.noroots'\)/, 'an empty root list is stated, not guessed');
  // The model field is a suggestion list, not a closed set.
  assert.match(page, /modelSuggestions\(companion\.sessions\)/, 'the models come from the session snapshots');
  assert.match(page, /<datalist/, 'the suggestions never block typing a model id');
});

test('the dialog carries the headless warning a new session costs', () => {
  // A new session is spawned headless by the daemon, so the same Phase-1 notice applies.
  assert.ok(page.includes('HEADLESS_LOSS_KEYS'), 'the loss list is the shared one');
  assert.ok(page.includes('dialogTimeoutNotice('), 'the timeout line follows the setting');
  assert.match(page, /t\('sessions\.new\.headless\.hint'\)/, 'the dialog says the session starts headless');
  assert.match(page, /t\(headlessTimeout\.key, headlessTimeout\.params\)/, 'the timeout sentence is interpolated, not hardcoded');
});

test('every new key resolves in both catalogues', () => {
  const keys = [
    'sessions.new.action',
    'sessions.new.title',
    'sessions.new.hint',
    'sessions.new.cwd.label',
    'sessions.new.cwd.placeholder',
    'sessions.new.cwd.hint',
    'sessions.new.cwd.noroots',
    'sessions.new.name.label',
    'sessions.new.name.placeholder',
    'sessions.new.model.label',
    'sessions.new.model.placeholder',
    'sessions.new.model.hint',
    'sessions.new.prompt.label',
    'sessions.new.prompt.placeholder',
    'sessions.new.headless.hint',
    'sessions.new.submit',
    'sessions.new.busy',
    'sessions.new.cancel',
    'sessions.new.open',
    'sessions.new.waiting',
    'sessions.new.pid',
    'sessions.new.state.created',
    'sessions.new.state.bad_request',
    'sessions.new.state.cwd_not_allowed',
    'sessions.new.state.managed_limit',
    'sessions.new.state.already_managed',
    'sessions.new.state.session_locked',
    'sessions.new.state.spawn_failed',
    'sessions.new.state.prompt_failed',
    'sessions.new.state.device_not_allowed',
    'sessions.new.state.headless_disabled',
    'sessions.new.state.unauthorized',
    'sessions.new.state.failed'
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
  // Spanish is not English.
  setLang('es');
  assert.match(t('sessions.new.action'), /Nueva sesión/i);
  assert.match(t('sessions.new.state.managed_limit'), /límite/i);
  assert.match(t('sessions.new.cwd.noroots'), /raíces/i);
  setLang('en');
  assert.match(t('sessions.new.action'), /New session/i);
});

test('the managed limit sentence names the limit it refuses on', () => {
  setLang('en');
  assert.match(t('sessions.new.state.managed_limit', { limit: 4 }), /\(4\)/);
  setLang('es');
  assert.match(t('sessions.new.state.managed_limit', { limit: 4 }), /\(4\)/);
  // The 403 for a switched-off daemon has to name the switch, or the operator cannot act on it.
  setLang('en');
  assert.match(t('sessions.new.state.headless_disabled'), /headless/i);
  setLang('es');
  assert.match(t('sessions.new.state.headless_disabled'), /TUI/i);
  setLang('en');
});

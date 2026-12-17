// Model, thinking effort and permission mode on the session detail page (feature model-permission-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/model-permission-controls.test.ts
//
// Two kinds of check, because the contract has two halves.
//
// The wire shapes (what `model_select`, `thinking_level` and `permission_mode` carry, the request id
// the daemon and the bridge both accept, and what a receipt means) are pure functions, so they are
// asserted by calling them.
//
// The rendering rules (an absent `permissionMode` draws nothing, the model selector exists only when
// the session lists models) are properties of the page template, so they are asserted by reading the
// page source — the same approach `activity-pagination.test.ts` uses for the store.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PERMISSION_MODES,
  THINKING_LEVELS,
  commandReceipt,
  groupModelsByProvider,
  modelIdentifier,
  modelSelectCommand,
  newRequestId,
  permissionDisplay,
  permissionModeCommand,
  receiptOutcome,
  thinkingLevelCommand
} from '../src/lib/model-controls.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const store = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const icons = readFileSync(new URL('../src/lib/Icon.svelte', import.meta.url), 'utf8');

/** The bridge's own correlation guard (`src/bridge.ts:520`); a shorter id gets no receipt at all. */
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;

test('model_select names a model the way the daemon resolves it: provider/id', () => {
  assert.equal(
    modelIdentifier({ provider: 'anthropic', id: 'claude-sonnet-4' }),
    'anthropic/claude-sonnet-4'
  );
  assert.deepEqual(
    modelSelectCommand({ provider: 'anthropic', id: 'claude-sonnet-4' }),
    { type: 'model_select', modelId: 'anthropic/claude-sonnet-4' }
  );
  // A model whose provider is unknown keeps the bare id: the command takes `provider/id`, and the
  // daemon also accepts an unambiguous id. Prepending a made-up provider would name a model that
  // does not exist.
  assert.equal(modelIdentifier({ provider: null, id: 'local-model' }), 'local-model');
});

test('the models the picker offers are grouped by provider, without inventing one', () => {
  const models = [
    { id: 'a', provider: 'one', name: 'A' },
    { id: 'b', provider: 'two', name: 'B' },
    { id: 'c', provider: 'one', name: 'C' }
  ];
  assert.deepEqual(
    groupModelsByProvider(models).map((group) => [group.provider, group.models.map((model) => model.id)]),
    [
      ['one', ['a', 'c']],
      ['two', ['b']]
    ]
  );
  assert.deepEqual(groupModelsByProvider([]), [], 'no models means no groups, not a placeholder');
});

test('a request id the daemon forwards and the bridge correlates', () => {
  const ids = [newRequestId(), newRequestId(), newRequestId()];
  for (const id of ids) {
    assert.match(id, REQUEST_ID, `${id} would get no receipt`);
    assert.ok(id.length >= 8 && id.length <= 80, `${id} is outside the accepted length`);
  }
  assert.equal(new Set(ids).size, ids.length, 'two sends must not share a correlation id');
});

test('thinking_level sends one of Pi\'s seven levels', () => {
  assert.deepEqual([...THINKING_LEVELS], ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  for (const level of THINKING_LEVELS) {
    assert.deepEqual(thinkingLevelCommand(level), { type: 'thinking_level', level });
  }
});

test('permission_mode sends one of the four modes', () => {
  assert.deepEqual([...PERMISSION_MODES], ['normal', 'auto', 'yolo', 'super-yolo']);
  for (const mode of PERMISSION_MODES) {
    assert.deepEqual(permissionModeCommand(mode), { type: 'permission_mode', mode });
  }
});

test('an absent permission mode draws nothing and is never assumed to be normal', () => {
  // The snapshot omits the field on a host without gentle-shell. «Unknown» is not «normal»: drawing
  // a neutral chip would claim this session runs without YOLO when nobody answered the question.
  assert.equal(permissionDisplay(undefined), null);
  assert.equal(permissionDisplay(null), null);
  // Was: assert.equal(permissionDisplay('normal'), null). Ricardo (17 dic): with normal drawing
  // nothing, a session reported normal had no control and no way to reach yolo from it. Reported
  // normal now draws its own neutral chip; absent still draws nothing.
  assert.equal(permissionDisplay('normal').icon, 'shield');
  assert.match(
    page,
    /\{#if session\.permissionMode\}/,
    'the permission control must be gated on the field being present'
  );
  assert.doesNotMatch(
    page,
    /permissionMode\s*(\?\?|\|\|)\s*'normal'/,
    'absent must stay unknown; defaulting it to normal fabricates an answer'
  );
});

test('yolo and super-yolo are told apart by icon and accent, auto stays neutral', () => {
  const yolo = permissionDisplay('yolo');
  const superYolo = permissionDisplay('super-yolo');
  const auto = permissionDisplay('auto');
  assert.ok(yolo && superYolo && auto);
  assert.equal(yolo.icon, 'rocket');
  assert.equal(superYolo.icon, 'flame');
  assert.notEqual(yolo.icon, superYolo.icon);
  assert.equal(auto.icon, 'sparkle');
  assert.equal(yolo.accent, true);
  assert.equal(superYolo.accent, true);
  assert.equal(auto.accent, false);
  assert.notEqual(yolo.labelKey, superYolo.labelKey);
});

test('the icons the modes name exist and are different drawings', () => {
  const path = (name: string): string => {
    const match = icons.match(new RegExp(`\\n    ${name}: '([^']+)'`));
    assert.ok(match, `${name} is not defined in Icon.svelte`);
    return match[1];
  };
  const rocket = path('rocket');
  const flame = path('flame');
  assert.match(rocket, /<path /, 'a Lucide rocket is drawn with paths');
  assert.match(flame, /<path /, 'a Lucide flame is drawn with paths');
  assert.notEqual(rocket, flame);
});

test('a rejected receipt shows the daemon\'s message verbatim, an accepted one leaves no error', () => {
  const rejected = ' Wait until Pi is idle and has no queued messages to change models. ';
  assert.deepEqual(receiptOutcome({ status: 'rejected', message: rejected }), { done: false, error: rejected });
  assert.deepEqual(receiptOutcome({ status: 'accepted' }), { done: true, error: '' });
  assert.deepEqual(receiptOutcome(undefined), { done: false, error: '' }, 'no receipt yet is not a failure');
});

test('command.result is read from the bridge payload and nothing else is', () => {
  assert.deepEqual(
    commandReceipt({
      type: 'event',
      event: 'command.result',
      payload: { requestId: 'abc12345', status: 'accepted', message: 'Model changed to X.' }
    }),
    { requestId: 'abc12345', receipt: { status: 'accepted', message: 'Model changed to X.' } }
  );
  assert.equal(
    commandReceipt({ type: 'event', event: 'command.result', payload: { requestId: 'abc12345', status: 'queued' } }),
    null,
    'a status the contract does not define is not read as accepted or rejected'
  );
  assert.equal(
    commandReceipt({ type: 'event', event: 'tool.start', payload: { requestId: 'abc12345', status: 'accepted' } }),
    null
  );
  assert.equal(commandReceipt({ type: 'event', event: 'command.result' }), null, 'no payload, no receipt');
});

test('the page sends the three commands and correlates them at the envelope', () => {
  for (const call of ['modelSelectCommand(', 'thinkingLevelCommand(', 'permissionModeCommand(']) {
    assert.ok(page.includes(call), `the page must build the command with ${call}`);
  }
  // `requestId` belongs beside `sessionId`: the daemon reads it from the envelope and hands it to the
  // bridge, which is what turns the answer into `command.result` instead of an uncorrelated notice.
  assert.match(
    store,
    /\{ sessionId, requestId, command \}/,
    'the request id must travel in the envelope, never inside `command`'
  );
  assert.match(store, /receipts\s*=\s*\$state\.raw/, 'the receipt must be reactive state the page can read');
  assert.match(store, /commandReceipt\(inner\)/, 'command.result must be read where bridge events arrive');
  assert.ok(
    store.indexOf('commandReceipt(inner)') < store.indexOf("inner.type === 'git.diff'"),
    'the receipt is an answer to a command, so it must not reach the activity reducer'
  );
});

test('the model selector exists only when the session lists models', () => {
  assert.match(page, /\{#if modelGroups\.length\}/, 'an empty list means no selector');
  assert.match(
    page,
    /\{:else if session\.mainModel\}/,
    'without a list the read-only chip stays; the info panel must not lose the model it knows'
  );
  assert.match(page, /\{#if session\.effort\}/, 'a session reporting no effort gets no effort control');
});

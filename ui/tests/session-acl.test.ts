// Who may reach one session from a device: the per-session allowlist (feature session-acl-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/session-acl.test.ts
//
// The wire shape, the draft summary and the feedback sentences are pure functions, so they are
// called. The rendering rules (the control is local-console only, it reads the grant when the
// dialog opens, the radios and checkboxes drive one PUT body, the revoked ids are named) are
// properties of the template, so they are asserted by reading the sources — the approach
// `session-terminate.test.ts` uses.
//
// The daemon's names are pinned here: `GET`/`PUT /api/sessions/{id}/devices`, the body shapes
// `{mode:"all"}` and `{mode:"selected", deviceIds:[...]}` (an empty list means console only), and
// `revokedDeviceIds` in the PUT answer (`get_session_devices` / `put_session_devices` in
// `server/src/main.rs`).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  sessionAclBody,
  sessionAclErrorState,
  sessionAclRevokedMessage,
  sessionAclSummary,
  sessionAclView,
  sessionDevicesPath,
  type SessionDevicesAnswer
} from '../src/lib/session-acl.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

const phone = { id: 'dev-phone', name: 'Pixel' };
const tablet = { id: 'dev-tablet', name: 'iPad' };

/** The daemon's answer for a `selected` grant of one device, its devices sorted by name. */
const answer = (patch: Partial<SessionDevicesAnswer> = {}): SessionDevicesAnswer => ({
  sessionId: 's-1',
  mode: 'selected',
  deviceIds: [phone.id],
  devices: [tablet, phone],
  ...patch
});

test('the grant of one session is read and written at its own route', () => {
  assert.equal(sessionDevicesPath('abc-123'), '/api/sessions/abc-123/devices');
  assert.equal(sessionDevicesPath('a/b c'), '/api/sessions/a%2Fb%20c/devices');
});

test('the body says which mode it means, and an empty allowlist means the console alone', () => {
  assert.deepEqual(sessionAclBody('all'), { mode: 'all' });
  // `all` carries no ids: the daemon stores nothing per device for it.
  assert.deepEqual(sessionAclBody('all', [phone.id]), { mode: 'all' });
  assert.deepEqual(sessionAclBody('selected', [phone.id, tablet.id]), {
    mode: 'selected',
    deviceIds: [phone.id, tablet.id]
  });
  // Empty list = console only. Sending `all` here would grant every device instead.
  assert.deepEqual(sessionAclBody('selected', []), { mode: 'selected', deviceIds: [] });
  // The daemon dedupes too; the console keeps the operator's order instead of repeating an id.
  assert.deepEqual(sessionAclBody('selected', [tablet.id, phone.id, tablet.id]), {
    mode: 'selected',
    deviceIds: [tablet.id, phone.id]
  });
});

test('the answer is normalised into the one shape the dialog draws', () => {
  const selected = sessionAclView(answer());
  assert.equal(selected.mode, 'selected');
  assert.deepEqual(selected.deviceIds, [phone.id]);
  assert.deepEqual(selected.devices, [tablet, phone], 'the daemon order is kept');
  assert.deepEqual(selected.revoked, [], 'a GET has no revoked ids');

  // `all` stores nothing per device, so an id list that arrives with it is not a grant.
  const all = sessionAclView(answer({ mode: 'all', deviceIds: [phone.id] }));
  assert.equal(all.mode, 'all');
  assert.deepEqual(all.deviceIds, [], 'in all, no device is named');

  // A mode this console does not know is `all`, exactly as the daemon reads a missing entry.
  assert.equal(sessionAclView(answer({ mode: 'owner' })).mode, 'all');
  assert.equal(sessionAclView(undefined).mode, 'all');

  // Revoked ids are resolved to names so the sentence can name them.
  const revoked = sessionAclView(answer({ revokedDeviceIds: [tablet.id, 'dev-gone'] }));
  assert.deepEqual(revoked.revoked, [{ id: tablet.id, name: 'iPad' }, { id: 'dev-gone', name: 'dev-gone' }]);
});

test('the summary line states what the draft will do, console-only included', () => {
  const devices = [tablet, phone];
  const every = sessionAclSummary({ mode: 'all', deviceIds: [], devices });
  assert.equal(every.key, 'session.acl.summary.all');
  assert.deepEqual(every.params, { count: 2 });

  const some = sessionAclSummary({ mode: 'selected', deviceIds: [phone.id, tablet.id], devices });
  assert.equal(some.key, 'session.acl.summary.selected');
  // The draft order is the operator's order; a name is resolved from the devices list.
  assert.deepEqual(some.params, { names: 'Pixel, iPad' });

  const none = sessionAclSummary({ mode: 'selected', deviceIds: [], devices });
  assert.equal(none.key, 'session.acl.summary.console', 'an empty allowlist is the console alone');

  // Two rows and one pending tick can disagree; the devices list is the authority on names.
  const stale = sessionAclSummary({ mode: 'selected', deviceIds: ['dev-gone'], devices });
  assert.deepEqual(stale.params, { names: 'dev-gone' }, 'an unknown id is still named, not dropped');
});

test('the revoked feedback names the devices it can, and counts the rest', () => {
  assert.equal(sessionAclRevokedMessage({ mode: 'all', deviceIds: [], devices: [phone, tablet], revoked: [] }), null);

  const named = sessionAclRevokedMessage({
    mode: 'selected', deviceIds: [phone.id], devices: [phone, tablet], revoked: [{ id: tablet.id, name: 'iPad' }]
  });
  assert.equal(named?.key, 'session.acl.revoked.named');
  assert.deepEqual(named?.params, { names: 'iPad' });

  const counted = sessionAclRevokedMessage({
    mode: 'selected', deviceIds: [phone.id], devices: [phone, tablet],
    revoked: [{ id: tablet.id, name: 'iPad' }, { id: 'dev-gone', name: 'dev-gone' }]
  });
  assert.equal(counted?.key, 'session.acl.revoked.count', 'an id with no name is not printed as a name');
  assert.deepEqual(counted?.params, { count: 2 });
});

test('a refusal keeps the daemon sentence and says what kind of no it is', () => {
  const missing = sessionAclErrorState(new ApiError(404, 'Session not found.', null));
  assert.equal(missing.messageKey, 'session.acl.error.notfound');
  assert.equal(missing.detail, 'Session not found.', 'the daemon sentence is verbatim');

  const unknown = sessionAclErrorState(new ApiError(400, 'Unknown device id: dev-x', null));
  assert.equal(unknown.messageKey, 'session.acl.error.bad');
  assert.equal(unknown.detail, 'Unknown device id: dev-x');

  const refused = sessionAclErrorState(new ApiError(500, 'Body must be a JSON object.', null));
  assert.equal(refused.messageKey, 'session.acl.error.failed');
  assert.equal(refused.detail, 'Body must be a JSON object.');

  const offline = sessionAclErrorState(new Error('The workspace did not answer.'));
  assert.equal(offline.messageKey, 'session.acl.error.failed');
  assert.equal(offline.detail, 'The workspace did not answer.');
});

test('the control is local-console only, because a device has no ACL route', () => {
  // `isAdmin` is `!remote`: the same gate the other local-console controls use.
  assert.match(companion, /get isAdmin\(\) \{\s*return !this\.remote;/, 'isAdmin means the local console');
  assert.match(page, /const aclAvailable = \$derived\(companion\.isAdmin\)/, 'one named gate');
  assert.match(page, /\{#if aclAvailable\}[\s\S]{0,400}onclick=\{openAcl\}/, 'the menu entry sits behind it');
  assert.match(page, /aria-haspopup="dialog"[^>]*onclick=\{openAcl\}|onclick=\{openAcl\}[^>]*aria-haspopup="dialog"/, 'it opens a dialog');
});

test('the dialog reads the grant when it opens and saves one PUT body', () => {
  assert.match(page, /import \{\s*sessionAclBody,[\s\S]*?\} from '#lib\/session-acl\.ts';/, 'the page uses the pure module');
  assert.match(page, /companion\.request<SessionDevicesAnswer>\(sessionDevicesPath\(id\)\)/, 'opening reads GET /devices');
  assert.match(page, /sessionDevicesPath\(id\), \{\s*method: 'PUT'/, 'saving is a PUT to the same path');
  assert.match(page, /body: JSON\.stringify\(sessionAclBody\(aclMode, aclSelected\)\)/, 'the body is built by the pure module');
  // The edit is seeded from the answer, so "all" and the allowlist round-trip exactly.
  assert.match(page, /aclMode = view\.mode/, 'the dialog shows the daemon mode');
  assert.match(page, /aclSelected = \[\.\.\.view\.deviceIds\]/, 'the checklist shows the daemon allowlist');
  assert.match(page, /applyAcl\(sessionAclView\(/, 'both answers go through the one normaliser');
});

test('the mode is two radios and the allowlist is one checkbox per paired device', () => {
  assert.match(page, /type="radio"[^>]*checked=\{aclMode === 'all'\}/, 'Todos is the all mode');
  assert.match(page, /type="radio"[^>]*checked=\{aclMode === 'selected'\}/, 'Solo seleccionados is the selected mode');
  assert.match(page, /\{#each aclView\.devices as device \(device\.id\)\}/, 'the list is the daemon paired-device list');
  assert.match(page, /type="checkbox"[^>]*checked=\{aclSelected\.includes\(device\.id\)\}/, 'each device is a checkbox');
  assert.match(page, /t\('session\.acl\.device\.allow', \{ name: device\.name \}\)/, 'the checkbox names the device');
  assert.match(page, /disabled=\{aclMode !== 'selected'\}/, 'the checklist only means something in the selected mode');
  // Empty selection must say what it does, not leave the operator guessing.
  assert.match(page, /class="acl-summary" class:console=\{aclConsoleOnly\}/, 'the console-only case is styled apart');
  assert.match(page, /\{t\(aclSummary\.key, aclSummary\.params\)\}/, 'and drawn from the sentence the module owns');
});

test('saving shows the answer, revoked ids included, and the daemon sentences verbatim', () => {
  assert.match(page, /aclSaved = true/, 'a successful save says so');
  assert.match(page, /const aclRevoked = \$derived\(aclView \? sessionAclRevokedMessage\(aclView\) : null\)/, 'the revoked ids are derived from the answer');
  assert.match(page, /t\(aclRevoked\.key, aclRevoked\.params\)/, 'the revoked sentence is drawn');
  assert.match(page, /role="status"/, 'the feedback is announced');
  assert.match(page, /t\(aclError\.messageKey\)/, 'a refusal draws its own headline');
  assert.match(page, /aclError\.detail/, 'and the daemon sentence, verbatim');
  assert.doesNotMatch(page, /aclError\)[^}]*\.replace\(/, 'the sentence is never rewritten');
});

test('the acl keys exist in both catalogues, read as sentences and speak neutral Spanish', () => {
  const keys = [
    'session.acl.title',
    'session.acl.subtitle',
    'session.acl.loading',
    'session.acl.retry',
    'session.acl.close',
    'session.acl.mode.legend',
    'session.acl.mode.all',
    'session.acl.mode.all.hint',
    'session.acl.mode.selected',
    'session.acl.mode.selected.hint',
    'session.acl.devices.legend',
    'session.acl.device.allow',
    'session.acl.none',
    'session.acl.summary.all',
    'session.acl.summary.selected',
    'session.acl.summary.console',
    'session.acl.saved',
    'session.acl.revoked.named',
    'session.acl.revoked.count',
    'session.acl.error.notfound',
    'session.acl.error.bad',
    'session.acl.error.failed',
    'session.acl.cancel',
    'session.acl.save',
    'session.acl.saving'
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
  // Neutral Spanish: the imperative is «Activa», never the voseo «Activá».
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Desmarcá|Probá|Volvé)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

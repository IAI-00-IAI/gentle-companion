// The sessions capability, as the console grants it (feature session-new-ui, parts 3 and 4).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/devices-sessions-create.test.ts
//
// Both halves of this contract are templates and wire shapes rather than pure functions: the
// checkbox that colours an invitation, and the per-device switch that PATCHes one device. They are
// asserted by reading the sources, the approach `model-permission-controls.test.ts` uses.
//
// The daemon's names are pinned here: `sessionsCreate` in the pairing body and in the PATCH body,
// and the `sessionsCreate` field both answers and `GET /api/devices` carry
// (`start_pairing`, `update_device_capability`, `list_devices` in server/src/main.rs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/devices/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the invitation always carries sessionsCreate, false included', () => {
  // `start_pairing` defaults the field to false for an empty body; the console states its choice.
  assert.match(companion, /startPairing\(sessionsCreate = false\)/, 'off is the default');
  assert.match(companion, /JSON\.stringify\(\{ sessionsCreate: Boolean\(sessionsCreate\) \}\)/, 'the field is always sent');
  assert.match(companion, /'\/api\/pairing\/start'/, 'the documented path');
  // The page passes the checkbox value instead of the old no-argument call.
  assert.match(page, /companion\.startPairing\(sessionsCreate\)/, 'the checkbox value is what is sent');
});

test('the pairing response is shown and typed', () => {
  assert.match(types, /export type Pairing = \{[\s\S]*?sessionsCreate: boolean;/, 'the response field is typed');
  assert.match(page, /pairing\.sessionsCreate \?/, 'the invitation says what it grants');
  assert.match(page, /t\('devices\.pair\.sessions\.granted'\)/);
  assert.match(page, /t\('devices\.pair\.sessions\.notgranted'\)/);
});

test('the invitation checkbox names the invitation, not the already-paired devices', () => {
  assert.match(page, /let sessionsCreate = \$state\(false\)/, 'a new invitation grants nothing until asked');
  assert.match(page, /bind:checked=\{sessionsCreate\}/, 'the checkbox drives it');
  // This test used to assert the opposite — that the pairing checkbox and the per-device switch
  // carried the same words (same permission, one label). Ricardo reported the confusion on the
  // field: the checkbox above only colours the next invitation while the switch on a row changes
  // a device that already exists, so the two now read differently and this one says which.
  assert.match(page, /t\('devices\.pair\.sessions\.label'\)/);
  assert.match(page, /t\('devices\.sessions\.label'\)/);
  setLang('en');
  assert.equal(t('devices.pair.sessions.label'), 'Can open/resume sessions (this invitation)');
  assert.notEqual(t('devices.pair.sessions.label'), t('devices.sessions.label'));
  setLang('es');
  assert.equal(t('devices.pair.sessions.label'), 'Puede abrir/reanudar sesiones (esta invitación)');
  assert.notEqual(t('devices.pair.sessions.label'), t('devices.sessions.label'));
  setLang('en');
});

test('a capability flipped on the local console reaches the open device: devices.update re-reads the context', () => {
  // update_device_capability broadcasts `devices.update`. A device has no device list
  // (`refreshDevices` returns early when not admin) and learns its own capability from
  // `/api/context`, so the handler must re-read the context too, coalesced under the same timer.
  assert.match(companion, /case 'devices\.update':[\s\S]{0,700}?refreshDevices\(\)[\s\S]{0,200}?refreshUploadPolicy\(\)/);
  assert.match(companion, /async refreshUploadPolicy\(\)[\s\S]{0,400}?context\.sessionsCreate[\s\S]{0,200}?context\.allowHeadlessSessions/);
  assert.match(companion, /this\.sessionsCreate = context\.sessionsCreate/);
  assert.match(companion, /this\.allowHeadlessSessions = context\.allowHeadlessSessions/);
});

test('each paired device has its own switch, and it PATCHes that device', () => {
  assert.match(types, /sessionsCreate: boolean;/, 'the device type carries the capability');
  assert.match(page, /role="switch"/, 'it is a switch, not a second submit button');
  assert.match(page, /capabilityOf\(device\)/, 'the row reads the capability of that device');
  assert.match(page, /void setSessions\(device, event\.currentTarget\.checked\)/, 'the switch sends its new value');
  // update_device_capability: PATCH /api/devices/{id}, body {sessionsCreate}.
  assert.match(companion, /async setDeviceSessionsCreate\(id: string, sessionsCreate: boolean\)/, 'one method owns the call');
  assert.match(companion, /method: 'PATCH'/, 'the daemon takes a PATCH here');
  assert.match(companion, /'\/api\/devices\/' \+ encodeURIComponent\(id\)/, 'the id is encoded into the path');
  assert.match(companion, /JSON\.stringify\(\{ sessionsCreate: Boolean\(sessionsCreate\) \}\)/, 'the body names the field');
  // The row follows the answer, not the click: a refused flag must not look granted.
  assert.match(companion, /typeof answer\?\.sessionsCreate === 'boolean'/, 'the stored value comes back from the daemon');
});

test('a refusal keeps the daemon sentence verbatim and leaves the switch where it was', () => {
  // update_device_capability answers "Device not found." (404) and "sessionsCreate is required." (400).
  assert.match(page, /catch \(error\) \{\s*toasts\.show\(errorMessage\(error\), 'error'\)/, 'the sentence reaches the operator');
  // The optimistic value is dropped whatever happened, so the row falls back to the store's truth.
  assert.match(page, /const \{ \[device\.id\]: _settled, \.\.\.rest \} = pendingCapability;/, 'the row reverts on refusal');
  assert.match(page, /capabilityOf = \(device: PairedDevice\) => pendingCapability\[device\.id\] \?\? device\.sessionsCreate/);
});

test('every new key resolves in both catalogues', () => {
  const keys = [
    'devices.sessions.label',
    'devices.sessions.hint',
    'devices.sessions.toast.on',
    'devices.sessions.toast.off',
    'devices.pair.sessions.label',
    'devices.pair.sessions.hint',
    'devices.pair.sessions.granted',
    'devices.pair.sessions.notgranted'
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
  // The device hint names the switch the daemon checks beside the capability.
  setLang('en');
  assert.match(t('devices.sessions.hint'), /allowHeadlessSessions/);
  setLang('es');
  assert.match(t('devices.sessions.toast.on'), /\{name\}/);
  setLang('en');
});

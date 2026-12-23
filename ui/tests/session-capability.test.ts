// What this console may do with sessions, and why not when it may not (feature session-capability-ui).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/session-capability.test.ts
//
// /api/context carries sessionsCreate (the device's own capability, always true locally) and
// allowHeadlessSessions (the daemon-wide switch, which gates the device route only). The pure
// rule below is what Reactivar, Terminar and Nueva sesión share; the markup assertions check that
// the pages disable the controls and show the reason instead of offering a button that answers 403.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { CAPABILITY_REASON_KEY, sessionCapabilityReason } from '../src/lib/session-capability.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const detail = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const list = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('a device without the capability is told which switch to turn on', () => {
  assert.equal(sessionCapabilityReason({ sessionsCreate: false, allowHeadlessSessions: true, remote: true }), 'no_capability');
  assert.equal(sessionCapabilityReason({ sessionsCreate: false, allowHeadlessSessions: false, remote: true }), 'no_capability');
});

test('a device with the capability but headless off is told the other switch', () => {
  assert.equal(sessionCapabilityReason({ sessionsCreate: true, allowHeadlessSessions: false, remote: true }), 'headless_off');
});

test('the local console is never gated by allowHeadlessSessions (the daemon does not gate it either)', () => {
  assert.equal(sessionCapabilityReason({ sessionsCreate: true, allowHeadlessSessions: false, remote: false }), null);
  assert.equal(sessionCapabilityReason({ sessionsCreate: true, allowHeadlessSessions: true, remote: false }), null);
  assert.equal(sessionCapabilityReason({ sessionsCreate: true, allowHeadlessSessions: true, remote: true }), null);
});

test('companion reads both fields from /api/context and treats an absent field as allowed', () => {
  assert.match(companion, /sessionsCreate\?: boolean; allowHeadlessSessions\?: boolean/, 'the context type carries the two fields');
  assert.match(companion, /this\.sessionsCreate = context\.sessionsCreate !== false;/, 'absent means an older daemon that gated nothing');
  assert.match(companion, /this\.allowHeadlessSessions = context\.allowHeadlessSessions !== false;/, 'same for the switch');
  assert.match(companion, /sessionsCreate = \$state\(true\)/, 'defaults allowed until the context says otherwise');
});

test('the detail page disables Reactivar and Terminar with the reason visible', () => {
  assert.match(detail, /sessionCapabilityReason\(\{ sessionsCreate: companion\.sessionsCreate/, 'the reason comes from the shared rule');
  assert.match(detail, /disabled=\{reactivating \|\| capabilityReason !== null\}/, 'Reactivar is disabled when gated');
  assert.match(detail, /disabled=\{terminating \|\| capabilityReason !== null\}/, 'the managed control is disabled too');
  assert.match(detail, /CAPABILITY_REASON_KEY\[capabilityReason\]/, 'the reason is shown, not just the disabled state');
});

test('the list page disables Nueva sesión with the reason visible', () => {
  assert.match(list, /disabled=\{capabilityReason !== null\}/, 'Nueva sesión is disabled when gated');
  assert.match(list, /CAPABILITY_REASON_KEY\[capabilityReason\]/, 'the reason is shown');
  assert.match(list, /if \(capabilityReason !== null\) return;/, 'the dialog cannot be opened by keyboard either');
  // The reason is a full-width notice below the hero, not a third flex item inside it: inside the
  // hero row the long sentence squeezed the title and subtitle (Ricardo, build 6182b09).
  const hero = list.match(/<PageHero[\s\S]*?<\/PageHero>/)?.[0] ?? '';
  assert.ok(hero.length > 0, 'the page still has its hero');
  assert.doesNotMatch(hero, /CAPABILITY_REASON_KEY\[capabilityReason\]/, 'the reason is not in the hero slot');
  assert.match(list, /<\/PageHero>\s*\{#if capabilityReason\}\s*<!--[\s\S]*?--\>\s*<p class="capability-notice" role="status">/, 'it sits below the hero as its own notice');
});

test('the two reasons exist in both catalogues and name the switches', () => {
  for (const key of Object.values(CAPABILITY_REASON_KEY)) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es`);
    for (const lang of ['en', 'es'] as const) {
      setLang(lang);
      const value = t(key);
      assert.notEqual(value, key, `${key} resolves in ${lang}`);
      assert.match(value, /«[^»]+»/, `${key} in ${lang} names the switch in guillemets`);
    }
  }
  setLang('es');
  assert.match(t('session.capability.reason.no_capability'), /Puede abrir\/reanudar sesiones/);
  assert.match(t('session.capability.reason.headless_off'), /Sesiones sin TUI/);
  setLang('en');
  assert.match(t('session.capability.reason.no_capability'), /Can open\/resume sessions/);
  assert.match(t('session.capability.reason.headless_off'), /Sessions without a TUI/);
});

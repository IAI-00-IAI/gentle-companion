// The sessionRoots editor in Settings → Sessions (feature session-new-ui, part 1).
// Run: node --test --experimental-strip-types --no-warnings test/session-roots-setting.test.ts
//
// The daemon owns the rules here: `normalize_session_roots` (server/src/main.rs) canonicalises each
// entry and refuses a relative path, a path that does not exist, one that is not a directory and a
// system root, each with its own sentence. None of that belongs in the console, so what is asserted
// is that the editor sends the list, shows the daemon's answer verbatim, and says out loud that an
// empty list denies every new session.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { setLang, t } from '../ui/src/lib/i18n.svelte.ts';

const settings = readFileSync(new URL('../ui/src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../ui/src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../ui/src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

/** The body of the `dirty` derived expression (same slice the settings-dirty test reads). */
const dirty = settings.match(/const dirty = \$derived\(([\s\S]*?)\n  \);/);

test('the settings type carries the roots the daemon stores', () => {
  assert.match(types, /export type Settings = \{[\s\S]*?sessionRoots: string\[\];/, 'sessionRoots is part of Settings');
});

test('the roots are applied from the response and saved back through the same PUT', () => {
  // apply(): the daemon answers what it stored, canonicalised, so the editor shows its paths.
  assert.match(settings, /sessionRoots: Array\.isArray\(response\.settings\?\.sessionRoots\)/, 'the response is applied defensively');
  // save(): the whole settings object goes through the PUT, so a root change is one save.
  assert.match(settings, /sessionRoots: \[\.\.\.draft\.sessionRoots\]/, 'the draft list is what is saved');
  assert.match(settings, /companion\.saveSettings\(\{/, 'the existing save path is reused, not a second endpoint');
});

test('a changed root list reveals the save bar', () => {
  assert.ok(dirty, 'the dirty derived flag must exist');
  assert.match(
    dirty![1],
    /draft\.sessionRoots[\s\S]{0,80}data!\.settings\.sessionRoots/,
    'the roots are compared, so an edit shows the save button instead of being dropped'
  );
});

test('the editor adds and removes paths without saving by itself', () => {
  assert.match(settings, /function addRoot\(\)/, 'adding is its own step');
  assert.match(settings, /function removeRoot\(path: string\)/, 'removing is its own step');
  assert.match(settings, /draft\.sessionRoots = \[\.\.\.draft\.sessionRoots, path\]/, 'an added path joins the draft');
  assert.match(settings, /draft\.sessionRoots = draft\.sessionRoots\.filter\(\(root\) => root !== path\)/, 'a removed path leaves it');
  // Buttons inside the settings form must never submit it: the form's onsubmit saves everything.
  assert.match(settings, /id="session-root-add"[\s\S]{0,1200}?type="button"/, 'the add button is not a submit');
  assert.match(settings, /type="button"[\s\S]{0,260}?class="btn btn-ghost btn-sm roots-remove"/, 'the remove button is not a submit');
  // Enter in the add field stages the path instead of saving the page.
  assert.match(settings, /if \(event\.key !== 'Enter'\) return;[\s\S]{0,120}?addRoot\(\);/, 'Enter adds, it does not submit');
});

test('the editor states that no roots means no new sessions', () => {
  assert.match(settings, /draft\.sessionRoots\.length === 0/, 'the empty list is a state worth drawing');
  assert.match(settings, /t\('settings\.sessions\.roots\.empty'\)/, 'and it is explained where the list would be');
  assert.match(settings, /t\('settings\.sessions\.roots\.remove', \{ path: root \}\)/, 'each row names the path it removes');
});

test('a 400 from the daemon is shown verbatim in the save bar', () => {
  // save() catches the refusal into `error`, and the save bar renders it in a live region as-is.
  assert.match(settings, /catch \(e\) \{\s*error = errorMessage\(e\)/, 'the transport sentence is kept, not rephrased');
  assert.match(settings, /\{#if error\}[\s\S]{0,400}?role="alert"/, 'it is announced, not just printed');
});

test('every new key resolves in both catalogues', () => {
  const keys = [
    'settings.sessions.roots.label',
    'settings.sessions.roots.hint',
    'settings.sessions.roots.empty',
    'settings.sessions.roots.add.label',
    'settings.sessions.roots.add.placeholder',
    'settings.sessions.roots.add.action',
    'settings.sessions.roots.remove'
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
  // The one sentence the contract asks for by meaning: without roots nothing can be created.
  setLang('en');
  assert.match(t('settings.sessions.roots.empty'), /cannot create any session/i);
  setLang('es');
  assert.match(t('settings.sessions.roots.empty'), /no puede crear ninguna sesión/i);
  assert.match(t('settings.sessions.roots.remove', { path: '/srv/app' }), /\/srv\/app/);
  setLang('en');
});

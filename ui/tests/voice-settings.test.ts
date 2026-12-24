// Voice settings in Ajustes (voiceHelperIdleSeconds and voiceHome): the fields, the dirty check,
// the save payload and the catalogue keys are asserted on the sources, like the session settings.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/voice-settings.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the Settings type carries the voice idle recycle and the voice root', () => {
  assert.match(types, /voiceHelperIdleSeconds: number;/, 'seconds of inactivity before recycling the helper');
  assert.match(types, /voiceHome: string;/, 'explicit voice root; empty means auto-detect');
});

test('Ajustes has a Voice section with both fields, sends them on save and compares them for dirty', () => {
  // Initial draft and the answer mapping use the daemon defaults (0 disables the recycle).
  // The draft literal now continues with the rooms fields, so the assertion stops at the pair.
  assert.match(page, /voiceHelperIdleSeconds: 0, voiceHome: ''/);
  assert.match(page, /voiceHelperIdleSeconds: Number\(response\.settings\?\.voiceHelperIdleSeconds \?\? 0\)/);
  assert.match(page, /voiceHome: response\.settings\?\.voiceHome \?\? ''/);
  // Dirty: a field sent on save but missing here would never show the save bar.
  assert.match(page, /Number\(draft\.voiceHelperIdleSeconds\) !== Number\(data!\.settings\.voiceHelperIdleSeconds\)/);
  assert.match(page, /draft\.voiceHome\.trim\(\) !== \(data!\.settings\.voiceHome \?\? ''\)/);
  // Save payload: the u64 as a number, the path trimmed.
  assert.match(page, /voiceHelperIdleSeconds: Number\(draft\.voiceHelperIdleSeconds\),/);
  assert.match(page, /voiceHome: draft\.voiceHome\.trim\(\)/);
  // Markup: the section and the two fields with the daemon's range on the number.
  assert.match(page, /<section class="card tile section" aria-labelledby="voice">/);
  assert.match(page, /<h2 id="voice">\{t\('settings\.voice\.title'\)\}<\/h2>/);
  assert.match(page, /id="voice-idle"[^>]*type="number" min="0" max="86400"[^>]*bind:value=\{draft\.voiceHelperIdleSeconds\}/);
  assert.match(page, /id="voice-home"[^>]*type="text"[^>]*bind:value=\{draft\.voiceHome\}/);
  assert.match(page, /settings\.voice\.idle\.hint/);
  assert.match(page, /settings\.voice\.home\.hint/);
});

test('the voice settings keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'settings.voice.title',
    'settings.voice.hint',
    'settings.voice.idle.label',
    'settings.voice.idle.unit',
    'settings.voice.idle.hint',
    'settings.voice.home.label',
    'settings.voice.home.placeholder',
    'settings.voice.home.hint'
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
  assert.match(t('settings.voice.idle.hint'), /0 nunca se recicla/, 'the hint says what 0 means');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá|Dejá|Poné)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

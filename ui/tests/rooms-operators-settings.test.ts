// Ajustes → Salas: the intercom operator list editor and the default operator.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/rooms-operators-settings.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { addOperator, normalizeOperators, pickDefaultOperator, removeOperator } from '../src/lib/rooms.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the operator list helpers mirror the daemon rules', () => {
  assert.deepEqual(normalizeOperators([' companion ', 'human', 'bad name', 'companion', '', 7, 'a.b_c-1']), ['companion', 'human', 'a.b_c-1']);
  assert.deepEqual(normalizeOperators('nope'), []);
  assert.deepEqual(normalizeOperators(undefined), []);

  assert.deepEqual(addOperator(['companion'], ' ricardo '), { ok: true, operators: ['companion', 'ricardo'] });
  assert.deepEqual(addOperator(['companion'], 'companion'), { ok: false, error: 'settings.rooms.operators.duplicate' });
  assert.deepEqual(addOperator(['companion'], 'bad name'), { ok: false, error: 'settings.rooms.operators.invalid' });
  assert.deepEqual(addOperator(['companion'], ''), { ok: false, error: 'settings.rooms.operators.invalid' });
  assert.deepEqual(addOperator(['companion'], 'x'.repeat(65)), { ok: false, error: 'settings.rooms.operators.invalid' });

  assert.deepEqual(removeOperator(['companion', 'human'], 'human'), { ok: true, operators: ['companion'] });
  assert.deepEqual(removeOperator(['companion'], 'companion'), { ok: false, error: 'settings.rooms.operators.last' }, 'never an empty list');
  assert.deepEqual(removeOperator(['companion', 'human'], 'ghost'), { ok: true, operators: ['companion', 'human'] });

  assert.equal(pickDefaultOperator(['companion', 'human'], 'human'), 'human');
  assert.equal(pickDefaultOperator(['companion', 'human'], 'removed'), 'companion');
  assert.equal(pickDefaultOperator([], 'human'), '');
});

test('Ajustes has a Rooms section editing the operators and the default one, with dirty and PUT', () => {
  assert.match(types, /intercomOperators: string\[\];/);
  assert.match(types, /intercomOperator: string;/);
  // Initial draft and answer mapping (an absent list reads as the daemon default).
  // The draft literal now continues with the federation fields, so the assertion stops at the pair.
  assert.match(page, /intercomOperators: \['companion'\], intercomOperator: 'companion'/);
  assert.match(page, /intercomOperators: normalizeOperators\(response\.settings\?\.intercomOperators \?\? \['companion'\]\)/);
  assert.match(page, /intercomOperator: pickDefaultOperator\(/);
  // Dirty compares both fields.
  assert.match(page, /\(draft\.intercomOperators \?\? \[\]\)\.join\('\\u0000'\) !== \(data!\.settings\.intercomOperators \?\? \[\]\)\.join\('\\u0000'\)/);
  assert.match(page, /draft\.intercomOperator !== data!\.settings\.intercomOperator/);
  // Save payload sends both.
  assert.match(page, /intercomOperators: \[\.\.\.draft\.intercomOperators\],/);
  assert.match(page, /intercomOperator: draft\.intercomOperator/);
  // The editor: list with remove (never the last one), add input + button, default select.
  assert.match(page, /<section class="card tile section" aria-labelledby="rooms-settings">/);
  assert.match(page, /<h2 id="rooms-settings">\{t\('settings\.rooms\.title'\)\}<\/h2>/);
  assert.match(page, /disabled=\{draft\.intercomOperators\.length <= 1\}/, 'the last operator cannot be removed');
  assert.match(page, /id="rooms-operator-add"/);
  assert.match(page, /onclick=\{addOperatorToDraft\}/);
  assert.match(page, /event\.key !== 'Enter'[\s\S]{0,200}?addOperatorToDraft\(\)/, 'Enter adds without saving the page');
  assert.match(page, /<select id="rooms-default-operator" class="input" bind:value=\{draft\.intercomOperator\}/);
  assert.match(page, /removeOperatorFromDraft\(name\)/);
  assert.match(page, /\{t\(operatorError\)\}/, 'a refusal is shown beside the list');
  assert.match(page, /settings\.rooms\.default\.hint/);
  assert.match(page, /settings\.rooms\.operators\.hint/);
});

test('the rooms settings keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'settings.rooms.title',
    'settings.rooms.hint',
    'settings.rooms.operators.label',
    'settings.rooms.operators.hint',
    'settings.rooms.operators.add.label',
    'settings.rooms.operators.add.placeholder',
    'settings.rooms.operators.add.action',
    'settings.rooms.operators.remove',
    'settings.rooms.operators.invalid',
    'settings.rooms.operators.duplicate',
    'settings.rooms.operators.last',
    'settings.rooms.default.label',
    'settings.rooms.default.hint'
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
  assert.equal(t('settings.rooms.title'), 'Salas');
  assert.match(t('settings.rooms.hint'), /ACL/, 'the hint says the operator must also be in the room ACL');
  assert.match(t('settings.rooms.operators.invalid'), /1 a 64/);
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

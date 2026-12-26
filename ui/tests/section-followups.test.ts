// Follow-ups from Ricardo on the section logos and the session list:
//  - the Federation header is aligned (its page had no `automation-workspace` wrapper, so the
//    hero flex rules never applied and the logo stacked above the title);
//  - the sessions summary counts the federated sessions too;
//  - button hover and the prompt textarea border follow the theme instead of a fixed pink.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/section-followups.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { setLang, t } from '../src/lib/i18n.svelte.ts';

const federation = readFileSync(new URL('../src/routes/federation/+page.svelte', import.meta.url), 'utf8');
const sessions = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
const sessionDetail = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const catalogue = readFileSync(new URL('../src/catalogue.css', import.meta.url), 'utf8');
const appHtml = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
const customPalette = readFileSync(new URL('../src/lib/custom-palette.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the Federation page sits in automation-workspace, so the hero lays out logo and title in a row', () => {
  assert.match(federation, /<div class="page automation-workspace">\s*\n\s*<PageHero art="federation"/);
});

test('the sessions summary counts the federated sessions beside the local ones', () => {
  assert.match(sessions, /\{#if companion\.sessions\.length \|\| federatedSessions\.length\}/);
  assert.match(sessions, /sessions\.showing\.with_federated/);
  assert.match(sessions, /fcount: federatedSessions\.length/);
  assert.match(sessions, /ftotal: federatedSessions\.length/);
  // Local-only keeps the old sentence.
  assert.match(sessions, /sessions\.showing', \{ count: shown\.length, total: companion\.sessions\.length/);
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of ['sessions.showing.with_federated', 'sessions.plural.local.one', 'sessions.plural.local.many', 'sessions.plural.federated.one', 'sessions.plural.federated.many']) {
      assert.notEqual(t(key), key, `${key} is missing from ${lang}`);
    }
  }
  setLang('es');
  const es = t('sessions.showing.with_federated', { count: 11, total: 11, unit: t('sessions.plural.local.many'), fcount: 1, ftotal: 1, funit: t('sessions.plural.federated.one') });
  assert.equal(es, 'Mostrando 11 de 11 sesiones locales y 1 de 1 federada');
  setLang('en');
  const en = t('sessions.showing.with_federated', { count: 11, total: 11, unit: t('sessions.plural.local.many'), fcount: 1, ftotal: 1, funit: t('sessions.plural.federated.one') });
  assert.equal(en, 'Showing 11 of 11 local sessions and 1 of 1 federated session');
  for (const key of ['sessions.showing.with_federated', 'sessions.plural.local.one', 'sessions.plural.local.many', 'sessions.plural.federated.one', 'sessions.plural.federated.many']) {
    assert.equal(i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length, 2, `${key} is in en and es`);
  }
});

test('the Gentle primary hover is derived from its yellow accent, not the Companion pink', () => {
  const start = catalogue.indexOf("[data-theme='dark'][data-catalogue='gentle']");
  const body = catalogue.slice(start, catalogue.indexOf('}', start));
  assert.match(body, /--accent-hover: color-mix\(in srgb, #E0C15A 82%, #F3F6F9\);/, 'hover follows the accent');
  assert.ok(!/--accent-hover:\s*#(F095C8|FFB1DD)/.test(body), 'no pink hover in the Gentle block');
});

test('a custom palette derives --accent-hover from its own accent, in the module and at first paint', () => {
  assert.match(customPalette, /token: '--accent-hover', source: '--accent', formula: \(accent, palette\) => tint\(accent, 82, inForce\(palette, '--text'\)\)/);
  assert.match(appHtml, /\['--accent-hover', '--accent', function \(c\) \{ return tint\(c, 82, inForce\('--text'\)\); \}\]/);
});

test('the prompt textarea border follows the theme tokens instead of a fixed pink hex', () => {
  assert.match(sessionDetail, /:global\(\[data-theme='dark'\]\) \.prompt-row textarea \{[^}]*border-color: color-mix\(in srgb, var\(--border-strong\) 60%, var\(--text\)\);/);
  assert.doesNotMatch(sessionDetail, /border-color:\s*#7d5874/, 'no fixed pink-purple border declaration');
});

test('a visible «Local sessions» heading separates the own list from the federated block', () => {
  // Once the federated block sits above the own list, an unlabelled list reads as part of the
  // same group. The heading appears with the federated sessions, and the local list keeps its
  // own aria-label.
  assert.match(sessions, /\{#if shown\.length\}\s*\{#if federatedSessions\.length\}\s*(<!--[\s\S]*?-->\s*)?<h2 id="sessions-local-title" class="federated-heading local-heading">\{t\('sessions\.local\.title'\)\}<\/h2>\s*\{\/if\}/);
  assert.match(sessions, /<ul class="session-list" aria-label=\{federatedSessions\.length \? t\('sessions\.local\.title'\) : t\('sessions\.title'\)\}/);
  // With no federated sessions the local list keeps its old label and gets no extra heading.
  assert.match(sessions, /\.local-heading \{\s*margin-top: calc\(18px \* var\(--dens\)\);\s*\}/);
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal((i18n.match(/'sessions\.local\.title':/g) ?? []).length, 2);
  assert.match(i18n, /'sessions\.local\.title': 'Local sessions',/);
  assert.match(i18n, /'sessions\.local\.title': 'Sesiones locales',/);
});

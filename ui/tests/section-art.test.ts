// Section logos chosen by Ricardo in design/section-art, inline so they follow the theme tokens.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/section-art.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SECTION_ART_NAMES } from '../src/lib/section-art.ts';

const art = readFileSync(new URL('../src/lib/SectionArt.svelte', import.meta.url), 'utf8');
const hero = readFileSync(new URL('../src/lib/PageHero.svelte', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
const page = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the component holds the six chosen symbols inline, drawn with theme tokens', () => {
  assert.deepEqual([...SECTION_ART_NAMES], ['sessions', 'devices', 'automations', 'rooms', 'federation', 'settings']);
  assert.match(art, /<svg class="section-art \{className\}" viewBox="0 0 96 96"/, 'inline svg, never an img');
  for (const name of SECTION_ART_NAMES) {
    assert.match(art, new RegExp(`name === '${name}'`), `${name} branch exists`);
  }
  // Each chosen drawing: sessions ses-c, devices dev-b, automations aut-a, rooms sal-b, federation fed-b, settings aju-a.
  assert.match(art, /M58 8 h18 a10 10 0 0 1 10 10 v6/, 'sessions: speech bubble with cursor');
  assert.match(art, /M34 48 h10" fill="none" stroke="var\(--rose-hi\)"/, 'devices: dashed bridge');
  assert.match(art, /M42 26 v16 l11 7/, 'automations: clock hands');
  assert.match(art, /M22 26 L38 42/, 'rooms: round table');
  assert.match(art, /M48 25 a25 25 0 0 1 0 42/, 'federation: intersection');
  assert.match(art, /<circle cx="64" cy="48" r="10" fill="var\(--info\)"/, 'settings: sliders');
  // Tokens, not fixed colours: the only fixed value is the black ground shadow.
  const fills = [...art.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]);
  const fixed = fills.filter((value) => value.startsWith('#') && value !== '#000');
  assert.deepEqual(fixed, [], 'no colour outside the theme tokens');
  for (const token of ['var(--accent)', 'var(--accent-ink)', 'var(--info)', 'var(--surface-3)', 'var(--border-strong)', 'var(--bg-sunken)', 'var(--rose-hi)', 'var(--info-hi)']) {
    assert.ok(art.includes(token), `the drawing uses ${token}`);
  }
});

test('the derived tones the logos use are defined once in app.css next to the tokens', () => {
  for (const [name, expr] of [
    ['--rose-hi', 'color-mix(in srgb, var(--accent) 58%, var(--text))'],
    ['--rose-deep', 'color-mix(in srgb, var(--accent) 52%, var(--accent-ink))'],
    ['--info-hi', 'color-mix(in srgb, var(--info) 65%, var(--text))'],
    ['--ok-hi', 'color-mix(in srgb, var(--ok) 65%, var(--text))'],
    ['--warn-hi', 'color-mix(in srgb, var(--warning) 65%, var(--text))']
  ]) {
    assert.ok(css.includes(`${name}: ${expr};`), `${name} is derived in app.css`);
  }
});

test('each section page shows its logo inline and no longer ships the old clay image', () => {
  const cases: [string, string, string][] = [
    ['../src/routes/sessions/+page.svelte', 'sessions', 'clay/chat-bubble.webp'],
    ['../src/routes/devices/+page.svelte', 'devices', 'clay/computer.webp'],
    ['../src/routes/rooms/+page.svelte', 'rooms', 'clay/chat-bubble.webp'],
    ['../src/routes/federation/+page.svelte', 'federation', 'clay/chat-bubble.webp'],
    ['../src/routes/settings/+page.svelte', 'settings', 'clay/bulb.webp']
  ];
  for (const [path, name, asset] of cases) {
    const source = page(path);
    assert.ok(source.includes(`<PageHero art="${name}"`), `${path} passes its section logo to the hero`);
    assert.ok(!source.includes(asset), `${path} no longer imports ${asset}`);
  }
  for (const path of ['../src/routes/automations/+page.svelte', '../src/routes/automations/[id]/+page.svelte', '../src/routes/automations/[id]/runs/[runId]/+page.svelte']) {
    const source = page(path);
    assert.ok(source.includes('<SectionArt name="automations" />'), `${path} draws the automations logo inline`);
    assert.ok(!source.includes('automation-clay.svg'), `${path} no longer imports the old clay svg`);
  }
  const home = page('../src/routes/+page.svelte');
  assert.ok(home.includes('<SectionArt name="automations" size={38} />'), 'the overview automation panel uses the same logo');
  assert.ok(!home.includes('automation-clay.svg'));
});

test('the hero renders the inline logo (and keeps the img path for a raster icon)', () => {
  assert.match(hero, /import SectionArt from '\.\/SectionArt\.svelte';/);
  assert.match(hero, /import type \{ SectionArtName \} from '\.\/section-art\.ts';/);
  assert.match(hero, /\{#if art\}<span class="clay-icon section-art-hero"><SectionArt name=\{art\} \/><\/span>\{:else if icon\}<img class="clay-icon" src=\{icon\} alt="" \/>\{\/if\}/);
  const automationCss = readFileSync(new URL('../src/lib/automation.css', import.meta.url), 'utf8');
  assert.match(automationCss, /\.automation-workspace \.clay-icon\.section-art-hero svg \{ width: 100%; height: 100%; \}/, 'the inline svg fills the hero icon box');
});

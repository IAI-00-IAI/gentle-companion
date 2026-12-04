// The catalogue emitter must be honest: it emits what the catalogue holds, it says what
// it skipped, and it refuses a theme whose shape changed. These tests pin all three,
// because the failure mode this replaces is a hand-copied colour drifting in silence.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error - the generator is a .mjs tool with no type declarations
import { renderCatalogue } from '../tools/theme-catalogue.mjs';

/** A minimal catalogue theme shaped like gentle-shell's. */
function theme(name: string, vars: Record<string, string>): string {
  return JSON.stringify({ name, vars, colors: {}, export: {} });
}

function catalogue(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, `${name}.json`), body);
  return dir;
}

const FULL_VARS = {
  bg: '#060407', bgElement: '#100A0F', border: '#563040', text: '#F6EFF3',
  muted: '#A78E9B', dim: '#76616B', accent: '#F095C8', activePink: '#FFB1DD',
  selection: '#28121E', deepPink: '#C96AA2', warning: '#F2B86D', error: '#FF718F',
  toolPendingBg: '#100A0F',
};
const ALL = {
  'Gentleman-Cute': theme('Gentleman-Cute', FULL_VARS),
  Gentle: theme('Gentle', FULL_VARS),
  'Gentleman-Sexy': theme('Gentleman-Sexy', FULL_VARS),
};

test('an unconfigured build emits nothing, so the hand-written blocks stay authoritative', () => {
  assert.equal(renderCatalogue(undefined), '');
  assert.equal(renderCatalogue(''), '');
});

test('every catalogue theme becomes one data-catalogue block, with the mapped tokens', () => {
  const css = renderCatalogue(catalogue(ALL));
  // Two attributes, so the block wins on specificity: `[data-catalogue]` alone ties with
  // app.css's `[data-theme='dark']` and loses on order, because @import must come first.
  for (const selector of ['cute', 'gentle', 'sexy']) assert.ok(css.includes(`[data-theme='dark'][data-catalogue='${selector}']`), selector);
  assert.match(css, /\[data-theme='dark'\]\[data-catalogue='cute'\] \{\n {2}--bg: #060407;/);
  assert.ok(!/^\[data-catalogue=/m.test(css), 'a bare data-catalogue selector would lose the cascade');
  assert.match(css, /--accent: #F095C8;/);
  assert.match(css, /--accent-hover: #FFB1DD;/);
});

test('the generated file says it is generated, so nobody edits it by hand', () => {
  const css = renderCatalogue(catalogue(ALL));
  assert.match(css, /GENERATED from the gentle-shell theme catalogue/);
  assert.match(css, /do not edit by hand/);
});

test('a var the theme omits is skipped and named, so the Companion value stays explicable', () => {
  // Gentle really does lack activePink, deepPink and error in the catalogue.
  const { activePink, deepPink, error, ...gentleVars } = FULL_VARS;
  const dir = catalogue({ ...ALL, Gentle: theme('Gentle', gentleVars) });
  const css = renderCatalogue(dir);
  assert.match(css, /not in this theme, Companion value kept:.*--accent-hover.*--deep-pink.*--danger/);
  const gentleBlock = css.slice(css.indexOf("[data-catalogue='gentle']"));
  assert.ok(!gentleBlock.slice(0, gentleBlock.indexOf('}')).includes('--accent-hover: '), 'skipped token is not emitted');
});

test('a theme whose name does not match its file fails loudly instead of emitting the wrong palette', () => {
  const dir = catalogue({ ...ALL, 'Gentleman-Cute': theme('Something-Else', FULL_VARS) });
  assert.throws(() => renderCatalogue(dir), /expected name Gentleman-Cute, got Something-Else/);
});

test('a mapped var that is no longer a colour fails loudly instead of emitting a broken declaration', () => {
  const dir = catalogue({ ...ALL, 'Gentleman-Cute': theme('Gentleman-Cute', { ...FULL_VARS, accent: 'not-a-colour' }) });
  assert.throws(() => renderCatalogue(dir), /is not a colour/);
});

test('a missing catalogue file fails loudly, never a silent half-emitted palette', () => {
  const dir = catalogue({ 'Gentleman-Cute': ALL['Gentleman-Cute'] });
  assert.throws(() => renderCatalogue(dir), /ENOENT|no such file/i);
});

test('CI without a catalogue fails loudly instead of building an empty stylesheet', async () => {
  // The CLI must exit non-zero when no catalogue resolves: a green build with no
  // catalogue is exactly the silent drift this generator exists to prevent.
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { copyFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'ci-nocat-'));
  mkdirSync(join(dir, 'tools'), { recursive: true });
  copyFileSync(join(import.meta.dirname, '..', 'tools', 'theme-catalogue.mjs'), join(dir, 'tools', 'theme-catalogue.mjs'));
  assert.throws(
    () => execFileSync(process.execPath, [join(dir, 'tools', 'theme-catalogue.mjs')], { env: { ...process.env, GENTLE_PI_THEMES: '' }, stdio: 'pipe' }),
    (error: { status?: number }) => error.status === 1,
  );
});

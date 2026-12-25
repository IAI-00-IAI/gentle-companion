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
  bg: '#060407', bgPanel: '#100A0F', bgElement: '#100A0F', bgSubtle: '#100A0F',
  userMessageBg: '#2A1523', border: '#563040', text: '#F6EFF3',
  muted: '#A78E9B', dim: '#76616B', accent: '#F095C8', activePink: '#FFB1DD',
  selection: '#28121E', deepPink: '#C96AA2', warning: '#F2B86D', error: '#FF718F',
  green: '#7AA05A', blue: '#A9C7EE', toolPendingBg: '#100A0F',
  // Gentle names the var its --text-2 is read from (see SOURCE_OVERRIDES), so a fixture
  // for a theme called "Gentle" has to carry it.
  brightBlack: '#8394A3',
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

/** Gentle's own vars, which is the theme whose Companion defaults did not match. */
const GENTLE_VARS = {
  bg: '#06080f', bgPanel: '#06080f', bgElement: '#06080f', userMessageBg: '#161D2E',
  bgSubtle: '#0d0f14', border: '#313342', borderSubtle: '#232A40',
  text: '#F3F6F9', muted: '#5C6170', dim: '#5C6170', accent: '#E0C15A',
  brightBlack: '#8394A3', green: '#B7CC85', blue: '#7FB4CA', red: '#CB7C94',
  warning: '#DEBA87', selection: '#232A40', toolPendingBg: '#0d0f14',
  activePink: '#FFB1DD', deepPink: '#BF0F50',
};

/** The body of the block for `selector` in a rendered stylesheet. */
function block(css: string, selector: string): string {
  const start = css.indexOf(`[data-catalogue='${selector}']`);
  assert.ok(start > -1, `block ${selector} must exist`);
  return css.slice(start, css.indexOf('\n}', start));
}

test('the tokens the Companion used to leave on its own defaults are derived from the theme', () => {
  // Before this, only 14 tokens came from the catalogue and the rest kept app.css's
  // pink/Companion values, so a catalogue palette was only half applied.
  const css = renderCatalogue(catalogue({ ...ALL, Gentle: theme('Gentle', GENTLE_VARS) }));
  const gentle = block(css, 'gentle');
  const declared: Record<string, string> = {
    // Gentle sets bg, bgElement and bgPanel to the same #06080f, so there is no step in the
    // catalogue: the generator derives the two the custom palette uses (94% and 88% of the
    // background toward the theme's own text) -- see the surface tests below.
    '--surface': 'color-mix(in srgb, #06080f 94%, #F3F6F9)',
    '--surface-2': 'color-mix(in srgb, #06080f 88%, #F3F6F9)', // derived, not bgPanel
    '--surface-3': '#161D2E', // userMessageBg
    '--bg-sunken': '#0d0f14',
    '--field-bg': '#0d0f14',
    '--code-bg': '#0d0f14',
    '--border-strong': 'color-mix(in srgb, #313342 60%, #F3F6F9)',
    '--border-soft': 'color-mix(in srgb, #313342 40%, transparent)',
    '--accent-text': '#E0C15A',
    '--accent-soft': 'color-mix(in srgb, #E0C15A 12%, transparent)',
    '--accent-line': 'color-mix(in srgb, #E0C15A 38%, transparent)',
    '--dot-color': '#E0C15A',
    '--glow': '0 10px 30px color-mix(in srgb, #E0C15A 30%, transparent)',
    '--ok': '#B7CC85',
    '--ok-soft': 'color-mix(in srgb, #B7CC85 14%, transparent)',
    '--info': '#7FB4CA',
    '--info-soft': 'color-mix(in srgb, #7FB4CA 14%, transparent)',
    '--danger': '#CB7C94',
    '--danger-soft': 'color-mix(in srgb, #CB7C94 12%, transparent)',
    '--warning-soft': 'color-mix(in srgb, #DEBA87 14%, transparent)',
    '--diff-add': 'color-mix(in srgb, #B7CC85 12%, transparent)',
    '--diff-del': 'color-mix(in srgb, #CB7C94 12%, transparent)',
  };
  for (const [token, value] of Object.entries(declared)) {
    assert.ok(gentle.includes(`  ${token}: ${value};`), `${token} should be ${value}`);
  }
});

test('a theme whose panel colour is its page colour gets the two steps the custom palette derives', () => {
  // Ricardo, on Gentle: "el color de los botones no se distinguen del panel". The catalogue sets
  // bg, bgElement and bgPanel to one colour, so there is no step to copy: the generator derives
  // it from the theme's own background and text, at the custom palette's percentages.
  const gentle = block(renderCatalogue(catalogue({ ...ALL, Gentle: theme('Gentle', GENTLE_VARS) })), 'gentle');
  assert.ok(gentle.includes('  --surface: color-mix(in srgb, #06080f 94%, #F3F6F9);'), '--surface must be lifted off --bg');
  assert.ok(gentle.includes('  --surface-2: color-mix(in srgb, #06080f 88%, #F3F6F9);'), 'and the hover fill must differ from it');
  assert.match(gentle, /\/\* raised off the page: .+\*\//, 'the block must say why the value is not the catalogue hex');
  // Not "kept from the Companion block": it is emitted now, and saying otherwise would be a lie.
  const kept = gentle.slice(0, gentle.indexOf('--bg:'));
  assert.ok(!kept.includes('--surface'), `--surface must not be reported as skipped: ${kept}`);
});

test('a theme whose panel already differs from its page is emitted exactly as the catalogue gives it', () => {
  // Cute and Sexy raise bgElement to #100A0F over a #060407 page: the step exists, so the rule
  // must not fire and their output must stay byte-identical to the catalogue values.
  const css = renderCatalogue(catalogue(ALL));
  const cute = block(css, 'cute');
  assert.ok(cute.includes('  --surface: #100A0F;'), 'bgElement, untouched');
  assert.ok(cute.includes('  --surface-2: #100A0F;'), 'bgPanel, untouched');
  assert.doesNotMatch(cute, /raised off the page/, 'no lift on a theme that already has a step');
  assert.doesNotMatch(block(css, 'sexy'), /raised off the page/);
});

test('a semantic colour is read through the ref the theme names, not a hardcoded var', () => {
  // Gentleman-Cute has no `green`: its success colour is `mint`, and `colors.success`
  // is the map that says so (the fixture's `green` is a different colour, so this only
  // passes when the map is read). Reading the map is what lets every catalogue theme get
  // its own status colours instead of the Companion pinks-of-last-resort.
  const vars = { ...FULL_VARS, mint: '#B4E7C7', error: '#FF718F' };
  const dir = catalogue({ ...ALL, 'Gentleman-Cute': JSON.stringify({ name: 'Gentleman-Cute', vars, colors: { success: 'mint', error: 'error' }, export: {} }) });
  const cute = block(renderCatalogue(dir), 'cute');
  assert.ok(cute.includes('  --ok: #B4E7C7;'), 'success must resolve through colors.success to mint');
  assert.ok(cute.includes('  --ok-soft: color-mix(in srgb, #B4E7C7 14%, transparent);'));
  assert.ok(cute.includes('  --danger-soft: color-mix(in srgb, #FF718F 12%, transparent);'));
});

test("the secondary text tier comes from a var that clears the readable floor", () => {
  // Gentle's `muted` is #5C6170: 3.24:1 on its own #06080f surface, which is why the
  // generated file was hand-fixed once. The override is a var, not a hex, so the value
  // still comes from the catalogue.
  const gentle = block(renderCatalogue(catalogue({ ...ALL, Gentle: theme('Gentle', GENTLE_VARS) })), 'gentle');
  assert.ok(gentle.includes('  --text-2: #8394A3;'), 'text-2 must come from brightBlack');
  assert.ok(!gentle.includes('--text-2: #5C6170'), 'the 3.24:1 muted grey must not be emitted');
  assert.match(gentle, /\/\* --text-2 from brightBlack, not muted: .+\*\//, 'the override must say what it skipped and why');
});

test('a source override whose var the theme no longer defines fails loudly', () => {
  const { brightBlack, ...withoutBrightBlack } = GENTLE_VARS;
  const dir = catalogue({ ...ALL, Gentle: theme('Gentle', withoutBrightBlack) });
  assert.throws(() => renderCatalogue(dir), /--text-2 source override names "brightBlack"/);
});

test('a var the theme omits is skipped and named; --accent-hover is derived from its accent instead', () => {
  // This test used to assert that a Gentle without activePink skipped --accent-hover and kept
  // the Companion's pink value. Ricardo: the primary button hover came out pink in every
  // theme; the fix derives --accent-hover from the theme's own accent toward its text when the
  // catalogue has no activePink. A token with no source and no derivation (--deep-pink, and
  // --danger in this fixture that removes `error` and carries no `red`) is still skipped and
  // named.
  const { activePink, deepPink, error, ...gentleVars } = FULL_VARS;
  const dir = catalogue({ ...ALL, Gentle: theme('Gentle', gentleVars) });
  const css = renderCatalogue(dir);
  assert.match(css, /not in this theme, Companion value kept:.*--deep-pink.*--danger/);
  assert.ok(!/Companion value kept:[^\n]*--accent-hover/.test(css), 'the derived token is not reported as kept');
  const gentleBlock = css.slice(css.indexOf("[data-catalogue='gentle']"));
  const body = gentleBlock.slice(0, gentleBlock.indexOf('}'));
  assert.match(body, /--accent-hover: color-mix\(in srgb, #F095C8 82%, #F6EFF3\);/, 'derived from the theme accent toward its text');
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

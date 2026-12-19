// Selection must be visible. The owner reported that you cannot tell what is selected, and
// the reason is measurable: the rule used `--accent-soft`, the accent at 12%, which
// composites to 1.24:1 against the dark surface and 1.17:1 against the light one. Nothing is
// "subtle" at that distance -- it is indistinguishable.
//
// The system already carried the answer in a token nobody consumed (`--selection`, present in
// app.css and in all three catalogue blocks). These tests pin the two properties that make a
// selection readable, so a later "harmonisation" cannot quietly return it to 1.2:1:
//
//   1. the selection is distinguishable from the surface behind it (>= 3:1, the WCAG 1.4.11
//      threshold for a visual indicator), and
//   2. the selected text is readable on top of it (>= 4.5:1, WCAG 1.4.3 for normal text).
//
// They read the real CSS so the numbers stay attached to the values that ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8');
const catalogue = readFileSync(new URL('../ui/src/catalogue.css', import.meta.url), 'utf8');

const luminance = (hex: string): number => {
  const h = hex.replace('#', '').slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const channel = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const ratio = (a: string, b: string): number => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

/**
 * The colour a declaration paints, as a hex: a plain `#hex`, or a `color-mix` of two hexes
 * flattened the way a browser composites it.
 *
 * The generated catalogue derives a surface with `color-mix` when a theme gives its panel and its
 * page the same colour (tools/theme-catalogue.mjs, SURFACE_STEPS), and a declaration this file
 * cannot resolve to a colour is a pair it would silently stop measuring.
 */
const resolveColour = (value: string): string => {
  const mixed = /^color-mix\(in srgb,\s*(#[0-9a-fA-F]{6})\s+([\d.]+)%,\s*(#[0-9a-fA-F]{6})\)$/.exec(value);
  if (!mixed) return value;
  const [, from, weight, to] = mixed;
  const share = Number(weight) / 100;
  const channels = (hex: string): number[] => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16));
  const [a, b] = [channels(from), channels(to)];
  return `#${a.map((channel, i) => Math.round(channel * share + b[i] * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
};

/** The last declaration of `token` inside `block`, which is the one that wins. */
const tokenIn = (css: string, block: string, token: string): string => {
  const start = css.indexOf(block);
  assert.ok(start > -1, `block ${block} must exist`);
  const end = css.indexOf('}', start);
  const body = css.slice(start, end);
  const match = [...body.matchAll(new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].pop();
  assert.ok(match, `--${token} must be declared in ${block}`);
  return match[1];
};

test('the selection rule uses the token the system already had, not the 12% tint', () => {
  const rule = app.slice(app.indexOf('::selection'), app.indexOf('}', app.indexOf('::selection')));
  assert.match(rule, /background:\s*var\(--selection\)/, 'the selection must paint --selection');
  assert.doesNotMatch(rule, /var\(--accent-soft\)/, 'the 12% tint is what made it invisible');
});

test('the dark selection is distinguishable from its surface and its text stays readable', () => {
  const surface = '#20161e';
  const selection = tokenIn(app, ':root,', 'selection');
  const ink = tokenIn(app, ':root,', 'accent-ink');
  assert.ok(ratio(selection, surface) >= 3, `selection vs surface is ${ratio(selection, surface).toFixed(2)}:1`);
  assert.ok(ratio(ink, selection) >= 4.5, `text vs selection is ${ratio(ink, selection).toFixed(2)}:1`);
});

test('the light selection is distinguishable from its surface and its text stays readable', () => {
  const surface = '#ffffff';
  const lightBlock = app.slice(app.indexOf("[data-theme='light']"));
  const selection = tokenIn(lightBlock, '{', 'selection');
  // The light theme overrides the selection ink: `--accent-ink` is a dark ink chosen for the
  // dark accent, and on #A8517E it gives 3.47:1. Read the ink the light rule actually sets,
  // so this test fails if someone removes the override and the dark ink leaks in.
  const override = app.slice(app.indexOf("[data-theme='light'] ::selection"));
  const ink = override
    .slice(override.indexOf('{'), override.indexOf('}'))
    .match(/color:\s*(#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(ink, 'the light theme must set the selection ink explicitly');
  assert.ok(ratio(selection, surface) >= 3, `selection vs surface is ${ratio(selection, surface).toFixed(2)}:1`);
  assert.ok(ratio(ink, selection) >= 4.5, `text vs selection is ${ratio(ink, selection).toFixed(2)}:1`);
});

test('every catalogue keeps a selection that clears both thresholds on its own surface', () => {
  const blocks = [...catalogue.matchAll(/\[data-theme='dark'\]\[data-catalogue='([a-z]+)'\]\s*\{([\s\S]*?)\n\}/g)];
  assert.ok(blocks.length >= 3, `expected the catalogue blocks, found ${blocks.length}`);
  for (const [, name, body] of blocks) {
    const read = (token: string): string => {
      const match = [...body.matchAll(new RegExp(`--${token}:\\s*([^;]+);`, 'g'))].pop();
      assert.ok(match, `${name} must declare --${token}`);
      return resolveColour(match[1].trim());
    };
    const selection = read('selection');
    const surface = read('surface');
    const ink = read('accent-ink');
    assert.ok(ratio(selection, surface) >= 3, `${name}: selection vs surface is ${ratio(selection, surface).toFixed(2)}:1`);
    assert.ok(ratio(ink, selection) >= 4.5, `${name}: text vs selection is ${ratio(ink, selection).toFixed(2)}:1`);
  }
});

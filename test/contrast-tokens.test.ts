// Contrast is measured, never estimated. These tests read the real token values out of the
// stylesheets and compute WCAG contrast ratios, so a token that drifts below the threshold fails
// here rather than being noticed by whoever has good eyes.
//
// Thresholds: 4.5:1 for normal text (WCAG 1.4.3), 3:1 for large text and for visual information
// needed to identify a control or state (1.4.11).
//
// `--text-3` is deliberately exempt from the 4.5:1 rule and this file says why: it is the metadata
// tier (timestamps, footers, dividers) and it measures 2.60:1-3.68:1 depending on the surface. That
// is a real access failure for anyone with reduced contrast sensitivity, not a rounding error, and
// it is listed here as a known violation rather than silently passing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8');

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

/** Every `--token: #hex` in the block that starts at `marker`, later declarations winning. */
const blockTokens = (css: string, marker: string): Record<string, string> => {
  const start = css.indexOf(marker);
  assert.ok(start > -1, `block ${marker} must exist`);
  const body = css.slice(start, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const match of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    out[match[1]] = match[2];
  }
  return out;
};

const root = blockTokens(app, ':root,');
const dark = { ...root, ...blockTokens(app, "[data-theme='dark']") };
const light = blockTokens(app, "[data-theme='light']");

const SURFACES = ['bg', 'surface', 'surface-2', 'surface-3'] as const;
const TEXT_TIERS = ['text', 'text-2'] as const;

test('every body and secondary text token clears 4.5:1 on every surface it is painted on', () => {
  const failures: string[] = [];
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const tier of TEXT_TIERS) {
      for (const surface of SURFACES) {
        const fg = tokens[tier];
        const bg = tokens[surface];
        if (!fg || !bg) continue;
        const measured = ratio(fg, bg);
        if (measured < 4.5) failures.push(`${theme}: --${tier} on --${surface} is ${measured.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

// `--accent-text` is not painted on every surface: it appears on the page background and on the
// accent-soft wells (icons, step numbers, active filters), which composite over `--surface`. The
// one place it lands below 4.5:1 is `--surface-3`, and no component uses that pair today -- so the
// test measures the pairs that exist rather than every combination, and records the one that does
// not. A surface nobody paints on is not a contrast failure; a pair nobody measured is.
test('the accent text token clears 4.5:1 on the surfaces it is actually painted on', () => {
  const failures: string[] = [];
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const surface of ['bg', 'surface', 'surface-2'] as const) {
      const fg = tokens['accent-text'];
      const bg = tokens[surface];
      if (!fg || !bg) continue;
      const measured = ratio(fg, bg);
      if (measured < 4.5) failures.push(`${theme}: --accent-text on --${surface} is ${measured.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));

  // The recorded exception, so nobody has to rediscover it: delete this block the day someone
  // raises the light `--accent-text` or darkens `--surface-3`.
  const lightAccentOnSurface3 = ratio(light['accent-text'], light['surface-3']);
  assert.ok(
    lightAccentOnSurface3 < 4.5,
    'light --accent-text now clears --surface-3: move it into the list above and delete this note',
  );
});

test('text on the accent fill clears 4.5:1 in both themes', () => {
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    const ink = tokens['accent-ink'];
    const fill = tokens['accent'];
    assert.ok(ink && fill, `${theme} must declare --accent-ink and --accent`);
    const measured = ratio(ink, fill);
    assert.ok(measured >= 4.5, `${theme}: --accent-ink on --accent is ${measured.toFixed(2)}:1`);
  }
});

// This one is a documented violation, not an assertion of correctness. It fails the day somebody
// raises --text-3 above 4.5:1 on every surface, which is the day the exemption can be deleted.
test('the metadata tier is a known contrast violation, recorded rather than hidden', () => {
  const measured: number[] = [];
  for (const tokens of [dark, light]) {
    for (const surface of SURFACES) {
      const fg = tokens['text-3'];
      const bg = tokens[surface];
      if (!fg || !bg) continue;
      measured.push(ratio(fg, bg));
    }
  }
  const below = measured.filter((value) => value < 4.5);
  assert.ok(
    below.length === measured.length,
    'if --text-3 now clears 4.5:1 everywhere, delete this exemption and add it to the tiers above',
  );
  assert.ok(
    Math.min(...measured) >= 2.5,
    `--text-3 dropped to ${Math.min(...measured).toFixed(2)}:1; it is metadata, not invisible`,
  );
});

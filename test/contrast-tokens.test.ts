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
//
// The second half of this file measures the pairs the first four tests did not reach: the focus
// indicator, the hover fill of the primary button, the sunken surfaces text is typed on, the status
// colours and the catalogue palettes. Where a pair is painted and still fails, it is recorded with
// its measured ratio instead of skipped, so the number stays attached to the value that ships.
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

test('the focus indicator clears 3:1 on the surfaces it is drawn on', () => {
  // `:focus-visible` draws a 2px `--accent` outline (app.css:232-236) around controls that sit on
  // the page background, on cards and on `--surface-2` rows, so those three are the adjacencies
  // WCAG 1.4.11 measures. The outline is the only thing that says "this is focused" for a keyboard
  // user, which is why it is held to 3:1 rather than to the text rule.
  const failures: string[] = [];
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const surface of ['bg', 'surface', 'surface-2'] as const) {
      const measured = ratio(tokens['accent'], tokens[surface]);
      if (measured < 3) failures.push(`${theme}: --accent on --${surface} is ${measured.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));

  // Recorded exception: the field's focus state does not use the outline. `.input:focus` recolours
  // the border to `--accent` on the `--bg-sunken` field (app.css:486-490), and in light that is
  // 2.89:1 -- below the 3:1 a focused control's boundary needs. Visible here, not skipped.
  const lightFocusBorder = ratio(light['accent'], light['bg-sunken']);
  assert.ok(
    lightFocusBorder < 3,
    `light --accent on --bg-sunken is now ${lightFocusBorder.toFixed(2)}:1: the focused field clears 3:1, so delete this note`,
  );
});

test('primary button text stays readable in its hover state', () => {
  // `.btn-primary:hover` swaps the fill to `--accent-hover` while the label keeps `--accent-ink`
  // (app.css:354-364), and `.btn-bento.primary:hover` does the same (app.css:439-447). The resting
  // pair is measured above; hover is not, and hover is exactly where a fill change hides the ink.
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    const measured = ratio(tokens['accent-ink'], tokens['accent-hover']);
    assert.ok(measured >= 4.5, `${theme}: --accent-ink on --accent-hover is ${measured.toFixed(2)}:1`);
  }
});

test('text inside a field clears 4.5:1 on the sunken surface it is typed on', () => {
  // Three pairs, three consumers: the value inside `.input`/`.textarea` (app.css:470-471), the
  // segmented control's resting label on its sunken track (app.css:525-537), and the composer,
  // whose textarea paints `--field-bg` and takes `--text` through `--term-text`
  // (ui/src/routes/sessions/[id]/+page.svelte:2133-2136, 1274).
  const pairs = [
    ['text', 'bg-sunken'],
    ['text-2', 'bg-sunken'],
    ['text', 'field-bg'],
  ] as const;
  const failures: string[] = [];
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const [fg, bg] of pairs) {
      const measured = ratio(tokens[fg], tokens[bg]);
      if (measured < 4.5) failures.push(`${theme}: --${fg} on --${bg} is ${measured.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));

  // Placeholders are the same metadata tier in a different place: `.input::placeholder` paints
  // `--text-3` on `--bg-sunken` (app.css:481-484), and the composer's placeholder does the same on
  // `--field-bg` (ui/src/routes/sessions/[id]/+page.svelte:2147 over 2133). Both are below 4.5:1 in
  // both themes, so they extend the `--text-3` record above instead of pretending to pass.
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const surface of ['bg-sunken', 'field-bg'] as const) {
      const measured = ratio(tokens['text-3'], tokens[surface]);
      assert.ok(
        measured < 4.5,
        `${theme}: the --text-3 placeholder on --${surface} is now ${measured.toFixed(2)}:1; fold it into the field test above and delete this note`,
      );
      assert.ok(
        measured >= 2.5,
        `${theme}: --text-3 on --${surface} fell to ${measured.toFixed(2)}:1; it is metadata, not invisible`,
      );
    }
  }
});

test('the danger and ok status colours clear 4.5:1 where they paint text', () => {
  // `--danger` paints the field error (app.css:514-517), the danger badge label on its own tint
  // (app.css:800-804), and the terminal's error lines, which take `--danger` through `--term-err`
  // on the `--code-bg` transcript (ui/src/routes/sessions/[id]/+page.svelte:1272-1286, 1515).
  // `--ok` paints the success toast label on `--surface` (ui/src/routes/+layout.svelte:720-722) and
  // the terminal's success lines on `--code-bg` (same file, 1519).
  const pairs = [
    ['danger', 'surface'],
    ['danger', 'surface-2'],
    ['danger', 'code-bg'],
    ['ok', 'surface'],
    ['ok', 'code-bg'],
  ] as const;
  const failures: string[] = [];
  for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const [fg, bg] of pairs) {
      const measured = ratio(tokens[fg], tokens[bg]);
      if (measured < 4.5) failures.push(`${theme}: --${fg} on --${bg} is ${measured.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));

  // Recorded exceptions, all in the light theme and all in the diff header: the two change-count
  // chips keep their status colour while the header darkens on hover, and `--ok` is already close
  // on the resting `--surface-2` chip fill. Measured today: 4.40, 4.01 and 4.49:1.
  for (const [fg, bg] of [['ok', 'surface-2'], ['ok', 'surface-3'], ['danger', 'surface-3']] as const) {
    const measured = ratio(light[fg], light[bg]);
    assert.ok(
      measured < 4.5,
      `light --${fg} on --${bg} is now ${measured.toFixed(2)}:1: move it into the list above and delete this note`,
    );
  }
});

test('the warning tier is a known contrast failure in the light theme, recorded rather than hidden', () => {
  // `--warning` is declared once, in the dark palette (app.css:54). The light block (app.css:85-125)
  // never overrides it, so in light mode the dark #e0c27a lands on paper: 1.73:1 on `--surface`,
  // 1.57:1 on `--surface-2`. It paints the diff warning line
  // (ui/src/routes/sessions/[id]/+page.svelte:980) inside the review panel, whose body is
  // `--surface` (same file, 2005-2007). A skip on a missing token would hide exactly this, so the
  // inherited value is measured on purpose.
  const warning = root['warning'];
  assert.ok(warning, ':root must declare --warning');
  for (const surface of ['bg', 'surface', 'surface-2'] as const) {
    const measured = ratio(warning, dark[surface]);
    assert.ok(measured >= 4.5, `dark: --warning on --${surface} is ${measured.toFixed(2)}:1`);
  }

  assert.equal(
    light['warning'],
    undefined,
    'the light block now declares --warning: measure it, then delete this note',
  );
  const onPaper = ['bg', 'surface', 'surface-2'].map((surface) => ratio(warning, light[surface]));
  assert.ok(
    Math.max(...onPaper) < 4.5,
    `light --warning now clears 4.5:1 (${Math.max(...onPaper).toFixed(2)}:1): add it to the assertions above and delete this note`,
  );
  assert.ok(
    Math.min(...onPaper) >= 1.4,
    `light --warning dropped to ${Math.min(...onPaper).toFixed(2)}:1; it must at least stay distinguishable from the surface`,
  );
});

test('every catalogue keeps body and secondary text readable on its own surface', () => {
  // The catalogue blocks (ui/src/catalogue.css) are separate palettes applied over app.css, and only
  // the selection rule was ever measured in them. The body and secondary tiers were not, so a
  // catalogue whose muted grey is too light shipped unmeasured.
  const blocks = [...catalogue.matchAll(/\[data-theme='dark'\]\[data-catalogue='([a-z]+)'\]\s*\{([\s\S]*?)\n\}/g)];
  assert.ok(blocks.length >= 3, `expected the catalogue blocks, found ${blocks.length}`);

  // Recorded violation: `gentle` sets `--text-2` and `--text-3` to the same #5C6170, which on its
  // #06080f surface measures 3.24:1 -- the secondary tier is as unreadable as the metadata one.
  const known = new Set(['gentle:--text-2']);
  const failures: string[] = [];
  for (const [, name, body] of blocks) {
    const read = (token: string): string => {
      const match = [...body.matchAll(new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].pop();
      assert.ok(match, `${name} must declare --${token}`);
      return match[1];
    };
    for (const tier of ['text', 'text-2'] as const) {
      const measured = ratio(read(tier), read('surface'));
      if (known.has(`${name}:--${tier}`)) {
        assert.ok(
          measured < 4.5,
          `${name}: --${tier} now clears 4.5:1 on its surface: move it into the measured list and delete this note`,
        );
        continue;
      }
      if (measured < 4.5) failures.push(`${name}: --${tier} on --surface is ${measured.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

/**
 * A palette the person sets themselves ("Personalizada"), the fifth option in
 * Settings alongside the gentle-shell catalogue palettes.
 *
 * Why this is data and not a catalogue block: the built-in palettes are shipped
 * CSS keyed by `[data-catalogue='...']`, and a palette nobody has chosen yet cannot
 * be a stylesheet. So a custom palette is a JSON map of token -> hex in
 * localStorage, painted as inline custom properties on <html>. Inline properties
 * outrank every stylesheet rule, which is what lets it override a token app.css
 * also declares, and clearing them restores whatever palette is underneath.
 *
 * This module is the only place that knows the palette's SHAPE: the store writes it
 * and the Settings page edits it. app.html cannot import anything before first paint,
 * so the pre-paint script there repeats the same shape rules and points here.
 */

/** `pi-companion-...` like the theme, catalogue and density keys. */
export const CUSTOM_PALETTE_KEY = 'pi-companion-custom-palette';

/**
 * One editable token: the CSS property, and the Companion dark value it replaces,
 * which is the colour a colour input starts from (and what clearing it reveals).
 */
export interface PaletteField {
  readonly token: string;
  readonly base: string;
}

/**
 * The small set worth offering. Every token here is one a person can judge on
 * screen; tokens derived from them (--accent-soft, --glow, --border-strong,
 * --selection...) stay derived, so the palette cannot be edited into something
 * that contradicts itself. Order is the order Settings lists them.
 */
export const CUSTOM_PALETTE_FIELDS: readonly PaletteField[] = [
  { token: '--bg', base: '#1a1218' },
  { token: '--surface', base: '#20161e' },
  { token: '--border', base: '#342230' },
  { token: '--text', base: '#F6EFF3' },
  { token: '--text-2', base: '#A78E9B' },
  { token: '--accent', base: '#F095C8' },
  { token: '--accent-ink', base: '#28121E' },
];

/** token -> hex, only for the tokens above. */
export type CustomPalette = Partial<Record<string, string>>;

/**
 * `#rgb` or `#rrggbb`. A colour input only produces the latter; the short form is
 * accepted because that is what a hand-edited value looks like, and alpha is
 * refused because it is not a `<input type="color">` value and a translucent
 * background token would let the palette underneath show through.
 */
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const TOKENS = new Set(CUSTOM_PALETTE_FIELDS.map((field) => field.token));

/**
 * Reads a stored palette. Anything this build cannot paint -- an unknown token, a
 * value that is not a colour, a non-string, JSON that is not an object -- is
 * dropped rather than thrown: localStorage survives releases, so a stale key must
 * degrade to the default palette instead of breaking the app.
 */
export function parseCustomPalette(raw: string | null | undefined): CustomPalette {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const palette: CustomPalette = {};
  for (const [token, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!TOKENS.has(token)) continue;
    if (typeof value !== 'string' || !HEX.test(value)) continue;
    palette[token] = value;
  }
  return palette;
}

/**
 * Writes the palette onto an element, and removes every property it does not hold.
 * One call is both apply and clear: switching to a built-in palette passes `{}` and
 * the custom properties disappear, so a stale override cannot outlive the choice.
 */
export function applyCustomPalette(
  element: { style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } },
  palette: CustomPalette,
): void {
  for (const field of CUSTOM_PALETTE_FIELDS) {
    const value = palette[field.token];
    if (value) element.style.setProperty(field.token, value);
    else element.style.removeProperty(field.token);
  }
}

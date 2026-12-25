/**
 * The palettes a person sets themselves ("Personalizada"), the fifth option in Settings
 * alongside the gentle-shell catalogue palettes.
 *
 * Why this is data and not a catalogue block: the built-in palettes are shipped CSS keyed by
 * `[data-catalogue='...']`, and a palette nobody has chosen yet cannot be a stylesheet. So a
 * custom palette is a JSON map of token -> hex in localStorage, painted as inline custom
 * properties on <html>. Inline properties outrank every stylesheet rule, which is what lets it
 * override a token app.css also declares, and clearing them restores whatever palette is
 * underneath.
 *
 * Ricardo: "Falta la opción de poder nombrar y añadir la paleta que se personaliza". So there is
 * a LIBRARY of named palettes, not one: `CUSTOM_PALETTES_KEY` holds the array and
 * `CUSTOM_PALETTE_ACTIVE_KEY` the id of the one in force. The single palette that shipped
 * before is `CUSTOM_PALETTE_KEY`; it is read once, migrated into the first named palette and
 * never written again, so nobody loses the colours they had chosen.
 *
 * Each palette also declares the theme it is for (`PaletteMode`) and paints only there, which is
 * what lets "mi paleta oscura" and "mi paleta clara" exist side by side instead of one palette
 * that had to be rebuilt every time the theme changed.
 *
 * A palette also remembers the colours it STARTED from (`seed`): the ones captured from the
 * palette on screen when "Personalizada" is first selected, or the copy an added palette was made
 * from. "Reset token" and "restore defaults" go back to that starting point, so a palette cloned
 * from Gentle returns to Gentle instead of to the hardcoded Companion base.
 *
 * This module is the only place that knows the palette's SHAPE, and every operation here is a
 * pure function over that shape: the store writes it and the Settings page edits it. app.html
 * cannot import anything before first paint, so the pre-paint script there repeats the same
 * shape rules and points here.
 */

/** One token map, in force. `pi-companion-...` like the theme, catalogue and density keys. */
export const CUSTOM_PALETTE_KEY = 'pi-companion-custom-palette';

/** The library: `[{ id, name, tokens }]`, in the order the person made them. */
export const CUSTOM_PALETTES_KEY = 'pi-companion-custom-palettes';

/** The `id` of the palette painted and edited. */
export const CUSTOM_PALETTE_ACTIVE_KEY = 'pi-companion-custom-palette-active';


/**
 * One editable token: the CSS property, and the Companion dark value it replaces,
 * which is the colour a colour input starts from when the palette holds none (and what
 * clearing it reveals). A palette seeded from the one on screen starts from its own seed.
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
 *
 * `--danger` and `--ok` are here because the buttons are painted with them:
 * without a field, a custom palette kept Companion's pink error and green success
 * next to colours the person had replaced. Ricardo: "le falta poder personalizar
 * los botones".
 */
export const CUSTOM_PALETTE_FIELDS: readonly PaletteField[] = [
  { token: '--bg', base: '#1a1218' },
  { token: '--surface', base: '#20161e' },
  { token: '--border', base: '#342230' },
  { token: '--text', base: '#F6EFF3' },
  { token: '--text-2', base: '#A78E9B' },
  { token: '--text-3', base: '#76616B' },
  { token: '--accent', base: '#F095C8' },
  { token: '--accent-ink', base: '#28121E' },
  { token: '--danger', base: '#FF718F' },
  { token: '--ok', base: '#b4e7c7' },
];

/** token -> hex, only for the editable tokens above. Derived tokens are never stored. */
export type CustomPalette = Partial<Record<string, string>>;

/**
 * `#rgb`, `#rrggbb`, an opaque `rgb(r, g, b)` / `rgb(r g b)`, or the `color(srgb r g b)` form
 * Chromium computes for a `color-mix()` (Gentle's --surface) -> lowercase `#rrggbb`, the only form
 * a `<input type="color">` shows. `undefined` for anything else: a computed custom property can
 * stay a `color-mix()` expression, which is not a colour this module stores.
 */
export function colourToHex(value: string): string | undefined {
  const trimmed = value.trim();
  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(trimmed);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join('') : hex[1];
    return `#${digits.toLowerCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)$/.exec(trimmed);
  if (rgb) {
    const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
    if (channels.some((channel) => channel > 255)) return undefined;
    return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  }
  // Chromium serialises a resolved color-mix(in srgb, …) as `color(srgb 0.079 0.087 0.114)`, with
  // channels 0..1 (or percentages). Without this, Gentle's --surface was the one editable token
  // that never seeded (Ricardo, 19 dic).
  const srgb = /^color\(\s*srgb\s+([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/.exec(trimmed);
  if (!srgb) return undefined;
  if (srgb[4] !== undefined) {
    const alpha = srgb[4].endsWith('%') ? Number(srgb[4].slice(0, -1)) / 100 : Number(srgb[4]);
    if (!(alpha >= 1)) return undefined;
  }
  const channels = [srgb[1], srgb[2], srgb[3]].map((part) => {
    const value = part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part);
    return Math.round(Math.min(1, Math.max(0, value)) * 255);
  });
  if (channels.some((channel) => Number.isNaN(channel))) return undefined;
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The nine editable colours as the document currently shows them, ready to store. `read` returns
 * a token's computed value and `resolve` what the browser computed for a value that is not a
 * plain colour -- Gentle's --surface is a `color-mix()`, so storing the expression would break
 * the colour input and the next load's validation. Pure: the store supplies both callbacks, the
 * tests supply the browser.
 *
 * A token the document does not define is left out rather than guessed, and so is a value that
 * is not a colour this build can paint.
 */
export function paletteInForce(
  read: (token: string) => string,
  resolve: (value: string) => string,
): CustomPalette {
  const colours: CustomPalette = {};
  for (const field of CUSTOM_PALETTE_FIELDS) {
    const declared = read(field.token).trim();
    if (!declared) continue;
    const hex = colourToHex(declared) ?? colourToHex(resolve(declared));
    if (hex) colours[field.token] = hex;
  }
  return colours;
}

/**
 * The colour in force for a token when the person has not set it: the Companion
 * value, which is also what clearing the token reveals.
 */
const BASE_COLOUR: Readonly<Record<string, string>> = Object.fromEntries(
  CUSTOM_PALETTE_FIELDS.map((field) => [field.token, field.base]),
);

/** Shorthand for the `color-mix` shape catalogue.css already uses. */
const tint = (colour: string, percent: number, toward: string): string =>
  `color-mix(in srgb, ${colour} ${percent}%, ${toward})`;

/**
 * One token that is not editable but follows one that is: the editable token it
 * derives from, and how its value is built from the palette.
 */
export interface DerivedToken {
  readonly token: string;
  readonly source: string;
  readonly formula: (source: string, palette: CustomPalette) => string;
}

/**
 * Everything derived from the editable tokens, in the percentages the catalogue
 * generator uses for the built-in palettes. Without this the set colours were
 * written inline while every tint kept the Companion pink, so buttons, glows and
 * selection contradicted the palette the person had chosen.
 *
 * A rule only fires when its source is set: a palette that leaves --border alone
 * keeps whatever border the base palette already put in force. app.html cannot
 * import this module before first paint, so its pre-paint script repeats the same
 * table; ui/tests/custom-palette.test.ts runs that script and fails when the two
 * disagree.
 */
export const CUSTOM_PALETTE_DERIVED: readonly DerivedToken[] = [
  { token: '--accent-soft', source: '--accent', formula: (accent) => tint(accent, 12, 'transparent') },
  { token: '--accent-line', source: '--accent', formula: (accent) => tint(accent, 38, 'transparent') },
  // The accent itself, as in every catalogue palette. A formula cannot know whether the
  // person wants an accent that reads as text; shifting it silently would not be the colour
  // they picked, so this stays honest and the contrast it lands on is their choice.
  // The hover fill of the primary buttons (`.btn-primary:hover`, `.btn-bento.primary:hover`).
  // Without it the hover kept the Companion pink whatever accent the palette set, so a yellow
  // or green palette turned pink on hover; derived from the accent toward the text, the way a
  // lighter active tone reads (82% accent, like the catalogue palettes).
  { token: '--accent-hover', source: '--accent', formula: (accent, palette) => tint(accent, 82, inForce(palette, '--text')) },
  { token: '--accent-text', source: '--accent', formula: (accent) => accent },
  { token: '--dot-color', source: '--accent', formula: (accent) => accent },
  { token: '--glow', source: '--accent', formula: (accent) => `0 10px 30px ${tint(accent, 30, 'transparent')}` },
  { token: '--selection', source: '--accent', formula: (accent) => accent },

  // Two raised steps toward the text, so chosen panels keep their order instead of
  // colliding with the background they sit on.
  { token: '--surface-2', source: '--surface', formula: (surface, palette) => tint(surface, 94, inForce(palette, '--text')) },
  { token: '--surface-3', source: '--surface', formula: (surface, palette) => tint(surface, 88, inForce(palette, '--text')) },
  // The wells text is typed into sink toward black, the way app.css sinks them.
  { token: '--field-bg', source: '--surface', formula: (surface) => tint(surface, 62, '#000000') },
  { token: '--bg-sunken', source: '--bg', formula: (bg) => tint(bg, 72, '#000000') },
  { token: '--code-bg', source: '--bg', formula: (bg) => tint(bg, 85, '#000000') },

  // The strong border lifts toward the text; the soft one is the same colour at 40%.
  { token: '--border-strong', source: '--border', formula: (border, palette) => tint(border, 60, inForce(palette, '--text')) },
  { token: '--border-soft', source: '--border', formula: (border) => tint(border, 40, 'transparent') },

  // Status tints and the diff fills, at the catalogue percentages. --warning and --info have
  // no field -- nothing paints a button with them -- so their soft tints keep the base values
  // and get no rule here: a rule whose source can never be set is a claim this table cannot
  // keep.
  { token: '--danger-soft', source: '--danger', formula: (danger) => tint(danger, 12, 'transparent') },
  { token: '--diff-del', source: '--danger', formula: (danger) => tint(danger, 12, 'transparent') },
  { token: '--ok-soft', source: '--ok', formula: (ok) => tint(ok, 14, 'transparent') },
  { token: '--diff-add', source: '--ok', formula: (ok) => tint(ok, 12, 'transparent') },
];

/** What a token resolves to while this palette is applied. */
function inForce(palette: CustomPalette, token: string): string {
  return palette[token] ?? BASE_COLOUR[token];
}

/**
 * token -> value for every derived token whose source the person set. Pure, so the
 * table can be asserted without a document; `applyCustomPalette` is its only caller
 * outside tests.
 */
export function derivedCustomTokens(palette: CustomPalette): Record<string, string> {
  const derived: Record<string, string> = {};
  for (const rule of CUSTOM_PALETTE_DERIVED) {
    const source = palette[rule.source];
    if (source) derived[rule.token] = rule.formula(source, palette);
  }
  return derived;
}

/**
 * `#rgb` or `#rrggbb`. A colour input only produces the latter; the short form is
 * accepted because that is what a hand-edited value looks like, and alpha is
 * refused because it is not a `<input type="color">` value and a translucent
 * background token would let the palette underneath show through.
 */
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const TOKENS = new Set(CUSTOM_PALETTE_FIELDS.map((field) => field.token));

// Derived tokens are deliberately absent from TOKENS: they are recomputed from the
// editable ones, so a stored --accent-soft would only be a value that no longer follows
// its source.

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
  return sanitiseTokens(parsed);
}

/**
 * The token filter both parsers share: the one place that decides which token/colour pairs
 * survive, so a palette read out of the library cannot accept more than one read out of the
 * old key.
 */
function sanitiseTokens(parsed: unknown): CustomPalette {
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
 * the custom properties -- the set ones and the derived ones -- disappear, so a stale
 * override cannot outlive the choice.
 */
export function applyCustomPalette(
  element: { style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } },
  palette: CustomPalette,
): void {
  const derived = derivedCustomTokens(palette);
  for (const field of CUSTOM_PALETTE_FIELDS) {
    const value = palette[field.token];
    if (value) element.style.setProperty(field.token, value);
    else element.style.removeProperty(field.token);
  }
  for (const rule of CUSTOM_PALETTE_DERIVED) {
    const value = derived[rule.token];
    if (value) element.style.setProperty(rule.token, value);
    else element.style.removeProperty(rule.token);
  }
}

/**
 * Which theme a palette is for. A palette only paints in the theme it declares: a dark palette's
 * colours are unreadable on the light page and the other way round, and Ricardo asked for both to
 * be possible ("mi paleta oscura" and "mi paleta clara") instead of one palette that had to be
 * rebuilt every time the theme changed.
 */
export type PaletteMode = 'dark' | 'light';

/** One named palette: the name the list shows, the theme it is for, and the colours it holds. */
export interface NamedCustomPalette {
  readonly id: string;
  readonly name: string;
  readonly mode: PaletteMode;
  readonly tokens: CustomPalette;
  /**
   * The colours this palette started from, when it has one: the palette on screen when it was
   * seeded, or the copy an added palette was made from. Absent for a palette that was never
   * seeded (fresh before the first selection, or migrated from the single palette that shipped
   * before the library), where reset clears the token instead.
   */
  readonly seed?: CustomPalette;
}

/**
 * Every palette the person saved, plus the one in force. There is always at least one
 * palette: the Settings list and the delete action rely on that, and so does the pre-paint
 * script, which has nothing to paint when the library is empty.
 */
export interface CustomPaletteLibrary {
  readonly palettes: readonly NamedCustomPalette[];
  readonly activeId: string;
}

/**
 * What an id may look like. Ids are generated by `newPaletteId` below but read back from
 * storage, where a hand-edited value must not reach `dataset` or an array index.
 */
const ID = /^[a-z0-9-]{1,32}$/i;

/**
 * An id nothing in the library uses. Deliberately derived from the ids in force instead of a
 * clock or a random source: the same library always yields the same next id, so the store is
 * deterministic and a test can say what it expects.
 */
export function newPaletteId(palettes: readonly NamedCustomPalette[]): string {
  const taken = new Set(palettes.map((palette) => palette.id));
  for (let n = 1; ; n += 1) {
    if (!taken.has(`p-${n}`)) return `p-${n}`;
  }
}

/**
 * A name no palette in the library already shows: the base, else "base 2", "base 3"... So an
 * added palette is never two identical rows in the list, and the base itself is the translated
 * default ("Custom" / "Personalizada") the store passes in.
 */
export function uniquePaletteName(palettes: readonly NamedCustomPalette[], base: string): string {
  const taken = new Set(palettes.map((palette) => palette.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** One entry of the stored array, or nothing when it is not a palette this build can paint. */
function parsePaletteEntry(entry: unknown): NamedCustomPalette | undefined {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  const { id, name, mode, tokens, seed } = entry as Record<string, unknown>;
  if (typeof id !== 'string' || !ID.test(id)) return undefined;
  if (typeof name !== 'string' || name.trim() === '') return undefined;
  // A palette with no mode has no theme it may paint in. Dropped rather than guessed: painting
  // a light palette in the dark theme is exactly what the mode exists to prevent, and the entry
  // can be re-added in Settings.
  if (mode !== 'dark' && mode !== 'light') return undefined;
  // The seed is optional and validated like the tokens: an entry this build cannot paint cannot
  // become a starting point either, and an empty one means "no seed" rather than "seed of nothing".
  return { id, name: name.trim(), mode, tokens: sanitiseTokens(tokens), ...seedOf(sanitiseTokens(seed)) };
}

/** The `seed` field for a palette that started from `colours`, or nothing when it started empty. */
function seedOf(colours: CustomPalette): { seed?: CustomPalette } {
  return Object.keys(colours).length > 0 ? { seed: { ...colours } } : {};
}

/**
 * Reads `CUSTOM_PALETTES_KEY`. Same rule as a single palette: an entry this build cannot
 * paint -- no id, no name, a duplicate id, not an object -- is dropped, and a broken value
 * degrades to "no library" rather than throwing inside Settings. A dropped entry costs the
 * person one palette they can re-add; a throw costs them the screen.
 */
export function parsePaletteLibrary(raw: string | null | undefined): NamedCustomPalette[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const palettes: NamedCustomPalette[] = [];
  const ids = new Set<string>();
  for (const entry of parsed) {
    const palette = parsePaletteEntry(entry);
    // A duplicate id would paint one palette and edit the other, so the later one is dropped.
    if (!palette || ids.has(palette.id)) continue;
    ids.add(palette.id);
    palettes.push(palette);
  }
  return palettes;
}

/** What the three storage keys hold, as strings, before anything has been interpreted. */export interface StoredPaletteLibrary {
  readonly palettes: string | null | undefined;
  readonly active: string | null | undefined;
  /** The single palette shipped before the library existed. Migrated, never written. */
  readonly legacy?: string | null | undefined;
}

/**
 * The library in force, in this order:
 *
 *   1. the stored library, if any entry survived parsing;
 *   2. else the old single palette, migrated into one named palette -- "sin perder los colores
 *      que el usuario ya eligió", so an upgrade does not reset every colour;
 *   3. else one empty palette, because Settings needs something to name and paint.
 *
 * An active id that no longer names a palette falls back to the first one rather than leaving
 * the app with nothing to paint.
 *
 * The migrated palette is DARK: the single palette this replaced was only ever painted in the
 * dark theme (both the store and the pre-paint script gated it on `dark`), so that is the mode
 * its colours were chosen for. A fresh palette takes `defaultMode`, which the store passes as
 * the theme the person is looking at.
 */
export function resolvePaletteLibrary(
  stored: StoredPaletteLibrary,
  defaultName: string,
  defaultMode: PaletteMode = 'dark',
): CustomPaletteLibrary {
  const palettes = parsePaletteLibrary(stored.palettes);
  if (palettes.length === 0) {
    const legacy = typeof stored.legacy === 'string' && stored.legacy !== '';
    palettes.push({
      id: newPaletteId(palettes),
      name: defaultName,
      mode: legacy ? 'dark' : defaultMode,
      tokens: parseCustomPalette(stored.legacy),
    });
  }
  const active = stored.active;
  const activeId = palettes.some((palette) => palette.id === active) ? (active as string) : palettes[0].id;
  return { palettes, activeId };
}

/** The storage strings for a library: what the store writes, and nothing else. */
export function serialisePaletteLibrary(library: CustomPaletteLibrary): { palettes: string; active: string } {
  return { palettes: JSON.stringify(library.palettes), active: library.activeId };
}

/** The palette in force, which is the one every edit below touches. */
export function activePalette(library: CustomPaletteLibrary): NamedCustomPalette | undefined {
  return library.palettes.find((palette) => palette.id === library.activeId);
}

/** The library with the active palette's tokens replaced; a no-op when there is none. */
function withTokens(library: CustomPaletteLibrary, tokens: CustomPalette): CustomPaletteLibrary {
  return {
    activeId: library.activeId,
    palettes: library.palettes.map((palette) =>
      palette.id === library.activeId ? { ...palette, tokens } : palette,
    ),
  };
}

/**
 * Adds a palette carrying a copy of the active one's colours, and selects it.
 *
 * A copy rather than an empty set: the usual reason to add one is to try a variation of the
 * palette on screen, and an empty palette looks exactly like the Companion defaults -- the
 * person would have to rebuild the nine colours before seeing any difference. `name` comes from
 * the store, which passes the translated default run through `uniquePaletteName`, and `mode` is
 * the theme the person is looking at.
 */
export function addPalette(
  library: CustomPaletteLibrary,
  name: string,
  mode: PaletteMode,
): CustomPaletteLibrary {
  const tokens = { ...(activePalette(library)?.tokens ?? {}) };
  const palette: NamedCustomPalette = {
    id: newPaletteId(library.palettes),
    name: name.trim(),
    mode,
    tokens,
    // The copy is where this palette starts from too, so "restore defaults" on it returns to
    // the colours it was made with rather than throwing them away.
    ...seedOf(tokens),
  };
  return { palettes: [...library.palettes, palette], activeId: palette.id };
}

/** Same colours, same tokens — the comparison that tells a pristine palette from an edited one. */
function sameTokens(a: CustomPalette, b: CustomPalette): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

/**
 * Seeds the active palette from the palette that was in force.
 * Ricardo: "cuando seleccionamos personalizada los valores por defecto que se muestran fueran
 * los de la paleta que está en uso". A palette the person has NOT edited -- empty, or still equal
 * to the seed it was last seeded from -- is re-seeded every time «Personalizada» is chosen, so
 * picking Cute and then Custom starts from Cute, not from whatever seeded it first. Once a colour
 * is edited (tokens differ from the seed), the person's colours win and seeding leaves it alone.
 * A library with nothing to seed from is returned as is.
 */
export function seedPalette(library: CustomPaletteLibrary, colours: CustomPalette): CustomPaletteLibrary {
  const active = activePalette(library);
  if (!active) return library;
  const empty = Object.keys(active.tokens).length === 0;
  // A palette with no seed (migrated from the single-palette era, or written before seeds existed)
  // has no edit history to protect: it follows the palette in force like an empty one. A seed with
  // tokens different from it means the person edited a colour, and that palette is left alone.
  const pristine = empty || active.seed === undefined || sameTokens(active.tokens, active.seed);
  if (!pristine) return library;
  const seed = sanitiseTokens(colours);
  if (Object.keys(seed).length === 0) return library;
  return {
    activeId: library.activeId,
    palettes: library.palettes.map((palette) =>
      palette.id === library.activeId ? { ...palette, tokens: { ...seed }, seed: { ...seed } } : palette,
    ),
  };
}

/**
 * The theme a palette is for, changed. Without this a palette created in the wrong theme could
 * never be used, and the mismatch note would have nothing to offer.
 */
export function setPaletteMode(
  library: CustomPaletteLibrary,
  id: string,
  mode: PaletteMode,
): CustomPaletteLibrary {
  if (mode !== 'dark' && mode !== 'light') return library;
  return {
    activeId: library.activeId,
    palettes: library.palettes.map((palette) => (palette.id === id ? { ...palette, mode } : palette)),
  };
}

/**
 * Whether a palette is painted right now. One rule, used by the store: a palette only applies in
 * the theme it declares, so a dark palette in the light theme paints nothing (and the Settings
 * page says which theme the active palette is for, so the reader knows why).
 */
export function paletteAppliesIn(palette: NamedCustomPalette | undefined, dark: boolean): palette is NamedCustomPalette {
  return palette !== undefined && palette.mode === (dark ? 'dark' : 'light');
}

/**
 * Renames one palette. An empty name is ignored: every row in the list is a name, so a palette
 * without one could not be picked or deleted. The id is kept, so the selection survives it.
 */
export function renamePalette(library: CustomPaletteLibrary, id: string, name: string): CustomPaletteLibrary {
  const trimmed = name.trim();
  if (trimmed === '') return library;
  return {
    activeId: library.activeId,
    palettes: library.palettes.map((palette) => (palette.id === id ? { ...palette, name: trimmed } : palette)),
  };
}

/**
 * Deletes one palette and, when it was the active one, selects the palette that took its
 * place. The last palette is kept: it is what "Restore defaults" and the pre-paint script
 * paint, and deleting it would leave Settings with no palette to show.
 */
export function deletePalette(library: CustomPaletteLibrary, id: string): CustomPaletteLibrary {
  if (library.palettes.length < 2) return library;
  const index = library.palettes.findIndex((palette) => palette.id === id);
  if (index === -1) return library;
  const palettes = library.palettes.filter((palette) => palette.id !== id);
  if (library.activeId !== id) return { palettes, activeId: library.activeId };
  // The row that takes the deleted one's place, or the one before it when it was the last.
  const next = palettes[Math.min(index, palettes.length - 1)];
  return { palettes, activeId: next.id };
}

/** Paints and edits another palette. An unknown id is ignored. */
export function selectPalette(library: CustomPaletteLibrary, id: string): CustomPaletteLibrary {
  if (!library.palettes.some((palette) => palette.id === id)) return library;
  return { palettes: library.palettes, activeId: id };
}

/**
 * One colour of the active palette, validated with the same rules as storage: a token this
 * build cannot paint or a value that is not a colour is ignored, so the store cannot be talked
 * into writing something the next load would drop.
 */
export function setPaletteToken(library: CustomPaletteLibrary, token: string, value: string): CustomPaletteLibrary {
  if (!TOKENS.has(token) || !HEX.test(value)) return library;
  const tokens = { ...(activePalette(library)?.tokens ?? {}), [token]: value };
  return withTokens(library, tokens);
}

/**
 * One colour of the active palette back to where the palette started: the seed value when there
 * is one, else the base value (the token stops being stored). The other palettes are untouched.
 */
export function resetPaletteToken(library: CustomPaletteLibrary, token: string): CustomPaletteLibrary {
  const active = activePalette(library);
  const tokens = { ...(active?.tokens ?? {}) };
  const seeded = active?.seed?.[token];
  if (seeded) tokens[token] = seeded;
  else delete tokens[token];
  return withTokens(library, tokens);
}

/**
 * "Restore defaults": the active palette goes back to the colours it started from -- the seed
 * the palette in force gave it, or the Companion values when it has no seed. The palette itself
 * stays in the list, because it is a named palette now and clearing it would not be what the
 * person asked for.
 */
export function resetPalette(library: CustomPaletteLibrary): CustomPaletteLibrary {
  const seed = activePalette(library)?.seed;
  return withTokens(library, seed ? { ...seed } : {});
}

// Generates the theme catalogue as CSS custom-property blocks for the Companion UI.
//
// Source of truth: gentle-shell's theme catalogue, the same files the TUI and the
// desktop app ship (byte-identical to gentle-shell-gpui/crates/app/themes/).
//
// Why a generator and not a dependency: the catalogue is read at build time from the
// files themselves, and a token the Companion expects but the catalogue no longer has
// FAILS THE BUILD. That is the whole point. Silently filtering a missing token would
// leave the UI on a stale colour nobody can explain, which is how app.css drifted from
// the catalogue in the first place.
//
// The catalogue path is an env var so this works whether gentle-pi is a dependency, a
// sibling checkout, or absent: with no path, the build keeps the hand-written blocks in
// app.css and says so. Nothing here invents a theme: what is emitted is what the
// catalogue holds.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Dark catalogue themes, by the CSS selector the Companion uses for each. */
const DARK_THEMES = {
  "cute": "Gentleman-Cute",
  "gentle": "Gentle",
  "sexy": "Gentleman-Sexy",
};

/**
 * Companion token -> catalogue var, read straight out of one catalogue var. `DERIVED` below
 * covers the tokens whose source is a var plus a transform, or a semantic role; together they
 * are the whole palette the catalogue can paint, and app.css keeps only what neither covers.
 *
 * `--accent` and `--accent-hover`: the Companion's light block points them at two
 * different values each (--accent #C96AA2 vs --dot-color #d98e00; --accent-hover
 * #F095C8 vs --accent-text #A8517E). The catalogue side wins, taken from the theme
 * itself, because the catalogue is the decision we adopted. The discarded candidates
 * are the light block's, recorded here so the choice is reviewable:
 *   --dot-color  #d98e00  (amber; the survivor of the theme app.css:2 still describes)
 *   --accent-text #A8517E (muted rose; the catalogue has no such var, so --accent-text is
 *                          the theme's own accent -- see DERIVED below)
 */
const TOKENS = {
  "--bg": "bg",
  "--surface": "bgElement",
  "--border": "border",
  "--text": "text",
  "--text-2": "muted",
  "--text-3": "dim",
  "--accent": "accent",
  "--accent-hover": "activePink",
  "--accent-ink": "selection",
  "--deep-pink": "deepPink",
  "--warning": "warning",
  "--tool-pending-bg": "toolPendingBg",
};

/**
 * Per-theme source overrides. A catalogue var can be the wrong colour for the Companion
 * even though the theme carries a better one for the same role; naming that var here is
 * honest (the value still comes from the catalogue, and the generated file says which)
 * where inventing a hex is not.
 *
 * `--text-2`: Gentle's `muted` is #5C6170, which measures 3.24:1 on its own #06080f
 * surface -- the secondary tier as unreadable as the metadata one. The theme's
 * `brightBlack` #8394A3 is its de-emphasised foreground (it is also its `syntaxComment`) and
 * measures 6.41:1 there and 6.14:1 on its `bgSubtle`, so the tier keeps a colour from the
 * palette instead of a hand-picked one. Pinned by test/contrast-tokens.test.ts.
 */
const SOURCE_OVERRIDES = {
  Gentle: {
    "--text-2": {
      names: ["brightBlack"],
      why: "muted #5C6170 measures 3.24:1 on this theme's own --surface; brightBlack #8394A3 is the theme's de-emphasised foreground and clears 4.5:1",
    },
  },
};

/**
 * The var name a theme's `colors` map names for a semantic role, else the first fallback the
 * theme defines. `colors` is the catalogue's own statement of which var holds "success" or
 * "error" -- Gentleman-Cute has no `green`, its success colour is `mint` -- so reading it is
 * what keeps the status tokens from landing on the Companion colours.
 */
function role(theme, name, fallbacks) {
  const named = theme.colors?.[name];
  if (named && theme.vars[named] !== undefined) return named;
  return fallbacks.find((fallback) => theme.vars[fallback] !== undefined) ?? fallbacks[0];
}

/**
 * Reads the first var the theme defines, validated as a #hex colour. A var that is present
 * but is not a colour throws: that is a shape change, not a theme that lacks the token.
 */
function pick(theme, token, ...names) {
  for (const name of names) {
    const value = theme.vars[name];
    if (value === undefined) continue;
    if (typeof value !== "string" || !value.startsWith("#")) {
      throw new Error(`${theme.name}: var "${name}" for ${token} is not a colour: ${JSON.stringify(value)}`);
    }
    return value;
  }
  return undefined;
}

/** `color-mix`, so the emitted declaration still says which catalogue colour it came from. */
const alpha = (hex, percent) => (hex === undefined ? undefined : `color-mix(in srgb, ${hex} ${percent}%, transparent)`);
const mix = (a, b, percentA) =>
  a === undefined || b === undefined ? undefined : `color-mix(in srgb, ${a} ${percentA}%, ${b})`;

/**
 * Tokens the catalogue can source but the Companion used to leave on app.css's defaults.
 * A deriver returns `undefined` when its source is absent, which keeps the Companion
 * value in force and names the token in the block's comment -- the same rule as above.
 *
 * The catalogue has no dedicated token for most of these: a raised panel is its
 * `bgPanel`, a sunken well its `bgSubtle`, and every tint is the theme's own accent or
 * status colour at the alpha app.css used, so the palette reads as one palette instead of
 * half a catalogue and half the Companion pinks.
 */
const DERIVED = [
  ["--surface-2", (t) => pick(t, "--surface-2", "bgPanel", "bgElement")],
  ["--surface-3", (t) => pick(t, "--surface-3", "userMessageBg", "bgSubtle")],
  ["--bg-sunken", (t) => pick(t, "--bg-sunken", "bgSubtle", "bg")],
  ["--field-bg", (t) => pick(t, "--field-bg", "bgSubtle", "bg")],
  ["--code-bg", (t) => pick(t, "--code-bg", "bgSubtle", "bgPanel")],
  ["--border-strong", (t) => mix(pick(t, "--border-strong", "border"), pick(t, "--border-strong", "text"), 60)],
  ["--border-soft", (t) => alpha(pick(t, "--border-soft", "border"), 40)],
  // Hover fill of the primary buttons (`.btn-primary:hover`, `.btn-bento.primary:hover`). A
  // catalogue theme without its own `activePink` (Gentle) kept the Companion's pink hover over
  // a yellow accent, so the button turned pink on hover; when the theme has no hover colour it
  // is derived from the theme's own accent toward its text, the way a lighter active tone
  // reads (82% accent, as the catalogues' own hover sits lighter than their accent).
  ["--accent-hover", (t) => pick(t, "--accent-hover", "activePink") ?? mix(pick(t, "--accent", "accent"), pick(t, "--accent", "text"), 82)],
  ["--accent-text", (t) => pick(t, "--accent-text", "accent")],
  ["--accent-soft", (t) => alpha(pick(t, "--accent-soft", "accent"), 12)],
  ["--accent-line", (t) => alpha(pick(t, "--accent-line", "accent"), 38)],
  ["--dot-color", (t) => pick(t, "--dot-color", "accent")],
  // `--selection` is the selection FILL, and the catalogue's `selection` var is not that:
  // it is the TUI's selected-row background (#28121E), which measures 1.11:1 against its
  // own surface and fails the 3:1 indicator floor in test/selection-contrast.test.ts. The
  // Companion's rule (app.css) is that the fill is the accent, because an opaque accent
  // clears 3:1 against every surface and 4.5:1 for the ink on top. The committed
  // catalogue.css already shipped the accent; this is where that correction now lives.
  ["--selection", (t) => pick(t, "--selection", "accent")],
  ["--glow", (t) => {
    const accent = pick(t, "--glow", "accent");
    return accent === undefined ? undefined : `0 10px 30px ${alpha(accent, 30)}`;
  }],
  ["--danger", (t) => pick(t, "--danger", role(t, "error", ["error", "red"]))],
  ["--ok", (t) => pick(t, "--ok", role(t, "success", ["green"]))],
  ["--ok-soft", (t) => alpha(pick(t, "--ok-soft", role(t, "success", ["green"])), 14)],
  ["--info", (t) => pick(t, "--info", "blue")],
  ["--info-soft", (t) => alpha(pick(t, "--info-soft", "blue"), 14)],
  ["--danger-soft", (t) => alpha(pick(t, "--danger-soft", role(t, "error", ["error", "red"])), 12)],
  ["--warning-soft", (t) => alpha(pick(t, "--warning-soft", "warning"), 14)],
  ["--diff-add", (t) => alpha(pick(t, "--diff-add", role(t, "success", ["green"])), 12)],
  ["--diff-del", (t) => alpha(pick(t, "--diff-del", role(t, "error", ["error", "red"])), 12)],
];

/**
 * The two raised steps a flat theme gets, as `color-mix` percentages of its own bg.
 *
 * Ricardo, on the Gentle palette: "el color de los botones no se distinguen del panel, habría
 * que modificar ligeramente el acento (o aplicar la misma regla de derivación que se aplica al
 * personalizar)". `Gentle.json` sets bg, bgElement and bgPanel to the same #06080f, so the block
 * emitted `--surface: #06080f` and `--surface-2: #06080f`: a card painted `--surface` sat flush
 * with the `--bg` page, and `.btn:hover` (app.css:375) repainted `--surface-2`, which was the
 * same colour -- hover changed nothing. Cute and Sexy raise `--surface` to #100A0F over a
 * #060407 page, so they already show a step and are left byte-identical.
 *
 * The percentages are the custom palette's own (CUSTOM_PALETTE_DERIVED in
 * ui/src/lib/custom-palette.ts raises --surface-2 94% and --surface-3 88% toward the text), applied
 * from bg because that is the only surface a flat theme has: 94% for the panel and 88% for the
 * hover step. Measured on Gentle: --surface #14161d is 1.11:1 off its #06080f page and
 * --surface-2 #22252b is 1.18:1 off --surface -- a subtle step that still reads, and the body and
 * secondary text keep 16.66:1 and 5.79:1 on it (test/contrast-tokens.test.ts measures it).
 */
const SURFACE_STEPS = {
  '--surface': 94,
  '--surface-2': 88,
};

/**
 * Raises the surfaces of a theme whose panel colour IS its background, in place.
 *
 * A rule and not a `Gentle` special case: any catalogue theme that gives bg and bgElement the
 * same colour has no step to emit, and the derivation is the same one the custom palette
 * applies. Returns the tokens it changed, so the caller can stop reporting a token it now
 * emits as skipped.
 */
function separateSurfaces(entries) {
  const byToken = new Map(entries.map((entry) => [entry.token, entry]));
  const bg = byToken.get('--bg')?.value;
  const surface = byToken.get('--surface');
  const text = byToken.get('--text')?.value;
  if (!bg || !surface || !text) return [];
  if (typeof bg !== 'string' || surface.value.toLowerCase() !== bg.toLowerCase()) return [];

  surface.value = mix(bg, text, SURFACE_STEPS['--surface']);
  // The prose must not read like a declaration (`--token: value;`): both contrast suites scan
  // the block for declarations, and a colon inside a comment is a value they cannot resolve.
  surface.comment =
    `  /* raised off the page: this theme sets bg and bgElement to the same ${bg}, so a panel ` +
    `painted with the panel token had no step. ${bg} at ${SURFACE_STEPS['--surface']}% toward the theme's own ` +
    `text -- the step the custom palette derives. */`;

  const raised = byToken.get('--surface-2');
  const value = mix(bg, text, SURFACE_STEPS['--surface-2']);
  const comment =
    `  /* the hover fill (.btn:hover), so it has to differ from the panel above: ${bg} at ` +
    `${SURFACE_STEPS['--surface-2']}% toward the theme's own text. */`;
  if (raised) {
    raised.value = value;
    raised.comment = comment;
  } else {
    entries.splice(entries.indexOf(surface) + 1, 0, { token: '--surface-2', value, comment });
  }
  return ['--surface', '--surface-2'];
}

/**
 * Reads one catalogue theme and returns the CSS declarations for the mapped tokens.
 *
 * The catalogue themes do NOT share one variable set: `Gentle` has no `activePink` or
 * `deepPink`. So a var the theme omits is skipped and the Companion's own value for that
 * token stays in force, rather than failing the build — but a token whose var IS present and
 * is not a colour string does fail, because that is a real shape change. `SOURCE_OVERRIDES`
 * is the one place where a token reads a different var than the table above names.
 */
function declarations(path, themeName) {
  const theme = JSON.parse(readFileSync(path, "utf8"));
  if (theme.name !== themeName) throw new Error(`${path}: expected name ${themeName}, got ${String(theme.name)}`);
  const model = { name: themeName, vars: theme.vars ?? {}, colors: theme.colors ?? {} };
  const entries = [];
  let skipped = [];
  for (const [token, name] of Object.entries(TOKENS)) {
    const override = SOURCE_OVERRIDES[themeName]?.[token];
    if (override) {
      // An override promises a better var exists. If the catalogue drops it, failing here
      // is the point: silently falling back to `muted` would restore the 3.24:1 value.
      for (const overrideName of override.names) {
        if (model.vars[overrideName] === undefined) {
          throw new Error(`${themeName}: the ${token} source override names "${overrideName}", which this theme no longer defines`);
        }
      }
    }
    const value = pick(model, token, ...(override ? override.names : [name]));
    if (value === undefined) {
      skipped.push(`${token} (${name})`);
      continue;
    }
    entries.push({
      token,
      value,
      comment: override ? `  /* ${token} from ${override.names.join(", ")}, not ${name}: ${override.why} */` : undefined,
    });
  }
  for (const [token, derive] of DERIVED) {
    // A theme that carries the var itself (TOKENS emitted it) keeps its own value; the
    // derivation is the fallback for the theme that lacks it.
    if (entries.some((entry) => entry.token === token)) continue;
    const value = derive(model);
    if (value === undefined) {
      skipped.push(token);
      continue;
    }
    entries.push({ token, value });
  }
  // A token the theme omits from TOKENS but a DERIVED rule supplied is emitted, so it is no
  // longer "kept" from the Companion block: the comment must not name a value that is in force
  // from this block.
  const emitted = new Set(entries.map((entry) => entry.token));
  skipped = skipped.filter((name) => !emitted.has(name.split(" ")[0]));
  // A theme with no panel/background step gets one (see SURFACE_STEPS), and the tokens it
  // now emits are no longer "kept" from the Companion block.
  const lifted = separateSurfaces(entries);
  if (lifted.length > 0) skipped = skipped.filter((name) => !lifted.includes(name.split(" ")[0]));

  const lines = [];
  if (skipped.length > 0) lines.push(`  /* not in this theme, Companion value kept: ${skipped.join(", ")} */`);
  for (const entry of entries) {
    if (entry.comment) lines.push(entry.comment);
    lines.push(`  ${entry.token}: ${entry.value};`);
  }
  return lines.join("\n");
}

/**
 * Returns the stylesheet text, or an empty string when no catalogue is configured.
 * Callers write it next to app.css and import it; an empty string means the hand-written
 * blocks stay authoritative.
 */
export function renderCatalogue(catalogueDir) {
  if (!catalogueDir) return "";
  const blocks = Object.entries(DARK_THEMES).map(([selector, theme]) => {
    const text = declarations(join(catalogueDir, `${theme}.json`), theme);
    // Two attributes, not one: `[data-catalogue]` alone has the same specificity as
    // app.css's `[data-theme='dark']`, and with equal specificity the later rule wins —
    // which is app.css's block, because @import must precede other rules. Two attributes
    // win by specificity instead of by order, so the import position stops mattering.
    return `[data-theme='dark'][data-catalogue='${selector}'] {\n${text}\n}`;
  });
  return [
    "/* GENERATED from the gentle-shell theme catalogue — do not edit by hand.",
    "   Regenerate: node tools/theme-catalogue.mjs",
    "   Source: GENTLE_PI_THEMES (defaults to a sibling gentle-shell checkout). */",
    "",
    blocks.join("\n\n"),
    "",
  ].join("\n");
}

/** Resolves the catalogue directory: explicit env var, else a sibling gentle-shell checkout. */
export function catalogueDir(env = process.env) {
  const explicit = env.GENTLE_PI_THEMES;
  if (explicit) return explicit;
  const sibling = join(import.meta.dirname, "..", "..", "gentle-shell", "themes");
  try {
    readFileSync(join(sibling, "Gentleman-Cute.json"), "utf8");
    return sibling;
  } catch {
    return undefined;
  }
}

if (import.meta.filename === process.argv[1]) {
  const dir = catalogueDir();
  if (!dir) {
    // Fail rather than write an empty file: a build that silently ships no catalogue is
    // exactly the drift this generator exists to prevent, and CI has no sibling checkout.
    console.error(
      "theme-catalogue: no catalogue found. Set GENTLE_PI_THEMES to a gentle-shell themes directory " +
      "(CI must provide it, e.g. a checkout of gentle-shell, or the pinned npm package).",
    );
    process.exit(1);
  }
  const out = "ui/src/catalogue.css";
  writeFileSync(out, renderCatalogue(dir));
  console.log(`theme-catalogue: wrote ${out} from ${dir}`);
}

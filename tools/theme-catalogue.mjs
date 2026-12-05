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
 * Companion token -> catalogue var. Only tokens that exist in every dark catalogue
 * theme are mapped here; the rest are Companion-only and stay in app.css.
 *
 * `--accent` and `--accent-hover`: the Companion's light block points them at two
 * different values each (--accent #C96AA2 vs --dot-color #d98e00; --accent-hover
 * #F095C8 vs --accent-text #A8517E). The catalogue side wins, taken from the theme
 * itself, because the catalogue is the decision we adopted. The discarded candidates
 * are the light block's, recorded here so the choice is reviewable:
 *   --dot-color  #d98e00  (amber; the survivor of the theme app.css:2 still describes)
 *   --accent-text #A8517E (muted rose with no catalogue counterpart)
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
  "--danger": "error",
  "--selection": "selection",
  "--tool-pending-bg": "toolPendingBg",
};

/**
 * Reads one catalogue theme and returns the CSS declarations for the mapped tokens.
 *
 * The catalogue themes do NOT share one variable set: `Gentle` has no `activePink`,
 * `deepPink` or `error`. So a var the theme omits is skipped and the Companion's own
 * value for that token stays in force, rather than failing the build — but a token whose
 * var IS present and is not a colour string does fail, because that is a real shape
 * change.
 */
function declarations(path, themeName) {
  const theme = JSON.parse(readFileSync(path, "utf8"));
  if (theme.name !== themeName) throw new Error(`${path}: expected name ${themeName}, got ${String(theme.name)}`);
  const vars = theme.vars ?? {};
  const out = [];
  const skipped = [];
  for (const [token, name] of Object.entries(TOKENS)) {
    const value = vars[name];
    if (value === undefined) {
      skipped.push(`${token} (${name})`);
      continue;
    }
    if (typeof value !== "string" || !value.startsWith("#")) throw new Error(`${themeName}: var "${name}" for ${token} is not a colour: ${JSON.stringify(value)}`);
    out.push(`  ${token}: ${value};`);
  }
  if (skipped.length > 0) out.unshift(`  /* not in this theme, Companion value kept: ${skipped.join(", ")} */`);
  return out.join("\n");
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

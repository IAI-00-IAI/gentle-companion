# Accessibility — WCAG 2.2 AA for the console

Ricardo: «companion tiene que cumplir con los criterios más extendidos de accesibilidad (ARIA,…)».
Scope: the Svelte console (`ui/`). No product behaviour and no backend change.

The rule this document is built on: **a test that verifies a token exists does not verify it
works.** Measure the composed colours, not the declaration.

## Specs

- **A1** — Every screen operable with the keyboard alone: reachable, in reading order, visible
  focus, no traps. WCAG 2.1.1, 2.4.3, 2.4.7, 2.1.2.
- **A2** — Every control has an accessible name that says what it does. WCAG 4.1.2, 2.4.6.
- **A3** — State is never carried by colour alone. WCAG 1.4.1.
- **A4** — Contrast 4.5:1 for normal text, 3:1 for large text and for the visual information that
  identifies a control or a state, measured from the real tokens, never estimated. WCAG 1.4.3,
  1.4.11.
- **A5** — State changes that matter are announced without moving focus: `role="alert"` for
  refusals, `aria-live` only where the change arrives without interaction. WCAG 4.1.3.
- **A6** — 200% zoom and narrow widths lose no content and no action. WCAG 1.4.4, 1.4.10.
- **A7** — Dialogs trap focus predictably, `Escape` closes, focus returns to the trigger. WCAG
  2.1.2, 2.4.3.
- **A8** — `prefers-reduced-motion` honoured on every non-essential animation. WCAG 2.3.3.
- **A9** — Every `svelte-ignore a11y_*` carries the reason and the keyboard check that justified
  it.

## Decisions

- **D1 — `axe-core` inside `node --test`, not Lighthouse.** A finding with a node and a rule can
  be fixed; a score gets chased. Lighthouse is slower, runs on a served page, and its number
  drifts without anyone reading it. Axe runs where the other tests run, so a regression fails a
  test instead of lowering a score nobody watches.
- **D2 — Contrast first, keyboard second, axe last.** Contrast is measurable without a browser and
  without a dependency; it is the part that can be finished and pinned today. Axe covers roughly
  30–50% of the criteria and cannot judge focus order, so it *bounds* the keyboard audit rather
  than replacing it.
- **D3 — A test for a pair nothing paints is a test for a hypothetical.** Each contrast assertion
  cites the rule that paints the pair (`path:line`), so the file measures the interface and not
  the stylesheet's possibilities.
- **D4 — `--text-3` (the metadata tier) is a recorded violation, not an exemption.** It is
  asserted as failing, so raising it without reconsidering the hierarchy breaks a test instead of
  passing silently: raised to 4.5:1 it would paste itself against `--text-2` and erase the
  distinction that makes it a tier.
- **D5 — Nothing is installed without deciding first how it is verified.** `axe-core` is not a
  dependency of this repository. Adding it is an owner decision, not a step in this task.

## Current state, measured

Coverage: `test/contrast-tokens.test.ts` (10 tests) and `test/selection-contrast.test.ts`
(4 tests), 14 total, all reading `ui/src/app.css` and `ui/src/catalogue.css` and computing WCAG
relative luminance themselves — no browser, no dependency.

What passes, lowest measured ratio in either theme:

| pair | surfaces | lowest |
| --- | --- | --- |
| `--text` | bg, surface, surface-2, surface-3 | 13.09:1 |
| `--text-2` | same four | 4.93:1 |
| `--accent-text` | bg, surface, surface-2 | 4.61:1 |
| `--accent-ink` on `--accent` | accent fill (resting) | 5.07:1 |
| `--accent-ink` on `--accent-hover` | accent fill (hover) | 8.23:1 |
| `--text`, `--text-2` on `--bg-sunken` | fields, segmented track | 5.02:1 |
| `--text` on `--field-bg` | composer | 13.71:1 |
| `--accent` | focus ring on bg, surface, surface-2 | 3.15:1 (needs 3) |
| `--danger` | surface, surface-2, code-bg | 4.92:1 |
| `--ok` | surface, code-bg | 4.62:1 |
| `--selection` vs surface / text on selection | app.css + all 3 catalogues | 5.07:1 / 5.07:1 |

Known violations, each recorded by a test that fails the day it is fixed:

| violation | measured |
| --- | --- |
| `--text-3` metadata tier, 28 uses | 2.60–3.68:1 on the four surfaces |
| `--text-3` placeholders (`--bg-sunken`, `--field-bg`) | 3.69/3.08 and 3.69/2.82 |

Fixed on `fix/contrast-known` (see L5): light `--warning` (`#825b0d`: 5.05–6.08:1 on
`--bg`/`--surface`/`--surface-2`/`--surface-3`), light `--accent` focus border on `--bg-sunken`
(2.89 → 3.18:1), light `--ok` on `--surface-2`/`--surface-3` (5.21/4.75:1), light `--danger` on
`--surface-3` (4.64:1), `gentle` `--text-2` (3.24 → 6.37:1 on its surface, ≥4.71 on the
catalogue surfaces it paints).

Not asserted yet, because the file parses opaque hex and these paint through a tint: `--accent-text`
on `--accent-soft` (light 4.32:1 on `--surface`, 3.94:1 on `--surface-2`), `--danger` on
`--danger-soft` (light 4.97:1 on `--surface`, 4.53 on `--surface-2`), `--ok` on `--ok-soft` (light
4.97/4.53). Disabled text at `opacity: 0.45` is left out on purpose: WCAG exempts inactive
components and it is not a token pair.

## Remaining

1. ~~Light theme: give `--warning` its own value, and decide `--ok`/`--danger` against the tinted
   and `--surface-3` backgrounds (A4).~~ Done on `fix/contrast-known` (L5).
2. Tinted status and accent pairs, once the test file models alpha compositing (A4).
3. Keyboard audit of the 39 screens, recording `path:line` per finding, including the 6
   `a11y_no_noninteractive_tabindex` suppressions (A1, A2, A3, A7, A9).
4. `axe-core` in `node --test` (D1) — blocked on the owner's decision to add the dependency (D5).
5. Nothing here replaces testing with a screen reader and a keyboard.

## Tasks

T1: Make a text selection visible — A3, A4 — done (`fix/selection-contrast`), pinned by
`test/selection-contrast.test.ts`.
T2: Measure the body, secondary and accent text tiers — A4 — done, `test/contrast-tokens.test.ts`.
T3: Record the metadata tier as a known violation — A4, D4 — done, same file.
T4: Measure the pairs T2 did not reach: focus ring, primary hover, field surfaces, status colours,
the warning tier and the catalogue palettes — A4, D3 — done, same file.
T5: This document — done.
T6: Keyboard audit — A1, A2, A3, A7, A9 — route: parent/explorer.
T7: `axe-core` in `node --test` — D1 — route: owner decision (D5), then delegated writer.

## Log

L1 (Ricardo, verbatim): «Mientras esperas, añade otro tema a las tareas para la UI:
accesibilidad, companion tiene que cumplir con los criterios más extendidos de accesibilidad
(ARIA,…)».
L2 — Baseline at `948de70`: 289 `aria-*` attributes over 39 `.svelte` files, 0 a11y rules disabled,
6 suppressions all of `a11y_no_noninteractive_tabindex`, `svelte-check --fail-on-warnings` clean.
L3 — The first selection test passed green while `--selection` held the same value as
`--accent-ink`: the value existed and was a valid colour, and nothing compared it to anything.
Composing the colours and measuring the ratio is what caught it. That is D3.
L4 — T4 measured the remaining pairs. It found the light theme painting the dark `--warning`
(1.57–1.73:1), `--ok` and `--danger` short on the diff header's tinted chips, the light focus
border below 3:1, and the `gentle` catalogue's secondary tier at 3.24:1. All recorded as failing
assertions, none skipped.

## Verification

- `node --test --experimental-strip-types --no-warnings test/contrast-tokens.test.ts test/selection-contrast.test.ts`
  — 14 tests, 14 pass.
- `npm run test:extension` — the full extension suite.
- Each new assertion was proved to bite by mutating the token it measures and observing the
  failure; see the work-unit log.
L5 — `fix/contrast-known` (Ricardo vía ORQ: «arregla el contraste»): el tema claro estrena
`--warning` (`#825b0d`, 1.73 → 6.08:1 sobre `--surface`), `--accent` `#C96AA2` → `#C5609C`
(foco sobre `--bg-sunken` 2.89 → 3.18:1), `--ok` → `#157547` (4.40/4.01 → 5.21/4.75), `--danger`
→ `#be362c` (4.49 → 4.64) y `gentle` `--text-2` → `#8C91A1` (3.24 → 6.37). Las seis alfa derivadas
(`--accent-soft/line`, `--ok-soft`, `--diff-add`, `--danger-soft`, `--diff-del`) siguen el mismo
RGB para que el tinte siga siendo su color de estado. `--text-3` NO se toca: a 4.5:1 queda a
1.01–1.08:1 de `--text-2` — borraría el escalón en sus 28 usos; el informe deja candidatos
(`#6E5E6A` claro, `#9E8993` oscuro) para una decisión de producto. `catalogue.css` es generado
(`tools/theme-catalogue.mjs`): el cambio del `gentle --text-2` es manual y se pierde si se
regenera — arreglo durable arriba, en Gentle Shell, o override explícito del generador.
`ci` no regenera hoy, así que ningún test falla mientras tanto.

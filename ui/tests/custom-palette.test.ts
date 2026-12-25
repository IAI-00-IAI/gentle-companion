// Ricardo: "Personalizada" — a palette the person sets themselves, and "Falta la opción de poder
// nombrar y añadir la paleta que se personaliza": more than one, each with a name.
//
// A custom palette is DATA, not a catalogue theme we ship: it is stored as token -> hex
// JSON in localStorage and painted as inline custom properties on <html>. These tests pin the
// properties that make that safe, through the module the store and the pre-paint script both
// rely on:
//
//   1. only the tokens and colours this build can paint survive a round trip (a stale or
//      hand-edited localStorage value must not reach the document),
//   2. applying then clearing removes exactly what it wrote, so switching back to a
//      built-in palette cannot leave a stray override behind,
//   3. the colour each input starts from is the Companion dark value, so the input does
//      not invent a starting point the theme does not have,
//   4. every DERIVED token follows the palette the person chose instead of keeping the
//      Companion pink (Ricardo: buttons and tints contradicted the chosen colours), and
//      the pre-paint script repeats the same derivation, because it cannot import it,
//   5. the library of named palettes: the single palette that shipped before it is migrated
//      without losing a colour, one palette is always in force, and editing one palette's
//      tokens cannot touch another's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
	CUSTOM_PALETTE_ACTIVE_KEY,
	CUSTOM_PALETTE_DERIVED,
	CUSTOM_PALETTE_FIELDS,
	CUSTOM_PALETTE_KEY,
	CUSTOM_PALETTES_KEY,
	activePalette,
	addPalette,
	applyCustomPalette,
	colourToHex,
	deletePalette,
	derivedCustomTokens,
	paletteInForce,
	parseCustomPalette,
	paletteAppliesIn,
	parsePaletteLibrary,
	renamePalette,
	resetPalette,
	resetPaletteToken,
	resolvePaletteLibrary,
	seedPalette,
	selectPalette,
	setPaletteMode,
	serialisePaletteLibrary,
	setPaletteToken,
	type CustomPalette,
	type CustomPaletteLibrary,
} from '../src/lib/custom-palette.ts';

/**
 * A stand-in for `document.documentElement`: records what a real style object would do,
 * including the removals, because "left alone" and "removed" are different claims.
 */
function host() {
	const written = new Map<string, string>();
	const removed = new Set<string>();
	return {
		written,
		removed,
		style: {
			setProperty(name: string, value: string) {
				written.set(name, value);
				removed.delete(name);
			},
			removeProperty(name: string) {
				written.delete(name);
				removed.add(name);
			},
		},
	};
}

/** A palette with every editable token set, used by the derivation and apply tests. */
const FULL: CustomPalette = {
	'--bg': '#06080f',
	'--surface': '#101820',
	'--border': '#313342',
	'--text': '#F3F6F9',
	'--text-2': '#8394A3',
	'--text-3': '#5C6170',
	'--accent': '#E0C15A',
	'--accent-ink': '#232A40',
	'--danger': '#CB7C94',
	'--ok': '#B7CC85',
};

test('a palette survives a round trip through the storage format', () => {
	const palette = { '--bg': '#06080f', '--accent': '#E0C15A' };
	assert.deepEqual(parseCustomPalette(JSON.stringify(palette)), palette);
});

test('only tokens and colours this build can paint are kept from storage', () => {
	// Every entry below is something storage can hold and the document must not receive:
	// a token nobody declared, a derived token (recomputed, never read), a CSS value that is
	// not a colour, a non-string, and JSON that is not an object at all.
	const stored = JSON.stringify({
		'--bg': '#06080f',
		'--made-up': '#ffffff',
		'--accent-soft': '#ffffff',
		'--text': 'var(--danger)',
		'--accent': '#E0C15A',
		'--border': '#313342aa',
		'--surface': 42,
	});
	assert.deepEqual(parseCustomPalette(stored), { '--bg': '#06080f', '--accent': '#E0C15A' });
	for (const raw of ['', 'not json', 'null', '[]', '"#ffffff"']) {
		assert.deepEqual(parseCustomPalette(raw), {}, `"${raw}" holds no palette`);
	}
	assert.deepEqual(parseCustomPalette(null), {});
});

test('applying the palette writes one custom property per colour it holds', () => {
	// --text-2 derives nothing, so this is the module with no derivation in the way: one
	// colour in, one property out, and nothing invented beside it.
	const element = host();
	applyCustomPalette(element, { '--text-2': '#8394A3' });
	assert.deepEqual([...element.written], [['--text-2', '#8394A3']]);
});

test('clearing removes exactly the properties it wrote, so a stray override cannot outlive it', () => {
	const element = host();
	applyCustomPalette(element, { '--bg': '#06080f', '--accent': '#E0C15A', '--text': '#F6EFF3' });
	assert.ok(element.written.size > 3, 'the derived tokens were written too');
	applyCustomPalette(element, {});
	assert.deepEqual([...element.written], []);
});

test('each input starts from the Companion dark value, not a colour the theme lacks', () => {
	// The inputs must show what a cleared palette falls back to, which is app.css's dark
	// block. Reading it here keeps the module from drifting away from the tokens it
	// overrides.
	const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
	const start = app.indexOf("[data-theme='dark']");
	const dark: Record<string, string> = {};
	for (const match of app.slice(start, app.indexOf("\n}", start)).matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
		dark[match[1]] = match[2];
	}
	for (const field of CUSTOM_PALETTE_FIELDS) {
		const token = field.token.replace(/^--/, '');
		assert.equal(field.base.toLowerCase(), dark[token]?.toLowerCase(), `${field.token}: base must be the dark value app.css declares`);
	}
});

test('the field list offers the colours the buttons are painted with', () => {
	// The primary button is --accent + --accent-ink, the secondary is --surface/--border and
	// the danger one is --danger. Without these two fields a custom palette left Companion's
	// pink error and green success beside colours the person had replaced.
	const tokens = CUSTOM_PALETTE_FIELDS.map((field) => field.token);
	assert.deepEqual(tokens.slice(-2), ['--danger', '--ok'], 'the button colours come last, after the surface and accent groups');
});

test('every derived token follows the colour the person set', () => {
	// The list the palette used to leave at the Companion pink: buttons, tints, glows,
	// selection, the sunken wells, the strong/soft borders and the diff fills.
	assert.deepEqual(derivedCustomTokens(FULL), {
		// Added with the hover fix: --accent-hover follows the palette accent toward the text, so
		// a custom palette no longer turns the primary button pink on hover.
		'--accent-hover': 'color-mix(in srgb, #E0C15A 82%, #F3F6F9)',
		'--accent-soft': 'color-mix(in srgb, #E0C15A 12%, transparent)',
		'--accent-line': 'color-mix(in srgb, #E0C15A 38%, transparent)',
		'--accent-text': '#E0C15A',
		'--dot-color': '#E0C15A',
		'--glow': '0 10px 30px color-mix(in srgb, #E0C15A 30%, transparent)',
		'--selection': '#E0C15A',
		'--surface-2': 'color-mix(in srgb, #101820 94%, #F3F6F9)',
		'--surface-3': 'color-mix(in srgb, #101820 88%, #F3F6F9)',
		'--field-bg': 'color-mix(in srgb, #101820 62%, #000000)',
		'--bg-sunken': 'color-mix(in srgb, #06080f 72%, #000000)',
		'--code-bg': 'color-mix(in srgb, #06080f 85%, #000000)',
		'--border-strong': 'color-mix(in srgb, #313342 60%, #F3F6F9)',
		'--border-soft': 'color-mix(in srgb, #313342 40%, transparent)',
		'--danger-soft': 'color-mix(in srgb, #CB7C94 12%, transparent)',
		'--diff-del': 'color-mix(in srgb, #CB7C94 12%, transparent)',
		'--ok-soft': 'color-mix(in srgb, #B7CC85 14%, transparent)',
		'--diff-add': 'color-mix(in srgb, #B7CC85 12%, transparent)',
	});
});

test('a token the person did not set derives nothing, and the base palette keeps it', () => {
	// Only --accent is set, so only the accent group exists: overriding --border-strong or
	// --surface-2 for a palette that never touched their sources would replace values the
	// base palette is entitled to keep.
	assert.deepEqual(derivedCustomTokens({ '--accent': '#E0C15A' }), {
		'--accent-hover': 'color-mix(in srgb, #E0C15A 82%, #F6EFF3)',
		'--accent-soft': 'color-mix(in srgb, #E0C15A 12%, transparent)',
		'--accent-line': 'color-mix(in srgb, #E0C15A 38%, transparent)',
		'--accent-text': '#E0C15A',
		'--dot-color': '#E0C15A',
		'--glow': '0 10px 30px color-mix(in srgb, #E0C15A 30%, transparent)',
		'--selection': '#E0C15A',
	});
	assert.deepEqual(derivedCustomTokens({ '--text-2': '#8394A3', '--accent-ink': '#232A40' }), {}, 'these two are sources of nothing');

	// And on the document: not written, but removed, so a value from a palette that used to
	// set it cannot survive the switch.
	const element = host();
	applyCustomPalette(element, { '--accent': '#E0C15A' });
	assert.equal(element.written.has('--border-strong'), false, '--border-strong must not be written');
	assert.equal(element.removed.has('--border-strong'), true, 'and a previous one must be removed');
	assert.equal(element.written.get('--accent-soft'), 'color-mix(in srgb, #E0C15A 12%, transparent)');
});

test('applying writes the set tokens and the derived ones; clearing removes them all', () => {
	const element = host();
	applyCustomPalette(element, FULL);
	for (const field of CUSTOM_PALETTE_FIELDS) {
		assert.equal(element.written.get(field.token), FULL[field.token], `${field.token} must be painted`);
	}
	for (const rule of CUSTOM_PALETTE_DERIVED) {
		assert.ok(element.written.has(rule.token), `${rule.token} must be derived from ${rule.source}`);
	}
	// Nothing outside the two tables: a token the module does not describe must not reach
	// the document, or clearing could not know to remove it.
	assert.equal(element.written.size, CUSTOM_PALETTE_FIELDS.length + CUSTOM_PALETTE_DERIVED.length);

	applyCustomPalette(element, {});
	assert.deepEqual([...element.written], [], 'every property it wrote must be gone');
});

// The pre-paint script runs before any module, so it repeats the field list and the derived
// table instead of importing them. Repetition drifts, so this runs the real script and
// compares what it paints with what applyCustomPalette paints for the same storage.
function prepaint() {
	const html = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
	const match = html.match(/<script>([\s\S]*?)<\/script>/);
	assert.ok(match, 'app.html must still carry its pre-paint script');
	return match[1];
}

/** A library as the store would have stored it: the array under one key, the id under another. */
function libraryStorage(library: CustomPaletteLibrary): Map<string, string> {
	const stored = serialisePaletteLibrary(library);
	return new Map([
		[CUSTOM_PALETTES_KEY, stored.palettes],
		[CUSTOM_PALETTE_ACTIVE_KEY, stored.active],
	]);
}

function paintWithPrepaintScript(storage: Map<string, string>, preference: 'dark' | 'light' = 'dark') {
	const written = new Map<string, string>();
	const store = new Map<string, string>([
		['pi-companion-theme', preference],
		['pi-companion-catalogue', 'custom'],
		...storage,
	]);
	runInNewContext(prepaint(), {
		localStorage: { getItem: (key: string) => store.get(key) ?? null },
		matchMedia: () => ({ matches: true }),
		document: {
			documentElement: {
				dataset: {},
				style: {
					setProperty: (name: string, value: string) => written.set(name, value),
					removeProperty: (name: string) => written.delete(name),
				},
			},
		},
	});
	return written;
}

test('the pre-paint script paints the same palette as the module, derived tokens included', () => {
	// A full palette and a partial one: the partial case is what proves the script uses the
	// same base colours for the mixes (--surface-3 and --border-strong mix toward --text),
	// which is exactly the part a copy drifts on first.
	const cases: CustomPalette[] = [FULL, { '--surface': '#101820', '--accent': '#E0C15A', '--danger': '#CB7C94' }];
	for (const palette of cases) {
		const tokens = parseCustomPalette(JSON.stringify({ ...palette, '--made-up': '#ffffff', '--accent-soft': '#ffffff' }));
		const library: CustomPaletteLibrary = { palettes: [{ id: 'p-2', name: 'Otra', mode: 'dark', tokens }], activeId: 'p-2' };
		const element = host();
		applyCustomPalette(element, tokens);
		assert.deepEqual(
			[...paintWithPrepaintScript(libraryStorage(library))],
			[...element.written],
			`script and module disagree for ${JSON.stringify(palette)}`,
		);
	}
});

// ---- the named library ----------------------------------------------------------------
//
// Ricardo: "Falta la opción de poder nombrar y añadir la paleta que se personaliza", and each
// one is for a theme: "Mi paleta oscura" and "Mi paleta clara". Storage is now an array of
// { id, name, mode, tokens } plus the id in force, and the old single palette is the migration
// source. Everything below is the pure shape the store writes and the page edits.

test('the single palette that shipped before the library migrates into one named dark palette', () => {
	// The colours the person already chose are the whole point of the migration: an upgrade
	// that resets ten colour inputs would be worse than not shipping the feature. The mode is
	// dark because that is the only theme the old palette was ever painted in -- the store and
	// the pre-paint script both gated it on the dark theme.
	const legacy = JSON.stringify({ '--bg': '#06080f', '--accent': '#E0C15A', '--text': 'not a colour' });
	const library = resolvePaletteLibrary({ palettes: null, active: null, legacy }, 'Custom');
	assert.equal(library.palettes.length, 1);
	assert.equal(library.palettes[0].name, 'Custom');
	assert.equal(library.palettes[0].mode, 'dark');
	assert.deepEqual(library.palettes[0].tokens, { '--bg': '#06080f', '--accent': '#E0C15A' });
	assert.equal(library.activeId, library.palettes[0].id, 'the migrated palette is the one in force');
	// A browser with nothing stored at all gets the theme it is looking at, and no colours.
	assert.equal(resolvePaletteLibrary({ palettes: null, active: null, legacy: null }, 'Custom', 'light').palettes[0].mode, 'light');
});

test('a stored library is read back, and an entry this build cannot paint is dropped', () => {
	// Every entry below is something storage can hold and Settings must not receive: a palette
	// with no id, one with no name, one with no mode or a mode this build does not have, one
	// whose id repeats a palette that already parsed, and a value that is not an array.
	const stored = JSON.stringify([
		{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--accent': '#E0C15A', '--made-up': '#ffffff' } },
		{ id: 'p-2', name: 'Day', mode: 'light', tokens: { '--bg': '#ffffff' } },
		{ name: 'No id', mode: 'dark', tokens: { '--bg': '#06080f' } },
		{ id: 'p-9', name: '   ', mode: 'dark', tokens: {} },
		{ id: 'p-8', name: 'No mode', tokens: {} },
		{ id: 'p-7', name: 'Dusk', mode: 'twilight', tokens: {} },
		{ id: 'p-1', name: 'Duplicate id', mode: 'dark', tokens: {} },
		{ id: 'has spaces', name: 'Bad id', mode: 'dark', tokens: {} },
		'not a palette',
	]);
	assert.deepEqual(parsePaletteLibrary(stored), [
		{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--accent': '#E0C15A' } },
		{ id: 'p-2', name: 'Day', mode: 'light', tokens: { '--bg': '#ffffff' } },
	]);
	for (const raw of ['', 'not json', 'null', '{}', '"#ffffff"']) {
		assert.deepEqual(parsePaletteLibrary(raw), [], `"${raw}" holds no library`);
	}
	assert.deepEqual(parsePaletteLibrary(null), []);
});

test('one palette is always in force, even before anything was ever stored', () => {
	// Settings paints and edits the active palette, and the delete action keeps the last one, so
	// an empty library would be a screen with nothing to show.
	const library = resolvePaletteLibrary({ palettes: null, active: null, legacy: null }, 'Personalizada');
	assert.equal(library.palettes.length, 1);
	assert.equal(library.palettes[0].name, 'Personalizada');
	assert.deepEqual(library.palettes[0].tokens, {});
	assert.equal(activePalette(library)?.id, library.activeId);
});

test('an active id that names no palette falls back to the first one', () => {
	// The id can outlive the palette it named: deleted in another tab, or storage edited by hand.
	const palettes = JSON.stringify([
		{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#06080f' } },
		{ id: 'p-2', name: 'Custom 2', mode: 'dark', tokens: { '--bg': '#101820' } },
	]);
	const stale = resolvePaletteLibrary({ palettes, active: 'p-99', legacy: null }, 'Custom');
	assert.equal(stale.activeId, 'p-1');
	const chosen = resolvePaletteLibrary({ palettes, active: 'p-2', legacy: null }, 'Custom');
	assert.equal(chosen.activeId, 'p-2');
	assert.deepEqual(activePalette(chosen)?.tokens, { '--bg': '#101820' });
});

test('a palette only applies in the theme it declares', () => {
	// The rule the store applies and the pre-paint script repeats: a dark palette paints in the
	// dark theme and nowhere else, so two palettes can exist for the two themes without either
	// repainting the other.
	const dark: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Night', mode: 'dark', tokens: { '--bg': '#06080f' } }],
		activeId: 'p-1',
	};
	const light: CustomPaletteLibrary = {
		palettes: [{ id: 'p-2', name: 'Day', mode: 'light', tokens: { '--bg': '#ffffff' } }],
		activeId: 'p-2',
	};
	assert.equal(paletteAppliesIn(activePalette(dark), true), true);
	assert.equal(paletteAppliesIn(activePalette(dark), false), false);
	assert.equal(paletteAppliesIn(activePalette(light), false), true);
	assert.equal(paletteAppliesIn(activePalette(light), true), false);
	assert.equal(paletteAppliesIn(undefined, true), false, 'no palette paints nothing');
});

test('adding a palette copies the active colours, names it, sets its theme, and selects it', () => {
	// "Nombrar y añadir": the new palette starts from what is on screen, because an empty one
	// looks exactly like the Companion defaults and there would be nothing to see.
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--accent': '#E0C15A' } }],
		activeId: 'p-1',
	};
	const added = addPalette(library, 'Custom 2', 'light');
	assert.deepEqual(
		added.palettes.map((palette) => [palette.name, palette.mode]),
		[['Custom', 'dark'], ['Custom 2', 'light']],
	);
	assert.deepEqual(added.palettes[1].tokens, { '--accent': '#E0C15A' }, 'a copy, not an empty set');
	assert.deepEqual(added.palettes[1].seed, { '--accent': '#E0C15A' }, 'and the copy is its starting point too');
	assert.equal(added.activeId, added.palettes[1].id, 'and it becomes the one the page edits');
	assert.equal(added.palettes[0].id, 'p-1', 'the palette it was copied from keeps its id');
	// The copy is independent: editing it must not reach back into the palette it came from.
	const edited = setPaletteToken(added, '--bg', '#101820');
	assert.deepEqual(edited.palettes[0].tokens, { '--accent': '#E0C15A' });
	assert.deepEqual(edited.palettes[1].tokens, { '--accent': '#E0C15A', '--bg': '#101820' });
	// A palette added before anything was seeded has no starting colours to return to.
	const empty: CustomPaletteLibrary = { palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} }], activeId: 'p-1' };
	assert.equal(addPalette(empty, 'Custom 2', 'dark').palettes[1].seed, undefined);
});

test("a palette's theme can be changed, and only a real theme is accepted", () => {
	// A palette created in the wrong theme has to be usable, so its mode is editable rather
	// than fixed at creation; the id is kept so the selection and the document survive it.
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} },
			{ id: 'p-2', name: 'Custom 2', mode: 'dark', tokens: {} },
		],
		activeId: 'p-2',
	};
	const switched = setPaletteMode(library, 'p-2', 'light');
	assert.deepEqual(switched.palettes.map((palette) => palette.mode), ['dark', 'light']);
	assert.equal(switched.activeId, 'p-2');
	assert.deepEqual(setPaletteMode(library, 'p-2', 'twilight' as never), library, 'an unknown mode is not written');
});

test('renaming changes the name and keeps the id, and an empty name is refused', () => {
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} },
			{ id: 'p-2', name: 'Custom 2', mode: 'light', tokens: {} },
		],
		activeId: 'p-2',
	};
	const renamed = renamePalette(library, 'p-1', '  Midnight  ');
	assert.deepEqual(renamed.palettes.map((palette) => [palette.id, palette.name]), [['p-1', 'Midnight'], ['p-2', 'Custom 2']]);
	assert.equal(renamed.activeId, 'p-2', 'a rename must not change which palette is painted');
	// A palette with no name could not be picked in the list, so the edit is ignored rather than
	// stored as a row nothing can select.
	assert.deepEqual(renamePalette(library, 'p-1', '   '), library);
});

test('deleting keeps at least one palette, and selects a neighbour when the active one goes', () => {
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} },
			{ id: 'p-2', name: 'Custom 2', mode: 'dark', tokens: {} },
			{ id: 'p-3', name: 'Custom 3', mode: 'dark', tokens: {} },
		],
		activeId: 'p-2',
	};
	const deleted = deletePalette(library, 'p-2');
	assert.deepEqual(deleted.palettes.map((palette) => palette.id), ['p-1', 'p-3']);
	assert.equal(deleted.activeId, 'p-3', 'the row that took its place is painted');
	// Deleting the last row selects the one before it, so there is always an active palette.
	assert.equal(deletePalette({ ...library, activeId: 'p-3' }, 'p-3').activeId, 'p-2');
	// A palette that is not the active one leaves the selection alone.
	assert.equal(deletePalette(library, 'p-1').activeId, 'p-2');
	// And the only palette is never deleted: that would leave nothing to paint.
	const single: CustomPaletteLibrary = { palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} }], activeId: 'p-1' };
	assert.deepEqual(deletePalette(single, 'p-1'), single);
	// An id that is not there changes nothing.
	assert.deepEqual(deletePalette(library, 'p-99'), library);
});

test('selecting changes the palette in force, and each palette keeps its own colours', () => {
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Night', mode: 'dark', tokens: { '--bg': '#06080f' } },
			{ id: 'p-2', name: 'Day', mode: 'light', tokens: { '--bg': '#101820' } },
		],
		activeId: 'p-1',
	};
	const selected = selectPalette(library, 'p-2');
	assert.equal(selected.activeId, 'p-2');
	assert.deepEqual(activePalette(selected)?.tokens, { '--bg': '#101820' }, 'the other palette is untouched');
	// One colour written on the selected palette, then the first one selected again: each keeps
	// exactly what was set on it.
	const edited = setPaletteToken(selected, '--accent', '#E0C15A');
	assert.deepEqual(activePalette(edited)?.tokens, { '--bg': '#101820', '--accent': '#E0C15A' });
	assert.deepEqual(activePalette(selectPalette(edited, 'p-1'))?.tokens, { '--bg': '#06080f' });
	// A second edit to the same token replaces it instead of nesting.
	assert.deepEqual(activePalette(setPaletteToken(edited, '--accent', '#B7CC85'))?.tokens, {
		'--bg': '#101820',
		'--accent': '#B7CC85',
	});
	assert.deepEqual(selectPalette(library, 'p-99'), library, 'an unknown id is ignored');
	// The reset of one token touches the active palette only.
	const partial: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Night', mode: 'dark', tokens: { '--bg': '#06080f', '--accent': '#E0C15A' } },
			{ id: 'p-2', name: 'Day', mode: 'light', tokens: { '--bg': '#101820', '--accent': '#B7CC85' } },
		],
		activeId: 'p-2',
	};
	const reset = resetPaletteToken(partial, '--bg');
	assert.deepEqual(activePalette(reset)?.tokens, { '--accent': '#B7CC85' });
	assert.deepEqual(reset.palettes[0].tokens, { '--bg': '#06080f', '--accent': '#E0C15A' });
});

test('the store cannot write a token or a colour the next load would drop', () => {
	// Same trust boundary as storage: a token this build does not paint, or a value that is not
	// a colour, is refused here rather than written and filtered on the way back in.
	const library: CustomPaletteLibrary = { palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} }], activeId: 'p-1' };
	for (const [token, value] of [
		['--made-up', '#ffffff'],
		['--accent-soft', '#ffffff'],
		['--accent', 'red'],
		['--accent', '#313342aa'],
	] as const) {
		assert.deepEqual(setPaletteToken(library, token, value), library, `${token}: ${value}`);
	}
	assert.deepEqual(setPaletteToken(library, '--accent', '#E0C15A').palettes[0].tokens, { '--accent': '#E0C15A' });
});

test('restore defaults clears the active palette but keeps it in the list', () => {
	// It used to delete the only palette there was; now the palette is a named entry the person
	// made, so the action is about its colours, not about the entry.
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#06080f' } },
			{ id: 'p-2', name: 'Night', mode: 'dark', tokens: { '--bg': '#101820', '--accent': '#E0C15A' } },
		],
		activeId: 'p-2',
	};
	const reset = resetPalette(library);
	assert.deepEqual(reset.palettes.map((palette) => [palette.name, palette.tokens]), [['Custom', { '--bg': '#06080f' }], ['Night', {}]]);
	assert.equal(reset.activeId, 'p-2');
});

test('the library serialises to the two keys the store writes and the script reads', () => {
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'light', tokens: { '--accent': '#E0C15A' } }],
		activeId: 'p-1',
	};
	const stored = serialisePaletteLibrary(library);
	assert.deepEqual(JSON.parse(stored.palettes), [{ id: 'p-1', name: 'Custom', mode: 'light', tokens: { '--accent': '#E0C15A' } }]);
	assert.equal(stored.active, 'p-1');
	// The round trip is what the next load does, and it must come back identical.
	assert.deepEqual(resolvePaletteLibrary({ ...stored, legacy: null }, 'Custom'), library);
});

test('the pre-paint script paints the active palette of the library, and the old key before it', () => {
	// The active entry is the one drawn, and the legacy key still paints the first dark frame
	// after an upgrade instead of the Companion defaults.
	const library: CustomPaletteLibrary = {
		palettes: [
			{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#06080f' } },
			{ id: 'p-2', name: 'Night', mode: 'dark', tokens: { '--bg': '#101820', '--accent': '#E0C15A' } },
		],
		activeId: 'p-2',
	};
	const painted = paintWithPrepaintScript(libraryStorage(library));
	assert.equal(painted.get('--bg'), '#101820', 'the active palette, not the first one');
	assert.equal(painted.get('--accent'), '#E0C15A');
	const legacy = paintWithPrepaintScript(new Map([[CUSTOM_PALETTE_KEY, JSON.stringify({ '--accent': '#B7CC85' })]]));
	assert.equal(legacy.get('--accent'), '#B7CC85', 'the pre-library key still paints in the dark theme');
	assert.equal(
		paintWithPrepaintScript(new Map([[CUSTOM_PALETTE_KEY, JSON.stringify({ '--accent': '#B7CC85' })]]), 'light').size,
		0,
		'and never in the light theme, which it was never valid in',
	);
});

test('the pre-paint script respects the palette mode, so a light palette cannot flash in dark', () => {
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Day', mode: 'light', tokens: { '--bg': '#ffffff', '--accent': '#A8517E' } }],
		activeId: 'p-1',
	};
	const light = paintWithPrepaintScript(libraryStorage(library), 'light');
	assert.equal(light.get('--bg'), '#ffffff', 'a light palette paints the light theme');
	const dark = paintWithPrepaintScript(libraryStorage(library), 'dark');
	assert.deepEqual([...dark], [], 'and paints nothing at all in the dark theme');
	// A stale pre-library key next to a real library is not a second opinion: once the library
	// exists the old key is ignored, the same way resolvePaletteLibrary ignores it.
	const both = new Map([...libraryStorage(library), [CUSTOM_PALETTE_KEY, JSON.stringify({ '--bg': '#06080f' })]]);
	assert.deepEqual([...paintWithPrepaintScript(both, 'dark')], [], 'the migrated-away key cannot repaint the dark theme');
	assert.equal(paintWithPrepaintScript(both, 'light').get('--bg'), '#ffffff', 'the library still wins in its own theme');
});

// ---- seeding: choosing "Personalizada" starts from the palette in use ------------------
//
// Ricardo: "cuando seleccionamos personalizada los valores por defecto que se muestran fueran los
// de la paleta que está en uso (así se podría personalizar una paleta fácilmente partiendo de sus
// valores y sin necesidad de ningún selector más)". The store reads the ten computed values while
// the built-in palette is still on the element; these are the pure pieces it uses -- the read
// normalised to what a colour input shows, and the seeding that must never overwrite a colour the
// person chose.

/** The ten values Gentle puts on the element, as getComputedStyle reports them. */
const GENTLE_IN_FORCE: Record<string, string> = {
	'--bg': '#06080f',
	// Gentle's panel is a color-mix(); a custom property computes to its token stream, so the
	// store resolves it through a probe element and gets the colour on screen back.
	'--surface': 'color-mix(in srgb, #06080f 94%, #F3F6F9)',
	'--border': '#313342',
	'--text': '#F3F6F9',
	'--text-2': '#8394A3',
	'--text-3': '#5C6170',
	'--accent': '#E0C15A',
	'--accent-ink': '#232A40',
	'--danger': '#CB7C94',
	'--ok': '#B7CC85',
};

/** A palette seeded from Gentle: the ten colours, all six-digit lowercase hex. */
const GENTLE_SEED: CustomPalette = {
	'--bg': '#06080f',
	'--surface': '#06080f',
	'--border': '#313342',
	'--text': '#f3f6f9',
	'--text-2': '#8394a3',
	'--text-3': '#5c6170',
	'--accent': '#e0c15a',
	'--accent-ink': '#232a40',
	'--danger': '#cb7c94',
	'--ok': '#b7cc85',
};

test('choosing the custom palette reads the colours in force, all ten of them', () => {
	// The read is simulated exactly as the store supplies it: the computed value of each token,
	// plus the resolved colour for a value that is not a plain colour.
	const read = (token: string) => GENTLE_IN_FORCE[token] ?? '';
	const resolve = (value: string) => (value.startsWith('color-mix(') ? 'rgb(6, 8, 15)' : value);
	const colours = paletteInForce(read, resolve);
	assert.deepEqual(colours, GENTLE_SEED);
	assert.equal(Object.keys(colours).length, CUSTOM_PALETTE_FIELDS.length, 'nothing the person would have to retype');
	// Stored in the one form a colour input shows and the next load accepts: no color-mix and no
	// uppercase hex.
	for (const [token, value] of Object.entries(colours)) {
		assert.match(value, /^#[0-9a-f]{6}$/, `${token} must be a hex colour, not "${value}"`);
	}
	// A token the document does not define is left out rather than guessed at.
	assert.deepEqual(paletteInForce(() => '', (value) => value), {});
	assert.deepEqual(paletteInForce(() => '   ', (value) => value), {});
});

test('a computed value is stored in the one form a colour input shows', () => {
	assert.equal(colourToHex(' #F6EFF3 '), '#f6eff3');
	assert.equal(colourToHex('#Fff'), '#ffffff');
	assert.equal(colourToHex('rgb(6, 8, 15)'), '#06080f');
	assert.equal(colourToHex('rgb(6 8 15)'), '#06080f');
	// Everything a colour input could not show, or that is not the opaque colour the token paints.
	for (const value of [
		'color-mix(in srgb, #06080f 94%, #F3F6F9)',
		'rgb(6 8 15 / 0.5)',
		'rgba(6, 8, 15, 0.5)',
		'transparent',
		'rgb(300, 0, 0)',
		'',
	]) {
		assert.equal(colourToHex(value), undefined, `"${value}" is not a stored colour`);
	}
});

test('an empty palette is seeded from the palette in force, and keeps it as where it started', () => {
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {} }],
		activeId: 'p-1',
	};
	const seeded = seedPalette(library, GENTLE_SEED);
	assert.deepEqual(activePalette(seeded)?.tokens, GENTLE_SEED, 'the colours on screen are what the palette starts with');
	assert.deepEqual(activePalette(seeded)?.seed, GENTLE_SEED, 'and they are remembered as where a reset goes back to');
	assert.deepEqual(library.palettes[0].tokens, {}, 'the library it was given is not mutated');
	// The input is validated like storage: a value the next load would drop is not a seed.
	assert.deepEqual(seedPalette(library, { '--bg': 'not a colour', '--made-up': '#ffffff' }), library);
	assert.deepEqual(seedPalette(library, {}), library, 'nothing to seed from leaves the base values in force');
});

test('a palette that already holds colours is never overwritten by the palette in force', () => {
	// The person's chosen colours win; selecting "Personalizada" must not repaint them with
	// whatever palette happens to be on screen.
	// Was: a palette with tokens and no seed was left alone. A seedless palette has no edit history
	// to protect (migrated from the single-palette era), so it now follows the palette in force;
	// the protected case is a palette whose tokens differ from its seed.
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#101820' }, seed: { '--bg': '#101820', '--accent': '#E0C15A' } }],
		activeId: 'p-1',
	};
	assert.deepEqual(seedPalette(library, GENTLE_SEED), library);
	assert.deepEqual(activePalette(seedPalette(library, GENTLE_SEED))?.tokens, { '--bg': '#101820' });
	const seedless: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#101820' } }],
		activeId: 'p-1',
	};
	assert.deepEqual(activePalette(seedPalette(seedless, GENTLE_SEED))?.tokens, GENTLE_SEED, 'a seedless palette follows the palette in force');
});

test('a pristine palette is re-seeded from the palette now in force, so Cute then Custom starts from Cute', () => {
	// Ricardo, 19 dic: after seeding once from Gentle, picking Cute and then Custom still showed
	// Gentle. A palette nobody has edited (tokens equal to the seed it was seeded from) follows the
	// palette in force; one colour edited (tokens differ from the seed) stays the person's.
	const pristine: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { ...GENTLE_SEED }, seed: { ...GENTLE_SEED } }],
		activeId: 'p-1',
	};
	const cute: CustomPalette = { '--bg': '#060407', '--accent': '#F43888' };
	const reseeded = activePalette(seedPalette(pristine, cute));
	assert.deepEqual(reseeded?.tokens, cute, 'the untouched palette follows the palette now in force');
	assert.deepEqual(reseeded?.seed, cute, 'and its starting point moves with it');
	const edited: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { ...GENTLE_SEED, '--accent': '#ff0000' }, seed: { ...GENTLE_SEED } }],
		activeId: 'p-1',
	};
	assert.deepEqual(seedPalette(edited, cute), edited, 'an edited colour is never overwritten');
});

test('resetting one token restores the seed value, not the Companion base', () => {
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { ...GENTLE_SEED, '--accent': '#ff0000' }, seed: GENTLE_SEED }],
		activeId: 'p-1',
	};
	const reset = resetPaletteToken(library, '--accent');
	assert.deepEqual(activePalette(reset)?.tokens, GENTLE_SEED, 'the colour Gentle had, not #F095C8');
	// A palette with no seed keeps today's behaviour: the token stops being stored.
	const plain: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#101820', '--accent': '#ff0000' } }],
		activeId: 'p-1',
	};
	assert.deepEqual(activePalette(resetPaletteToken(plain, '--bg'))?.tokens, { '--accent': '#ff0000' });
});

test('restore defaults goes back to the seed, and still clears a palette that has none', () => {
	const seeded: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#101820', '--accent': '#ff0000' }, seed: GENTLE_SEED }],
		activeId: 'p-1',
	};
	assert.deepEqual(activePalette(resetPalette(seeded))?.tokens, GENTLE_SEED);
	assert.deepEqual(activePalette(resetPalette(seeded))?.seed, GENTLE_SEED, 'the starting point survives its own reset');
	const plain: CustomPaletteLibrary = { palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { '--bg': '#101820' } }], activeId: 'p-1' };
	assert.deepEqual(activePalette(resetPalette(plain))?.tokens, {}, 'no seed: clearing is still what restore means');
});

test('the seed survives the storage round trip, and an unreadable one is dropped', () => {
	const library: CustomPaletteLibrary = {
		palettes: [{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: { ...GENTLE_SEED }, seed: GENTLE_SEED }],
		activeId: 'p-1',
	};
	const stored = serialisePaletteLibrary(library);
	assert.deepEqual(resolvePaletteLibrary({ ...stored, legacy: null }, 'Custom'), library, 'a reload keeps the starting point');
	// A seed is a palette too: an unknown token or a value that is not a colour is dropped, and a
	// seed with nothing left is no seed rather than an empty starting point.
	const [parsed] = parsePaletteLibrary(
		JSON.stringify([{ id: 'p-1', name: 'Custom', mode: 'dark', tokens: {}, seed: { '--bg': 'red', '--made-up': '#ffffff' } }]),
	);
	assert.equal(parsed.seed, undefined);
});

test('a colour the browser computed from a color-mix is stored as the hex the input shows', () => {
  // Measured in Chromium 158: getComputedStyle of `color-mix(in srgb, #06080f 94%, #F3F6F9)` on a
  // probe is `color(srgb 0.0792941 0.0873725 0.113882)`. Gentle's --surface is exactly that mix, so
  // before this the panel colour was the one editable token that never seeded (Ricardo, 19 dic).
  assert.equal(colourToHex('color(srgb 0.0792941 0.0873725 0.113882)'), '#14161d');
  assert.equal(colourToHex('color(srgb 0.496471 0.505882 0.545882)'), '#7f818b');
  assert.equal(colourToHex('color(srgb 1 0 0.5)'), '#ff0080');
  assert.equal(colourToHex('color(srgb 50% 0% 100%)'), '#8000ff');
  assert.equal(colourToHex('color(srgb 0.5 0.5 0.5 / 1)'), '#808080');
  assert.equal(colourToHex('color(srgb 0.5 0.5 0.5 / 0.5)'), undefined, 'translucent is not a colour input value');
  assert.equal(colourToHex('color-mix(in srgb, #06080f 94%, #F3F6F9)'), undefined, 'the unresolved expression is not a colour');
});

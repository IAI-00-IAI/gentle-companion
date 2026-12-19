// Ricardo: "Personalizada" — a palette the person sets themselves.
//
// The custom palette is DATA, not a catalogue theme we ship: it is stored as token -> hex
// JSON in localStorage and painted as inline custom properties on <html>. These tests pin
// the three properties that make that safe, through the module the store and the pre-paint
// script both rely on:
//
//   1. only the tokens and colours this build can paint survive a round trip (a stale or
//      hand-edited localStorage value must not reach the document),
//   2. applying then clearing removes exactly what it wrote, so switching back to a
//      built-in palette cannot leave a stray override behind,
//   3. the colour each input starts from is the Companion dark value, so the input does
//      not invent a starting point the theme does not have.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	CUSTOM_PALETTE_FIELDS,
	applyCustomPalette,
	parseCustomPalette,
} from '../src/lib/custom-palette.ts';

/** A stand-in for `document.documentElement`: records what a real style object would do. */
function host() {
	const written = new Map<string, string>();
	return {
		written,
		style: {
			setProperty(name: string, value: string) {
				written.set(name, value);
			},
			removeProperty(name: string) {
				written.delete(name);
			},
		},
	};
}

test('a palette survives a round trip through the storage format', () => {
	const palette = { '--bg': '#06080f', '--accent': '#E0C15A' };
	assert.deepEqual(parseCustomPalette(JSON.stringify(palette)), palette);
});

test('only tokens and colours this build can paint are kept from storage', () => {
	// Every entry below is something storage can hold and the document must not receive:
	// a token nobody declared, a CSS value that is not a colour, a non-string, and JSON
	// that is not an object at all.
	const stored = JSON.stringify({
		'--bg': '#06080f',
		'--made-up': '#ffffff',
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
	const element = host();
	applyCustomPalette(element, { '--bg': '#06080f', '--accent': '#E0C15A' });
	assert.deepEqual([...element.written], [['--bg', '#06080f'], ['--accent', '#E0C15A']]);
});

test('clearing removes exactly the properties it wrote, so a stray override cannot outlive it', () => {
	const element = host();
	applyCustomPalette(element, { '--bg': '#06080f', '--accent': '#E0C15A', '--text': '#F6EFF3' });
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

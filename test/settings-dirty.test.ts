// Ricardo: "que todos los checkbox de la sección túnel disparen el guardar
// (ahora solo 1 lo dispara)".
//
// Measured cause: `dirty` - the derived flag that makes the save bar appear -
// compared only 7 of the 11 fields that `save()` sends. `tlsSelfSigned`,
// `pairingHttps`, `deviceBind` and `tailcatAddress` were persisted but never
// compared, so toggling any of them left `dirty` false. The save bar stayed
// hidden, the change could not be submitted, and the checkbox still showed
// checked in the UI.
//
// That is a trust defect, not a layout one: the screen said "saved" about
// something it would never send.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../ui/src/routes/settings/+page.svelte', import.meta.url), 'utf8');

/** The body of the `dirty` derived expression. */
const dirty = page.match(/const dirty = \$derived\(([\s\S]*?)\n  \);/);

test('every field the form saves is also compared for dirtiness', () => {
	assert.ok(dirty, 'the dirty derived flag must exist');
	const body = dirty[1];

	// Each of these is written by save(); if it is not compared here, changing it
	// never surfaces the save button.
	const savedFields = [
		'publicUrl',
		'pairingTtlMinutes',
		'maxUploadMb',
		'bridgeEnabled',
		'tailcatEnabled',
		'tailcatPort',
		'tlsSelfSigned',
		'pairingHttps',
		'deviceBind',
		'tailcatAddress',
		// Saved by save() since the session-roots editor landed: a root change that never
		// reveals the save bar is a session the operator cannot allow.
		'sessionRoots'
	];
	for (const field of savedFields) {
		assert.match(
			body,
			new RegExp(`draft\\.${field}\\b`),
			`draft.${field} is saved but never compared in \`dirty\`, so changing it cannot reveal the save button`
		);
	}
});

test('the two booleans that gate HTTPS are compared, since toggling them is silent', () => {
	// Named separately because these two are the exact ones Ricardo hit: a
	// checkbox that flips with no save bar reads as "already applied".
	assert.match(dirty![1], /draft\.tlsSelfSigned !== data!\.settings\.tlsSelfSigned/);
	assert.match(dirty![1], /draft\.pairingHttps !== data!\.settings\.pairingHttps/);
});

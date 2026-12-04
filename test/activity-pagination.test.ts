// Ricardo approved: anticipatory buffer of ONE page, 50 events per page, driven
// by scroll, end marked by the server.
//
// Measured before this: GET /activity returned 640 KB and 800 messages for a long
// session, all at once, on every open.
//
// The critical property is not "it pages". It is that a prepend must NOT move the
// reader. `loadOlder` measures scrollHeight before and after and restores the
// scrollTop delta; without that, the text someone is reading jumps down by the
// height of everything inserted above it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../ui/src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../ui/src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');

test('the initial load asks for one page, not the whole log', () => {
	assert.match(store, /ACTIVITY_PAGE = 50/, 'the page size must be one named constant');
	assert.match(
		store,
		/'\/activity\?limit=' \+ Companion\.ACTIVITY_PAGE/,
		'the initial load must send limit; without it the daemon returns all 800 messages'
	);
});

test('older activity is requested with before, exclusive', () => {
	// `since` walks forward and would return newer entries. `before` walks back,
	// which is the direction the scroll gesture goes.
	assert.match(store, /'\/activity\?before=' \+ oldest/, 'paging back must use before, not since');
	assert.match(store, /\/activity\?before=' \+ oldest \+ '&limit='/, 'before must pair with limit');
	assert.doesNotMatch(
		store,
		/\/activity\?since=/,
		'since must not be used for paging back; it returns newer entries'
	);
});

test('the cursor is entry.id, because ActivityEntry has no seq field', () => {
	// activity.ts:4 declares `id: number`. Using `entry.seq` type-checks as
	// `unknown` under strip-types and fails under tsc - this pins the real field.
	assert.match(store, /typeof entry\.id === 'number'/, 'the oldest-seq cursor comes from entry.id');
	assert.doesNotMatch(store, /typeof entry\.seq === 'number'/, 'ActivityEntry has no seq field');
});

test('a prepend restores the reading position', () => {
	assert.match(page, /const before = container \? container\.scrollHeight : 0/, 'measure the height before prepending');
	assert.match(page, /const after = container\.scrollHeight/, 'measure it again after');
	assert.match(
		page,
		/if \(after > before\) container\.scrollTop \+= after - before/,
		'apply the difference, or the reader jumps to the top of the newly inserted block'
	);
});

test('scrolling near the top triggers the load, and only one at a time', () => {
	assert.match(page, /if \(feedEl\.scrollTop < 160\) void loadOlder\(\)/, 'top proximity must trigger the request');
	assert.match(page, /if \(loadingOlder \|\| !companion\.hasOlderActivity\(id\)\) return/, 'the guard prevents a second in-flight request');
	assert.match(store, /activityLoadingOlder\.has\(sessionId\)/, 'the store also guards, so two callers cannot double-fetch');
});

test('the end of the store is marked, and it is not called "start of history"', () => {
	// The log keeps 800 entries and drops the rest, so this boundary means "no
	// more kept", never "the session began here".
	assert.match(page, /session\.detail\.activity\.oldest/, 'the boundary must be shown');
	assert.match(
		readFileSync(new URL('../ui/src/lib/i18n.svelte.ts', import.meta.url), 'utf8'),
		/'session\.detail\.activity\.oldest': 'Start of the activity kept for this session\.'/,
		'the wording must say "kept", not "start of history" - the rest was dropped by the deque'
	);
});

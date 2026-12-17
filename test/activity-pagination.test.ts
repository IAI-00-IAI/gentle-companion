// Ricardo approved: anticipatory buffer of ONE page, 50 events per page, driven
// by scroll, end marked by the server.
//
// Measured before this: GET /activity returned 640 KB and 800 messages for a long
// session, all at once, on every open.
//
// Then the ceiling moved and did not go away: the cursor a page back was
// `ActivityEntry.id`, a client counter that only resembles the daemon's `seq` for
// as long as one refill produced them in the same order. A reopened companion asked
// for "before 37" into a transcript of 12,000 records and got nothing it did not
// already have - "like a ceiling set by opening companion". The cursor is now a byte
// offset in the transcript, and one gesture walks up to three pages of them.
//
// The critical property is still not "it pages". It is that a prepend must NOT move
// the reader. `loadOlder` measures scrollHeight before and after and restores the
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

test('older activity is walked by store seq first and by file offset after, never by an entry id', () => {
	// The cursor used to be `ActivityEntry.id` (a client counter, not the daemon's seq). Then it
	// was changed to jump straight to the byte cursor the first page offered (the archive
	// frontier) — which skipped every entry the store held between that page and the frontier
	// (Ricardo, 17 dic: ~2,5 h of feed missing). The rule now lives in activity-cursor.ts and
	// walks the store by seq while the page carries `first_seq`, handing over to the byte offset
	// only when the archive answers. Was: assert.match(store, /params\.unshift\('before_offset=' \+ cursor\)/).
	assert.match(store, /activityCursorParam\(\{/, 'the cursor choice lives in activity-cursor.ts');
	assert.match(store, /'limit=' \+ Companion\.ACTIVITY_PAGE/, 'every older page still pairs with limit');
	assert.doesNotMatch(
		store,
		/\/activity\?since=/,
		'since must not be used for paging back; it returns newer entries'
	);
	assert.doesNotMatch(
		store,
		/const oldest = current\.reduce/,
		'the cursor must not be derived from what is rendered: that is what tied it to the client counter'
	);
});

test('the cursor is carried per session, by store seq while the page came from the store', () => {
	// Was: this pinned `next_before_offset` as the only cursor and forbade reading `first_seq`.
	// Both changed on 17 dic: `first_seq` is exactly the marker that says the page came from the
	// store (the archive has no seq), and the walk must use seq before the frontier byte.
	assert.match(store, /activityCursor = new Map<string, number>\(\)/, 'one byte cursor per session');
	assert.match(store, /activitySeqCursor = new Map<string, number>\(\)/, 'one seq cursor per session');
	assert.match(store, /adoptActivityCursor\(\{ byte: this\.activityCursor\.get\(sessionId\) \?\? null \}, log\)/, 'the first page adopts through the shared rule');
	assert.match(store, /adoptActivityCursor\(\{ byte: this\.activityCursor\.get\(sessionId\) \?\? null \}, page\)/, 'an older page adopts through the same rule');
});

test('the cursor stops at the start of the file, and a zero offset claims nothing more', () => {
	// `next_before_offset: 0` means the walk reached the start of the transcript. Reporting more
	// after it would ask for a page that cannot be produced. The rule moved into
	// activity-cursor.ts: byte 0 is not a cursor (`next > 0`), and the caller stores what the rule
	// returns. Was: assert.match(store, /this\.activityOlder\.set\(sessionId, page\.hasMore === true && next > 0\)/).
	assert.match(store, /this\.activityOlder\.set\(sessionId, adopted\.older\)/, 'the page stores the rule\'s answer');
	assert.match(store, /hasOlderActivity\(/, 'the chain still asks the store whether anything is left');
});

test('a page with no byte cursor falls back to the seq it reports, instead of stopping', () => {
	// This assertion used to require the opposite: `typeof next !== 'number'` stopped the chain.
	// The rule now lives in activity-cursor.ts and the tests in ui/tests/activity-seq-cursor.test.ts
	// exercise it directly; here we only pin the two calls that reach it.
	assert.match(store, /activityCursorParam\(\{/, 'the request cursor comes from the shared rule');
	assert.match(store, /adoptActivityCursor\(\{ byte: this\.activityCursor\.get\(sessionId\) \?\? null \}, page\)/, 'the next cursor too');
});

test('the older-page gesture is a backfill chain, not a single fetch', () => {
	// Three stops, one per page read: nothing older, a page that produced nothing, and the reader
	// leaving. A single-page trigger was the ceiling this change removes.
	assert.match(page, /await backfill\(\{/, 'the page must drive the chain through backfill()');
	assert.match(page, /hasMore: \(\) => companion\.hasOlderActivity\(id\)/, 'the backend answer is asked, not cached');
	assert.match(page, /loadOne: \(\) => companion\.loadOlderActivity\(id\)/, 'one page per call');
	assert.match(page, /cancelled: \(\) => olderChainCancelled\(container\)/, 'the chain needs a cancellation predicate');
	assert.match(page, /maxPages: 1/, 'one gesture fetches one page, because the window is 300 and three pages would jump the scroll');
});

test('cancellation means the reader left the top, not that the position moved', () => {
	// Prepending pushes the reading position down by the height of the new block, so a positional
	// predicate (`scrollTop < 160`) would cancel the chain on the measurement of its own work.
	// `follow` is the latch a real gesture toward the bottom sets.
	assert.match(page, /function olderChainCancelled\(container: HTMLDivElement \| null\): boolean \{/, 'the predicate is named and typed');
	assert.match(page, /return follow \|\| feedEl !== container;/, 'leaving the top, or losing the feed, cancels');
	assert.doesNotMatch(
		page,
		/function olderChainCancelled[^}]*scrollTop/,
		'the predicate must not be positional: it would cancel the chain it just started'
	);
});

test('a prepend restores the reading position', () => {
	assert.match(page, /const before = container \? container\.scrollHeight : 0/, 'measure the height before prepending');
	assert.match(page, /const after = container\.scrollHeight/, 'measure it again after');
	assert.match(
		page,
		/if \(after > before\) container\.scrollTop \+= after - before/,
		'apply the difference, or the reader jumps to the top of the newly inserted block'
	);
	// Measured around the chain, so intermediate pages do not move the reader either.
	const measure = page.indexOf('const before = container ? container.scrollHeight : 0');
	const chain = page.indexOf('await backfill({');
	const restore = page.indexOf('if (after > before) container.scrollTop += after - before');
	assert.ok(measure > 0 && chain > measure && restore > chain, 'one measurement brackets the whole chain');
});

test('scrolling near the top triggers the chain, and only one at a time', () => {
	assert.match(page, /if \(feedEl\.scrollTop < 160\) void loadOlder\(\)/, 'top proximity must trigger the request');
	assert.match(page, /if \(loadingOlder \|\| !companion\.hasOlderActivity\(id\)\) return/, 'the guard prevents a second in-flight request');
	assert.match(store, /activityLoadingOlder\.has\(sessionId\)/, 'the store also guards, so two callers cannot double-fetch');
});

test('the end of the walk is marked, and it is not called "start of history"', () => {
	// The in-memory log keeps 800 entries and drops the rest, so this boundary used to mean "no
	// more kept". With the walk on the transcript it means the end of what can be paged, but the
	// label is unchanged and its surface (ui/src/lib/i18n.svelte.ts) is outside this change, so
	// this test still pins what ships rather than what it should say.
	assert.match(page, /session\.detail\.activity\.oldest/, 'the boundary must be shown');
	assert.match(
		readFileSync(new URL('../ui/src/lib/i18n.svelte.ts', import.meta.url), 'utf8'),
		/'session\.detail\.activity\.oldest': 'Start of the activity kept for this session\.'/,
		'the wording must say "kept", not "start of history" - the rest was dropped by the deque'
	);
});

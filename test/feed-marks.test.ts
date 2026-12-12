// Ricardo: "que en la barra de desplazamiento de la conversación haya marcas
// coincidentes con los mensajes del usuario", and then "si son clickeables mejor".
//
// Reference marks over the scrollbar rail, one band per user message, click to
// jump. Three properties decide whether this is useful or annoying:
//
//   1. They must not scroll away. The marks live in .term (the relative box
//      around the scroller), NOT inside the scroller.
//   2. They must reflect real layout. Positions come from offsetTop/scrollHeight,
//      so a long message occupies a proportional band; an index-based position
//      would bunch every message into equal slots and lie about where things are.
//   3. Clicking one must not fight the follow lock. Jumping up while `follow` is
//      true means the next incoming message snaps the view back to the end.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../ui/src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');

test('the marks are positioned against the scroll container, not inside it', () => {
	assert.match(page, /\.feed-marks \{\s*\n\s*position: absolute/, 'the rail must be absolutely positioned');
	assert.match(
		page,
		/\.term \{\s*\n\s*position: relative/,
		'.term must own the positioning context, or the marks anchor to the viewport'
	);
	// The minimap is a sibling of the scroller, so it cannot share its scroll.
	const feedIndex = page.indexOf('<div class="feed scroll"');
	const marksIndex = page.indexOf('class="feed-marks"');
	assert.ok(feedIndex > -1 && marksIndex > -1, 'both the scroller and the rail must exist');
	assert.ok(marksIndex > feedIndex, 'the rail follows the scroller, outside it');
});

test('only user messages get a mark', () => {
	assert.match(
		page,
		/'li\.line\.user\[data-feed-id\]'/,
		'the selector must be scoped to .line.user, or every entry would be marked'
	);
});

test('positions come from real layout, not from the message index', () => {
	// The 0.4% floor keeps a one-line message visible on a very long session
	// without inflating it into a false band.
	assert.match(page, /rect\.top - base/, 'vertical position must be measured from the element');
	assert.match(page, /\(top \/ total\) \* 100/, 'and expressed as a percentage of the real height');
	assert.match(page, /Math\.max\(rect\.height, total \* 0\.004\)/, 'a minimum band keeps short messages visible');
});

test('clicking a mark releases the follow lock before scrolling', () => {
	assert.match(
		page,
		/follow = false;\s*\n\s*target\.scrollIntoView/,
		'without clearing follow, the next incoming message pins the view back to the bottom'
	);
});

test('the marks are hidden from assistive tech, since they are a duplicate view', () => {
	// The transcript already exposes every message; announcing the rail too would
	// make a screen reader read the conversation twice.
	assert.match(page, /class="feed-marks" aria-hidden="true"/);
	assert.match(page, /tabindex="-1"/, 'the marks must stay out of the tab order');
});

test('narrow screens keep the marks but stop them eating the scroll gesture', () => {
	assert.match(
		page,
		/@media \(max-width: 900px\) \{\s*\n\s*\.feed-mark \{\s*\n\s*pointer-events: none/,
		'a 6px rail that swallows touches makes the feed hard to scroll on a phone'
	);
});

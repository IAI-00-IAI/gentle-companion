// Unit tests for feed keyboard scrolling (feature feed-page-keys).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/feed-keys.test.ts
//
// The report: "the Page Up / Page Down keys do not work in the paging, only the wheel". The wheel
// works because it acts on whatever is under the pointer; the page keys act on the focused
// element, and the feed opens with the focus in the composer. Every test below is one way that
// containment can be wrong: too narrow (the keys still do nothing) or too wide (a key taken from
// a text field the reader is typing in).

import test from 'node:test';
import assert from 'node:assert/strict';
import { pageKeyDecision, type PageKeyInput } from '../src/lib/feed-keys.ts';

const base: PageKeyInput = {
  pressed: 'PageDown',
  focusInFeed: false,
  focusInComposer: true,
  composerScrollable: false,
  dialogOpen: false,
  scrollTop: 1000,
  clientHeight: 800,
  scrollHeight: 5000
};

const withInput = (overrides: Partial<PageKeyInput>): PageKeyInput => ({ ...base, ...overrides });

test('the bug: with the focus in the composer, Page Down moves the feed', () => {
  // This is the press that did nothing. It has to move by one page, not by zero.
  const decision = pageKeyDecision(withInput({}));
  assert.equal(decision.handled, true);
  assert.equal(decision.top, 1000 + Math.round(800 * 0.9));
});

test('Page Up moves back by one page', () => {
  const decision = pageKeyDecision(withInput({ pressed: 'PageUp' }));
  assert.equal(decision.handled, true);
  assert.equal(decision.top, 1000 - Math.round(800 * 0.9));
});

test('a page overlaps the previous one, so no line slips between two presses', () => {
  // 100% would leave the boundary line unread at every stop; 90% keeps ten percent of context.
  const decision = pageKeyDecision(withInput({}));
  assert.ok(decision.top - base.scrollTop < base.clientHeight, 'a page is less than a full viewport');
  assert.ok(decision.top - base.scrollTop > base.clientHeight / 2, 'but it is most of it');
});

test('the feed never scrolls past its own end', () => {
  const decision = pageKeyDecision(withInput({ scrollTop: 4100 }));
  assert.equal(decision.top, 5000 - 800, 'clamped to scrollHeight - clientHeight');
});

test('and never above its own start', () => {
  const decision = pageKeyDecision(withInput({ pressed: 'PageUp', scrollTop: 100 }));
  assert.equal(decision.top, 0);
});

test('a dialog owns its own scrolling, so the feed stays put', () => {
  // The rotation and invitation sheets are modal; moving the feed behind them would be a scroll
  // the reader cannot see.
  const decision = pageKeyDecision(withInput({ dialogOpen: true }));
  assert.equal(decision.handled, false);
});

test('a composer that scrolls keeps Page Up for its own first line', () => {
  // A long draft is the case where taking the key away breaks something: Page Up is how you get
  // back to the beginning of what you are typing.
  const decision = pageKeyDecision(withInput({ composerScrollable: true }));
  assert.equal(decision.handled, false);
});

test('a short draft that fits gives the key to the feed', () => {
  // The default case, and the one from the report: one line typed, the feed should move.
  assert.equal(pageKeyDecision(withInput({ composerScrollable: false })).handled, true);
});

test('when the feed already has the focus the browser scrolls it, so no double step', () => {
  const decision = pageKeyDecision(withInput({ focusInFeed: true }));
  assert.equal(decision.handled, false);
});

test('focus somewhere else entirely is not the feed\'s business', () => {
  // A select in the summary, a link in a tool result: their keys are theirs.
  const decision = pageKeyDecision(withInput({ focusInComposer: false, focusInFeed: false }));
  assert.equal(decision.handled, false);
});

test('every other key is left alone', () => {
  for (const pressed of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'a', ' ']) {
    assert.equal(pageKeyDecision(withInput({ pressed })).handled, false, `${pressed} must not be taken`);
  }
});

test('a feed shorter than its box has nowhere to go', () => {
  const decision = pageKeyDecision(withInput({ scrollTop: 0, clientHeight: 800, scrollHeight: 300 }));
  assert.equal(decision.handled, true, 'the press is still ours');
  assert.equal(decision.top, 0, 'but there is nowhere to move');
});

// The paging cursor a live session can actually use (reported by Ricardo on a CODY session).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/activity-seq-cursor.test.ts
//
// Measured on the real daemon before writing this, on session 01a21f58:
//
//   GET ?limit=50              -> 50 messages, hasMore: true,  next_before_offset: null
//   GET ?limit=50&before=192   -> 22 messages, hasMore: false, oldestSeq: 1
//
// So the store had 241 messages and could answer backwards perfectly well -- by `seq`. What it
// could not do was hand back a BYTE cursor, because that session was already live when the
// daemon started: its transcript was never read into the store, so no archive frontier was ever
// recorded, and `archive_offset` is what produces `next_before_offset`.
//
// The client treated "no byte cursor" as "nothing older", so the feed stopped at the first page.
// The report was "no permite retroceder", and that is the whole of it.
//
// These tests pin the fallback without a browser: the decision is which cursor to send and when
// to stop, and both are pure.

import test from 'node:test';
import assert from 'node:assert/strict';

import { activityCursorParam as nextRequest, adoptActivityCursor as adopt } from '../src/lib/activity-cursor.ts';

// 17 dic: the rule moved to ui/src/lib/activity-cursor.ts and no longer mirrors a copy: the tests
// import the module the store uses. What changed in the rule: a page that carries `first_seq` came
// from the daemon's store and is walked by `seq` first; the byte cursor the store page also hands
// back (the archive frontier) is only used once the store is exhausted or the archive itself
// answers (a page without `first_seq`). Jumping to the frontier on the first page skipped every
// entry the store held between the newest page and the frontier.

test('the bug: a store page with hasMore and no byte cursor still yields a usable seq cursor', () => {
  // Exactly the answer measured on the live session (store page: it carries first_seq).
  const page = { hasMore: true, next_before_offset: null, oldestSeq: 192, first_seq: 192 };
  const cursor = adopt({ byte: null }, page);
  assert.equal(cursor.older, true, 'more exists and the reader must be able to reach it');
  assert.equal(cursor.seq, 192, 'the seq the page reported is the continuation');
  assert.equal(nextRequest(cursor), 'before=192', 'and it is sent as before=');
});

test('a store page with a frontier is walked by seq first, not by the byte offset', () => {
  // The fix for the gap: the same page carries first_seq (store) and next_before_offset (frontier).
  // The next request must stay in the store; the byte cursor is kept for when the store ends.
  const page = { hasMore: true, next_before_offset: 4096, oldestSeq: 400, first_seq: 400 };
  const cursor = adopt({ byte: null }, page);
  assert.equal(cursor.seq, 400, 'the store comes first');
  assert.equal(cursor.byte, 4096, 'the frontier is remembered for later');
  assert.equal(nextRequest(cursor), 'before=400');
  assert.equal(cursor.older, true);
});

test('an archive page (no first_seq) is walked by its byte cursor', () => {
  const cursor = adopt({ byte: null }, { hasMore: true, next_before_offset: 4096 });
  assert.equal(cursor.byte, 4096);
  assert.equal(cursor.seq, null);
  assert.equal(nextRequest(cursor), 'before_offset=4096');
});

test('when the store reaches seq 1 the frontier still lets the walk go on', () => {
  const cursor = adopt({ byte: 4096 }, { hasMore: false, next_before_offset: 4096, oldestSeq: 1, first_seq: 1 });
  assert.equal(cursor.seq, null);
  assert.equal(cursor.older, true, 'the archive behind the frontier is still there');
  assert.equal(nextRequest(cursor), 'before_offset=4096');
});

test('a store page with no frontier and seq 1 ends the walk', () => {
  // `before=1` would answer nothing, and asking again is a request that cannot produce data.
  const cursor = adopt({ byte: null }, { hasMore: false, next_before_offset: null, oldestSeq: 1, first_seq: 1 });
  assert.equal(cursor.older, false);
  assert.equal(cursor.seq, null);
});

test('a page that produced nothing and reports no cursor stops', () => {
  const cursor = adopt({ byte: null }, { hasMore: true, next_before_offset: null, oldestSeq: null });
  assert.equal(cursor.older, false, 'no cursor and no seq is not something to keep asking for');
});

test('an empty page claiming more does not become an infinite walk', () => {
  // The daemon reserves this combination for a real fault. A client must not spin on it.
  assert.equal(adopt({ byte: null }, { hasMore: true }).older, false);
});

test('the first page of a session with no cursors asks for the tail, not for offset 0', () => {
  // `before_offset=0` answers the start of the file, which is the opposite end.
  assert.equal(nextRequest({ byte: null, seq: null }), '');
});

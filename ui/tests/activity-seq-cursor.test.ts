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

/**
 * Mirrors the cursor rule in `companion.svelte.ts`.
 *
 * Duplicated here because the store class needs the browser's socket to instantiate; the rule is
 * three branches and this file exists to state them. If they drift, the e2e in
 * verify/feed-paging.sh is the check: it drives the real daemon.
 */
function nextRequest(state: { byte: number | null; seq: number | null }): string {
  if (state.byte !== null) return `before_offset=${state.byte}`;
  if (state.seq !== null) return `before=${state.seq}`;
  return '';
}

/** What the client should adopt after a page, given the page's own fields. */
function adopt(
  page: { hasMore?: boolean; next_before_offset?: number | null; oldestSeq?: number | null },
  held: { byte: number | null }
): { byte: number | null; seq: number | null; older: boolean } {
  const next = page.next_before_offset;
  if (typeof next === 'number') {
    return { byte: next, seq: null, older: page.hasMore === true && next > 0 };
  }
  const oldest = page.oldestSeq;
  if (typeof oldest !== 'number' || oldest <= 1) {
    return { byte: null, seq: null, older: false };
  }
  return { byte: null, seq: oldest, older: page.hasMore === true && oldest > 1 };
}

test('the bug: a page with hasMore and no byte cursor still yields a usable cursor', () => {
  // Exactly the answer measured on the live session.
  const page = { hasMore: true, next_before_offset: null, oldestSeq: 192 };
  const cursor = adopt(page, { byte: null });
  assert.equal(cursor.older, true, 'more exists and the reader must be able to reach it');
  assert.equal(cursor.seq, 192, 'the seq the page reported is the continuation');
  assert.equal(nextRequest(cursor), 'before=192', 'and it is sent as before=');
});

test('a byte cursor still wins when the archive answered', () => {
  const cursor = adopt({ hasMore: true, next_before_offset: 4096 }, { byte: null });
  assert.equal(cursor.byte, 4096);
  assert.equal(cursor.seq, null, 'no two cursors at once');
  assert.equal(nextRequest(cursor), 'before_offset=4096');
});

test('reaching seq 1 ends the walk instead of looping on it', () => {
  // `before=1` would answer nothing, and asking again is a request that cannot produce data.
  const cursor = adopt({ hasMore: false, next_before_offset: null, oldestSeq: 1 }, { byte: null });
  assert.equal(cursor.older, false);
  assert.equal(cursor.seq, null);
});

test('a page that produced nothing and reports no cursor stops', () => {
  const cursor = adopt({ hasMore: true, next_before_offset: null, oldestSeq: null }, { byte: null });
  assert.equal(cursor.older, false, 'no cursor and no seq is not something to keep asking for');
});

test('an empty page claiming more does not become an infinite walk', () => {
  // The daemon reserves this combination for a real fault. A client must not spin on it.
  assert.equal(adopt({ hasMore: true }, { byte: null }).older, false);
});

test('the first page of a session with no cursors asks for the tail, not for offset 0', () => {
  // `before_offset=0` answers the start of the file, which is the opposite end.
  assert.equal(nextRequest({ byte: null, seq: null }), '');
});

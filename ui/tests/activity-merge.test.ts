// Why these tests exist: the daemon keeps a session's activity in memory, so a
// restarted daemon answers `GET /api/sessions/{id}/activity` with an empty log.
// The client used to replace what it was rendering with that answer, and a
// session a person was reading went blank — not because history was gone from
// the daemon's transcript, but because the daemon had forgotten it. A refetch
// may add to what is on screen; it may not take it away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeActivityById } from '../src/lib/activity-merge.ts';

const entry = (id: number, text: string) => ({ id, kind: 'message', text });

test('a refetch that returns nothing keeps what is already rendered', () => {
  const rendered = [entry(1, 'one'), entry(2, 'two')];
  assert.deepEqual(mergeActivityById(rendered, []), rendered);
});

test('a refetch that returns newer entries appends them, in order', () => {
  const rendered = [entry(1, 'one')];
  const fresh = [entry(1, 'one'), entry(2, 'two')];
  assert.deepEqual(mergeActivityById(rendered, fresh).map((e) => e.id), [1, 2]);
});

test('an entry already rendered is not appended twice', () => {
  const rendered = [entry(1, 'one'), entry(2, 'two')];
  const fresh = [entry(2, 'two'), entry(3, 'three')];
  const merged = mergeActivityById(rendered, fresh);
  assert.deepEqual(merged.map((e) => e.id), [1, 2, 3]);
});

test('the rendered copy wins for an id present on both sides', () => {
  const rendered = [entry(1, 'what the reader is looking at')];
  const fresh = [entry(1, 'an older version of the same entry')];
  assert.equal(mergeActivityById(rendered, fresh)[0].text, 'what the reader is looking at');
});

test('entries with no usable id are kept rather than dropped', () => {
  const rendered = [entry(1, 'one')];
  const fresh = [{ id: null, kind: 'note', text: 'no id' }, entry(1, 'one')];
  const merged = mergeActivityById(rendered, fresh);
  assert.equal(merged.length, 2, 'an entry we cannot key is not silently lost');
  assert.equal(merged[1].text, 'no id');
});

// The window is a window, not an archive. These pin the direction of the cut, which is the part
// that is easy to get backwards: entries arrive at one end and the reader walks the other.
import { MAX_ENTRIES } from '../src/lib/activity.ts';

const many = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: from + i, kind: 'user' as const, title: String(from + i), body: '', at: 0 }));

test('a full window drops the oldest entries when new ones arrive at the bottom', () => {
  const merged = mergeActivityById(many(1, MAX_ENTRIES), many(MAX_ENTRIES + 1, 1), MAX_ENTRIES, 'oldest');
  assert.equal(merged.length, MAX_ENTRIES, 'the window holds its size');
  assert.equal(merged[0].id, 2, 'the oldest gave way');
  assert.equal(merged[merged.length - 1].id, MAX_ENTRIES + 1, 'the newest arrived');
});

// The case that would have destroyed the backwards walk silently: if the prepend dropped the
// OLDEST, the page just fetched would be thrown away and paging would appear to work while doing
// nothing.
test('a full window drops the newest entries when older ones arrive at the top', () => {
  // The real call is `mergeActivityById(older, current, …)`: the fetched page comes first so it
  // lands above what is already rendered.
  const merged = mergeActivityById(many(20, 50), many(100, MAX_ENTRIES), MAX_ENTRIES, 'newest');
  assert.equal(merged.length, MAX_ENTRIES, 'the window holds its size');
  assert.equal(merged[0].id, 20, 'the page just fetched is kept at the top');
  assert.ok(merged.some((e) => e.id === 20), 'and it is readable');
  const newestHeld = 100 + MAX_ENTRIES - 1;
  assert.ok(!merged.some((e) => e.id === newestHeld), 'the bottom is what gave way');
});

// --- the same record arriving twice ---------------------------------------------------------
//
// The owner saw the same blocks twice in the feed and said to match them by date and time.
// This is the mechanism, and it is not the pager's byte cursor: it is that `id` is a client
// counter (`activity.ts` `nextId++`), so the dedupe cannot fire whenever the identical record
// was replayed. Two paths do exactly that, and both are ordinary:
//
//   1. a refetch replays the same store window, and every replayed entry gets a fresh id;
//   2. the backwards pager replays older records that are already on screen, for the same reason.
//
// The result is two entries with different ids, the same text and the same `at` -- which is why
// the timestamp is the only thing that identifies them to a reader.
const stamped = (id: number, text: string, at: number) => ({ id, kind: 'message', text, at });

test('the bug this fixes: two records replayed with new ids used to render four', () => {
  const at = 1_700_000_000_000;
  // Already on screen, from the live path.
  const rendered = [stamped(1, 'Build finished', at), stamped(2, 'Tests passed', at + 1)];
  // The same two records, replayed: same text, same timestamps, ids from the counter again.
  // Before the content key, `seen` matched ids and this produced four entries with two ids
  // each -- the duplicate blocks the owner reported, identifiable only by timestamp.
  const replayed = [stamped(9, 'Build finished', at), stamped(10, 'Tests passed', at + 1)];
  const merged = mergeActivityById(rendered, replayed);
  assert.equal(merged.length, 2, 'two records are two records, however many times they replay');
});

test('the fix: identical text and timestamp is the same record, whatever the id says', () => {
  const at = 1_700_000_000_000;
  const rendered = [stamped(1, 'Build finished', at), stamped(2, 'Tests passed', at + 1)];
  const replayed = [stamped(9, 'Build finished', at), stamped(10, 'Tests passed', at + 1)];
  const merged = mergeActivityById(rendered, replayed);
  assert.equal(merged.length, 2, 'two records stay two records');
  assert.deepEqual(
    merged.map((item) => item.id),
    [1, 2],
    'the rendered copy wins: it is what the reader is looking at'
  );
});

test('two different records with the same timestamp are still two records', () => {
  // `at` alone is not an identity, and a session can emit several entries in the same
  // millisecond. Keying on the timestamp would collapse a burst into one line -- trading
  // duplicates for a silent loss, which is worse because nobody can see it.
  const at = 1_700_000_000_500;
  const rendered = [stamped(1, 'thinking', at)];
  const replayed = [stamped(2, 'tool call', at)];
  assert.equal(mergeActivityById(rendered, replayed).length, 2);
});

test('the same text at a different time is a different record', () => {
  // A repeated message ("ok", "continue") is ordinary in a session. Time separates them.
  const rendered = [stamped(1, 'ok', 1_000)];
  const replayed = [stamped(2, 'ok', 2_000)];
  assert.equal(mergeActivityById(rendered, replayed).length, 2);
});

test('an entry with no id and no timestamp is kept, because it cannot be keyed', () => {
  // Already the rule for a missing id: "cannot key it" is not "duplicate". The same applies
  // once the key includes `at`.
  const rendered = [{ kind: 'message', text: 'orphan' }];
  const fresh = [{ kind: 'message', text: 'orphan' }];
  assert.equal(mergeActivityById(rendered as unknown as { id: unknown }[], fresh as unknown as { id: unknown }[]).length, 2);
});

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

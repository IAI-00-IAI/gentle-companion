import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reduceBridgeMessage } from '../ui/src/lib/activity.ts';

test('a command notice becomes a visible Command entry in the feed', () => {
  const entries = reduceBridgeMessage([], {
    type: 'event',
    event: 'command.notice',
    payload: { text: 'Design canvas: http://127.0.0.1:44983/tok/d/gentle-graph/', level: 'info' }
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'assistant');
  assert.equal(entries[0].title, 'Command');
  assert.match(entries[0].body, /http:\/\/127\.0\.0\.1:44983\/tok\/d\/gentle-graph\//);
});

test('an empty command notice adds nothing to the feed', () => {
  const before = reduceBridgeMessage([], { type: 'event', event: 'agent.start', payload: {} });
  assert.equal(reduceBridgeMessage(before, { type: 'event', event: 'command.notice', payload: { text: '' } }), before);
});

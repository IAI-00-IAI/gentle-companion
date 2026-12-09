// What a federated feed can show, and what it must not pretend (feature federated-feed).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-feed.test.ts
//
// The peer projects with a whitelist: `tool.start` carries `toolName` only, `tool.end` carries
// `toolName` and `isError`. No `input`, no `args`, no `result`, no paths.
//
// So the tests below check two things at once: that the events render, and that an absent body is
// NOT rendered as an empty result. "There is nothing to show" and "it showed nothing" look the
// same in the DOM and are opposite claims about someone else's machine.
//
// The fixtures use the shapes CODY published in the contract, not invented ones.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyFeedReason,
  mergeFederatedDeltas,
  reduceFederatedPage,
  type FederatedFeedPage
} from '../src/lib/federation-feed.ts';

const page = (messages: unknown[]): FederatedFeedPage => ({
  session: '01a25363-b25e-718a-924e-c06fc93d6e20',
  lastSeq: 42,
  messages
});

test('a person and Pi read as their text', () => {
  const lines = reduceFederatedPage(
    page([
      { seq: 40, at: 1_796_810_400_000, event: 'user.message', payload: { title: 'You', text: 'hola' } },
      { seq: 41, at: 1_796_810_401_000, event: 'assistant.delta', payload: { kind: 'text', delta: 'Wrote the report' } }
    ])
  );
  assert.equal(lines.length, 2);
  assert.deepEqual(
    lines.map((line) => [line.kind, line.title, line.body]),
    [
      ['user', 'You', 'hola'],
      ['assistant', 'Pi', 'Wrote the report']
    ]
  );
});

test('a tool says which tool and whether it failed, and claims no result', () => {
  // This is the whitelist: `tool.end` has `toolName` and `isError`, nothing else. An empty body is
  // correct here and the screen says once that there is no result -- not per row.
  const lines = reduceFederatedPage(
    page([
      { seq: 41, event: 'tool.start', payload: { toolName: 'read' } },
      { seq: 42, event: 'tool.end', payload: { toolName: 'read', isError: true } }
    ])
  );
  assert.deepEqual(
    lines.map((line) => [line.kind, line.title, line.body, line.failed]),
    [
      ['tool', 'read', '', false],
      ['tool', 'read', '', true]
    ]
  );
});

test('a tool that carries input or result anyway is not shown with them', () => {
  // The proxy does not de-project, but a future daemon might send more. This console shows what
  // the contract promises and nothing else, so the extra fields never reach the screen.
  const lines = reduceFederatedPage(
    page([
      {
        seq: 41,
        event: 'tool.end',
        payload: { toolName: 'read', isError: false, result: '/home/peer/secreto.txt', input: { path: '/home/peer/' } }
      }
    ])
  );
  assert.equal(lines[0].body, '', 'no result in the body');
  assert.ok(!JSON.stringify(lines).includes('secreto.txt'), 'no path survives this reducer');
  assert.ok(!JSON.stringify(lines).includes('/home/peer'), 'nor any directory');
});

test('consecutive deltas of the same speaker are one line', () => {
  // A page of 50 is mostly deltas; rendered apart, one sentence looks like forty.
  const lines = mergeFederatedDeltas(
    reduceFederatedPage(
      page([
        { seq: 1, event: 'assistant.delta', payload: { delta: 'Wrote ' } },
        { seq: 2, event: 'assistant.delta', payload: { delta: 'the ' } },
        { seq: 3, event: 'assistant.delta', payload: { delta: 'report' } }
      ])
    )
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].body, 'Wrote the report');
});

test('an interruption breaks the merge instead of hiding it', () => {
  // Merging across the tool call would produce one paragraph that reads as if it were continuous.
  const lines = mergeFederatedDeltas(
    reduceFederatedPage(
      page([
        { seq: 1, event: 'assistant.delta', payload: { delta: 'before' } },
        { seq: 2, event: 'tool.end', payload: { toolName: 'read', isError: false } },
        { seq: 3, event: 'assistant.delta', payload: { delta: 'after' } }
      ])
    )
  );
  assert.equal(lines.length, 3, 'three events stay three lines');
  assert.deepEqual(
    lines.map((line) => line.kind),
    ['assistant', 'tool', 'assistant']
  );
});

test('thinking and text do not merge into each other', () => {
  const lines = mergeFederatedDeltas(
    reduceFederatedPage(
      page([
        { seq: 1, event: 'assistant.delta', payload: { kind: 'thinking', delta: 'hmm' } },
        { seq: 2, event: 'assistant.delta', payload: { kind: 'text', delta: 'done' } }
      ])
    )
  );
  assert.equal(lines.length, 2);
  assert.deepEqual(
    lines.map((line) => line.kind),
    ['thinking', 'assistant']
  );
});

test('an event this build does not know is shown raw rather than dropped', () => {
  // A newer daemon may send one, and hiding it would make the feed claim nothing happened.
  const lines = reduceFederatedPage(page([{ seq: 7, event: 'brand.new.event', payload: {} }]));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].kind, 'other');
  assert.equal(lines[0].event, 'brand.new.event');
});

test('a message with no seq cannot be keyed, and is dropped rather than rendered twice', () => {
  const lines = reduceFederatedPage(page([{ event: 'user.message', payload: { text: 'x' } }]));
  assert.deepEqual(lines, []);
});

test('order is the peer\'s, never sorted here', () => {
  // Sorting would hide a peer that sent them wrong, and the seq is what the walk uses.
  const lines = reduceFederatedPage(
    page([
      { seq: 9, event: 'user.message', payload: { text: 'second' } },
      { seq: 2, event: 'user.message', payload: { text: 'first' } }
    ])
  );
  assert.deepEqual(
    lines.map((line) => line.seq),
    [9, 2]
  );
});

test('an empty feed says whether it was quiet or unreadable', () => {
  // An empty list and a failed read look identical on screen and mean opposite things.
  assert.equal(emptyFeedReason(null), 'not-loaded');
  assert.equal(emptyFeedReason(page([])), 'quiet', 'the peer answered, and it has no activity');
  assert.equal(emptyFeedReason({ session: 'x', lastSeq: null, messages: null as unknown as [] }), 'unreadable');
});

test('a page that is not a page yields nothing, not a crash', () => {
  assert.deepEqual(reduceFederatedPage(null), []);
  assert.deepEqual(reduceFederatedPage({ session: 'x', lastSeq: null, messages: null as unknown as [] }), []);
});

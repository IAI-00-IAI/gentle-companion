// The backwards backfill has three stops and they are different things. These tests pin the
// difference, because a chain that confuses them either runs to the end of the history or stops
// claiming there is nothing left when there is.
//
// Written against a pure function: this repo has no DOM harness, and the decision -- how many
// pages, when to stop, whether a stop is an error -- is exactly the part that does not need one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { backfill } from '../src/lib/backfill.ts';

const harness = ({ pages = 10, maxPages = 3 } = {}) => {
  const state = { left: pages, fetched: 0, cancel: false, calls: 0 };
  const options = {
    hasMore: () => state.left > 0,
    loadOne: async () => { state.calls += 1; if (state.left === 0) return false; state.left -= 1; state.fetched += 1; return true; },
    cancelled: () => state.cancel,
    maxPages,
  };
  return { state, options };
};

test('one gesture fetches up to the page cap and then stops', async () => {
  const { state, options } = harness({ pages: 10, maxPages: 3 });
  assert.equal(await backfill(options), 3);
  assert.equal(state.calls, 3, 'three pages, not ten: the cap is what makes a gesture a gesture');
});

test('the chain stops when the backend says there is nothing older', async () => {
  const { state, options } = harness({ pages: 2, maxPages: 5 });
  assert.equal(await backfill(options), 2);
  assert.equal(state.left, 0);
  assert.equal(await backfill(options), 0, 'and asking again produces nothing, not an error');
});

test('a load that produces nothing stops the chain without counting as a page', async () => {
  const options = {
    hasMore: () => true,
    loadOne: async () => false,
    cancelled: () => false,
    maxPages: 3,
  };
  assert.equal(await backfill(options), 0, 'a page that produced nothing is not a page fetched');
});

test('a reader who already went back down causes no read at all', async () => {
  const { state, options } = harness({ pages: 10, maxPages: 3 });
  state.cancel = true;
  assert.equal(await backfill(options), 0);
  assert.equal(state.calls, 0, 'cancelled before the first page means no fetch, not one then stop');
});

// The case that matters once pages come from the transcript file: the read is in flight when the
// reader turns around, so the check after the page is the one that prevents the next read.
test('cancelling during a page stops the next one, and keeps the page already fetched', async () => {
  const { state, options } = harness({ pages: 10, maxPages: 3 });
  const loadOne = options.loadOne;
  options.loadOne = async () => {
    const result = await loadOne();
    state.cancel = true; // the reader turns around while this page is in flight
    return result;
  };
  assert.equal(await backfill(options), 1);
  assert.equal(state.calls, 1, 'the page in flight completed; the next one was not started');
});

test('the cap wins even when there is more history and nobody cancelled', async () => {
  const { state, options } = harness({ pages: 50, maxPages: 2 });
  assert.equal(await backfill(options), 2);
  assert.equal(state.left, 48, 'the remaining history is untouched and reachable by another gesture');
});

test('hasMore is re-read every iteration, so a backend that changes its mind is obeyed', async () => {
  let answers = 0;
  const options = {
    hasMore: () => { answers += 1; return answers <= 2; },
    loadOne: async () => true,
    cancelled: () => false,
    maxPages: 5,
  };
  assert.equal(await backfill(options), 2);
  assert.ok(answers >= 3, 'asked again after each page, not decided once up front');
});

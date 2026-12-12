// When a new service worker should refresh the page (feature service-worker-refresh).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/sw-refresh.test.ts
//
// The worker already calls `skipWaiting` and `clients.claim`, so a new one activates at once.
// The page never asked and never listened, so a client left open kept running the previous
// build's chunks -- which is how a deployed fix can look undeployed.
//
// The two rules below are the ones that break something visible when they are wrong, so they are
// tested rather than trusted: a first visit that reloads, and a page that reloads forever.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UPDATE_CHECK_INTERVAL_MS,
  shouldCheckForUpdate,
  shouldReloadForWorker
} from '../src/lib/sw-refresh.ts';

test('a worker taking over a page that had none does not reload', () => {
  // This is the first visit. `clients.claim()` fires `controllerchange` here too, and reloading
  // would reload every first load forever -- a page that cannot be read because it refreshes.
  assert.equal(shouldReloadForWorker({ hadController: false, alreadyReloaded: false }), false);
});

test('a worker replacing an existing one reloads, because the page runs the old chunks', () => {
  assert.equal(shouldReloadForWorker({ hadController: true, alreadyReloaded: false }), true);
});

test('a page that already reloaded once does not reload again', () => {
  // `controllerchange` can fire again while the reload is in flight; a second reload is a loop.
  assert.equal(shouldReloadForWorker({ hadController: true, alreadyReloaded: true }), false);
});

test('the two refusals stay refused together', () => {
  assert.equal(shouldReloadForWorker({ hadController: false, alreadyReloaded: true }), false);
});

test('the update check waits its interval', () => {
  const now = 1_000_000;
  assert.equal(shouldCheckForUpdate(now - 1000, now), false, 'too soon to ask again');
  assert.equal(shouldCheckForUpdate(now - UPDATE_CHECK_INTERVAL_MS, now), true, 'exactly at the interval');
  assert.equal(shouldCheckForUpdate(now - UPDATE_CHECK_INTERVAL_MS - 1, now), true);
});

test('a page that never checked asks immediately', () => {
  // `NaN` is what an unset timestamp looks like after arithmetic; asking is the safe answer there.
  assert.equal(shouldCheckForUpdate(Number.NaN, Date.now()), true);
});

test('the interval is coarse enough not to be a poll', () => {
  // The file is static and served from memory, but every open client asking every second is a
  // pattern nobody asked for. Five minutes turns a deploy into a refresh without becoming a poll.
  assert.ok(UPDATE_CHECK_INTERVAL_MS >= 60_000, 'at least a minute');
  assert.ok(UPDATE_CHECK_INTERVAL_MS <= 30 * 60_000, 'and not so long that a fix waits half an hour');
});

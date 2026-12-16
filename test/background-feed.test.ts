import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BackgroundWorkTracker } from '../src/background-work.ts';
import { DESKTOP_FEED_TOOL, desktopFeedPath, desktopFeedStamp, readDesktopFeed } from '../src/background-feed.ts';

const startedAt = 1_700_000_000_000;
const now = 1_700_000_500_000;

/** One snapshot in the shape gentle-shell/lib/desktop-feed.ts builds (only the fields used here). */
function snapshot(overrides: { jobs?: unknown; agents?: unknown } = {}) {
  return {
    schema: 'gentle-shell.desktop-feed/v1',
    jobs: overrides.jobs ?? { running: [], recent: [] },
    agents: overrides.agents ?? { items: [], active: 0, spend: { runs: 0, tokens: 0, cost: 0 } }
  };
}

test('desktopFeedPath resolves agentDir the way gentle-shell does, and hashes a non-plain id', () => {
  assert.equal(desktopFeedPath('01a21f58', { GENTLE_PI_AGENT_HOME: '/g', PI_CODING_AGENT_DIR: '/p' }, '/home/x'),
    '/g/desktop/sessions/01a21f58.json');
  assert.equal(desktopFeedPath('01a21f58', { PI_CODING_AGENT_DIR: '/p' }, '/home/x'),
    '/p/desktop/sessions/01a21f58.json');
  assert.equal(desktopFeedPath('01a21f58', {}, '/home/x'),
    '/home/x/.pi/agent/desktop/sessions/01a21f58.json');
  const hashed = createHash('sha256').update('a/b').digest('hex');
  assert.equal(desktopFeedPath('a/b', {}, '/home/x'), `/home/x/.pi/agent/desktop/sessions/${hashed}.json`);
});

test('a missing or malformed snapshot reads as absent, not as an exception', () => {
  const dir = mkdtempSync(join(tmpdir(), 'companion-feed-'));
  const missing = join(dir, 'missing.json');
  assert.equal(readDesktopFeed(missing), undefined);
  assert.equal(desktopFeedStamp(missing), 0);
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{not json');
  assert.equal(readDesktopFeed(broken), undefined);
  const array = join(dir, 'array.json');
  writeFileSync(array, '[1,2]');
  assert.equal(readDesktopFeed(array), undefined);
  const good = join(dir, 'good.json');
  writeFileSync(good, JSON.stringify({ jobs: { running: [], recent: [] } }));
  assert.deepEqual(readDesktopFeed(good), { jobs: { running: [], recent: [] } });
  assert.ok(desktopFeedStamp(good) > 0);
});

test('gentle-shell jobs become shells, with label as name and their own terminal status', () => {
  const tracker = new BackgroundWorkTracker(() => now);
  tracker.ingest(DESKTOP_FEED_TOOL, snapshot({ jobs: {
    running: [{ id: 'j1', label: 'cargo test', startedAt, elapsedMs: 1000 }],
    recent: [
      { id: 'j2', label: 'npm run ui:build', status: 'exited', startedAt, endedAt: startedAt + 1, exitCode: 0, elapsedMs: 1 },
      { id: 'j3', label: 'pkill', status: 'failed', startedAt, endedAt: startedAt + 2, exitCode: 1, elapsedMs: 2 },
      { id: 'j4', label: 'tail -f', status: 'stopped', startedAt, endedAt: startedAt + 3, exitCode: null, elapsedMs: 3 }
    ]
  } }));
  assert.deepEqual(tracker.snapshot(), { shells: [
    { id: 'j1', name: 'cargo test', state: 'running', startedAt },
    { id: 'j2', name: 'npm run ui:build', state: 'exited', startedAt },
    { id: 'j3', name: 'pkill', state: 'failed', startedAt },
    { id: 'j4', name: 'tail -f', state: 'stopped', startedAt }
  ], agents: [] });
});

test('gentle-shell agents map the task states, and absence from the snapshot means stopped', () => {
  const tracker = new BackgroundWorkTracker(() => now);
  tracker.ingest(DESKTOP_FEED_TOOL, snapshot({ agents: { items: [
    { id: 'a1', name: 'scout', state: 'running', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } },
    { id: 'a2', name: 'planner', state: 'waiting', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } },
    { id: 'a3', name: 'reviewer', state: 'queued', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } },
    { id: 'a4', name: 'done', state: 'completed', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } },
    { id: 'a5', name: 'cancelled', state: 'cancelled', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } },
    { id: 'a6', name: 'boom', state: 'timed_out', step: '', model: '', thinking: null, spend: { tokens: 0, cost: 0 } }
  ], active: 3, spend: { runs: 6, tokens: 0, cost: 0 } } }));
  assert.deepEqual(tracker.snapshot().agents, [
    // The feed carries no startedAt for agents: the first observation is the clock (now()).
    { id: 'a1', name: 'scout', state: 'working', startedAt: now },
    { id: 'a2', name: 'planner', state: 'working', startedAt: now },
    { id: 'a3', name: 'reviewer', state: 'queued', startedAt: now },
    { id: 'a4', name: 'done', state: 'stopped' },
    { id: 'a5', name: 'cancelled', state: 'stopped' },
    { id: 'a6', name: 'boom', state: 'failed' }
  ]);
  // a1 was running and no longer appears: it stopped. a4 was already stopped: it keeps its state.
  tracker.ingest(DESKTOP_FEED_TOOL, snapshot({ agents: { items: [
    { id: 'a2', name: 'planner', state: 'running' }
  ], active: 1, spend: { runs: 6, tokens: 0, cost: 0 } } }));
  assert.deepEqual(tracker.snapshot().agents.map(item => [item.id, item.state]), [
    ['a1', 'stopped'], ['a2', 'working'], ['a3', 'stopped'], ['a4', 'stopped'], ['a5', 'stopped'], ['a6', 'failed']
  ]);
});

test('a snapshot without jobs or agents leaves what was observed before alone', () => {
  const tracker = new BackgroundWorkTracker(() => now);
  tracker.ingest(DESKTOP_FEED_TOOL, snapshot({ jobs: { running: [{ id: 'j1', label: 'server', startedAt }], recent: [] } }));
  tracker.ingest(DESKTOP_FEED_TOOL, { schema: 'gentle-shell.desktop-feed/v1', jobs: null, agents: null });
  assert.deepEqual(tracker.snapshot().shells, [{ id: 'j1', name: 'server', state: 'running', startedAt }]);
});

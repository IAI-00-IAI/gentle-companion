import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { getLang, setLang } from '../ui/src/lib/i18n.svelte.ts';
import { sortSessions, statusLabel } from '../ui/src/lib/format.ts';
import type { Session, SessionStatus } from '../ui/src/lib/types.ts';

/**
 * The six session states of Phase 0, and the one claim that separates them.
 *
 * `stopped` used to mean both "sharing was turned off" and "the session is over", so the console
 * painted a live process as finished. The daemon now reports six distinct states; what this file
 * guards is the part the UI owns: only `ended` is over, and the other five stay readable and visible.
 */

const statuses: SessionStatus[] = ['active', 'idle', 'reconnecting', 'disconnected_live', 'sharing_off', 'ended'];

const labels: Record<'en' | 'es', Record<SessionStatus, string>> = {
  en: {
    active: 'Active',
    idle: 'Idle',
    sharing_off: 'Sharing off',
    reconnecting: 'Reconnecting…',
    disconnected_live: 'Offline — session still alive',
    ended: 'Session ended'
  },
  es: {
    active: 'Activo',
    idle: 'Inactivo',
    sharing_off: 'Compartición apagada',
    reconnecting: 'Reconectando…',
    disconnected_live: 'Sin conexión — la sesión sigue viva',
    ended: 'Sesión terminada'
  }
};

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const detail = read('../ui/src/routes/sessions/[id]/+page.svelte');
const home = read('../ui/src/routes/+page.svelte');
const list = read('../ui/src/routes/sessions/+page.svelte');
const card = read('../ui/src/lib/SessionCard.svelte');
const archive = read('../ui/src/lib/ArchiveSession.svelte');
const store = read('../ui/src/lib/companion.svelte.ts');

const session = (id: string, status: SessionStatus): Session => ({
  id, shortTitle: id, cwd: '/project', pid: 1, status, remoteEnabled: true,
  connectedAt: '2026-10-07T10:00:00.000Z'
});

test('all six session statuses have a label in both catalogues', () => {
  const original = getLang();
  try {
    for (const lang of ['en', 'es'] as const) {
      setLang(lang);
      for (const status of statuses) {
        // `t()` falls back to `en`, so only an exact Spanish match proves the key exists in `es`.
        assert.equal(statusLabel(status), labels[lang][status], `${lang} label for ${status}`);
        assert.notEqual(statusLabel(status), 'status.' + status, `${lang} must resolve ${status}`);
      }
    }
  } finally {
    setLang(original);
  }
});

test('the list order reads working first and ended last, never leaving a status unranked', () => {
  // A missing entry in `order` would be `undefined`, which compares false everywhere and would
  // drop that session anywhere in the list without anyone deciding it.
  const sorted = sortSessions([...statuses].reverse().map((status) => session(status, status)))
    .map((entry) => entry.status);
  assert.deepEqual(sorted, ['active', 'idle', 'reconnecting', 'disconnected_live', 'sharing_off', 'ended']);
});

test('only `ended` blocks the prompt and offers the archive action', () => {
  assert.match(detail, /const ended = \$derived\(session\?\.status === 'ended'\);/, 'one derived over-state');
  assert.match(
    detail,
    /const controlsBlocked = \$derived\(Boolean\(pendingCommand\) \|\| readOnly \|\| ended \|\| companion\.connection !== 'online'\);/,
    'the prompt is blocked by `ended` alone'
  );
  assert.doesNotMatch(
    detail,
    /session\??\.status (?:===|!==) '(?:sharing_off|reconnecting|disconnected_live)'/,
    'a live condition is not an end: those sessions keep a working composer'
  );
  assert.doesNotMatch(detail, /status (?:===|!==) 'stopped'/, '`stopped` is no longer a session status');

  assert.match(archive, /disabled=\{busy \|\| session\.status !== 'ended'\}/, 'archive is enabled by `ended` alone');
  assert.match(archive, /if \(busy \|\| session\.status !== 'ended'\) return;/, 'and it refuses to act otherwise');
  assert.match(
    store,
    /if \(!session \|\| session\.status !== 'ended'\) throw new Error\('Only ended sessions can be archived\.'\);/,
    'the store guard agrees with the control'
  );
  assert.match(
    card,
    /\{#if session\.status === 'ended'\}<div class="row-actions"><ArchiveSession \{session\} \/><\/div>\{\/if\}/,
    'the card offers the action only on an ended row'
  );
  assert.match(card, /class:ended=\{session\.status === 'ended'\}/, 'and marks only that row as closed');
});

test('a sharing-off or lost-socket session stays visible; only `ended` leaves the live set', () => {
  assert.match(
    home,
    /const live = \$derived\(companion\.sessions\.filter\(\(session\) => session\.status !== 'ended'\)\);/,
    'the home live set excludes the ended status and nothing else'
  );
  assert.match(
    home,
    /value: companion\.sessions\.filter\(\(s\) => s\.remoteEnabled && s\.status !== 'ended'\)\.length/,
    'the phone stat counts those same live sessions'
  );
  assert.doesNotMatch(
    home,
    /status !== '(?:sharing_off|reconnecting|disconnected_live)'/,
    'sharing off and a lost socket are alive, so they are never filtered out'
  );

  // The filter counter and option follow the same truth; the option used to be `stopped`.
  assert.match(list, /ended: companion\.sessions\.filter\(\(s\) => s\.status === 'ended'\)\.length/);
  assert.match(list, /\{ value: 'ended' as Filter, label: t\('sessions\.filter\.ended'\) \}/);
  assert.doesNotMatch(list, /'stopped'/, 'no filter value or counter still names `stopped`');
});

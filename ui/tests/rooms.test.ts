// Rooms (rooms-v1) F1: read-only view on the console.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/rooms.test.ts
//
// The request windows, shapes, operator choice, cursors and outcome mapping are pure and are
// called; the store's WS wiring and the page's rendering rules are asserted on the sources.
// The contract is CODY's (daemon) backed by gentle-intercom's docs/rooms-cli-contract.md.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ROOMS_PAGE_SIZE,
  ROOMS_PANEL_KEY,
  ROOM_LEVELS,
  canAdministerAcl,
  isRoomLevel,
  levelLabelKey,
  operatorLevel,
  parsePanelOpen,
  roomAclBody,
  roomAclFrom,
  roomAclPath,
  emptyDraft,
  loadedDecisions,
  roomDraftBody,
  roomEntryPostPath,
  roomJoinAnswer,
  roomJoinPath,
  roomLeavePath,
  roomPostAnswer,
  validRoomName,
  cursorsKey,
  entryAuthor,
  entryKindKey,
  entryReferenceLabel,
  entrySummary,
  entryVia,
  ROOM_LINK_LEVELS,
  isRoomLinkLevel,
  parseLinkTopics,
  roomLinkBody,
  roomLinksFrom,
  roomLinksPath,
  abbreviateParticipant,
  isFederatedParticipant,
  matchesKnownParticipant,
  participantDisplay,
  participantOptions,
  participantSource,
  ROOM_ACL_RESOLVED_STATUSES,
  aclResolvedDisplay,
  isAclResolvedStatus,
  roomAclResolvedFrom,
  hasOlderEntries,
  intercomContext,
  isValidOperator,
  mergeEntries,
  moveCursor,
  newDecisions,
  olderWindow,
  parseCursors,
  pickOperator,
  roomEntriesFrom,
  roomEntriesPath,
  roomListFrom,
  roomTitle,
  roomUnread,
  roomsErrorState,
  roomsPath,
  seedCursors,
  supersededIds,
  tailWindow,
  totalUnread,
  type RoomEntry,
  type RoomInfo
} from '../src/lib/rooms.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/rooms/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/routes/+layout.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

function entry(partial: Partial<RoomEntry> & { seq: number; id: string }): RoomEntry {
  return {
    room: 'design',
    kind: 'message',
    from: { id: 'session-1', name: 'LABY' },
    ts: 1_700_000_000_000,
    text: 'text',
    ...partial
  };
}

test('the intercom context reads as unavailable unless the daemon says available with operators', () => {
  // Was { available: false, operators: [], defaultOperator: '' } — the context now also carries the
  // optional F5 gateway status, which reads as "not reported" (null / empty) when absent.
  assert.deepEqual(intercomContext(undefined), { available: false, operators: [], defaultOperator: '', gatewayActive: null, gatewayError: '', gatewayAppliedBy: '' });
  assert.equal(intercomContext(null).available, false);
  assert.deepEqual(intercomContext({ available: true, operators: ['companion', 'human'], defaultOperator: 'companion' }), {
    available: true,
    operators: ['companion', 'human'],
    defaultOperator: 'companion',
    gatewayActive: null,
    gatewayError: '',
    gatewayAppliedBy: ''
  });
  // No operators = nothing this console could sign as: not available.
  assert.equal(intercomContext({ available: true, operators: [], defaultOperator: 'companion' }).available, false);
  // Bad names are dropped; a default not in the list falls back to the first operator.
  const cleaned = intercomContext({ available: true, operators: ['companion', 'bad name', 'human', 'companion'], defaultOperator: 'ghost' });
  assert.deepEqual(cleaned.operators, ['companion', 'human']);
  assert.equal(cleaned.defaultOperator, 'companion');
  assert.equal(isValidOperator('companion'), true);
  assert.equal(isValidOperator('bad name'), false);
  assert.equal(isValidOperator(''), false);
  assert.equal(isValidOperator('a'.repeat(65)), false);
});

test('the active operator is the stored one while it is configured, else the daemon default', () => {
  const ctx = { available: true, operators: ['companion', 'human'], defaultOperator: 'companion' };
  assert.equal(pickOperator('human', ctx), 'human');
  assert.equal(pickOperator('removed', ctx), 'companion', 'a removed name must not keep signing');
  assert.equal(pickOperator('', ctx), 'companion');
  assert.equal(pickOperator(null, ctx), 'companion');
  const other = { available: true, operators: ['human', 'ricardo'], defaultOperator: 'ricardo' };
  assert.equal(pickOperator('human', other), 'human');
  assert.equal(pickOperator('companion', other), 'ricardo');
  assert.equal(pickOperator(null, { available: false, operators: [], defaultOperator: '' }), '');
});

test('the request paths carry the operator, the pagination and the encoding', () => {
  assert.equal(roomsPath('companion'), '/api/rooms?operator=companion');
  assert.equal(roomsPath(''), '/api/rooms');
  assert.equal(roomsPath('my op'), '/api/rooms?operator=my%20op');
  assert.equal(
    roomEntriesPath('design', { since: 70, limit: 50, operator: 'human' }),
    '/api/rooms/design/entries?since=70&limit=50&operator=human'
  );
  assert.equal(roomEntriesPath('a b', { since: -3, limit: 999, operator: 'companion' }), '/api/rooms/a%20b/entries?since=0&limit=200&operator=companion');
  assert.equal(roomEntriesPath('design', { since: 0, limit: 0, operator: 'companion' }).includes('limit=1'), true);
  assert.equal(roomEntriesPath('design'), '/api/rooms/design/entries?since=0');
});

test('the pagination windows ask for the newest page and for the one before it', () => {
  assert.deepEqual(tailWindow(120, 50), { since: 70, limit: 50 });
  assert.deepEqual(tailWindow(10, 50), { since: 0, limit: 50 });
  assert.deepEqual(tailWindow(0, 50), { since: 0, limit: 50 });
  assert.deepEqual(olderWindow(71, 50), { since: 20, limit: 50 });
  assert.deepEqual(olderWindow(3, 50), { since: 0, limit: 50 });
  assert.equal(ROOMS_PAGE_SIZE, 50);
  assert.equal(hasOlderEntries([entry({ seq: 5, id: 'a' })]), true);
  assert.equal(hasOlderEntries([entry({ seq: 1, id: 'a' })]), false);
  assert.equal(hasOlderEntries([]), false);
});

test('merging pages keeps ascending seqs and never duplicates an entry', () => {
  const older = [entry({ seq: 1, id: 'a' }), entry({ seq: 2, id: 'b' })];
  const newer = [entry({ seq: 2, id: 'b' }), entry({ seq: 3, id: 'c' })];
  assert.deepEqual(mergeEntries(older, newer).map((item) => item.seq), [1, 2, 3]);
  assert.deepEqual(mergeEntries([], newer).map((item) => item.seq), [2, 3]);
  assert.deepEqual(mergeEntries(older, []).map((item) => item.seq), [1, 2]);
});

test('the answer shapes are validated defensively', () => {
  assert.deepEqual(roomListFrom({ rooms: [{ room: 'design', members: 5, lastSeq: 12 }, { room: '' }, { members: 1 }, 'x'] }), [
    { room: 'design', members: 5, lastSeq: 12 }
  ]);
  assert.deepEqual(roomListFrom(undefined), []);
  assert.deepEqual(roomListFrom({ rooms: 'nope' }), []);

  const page = roomEntriesFrom({
    room: 'design',
    entries: [
      { seq: 2, id: 'b', kind: 'proposal', from: { id: 's1' }, ts: 10, text: 'use A', topic: 'codec', basis: ['x'] },
      { seq: 1, id: 'a', kind: 'decision', from: { id: 'human', name: 'Ricardo' }, ts: 5, text: 'adopt A', replyTo: 'p1', supersedes: 'd0', basis: ['a1', 'a2'] },
      { seq: 3, id: 'bad', kind: 'other', from: { id: 's1' }, ts: 1, text: 'nope' },
      { seq: 4, id: 'noauthor', kind: 'message', from: {}, ts: 1, text: 'nope' }
    ],
    nextSeq: 7
  });
  assert.deepEqual(page.entries.map((item) => item.seq), [1, 2]);
  assert.equal(page.entries[0].topic, undefined);
  assert.equal(page.entries[0].replyTo, 'p1');
  assert.equal(page.entries[0].supersedes, 'd0');
  assert.deepEqual(page.entries[0].basis, ['a1', 'a2']);
  assert.equal(page.entries[1].topic, 'codec');
  assert.equal(page.entries[1].from.name, undefined);
  assert.equal(page.nextSeq, 7);
  assert.equal(roomEntriesFrom({ entries: [entry({ seq: 3, id: 'c' })], nextSeq: 'x' }).nextSeq, 3);
  assert.deepEqual(roomEntriesFrom(null), { entries: [], nextSeq: 0, cached: false });
});

test('entries render their author, kind, references and supersession', () => {
  assert.equal(entryAuthor(entry({ seq: 1, id: 'a', from: { id: 's1', name: 'LABY' } })), 'LABY');
  assert.equal(entryAuthor(entry({ seq: 1, id: 'a', from: { id: 'human', name: '  ' } })), 'human');
  assert.equal(entryKindKey('message'), 'rooms.kind.message');
  assert.equal(entryKindKey('proposal'), 'rooms.kind.proposal');
  assert.equal(entryKindKey('decision'), 'rooms.kind.decision');
  const seqById = new Map([['a', 12], ['b', 13]]);
  assert.equal(entryReferenceLabel('a', seqById), '#12');
  assert.equal(entryReferenceLabel('missing', seqById), '…');
  assert.equal(roomTitle('design'), '#design');
  assert.equal(roomTitle('#design'), '#design');

  const entries = [
    entry({ seq: 11, id: 'd0', kind: 'decision' }),
    entry({ seq: 14, id: 'd1', kind: 'decision', supersedes: 'd0' })
  ];
  assert.deepEqual([...supersededIds(entries)], ['d0']);
  const known = new Set(['d1']);
  const fresh = newDecisions(known, [...entries, entry({ seq: 15, id: 'm1', kind: 'message' })]);
  assert.deepEqual(fresh.map((item) => item.id), ['d0']);
  assert.equal(fresh[0].kind, 'decision');
});

test('cursors are seeded with the history, are per operator and only move forward', () => {
  assert.equal(cursorsKey('companion'), 'gentle-companion-rooms-cursors:companion');
  assert.deepEqual(parseCursors('{"design":3,"x":-1,"y":"z"}'), { design: 3 });
  assert.deepEqual(parseCursors('not json'), {});
  assert.deepEqual(parseCursors(null), {});
  const rooms: RoomInfo[] = [
    { room: 'design', members: 3, lastSeq: 14 },
    { room: 'release', members: 2, lastSeq: 4 }
  ];
  const seeded = seedCursors({ design: 10 }, rooms);
  assert.deepEqual(seeded, { design: 10, release: 4 });
  assert.equal(roomUnread(rooms[0], seeded.design), 4);
  assert.equal(roomUnread(rooms[1], seeded.release), 0);
  assert.equal(roomUnread(rooms[0], undefined), 0, 'an unknown cursor never claims unread history');
  assert.equal(totalUnread(rooms, { design: 10, release: 4 }), 4);
  assert.deepEqual(moveCursor({ design: 10 }, 'design', 14), { design: 14 });
  const same = { design: 10 };
  assert.equal(moveCursor(same, 'design', 8), same, 'a stale seq never moves the cursor back');
});

test('outcomes map to catalogue keys and keep the daemon sentence verbatim', () => {
  const forbidden = roomsErrorState(new ApiError(403, 'forbidden', { outcome: 'room_forbidden', code: 'E_ROOM_FORBIDDEN', message: 'Room not readable.' }));
  assert.equal(forbidden.messageKey, 'rooms.error.room_forbidden');
  assert.equal(forbidden.detail, 'Room not readable.');
  const down = roomsErrorState(new ApiError(503, 'down', { outcome: 'intercom_unavailable', message: 'broker not running' }));
  assert.equal(down.messageKey, 'rooms.error.intercom_unavailable');
  assert.equal(down.outcome, 'intercom_unavailable');
  assert.equal(roomsErrorState(new ApiError(400, 'x', { outcome: 'something_new' })).messageKey, 'rooms.error.failed');
  assert.equal(roomsErrorState(new ApiError(500, 'plain refusal', null)).detail, 'plain refusal');
  assert.equal(roomsErrorState(new Error('boom')).messageKey, 'rooms.error.failed');
  const summary = entrySummary(entry({ seq: 1, id: 'a', text: 'uno\ndos ' + 'x'.repeat(200) }), 20);
  assert.equal(summary.endsWith('…'), true);
  assert.ok(summary.length <= 20);
  assert.equal(summary.includes('\n'), false);
});

test('the store reads intercom from the context and reacts to the two signals', () => {
  assert.match(companion, /import \{ intercomContext \} from '\.\/rooms\.ts'/, 'the normaliser is shared');
  assert.match(companion, /intercomAvailable = \$state\(false\)/);
  assert.match(companion, /intercomOperators = \$state<string\[\]>\(\[\]\)/);
  assert.match(companion, /intercomOperator = \$state\(''\)/);
  assert.match(companion, /private applyIntercom\(raw: unknown\)[\s\S]{0,400}?this\.intercomAvailable = context\.available;[\s\S]{0,200}?this\.intercomOperators = context\.operators;[\s\S]{0,200}?this\.intercomOperator = context\.defaultOperator;/);
  // Both context reads apply it: boot and the one that answers devices.update/resync.
  const boot = companion.slice(companion.indexOf('async boot()'), companion.indexOf('if (!this.paired) return;'));
  assert.match(boot, /this\.applyIntercom\(context\.intercom\)/);
  assert.match(companion, /async refreshUploadPolicy\(\)[\s\S]{0,800}?this\.applyIntercom\(context\.intercom\)/);
  // Signals: intercom.update re-reads the context; rooms.update only calls the observer.
  assert.match(companion, /case 'intercom\.update':[\s\S]{0,300}?this\.refreshUploadPolicy\(\)/);
  assert.match(companion, /case 'rooms\.update':[\s\S]{0,300}?this\.onRoomsUpdate\?\.\(\)/);
  assert.match(companion, /onRoomsUpdate\?: \(\) => void/);
});

test('the page offers the operator picker, the absent state, kind cards and the unread badge', () => {
  // The page asks for the federated list too; roomsPath stays as the local-only builder.
  assert.match(page, /roomsFederatedListPath\(operator\)/, 'the list comes from the rooms endpoint with its federated groups');
  assert.match(page, /roomEntriesPath\(room, \{ \.\.\.window, operator, host \}\)/, 'entries carry the window, operator and gateway host');
  assert.match(page, /roomEntriesPath\(room, \{ since, limit: 200, operator, host \}\)/, 'the signal appends from the last seq');
  assert.match(page, /entryKindKey\(entry\.kind\)/, 'kind label comes from the map');
  assert.match(page, /class="entry \{entry\.kind\}"/, 'the card carries its kind');
  assert.match(page, /rooms\.unavailable\.title/, 'the absent state names gentle-intercom');
  assert.match(page, /roomUnread\(info, cursors\[info\.room\]\)/, 'the badge counts unread entries');
  assert.match(page, /onchange=\{\(event\) => changeOperator\(event\.currentTarget\.value\)\}/, 'the operator picker changes the signer');
  assert.match(page, /ROOMS_OPERATOR_KEY/, 'the chosen operator is remembered');
  assert.match(page, /companion\.onRoomsUpdate = \(\) => void onRoomsSignal\(\)/, 'the signal drives the refresh');
  // The signal captures the open room (and host) so a late answer cannot toast for another one.
  assert.match(page, /toastDecision\(room, decision\)/, 'a new decision is announced for the room it belongs to');
  assert.match(layout, /href: '\/rooms'/, 'the nav entry exists');
  // Rooms are visible on the device too: the nav entry is not admin-only.
  const navLine = layout.split('\n').find((line) => line.includes("href: '/rooms'")) ?? '';
  assert.equal(navLine.includes('admin: true'), false);
});

test('every rooms key exists in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'shell.nav.rooms',
    'rooms.eyebrow',
    'rooms.title',
    'rooms.subtitle',
    'rooms.operator.label',
    'rooms.operator.aria',
    'rooms.loading',
    'rooms.list.label',
    'rooms.list.empty',
    'rooms.list.members',
    'rooms.list.unread.aria',
    'rooms.list.pick',
    'rooms.log.label',
    'rooms.entries.loading',
    'rooms.entries.empty',
    'rooms.entries.older',
    'rooms.entries.latest',
    'rooms.kind.message',
    'rooms.kind.proposal',
    'rooms.kind.decision',
    'rooms.entry.topic.aria',
    'rooms.entry.reply.aria',
    'rooms.entry.basis',
    'rooms.entry.supersedes',
    'rooms.entry.superseded',
    'rooms.entry.via',
    'rooms.unavailable.title',
    'rooms.unavailable.body',
    'rooms.unavailable.operators',
    'rooms.toast.decision',
    'rooms.error.operator_not_configured',
    'rooms.error.room_forbidden',
    'rooms.error.room_not_found',
    'rooms.error.room_invalid',
    'rooms.error.intercom_unavailable',
    'rooms.error.intercom_timeout',
    'rooms.error.intercom_failed',
    'rooms.error.bad_request',
    'rooms.error.failed'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


// ---------------------------------------------------------------------------
// F2: participating
// ---------------------------------------------------------------------------

test('the room name rule matches the daemon (first alphanumeric, then [A-Za-z0-9._-], 1..64)', () => {
  for (const ok of ['design', 'codec-v2', 'a.b_c', 'R1', 'x'.repeat(64)]) assert.equal(validRoomName(ok), true, ok);
  for (const bad of ['', '-lead', '.dot', '_under', 'has space', 'acentué', 'x'.repeat(65), 'a/b']) {
    assert.equal(validRoomName(bad), false, JSON.stringify(bad));
  }
  assert.equal(validRoomName(null), false);
});

test('the write paths carry the operator and the encoded room', () => {
  assert.equal(roomEntryPostPath('design', 'companion'), '/api/rooms/design/entries?operator=companion');
  assert.equal(roomEntryPostPath('a b', ''), '/api/rooms/a%20b/entries');
  assert.equal(roomJoinPath('design', 'human'), '/api/rooms/design/join?operator=human');
  assert.equal(roomLeavePath('design', 'human'), '/api/rooms/design/leave?operator=human');
});

test('the composer builds the body the daemon kind table accepts', () => {
  // message: text required, topic never sent, basis/supersedes never sent, replyTo allowed.
  const message = roomDraftBody({ ...emptyDraft('message'), text: '  hola  ', topic: 'ignored', basis: ['a'], supersedes: 'd0', replyTo: 'e1' }, { entryIds: new Set(['e1']) });
  assert.deepEqual(message, { ok: true, body: { kind: 'message', text: 'hola', replyTo: 'e1' } });

  const emptyText = roomDraftBody({ ...emptyDraft('message'), text: '   ' });
  assert.deepEqual(emptyText, { ok: false, errors: ['rooms.composer.error.text_required'] });

  // proposal: topic required.
  const noTopic = roomDraftBody({ ...emptyDraft('proposal'), text: 'usar A' });
  assert.deepEqual(noTopic, { ok: false, errors: ['rooms.composer.error.topic_required'] });
  const proposal = roomDraftBody({ ...emptyDraft('proposal'), text: 'usar A', topic: ' codec ', basis: ['x'], supersedes: 'y' });
  assert.deepEqual(proposal, { ok: true, body: { kind: 'proposal', text: 'usar A', topic: 'codec' } });

  // decision: topic optional; basis deduped and trimmed; supersedes must be a loaded decision.
  const decision = roomDraftBody(
    { ...emptyDraft('decision'), text: 'adoptar A', topic: '', basis: [' e1 ', 'e1', 'e2', ''], supersedes: 'd0' },
    { entryIds: new Set(['e1', 'e2']), decisionIds: new Set(['d0']) }
  );
  assert.deepEqual(decision, { ok: true, body: { kind: 'decision', text: 'adoptar A', basis: ['e1', 'e2'], supersedes: 'd0' } });
  const withTopic = roomDraftBody({ ...emptyDraft('decision'), text: 'x', topic: 'codec' });
  assert.deepEqual(withTopic, { ok: true, body: { kind: 'decision', text: 'x', topic: 'codec' } });

  // references the page cannot honour
  const badReply = roomDraftBody({ ...emptyDraft('message'), text: 'x', replyTo: 'ghost' }, { entryIds: new Set(['e1']) });
  assert.deepEqual(badReply, { ok: false, errors: ['rooms.composer.error.reply_unknown'] });
  const badSupersedes = roomDraftBody(
    { ...emptyDraft('decision'), text: 'x', supersedes: 'not-a-decision' },
    { decisionIds: new Set(['d0']) }
  );
  assert.deepEqual(badSupersedes, { ok: false, errors: ['rooms.composer.error.supersedes_decision'] });

  // two problems collected at once, and an unknown kind refused outright
  const both = roomDraftBody({ ...emptyDraft('proposal'), text: '', topic: '' });
  assert.deepEqual(both, { ok: false, errors: ['rooms.composer.error.text_required', 'rooms.composer.error.topic_required'] });
  assert.deepEqual(roomDraftBody({ ...emptyDraft('message'), kind: 'poll' as never, text: 'x' }), {
    ok: false,
    errors: ['rooms.composer.error.kind_invalid']
  });
  assert.equal(emptyDraft().kind, 'message');
});

test('the 201 and join answers are read defensively', () => {
  const raw = { seq: 16, id: 'e16', room: 'design', kind: 'decision', from: { id: 'companion' }, ts: 5, text: 'x', topic: 't' };
  const posted = roomPostAnswer({ room: 'design', seq: 16, entry: raw, entryId: 'e16' });
  assert.equal(posted.room, 'design');
  assert.equal(posted.seq, 16);
  assert.equal(posted.entryId, 'e16');
  assert.equal(posted.entry?.kind, 'decision');
  assert.equal(posted.entry?.from.name, undefined);
  assert.equal(roomPostAnswer({}).entry, null);
  assert.deepEqual(roomJoinAnswer({ room: 'design', seq: 4 }), { room: 'design', seq: 4 });
  assert.deepEqual(roomJoinAnswer({ room: 'design' }), { room: 'design', seq: null });
  assert.deepEqual(roomJoinAnswer(null), { room: '', seq: null });
  const decisions = loadedDecisions([entry({ seq: 1, id: 'm' }), entry({ seq: 2, id: 'p', kind: 'proposal' }), entry({ seq: 3, id: 'd', kind: 'decision' })]);
  assert.deepEqual(decisions.map((item) => item.id), ['d']);
});

test('the page posts the entry, joins/creates a room, leaves it and shows the daemon sentence', () => {
  assert.match(page, /roomEntryPostPath\(room, operator, host\)/, 'posts through the entry route, with the gateway host when federated');
  assert.match(page, /body: JSON\.stringify\(result\.body\)/, 'the validated body is what travels');
  // The body now also receives whether the open room is federated: attachments are refused there.
  assert.match(page, /roomDraftBody\(draft, \{ entryIds: ids, decisionIds, federated: Boolean\(selectedHost\) \}\)/, 'the daemon kind table is checked first');
  assert.match(page, /rooms\.composer\.send\.' \+ draft\.kind/, 'the submit label follows the kind');
  assert.match(page, /rooms\.composer\.error\.|draftErrors/, 'the validation keys are drawn');
  assert.match(page, /postError = roomsErrorState\(error\)/, 'a refusal keeps the daemon sentence');
  assert.match(page, /roomJoinPath\(name, operator\)/, 'a new room is a join');
  assert.match(page, /validRoomName\(name\)/, 'the room name is checked before asking');
  assert.match(page, /roomLeavePath\(room, operator, host\)/, 'leaving is a post to the leave route, with the gateway host when federated');
  assert.match(page, /aria-labelledby="new-room-title"/, 'the new-room dialog exists');
  assert.match(page, /class="composer"/, 'the composer is in the room view');
  assert.match(page, /rooms\.composer\.success\.decision/, 'a posted decision is announced');
  assert.match(page, /startReply\(entry\)/, 'each entry can prefill a reply');
});

test('the F2 keys and the new outcome keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'rooms.error.room_duplicate',
    'rooms.error.room_last_admin',
    'rooms.error.room_refused',
    'rooms.error.room_unsupported',
    'rooms.composer.label',
    'rooms.composer.kind',
    'rooms.composer.text.label',
    'rooms.composer.text.placeholder',
    'rooms.composer.topic.label',
    'rooms.composer.topic.placeholder',
    'rooms.composer.reply.label',
    'rooms.composer.reply.none',
    'rooms.composer.basis.label',
    'rooms.composer.basis.hint',
    'rooms.composer.supersedes.label',
    'rooms.composer.supersedes.none',
    'rooms.composer.send.message',
    'rooms.composer.send.proposal',
    'rooms.composer.send.decision',
    'rooms.composer.sending',
    'rooms.composer.success.decision',
    'rooms.composer.error.kind_invalid',
    'rooms.composer.error.text_required',
    'rooms.composer.error.topic_required',
    'rooms.composer.error.reply_unknown',
    'rooms.composer.error.supersedes_decision',
    'rooms.entry.reply.action',
    'rooms.new.action',
    'rooms.new.title',
    'rooms.new.body',
    'rooms.new.name.label',
    'rooms.new.name.placeholder',
    'rooms.new.create',
    'rooms.new.cancel',
    'rooms.new.error.name',
    'rooms.leave.action',
    'rooms.leave.confirm',
    'rooms.leave.confirm.action',
    'rooms.leave.confirm.cancel'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


test('the rooms panel folds from its title and shows how many rooms there are', () => {
  // This test used to assert the layout of two cards side by side (`.rooms-layout.collapsed`
  // with its own grid, the subpanel as a sibling card), and later a centred title in a
  // three-area header grid. Ricardo asked for the header aligned instead (the room name does
  // not need to be centred), so it is now one flex row: switch, title, actions pushed right,
  // and the subpanel still lives inside `.room-body`.
  assert.equal(ROOMS_PANEL_KEY, 'gentle-companion-rooms-panel');
  assert.equal(parsePanelOpen('closed'), false, 'only an explicit closed folds the panel');
  assert.equal(parsePanelOpen('open'), true);
  assert.equal(parsePanelOpen(null), true, 'no preference means the panel is expanded');
  // The «Salas» title is the switch: an accessible button with aria-expanded/controls, remembered.
  assert.match(page, /class="rooms-toggle"/);
  assert.match(page, /aria-expanded=\{panelOpen\}/);
  assert.match(page, /aria-controls="rooms-list-items"/);
  assert.match(page, /onclick=\{togglePanel\}/);
  assert.match(page, /localStorage\.setItem\(ROOMS_PANEL_KEY/);
  assert.match(page, /panelOpen = readPanelOpen\(\)/);
  // The count rides in the same button, named for assistive tech.
  assert.match(page, /rooms\.list\.count\.aria', \{ count: visibleRoomCount \}/);
  assert.match(page, />\{visibleRoomCount\}</, 'the number of rooms is drawn, local plus federated');
  // One panel: the switch sits at the left of the room header and the subpanel inside the body.
  assert.match(page, /class="room-panel card"/);
  assert.match(page, /class="room-head"/);
  assert.match(page, /\.room-head \{ display: flex; align-items: center;[^}]*flex-wrap: wrap;/);
  assert.ok(!page.includes("grid-template-areas: 'left center right'"), 'the centred grid header is gone');
  assert.match(page, /\.head-center \{ display: flex; align-items: center;[^}]*text-align: left;/);
  assert.match(page, /\.head-right \{[^}]*margin-left: auto;/);
  assert.match(page, /<div class="head-center">[\s\S]{0,300}?<h2>\{roomTitle\(selected\)\}<\/h2>/);
  assert.match(page, /class:with-list=\{panelOpen\}/);
  assert.match(page, /\{#if panelOpen\}\s*<aside id="rooms-list-items" class="rooms-subpanel"/);
  assert.match(page, /\.room-body\.with-list \{ grid-template-columns: minmax\(190px, 240px\) minmax\(0, 1fr\); \}/);
  assert.match(page, /\.rooms-subpanel \{[^}]*border-right: 1px solid var\(--border\)/);
  // Folded, «New room» folds with the subpanel; the log keeps the width.
  assert.doesNotMatch(page, /class="rooms-layout"/, 'the two-card layout is gone');
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    assert.notEqual(t('rooms.list.count.aria'), 'rooms.list.count.aria');
  }
  setLang('es');
  assert.equal(t('rooms.list.count.aria'), '{count} salas');
  setLang('en');
  assert.equal(i18n.match(/'rooms\.list\.count\.aria':/g)?.length, 2);
});


// ---------------------------------------------------------------------------
// F3: administering the room ACL
// ---------------------------------------------------------------------------

test('the ACL levels are the ordered five, and only those are valid', () => {
  assert.deepEqual([...ROOM_LEVELS], ['read', 'comment', 'propose', 'decide', 'admin']);
  for (const level of ROOM_LEVELS) {
    assert.equal(isRoomLevel(level), true, level);
    assert.equal(levelLabelKey(level), 'rooms.level.' + level);
  }
  for (const bad of ['write', 'owner', '', null, 3]) assert.equal(isRoomLevel(bad), false, String(bad));
});

test('the ACL route and answer shape are the agreed ones, and malformed rows are dropped', () => {
  assert.equal(roomAclPath('design', 'companion'), '/api/rooms/design/acl?operator=companion');
  assert.equal(roomAclPath('a b', ''), '/api/rooms/a%20b/acl');
  const parsed = roomAclFrom({
    room: 'design',
    acl: [
      { participant: 'companion', level: 'admin' },
      { participant: 'human', level: 'read' },
      { participant: '', level: 'read' },
      { participant: 'x', level: 'write' },
      'nope'
    ]
  });
  assert.equal(parsed.room, 'design');
  assert.deepEqual(parsed.acl, [
    { participant: 'companion', level: 'admin' },
    { participant: 'human', level: 'read' }
  ]);
  assert.deepEqual(roomAclFrom(null).acl, []);
});

test('grant and revoke bodies follow the contract, and the operator level decides who edits', () => {
  assert.deepEqual(roomAclBody('grant', ' human ', 'comment'), {
    ok: true,
    body: { action: 'grant', participant: 'human', level: 'comment' }
  });
  assert.deepEqual(roomAclBody('revoke', 'human'), { ok: true, body: { action: 'revoke', participant: 'human' } });
  assert.deepEqual(roomAclBody('grant', '  ', 'comment'), { ok: false, errors: ['rooms.acl.error.participant_required'] });
  assert.deepEqual(roomAclBody('revoke', ''), { ok: false, errors: ['rooms.acl.error.participant_required'] });
  assert.deepEqual(roomAclBody('grant', 'human', 'write'), { ok: false, errors: ['rooms.acl.error.level_invalid'] });
  assert.deepEqual(roomAclBody('grant', 'human'), { ok: false, errors: ['rooms.acl.error.level_invalid'] });

  const acl = [
    { participant: 'companion', level: 'admin' as const },
    { participant: 'human', level: 'comment' as const }
  ];
  assert.equal(operatorLevel(acl, 'companion'), 'admin');
  assert.equal(operatorLevel(acl, 'human'), 'comment');
  assert.equal(operatorLevel(acl, 'ghost'), null);
  assert.equal(canAdministerAcl('admin'), true);
  assert.equal(canAdministerAcl('decide'), false);
  assert.equal(canAdministerAcl(null), false);
});

test('the participants dialog reads, grants, re-levels and revokes through the daemon', () => {
  assert.match(page, /roomAclPath\(room, operator, host\)/, 'one path owns GET and PUT, with the gateway host when federated');
  assert.match(page, /method: 'PUT'/, 'changes are a PUT');
  assert.match(page, /body: JSON\.stringify\(built\.body\)/, 'the validated ACL body is what travels');
  assert.match(page, /roomAclBody\(action, participant, level\)/, 'the body is checked before asking');
  assert.match(page, /canAdministerAcl\(aclLevelOfOperator\)/, 'who may edit comes from the operator level');
  assert.match(page, /rooms\.acl\.readonly/, 'a non-admin is told the list is read-only');
  assert.match(page, /aria-labelledby="acl-title"/, 'the participants dialog exists');
  assert.match(page, /rooms\.acl\.level\.aria/, 'each row select names the participant');
  assert.match(page, /rooms\.acl\.revoke\.aria/, 'revoke names the participant');
  assert.match(page, /changeAclLevel\(entry\.participant, event\.currentTarget\.value\)/, 'changing the level grants the new one');
  assert.match(page, /revokeAcl\(entry\.participant\)/, 'revoke sends the revoke body');
  assert.match(page, /aclActionError = roomsErrorState\(error\)/, 'a refusal keeps the daemon sentence');
});

test('the F3 keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'rooms.acl.action',
    'rooms.acl.title',
    'rooms.acl.subtitle',
    'rooms.acl.loading',
    'rooms.acl.empty',
    'rooms.acl.close',
    'rooms.acl.retry',
    'rooms.acl.readonly',
    'rooms.acl.you',
    'rooms.acl.grant.title',
    'rooms.acl.participant',
    'rooms.acl.participant.placeholder',
    'rooms.acl.levels.legend',
    'rooms.acl.level.aria',
    'rooms.acl.grant',
    'rooms.acl.revoke',
    'rooms.acl.revoke.aria',
    'rooms.acl.saved',
    'rooms.acl.error.participant_required',
    'rooms.acl.error.level_invalid',
    'rooms.level.read',
    'rooms.level.comment',
    'rooms.level.propose',
    'rooms.level.decide',
    'rooms.level.admin'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


test('the entry card signs the operator with the device it was written from, or the console', () => {
  // 1. The shape is optional and additive: an entry without `via` is the local console.
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a' })), { device: '', console: true });
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a', via: {} })), { device: '', console: true });
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a', via: { device: 'console' } })), { device: '', console: true });
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a', via: { device: 'My device6' } })), { device: 'My device6', console: false });
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a', via: { device: 'My device6', label: 'phone' } })), { device: 'phone', console: false }, 'label wins when the daemon sends one');
  assert.deepEqual(entryVia(entry({ seq: 1, id: 'a', via: { device: '  My device6  ' } })), { device: 'My device6', console: false });

  // 2. The normaliser keeps well-formed via fields and drops the rest.
  const parsed = roomEntriesFrom({
    entries: [
      { seq: 1, id: 'e1', room: 'design', kind: 'message', from: { id: 'pinto' }, ts: 1, text: 'x', via: { device: 'My device6' } },
      { seq: 2, id: 'e2', room: 'design', kind: 'message', from: { id: 'pinto' }, ts: 2, text: 'y', via: { device: '', label: '  ' } },
      { seq: 3, id: 'e3', room: 'design', kind: 'message', from: { id: 'pinto' }, ts: 3, text: 'z', via: 'phone' }
    ]
  });
  assert.deepEqual(parsed.entries[0].via, { device: 'My device6' });
  assert.equal(parsed.entries[1].via, undefined, 'an empty via is not kept');
  assert.equal(parsed.entries[2].via, undefined, 'a malformed via is dropped');

  // 3. The page draws the signature from `entryVia` for every entry, console and device alike.
  assert.match(page, /\{@const where = entryVia\(entry\)\}/);
  assert.match(page, /where\.console \? t\('rooms\.entry\.via\.console'\) : t\('rooms\.entry\.via\.device', \{ device: where\.device \}\)/);
  assert.match(page, /\.entry-via \{/);

  // 4. Both keys in both catalogues, neutral Spanish.
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of ['rooms.entry.via.console', 'rooms.entry.via.device']) {
      assert.notEqual(t(key), key, `${key} is missing from ${lang}`);
    }
  }
  setLang('es');
  assert.equal(t('rooms.entry.via.console'), 'consola');
  assert.match(t('rooms.entry.via.device'), /vía \{device\}/);
  setLang('en');
  assert.equal(t('rooms.entry.via.console'), 'console');
  assert.match(t('rooms.entry.via.device'), /via \{device\}/);
  assert.equal(i18n.match(/'rooms\.entry\.via\.console':/g)?.length, 2);
  assert.equal(i18n.match(/'rooms\.entry\.via\.device':/g)?.length, 2);
});


// ---------------------------------------------------------------------------
// F4: local room-to-room links
// ---------------------------------------------------------------------------

test('link levels are the three that forward entries, and the route carries the operator', () => {
  assert.deepEqual([...ROOM_LINK_LEVELS], ['comment', 'propose', 'decide']);
  for (const level of ROOM_LINK_LEVELS) assert.equal(isRoomLinkLevel(level), true);
  for (const bad of ['read', 'admin', '', null]) assert.equal(isRoomLinkLevel(bad), false);
  assert.equal(roomLinksPath('design', 'companion'), '/api/rooms/design/links?operator=companion');
  assert.equal(roomLinksPath('a b', ''), '/api/rooms/a%20b/links');
});

test('the links answer is normalised defensively', () => {
  const parsed = roomLinksFrom({
    room: 'design',
    links: [
      { from: 'release', level: 'decide', filter: { kinds: ['decision', 'bogus'], topics: [' codec ', 'codec', '', 7] } },
      { from: ' infra ', level: 'comment' },
      { from: 'x', level: 'admin' },
      { from: '', level: 'comment' },
      { from: 'y', level: 'propose', filter: { kinds: [], topics: [] } },
      'nope'
    ]
  });
  assert.equal(parsed.room, 'design');
  assert.deepEqual(parsed.links, [
    { from: 'release', level: 'decide', filter: { kinds: ['decision'], topics: ['codec'] } },
    { from: 'infra', level: 'comment' },
    { from: 'y', level: 'propose' }
  ]);
  assert.deepEqual(roomLinksFrom(null).links, []);
});

test('link bodies carry from, level and optional kinds/topics; unlink only from', () => {
  assert.deepEqual(parseLinkTopics(' codec, palette, codec , '), ['codec', 'palette']);
  assert.deepEqual(parseLinkTopics(''), []);
  assert.deepEqual(roomLinkBody('link', 'release', 'decide', { kinds: ['decision', 'decision'], topics: ['codec', ' palette '] }), {
    ok: true,
    body: { action: 'link', from: 'release', level: 'decide', kinds: ['decision'], topics: ['codec', 'palette'] }
  });
  assert.deepEqual(roomLinkBody('link', '#release', 'comment'), {
    ok: true,
    body: { action: 'link', from: 'release', level: 'comment' }
  }, 'a leading # is stripped and an empty filter is omitted');
  assert.deepEqual(roomLinkBody('unlink', 'release'), { ok: true, body: { action: 'unlink', from: 'release' } });
  assert.deepEqual(roomLinkBody('link', '', 'decide'), { ok: false, errors: ['rooms.links.error.from_required'] });
  assert.deepEqual(roomLinkBody('link', 'bad name', 'decide'), { ok: false, errors: ['rooms.links.error.from_invalid'] });
  assert.deepEqual(roomLinkBody('link', 'release', 'admin'), { ok: false, errors: ['rooms.links.error.level_invalid'] });
  assert.deepEqual(roomLinkBody('unlink', ''), { ok: false, errors: ['rooms.links.error.from_required'] });
});

test('the links dialog lists, links and unlinks through the daemon', () => {
  assert.match(page, /roomLinksPath\(room, operator, host\)/, 'one path owns GET and PUT, with the gateway host when federated');
  assert.match(page, /JSON\.stringify\(built\.body\)/, 'the validated link body is what travels');
  assert.match(page, /roomLinkBody\(action, from, level, \{ kinds, topics \}\)/);
  assert.match(page, /onclick=\{openLinks\}/, 'the header button opens the dialog');
  assert.match(page, /aria-labelledby="links-title"/, 'the links dialog exists');
  assert.match(page, /toggleLinkKind\(kind, event\.currentTarget\.checked\)/, 'kinds are toggle chips');
  assert.match(page, /parseLinkTopics\(linkTopics\)/, 'topics are parsed before asking');
  assert.match(page, /removeLink\(link\.from\)/, 'each row can unlink');
  assert.match(page, /linksActionError = roomsErrorState\(error\)/, 'a refusal keeps the daemon sentence');
  assert.match(page, /rooms\.links\.authority/, 'the dialog says the broker decides who may link');
  assert.match(page, /t\('rooms\.links\.row', \{ from: roomTitle\(link\.from\), room: roomTitle\(selected\) \}\)/);
});

test('the F4 keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'rooms.links.action',
    'rooms.links.title',
    'rooms.links.subtitle',
    'rooms.links.loading',
    'rooms.links.empty',
    'rooms.links.close',
    'rooms.links.retry',
    'rooms.links.row',
    'rooms.links.filter.all',
    'rooms.links.filter.kinds',
    'rooms.links.filter.topics',
    'rooms.links.add.title',
    'rooms.links.from.label',
    'rooms.links.from.pick',
    'rooms.links.from.none',
    'rooms.links.level.label',
    'rooms.links.kinds.label',
    'rooms.links.kinds.hint',
    'rooms.links.topics.label',
    'rooms.links.topics.placeholder',
    'rooms.links.add',
    'rooms.links.remove',
    'rooms.links.remove.aria',
    'rooms.links.saved',
    'rooms.links.authority',
    'rooms.links.error.from_required',
    'rooms.links.error.from_invalid',
    'rooms.links.error.level_invalid'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá|Elegí|Quitá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


// ---------------------------------------------------------------------------
// ACL participant picker: operators, sessions, federated, external
// ---------------------------------------------------------------------------

const PARTICIPANT_CONTEXT = {
  operators: ['companion', 'human'],
  sessions: [
    { id: '01a1f3db-ebf5-7028-9a6a-0b3842682f58', name: 'PINTO: Diseño gráfico' },
    { id: '01a27508-742a-7134-88b1-cdfc637937f2', name: 'CODY: servidor' }
  ]
};

test('a participant string is an operator, a known session, a federated id or an external literal', () => {
  assert.equal(participantSource('companion', PARTICIPANT_CONTEXT), 'operator');
  assert.equal(participantSource('HUMAN', PARTICIPANT_CONTEXT), 'operator', 'operators match case-insensitively');
  assert.equal(participantSource('01a1f3db-ebf5-7028-9a6a-0b3842682f58', PARTICIPANT_CONTEXT), 'session', 'the long UUID matches');
  assert.equal(participantSource('01A1F3DB-EBF5-7028-9A6A-0B3842682F58', PARTICIPANT_CONTEXT), 'session', 'UUIDs match case-insensitively');
  assert.equal(participantSource('pinto: diseño gráfico', PARTICIPANT_CONTEXT), 'session', 'the full name or alias matches');
  assert.equal(participantSource('01a1f3db', PARTICIPANT_CONTEXT), 'external', 'the 8-hex short id does NOT match');
  assert.equal(participantSource('01a1f3db-ebf5-7028-9a6a-0b3842682f58@fed:6f6285b6', PARTICIPANT_CONTEXT), 'federated');
  assert.equal(participantSource('#release', PARTICIPANT_CONTEXT), 'link', 'a #room is a link participant');
  assert.equal(isFederatedParticipant('abc@fed:6f6285b6'), true);
  assert.equal(isFederatedParticipant('abc@fed'), false);
  assert.equal(participantSource('typo-name', PARTICIPANT_CONTEXT), 'external');
  assert.equal(participantSource('  ', PARTICIPANT_CONTEXT), 'external');
  assert.equal(matchesKnownParticipant('companion', PARTICIPANT_CONTEXT), true);
  assert.equal(matchesKnownParticipant('pinto: diseño gráfico', PARTICIPANT_CONTEXT), true);
  assert.equal(matchesKnownParticipant('abc@fed:6f6285b6', PARTICIPANT_CONTEXT), false, 'a federated id is not a known option');
  assert.equal(matchesKnownParticipant('typo', PARTICIPANT_CONTEXT), false);
});

test('the list reads long UUIDs abbreviated and session names by name, with the full string in the title', () => {
  assert.equal(abbreviateParticipant('01a1f3db-ebf5-7028-9a6a-0b3842682f58'), '01a1f3db…2f58');
  assert.equal(abbreviateParticipant(' companion '), 'companion');
  const session = participantDisplay('01a1f3db-ebf5-7028-9a6a-0b3842682f58', PARTICIPANT_CONTEXT);
  assert.deepEqual(session, {
    label: 'PINTO: Diseño gráfico',
    full: 'PINTO: Diseño gráfico · 01a1f3db-ebf5-7028-9a6a-0b3842682f58',
    source: 'session'
  });
  const byName = participantDisplay('CODY: servidor', PARTICIPANT_CONTEXT);
  assert.equal(byName.label, 'CODY: servidor');
  assert.equal(byName.source, 'session');
  const operator = participantDisplay('companion', PARTICIPANT_CONTEXT);
  assert.deepEqual(operator, { label: 'companion', full: 'companion', source: 'operator' });
  const nameless = participantDisplay('01a2aaaa-0000-0000-0000-111122223333', { operators: [], sessions: [{ id: '01a2aaaa-0000-0000-0000-111122223333', name: '' }] });
  assert.deepEqual(nameless, { label: '01a2aaaa…3333', full: '01a2aaaa-0000-0000-0000-111122223333', source: 'session' });
  const externalUuid = participantDisplay('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', PARTICIPANT_CONTEXT);
  assert.deepEqual(externalUuid, { label: 'aaaaaaaa…eeee', full: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', source: 'external' });
  const federated = participantDisplay('abc@fed:6f6285b6', PARTICIPANT_CONTEXT);
  assert.deepEqual(federated, { label: 'abc@fed:6f6285b6', full: 'abc@fed:6f6285b6', source: 'federated' });
});

test('the picker offers configured operators first, then known sessions, without duplicates', () => {
  const options = participantOptions({
    operators: ['companion', 'human', 'Companion', ' '],
    sessions: [
      { id: '01a1f3db-ebf5-7028-9a6a-0b3842682f58', name: 'PINTO: Diseño gráfico' },
      { id: '01a1f3db-ebf5-7028-9a6a-0b3842682f58', name: 'PINTO: Diseño gráfico' },
      { id: '01a27508-742a-7134-88b1-cdfc637937f2', name: 'HUMAN' },
      { id: '', name: 'sin id' },
      { id: 'bbbbbbbb-0000-0000-0000-222233334444', name: 'SHELLY: revisor' }
    ]
  });
  assert.deepEqual(options, [
    { value: 'companion', source: 'operator', label: 'companion', detail: 'companion' },
    { value: 'human', source: 'operator', label: 'human', detail: 'human' },
    { value: '01a1f3db-ebf5-7028-9a6a-0b3842682f58', source: 'session', label: 'PINTO: Diseño gráfico', detail: '01a1f3db…2f58' },
    { value: 'bbbbbbbb-0000-0000-0000-222233334444', source: 'session', label: 'SHELLY: revisor', detail: 'bbbbbbbb…4444' }
  ], 'operators deduped case-insensitively; a session named like an operator is skipped');
});

test('the Participants dialog picks from known options and keeps a manual entry with a non-blocking hint', () => {
  assert.match(page, /participantOptions\(participantContext\)/);
  assert.match(page, /<p class="hint acl-help">\{t\('rooms\.acl\.help'\)\}<\/p>/, 'the help text is always visible in the dialog');
  assert.match(page, /onchange=\{\(event\) => pickAclParticipant\(event\.currentTarget\.value\)\}/, 'the select grants the picked option');
  assert.match(page, /onclick=\{switchAclManual\}/, '«Otro…» opens the manual entry');
  assert.match(page, /rooms\.acl\.option\.operator/, 'operator options are labelled as such');
  assert.match(page, /rooms\.acl\.option\.session/, 'session options show the name and short id');
  assert.match(page, /participantSource\(aclParticipant, participantContext\)/, 'the manual entry classifies what is typed');
  assert.match(page, /rooms\.acl\.hint\.known/, 'a match with a known option is told');
  assert.match(page, /rooms\.acl\.hint\.unknown/, 'an unmatched string is warned about, not blocked');
  assert.match(page, /rooms\.acl\.hint\.federated/);
  assert.match(page, /participantDisplay\(entry\.participant, participantContext\)/, 'the list reads the participant with its source');
  assert.match(page, /title=\{display\.full\}/, 'the full string stays in the title');
  assert.match(page, /t\('rooms\.acl\.kind\.' \+ display\.source\)/, 'each row shows operator/session/federated/external');
});

test('the participant picker keys exist in both catalogues and the Spanish is neutral and says the rules', () => {
  const keys = [
    'rooms.acl.help',
    'rooms.acl.participant.placeholder',
    'rooms.acl.pick.label',
    'rooms.acl.pick.none',
    'rooms.acl.pick.other',
    'rooms.acl.option.operator',
    'rooms.acl.option.session',
    'rooms.acl.kind.operator',
    'rooms.acl.kind.session',
    'rooms.acl.kind.federated',
    'rooms.acl.kind.link',
    'rooms.acl.kind.external',
    'rooms.acl.hint.known',
    'rooms.acl.hint.federated',
    'rooms.acl.hint.unknown'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  const help = t('rooms.acl.help');
  assert.match(help, /UUID largo de la sesión/, 'the help names the long UUID');
  assert.match(help, /sin distinguir mayúsculas/, 'the help says case-insensitive');
  assert.match(help, /@fed:/, 'the help carries the federated format');
  assert.match(help, /no comprueba que exista/, 'the help says the broker does not validate existence');
  assert.match(t('rooms.acl.participant.placeholder'), /UUID de sesión/);
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá|Pegá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


// ---------------------------------------------------------------------------
// ACL resolved state (connected/offline/federated/link/unknown) and the grant warning
// ---------------------------------------------------------------------------

test('resolved states are the five the broker emits, and each one is normalised defensively', () => {
  assert.deepEqual([...ROOM_ACL_RESOLVED_STATUSES], ['connected', 'offline', 'federated', 'link', 'unknown']);
  for (const status of ROOM_ACL_RESOLVED_STATUSES) assert.equal(isAclResolvedStatus(status), true);
  assert.equal(isAclResolvedStatus('ready'), false);
  assert.equal(isAclResolvedStatus(null), false);

  assert.deepEqual(roomAclResolvedFrom({ status: 'connected', sessionId: ' 01a1f3db  ', name: ' PINTO ' }), {
    status: 'connected',
    sessionId: '01a1f3db',
    name: 'PINTO'
  });
  assert.deepEqual(roomAclResolvedFrom({ status: 'connected', sessionId: '01a1f3db', name: '  ' }), {
    status: 'connected',
    sessionId: '01a1f3db'
  });
  assert.deepEqual(roomAclResolvedFrom({ status: 'offline' }), { status: 'offline' });
  assert.deepEqual(roomAclResolvedFrom({ status: 'link' }), { status: 'link' });
  assert.equal(roomAclResolvedFrom({ status: 'other' }), undefined);
  assert.equal(roomAclResolvedFrom('connected'), undefined);
  assert.equal(roomAclResolvedFrom(null), undefined);
});

test('the ACL answer carries resolved per entry and the non-blocking grant warning at the top', () => {
  const parsed = roomAclFrom({
    room: 'design',
    acl: [
      { participant: 'companion', level: 'admin', resolved: { status: 'connected', sessionId: 'ops-1', name: 'companion' } },
      { participant: 'human', level: 'comment', resolved: { status: 'unknown' } },
      { participant: '01a1f3db-ebf5-7028-9a6a-0b3842682f58', level: 'decide', resolved: { status: 'offline' } },
      { participant: 'abc@fed:6f6285b6', level: 'read', resolved: { status: 'federated' } },
      { participant: '#release', level: 'comment', resolved: { status: 'link' } },
      { participant: 'bad', level: 'comment', resolved: { status: 'nope' } }
    ]
  });
  assert.equal(parsed.room, 'design');
  assert.deepEqual(parsed.acl.map((entry) => entry.resolved?.status), ['connected', 'unknown', 'offline', 'federated', 'link', undefined]);
  assert.equal(parsed.acl[0].resolved?.name, 'companion');
  assert.equal(parsed.acl[5].resolved, undefined, 'a malformed resolved is dropped, the entry stays');
  assert.equal(parsed.warning, '');

  const warned = roomAclFrom({ room: 'design', acl: [], warning: '  participant "x" does not match any currently connected session  ' });
  assert.equal(warned.warning, 'participant "x" does not match any currently connected session');
  assert.equal(roomAclFrom(null).warning, '');
});

test('each resolved state reads as one short sentence, and a connected one names who is connected', () => {
  assert.equal(aclResolvedDisplay(undefined), null);
  assert.deepEqual(aclResolvedDisplay({ status: 'connected', sessionId: '01a1f3db', name: 'PINTO: Diseño' }), {
    key: 'rooms.acl.resolved.connected_as',
    params: { name: 'PINTO: Diseño' }
  });
  assert.deepEqual(aclResolvedDisplay({ status: 'connected', sessionId: '01a1f3db' }), {
    key: 'rooms.acl.resolved.connected_as',
    params: { name: '01a1f3db' }
  });
  assert.deepEqual(aclResolvedDisplay({ status: 'connected' }), { key: 'rooms.acl.resolved.connected' });
  assert.deepEqual(aclResolvedDisplay({ status: 'offline' }), { key: 'rooms.acl.resolved.offline' });
  assert.deepEqual(aclResolvedDisplay({ status: 'federated' }), { key: 'rooms.acl.resolved.federated' });
  assert.deepEqual(aclResolvedDisplay({ status: 'link' }), { key: 'rooms.acl.resolved.link' });
  assert.deepEqual(aclResolvedDisplay({ status: 'unknown' }), { key: 'rooms.acl.resolved.unknown' });
});

test('the dialog shows the resolved state per row and the grant warning as a non-blocking notice', () => {
  assert.match(page, /aclResolvedDisplay\(entry\.resolved\)/, 'each row reads its resolved state');
  assert.match(page, /class="chip resolved-chip \{entry\.resolved\?\.status \?\? ''\}"/, 'the chip carries the status');
  assert.match(page, /resolved\.params \? t\(resolved\.key, resolved\.params\) : t\(resolved\.key\)/);
  assert.match(page, /aclWarning = action === 'grant' \? answer\.warning : ''/, 'only a grant carries a warning');
  const warningBlock = page.slice(page.indexOf('{#if aclWarning}'), page.indexOf('{#if aclWarning}') + 400);
  assert.ok(warningBlock.includes('class="rooms-message acl-warning" role="status"'), 'the warning is a status, not an alert');
  assert.equal(warningBlock.includes('role="alert"'), false, 'never painted as an error');
  assert.match(page, /\.rooms-message\.acl-warning \{[^}]*var\(--warning\)/, 'styled with the warning colour');
});

test('the resolved keys exist in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'rooms.acl.resolved.connected',
    'rooms.acl.resolved.connected_as',
    'rooms.acl.resolved.offline',
    'rooms.acl.resolved.federated',
    'rooms.acl.resolved.link',
    'rooms.acl.resolved.unknown'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  assert.match(t('rooms.acl.resolved.connected_as'), /conectado como \{name\}/);
  assert.equal(t('rooms.acl.resolved.offline'), 'sin conexión');
  assert.equal(t('rooms.acl.resolved.link'), 'enlace');
  assert.equal(t('rooms.acl.resolved.federated'), 'federado');
  assert.equal(t('rooms.acl.resolved.unknown'), 'desconocido');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

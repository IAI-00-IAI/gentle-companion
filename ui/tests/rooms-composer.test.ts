// Room composer layout (feed scrolling above, composer fixed at the foot with the controls on
// the send line, mic and attach), room attachments and outgoing links.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/rooms-composer.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ROOM_ATTACHMENT_MAX_BYTES,
  ROOM_ATTACHMENTS_TOTAL_MAX_BYTES,
  ROOM_MAX_ATTACHMENTS,
  attachmentsBytes,
  emptyDraft,
  roomAttachmentsRefusal,
  roomDraftBody,
  roomEntriesFrom,
  roomLinksFrom,
  utf8Bytes,
  type RoomAttachment
} from '../src/lib/rooms.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/rooms/+page.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/routes/+layout.svelte', import.meta.url), 'utf8');
const appCss = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
const automationCss = readFileSync(new URL('../src/lib/automation.css', import.meta.url), 'utf8');
const automationsPage = readFileSync(new URL('../src/routes/automations/+page.svelte', import.meta.url), 'utf8');

const attachment = (overrides: Partial<RoomAttachment> = {}): RoomAttachment => ({
  type: 'file',
  name: 'notes.txt',
  content: 'hola',
  sha256: 'a'.repeat(64),
  ...overrides
});

test('attachments are local-only and follow the daemon caps before asking', () => {
  assert.equal(ROOM_MAX_ATTACHMENTS, 5);
  assert.equal(ROOM_ATTACHMENT_MAX_BYTES, 64 * 1024);
  assert.equal(ROOM_ATTACHMENTS_TOTAL_MAX_BYTES, 200 * 1024);
  assert.equal(utf8Bytes('ñ'), 2, 'sizes are UTF-8 bytes, like the daemon counts');
  assert.equal(attachmentsBytes([attachment({ content: 'ab' }), attachment({ content: 'ñ' })]), 4);
  assert.deepEqual(emptyDraft().attachments, []);
  assert.deepEqual(roomAttachmentsRefusal([]), []);
  assert.deepEqual(roomAttachmentsRefusal([attachment()]), []);

  const six = Array.from({ length: 6 }, (_, index) => attachment({ name: `f${index}.txt` }));
  assert.deepEqual(roomAttachmentsRefusal(six), ['rooms.composer.error.attachments_max']);
  assert.deepEqual(roomAttachmentsRefusal([attachment({ content: 'x'.repeat(ROOM_ATTACHMENT_MAX_BYTES + 1) })]), ['rooms.composer.error.attachment_too_large']);
  assert.deepEqual(roomAttachmentsRefusal(Array.from({ length: 4 }, () => attachment({ content: 'x'.repeat(60 * 1024) }))), ['rooms.composer.error.attachments_total']);
  assert.deepEqual(roomAttachmentsRefusal([attachment({ name: '' })]), ['rooms.composer.error.attachment_name']);
  assert.deepEqual(roomAttachmentsRefusal([attachment({ name: 'n'.repeat(201) })]), ['rooms.composer.error.attachment_name']);

  // The body carries them only when present, and a federated room refuses them.
  const local = roomDraftBody({ ...emptyDraft('message'), text: 'con fichero', attachments: [attachment()] });
  assert.equal(local.ok, true);
  assert.equal(local.ok && local.body.attachments?.length, 1);
  const federated = roomDraftBody({ ...emptyDraft('message'), text: 'con fichero', attachments: [attachment()] }, { federated: true });
  assert.deepEqual(federated, { ok: false, errors: ['rooms.composer.error.attachments_federated'] });
  const none = roomDraftBody({ ...emptyDraft('message'), text: 'sin fichero' });
  assert.equal(none.ok && 'attachments' in none.body, false, 'no empty attachments array on the wire');
});

test('entries carry their attachments from the wire, malformed ones dropped', () => {
  const parsed = roomEntriesFrom({
    entries: [
      {
        seq: 1, id: 'e1', room: 'design', kind: 'message', from: { id: 'p' }, ts: 1, text: 'mira',
        attachments: [
          { type: 'file', name: 'notes.txt', content: 'hola', sha256: 'b'.repeat(64) },
          { type: 'snippet', name: 's.ts', content: 'x', language: 'ts' },
          { type: 'file', name: '', content: 'sin nombre' },
          { type: 'video', name: 'v', content: 'x' },
          { type: 'file', name: 'no-content' }
        ]
      }
    ]
  });
  const attachments = parsed.entries[0].attachments ?? [];
  assert.equal(attachments.length, 2);
  assert.deepEqual(attachments[0], { type: 'file', name: 'notes.txt', content: 'hola', sha256: 'b'.repeat(64) });
  assert.deepEqual(attachments[1], { type: 'snippet', name: 's.ts', content: 'x', language: 'ts' });
  const without = roomEntriesFrom({ entries: [{ seq: 2, id: 'e2', room: 'design', kind: 'message', from: { id: 'p' }, ts: 1, text: 'x', attachments: [] }] });
  assert.equal(without.entries[0].attachments, undefined);
});

test('outgoing links are parsed beside the incoming ones, malformed rows dropped', () => {
  const parsed = roomLinksFrom({
    room: 'design',
    links: [{ from: 'release', level: 'decide' }],
    outgoing: [
      { room: 'infra', level: 'comment', filter: { kinds: ['decision'], topics: [' codec '] } },
      { room: 'archive', level: 'propose' },
      { room: '', level: 'comment' },
      { room: 'x', level: 'admin' }
    ]
  });
  assert.deepEqual(parsed.links, [{ from: 'release', level: 'decide' }]);
  assert.deepEqual(parsed.outgoing, [
    { room: 'infra', level: 'comment', filter: { kinds: ['decision'], topics: ['codec'] } },
    { room: 'archive', level: 'propose' }
  ]);
  assert.deepEqual(roomLinksFrom({ room: 'design', links: [] }).outgoing, [], 'a daemon without outgoing adds none');
  assert.deepEqual(roomLinksFrom(null), { room: '', links: [], outgoing: [] });
});

test('the links dialog lists outgoing links and unlinks them on the destination room', () => {
  assert.match(page, /rooms\.links\.outgoing\.title/);
  assert.match(page, /linksOutgoing = answer\.outgoing/);
  assert.match(page, /rooms\.links\.outgoing\.row', \{ from: roomTitle\(selected\), room: roomTitle\(link\.room\) \}/);
  assert.match(page, /onclick=\{\(\) => void removeOutgoingLink\(link\.room\)\}/);
  // The link lives on the destination: PUT /api/rooms/{destination}/links {action:"unlink", from: room}.
  assert.match(page, /async function removeOutgoingLink\(destination: string\)/);
  assert.match(page, /roomLinksPath\(destination, operator\)/);
  assert.match(page, /const built = roomLinkBody\('unlink', room\)/);
  assert.match(page, /linksOutgoing = linksOutgoing\.filter\(\(link\) => link\.room !== destination\)/);
});

test('the room view is a scrolling feed above a fixed composer with the controls on the send line', () => {
  // Panel bounded height, feed scrolls, composer is a fixed row at the foot.
  // The panel no longer has a fixed height: the page is a flex column in a flex content box
  // (banners above) and the panel grows into the space the hero leaves (Ricardo).
  assert.match(page, /\.rooms-page \{ display: flex; flex-direction: column; min-height: 0; \}/);
  assert.match(page, /\.room-panel \{ flex: 1 1 auto; display: grid; grid-template-rows: auto minmax\(0, 1fr\); min-width: 0; min-height: 0; overflow: hidden; \}/, 'overflow hidden keeps the composer corners inside the card radius');
  assert.ok(!page.includes('height: clamp(420px'), 'no fixed panel height');
  assert.match(page, /\.room-main \{ display: flex; flex-direction: column;[^}]*min-height: 0; \}/);
  assert.match(page, /\.entries \{[^}]*flex: 1 1 auto;[^}]*overflow-y: auto;/);
  assert.match(page, /\.composer \{ flex: none; display: grid;/);
  // Kind and reply-to sit on the same bar as the send button (and the mic/attach).
  assert.match(page, /<div class="composer-bar">\s*<div class="composer-controls">/);
  assert.match(page, /class="inline-field">\s*<span class="field-label">\{t\('rooms\.composer\.kind'\)\}<\/span>/);
  assert.match(page, /class="inline-field reply-field">\s*<span class="field-label">\{t\('rooms\.composer\.reply\.label'\)\}<\/span>/);
  const bar = page.slice(page.indexOf('<div class="composer-bar">'), page.indexOf('</form>', page.indexOf('<div class="composer-bar">')));
  assert.match(bar, /composer-controls[\s\S]*composer-actions/, 'controls and actions share the bar');
  assert.match(bar, /t\('rooms\.composer\.send\.' \+ draft\.kind\)/, 'send lives in the bar');
  assert.match(bar, /class="btn btn-ghost btn-icon mic"/, 'the voice mic is on the send line');
  assert.match(bar, /class="btn btn-ghost btn-icon attach"/, 'the attach button is on the send line');
  // Attach: local rooms only, hidden file input, text files read in the browser.
  assert.match(bar, /\{#if !selectedHost\}[\s\S]{0,400}?class="btn btn-ghost btn-icon attach"/);
  assert.match(bar, /<input type="file" multiple hidden bind:this=\{roomFileInput\}/);
  assert.match(page, /async function attachRoomFiles/);
  assert.match(page, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(page, /content\.includes\('\\u0000'\)/);
  // Voice: the mic only exists while /api/voice/status says installed, like the session page.
  assert.match(page, /\{#if voiceReady\}\s*<button[\s\S]{0,400}?class="btn btn-ghost btn-icon mic"/);
  assert.match(page, /voiceReady = voiceStatusInstalled\(await companion\.request<unknown>\(VOICE_STATUS_PATH\)\)/);
  assert.match(page, /VOICE_TRANSCRIBE_PATH/);
  assert.match(page, /insertTranscript\(draft\.text, text, element\?\.selectionStart \?\? null, element\?\.selectionEnd \?\? null\)/);
  assert.match(page, /window\.addEventListener\('keydown', onKey, true\)/, 'Escape cancels a take');
  // Entry cards show their attachments collapsed, never dumping them inline.
  assert.match(page, /<details class="entry-attachment">/);
  assert.match(page, /<pre class="attachment-content">\{attachment\.content\}<\/pre>/);
});

test('the composer, attachment and outgoing-link keys exist in both catalogues and read neutral', () => {
  const keys = [
    'rooms.composer.attach.aria',
    'rooms.composer.attachments.label',
    'rooms.composer.attachments.remove',
    'rooms.composer.error.attachments_max',
    'rooms.composer.error.attachment_too_large',
    'rooms.composer.error.attachment_not_text',
    'rooms.composer.error.attachments_total',
    'rooms.composer.error.attachment_name',
    'rooms.composer.error.attachments_federated',
    'rooms.links.incoming.title',
    'rooms.links.outgoing.title',
    'rooms.links.outgoing.row',
    'rooms.links.remove.outgoing.aria'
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
  assert.equal(t('rooms.links.outgoing.title'), 'Salientes');
  assert.equal(t('rooms.links.incoming.title'), 'Entrantes');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá|Adjuntá)\b/, `${key} uses voseo`);
  }
  setLang('en');
});


test('rooms and automations fill the space the content box leaves, not a fixed height', () => {
  // The content box is a flex column (banners above, the page below) and the page takes the
  // rest: a page that fills its space has a definite height to grow into.
  assert.match(layout, /\.content \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*display: flex;\s*flex-direction: column;/);
  assert.match(appCss, /\.page \{[^}]*flex: 1 1 0;\s*min-height: 0;/);
  // Automations: the list card grows with the page and its rows scroll inside it.
  assert.match(automationsPage, /<div class="page automation-workspace automations-page">/);
  assert.match(automationCss, /\.automation-workspace\.automations-page \{ display: flex; flex-direction: column; min-height: 0; \}/);
  assert.match(automationCss, /\.automation-workspace\.automations-page \.collection \{ flex: 1 1 auto; min-height: 0; \}/);
  assert.match(automationCss, /\.automation-workspace\.automations-page \.collection-scroll \{ flex: 1 1 auto; min-height: 0; max-height: none; \}/);
  // On a phone both pages grow with their content so the inner areas stay usable.
  assert.match(page, /@media \(max-width: 900px\) \{[^}]*\.rooms-page \{ flex: 1 0 auto; \}\s*\.room-panel \{ flex: none; \}/);
  // The mobile rule now lets the page grow with its content and the list run full length (the
  // panel ends with the page, not at 60vh); see mobile-polish.test.ts.
  assert.match(automationCss, /@media \(max-width: 900px\) \{[\s\S]{0,400}?\.automation-workspace\.automations-page \{ flex: 1 0 auto; \}/);
});


test('the room feed follows the newest entry and the jump button floats over it', () => {
  // Like the session feed: a floating button over the feed, shown only when something new
  // arrived while the reader is scrolled up; following pins the feed to the bottom.
  assert.match(page, /let follow = \$state\(true\);/);
  assert.match(page, /let unseen = \$state\(0\);/);
  assert.match(page, /<div class="feed-wrap">\s*<div class="entries" bind:this=\{entriesEl\} onscroll=\{onEntriesScroll\}>/);
  assert.match(page, /\{#if unseen > 0 && !follow && entries\.length\}[\s\S]{0,300}?class="btn btn-sm jump" onclick=\{jumpToLatest\}/);
  assert.match(page, /\.jump \{ position: absolute; left: 50%; bottom: 12px; translate: -50% 0;/);
  assert.match(page, /\.feed-wrap \{ position: relative;/);
  assert.match(page, /function onEntriesScroll\(\)[\s\S]{0,300}?follow = element\.scrollHeight - element\.scrollTop - element\.clientHeight < 48;/);
  assert.match(page, /function jumpToLatest\(\) \{\s*follow = true;\s*unseen = 0;/);
  // The header no longer carries the jump button.
  const head = page.slice(page.indexOf('<header class="room-head">'), page.indexOf('</header>', page.indexOf('<header class="room-head">')));
  assert.ok(!head.includes('rooms.entries.latest'), 'the jump button left the header');
});

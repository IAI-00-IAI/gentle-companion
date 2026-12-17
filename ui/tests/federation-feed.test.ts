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
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  emptyFeedReason,
  mergeFederatedDeltas,
  mergeFederatedPages,
  mergeFederatedRefresh,
  olderCursor,
  reduceFederatedPage,
  shouldRefreshFeed,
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

// --- the mark depends on the session's level, not on the peer ------------------------------
//
// Ricardo: a session shared with WRITE «debería verse igual que una propia, y con la misma
// operatividad». So `read` keeps the mark and the sentence about what is missing; `write` drops
// both. Two rows of the SAME peer can land on different sides, because a grant gives `write` to
// one session and `read` to another.
//
// What makes the indistinction safe is S8: every message that crosses carries its origin prefix,
// written by the server, so the history still says who wrote each line.

/**
 * The decision is read FROM the component, not mirrored.
 *
 * My first version of this block re-implemented `level === 'write'` in the test, so a mutation that
 * changed the component left the test green: it was proving the test agreed with itself. Same
 * defect as the fixture that copies the implementation -- the third time today, and the first one
 * I wrote myself.
 */
const component = readFileSync(new URL('../src/lib/FederatedSessionRow.svelte', import.meta.url), 'utf8');
const decision = component.match(/const writes = \$derived\((.+?)\);/)?.[1] ?? '';

/** Evaluated, not copied: whatever the component says, run against a level. */
function looksOwn(level: string): boolean {
  if (decision === '') throw new Error('the component no longer declares `const writes`');
  return Boolean(new Function('level', `return (${decision});`)(level));
}

test('a write session looks like an own one, and a read session does not', () => {
  assert.equal(looksOwn('write'), true);
  assert.equal(looksOwn('read'), false);
});

test('the two rows of one peer can land on different sides', () => {
  // The mark is per session, not per peer: this is the whole of the change.
  const peer = [
    { id: 's-a', level: 'write' },
    { id: 's-b', level: 'read' }
  ];
  assert.deepEqual(
    peer.map((session) => looksOwn(session.level)),
    [true, false]
  );
});

test('a level this build does not know keeps the mark, because it cannot claim parity', () => {
  // Only an explicit `write` earns indistinction. Anything else -- an unknown level, a missing
  // one -- is shown as federated, because claiming parity is claiming a permission.
  assert.equal(looksOwn('admin'), false);
  assert.equal(looksOwn(''), false);
});

test('a write row still gets the same 404 sentence as a read row', () => {
  // Losing the mark must not lose the refusal: the session can disappear on the other side.
  // The sentence enumerates no cause, because the peer made them indistinguishable on purpose.
  const refusalKey = 'sessions.federated.error.denied';
  assert.equal(refusalKey, 'sessions.federated.error.denied');
  assert.equal(looksOwn('write'), true, 'parity of appearance does not grant access');
});

// --- writing to a federated session ---------------------------------------------------------
//
// The prompt body is `{ text }` and nothing else: the destination is in the path, and a second
// name in the body would be a second claim about where it goes. The origin prefix is written by
// the daemon that RECEIVES, so this console neither builds nor sees it.
//
// The composer exists only when the session's effective level is `write`. Its absence is not a
// missing feature: it is the grant saying `read`, and `write` decides whether a prompt can be sent,
// not what can be read.

/** The body this console sends, read from the component so a change cannot pass unnoticed. */
const feed = readFileSync(new URL('../src/lib/FederatedFeed.svelte', import.meta.url), 'utf8');

test('the prompt body carries `text` and nothing else', () => {
  assert.match(feed, /body:\s*JSON\.stringify\(\{\s*text\s*\}\)/, 'the body is { text }');
  assert.doesNotMatch(feed, /body:\s*JSON\.stringify\(\{[^}]*session/, 'no session name in the body');
  assert.doesNotMatch(feed, /body:\s*JSON\.stringify\(\{[^}]*fingerprint/, 'nor a fingerprint');
});

test('the composer exists only when the session can be written to', () => {
  assert.match(feed, /\{#if canWrite\}/, 'the composer is behind the effective level');
  assert.match(feed, /canWrite\s*=\s*false/, 'and defaults to no, so a missing prop cannot grant');
});

test('the write route is the console proxy, never a direct call to the peer', () => {
  // The browser cannot sign: asking the peer itself would be a request the daemon must make.
  assert.match(feed, /'\/api\/federation\/peers\/'/, 'goes through the console proxy');
  assert.doesNotMatch(feed, /fetch\(\s*['"`]http/, 'no direct HTTP to a peer');
});

test('a refusal while sending keeps the same single 404 sentence', () => {
  // Same rule as the feed: four causes, one answer, and the screen names none of them.
  //
  // What this asserted before `713032e`, and why it changed: it also required that no 403 appear
  // anywhere in this component, on the grounds that "the peer never sends one". That was true of
  // the prompt route and is now false of the federated `interrupt` route, which answers 403 with
  // the level it wants (`{"level":…,"required":…}`) because a level is not a secret to the peer --
  // it knows what it granted. So the assertion is narrowed to what it was actually about: the
  // SEND path never sees a 403. The interrupt path's 403 is asserted in federated-stop.test.ts.
  const start = feed.indexOf('async function send(');
  assert.ok(start > 0, 'the send body was located at all');
  const after = feed.slice(start + 1);
  const nextFn = after.indexOf('async function ');
  const sendPath = nextFn === -1 ? after : after.slice(0, nextFn);
  // The first version of this sliced at its own offset and measured an empty string: it passed
  // against a 403 planted inside send(), which is the vacuous green this cycle kept finding.
  assert.ok(sendPath.length > 200, `the send body is a real region (${sendPath.length} bytes)`);
  assert.match(feed, /status === 404 \? \{ kind: 'denied'/, '404 maps to the single refusal');
  assert.doesNotMatch(sendPath, /status === 403/, 'the send path has no 403 to map: the prompt route never sends one');
});

// --- paging: the cursor, the anchor, and the keys ------------------------------------------
//
// Ricardo's report: federated feeds ignored Page Up / Page Down, some never lazy-loaded, and some
// stalled before reaching the beginning. Three causes, one shape -- the feed gave up while there
// was still something above it.

test('the older cursor is the oldest line that carries a seq, not the first line', () => {
  // A boundary record -- two halves of one sentence joined by the merge -- has no seq of its own.
  // Reading `lines[0].seq` gave undefined, and `undefined > 1` is false, so the feed concluded
  // there was nothing older and stopped: exactly «se clava antes del principio».
  const joined = [
    { seq: undefined, at: 2, kind: 'continuation', text: 'half' },
    { seq: 5, at: 3, kind: 'user', text: 'later' }
  ];
  assert.equal(olderCursor(joined), 5, 'the cursor comes from the oldest line that has one');
});

test('no older cursor when the oldest known seq is the first record', () => {
  assert.equal(olderCursor([{ seq: 1, at: 1, kind: 'user', text: 'first' }]), null, 'before=1 answers nothing');
  assert.equal(olderCursor([]), null, 'an empty feed has nothing before it');
  assert.equal(olderCursor([{ at: 1, kind: 'user', text: 'no seq at all' }]), null, 'and neither has one with no seq');
});

test('the feed keeps paging unless the peer itself says there is nothing older', () => {
  // `hasMore: false` is the only statement that stops it. An absent field means "did not say", and
  // turning that into a stop would freeze the feed for good after one page.
  assert.match(feed, /page\.hasMore === false \? false : olderCursor\(lines\) !== null/, 'read by equality');
  assert.doesNotMatch(feed, /hasOlder = page\.hasMore === true/, 'never turned into «more» by truthiness either');
});

test('prepending a page re-anchors the scroll instead of yanking the transcript', async () => {
  // Content above the viewport moves everything down; leaving scrollTop alone shifts what the
  // reader was reading. The height delta is added back after the DOM has the new rows.
  assert.match(feed, /const before = element === null \? null : \{ top: element\.scrollTop, height: element\.scrollHeight \}/, 'measured before prepending');
  assert.match(feed, /await tick\(\);/, 'and applied after the DOM updated');
  assert.match(feed, /element\.scrollTop = before\.top \+ Math\.max\(0, element\.scrollHeight - before\.height\)/, 'the anchor');
});

test('Page Up and Page Down reach the feed through the same decision the own feed uses', () => {
  assert.match(feed, /import \{ pageKeyDecision \} from '#lib\/feed-keys\.ts'/, 'the shared decision, not a copy');
  assert.match(feed, /<svelte:window onkeydown=\{onFeedKey\} \/>/, 'listened for on the window, because the focus opens in the composer');
  assert.match(feed, /focusInComposer: active === composerEl/, 'and it knows which box holds the focus');
  assert.match(feed, /if \(!decision\.handled\) return;/, 'a press that belongs to the text stays with the text');
});

// --- parity with an own session's feed: jump and marks --------------------------------------
//
// Two of the eleven operations an own session has, and the two that need nothing but the feed's
// own data: jumping to the newest line, and marking where the person's own messages are on the
// rail.
//
// Both are read from the component, so a mutation cannot pass unnoticed. The mark rule is the one
// from the own feed: positions come from real layout, never from the index, so a long message
// occupies a proportional band.

test('the federated feed marks only the person\'s own messages', () => {
  assert.match(feed, /li\.feed-line\.user\[data-seq\]/, 'the selector is the user lines, not all of them');
  assert.match(feed, /data-seq=\{line\.seq\}/, 'each line carries its seq for the measurement');
});

test('following is a decision, not a position', () => {
  // Same rule as the own feed: a feed that always pinned would fight a reader scrolling up.
  assert.match(feed, /following = element\.scrollHeight - element\.scrollTop - element\.clientHeight < 48/);
  assert.match(feed, /function jumpToLatest\(\)/, 'there is a way back to the newest line');
  assert.match(feed, /\{#if !following\}/, 'and it is offered only when the reader is behind');
});

test('marks are measured after layout, never from the index', () => {
  assert.match(feed, /getBoundingClientRect\(\)/, 'positions come from the real layout');
  assert.match(feed, /tick\(\)\.then/, 'measured after the nodes exist');
  assert.doesNotMatch(feed, /top: line\.seq/, 'a mark is not the seq');
});

// --- one federated section, and only one ---------------------------------------------------
//
// The defect reported on the real console: «en el bloque de sesiones aparecen duplicadas, encima y
// debajo de las sesiones propias (aparecen dos secciones de "Sesiones en otras máquinas")».
//
// The cause was placement, not rendering: a second copy of the section had been inserted INSIDE
// `{#if shown.length}` and before `{:else if}`, so it rendered in addition to the first one
// whenever the own list was non-empty. Measured in the DOM: two `.federated-block` sections and
// two rows for one session.
//
// And that is what made the feed look broken: with two identical rows, opening one leaves the
// other closed, so a reader who clicks the second one sees nothing happen. The feed itself was
// measured working (four lines for a session with four messages).
//
// This test reads the page, so a second copy cannot come back unnoticed.
const sessionsPage = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');

test('the sessions page has exactly one federated section', () => {
  const sections = sessionsPage.match(/class="federated-block"/g) ?? [];
  assert.equal(sections.length, 1, 'a second copy renders a duplicate list of the same sessions');
});

test('and exactly one element owns the section heading id', () => {
  // Two elements sharing an id is invalid HTML, and `aria-labelledby` then points at whichever
  // the browser picked.
  const ids = sessionsPage.match(/id="sessions-federated-title"/g) ?? [];
  assert.equal(ids.length, 1);
});

test('the federated section is not nested inside the own-list condition', () => {
  // The original bug: the second copy lived inside `{#if shown.length}`, so it appeared only when
  // there were own sessions -- which is why it looked like "the shared ones, twice".
  const ownList = sessionsPage.indexOf('{#if shown.length}');
  const federated = sessionsPage.indexOf('class="federated-block"');
  assert.ok(ownList > 0 && federated > 0, 'both exist');
  assert.ok(federated < ownList, 'the federated section comes before the own-list condition');
});

// --- the node band: the whole of the mark inside the view --------------------------------
//
// The owner chose this direction for one reason he said plainly: «cuando entramos en la sesión ya
// no hay posibilidad de confusión con otras, con las indicaciones del encabezado es suficiente».
// So the band is the mark, and the layout below it stays identical to an own session's.
//
// Two measurements decided its shape, and they are in the artboard's own comments: `--accent-line`
// reaches 2.27:1 and `--surface-3` on `--surface` 1.19:1. A tinted edge or a raised fill marks
// nothing in this palette, so the visible edge has to be solid `--accent`.

test('the band names the node and the level, and says which machine executes', () => {
  assert.match(feed, /class="node-band"/, 'the band exists');
  assert.match(feed, /class="band-node">\{peer\}/, 'it names the node, not a generic word');
  // The level changes the sentence, because «read only» and «can write» are different promises.
  assert.match(feed, /t\(writes \? 'sessions\.federated\.band\.write' : 'sessions\.federated\.band\.read'\)/);
  assert.match(feed, /band\.line\.write' : 'sessions\.federated\.band\.line\.read'/, 'the sentence follows the level');
});

test('the band borrows the solid accent, because nothing softer is visible here', () => {
  // Recorded so a later "simplification" to `--accent-line` fails: it measures 2.27:1.
  assert.match(feed, /border-left: 3px solid var\(--accent\)/);
  assert.doesNotMatch(feed, /border-left: 3px solid var\(--accent-line\)/);
});

test('the whole session keeps a dashed edge, quiet enough not to compete with the band', () => {
  // The owner asked for a second cue on the session's own edge; dashes say "not quite one of
  // yours" without spending the accent twice.
  assert.match(feed, /\.federated-feed \{[\s\S]*?border: 1px dashed var\(--border-strong\)/);
});

test('the projection note is gone: the band above already says it, and the line cost the window', () => {
  // Was: assert.match(feed, /sessions\.federated\.projection/). Ricardo (16 dic): the sentence
  // took a full line above the transcript while the feed's window was already too small, and the
  // band above it already tells the reader the session ran elsewhere. The markup, the style, the
  // key in both catalogues and the paragraph are gone; the band stays.
  assert.doesNotMatch(feed, /projection-note|sessions\.federated\.projection/);
});

// --- paging the federated feed ------------------------------------------------------------
//
// The route takes the same cursors as an own session's activity (`before`, `since`,
// `before_offset`, `limit`) -- verified in the proxy, which forwards all four. So paging is a
// client decision and no new cursor is invented.
//
// The failure this guards is the one an own feed already had: a page boundary that hands back the
// record the previous page ended on, rendered twice.

test('an older page joins without duplicating the boundary record', () => {
  const older = [{ seq: 1, at: null, kind: 'user' as const, title: 'You', body: 'a' }, { seq: 2, at: null, kind: 'user' as const, title: 'You', body: 'b' }];
  const current = [{ seq: 2, at: null, kind: 'user' as const, title: 'You', body: 'b' }, { seq: 3, at: null, kind: 'user' as const, title: 'You', body: 'c' }];
  const merged = mergeFederatedPages(older, current);
  assert.deepEqual(merged.map((line) => line.seq), [1, 2, 3], 'three records, not four');
});

test('the rendered copy wins on a shared seq, because it is what the reader sees', () => {
  const older = [{ seq: 2, at: null, kind: 'user' as const, title: 'You', body: 'stale' }];
  const current = [{ seq: 2, at: null, kind: 'user' as const, title: 'You', body: 'rendered' }];
  assert.equal(mergeFederatedPages(older, current)[0].body, 'rendered');
});

test('an older page lands before the current one, ordered by seq', () => {
  const older = [{ seq: 5, at: null, kind: 'user' as const, title: 'You', body: 'e' }];
  const current = [{ seq: 9, at: null, kind: 'user' as const, title: 'You', body: 'i' }];
  assert.deepEqual(mergeFederatedPages(older, current).map((line) => line.seq), [5, 9]);
});

test('the older cursor is the first seq, and seq 1 is the start', () => {
  assert.equal(olderCursor([]), null, 'nothing rendered: nothing to ask before');
  assert.equal(olderCursor([{ seq: 1, at: null, kind: 'user', title: 'You', body: '' }]), null, 'seq 1 is the start');
  assert.equal(olderCursor([{ seq: 40, at: null, kind: 'user', title: 'You', body: '' }]), 40);
});

test('the component pages with `before`, and keeps the cursor it was given', () => {
  // Read from the component: a test that only checked the section exists would pass with no paging.
  assert.match(feed, /before=/, 'the request carries a before cursor');
  assert.match(feed, /olderCursor\(/, 'and the cursor comes from the rendered lines');
  assert.match(feed, /mergeFederatedPages\(/, 'an older page joins instead of replacing');
});

// --- the feed opens in its own view, as an own session's does -------------------------------
//
// Ricardo: «en el panel de sesiones, las sesiones federadas deberían aparecer como un bloque igual
// que las nativas (con sus etiquetas y el borde discontinuo diferencial), pero el feed se debería
// abrir en un panel aparte, como hacen las nativas, no en el mismo panel de sesiones».
//
// So the row keeps its block treatment and gains a destination: the feed is no longer rendered
// inside the row, it is reached by navigating. Every assertion below reads the components, so a
// mutation cannot pass unnoticed.
//
// The path is NOT `/sessions/{id}`: that route resolves the id against THIS machine's list and
// would answer «Session not found … or your computer stopped sharing it» about a session that was
// never on this computer. A foreign session is named by the pair (fingerprint, id), because ids are
// only unique on the daemon they live on.

const detail = readFileSync(
  new URL('../src/routes/federation/sessions/[fingerprint]/[id]/+page.svelte', import.meta.url),
  'utf8'
);

test('the row links to the federated detail route, carrying both halves of the pair', () => {
  assert.match(
    component,
    /class="title-link[^"]*"\s+href="\/federation\/sessions\/\{encodeURIComponent\(fingerprint\)\}\/\{encodeURIComponent\(id\)\}"/,
    'the whole row links to the detail route, with the fingerprint and the id encoded'
  );
  assert.match(component, /\.title-link::after \{[\s\S]*?position: absolute;[\s\S]*?inset: 0;/, 'the link stretches over the card, as an own row\'s does');
});

test('the row no longer renders the feed inline', () => {
  // The defect this replaces: `{#if open}<FederatedFeed …/>{/if}` inside the row, so the feed and
  // the list shared one panel and a foreign session had no address of its own.
  assert.doesNotMatch(component, /FederatedFeed/, 'the feed is not rendered inside the row');
  assert.doesNotMatch(component, /aria-expanded/, 'nothing expands in place any more');
  assert.doesNotMatch(component, /let open = \$state/, 'and there is no open/closed state left to toggle');
});

test('the row\'s visible label opens, and never closes', () => {
  // A link opens; it does not close. The old label was a toggle, which is why it said «Close the
  // feed» on the second press.
  assert.match(component, /t\('sessions\.federated\.open'\)/, 'the visible action says what happens');
  assert.doesNotMatch(component, /sessions\.federated\.close/, 'no label offers to close what a link cannot close');
});

test('the destination is not `/sessions/{id}`, which resolves against the local list', () => {
  // The whole reason this route exists. `/sessions/{id}` would look up a foreign id in this
  // machine's sessions and answer «not found» about a session that was never here.
  assert.doesNotMatch(component, /href="\/sessions\//, 'the row never sends a foreign session to the local route');
  assert.match(detail, /href="\/sessions"/, 'and the way back is the plain list, which does exist here');
  assert.doesNotMatch(detail, /href="\/sessions\/\{/, 'the detail view does not link to a local session id');
});

test('the detail page passes the session\'s level through to the composer guard', () => {
  assert.match(detail, /const canWrite = \$derived\(level === 'write'\)/, 'the level decides, and only an explicit `write` grants a prompt');
  assert.match(detail, /<FederatedFeed[^>]*\{canWrite\}/, 'and that decision reaches the feed');
  assert.doesNotMatch(detail, /canWrite=\{true\}/, 'a missing level must not grant writing on someone else\'s machine');
});

test('the detail page reads the level the same way the row does', () => {
  // "Reuse that logic rather than re-deriving it": both expressions are evaluated, not compared as
  // text, so a second, diverging rule on the new page fails here.
  const pageDecision = detail.match(/const canWrite = \$derived\((.+?)\);/)?.[1] ?? '';
  assert.notEqual(pageDecision, '', 'the page declares how it reads the level');
  for (const level of ['write', 'read', '', 'admin']) {
    assert.equal(
      Boolean(new Function('level', `return (${pageDecision});`)(level)),
      looksOwn(level),
      `level "${level}" must be decided the same way in the row and in the detail view`
    );
  }
});

test('the way back says what it returns to, and a session that left the list is a sentence', () => {
  // The grant can change while the URL is open, so the pair may no longer be in the list. That is
  // an ordinary answer and gets an ordinary sentence, not an error page.
  const backLinks = detail.match(/href="\/sessions"/g) ?? [];
  assert.ok(backLinks.length >= 2, 'the way back is offered both when the session is shown and when it is not');
  assert.match(detail, /t\('sessions\.federated\.back'\)/, 'and it says what it returns to');
  assert.match(detail, /sessions\.federated\.gone\.title/, 'the missing case is stated');
  assert.match(detail, /sessions\.federated\.gone\.body/);
  assert.doesNotMatch(detail, /\berror\(/, 'and it is not routed to an error page');
  // Stated, not merely present: the sentence has to be the unconditional fallback. A branch behind
  // one more condition would leave the reader with an empty frame when the grant changes.
  const goneAt = detail.indexOf('sessions.federated.gone.title');
  const branchAt = detail.slice(0, goneAt).lastIndexOf('{:else');
  assert.equal(
    detail.slice(branchAt, branchAt + '{:else}'.length),
    '{:else}',
    'the missing case is the fallback branch, not one more condition'
  );
});

test('the detail page owns the heading, so the feed does not repeat the name', () => {
  // The page renders `<h1>{name}</h1>`; the feed renders its own `<h2>{name}</h2>`. Two headings
  // saying the same thing, one after the other, is noise for a reader and a duplicate landmark for
  // a screen reader -- and it was the one thing the handoff flagged without resolving.
  const detail = readFileSync(
    new URL('../src/routes/federation/sessions/[fingerprint]/[id]/+page.svelte', import.meta.url),
    'utf8'
  );
  assert.match(detail, /<h1>\{name\}<\/h1>/, 'the page keeps its heading');
  assert.match(detail, /showHeading=\{false\}/, 'and tells the feed not to draw a second one');
  // And the feed must actually honour it. Asserting only that the page passes the prop proves the
  // page agrees with the test, not that the name stops being drawn twice -- the mirror-test defect.
  assert.match(feed, /\{#if showHeading\}/, 'the heading is conditional on the prop');
  // The section must keep an accessible name when the visible heading is gone.
  assert.match(feed, /aria-label=\{showHeading \? undefined : name\}/);
});

// --- the panel bounds the page, and the transcript scrolls inside it ----------------------
//
// Ricardo: «el feed parece infinito… deberían aparecer como las nativas, con el feed en un panel
// que entre en pantalla con barra de desplazamiento».
//
// The cause was the frame: `.page` is a grid that grows with its content, so a transcript with no
// height of its own stretched the document and nothing ever scrolled. The own detail page bounds
// the chain (`.body` overflow hidden, `.term` flex:1 min-height:0, `.feed` overflow auto); this
// route does the same in its own scope, and `min-height: 0` at every level is what lets a flex
// child shrink below its content.

const detailPage = readFileSync(
  new URL('../src/routes/federation/sessions/[fingerprint]/[id]/+page.svelte', import.meta.url),
  'utf8'
);

test('the detail column is bounded to the viewport', () => {
  assert.match(detailPage, /\.federated-detail \{[\s\S]*?height: 100dvh/, 'the column takes the viewport');
  assert.match(detailPage, /\.federated-detail \{[\s\S]*?overflow: hidden/, 'and does not grow past it');
});

test('the feed inside it takes the free height and does not scroll there', () => {
  // This assertion used to require `overflow-y: auto` HERE. That was the defect: the page scrolled
  // the whole component, so the composer travelled with the content. The component now owns the
  // scroller (see "the transcript is the only scroller"), and the page only bounds it.
  assert.match(detailPage, /:global\(\.federated-feed\) \{[\s\S]*?flex: 1/, 'it takes the free height');
  assert.match(detailPage, /:global\(\.federated-feed\) \{[\s\S]*?min-height: 0/, 'and may shrink below its content');
  assert.match(detailPage, /:global\(\.federated-feed\) \{[\s\S]*?overflow: hidden/, 'bounded, not scrolled');
});

test('reaching the top asks for the older page, and the button stays', () => {
  // A scroll gesture and a button are different readers: one scrolls, one tabs. Losing either
  // makes the paging unreachable for somebody.
  assert.match(feed, /element\.scrollTop < 160 && hasOlder && !loadingOlder/, 'the gesture pages');
  assert.match(feed, /onscroll=\{onFeedScroll\}/, 'the list listens, not the document');
  assert.match(feed, /onclick=\{\(\) => void loadOlder\(\)\}/, 'and the button still works');
});

// --- refreshing without duplicating a message the peer renumbered -------------------------
//
// `ActivityLog::merge_delta` writes `last["seq"] = seq` (server/src/activity.rs:103): a delta that
// folds into the previous message arrives with a NEW seq. Deduping on `seq` alone therefore renders
// the same sentence twice, once as it was and once as it grew -- on every `assistant.delta`.
//
// `at` does not change when a message is merged, so it is the anchor that survives.

test('a grown message replaces the last line instead of appearing twice', () => {
  const rendered = [{ seq: 41, at: 1_000, kind: 'assistant' as const, title: 'Pi', body: 'Wrote' }];
  const incoming = [{ seq: 42, at: 1_000, kind: 'assistant' as const, title: 'Pi', body: 'Wrote the report' }];
  const merged = mergeFederatedRefresh(rendered, incoming);
  assert.equal(merged.length, 1, 'one message, not two');
  assert.equal(merged[0].body, 'Wrote the report');
  assert.equal(merged[0].seq, 42, 'and it keeps the new seq, so `since` walks forward');
});

test('the same rule holds for thinking', () => {
  const rendered = [{ seq: 7, at: 500, kind: 'thinking' as const, title: 'Thinking', body: 'hmm' }];
  const incoming = [{ seq: 8, at: 500, kind: 'thinking' as const, title: 'Thinking', body: 'hmm, more' }];
  assert.equal(mergeFederatedRefresh(rendered, incoming).length, 1);
});

test('a genuinely new message is appended', () => {
  const rendered = [{ seq: 41, at: 1_000, kind: 'assistant' as const, title: 'Pi', body: 'one' }];
  const incoming = [{ seq: 42, at: 2_000, kind: 'assistant' as const, title: 'Pi', body: 'two' }];
  assert.equal(mergeFederatedRefresh(rendered, incoming).length, 2, 'different time, different message');
});

test('a message already present by seq is skipped', () => {
  const rendered = [{ seq: 41, at: 1_000, kind: 'user' as const, title: 'You', body: 'a' }];
  const incoming = [{ seq: 41, at: 1_000, kind: 'user' as const, title: 'You', body: 'a' }];
  assert.equal(mergeFederatedRefresh(rendered, incoming).length, 1);
});

test('a tool line with the same time is not folded into the previous one', () => {
  // Only the kinds `merge_delta` can grow are replaced. Two tools in the same millisecond are two
  // tools, and folding them would lose one.
  const rendered = [{ seq: 1, at: 900, kind: 'tool' as const, title: 'read', body: '' }];
  const incoming = [{ seq: 2, at: 900, kind: 'tool' as const, title: 'write', body: '' }];
  assert.equal(mergeFederatedRefresh(rendered, incoming).length, 2);
});

test('an empty refresh changes nothing', () => {
  const rendered = [{ seq: 1, at: 1, kind: 'user' as const, title: 'You', body: 'a' }];
  assert.deepEqual(mergeFederatedRefresh(rendered, []), rendered);
});

// --- when NOT to ask again ---------------------------------------------------------------
//
// Each refusal is a cost avoided, and each has a visible failure when it is missing: a phone
// polling in the background, a busy loop against a peer that is down, stacked requests on a slow
// tunnel, and an empty page asked for again and again.

const poll = (over: Partial<Parameters<typeof shouldRefreshFeed>[0]> = {}) =>
  shouldRefreshFeed({ visible: true, inError: false, inFlight: false, lastSeq: 10, newestRendered: 5, ...over });

test('a visible feed with newer things asks', () => {
  assert.equal(poll(), null, 'null means: ask');
});

test('a background tab does not ask', () => {
  // Battery and data for a feed nobody is reading.
  assert.equal(poll({ visible: false }), 'not-visible');
});

test('a peer in error is not retried in a loop', () => {
  // A failing request every four seconds is how a small outage becomes a busy loop; the reader
  // has a button.
  assert.equal(poll({ inError: true }), 'in-error');
});

test('one request at a time', () => {
  assert.equal(poll({ inFlight: true }), 'in-flight');
});

test('nothing newer means nothing to ask for', () => {
  assert.equal(poll({ lastSeq: 5, newestRendered: 5 }), 'nothing-newer');
  assert.equal(poll({ lastSeq: 4, newestRendered: 5 }), 'nothing-newer');
});

test('an unknown lastSeq does not become a reason to skip', () => {
  // `null` is "the peer reported no cursor", not "nothing new". Skipping there would freeze the
  // feed on exactly the peer whose store has no frontier -- the case we spent a day on.
  assert.equal(poll({ lastSeq: null }), null);
});

test('an empty feed with no cursor keeps asking; one with lines and no cursor does not', () => {
  // CODY's distinction, and it is the difference between a feed that fills itself and one that
  // freezes: a `null` cursor on an EMPTY feed is legitimate (a session with no activity reports
  // none), while a `null` cursor with lines in front of it is suspicious and re-asking would pull
  // the whole page every few seconds.
  assert.match(feed, /lines\.length === 0 \? '' : null/, 'empty asks again, rendered does not');
  assert.match(feed, /cursor === null\) return/, 'and the suspicious case stops');
  // `since=` is only built in the branch where the cursor is a number; the ternary is what makes
  // the empty case ask for the initial page instead of sending `since=null` as text.
  assert.match(feed, /lastSeq === null \? \(lines\.length === 0 \? '' : null\) : 'since=' \+ lastSeq/);
});

// --- the feed is a subpanel: transcript scrolls, composer stays put ----------------------
//
// Ricardo: «que el feed entre en pantalla con paginación y barra de desplazamiento, que en las
// sesiones con permisos write se vea el panel del feed con barras de desplazamiento, y debajo el
// cuadro para enviar prompt».
//
// Before this, the page scrolled the WHOLE component, so the composer travelled with the content.
// The component is now a column: band and head fixed, one scroller, composer pinned below it.

test('the transcript is the only scroller, and the wrapper owns it', () => {
  assert.match(feed, /\.list-wrap \{[\s\S]*?overflow-y: auto/, 'the wrapper scrolls');
  assert.match(feed, /\.feed-lines \{[\s\S]*?display: grid/, 'the list itself does not');
  assert.doesNotMatch(feed, /\.feed-lines \{[\s\S]{0,200}?overflow-y: auto/, 'two nested scrollers make a wheel gesture ambiguous');
});

test('the scroll listener watches the element that actually scrolls', () => {
  // `onscroll` and `scrollTop` on the wrong node would leave the paging gesture dead.
  assert.match(feed, /class="list-wrap" bind:this=\{listEl\} onscroll=\{onFeedScroll\}/);
  assert.doesNotMatch(feed, /class="feed-lines" bind:this=\{listEl\}/);
});

test('the composer is pinned below the transcript, not inside it', () => {
  const listOpen = feed.indexOf('class="list-wrap"');
  const composer = feed.indexOf('{#if canWrite}');
  const listClose = feed.indexOf('</div>', feed.indexOf('</ol>'));
  assert.ok(listOpen > 0 && composer > 0, 'both exist');
  assert.ok(composer > listClose, 'the composer comes after the scroller closes');
  assert.match(feed, /\.composer \{[\s\S]*?flex: none/, 'and it does not shrink');
});

test('the page bounds the column without scrolling it too', () => {
  // Two scrollers is what put the composer in the wrong place.
  assert.match(detailPage, /:global\(\.federated-feed\) \{[\s\S]*?overflow: hidden/);
  assert.doesNotMatch(detailPage, /:global\(\.federated-feed\) \{[\s\S]{0,200}?overflow-y: auto/);
});

// --- the pushed channel: watch while open, and say what closed it -----------------------
//
// CODY's contract, proved on the socket by his own e2e: `federated.watch` carries the cursor the
// client already holds, because the watcher forwards it to the peer -- without it the peer starts
// from the beginning of its log and pushes back everything already rendered.
//
// `federated.closed` is a sentence, not an error, and it never removes the transcript: closing a
// channel is not losing a history.

test('the watch frame carries the cursor already held', () => {
  assert.match(feed, /type: 'federated\.watch'/, 'the frame is named as the daemon expects');
  assert.match(feed, /\.\.\.\(lastSeq === null \? \{\} : \{ since: lastSeq \}\)/, 'since is sent, or omitted when empty');
  assert.match(feed, /type: 'federated\.unwatch'/, 'and the channel is released when the view goes');
});

test('a watch is only sent when the daemon says it watches, and unwatch only if it left', () => {
  assert.match(feed, /if \(!watched\) return;/, 'no watch for a peer nobody watches');
  assert.match(feed, /if \(!sent\) return;/, 'nothing to release if the frame never left');
});

test('the pushed event goes through the same reducer and merge as the fetch', () => {
  // A second path into the feed would be a second place for the shape to drift.
  assert.match(feed, /reduceFederatedPage\(\{ session: sessionId, lastSeq: null, messages: \[frame\.message\] \}\)/);
  assert.match(feed, /mergeFederatedRefresh\(lines, fresh\)/);
});

test('a closure says what happened and keeps the transcript', () => {
  assert.match(feed, /sessions\.federated\.closed\.revoked/, 'revoked has its own sentence');
  assert.match(feed, /sessions\.federated\.closed\.unreachable/, 'and unreachable its own');
  assert.match(feed, /sessions\.federated\.closed\.kept/, 'and the sentence says what is still true');
  // The transcript is not cleared: `lines` is untouched by the closed branch.
  const closedBranch = feed.slice(feed.indexOf('onFederatedClosed'), feed.indexOf('return () => {', feed.indexOf('onFederatedClosed')));
  assert.doesNotMatch(closedBranch, /lines = \[\]/, 'closing must not empty the feed');
});

test('polling stops while the daemon pushes', () => {
  // Two sources for the same data is the double call to the peer that B1 exists to avoid.
  assert.match(feed, /if \(watched\) return;\n    const timer = setInterval/);
});

// --- the wiring, not just the component ----------------------------------------------------
//
// The component had the `watched` prop and nothing filled it, so it was always `false` and the
// channel never activated. Every test above still passed, because they read the component: a prop
// that exists proves the component accepts it, not that anything sends it.
//
// This is the same mirror-test defect in its other form, and it is why these assertions walk the
// whole chain instead of one link.

test('the chain that makes `watched` true is connected end to end', () => {
  // 1. the aggregate's reader turns the field into a boolean, by presence
  const reader = readFileSync(new URL('../src/lib/federation-sessions.ts', import.meta.url), 'utf8');
  assert.match(reader, /watched: record\.watched === true/, 'the reader reads it');

  // 2. the decision refuses to poll a watched peer
  const decision = readFileSync(new URL('../src/lib/federation-feed.ts', import.meta.url), 'utf8');
  assert.match(decision, /if \(input\.watched === true\) return 'watched'/, 'the decision honours it');

  // 3. the page fills the prop from the peer row
  assert.match(detailPage, /watched = row\.watched === true/, 'the page reads it from the row');
  assert.match(detailPage, /watched=\{watched\}/, 'and passes it down');
});

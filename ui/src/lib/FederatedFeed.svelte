<!--
  The feed of a session that lives on another machine (feature federated-feed).

  The route is `GET /api/federation/peers/{fp}/sessions/{id}/activity`, in the console router: the
  browser asks its own daemon, and its daemon asks the peer signing as itself. The browser cannot
  sign — that key must not live here — so there is no direct call to the peer anywhere in this file.

  Two things the contract makes impossible, and the screen says so instead of looking broken:

  - `404` is one answer for four causes (does not exist, not shared, narrowed out, invalid name).
    The peer made them indistinguishable on purpose, so this screen does not invent a difference.
  - `tool.start`/`tool.end` carry `toolName` and `isError` and nothing else. No result, no paths.
    The absence is stated once for the whole feed, never as an empty row that reads like a result.
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { tick } from 'svelte';
  import { pageKeyDecision } from '#lib/feed-keys.ts';
  import { ApiError, companion } from './companion.svelte.ts';
  import { t, langStore } from './i18n.svelte.ts';
  import {
    emptyFeedReason,
    mergeFederatedDeltas,
    mergeFederatedPages,
    mergeFederatedRefresh,
    olderCursor,
    FEED_REFRESH_MS,
    shouldRefreshFeed,
    reduceFederatedPage,
    type FederatedFeedLine,
    type FederatedFeedPage
  } from '#lib/federation-feed.ts';

  let {
    fingerprint,
    sessionId,
    /** What the person calls this session; the id is shown beneath it. */
    name,
    peer,
    /**
     * Whether this console may write here, which is the session's effective level being `write`.
     *
     * The level decides whether a prompt can be sent, not what can be read: the feed is the same
     * either way. So the composer exists only when this is true, and its absence is not a missing
     * feature -- it is the grant saying `read`.
     */
    canWrite = false,
    /**
     * Whether this component draws the session's name as its own heading.
     *
     * `true` where it is the only heading — inside a row, or standing alone. `false` on the
     * detail page, which already has an `<h1>` with the same text: two headings saying the same
     * thing, one after the other, is noise for a reader and a duplicate landmark for a screen
     * reader. The section keeps its accessible name either way.
     */
    showHeading = true,
    /**
     * Whether the daemon holds a live watcher for this peer.
     *
     * `true` means it pushes `federated.event`, so polling here would be the second call to the
     * peer that B1 exists to avoid. Defaults to `false`: absent keeps polling, because a feed that
     * polls when it need not is noise, while one that stops when nobody watches is blank.
     */
    watched = false
  }: {
    fingerprint: string; sessionId: string; name: string; peer: string;
    canWrite?: boolean; showHeading?: boolean; watched?: boolean;
  } = $props();

  const PAGE = 50;

  let lines = $state<FederatedFeedLine[]>([]);
  /** The scrolling container, for jumping and for measuring the rail marks. */
  let listEl = $state<HTMLDivElement | null>(null);

  /**
   * Whether the reader is at the newest line.
   *
   * Same rule as the own session's feed: following is a decision, not a position. A feed that
   * always pinned would fight a reader scrolling up; one that never pinned would leave them
   * behind on every reload.
   */
  let following = $state(true);

  function onScroll(): void {
    const element = listEl;
    if (!element) return;
    following = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  }

  function jumpToLatest(): void {
    const element = listEl;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    following = true;
  }

  /** Marks for the person's own messages, drawn on the rail, exactly as the own feed does. */
  let marks = $state<{ seq: number; top: number; height: number }[]>([]);

  function measureMarks(): void {
    const element = listEl;
    if (!element) return;
    const total = element.scrollHeight;
    if (total === 0) {
      marks = [];
      return;
    }
    const base = element.getBoundingClientRect().top - element.scrollTop;
    const found: { seq: number; top: number; height: number }[] = [];
    for (const li of element.querySelectorAll<HTMLElement>('li.feed-line.user[data-seq]')) {
      const rect = li.getBoundingClientRect();
      // A minimum band so a one-line message stays visible on a long feed.
      found.push({
        seq: Number(li.dataset.seq),
        top: Math.min(100, ((rect.top - base) / total) * 100),
        height: Math.min(100, (Math.max(rect.height, total * 0.004) / total) * 100)
      });
    }
    marks = found;
  }

  $effect(() => {
    // Measured after the nodes exist: a mark computed before layout would point at the previous
    // feed's heights.
    if (lines.length === 0) return;
    void tick().then(() => {
      measureMarks();
      if (following) jumpToLatest();
    });
  });
  let loading = $state(false);
  /** The page as it arrived, kept so an empty feed can say *why* it is empty. */
  let lastPage = $state<FederatedFeedPage | null>(null);
  /**
   * The failure, classified once, because the three answers need different words and only one of
   * them offers the reader something to do.
   */
  let failure = $state<{ kind: 'denied' | 'no-endpoint' | 'unreachable' | 'bad-request' | 'other'; text: string } | null>(null);

  /** The prompt being written, and the three states a send can be in. */
  let draft = $state('');
  let sending = $state(false);
  let sent = $state(false);
  let sendFailure = $state<{ kind: 'denied' | 'no-endpoint' | 'unreachable' | 'bad-request' | 'other'; text: string } | null>(null);

  /**
   * Send a prompt to the other machine.
   *
   * The body is `{ text }` and nothing else: the destination is in the path, and a second name in
   * the body would be a second claim about where this goes. The origin prefix is written by the
   * daemon that RECEIVES, so it is neither built nor seen here.
   */
  /**
   * Stop the turn running on the other machine (CODY `713032e`, the federated `interrupt` route).
   *
   * The console cannot see whether a turn is running there: the federated aggregate carries a level
   * and a session list, never a status, and inventing one from recent activity would be a guess
   * dressed as a fact. So the control is offered to a `write` peer and says what it can promise --
   * delivery, never effect. The peer's daemon pushes the abort into its session's queue and learns
   * nothing back, so `delivered` is the whole truth it has.
   *
   * If the peer answers 403 it named the level it wants (`{"level":"read","required":"write"}`),
   * which is not a secret: the peer knows what it granted us. A 404 stays unified on purpose -- it
   * is the one answer that would otherwise describe the owner's sessions -- so the console says the
   * honest sentence instead of guessing which of the four conditions failed.
   */
  let stopping = $state(false);
  let stopDelivered = $state(false);
  let stopFailure = $state<{ kind: 'needs-write' | 'gone' | 'other'; text: string } | null>(null);

  async function interrupt(): Promise<void> {
    if (!canWrite || stopping) return;
    stopping = true;
    stopDelivered = false;
    stopFailure = null;
    try {
      const answer = await companion.request<{ delivered?: boolean }>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) +
          '/sessions/' + encodeURIComponent(sessionId) + '/interrupt',
        { method: 'POST' }
      );
      // Read by equality, not truthiness: a body without the field is "the peer did not say".
      stopDelivered = answer.delivered === true;
      if (!stopDelivered) stopFailure = { kind: 'other', text: t('sessions.federated.stop.no-ack') };
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      const message = cause instanceof Error ? cause.message : String(cause);
      stopFailure =
        status === 403 ? { kind: 'needs-write', text: message }
        : status === 404 ? { kind: 'gone', text: message }
        : { kind: 'other', text: message };
      // A 404 says the peer no longer offers this session; the list is re-read so the row can stop
      // offering it too, instead of leaving a control over something that is not there.
      if (status === 404) void load();
    } finally {
      stopping = false;
    }
  }

  async function send(): Promise<void> {
    const text = draft.trim();
    if (text === '' || sending) return;
    sending = true;
    sent = false;
    sendFailure = null;
    try {
      await companion.request<{ sent: boolean }>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) +
          '/sessions/' + encodeURIComponent(sessionId) + '/prompt',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text })
        }
      );
      draft = '';
      sent = true;
      // The feed is reloaded because what was just written is now part of it, and showing a
      // confirmation without the line would make the reader reload to see their own message.
      await load();
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      const message = cause instanceof Error ? cause.message : String(cause);
      // Same classification as the feed, and for the same reason: the number decides the words,
      // and the words decide whether the reader has anything to do.
      sendFailure =
        status === 404 ? { kind: 'denied', text: message }
        : status === 503 ? { kind: 'no-endpoint', text: message }
        : status === 400 ? { kind: 'bad-request', text: message }
        : status === 502 ? { kind: 'unreachable', text: message }
        : { kind: 'other', text: message };
    } finally {
      sending = false;
    }
  }

  /** The newest seq the peer reported, and the newest one rendered: the `since` cursor. */
  let lastSeq = $state<number | null>(null);

  /** Why the pushed channel ended, if it did. The transcript stays; the sentence explains. */
  let closed = $state<'revoked' | 'unreachable' | null>(null);

  /**
   * Ask for what arrived after what is rendered.
   *
   * No channel exists for a federated session, so "synchronised" can only mean asking again. The
   * rules that keep it cheap live in `shouldRefreshFeed`; this only supplies the state.
   */
  async function refresh(): Promise<void> {
    const newest = lines.length === 0 ? null : lines[lines.length - 1].seq;
    const skip = shouldRefreshFeed({
      visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      inError: failure !== null,
      inFlight: loadingOlder || loading,
      lastSeq,
      newestRendered: newest
    });
    if (skip !== null) return;
    // No cursor and nothing rendered: ask for the page again, without `since`.
    //
    // This is the case CODY named: a `null` with lines in front of it is suspicious, but a `null`
    // on an empty feed is legitimate -- a session with no activity yet reports no cursor. Skipping
    // there would freeze an empty feed that should fill itself, which is worse than re-asking for a
    // page that is currently empty.
    const cursor = lastSeq === null ? (lines.length === 0 ? '' : null) : 'since=' + lastSeq;
    if (cursor === null) return;
    try {
      const page = await companion.request<FederatedFeedPage>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) +
          '/sessions/' + encodeURIComponent(sessionId) +
          '/activity?' + (cursor === '' ? '' : cursor + '&') + 'limit=' + PAGE
      );
      const fresh = reduceFederatedPage(page);
      if (typeof page.lastSeq === 'number') lastSeq = page.lastSeq;
      if (fresh.length === 0) return;
      lines = mergeFederatedDeltas(mergeFederatedRefresh(lines, fresh));
    } catch {
      // A failed refresh keeps what is rendered: the reader loses nothing, and the next tick tries
      // again. Surfacing an error here would replace a readable feed with a banner every few
      // seconds on a flaky tunnel.
    }
  }

  $effect(() => {
    // Polling is a browser concern: no document means no visibility and no timer.
    if (typeof document === 'undefined') return;
    // A watched peer is pushed by the daemon, so polling it would be the second call B1 exists to
    // avoid. `shouldRefreshFeed` refuses in that case; this only skips the timer.
    if (watched) return;
    const timer = setInterval(() => void refresh(), FEED_REFRESH_MS);
    return () => clearInterval(timer);
  });

  /**
   * Watch the peer's channel while this feed is on screen.
   *
   * `since` is the cursor already held, because the watcher forwards it to the peer: without it the
   * peer starts from the beginning of its log and pushes back everything already rendered.
   * `lastSeq === null` means an empty feed, and then the cursor is omitted on purpose so the first
   * page arrives whole.
   */
  $effect(() => {
    if (!watched) return;
    const sent = companion.sendControl({
      type: 'federated.watch',
      peer: fingerprint,
      session: sessionId,
      ...(lastSeq === null ? {} : { since: lastSeq })
    });
    // Nothing to unwatch if the frame never left: the daemon holds no watcher for us.
    if (!sent) return;
    return () => {
      companion.sendControl({ type: 'federated.unwatch', peer: fingerprint, session: sessionId });
    };
  });

  /**
   * Take a pushed event, and close honestly when the channel ends.
   *
   * The frame carries the same projected event a GET would return, so it goes through the same
   * reducer and the same refresh merge -- a second path into the feed would be a second place for
   * the shape to drift.
   */
  $effect(() => {
    const mine = (frame: { peer: string; session: string }) =>
      frame.peer === fingerprint && frame.session === sessionId;

    companion.onFederatedEvent = (frame) => {
      if (!mine(frame)) return;
      const fresh = reduceFederatedPage({ session: sessionId, lastSeq: null, messages: [frame.message] });
      if (fresh.length === 0) return;
      lines = mergeFederatedDeltas(mergeFederatedRefresh(lines, fresh));
      const newest = lines[lines.length - 1]?.seq;
      if (typeof newest === 'number') lastSeq = newest;
    };

    companion.onFederatedClosed = (frame) => {
      if (!mine(frame)) return;
      // What is on screen stays: closing a channel is not losing a history, and the sentence says
      // what happened while the transcript above it remains readable.
      closed = frame.reason === 'revoked' ? 'revoked' : 'unreachable';
    };

    return () => {
      companion.onFederatedEvent = undefined;
      companion.onFederatedClosed = undefined;
    };
  });

  /** The composer's box, so a page key can tell whether it belongs to the feed or to the text. */
  let composerEl = $state<HTMLTextAreaElement | null>(null);

  /**
   * Page Up / Page Down over the transcript, using the same decision the own feed uses.
   *
   * The wheel works without this because it acts on what is under the pointer; the page keys act
   * on what has focus, and the focus opens in the composer. So the containment has to be explicit
   * and narrow -- and it is the same `pageKeyDecision` the own feed calls, so the two surfaces
   * cannot drift into two different sets of rules.
   */
  function onFeedKey(event: KeyboardEvent): void {
    const element = listEl;
    if (element === null) return;
    const active = document.activeElement;
    const decision = pageKeyDecision({
      pressed: event.key,
      focusInFeed: active === element,
      focusInComposer: active === composerEl,
      // The honest test for "the composer needs this key itself": it can scroll on its own.
      composerScrollable: composerEl !== null && composerEl.scrollHeight > composerEl.clientHeight + 1,
      dialogOpen: element.closest('dialog[open]') !== null || document.querySelector('dialog[open]') !== null,
      scrollTop: element.scrollTop,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight
    });
    if (!decision.handled) return;
    event.preventDefault();
    element.scrollTop = decision.top;
  }

  /** True while an older page is in flight, so one gesture cannot ask twice. */
  let loadingOlder = $state(false);
  /** Whether the peer said there is anything before what is rendered. */
  let hasOlder = $state(false);

  /**
   * Ask for the page before what is rendered.
   *
   * The same cursor an own session's feed uses: `before=<seq>`, which the proxy forwards to the
   * peer unchanged. No new cursor is invented -- `lastSeq` in the answer is for going forward, and
   * `before` is for going back.
   */
  /**
   * Ask for the older page when the reader reaches the top of the transcript.
   *
   * The own feed does the same at `< 160`, and for the same reason: the panel has its own scroll
   * now, so reaching the top is a gesture, not a position the page happens to be in. The button
   * stays for the keyboard and for a reader who would rather not scroll.
   */
  function onFeedScroll(): void {
    const element = listEl;
    if (!element) return;
    onScroll();
    if (element.scrollTop < 160 && hasOlder && !loadingOlder) void loadOlder();
  }

  async function loadOlder(): Promise<void> {
    const cursor = olderCursor(lines);
    if (cursor === null || loadingOlder) {
      hasOlder = false;
      return;
    }
    loadingOlder = true;
    try {
      const page = await companion.request<FederatedFeedPage>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) +
          '/sessions/' + encodeURIComponent(sessionId) +
          '/activity?before=' + cursor + '&limit=' + PAGE
      );
      const older = reduceFederatedPage(page);
      if (older.length === 0) {
        // Nothing older: stop asking rather than repeat a request that cannot produce data.
        hasOlder = false;
        return;
      }
      // Join, then merge deltas again: the boundary line of the older page and the first line of
      // what was rendered can be two halves of one sentence.
      //
      // Before prepending, the height and the position are recorded: content above the viewport
      // moves everything down, and leaving `scrollTop` alone would yank the transcript the reader
      // was reading. The scroll is re-anchored after the DOM has the new rows.
      const element = listEl;
      const before = element === null ? null : { top: element.scrollTop, height: element.scrollHeight };
      lines = mergeFederatedDeltas(mergeFederatedPages(older, lines));
      await tick();
      if (element !== null && before !== null) {
        element.scrollTop = before.top + Math.max(0, element.scrollHeight - before.height);
      }
      // The peer's own answer wins when it says; otherwise the oldest seq decides. Reading it by
      // equality, because an absent field means «did not say» and must not become a `false` that
      // stops the feed for good.
      hasOlder = page.hasMore === false ? false : olderCursor(lines) !== null;
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      const text = cause instanceof Error ? cause.message : String(cause);
      failure =
        status === 404 ? { kind: 'denied', text }
        : status === 503 ? { kind: 'no-endpoint', text }
        : status === 400 ? { kind: 'bad-request', text }
        : status === 502 ? { kind: 'unreachable', text }
        : { kind: 'other', text };
    } finally {
      loadingOlder = false;
    }
  }

  async function load(): Promise<void> {
    loading = true;
    failure = null;
    try {
      const page = await companion.request<FederatedFeedPage>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) +
          '/sessions/' + encodeURIComponent(sessionId) +
          '/activity?limit=' + PAGE
      );
      lastPage = page;
      if (typeof page.lastSeq === 'number') lastSeq = page.lastSeq;
      lines = mergeFederatedDeltas(reduceFederatedPage(page));
      // The first page tells us whether there is anything before it.
      hasOlder = olderCursor(lines) !== null;
    } catch (cause) {
      lastPage = null;
      lines = [];
      const status = cause instanceof ApiError ? cause.status : 0;
      const text = cause instanceof Error ? cause.message : String(cause);
      // The number decides which words, and the words decide whether there is anything to do:
      // a 503 names a missing endpoint, which the owner can fix; a 404 names nothing on purpose.
      failure =
        status === 404 ? { kind: 'denied', text }
        : status === 503 ? { kind: 'no-endpoint', text }
        : status === 400 ? { kind: 'bad-request', text }
        : status === 502 ? { kind: 'unreachable', text }
        : { kind: 'other', text };
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load();
  });

  /**
   * One sentence per class of failure, written out rather than built from the status.
   *
   * A built key (`'…error.' + kind`) is a key no scan can prove exists, and the catalog test that
   * catches a missing key cannot see it: `t()` would return the key itself and the screen would
   * show `sessions.federated.error.denied` to a person.
   */
  const FAILURE_KEY: Record<'denied' | 'no-endpoint' | 'unreachable' | 'bad-request' | 'other', string> = {
    denied: 'sessions.federated.error.denied',
    'no-endpoint': 'sessions.federated.error.no-endpoint',
    unreachable: 'sessions.federated.error.unreachable',
    'bad-request': 'sessions.federated.error.bad-request',
    other: 'sessions.federated.error.other'
  };

  function time(at: number | null): string {
    if (at === null) return '';
    try {
      return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  /** The level, as the row passed it: it decides whether a prompt can be sent, not what is read. */
  const writes = $derived(canWrite);

  $effect(() => {
    $langStore;
  });
</script>

<!-- The page keys are listened for on the window because the focus opens in the composer, and the
     decision below hands them back whenever they belong to the text or to a dialog. -->
<svelte:window onkeydown={onFeedKey} />

<section
  class="federated-feed"
  aria-labelledby={showHeading ? 'federated-feed-title' : undefined}
  aria-label={showHeading ? undefined : name}
>
  <!-- The band, and it is the whole of the mark inside this view: once the reader is here, the
       header is enough to say which machine this is, so the layout below stays identical to an own
       session's. Measured for this palette: `--accent-line` reaches 2.27:1 and `--surface-3` on
       `--surface` 1.19:1, so a tinted edge or a raised fill marks nothing -- the visible edge has
       to be solid `--accent`. -->
  <div class="node-band">
    <div class="band-top">
      <Icon name="link" size={16} />
      <span class="band-node">{peer}</span>
      <span class="badge level" class:write={writes}>{t(writes ? 'sessions.federated.band.write' : 'sessions.federated.band.read')}</span>
    </div>
    <p class="band-line">
      <strong>{t('sessions.federated.band.other-machine')}</strong>
      {t(writes ? 'sessions.federated.band.line.write' : 'sessions.federated.band.line.read', { peer })}
    </p>
  </div>

  <header class="feed-head">
    <div class="head-copy">
      {#if showHeading}
        <h2 id="federated-feed-title">{name}</h2>
      {/if}
      <p class="node-line">
        <code class="mono id-tail" title={sessionId}>{sessionId.slice(0, 8)}</code>
        {#if hasOlder}
          <button type="button" class="btn btn-ghost btn-sm" disabled={loadingOlder} onclick={() => void loadOlder()}>
            {loadingOlder ? t('federation.sessions.asking') : t('sessions.federated.older')}
          </button>
        {/if}
      </p>
    </div>
    <button type="button" class="btn btn-ghost btn-sm" disabled={loading} onclick={() => void load()}>
      {loading ? t('federation.sessions.asking') : t('federation.sessions.refresh')}
    </button>
  </header>

  {#if closed !== null}
    <div class="closed-note" role="status">
      <!-- Two facts, two sentences, and neither says «error»: a reader who sees «error» cannot
           tell whether what is above is real. This one says what happened and what is still true. -->
      <strong>{t(closed === 'revoked' ? 'sessions.federated.closed.revoked' : 'sessions.federated.closed.unreachable')}</strong>
      <p>{t('sessions.federated.closed.kept')}</p>
    </div>
  {/if}

  {#if failure !== null}
    <div class="blocked" role={failure.kind === 'no-endpoint' ? 'status' : 'alert'}>
      <!-- One phrase per class of answer, and the difference is whether the reader can act.
           `denied` is 404, which the peer made indistinguishable on purpose; naming a cause here
           would be inventing a distinction the server refused to make. -->
      <strong>{t(FAILURE_KEY[failure.kind])}</strong>
      <code class="mono backend">{failure.text}</code>
      {#if failure.kind === 'no-endpoint'}
        <p>{t('sessions.federated.error.no-endpoint.fix')}</p>
      {/if}
    </div>
  {:else if loading && lines.length === 0}
    <p class="subtle" role="status">{t('federation.sessions.asking')}</p>
  {:else if lines.length === 0}
    <p class="subtle" role="status">
      {t(emptyFeedReason(lastPage) === 'quiet' ? 'sessions.federated.empty.quiet' : 'sessions.federated.empty.unknown')}
    </p>
  {:else}
    {#if marks.length}
      <!-- The rail, same idea as the own feed: where in the log your own messages are, not how
           many of them there are. -->
      <div class="rail" aria-hidden="true">
        {#each marks as mark (mark.seq)}
          <span class="rail-mark" style="top: {mark.top}%; height: {mark.height}%"></span>
        {/each}
      </div>
    {/if}
    <div class="feed-area">
    <div class="list-wrap" bind:this={listEl} onscroll={onFeedScroll}>
    <ol class="feed-lines">
      {#each lines as line (line.seq)}
        <li
          class="feed-line"
          class:user={line.kind === 'user'}
          class:tool={line.kind === 'tool'}
          class:error={line.kind === 'error'}
          class:other={line.kind === 'other'}
          data-seq={line.seq}
        >
          <time class="mono" datetime={line.at === null ? undefined : new Date(line.at).toISOString()}>{time(line.at)}</time>
          <span class="glyph" aria-hidden="true">{line.kind === 'user' ? '$' : line.kind === 'tool' ? '→' : line.kind === 'error' ? '!' : '#'}</span>
          <span class="line-body">
            <strong class="line-title">{line.title}</strong>
            {#if line.kind === 'tool'}
              <!-- A tool line has no body here, and saying which one ran plus whether it failed is
                   all the contract carries. No chevron, no detail: there is nothing behind it. -->
              {#if line.failed}<span class="badge failed">{t('sessions.federated.tool.failed')}</span>{/if}
            {:else if line.body !== ''}
              <span class="line-text">{line.body}</span>
            {/if}
          </span>
        </li>
      {/each}
    </ol>
    </div>
    {#if !following}
      <button type="button" class="btn btn-sm jump" onclick={jumpToLatest}>{t('session.detail.jump')}</button>
    {/if}
    </div>
  {/if}

  {#if canWrite}
    <form
      class="composer"
      onsubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label class="sr-only" for="federated-prompt-{sessionId}">{t('sessions.federated.write.label', { peer })}</label>
      <textarea
        id="federated-prompt-{sessionId}"
        class="textarea mono"
        rows="2"
        bind:this={composerEl}
        bind:value={draft}
        placeholder={t('sessions.federated.write.placeholder')}
        disabled={sending}
      ></textarea>
      <div class="row">
        <button type="submit" class="btn btn-primary" disabled={sending || draft.trim() === ''}>
          {sending ? t('sessions.federated.write.sending') : t('sessions.federated.write.action')}
        </button>
        <!-- Beside Send because it acts on the same session, and only for a `write` peer: for a
             `read` peer the route answers 403, so offering it would promise what the door refuses. -->
        <button
          type="button"
          class="btn btn-ghost btn-sm stop-turn"
          disabled={stopping || sending}
          title={t('sessions.federated.stop.hint', { peer })}
          aria-label={t('sessions.federated.stop.hint', { peer })}
          onclick={() => void interrupt()}
        >{stopping ? t('sessions.federated.stop.sending') : t('sessions.federated.stop')}</button>
      </div>
      {#if sent}
        <!-- Said plainly: "sent" here means it reached the other machine's session, and the origin
             prefix on that line is written there, not here. -->
        <p class="hint" role="status">{t('sessions.federated.write.sent', { peer })}</p>
      {/if}
      {#if stopDelivered}
        <!-- "Delivered" is the whole claim. The peer pushes the abort into its queue and reports
             nothing back, so saying "stopped" would assert an effect nobody observed. -->
        <p class="hint" role="status">{t('sessions.federated.stop.delivered', { peer })}</p>
      {/if}
      {#if stopFailure !== null}
        <div class="blocked" role="alert">
          <strong>{t(stopFailure.kind === 'needs-write' ? 'sessions.federated.stop.needs-write' : stopFailure.kind === 'gone' ? 'sessions.federated.stop.gone' : 'sessions.federated.error.other')}</strong>
          <code class="mono backend">{stopFailure.text}</code>
        </div>
      {/if}
      {#if sendFailure !== null}
        <div class="blocked" role={sendFailure.kind === 'no-endpoint' ? 'status' : 'alert'}>
          <strong>{t(FAILURE_KEY[sendFailure.kind])}</strong>
          <code class="mono backend">{sendFailure.text}</code>
        </div>
      {/if}
    </form>
  {/if}
</section>

<style>
  .federated-feed {
    /* A column, and the transcript is its only scroller. The band, the head and the composer are
       `flex: none`, so they stay put while the reader walks the feed -- the composer travelling
       with the content was the missing subpanel. */
    display: flex;
    flex-direction: column;
    gap: calc(10px * var(--dens));
    min-height: 0;
    overflow: hidden;
    padding: calc(12px * var(--dens));
    /* The same well an own session's feed sits in (`--code-bg`), so the transcript reads like a
       transcript. The panel's identity comes from the band, never from the fill. */
    background: var(--code-bg);
    /* Dashed as a second cue, quiet enough not to compete with the band: the owner asked for a
       difference on the whole session's edge, and dashes say "not quite one of yours" without
       borrowing the accent a second time. */
    border: 1px dashed var(--border-strong);
    border-radius: var(--clay-radius);
  }

  /* The band: a solid accent edge on the left, because nothing softer is visible in this palette,
     and a surface one step up so the block reads before the feed does. */
  .node-band {
    flex: none;
    display: grid;
    gap: calc(6px * var(--dens));
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border: 1px solid var(--border-strong);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius-md);
    background: var(--surface-3);
  }

  .band-top {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    flex-wrap: wrap;
  }

  .band-top > :global(svg) {
    flex: none;
    color: var(--accent-text);
  }

  .band-node {
    font-family: var(--mono);
    font-size: 0.95rem;
    font-weight: 700;
    color: var(--text);
    letter-spacing: -0.01em;
  }

  .band-top .badge {
    margin-left: auto;
  }

  .band-line {
    margin: 0;
    font-size: 0.79rem;
    color: var(--text-2);
  }

  .band-line strong {
    color: var(--text);
    font-weight: 650;
  }

  .feed-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: calc(10px * var(--dens));
    flex-wrap: wrap;
  }

  .head-copy h2 {
    margin: 0;
    font-size: 1rem;
  }

  .node-line {
    display: flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    flex-wrap: wrap;
    margin: calc(4px * var(--dens)) 0 0;
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .id-tail {
    font-size: 0.75rem;
  }

  .closed-note {
    flex: none;
    padding: calc(8px * var(--dens)) calc(10px * var(--dens));
    border: 1px solid var(--border-strong);
    border-left: 3px solid var(--warning);
    border-radius: var(--radius-md);
    background: var(--surface-3);
  }

  .closed-note strong {
    display: block;
    font-size: 0.84rem;
    color: var(--text);
  }

  .closed-note p {
    margin: calc(4px * var(--dens)) 0 0;
    font-size: 0.79rem;
    color: var(--text-2);
  }

  .feed-area {
    /* Holds the scroller and the floating jump button; the button is positioned against this box,
       so it stays over the transcript instead of taking a row of its own. */
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .jump {
    position: absolute;
    left: 50%;
    bottom: calc(10px * var(--dens));
    transform: translateX(-50%);
    width: max-content;
    max-width: calc(100% - 2 * calc(10px * var(--dens)));
    z-index: 2;
    box-shadow: var(--clay-raised);
  }

  .list-wrap {
    /* The scroller. `min-height: 0` is what lets it shrink inside the column instead of pushing
       the composer off the bottom. */
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  .rail {
    position: absolute;
    top: 0;
    right: 2px;
    bottom: 0;
    width: 3px;
    pointer-events: none;
  }

  .rail-mark {
    position: absolute;
    left: 0;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
    opacity: 0.55;
  }

  .feed-lines {
    /* No scroll of its own: the wrapper is the scroller, and two nested scrollers make a wheel
       gesture ambiguous. */
    display: grid;
    gap: calc(6px * var(--dens));
    margin: 0;
    padding: 0;
    list-style: none;
    font-family: var(--mono);
    font-size: 0.84rem;
  }

  .feed-line {
    display: grid;
    grid-template-columns: auto 1.2ch minmax(0, 1fr);
    gap: calc(8px * var(--dens));
    align-items: baseline;
  }

  .feed-line time {
    font-size: 0.75rem;
    color: var(--text-2);
  }

  .feed-line.other {
    opacity: 0.75;
  }

  .line-title {
    font-weight: 600;
  }

  .line-text {
    display: block;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .composer {
    flex: none;
    display: grid;
    gap: calc(8px * var(--dens));
    margin-top: calc(6px * var(--dens));
  }

  .composer .textarea {
    width: 100%;
    resize: vertical;
  }

  .badge.failed {
    margin-left: calc(6px * var(--dens));
    border: 1px solid var(--border-1);
    border-radius: 6px;
    padding: 0 calc(6px * var(--dens));
    font-size: 0.75rem;
  }
</style>

<script lang="ts">
  import { onMount } from 'svelte';
  import PageHero from '#lib/PageHero.svelte';
  import Icon from '#lib/Icon.svelte';
  import FederationPanel from '#lib/FederationPanel.svelte';
  import FederationPeerForm from '#lib/FederationPeerForm.svelte';
  import clayIcon from '../../assets/clay/chat-bubble.webp';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { relativeTime } from '#lib/format.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import {
    isNeverMeasured,
    measuredAtMs,
    peersIn,
    stateLabelKey,
    summarise,
    type GroupId,
    type Peer
  } from '#lib/federation-peers.ts';

  // The five filters come from `GROUP_ORDER`, but their words live in the catalog. This
  // record is the one place that maps a filter id to its key, so a new group cannot be
  // shown without naming it (spec S11: every label goes through `t()`).
  const COUNTER_LABELS: Record<GroupId, string> = {
    all: 'federation.counter.all',
    action: 'federation.counter.action',
    ready: 'federation.counter.ready',
    unanswered: 'federation.counter.unanswered',
    unmeasured: 'federation.counter.unmeasured'
  };

  let peers = $state<Peer[]>([]);
  let loading = $state(true);
  let error = $state('');
  // When the console read the registry. This is deliberately NOT a measurement time:
  // spec S13 only accepts freshness from the backend's `measured_at`, so this stamp is
  // labelled as "the list loaded", never as "measured".
  let loadedAt = $state<number | null>(null);
  let active = $state<GroupId>('all');

  // The federation settings panel lives on this tab, not in general settings (spec S16):
  // the remedy for a `blocked` or `unpaired` peer is "have them add you", and for that this
  // machine's own identity has to be one press away from the peer that needs it.
  let panelOpen = $state(false);

  // The enrolment form. Same convention as the settings panel: this page owns the open
  // flag, the form owns its own dialog, and the trigger gets focus back when it closes.
  let formOpen = $state(false);

  // One entry per peer being measured right now, keyed by fingerprint. Per row and not a
  // single flag: measuring one peer must leave every other row usable, since each
  // measurement is its own request and its own outcome (spec S12).
  let measuring = $state<Record<string, boolean>>({});

  // The same shape for the other per-row request: a removal in flight disables that row and
  // no other, exactly like measuring.
  let removing = $state<Record<string, boolean>>({});

  // Rows asking "really remove this one?". Removal is destructive and irreversible -- the
  // peer can only come back by being registered again -- so it is confirmed, and the
  // confirmation names the peer by label instead of asking about "this row" (spec S28).
  let confirming = $state<Record<string, boolean>>({});

  // The backend's refusal for one row, keyed the same way. Kept apart from the page-level
  // `error` above on purpose: a refused request says nothing about the list, which is
  // still loaded and still useful. `action` says which request was refused, because the
  // same row can carry a refusal about measuring or about removing and the reader has to
  // know which one the sentence answers.
  let refusals = $state<
    Record<string, { status: number; message: string; action: 'measure' | 'remove' }>
  >({});

  // All the grouping rules live in `federation-peers.ts` and are covered by its tests.
  // The page reads them; it never re-derives a group or a state word on its own.
  const summary = $derived(summarise(peers));
  const visible = $derived(peersIn(peers, active));
  const activeLabel = $derived(t(COUNTER_LABELS[active]));

  async function load() {
    loading = true;
    error = '';
    try {
      // Cached registry only: the backend does not probe the network on this route, so
      // opening the screen cannot stall on an unreachable peer.
      peers = (await companion.request<{ peers: Peer[] }>('/api/federation/peers')).peers;
      loadedAt = Date.now();
      // Per-row state belongs to the rows that were just replaced: a 404 kept across a
      // reload would point at a peer the registry has already dropped.
      measuring = {};
      removing = {};
      confirming = {};
      refusals = {};
    } catch (cause) {
      error = errorMessage(cause);
      throw cause;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load().catch(() => {});
  });

  /** True while this row's measurement request is in flight; every other row stays usable. */
  function isMeasuring(fingerprint: string): boolean {
    return measuring[fingerprint] === true;
  }

  /** True while this row's removal request is in flight; every other row stays usable. */
  function isRemoving(fingerprint: string): boolean {
    return removing[fingerprint] === true;
  }

  /** True while this row is asking for confirmation before deleting anything. */
  function isConfirming(fingerprint: string): boolean {
    return confirming[fingerprint] === true;
  }

  /** This row's refusal, or `null` when its last request was not refused. */
  function refusalOf(
    fingerprint: string
  ): { status: number; message: string; action: 'measure' | 'remove' } | null {
    return refusals[fingerprint] ?? null;
  }

  /**
   * The backend's own error text out of the body the console client hands back.
   *
   * `POST /api/federation/peers/{fp}/measure` answers a refusal as `{ "error": "…" }`, and
   * the client surfaces that body as `ApiError.message`. The reader needs the sentence, not
   * the JSON envelope around it, so the envelope is unwrapped when it parses and anything
   * else (a transport failure, a proxy page, an empty body) is shown exactly as it arrived.
   * Nothing here substitutes a generic sentence for what the daemon said (spec S12).
   */
  function backendText(message: string): string {
    try {
      const body = JSON.parse(message) as { error?: unknown } | null;
      const text = body?.error;
      if (typeof text === 'string' && text.trim() !== '') return text;
    } catch { /* not JSON: the text is all the daemon gave, so it is what is shown */ }
    return message;
  }

  /**
   * Measure one peer and put the answer back into the row it belongs to.
   *
   * The route answers with that one peer object, in the same shape as an element of
   * `peers[]`, so a success replaces the row wholesale and the measured state, level,
   * `hint`, `reason`, `measured_at` and both fingerprints move together -- no field is
   * patched here, so this page cannot disagree with what the backend stored. The summary
   * counters and the active filter are `$derived` from `peers`, so they follow this
   * assignment on their own instead of needing to be told.
   */
  async function measure(peer: Peer) {
    const fingerprint = peer.fingerprint;
    if (isMeasuring(fingerprint)) return;
    measuring[fingerprint] = true;
    delete refusals[fingerprint];
    try {
      const measured = await companion.request<Peer>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) + '/measure',
        { method: 'POST' }
      );
      peers = peers.map((current) => (current.fingerprint === fingerprint ? measured : current));
    } catch (cause) {
      // A refusal keeps the peer exactly as it was: the row still describes the last thing
      // the backend told us about it, and the refusal is added beside it, per row.
      refusals[fingerprint] = {
        status: cause instanceof ApiError ? cause.status : 0,
        message: backendText(errorMessage(cause)),
        action: 'measure'
      };
    } finally {
      delete measuring[fingerprint];
    }
  }

  /**
   * A peer the form just registered.
   *
   * The 201 body is the peer in the same shape as one row of the list, so it is appended
   * instead of re-reading the registry: the counters and the active filter are `$derived`
   * from `peers`, so both follow this one assignment on their own (spec S28). Nothing else
   * has to be told the list changed.
   */
  function addPeer(peer: Peer) {
    peers = [...peers, peer];
  }

  /** Ask before deleting anything: the confirmation names the peer (spec S28). */
  function askRemoval(peer: Peer) {
    confirming[peer.fingerprint] = true;
  }

  /** Dismiss the confirmation. Nothing was sent, so nothing about the peer changed. */
  function cancelRemoval(fingerprint: string) {
    delete confirming[fingerprint];
  }

  /**
   * Remove one peer, after the confirmation that named it.
   *
   * A 204 means the registry no longer has it, so the row is dropped from `peers` and the
   * counters and filter follow from the list (spec S28). A refusal is added beside the row
   * and never replaces it: a 404 says the registry does not have this peer at all, which is
   * not something a retry can fix, so that notice offers the reload that will drop the row.
   */
  async function remove(peer: Peer) {
    const fingerprint = peer.fingerprint;
    if (isRemoving(fingerprint)) return;
    removing[fingerprint] = true;
    delete refusals[fingerprint];
    try {
      await companion.request<void>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint),
        { method: 'DELETE' }
      );
      peers = peers.filter((current) => current.fingerprint !== fingerprint);
    } catch (cause) {
      refusals[fingerprint] = {
        status: cause instanceof ApiError ? cause.status : 0,
        message: backendText(errorMessage(cause)),
        action: 'remove'
      };
    } finally {
      // The confirmation goes when the answer arrives, whichever answer it is: it asked a
      // question that has now been answered, and after a 204 the row it named is gone.
      delete removing[fingerprint];
      delete confirming[fingerprint];
    }
  }

  // The level is the only field this page colours, and it says how much a peer may do,
  // not how healthy it is. An unrecognised code is shown raw instead of renamed into a
  // level this console does not know.
  function levelText(level: string | null): string {
    if (level === null) return t('federation.level.none');
    if (level === 'read') return t('federation.level.read');
    if (level === 'write') return t('federation.level.write');
    return level;
  }

  $effect(() => { $langStore; });
</script>

<svelte:head><title>{t('federation.title')} · Gentle Companion</title></svelte:head>

<div class="page">
  <PageHero icon={clayIcon} eyebrow={t('federation.eyebrow')} title={t('federation.title')} subtitle={t('federation.subtitle')}>
    <div class="hero-actions">
      <button
        class="btn-bento peer-add"
        type="button"
        aria-haspopup="dialog"
        onclick={() => (formOpen = true)}
      ><Icon name="plus" />{t('federation.peer.add')}</button>
      <button
        class="btn-bento primary settings-trigger"
        type="button"
        aria-haspopup="dialog"
        onclick={() => (panelOpen = true)}
      ><Icon name="settings" />{t('federation.panel.open')}</button>
    </div>
  </PageHero>

  <!-- Mounted by this page and nowhere else: the panel is part of the Federation tab. It
       opens its own modal dialog and returns focus to the button above when it closes. -->
  <FederationPanel bind:open={panelOpen} />

  <!-- Same rule for the enrolment form: its dialog is modal, Escape closes it, and focus
       comes back to the "Add peer" button that opened it. On 201 the page only has to
       append the peer it returns. -->
  <FederationPeerForm bind:open={formOpen} onadded={addPeer} />

  {#if error}
    <div class="card empty" role="alert">
      <span class="empty-icon"><Icon name="alert" /></span>
      <h2>{t('federation.error.title')}</h2>
      <p>{t('federation.error.body')}</p>
      <!-- The daemon's own message, untranslated: it is technical data the reader may
           need to search for, like `hint` and `reason` below (spec S8). -->
      <code class="error-detail mono">{error}</code>
      <button class="btn btn-primary" onclick={() => void load().catch(() => {})}>{t('federation.retry')}</button>
    </div>
  {:else if loading}
    <div class="card empty" role="status">
      <p>{t('federation.loading')}</p>
    </div>
  {:else}
    <!-- The summary is a menu made of numbers, not a search bar: each counter filters
         the list under it, and every counter is always rendered (spec S2). -->
    <section class="card summary" aria-labelledby="federation-summary">
      <h2 id="federation-summary">{t('federation.summary.title')}</h2>
      <div class="counters" role="group" aria-label={t('federation.summary.aria')}>
        {#each summary.groups as group (group.id)}
          <div class="counter-item">
            <button
              class="counter"
              class:active={active === group.id}
              aria-pressed={active === group.id}
              aria-label={t('federation.counter.aria', {
                label: t(COUNTER_LABELS[group.id]),
                count: group.count,
                total: summary.total
              })}
              onclick={() => (active = group.id)}
            >
              <!-- A zero is a result and is rendered like any other number: it says
                   "checked, and there are none". Hiding it would say the opposite --
                   that this concept does not exist (spec S2). -->
              <span class="counter-value" class:zero={group.count === 0}>{group.count}</span>
              <span class="counter-label">{t(COUNTER_LABELS[group.id])}</span>
            </button>
            {#if group.id === 'action'}
              <!-- The filter groups these peers, but the difference must survive the
                   grouping: `blocked` and `unpaired` wait on their owner, while an
                   `identity-mismatch` needs the reader to investigate (spec S3). -->
              <p class="breakdown">
                <span>{t('federation.action.owner', { count: summary.action.waitingOnOwner })}</span>
                <span>{t('federation.action.investigate', { count: summary.action.needsInvestigation })}</span>
              </p>
            {/if}
          </div>
        {/each}
      </div>
      <p class="showing subtle">{t('federation.showing', { shown: visible.length, total: summary.total, filter: activeLabel })}</p>
    </section>

    <section class="card list-card" aria-labelledby="federation-peers">
      <div class="card-head">
        <h2 id="federation-peers">{t('federation.list.title')}</h2>
      </div>

      {#if visible.length === 0}
        <!-- Empty because of a filter, not because there is nothing to show: the
             counters above stay visible on purpose, since they are the proof the list
             loaded (spec S4). -->
        <div class="empty">
          <span class="empty-icon"><Icon name={summary.total === 0 ? 'link' : 'search'} /></span>
          {#if summary.total === 0}
            <h3>{t('federation.empty.none.title')}</h3>
            <p>{t('federation.empty.none.body')}</p>
          {:else}
            <h3>{t('federation.empty.title', { filter: activeLabel })}</h3>
            <p>{t('federation.empty.body')}</p>
            <button class="btn" onclick={() => (active = 'all')}>{t('federation.empty.showAll')}</button>
          {/if}
          {#if loadedAt !== null}
            <p class="subtle loaded">{t('federation.loaded', { when: relativeTime(loadedAt) })}</p>
          {/if}
        </div>
      {:else}
        <ul class="peers" aria-label={t('federation.list.aria')}>
          {#each visible as peer (peer.fingerprint)}
            {@const stateKey = stateLabelKey(peer)}
            {@const measured = measuredAtMs(peer)}
            {@const pending = isMeasuring(peer.fingerprint)}
            {@const removalPending = isRemoving(peer.fingerprint)}
            {@const confirmingRemoval = isConfirming(peer.fingerprint)}
            {@const refusal = refusalOf(peer.fingerprint)}
            <li class="peer">
              <div class="peer-head">
                <h3 class="peer-label">{peer.label}</h3>
                <!-- State is a word plus its raw code. Never a colour: a coloured row
                     would claim a health verdict this console did not measure, and colour
                     is reserved for the level (spec S5). -->
                <p class="state">
                  {#if isNeverMeasured(peer)}
                    <!-- `state: null` is "never measured", not `unknown`: rendering it
                         as unknown would report a measurement nobody took (spec S10). -->
                    <span class="state-word">{t('federation.neverMeasured')}</span>
                  {:else if stateKey !== null}
                    <span class="state-word">{t(stateKey)}</span>
                    <code class="chip mono">{peer.state}</code>
                  {:else}
                    <!-- A seventh code this console does not know. It keeps its raw code
                         and says so; inventing a label would hide a contract change (spec S9). -->
                    <code class="chip mono">{peer.state}</code>
                    <span class="state-word">{t('federation.state.unrecognised', { code: peer.state })}</span>
                  {/if}
                </p>
                <!-- A fact about the record, not a verdict on the peer: whether the tunnel
                     is a route at all. Plain text in the same subtle/mono convention as the
                     rest of the row -- no colour and no icon, because colour here belongs to
                     the level and an icon would read as health (spec S5). It sits beside the
                     state instead of inside it: a peer can be unmeasured AND have an address,
                     or have neither, and one word cannot answer both questions. -->
                <p class="route subtle">
                  {#if peer.tunnel_route}
                    {t('federation.route.tunnel')}
                  {:else}
                    {t('federation.route.direct')}
                  {/if}
                </p>
                <p class="level">
                  <span class="level-label subtle" title={t('federation.level.inverse')}>{t('federation.level')}</span>
                  {#if peer.level === null}
                    <span class="level-none">{t('federation.level.none')}</span>
                  {:else}
                    <span class="badge level" class:write={peer.level === 'write'}>{levelText(peer.level)}</span>
                  {/if}
                </p>
              </div>

              <!-- Every row carries the same controls, not only the broken-looking ones:
                   a `ready` peer goes stale, a `blocked` one is worth re-checking after
                   the other side changes something, and a peer that is no longer wanted
                   has to be removable from here rather than by editing the data
                   directory (spec S28). One place, everywhere, so nobody has to guess
                   where an action lives. -->
              <div class="peer-actions">
                <button
                  class="btn measure"
                  disabled={pending || removalPending}
                  aria-busy={pending}
                  onclick={() => void measure(peer)}
                >
                  <!-- The label is the announcement: it changes to "Measuring…" while this
                       row's request is in flight, so no live region has to re-read the
                       whole list for one row's news. -->
                  {pending ? t('federation.measure.pending') : t('federation.measure')}
                </button>
                <!-- Destructive action, deliberately NOT coloured like a state: this page
                     reserves colour for the level (spec S5), and a peer that can be
                     removed is not a peer in trouble. The colour arrives only on the
                     button that actually deletes. -->
                <button
                  class="btn remove"
                  disabled={pending || removalPending}
                  onclick={() => askRemoval(peer)}
                ><Icon name="trash" size={14} />{t('federation.remove')}</button>
              </div>

              {#if confirmingRemoval}
                <!-- The confirmation names the peer by label. Native `confirm()` is not used:
                     it cannot be styled, cannot be translated, and blocks the whole tab.
                     It appears BELOW the row's actions instead of replacing them, so the
                     button that has focus is never removed from the page under the
                     keyboard. -->
                <div
                  class="confirm"
                  role="group"
                  aria-label={t('federation.remove.confirm.aria', { label: peer.label })}
                >
                  <span class="confirm-word">{t('federation.remove.confirm', { label: peer.label })}</span>
                  <button
                    class="btn btn-danger solid remove-confirm"
                    disabled={removalPending}
                    aria-busy={removalPending}
                    onclick={() => void remove(peer)}
                  >{removalPending ? t('federation.remove.pending') : t('federation.remove.confirm.yes')}</button>
                  <button
                    class="btn"
                    disabled={removalPending}
                    onclick={() => cancelRemoval(peer.fingerprint)}
                  >{t('federation.remove.cancel')}</button>
                </div>
              {/if}

              {#if refusal !== null}
                <!-- The backend's sentence, verbatim and scoped to this row: translated or
                     paraphrased it would drift from the text in the daemon's logs (spec
                     S8), and a generic "something went wrong" would throw away the one
                     thing the reader can act on. The word before it says WHICH request was
                     refused and how to read the sentence; it never restates it. -->
                <div class="note refusal" role="alert">
                  {#if refusal.action === 'remove'}
                    {#if refusal.status === 404}
                      <span class="refusal-word">{t('federation.remove.missing')}</span>
                    {:else if refusal.status === 400}
                      <span class="refusal-word">{t('federation.remove.invalid')}</span>
                    {:else}
                      <span class="refusal-word">{t('federation.remove.refused')}</span>
                    {/if}
                  {:else if refusal.status === 400}
                    <span class="refusal-word">{t('federation.measure.invalid')}</span>
                  {:else if refusal.status === 404}
                    <!-- 404 is not a malformed row: the registry does not have this peer,
                         so the next load of the list will drop it. Saying so here keeps
                         the reader from hunting a stale row that cannot be fixed by
                         retrying. -->
                    <span class="refusal-word">{t('federation.measure.missing')}</span>
                  {/if}
                  <code class="mono">{refusal.message}</code>
                  {#if refusal.action === 'remove' && refusal.status === 404}
                    <!-- The row the daemon says it does not have is still on screen, because
                         the sentence has to be shown somewhere. Reloading is the one action
                         that makes the list agree with the registry again. -->
                    <button class="btn btn-sm" onclick={() => void load().catch(() => {})}>{t('federation.remove.missing.reload')}</button>
                  {/if}
                </div>
              {/if}

              <dl class="fingerprints">
                <div class="fingerprint">
                  <dt class="subtle">{t('federation.fingerprint.expected')}</dt>
                  <dd><code class="mono">{peer.fingerprint}</code></dd>
                </div>
                {#if peer.state === 'identity-mismatch'}
                  <!-- Both fingerprints, in full and side by side: comparing them by eye
                       is the whole job of an identity mismatch, and a truncated key
                       cannot be compared (spec S6). -->
                  <div class="fingerprint answered">
                    <dt class="subtle">{t('federation.fingerprint.seen')}</dt>
                    <dd>
                      {#if peer.seen_fingerprint !== null}
                        <code class="mono">{peer.seen_fingerprint}</code>
                      {:else}
                        <span class="subtle">{t('federation.fingerprint.seen.none')}</span>
                      {/if}
                    </dd>
                  </div>
                {/if}
              </dl>

              {#if isNeverMeasured(peer)}
                <p class="never-measured subtle">{t('federation.neverMeasured.body')}</p>
              {/if}

              {#if peer.hint !== null}
                <!-- Rendered exactly as it arrived, in English: it is the daemon's own
                     sentence about a transport or protocol problem. Translating it would
                     detach the reader from the text they can search in the logs (spec S8). -->
                <p class="note hint mono">{peer.hint}</p>
              {/if}

              {#if peer.reason !== null}
                <!-- Same rule as `hint`, and shown even when the peer is ready: a ready
                     peer can still carry a reason, and hiding it would be the UI editing
                     what the backend reported (spec S8). -->
                <p class="note reason mono">{peer.reason}</p>
              {/if}

              {#if measured !== null}
                <!-- Freshness comes from `measured_at` only. `last_seen` says when the
                     peer was last heard from, which is a different fact: using it here
                     would claim a measurement time the backend never recorded (spec S13). -->
                <p class="measured subtle">{t('federation.measured', { when: relativeTime(measured) })}</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</div>

<style>
  /* The header's controls, so they have to be reachable with a thumb and impossible to lose
     with the keyboard. 52px comes from .btn-bento, the focus ring is explicit because the
     hero's background is not the page background. */
  .settings-trigger:focus-visible,
  .peer-add:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 3px;
  }

  .summary {
    display: grid;
    gap: 14px;
    padding: 20px;
  }

  .summary h2 {
    font-size: 0.95rem;
  }

  .counters {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  .counter-item {
    flex: 1 1 150px;
    min-width: 0;
    display: grid;
    align-content: start;
    gap: 8px;
  }

  .counter {
    display: grid;
    gap: 2px;
    justify-items: start;
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
    color: var(--text-2);
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-shadow: var(--clay-soft);
    transition: background-color 160ms var(--ease), color 160ms var(--ease),
      border-color 160ms var(--ease), box-shadow 160ms var(--ease);
  }

  .counter:hover {
    color: var(--text);
    border-color: var(--border-strong);
  }

  .counter.active {
    border-color: var(--accent-line);
    background: var(--accent-soft);
    color: var(--accent-text);
    box-shadow: var(--clay-pressed);
  }

  /* The counter is the filter control, so its focus ring must never be lost. */
  .counter:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  .counter-value {
    font-size: 1.6rem;
    font-weight: 800;
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }

  /* A zero is still a result and is still rendered; it is only muted so the eye
     finds the non-zero counters first. It stays at --text-2 rather than --text-3
     because the numeral is the information: --text-3 is 2.9:1 on --surface, and a
     zero nobody can read is a zero that looks hidden. */
  .counter-value.zero {
    color: var(--text-2);
  }

  .counter.active .counter-value {
    color: var(--accent-text);
  }

  .counter-label {
    font-size: 0.82rem;
    font-weight: 600;
  }

  .breakdown {
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0 2px;
    font-size: 0.76rem;
    color: var(--text-2);
  }

  .showing {
    font-size: 0.82rem;
  }

  .list-card {
    overflow: hidden;
  }

  .peers {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .peer {
    display: grid;
    gap: 10px;
    padding: 16px 20px;
    border-top: 1px solid var(--border);
  }

  .peer:first-child {
    border-top: 0;
  }

  .peer-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .peer-label {
    margin: 0;
    font-size: 0.98rem;
  }

  .state {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    flex-wrap: wrap;
  }

  .state-word {
    font-weight: 600;
  }

  /* The tunnel fact is a remark about the record, so it borrows the muted text size the
     rest of the row's small print uses. It is deliberately NOT part of `.state`: folding it
     in would make one word answer both "did anyone measure?" and "is there a tunnel?". */
  .route {
    margin: 0;
    font-size: 0.78rem;
  }

  .level {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 0 auto;
    font-size: 0.82rem;
  }

  .level-label {
    font-size: 0.78rem;
  }

  /* The one colour with a job on this page: `write` may change the other side,
     `read` may not. It is not a health signal, so nothing else is coloured, and it
     uses the accent the approved artboard uses rather than a caution amber: amber
     reads as "this peer is in trouble", which is the state word's job, not the
     level's. */
  .badge.level.write {
    color: var(--accent-text);
    background: var(--accent-soft);
    border-color: var(--accent-line);
  }

  .level-none {
    color: var(--text-2);
  }

  .peer-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  /* Both row actions are real buttons with a 44px hit area: they have to be pressable on a
     phone with a thumb, and measuring and removing are the two things a row offers. */
  .measure,
  .remove {
    min-height: 44px;
    min-width: 44px;
    padding: 0 16px;
  }

  .measure:focus-visible,
  .remove:focus-visible,
  .remove-confirm:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  /* Busy, not inert for the rest of the page: the cursor says the wait belongs to this
     request while the button stays disabled for the duration. */
  .measure[aria-busy='true'],
  .remove-confirm[aria-busy='true'] {
    cursor: progress;
  }

  /* The confirmation is inline, in the row it deletes, so the peer it names and the peer
     whose data goes away are visibly the same row. */
  .confirm {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }

  .confirm-word {
    font-size: 0.82rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  /* The header's two controls are one group, so they stay together instead of being spread
     to opposite ends of the hero. */
  .hero-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  /* A refusal is added beside the row and never replaces it. It keeps the note shape so
     it reads as backend text, and it is not coloured: colour on this page is the level's
     job, never a verdict on a peer (spec S5). */
  .refusal {
    display: grid;
    gap: 2px;
    border-left-color: var(--border-strong);
  }

  .refusal-word {
    font-weight: 600;
  }

  .fingerprints {
    display: grid;
    gap: 6px;
    margin: 0;
  }

  .fingerprint {
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr);
    align-items: baseline;
    gap: 10px;
  }

  .fingerprint dt {
    font-size: 0.76rem;
  }

  .fingerprint dd {
    margin: 0;
    min-width: 0;
  }

  /* Both fingerprints are shown in full and wrap instead of truncating: a shortened
     key cannot be compared by eye (spec S6). */
  .fingerprint code {
    font-size: 0.76rem;
    overflow-wrap: anywhere;
    user-select: all;
  }

  /* The fingerprint that answered is the surprising one, so it is the one marked:
     the expected one is the baseline the reader arrived with. */
  .fingerprint.answered dd code {
    display: inline-block;
    padding: 2px 6px;
    border-left: 2px solid var(--accent);
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  /* Backend sentences, in English on purpose, so they read as data attached to the
     row and not as something this console is saying. */
  .note {
    margin: 0;
    padding-left: 10px;
    border-left: 2px solid var(--border-strong);
    color: var(--text-2);
    font-size: 0.76rem;
    overflow-wrap: anywhere;
  }

  .reason {
    border-left-color: var(--border);
  }

  .never-measured {
    margin: 0;
    max-width: 70ch;
    font-size: 0.85rem;
  }

  .measured,
  .loaded {
    margin: 0;
    font-size: 0.78rem;
  }

  .empty h3 {
    margin: 0;
    color: var(--text);
    font-size: 1rem;
  }

  .error-detail {
    display: block;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    color: var(--text-2);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }

  @media (max-width: 760px) {
    .summary {
      padding: 16px;
    }

    .counter-item {
      flex: 1 1 calc(50% - 10px);
    }

    .peer {
      padding: 14px 16px;
    }

    .fingerprint {
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
    }

    .level {
      margin-left: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .counter {
      transition: none;
    }
  }
</style>

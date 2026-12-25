<script lang="ts">
  import { onMount } from 'svelte';
  import PageHero from '#lib/PageHero.svelte';
  import Icon from '#lib/Icon.svelte';
  import FederationPanel from '#lib/FederationPanel.svelte';
  import FederationPeerForm from '#lib/FederationPeerForm.svelte';
  import FederationInvite from '#lib/FederationInvite.svelte';
  import FederationAuthorize from '#lib/FederationAuthorize.svelte';
  import { classifyRegistryFailure, type RegistryOutcome } from '#lib/federation-invite.ts';
  import FederatedSessions from '#lib/FederatedSessions.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { relativeTime } from '#lib/format.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import {
    canAcceptKey,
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
  /** The invitation sheet. Issuing and accepting are one dialog, two halves (spec S2). */
  let inviteOpen = $state(false);
  /**
   * The authorization code sheet.
   *
   * Offered from the ADMIN console, not the remote one: the admin issues the code here and the
   * person types it on the other device. A remote console is the one that has to enter one, and
   * that input belongs to the write it authorizes, not to a screen of its own.
   */
  let authorizeOpen = $state(false);
  /**
   * Whether the registry was actually read. Only `'ok'` may render an empty list.
   *
   * A remote console without a device token gets HTML with a 200 from `/api/federation/peers`,
   * so failure and emptiness arrive looking identical. This keeps them apart on screen.
   */
  let registryOutcome = $state<RegistryOutcome>('ok');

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

  /**
   * Where the operator types the code that authorizes a removal, per row.
   *
   * Keyed by fingerprint like every other per-row state on this page, because two confirmations can
   * be open at once and a single box would carry one row's code into the other's request. It is
   * only ever read on the remote console: the daemon asks a paired device for a code on this write
   * and never asks the operator's own machine.
   */
  let removalCodes = $state<Record<string, string>>({});

  // The backend's refusal for one row, keyed the same way. Kept apart from the page-level
  // `error` above on purpose: a refused request says nothing about the list, which is
  // still loaded and still useful. `action` says which request was refused, because the
  // same row can carry a refusal about measuring or about removing and the reader has to
  // know which one the sentence answers.
  let refusals = $state<
    Record<string, { status: number; message: string; action: 'measure' | 'remove' | 'level' }>
  >({});

  // All the grouping rules live in `federation-peers.ts` and are covered by its tests.
  // The page reads them; it never re-derives a group or a state word on its own.
  const summary = $derived(summarise(peers));
  const visible = $derived(peersIn(peers, active));
  const activeLabel = $derived(t(COUNTER_LABELS[active]));

  // The third request a row can make, in the same per-row shape as `measuring` and
  // `removing`: keyed by fingerprint, so a rotation in flight marks its own row and every
  // other row stays usable (spec S4).
  let accepting = $state<Record<string, boolean>>({});

  // The row whose confirmation is open, or `null`. One dialog serves whichever row asked:
  // the confirmation names ONE peer, and two of them on screen would be two identities to
  // compare by eye. The peer is held as the snapshot the operator pressed, so the dialog
  // keeps naming what the row showed when the question was asked (spec S5).
  let acceptPeer = $state<Peer | null>(null);
  /** The pasted signing key. Secret in practice, so it is cleared whenever the dialog closes. */
  let acceptSigningKey = $state('');
  /** The daemon's refusal, exactly as it arrived. Never reworded (spec S5). */
  let acceptRefusal = $state<{ status: number; message: string } | null>(null);
  /**
   * True when the refusal named `signingKey` -- a 422 does -- so the input it points at is
   * marked. Only the pointer is taken from the sentence: the sentence keeps its two
   * fingerprints, which are the part the reader needs.
   */
  let acceptKeyInvalid = $state(false);
  /** The `<dialog>` and the heading focus lands on, same conventions as the peer form. */
  let acceptDialog = $state<HTMLDialogElement | null>(null);
  let acceptHeading = $state<HTMLHeadingElement | null>(null);
  /** Element focused before the dialog opened; focus returns there when it closes. */
  let acceptReturnTo: HTMLElement | null = null;

  async function load() {
    loading = true;
    error = '';
    try {
      // Cached registry only: the backend does not probe the network on this route, so
      // opening the screen cannot stall on an unreachable peer.
      //
      // A remote console without a device token gets HTML with a 200 from this route, and an
      // empty list would be indistinguishable from a registry that answered. So the outcome is
      // classified before anything is rendered: `registryOutcome !== 'ok'` keeps the rows empty
      // on purpose and shows why, instead of showing "no peers" about a question never asked.
      const response = await companion.request<{ peers: Peer[] }>('/api/federation/peers');
      peers = response.peers;
      registryOutcome = 'ok';
      loadedAt = Date.now();
      // Per-row state belongs to the rows that were just replaced: a 404 kept across a
      // reload would point at a peer the registry has already dropped.
      measuring = {};
      removing = {};
      confirming = {};
      removalCodes = {};
      refusals = {};
      accepting = {};
    } catch (cause) {
      // Classified, not flattened: "this console has no credential" and "the registry is
      // empty" are the two answers a reader must never have to tell apart by guessing.
      registryOutcome = classifyRegistryFailure({
        status: cause instanceof ApiError ? cause.status : null,
        contentType: null,
        remote: companion.remote,
        hasToken: Boolean(companion.token)
      });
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

  /** True while this row's acceptance request is in flight; every other row stays usable. */
  function isAccepting(fingerprint: string): boolean {
    return accepting[fingerprint] === true;
  }

  /** This row's refusal, or `null` when its last request was not refused. */
  function refusalOf(
    fingerprint: string
  ): { status: number; message: string; action: 'measure' | 'remove' | 'level' } | null {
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

  /** The row whose level is being changed right now, keyed by fingerprint. */
  let levelling = $state<Record<string, boolean>>({});
  function isLevelling(fingerprint: string): boolean {
    return levelling[fingerprint] === true;
  }

  /**
   * Change one peer's level in place, without deleting it first (spec S30).
   *
   * It used to be impossible: the level was only settable when registering, so raising a peer
   * meant removing it -- and the new registration lost the `endpoint`, so the address had to be
   * retyped. `PUT …/level` names the single field it touches, and answers with the peer report
   * in the same shape as a row, so the row is replaced wholesale and cannot disagree with what
   * the backend stored.
   */
  async function setLevel(peer: Peer, level: 'read' | 'write') {
    const fingerprint = peer.fingerprint;
    // Asking for the level it already has is not a request: it would rewrite the record for
    // nothing and, on a peer whose level was capped, look like the change took effect.
    if (isLevelling(fingerprint) || peer.level === level) return;
    levelling[fingerprint] = true;
    delete refusals[fingerprint];
    try {
      const updated = await companion.request<Peer>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) + '/level',
        { method: 'PUT', body: JSON.stringify({ level }) }
      );
      peers = peers.map((current) => (current.fingerprint === fingerprint ? updated : current));
    } catch (cause) {
      // The row keeps describing what the backend last said about it; the refusal sits beside
      // it, verbatim, so a 404 (no such peer) is not mistaken for a failed edit.
      refusals[fingerprint] = {
        status: cause instanceof ApiError ? cause.status : 0,
        message: backendText(errorMessage(cause)),
        action: 'level'
      };
    } finally {
      delete levelling[fingerprint];
    }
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
    // A code typed for a previous question is not an answer to this one.
    delete removalCodes[peer.fingerprint];
  }

  /** Dismiss the confirmation. Nothing was sent, so nothing about the peer changed. */
  function cancelRemoval(fingerprint: string) {
    delete confirming[fingerprint];
    delete removalCodes[fingerprint];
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
    // The code authorizes this one removal from a paired device, so it travels only where the
    // daemon asks for it, in the JSON body it already reads. Empty sends nothing: the daemon
    // answers 401 with the sentence that says a code is required and where to create it.
    const code = (removalCodes[fingerprint] ?? '').trim();
    const init: RequestInit = { method: 'DELETE' };
    if (companion.remote && code !== '') {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify({ code });
    }
    try {
      await companion.request<void>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint),
        init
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
      // question that has now been answered, and after a 204 the row it named is gone. The code
      // goes with it -- a spent one must not be offered to the next row.
      delete removing[fingerprint];
      delete confirming[fingerprint];
      delete removalCodes[fingerprint];
    }
  }

  /**
   * Open the confirmation for one row.
   *
   * Guarded on `canAcceptKey`, not on the button being visible: the state lives in the
   * daemon and can move between a render and a press, and opening a dialog that offers a
   * request the daemon will refuse is the mistake this guard exists to avoid (spec S3, S4).
   */
  function askAcceptKey(peer: Peer, trigger: HTMLElement | null) {
    if (!canAcceptKey(peer)) return;
    acceptReturnTo = trigger;
    acceptPeer = peer;
    acceptSigningKey = '';
    acceptRefusal = null;
    acceptKeyInvalid = false;
  }

  /** The list heading, so success has somewhere to send focus that still exists. */
  let listHeading = $state<HTMLHeadingElement | null>(null);

  /**
   * Close the dialog without accepting anything.
   *
   * The key is cleared on the way out, on every path: it is a secret, and a dialog reopened
   * on the next row must not start from what was pasted for the previous one. Focus goes
   * back to the row's button, because a programmatic `close()` is not guaranteed to restore
   * it (the same reason the peer form does this in `handleDialogClose`). When the button is
   * gone -- which is exactly what a 200 causes, since the row stops being `identity-mismatch`
   * and loses the control -- focus falls back to the list heading rather than to the document
   * body, so the keyboard continues from the list that just changed.
   */
  function closeAcceptKey() {
    const target = acceptReturnTo;
    acceptReturnTo = null;
    acceptPeer = null;
    acceptSigningKey = '';
    acceptRefusal = null;
    acceptKeyInvalid = false;
    if (target !== null && target.isConnected) target.focus();
    else listHeading?.focus();
  }

  /**
   * Send the new signing key for the peer whose dialog is open.
   *
   * The route answers with that one peer object, in the same shape as an element of
   * `peers[]`, so a success replaces the row wholesale -- `state`, `reason`, `hint`,
   * `measured_at` and both fingerprints move together. That is the whole point: the daemon
   * deletes the old measurement on purpose (it described the key that was just replaced),
   * so it answers `state: null` and a reason, the counters see one fewer peer in "action"
   * and one more in "unmeasured", and the active filter follows both, all from this one
   * assignment because they are `$derived` from `peers`. Keeping the old measurement here
   * would leave the row claiming `identity-mismatch` about a peer that is already fixed, and
   * the operator would press the button twice.
   *
   * A refusal changes nothing about the row: it is added beside the dialog, verbatim. The
   * 422 sentence starts with `signingKey: `, so the input is marked -- the two fingerprints
   * inside that sentence are the useful part and are shown untouched.
   */
  async function submitAcceptKey() {
    const peer = acceptPeer;
    if (peer === null || isAccepting(peer.fingerprint)) return;
    const fingerprint = peer.fingerprint;
    accepting[fingerprint] = true;
    acceptRefusal = null;
    acceptKeyInvalid = false;
    try {
      const accepted = await companion.request<Peer>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) + '/accept-key',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ signingKey: acceptSigningKey })
        }
      );
      peers = peers.map((current) => (current.fingerprint === fingerprint ? accepted : current));
      closeAcceptKey();
    } catch (cause) {
      const message = backendText(errorMessage(cause));
      const status = cause instanceof ApiError ? cause.status : 0;
      // The dialog can outlive the row it named: the refusal says which peer it is about,
      // and closing on top of an unanswered question would throw away the only text the
      // daemon gave. So the snapshot is kept and only its message is shown.
      acceptRefusal = { status, message };
      // The daemon names the field it refused, and only that pointer is taken from the
      // sentence; the sentence itself is never edited (spec S5).
      acceptKeyInvalid = status === 422 || message.startsWith('signingKey: ');
    } finally {
      delete accepting[fingerprint];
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

  /**
   * Open and close the rotation dialog, the same way `FederationPeerForm` drives its own.
   *
   * The condition is `acceptPeer !== null`, and NOT `acceptPeer.state === …`: a refusal keeps
   * the snapshot so its sentence stays on screen, and the daemon deletes the measurement on
   * success, so keying the dialog to the peer's state would slide it shut under the reader
   * while they were reading what went wrong. Focus enters on the heading rather than the
   * input, so a screen reader says what was opened before it asks for a key.
   */
  $effect(() => {
    if (acceptDialog === null) return;
    if (acceptPeer !== null && !acceptDialog.open) {
      acceptDialog.showModal();
      acceptHeading?.focus();
    } else if (acceptPeer === null && acceptDialog.open) {
      acceptDialog.close();
    }
  });

  $effect(() => { $langStore; });
</script>

<svelte:head><title>{t('federation.title')} · Gentle Companion</title></svelte:head>

<div class="page automation-workspace">
  <PageHero art="federation" eyebrow={t('federation.eyebrow')} title={t('federation.title')} subtitle={t('federation.subtitle')}>
    <div class="hero-actions">
      <button
        class="btn-bento peer-add"
        type="button"
        aria-haspopup="dialog"
        aria-label={t('federation.peer.add')}
        title={t('federation.peer.add')}
        onclick={() => (formOpen = true)}
      ><Icon name="plus" /><span class="action-label">{t('federation.peer.add')}</span></button>
      <button
        class="btn-bento invite-peer"
        type="button"
        aria-haspopup="dialog"
        aria-label={t('federation.invite.action')}
        title={t('federation.invite.action')}
        onclick={() => (inviteOpen = true)}
      ><Icon name="link" /><span class="action-label">{t('federation.invite.action')}</span></button>
      <!-- Offered only where the code is ISSUED. On a paired device the daemon does not register
           `/api/federation/authorize` at all, so the button would open a dialog whose only answer
           is a 404 -- and it would read as "issue the code here" on the machine that cannot. -->
      {#if !companion.remote}
        <button
          class="btn-bento authorize-code"
          type="button"
          aria-haspopup="dialog"
          aria-label={t('federation.authorize.action')}
          title={t('federation.authorize.action')}
          onclick={() => (authorizeOpen = true)}
        ><Icon name="check" /><span class="action-label">{t('federation.authorize.action')}</span></button>
      {/if}
      <button
        class="btn-bento settings-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-label={t('federation.panel.open')}
        title={t('federation.panel.open')}
        onclick={() => (panelOpen = true)}
      ><Icon name="settings" /><span class="action-label">{t('federation.panel.open')}</span></button>
    </div>
  </PageHero>

  <!-- Mounted by this page and nowhere else: the panel is part of the Federation tab. It
       opens its own modal dialog and returns focus to the button above when it closes. -->
  <FederationPanel bind:open={panelOpen} />

  <!-- Same rule for the enrolment form: its dialog is modal, Escape closes it, and focus
       comes back to the "Add peer" button that opened it. On 201 the page only has to
       append the peer it returns. -->
  <FederationPeerForm bind:open={formOpen} onadded={addPeer} />

  <!-- The invitation, both halves. One dialog for the whole page: the document only exists to
       travel to another node, so issuing it and accepting one are one exchange, not two
       screens. Acceptance goes through the same endpoint the enrolment form's peer already
       uses -- `peers::add_peer` is the single writer (spec S3) -- so a peer arriving this way
       is appended to the list exactly like one added by hand. -->
  <FederationInvite bind:open={inviteOpen} onaccepted={addPeer} />

  <!-- The code that authorizes one remote write, issued here for the other device to type. Not
       mounted on the remote console: the route behind it is not registered there, so the dialog
       could only ever show a 404, and the remote side enters a code -- it does not issue one. -->
  {#if !companion.remote}
    <FederationAuthorize bind:open={authorizeOpen} />
  {/if}

  <!-- The rotation confirmation. One dialog for the whole page, not one per row: it names ONE
       peer, and two of them on screen would be two identities to compare by eye. Native
       `<dialog>` with `showModal()`, Escape closes it, focus enters on open and returns to the
       row's button on close -- the same conventions as the enrolment form above. -->
  <dialog
    class="sheet accept-key"
    bind:this={acceptDialog}
    aria-modal="true"
    aria-labelledby="federation-accept-key-title"
    onclose={closeAcceptKey}
    oncancel={(event) => {
      // Escape goes through `close()` so the one `onclose` path runs: values cleared, focus
      // restored. Letting the browser close it directly would leave the pasted key in memory.
      event.preventDefault();
      acceptDialog?.close();
    }}
  >
    {#if acceptPeer !== null}
      {@const target = acceptPeer}
      {@const busy = isAccepting(target.fingerprint)}
      <div class="sheet-grip" aria-hidden="true"></div>
      <header class="sheet-head">
        <div class="head-copy">
          <span class="eyebrow">{t('federation.acceptKey.eyebrow')}</span>
          <h2 id="federation-accept-key-title" tabindex="-1" bind:this={acceptHeading}>
            {t('federation.acceptKey.title', { label: target.label })}
          </h2>
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          aria-label={t('federation.acceptKey.close.aria')}
          onclick={() => acceptDialog?.close()}
        ><Icon name="close" /></button>
      </header>

      <form
        id="federation-accept-key-form"
        class="sheet-body scroll"
        novalidate
        onsubmit={(event) => {
          event.preventDefault();
          void submitAcceptKey();
        }}
      >
        <!-- `novalidate` with `required` still on the input: the daemon is the one that names
             the field and the mistake in one sentence, and a native bubble would replace that
             sentence with wording this dialog never shows. `required` stays so assistive
             technology announces the field as required. -->
        <p class="intro">{t('federation.acceptKey.intro')}</p>

        <!-- Both fingerprints, in full, mono and untruncated (spec S5). Comparing them by eye
             is the whole job, and this is the last screen before the old directory is renamed
             and its key rewritten, so they are repeated here rather than only in the row. -->
        <dl class="pairs">
          <div class="pair">
            <dt>{t('federation.acceptKey.expected.label')}</dt>
            <dd><code class="mono full">{target.fingerprint}</code></dd>
            <p class="hint">{t('federation.acceptKey.expected.hint')}</p>
          </div>
          <div class="pair answered">
            <dt>{t('federation.acceptKey.seen.label')}</dt>
            {#if target.seen_fingerprint !== null}
              <!-- Non-null by construction: the row only opens this dialog when
                   `canAcceptKey()` held, and that requires the fingerprint that answered. The
                   daemon refuses a rotation it cannot hash the key against, so the console
                   never invites one (spec S3). -->
              <dd><code class="mono full">{target.seen_fingerprint}</code></dd>
            {/if}
            <p class="hint">{t('federation.acceptKey.seen.hint')}</p>
          </div>
        </dl>

        {#if acceptRefusal !== null}
          <div class="blocked" role="alert">
            <strong>{t('federation.acceptKey.error.title')}</strong>
            <!-- The daemon's sentence, verbatim and untranslated (spec S5): a 422 carries BOTH
                 fingerprints -- the one the supplied key hashes to and the one the peer
                 answered as -- and those are the useful part. Rewording it here would detach
                 the reader from the sentence in the daemon's own answer. -->
            <code class="mono backend" id="federation-accept-key-error">{acceptRefusal.message}</code>
            {#if acceptRefusal.status === 409}
              <!-- The refusal carries `state`, so the peer changed under this dialog: what is
                   on screen no longer describes it. Reloading is the one action that makes the
                   list agree with the registry again, and the sentence above stays until it
                   does. -->
              <p>{t('federation.acceptKey.conflict')}</p>
              <button
                type="button"
                class="btn btn-sm"
                onclick={() => {
                  closeAcceptKey();
                  void load().catch(() => {});
                }}
              >{t('federation.acceptKey.reload')}</button>
            {/if}
          </div>
        {/if}

        <div class="field">
          <label for="federation-accept-key-signing">{t('federation.acceptKey.signingKey.label')}</label>
          <input
            id="federation-accept-key-signing"
            class="input mono"
            type="text"
            bind:value={acceptSigningKey}
            required
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            aria-invalid={acceptKeyInvalid}
            aria-describedby={acceptKeyInvalid
              ? 'federation-accept-key-signing-hint federation-accept-key-error'
              : 'federation-accept-key-signing-hint'}
          />
          <!-- The enrolment form's own wording, from the same key: one description of what a
               signing key looks like, so the two screens cannot drift apart. -->
          <p class="hint" id="federation-accept-key-signing-hint">{t('federation.peer.form.signingKey.hint')}</p>
        </div>
      </form>

      <footer class="sheet-foot">
        <button type="button" class="btn" onclick={() => acceptDialog?.close()}>{t('federation.acceptKey.cancel')}</button>
        <button
          type="submit"
          form="federation-accept-key-form"
          class="btn btn-primary"
          disabled={busy}
          aria-busy={busy}
        >{busy ? t('federation.acceptKey.pending') : t('federation.acceptKey.submit')}</button>
      </footer>
    {/if}
  </dialog>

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
  {:else if registryOutcome === 'no-credential'}
    <!-- The one case where "no peers" would be a lie about a question never asked. A remote
         console without a device token gets HTML with a 200 from this route, so the emptiness
         is the absence of an answer, not an empty registry. -->
    <div class="card empty" role="status">
      <span class="empty-icon"><Icon name="user" /></span>
      <h2>{t('federation.noCredential.title')}</h2>
      <p>{t('federation.noCredential.body')}</p>
    </div>
  {:else if registryOutcome === 'not-json' || registryOutcome === 'denied'}
    <!-- The route answered with something that is not a registry. Distinct from the error
         card below: this is not a request that failed, it is an answer that cannot be read. -->
    <div class="card empty" role="alert">
      <span class="empty-icon"><Icon name="alert" /></span>
      <h2>{t('federation.notRegistry.title')}</h2>
      <p>{t(registryOutcome === 'denied' ? 'federation.notRegistry.denied' : 'federation.notRegistry.body')}</p>
      <button class="btn btn-primary" onclick={() => void load().catch(() => {})}>{t('federation.retry')}</button>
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
        <h2 id="federation-peers" tabindex="-1" bind:this={listHeading}>{t('federation.list.title')}</h2>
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
            {@const acceptPending = isAccepting(peer.fingerprint)}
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
                <p class="route subtle" data-testid="has-endpoint">
                  <!-- The fact, not the address: the endpoint can be a tunnel secret, so the
                       daemon sends a boolean. It is here because changing a level used to be
                       able to lose the address, and nothing on screen could say whether it
                       survived -- an operator with no signal cannot tell a fix from a repeat. -->
                  {#if peer.has_endpoint}
                    {t('federation.endpoint.present')}
                  {:else}
                    {t('federation.endpoint.absent')}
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
                <!-- The level is the one field that could only be set at registration, so
                     raising a peer meant deleting it and losing the address (spec S30). Two
                     buttons rather than a select: the state is visible without opening
                     anything, and `aria-pressed` says which one is current. -->
                <span class="level-switch" role="group" aria-label={t('federation.level.switch')}>
                  {#each ['read', 'write'] as const as option (option)}
                    <button
                      type="button"
                      class="btn level-option"
                      class:active={peer.level === option}
                      aria-pressed={peer.level === option}
                      disabled={pending || removalPending || isLevelling(peer.fingerprint)}
                      onclick={() => void setLevel(peer, option)}
                    >{levelText(option)}</button>
                  {/each}
                </span>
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
                <!-- Rendered ONLY for an `identity-mismatch` row that already named the key
                     that answered (spec S4, S5). Not disabled and not hidden by CSS: a control
                     that exists but refuses is one an operator trusts and is wrong about, and
                     a rotation is exactly the operation nobody should reach by muscle memory.
                     `canAcceptKey` is the single expression for those two conditions, so the
                     row and the dialog cannot disagree about when it is allowed. -->
                {#if canAcceptKey(peer)}
                  <button
                    class="btn accept-key-action"
                    disabled={pending || removalPending || acceptPending}
                    aria-busy={acceptPending}
                    aria-haspopup="dialog"
                    onclick={(event) => askAcceptKey(peer, event.currentTarget as HTMLElement | null)}
                  ><Icon name="refresh" size={14} />{acceptPending ? t('federation.acceptKey.pending') : t('federation.acceptKey')}</button>
                {/if}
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
                  <!-- Remote only: the daemon asks a paired device for a code on this write and
                       never asks the operator's own machine, so the box is not rendered there.
                       Empty is a legitimate press of the destructive button -- the daemon's 401
                       says a code is required and where to create it, and that sentence is shown
                       verbatim in the refusal below the row. -->
                  {#if companion.remote}
                    <label class="confirm-code" for="federation-remove-code-{peer.fingerprint}">
                      <span>{t('federation.code.label')}</span>
                      <input
                        id="federation-remove-code-{peer.fingerprint}"
                        class="input mono"
                        type="text"
                        bind:value={removalCodes[peer.fingerprint]}
                        autocomplete="off"
                        autocapitalize="none"
                        spellcheck="false"
                        aria-describedby="federation-remove-code-hint-{peer.fingerprint}"
                      />
                      <span class="hint" id="federation-remove-code-hint-{peer.fingerprint}">{t('federation.code.hint')}</span>
                    </label>
                  {/if}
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

              {#if peer.state === 'identity-mismatch' && !canAcceptKey(peer)}
                <!-- The row says why it offers no button, instead of offering one the daemon
                     would answer 409: with no `seen_fingerprint` there is nothing to check a
                     supplied key against, so the request cannot succeed and inviting it
                     would teach the operator that the remedy exists when it does not
                     (spec S3, S4). -->
                <p class="note accept-unavailable">{t('federation.acceptKey.unavailable')}</p>
              {/if}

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

    <!-- The federated side, below the peers it is about. Own sessions are the ones this daemon
         holds; these are another machine's, and S6 keeps the two labelled by origin rather than
         merged into one list where a reader cannot tell which machine executes. -->
    <FederatedSessions labelFor={(fingerprint) => peers.find((peer) => peer.fingerprint === fingerprint)?.label} onchanged={() => void load().catch(() => {})} />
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
    gap: calc(14px * var(--dens));
    padding: calc(20px * var(--dens));
  }

  .summary h2 {
    font-size: 0.95rem;
  }

  .counters {
    display: flex;
    flex-wrap: wrap;
    gap: calc(10px * var(--dens));
  }

  .counter-item {
    flex: 1 1 150px;
    min-width: 0;
    display: grid;
    align-content: start;
    gap: calc(8px * var(--dens));
  }

  .counter {
    display: grid;
    gap: calc(2px * var(--dens));
    justify-items: start;
    padding: calc(12px * var(--dens)) calc(14px * var(--dens));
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
    gap: calc(2px * var(--dens));
    margin: 0;
    padding: 0 calc(2px * var(--dens));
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
    gap: calc(10px * var(--dens));
    padding: calc(16px * var(--dens)) calc(20px * var(--dens));
    border-top: 1px solid var(--border);
  }

  .peer:first-child {
    border-top: 0;
  }

  .peer-head {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    flex-wrap: wrap;
  }

  .peer-label {
    margin: 0;
    font-size: 0.98rem;
  }

  .state {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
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
    gap: calc(6px * var(--dens));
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
    gap: calc(8px * var(--dens));
    flex-wrap: wrap;
  }

  /* Every row action is a real button with a 44px hit area: it has to be pressable on a
     phone with a thumb. The accept-key control joins them here and nowhere else -- it is
     one of a row's actions, not a page level operation (spec S4). */
  /* Was `.accept-key`, which the rotation DIALOG also carries (`.sheet.accept-key`). A class used
     for two elements is the defect the whole week was made of: the dialog inherited this button's
     `padding: 0 16px` and only the declaration order kept it from showing. The button gets its own
     name; the dialog keeps the action's. */
  .measure,
  .remove,
  .accept-key-action {
    min-height: 44px;
    min-width: 44px;
    padding: 0 calc(16px * var(--dens));
  }

  .measure:focus-visible,
  .remove:focus-visible,
  .accept-key-action:focus-visible,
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

  /* The rotation dialog borrows the bottom-sheet chrome the other two dialogs use, and
     only carries the layout of its own two values. No colour: this page keeps colour for
     the level, and the fingerprints are not a verdict (spec S5). */
  .accept-key .head-copy {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: calc(4px * var(--dens));
  }

  .accept-key .head-copy h2:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  .accept-key .intro {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-2);
    max-width: 70ch;
  }

  .accept-key .pairs {
    display: grid;
    gap: calc(10px * var(--dens));
    margin: 0;
  }

  .accept-key .pair {
    display: grid;
    gap: calc(3px * var(--dens));
  }

  .accept-key .pair dt {
    font-size: 0.78rem;
    font-weight: 650;
    color: var(--text-2);
  }

  .accept-key .pair dd {
    margin: 0;
    min-width: 0;
  }

  /* Both fingerprints in full and wrapping instead of truncating: this is the last screen
     before the directory is renamed and the key rewritten, and a shortened key cannot be
     compared by eye (spec S5). */
  .accept-key .full {
    font-size: 0.76rem;
    overflow-wrap: anywhere;
    user-select: all;
    color: var(--text);
  }

  /* The one that answered is the surprising one, marked the same way the row marks it: the
     expected fingerprint is the baseline the reader arrived with. */
  .accept-key .pair.answered dd code {
    display: inline-block;
    padding: calc(2px * var(--dens)) calc(6px * var(--dens));
    border-left: 2px solid var(--accent);
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .accept-key .field {
    display: grid;
    gap: calc(6px * var(--dens));
  }

  .accept-key .field label {
    font-size: 0.85rem;
    font-weight: 600;
  }

  .accept-key .hint {
    margin: 0;
    font-size: 0.78rem;
    color: var(--text-2);
  }

  /* A marked field is the daemon's sentence pointed at the input it named; the sentence
     itself stays in the alert above, untouched (spec S5). */
  .accept-key .input[aria-invalid='true'] {
    border-color: var(--danger);
    box-shadow: 0 0 0 3px var(--danger-soft);
  }

  .accept-key .blocked {
    display: grid;
    gap: calc(6px * var(--dens));
    justify-items: start;
    padding: calc(12px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: 0.84rem;
  }

  .accept-key .blocked p {
    margin: 0;
    color: var(--text-2);
  }

  .accept-key .backend {
    display: block;
    padding: calc(6px * var(--dens)) calc(8px * var(--dens));
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    color: var(--text-2);
    font-size: 0.76rem;
    overflow-wrap: anywhere;
  }
  .measure[aria-busy='true'],
  .remove-confirm[aria-busy='true'] {
    cursor: progress;
  }

  /* The confirmation is inline, in the row it deletes, so the peer it names and the peer
     whose data goes away are visibly the same row. */
  .confirm {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    flex-wrap: wrap;
    padding: calc(8px * var(--dens)) calc(10px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }

  .confirm-word {
    font-size: 0.82rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  /* The code box takes its own line inside the confirmation: the question names the peer, and the
     code is the second thing the reader needs before the destructive button. */
  .confirm-code {
    flex-basis: 100%;
    display: grid;
    gap: calc(4px * var(--dens));
    font-size: 0.82rem;
  }

  .confirm-code .hint {
    color: var(--text-2);
    font-size: 0.76rem;
  }

  /* The header's two controls are one group, so they stay together instead of being spread
     to opposite ends of the hero. */
  .hero-actions {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    flex-wrap: wrap;
  }

  /* A refusal is added beside the row and never replaces it. It keeps the note shape so
     it reads as backend text, and it is not coloured: colour on this page is the level's
     job, never a verdict on a peer (spec S5). */
  .refusal {
    display: grid;
    gap: calc(2px * var(--dens));
    border-left-color: var(--border-strong);
  }

  .refusal-word {
    font-weight: 600;
  }

  .fingerprints {
    display: grid;
    gap: calc(6px * var(--dens));
    margin: 0;
  }

  .fingerprint {
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr);
    align-items: baseline;
    gap: calc(10px * var(--dens));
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
    padding: calc(2px * var(--dens)) calc(6px * var(--dens));
    border-left: 2px solid var(--accent);
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  /* Backend sentences, in English on purpose, so they read as data attached to the
     row and not as something this console is saying. */
  .note {
    margin: 0;
    padding-left: calc(10px * var(--dens));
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
    padding: calc(8px * var(--dens)) calc(10px * var(--dens));
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    color: var(--text-2);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }

  @media (max-width: 760px) {
    /* Narrow screens: the copy takes its own row so the title never squeezes into a column of
       single letters, and the four actions share one line as icons only (their names stay as
       aria-label/title). */
    :global(.automation-hero > .hero-copy) { flex-basis: 100%; }
    .hero-actions { width: 100%; flex-wrap: nowrap; gap: calc(6px * var(--dens)); }
    .hero-actions .btn-bento { flex: 1 1 0; min-width: 44px; justify-content: center; padding-inline: calc(8px * var(--dens)); }
    .hero-actions .action-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .summary {
      padding: calc(16px * var(--dens));
    }

    .counter-item {
      flex: 1 1 calc(50% - 10px);
    }

    .peer {
      padding: calc(14px * var(--dens)) calc(16px * var(--dens));
    }

    .fingerprint {
      grid-template-columns: minmax(0, 1fr);
      gap: calc(2px * var(--dens));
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

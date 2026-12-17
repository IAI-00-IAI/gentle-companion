<!--
  The invitation, both directions (feature federation-invite-ui, T2, specs S2, S3, S8).

  Two halves in one dialog because they are one exchange: a peer that cannot be reached by any
  address is introduced by a document carried by hand. Issuing it here and accepting it there
  keeps the reader in one place, which is what "sin salir de ahí si se puede" asked for.

  The acceptance half does NOT open a second write path: it posts to the same
  `/api/federation/invite` the daemon already routes to `peers::add_peer`, the single writer
  (spec S3). Nothing here writes a registry entry directly.
-->
<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import type { Peer } from '#lib/federation-peers.ts';
  import {
    inviteExpiry,
    parseInviteText,
    needsEndpoint,
    readInviteValue,
    isUnavailable,
    refusalFamily,
    refusalField,
    refusalText,
    type InviteDocument,
    type RefusalFamily
  } from '#lib/federation-invite.ts';

  let {
    open = $bindable(false),
    onaccepted
  }: { open?: boolean; onaccepted?: (peer: Peer) => void } = $props();

  /** Native `<dialog>`, same convention as the panel and the enrolment form. */
  let dialog = $state<HTMLDialogElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  let returnTo: HTMLElement | null = null;

  /** Which half the reader is looking at. Both live in one sheet, one visible at a time. */
  let mode = $state<'issue' | 'accept'>('issue');

  // --- issuing ------------------------------------------------------------------------------

  let issuing = $state(false);
  let issued = $state<InviteDocument | null>(null);
  /**
   * Why the daemon could not issue. Two 503s can happen and they mean different things: no
   * identity at all, or an identity with no transport key -- and the second one is fixed by
   * starting the tunnel, not by anything on this screen.
   */
  let issueError = $state('');
  /**
   * True when the daemon cannot issue at all, as opposed to a request that went wrong.
   *
   * The two are shown differently on purpose: "start the tunnel" is an instruction the reader can
   * follow, while "the request failed" leaves them with nothing to do.
   */
  let issueUnavailable = $state(false);
  let copied = $state(false);
  /** Ticks once a minute so the countdown re-reads; the value is derived, never stored. */
  let now = $state(Date.now());

  $effect(() => {
    if (!open || issued === null) return;
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  // --- accepting ----------------------------------------------------------------------------

  let invitationText = $state('');
  let accepting = $state(false);
  /**
   * The daemon's refusal, kept with the family it belongs to. Kept even when the text changes:
   * it is the only thing that says which check failed, and clearing it on a keystroke would take
   * away the sentence while the reader is still reading it.
   */
  let refusal = $state<{ family: RefusalFamily; field: string | null; message: string; status: number } | null>(
    null
  );
  /** Why this console will not even send it: the text never became an invitation. */
  let localRefusal = $state<string>('');
  /** The label this side chooses for the peer, which is not necessarily the sender's (S3). */
  let acceptLabel = $state('');
  /**
   * The address this side reaches the sender at, which the sender cannot know (spec S31).
   *
   * An invitation carries the endpoint the sender believes it has, and on two machines of the
   * same host that value names somewhere the receiver cannot reach. Empty means "use the one in
   * the document", so leaving it alone registers exactly what arrived.
   */
  let acceptEndpoint = $state('');

  /**
   * The authorization code that authorizes this acceptance from a paired device.
   *
   * The daemon asks for one on the federation writes made from a remote console, so the box is
   * rendered only where `companion.remote` (see the markup below). Empty is a legitimate submit:
   * the daemon's 401 names the remedy, and that sentence is shown as it arrived.
   */
  let acceptCode = $state('');

  /**
   * Why this console refuses to send an empty address, when the invitation carried none (S31).
   *
   * Kept apart from `localRefusal` so it can be marked on the field it is about: a sentence three
   * clicks later, in the daemon's voice, is what made this defect invisible.
   */
  let endpointRefusal = $state('');

  /**
   * The pasted text, parsed as you type, so the requirement can follow the document.
   *
   * Parsing here rather than only on submit is what makes (c) possible: the client can see whether
   * the invitation carries an address, so it knows when to ask and when to stay quiet.
   */
  const pasted = $derived(invitationText.trim() === '' ? null : parseInviteText(invitationText));
  /** The address the document carries, or `null` when it carries none. */
  const carriedEndpoint = $derived(
    pasted?.ok === true && typeof pasted.invite.endpoint === 'string' ? pasted.invite.endpoint.trim() : ''
  );
  /** Whether this invitation leaves the receiver as the only source of an address. */
  const endpointRequired = $derived(pasted?.ok === true && needsEndpoint(pasted.invite));

  /** Derived, so the countdown and the badge cannot disagree with each other. */
  const expiry = $derived(issued === null ? null : inviteExpiry(issued, now));

  function remainingText(): string {
    if (expiry === null || expiry.remainingMs === null) return t('federation.invite.expiry.unknown');
    if (expiry.expired === true) return t('federation.invite.expiry.expired');
    const totalMinutes = Math.max(0, Math.floor(expiry.remainingMs / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) return t('federation.invite.expiry.minutes', { minutes });
    return t('federation.invite.expiry.hours', { hours, minutes });
  }

  /**
   * The document as text, pretty-printed.
   *
   * Pretty rather than compact because the invitation is read and compared by a human before it
   * travels; one line of minified JSON would be pasted blind. This is also exactly what the
   * receiving side parses, so there is no second format to keep in sync.
   */
  const inviteText = $derived(issued === null ? '' : JSON.stringify(issued, null, 2));

  async function issue(): Promise<void> {
    issuing = true;
    issueError = '';
    copied = false;
    try {
      issued = await companion.request<InviteDocument>('/api/federation/invite');
      now = Date.now();
    } catch (cause) {
      // The daemon's own sentence: it names which of the two 503s this is, and rewording it
      // would lose the instruction ("start the tunnel").
      issueError = errorMessage(cause);
      issueUnavailable = cause instanceof ApiError && isUnavailable(cause.status);
      issued = null;
    } finally {
      issuing = false;
    }
  }

  async function copy(): Promise<void> {
    const text = inviteText;
    if (text === '') return;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Clipboard access can be refused (insecure context, denied permission). The textarea
      // stays selectable, so this only means the reader has to select it themselves -- saying
      // so is better than a button that silently does nothing.
      copied = false;
      localRefusal = t('federation.invite.copy.failed');
    }
  }

  async function accept(): Promise<void> {
    localRefusal = '';
    refusal = null;
    // Parsed here, not left to the daemon: `invitation` is a JSON *value*, so unparsed text
    // would come back as a complaint about `signingPublicKey`, a field the reader never saw.
    const parsed = parseInviteText(invitationText);
    if (parsed.ok === false) {
      localRefusal = t(`federation.invite.reject.${parsed.reason}`, { detail: parsed.detail });
      return;
    }
    const endpoint = acceptEndpoint.trim();
    // Asked here because only the receiver knows the address, and asked now because the daemon's
    // alternative is a peer with nowhere to ask -- a state it can only describe afterwards.
    endpointRefusal = '';
    if (needsEndpoint(parsed.invite) && endpoint === '') {
      endpointRefusal = t('federation.invite.endpoint.missing');
      return;
    }
    accepting = true;
    try {
      const label = acceptLabel.trim();
      // Built field by field rather than spread, because an empty string is not a value here:
      // sending `endpoint: ""` would tell the daemon to register an empty address, while
      // omitting it says "use the document's", and only the second is what an empty box means.
      const payload: Record<string, unknown> = { invitation: parsed.invite };
      if (label !== '') payload.label = label;
      if (endpoint !== '') payload.endpoint = endpoint;
      // Same rule as the enrolment form: this one write from a paired device needs a code issued on
      // the computer, and the local console is never asked for one. Empty sends nothing, so the
      // daemon's own 401 is the sentence the reader sees.
      if (companion.remote && acceptCode.trim() !== '') payload.code = acceptCode.trim();
      const peer = await companion.request<Peer>('/api/federation/invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      onaccepted?.(peer);
      close();
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      // The body carries `field`, which `parse_invite` sends so a caller does not have to read
      // the sentence. Taken only when it is there; never guessed from the wording.
      const body: Record<string, unknown> | null = cause instanceof ApiError ? cause.body : null;
      refusal = {
        family: refusalFamily(status),
        field: refusalField(body),
        message: backendText(errorMessage(cause)),
        status
      };
    } finally {
      accepting = false;
    }
  }

  /**
   * The daemon's sentence, without the transport wrapper this console adds around a failure.
   *
   * A refusal from the daemon already says why; prefixing it with "the request failed" would put
   * two voices in one sentence, and the reader would not know which of them to believe.
   */
  function backendText(message: string): string {
    const text = refusalText({ error: message });
    return text ?? message;
  }

  function handleDialogClose(): void {
    open = false;
    returnTo?.focus();
    returnTo = null;
  }

  $effect(() => {
    if (open === true) {
      if (dialog !== null && !dialog.open) {
        returnTo = document.activeElement as HTMLElement | null;
        dialog.showModal();
      }
      // Focus lands on the heading, not on the first button: the title says which exchange this
      // is, and the two halves start with completely different inputs.
      heading?.focus();
    } else if (dialog !== null && dialog.open) {
      dialog.close();
    }
  });

  /** Both halves start clean: a stale invitation on screen would be sent to the wrong peer. */
  $effect(() => {
    if (open === true) return;
    invitationText = '';
    acceptLabel = '';
    acceptEndpoint = '';
    acceptCode = '';
    endpointRefusal = '';
    refusal = null;
    localRefusal = '';
    copied = false;
    issued = null;
    issueError = '';
    issueUnavailable = false;
    mode = 'issue';
  });

  function close(): void {
    open = false;
  }
</script>

<dialog
  class="sheet invite"
  bind:this={dialog}
  aria-modal="true"
  aria-labelledby="federation-invite-title"
  onclose={handleDialogClose}
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
>
  <div class="sheet-grip" aria-hidden="true"></div>
  <header class="sheet-head">
    <div class="head-copy">
      <span class="eyebrow">{t('federation.invite.eyebrow')}</span>
      <h2 id="federation-invite-title" tabindex="-1" bind:this={heading}>{t('federation.invite.title')}</h2>
    </div>
    <button type="button" class="btn btn-ghost btn-icon" aria-label={t('federation.invite.close.aria')} onclick={close}
      ><Icon name="close" /></button>
  </header>

  <!-- Two halves, one at a time, and the switch stays visible: the document only exists to be
       carried to another node, so a reader who does not find the second half here would have to
       guess that it is somewhere else. -->
  <div class="invite-switch" role="tablist" aria-label={t('federation.invite.switch.aria')}>
    <button
      type="button"
      role="tab"
      class="btn btn-ghost"
      aria-selected={mode === 'issue'}
      onclick={() => (mode = 'issue')}>{t('federation.invite.tab.issue')}</button
    >
    <button
      type="button"
      role="tab"
      class="btn btn-ghost"
      aria-selected={mode === 'accept'}
      onclick={() => (mode = 'accept')}>{t('federation.invite.tab.accept')}</button
    >
  </div>

  {#if mode === 'issue'}
    <div class="sheet-body scroll">
      <p class="intro">{t('federation.invite.issue.intro')}</p>

      {#if issueError !== ''}
        <!-- A 503 here is not a failure of the request: the daemon has no identity or no tunnel
             key, and both are fixed in the panel above. ORQ's rule: a state the reader can clear
             is shown as a state, with the step, not as an error. -->
        <div class="blocked" role="status">
          <strong>{t(issueUnavailable ? 'federation.invite.issue.unavailable.title' : 'federation.invite.issue.error.title')}</strong>
          <!-- The daemon's sentence verbatim: it is the one that says whether the tunnel is
               missing or the identity is, and those are fixed in different places. -->
          <code class="mono backend">{issueError}</code>
        </div>
      {/if}

      {#if issued === null}
        <div class="row">
          <button type="button" class="btn btn-primary" disabled={issuing} onclick={() => void issue()}>
            {issuing ? t('federation.invite.issue.pending') : t('federation.invite.issue.action')}
          </button>
        </div>
      {:else}
        <dl class="facts">
          <div>
            <dt>{t('federation.invite.field.fingerprint')}</dt>
            <dd><code class="mono">{issued.fingerprint}</code></dd>
          </div>
          <div>
            <dt>{t('federation.invite.field.address')}</dt>
            <dd><code class="mono">{issued.address ?? t('federation.invite.field.address.none')}</code></dd>
          </div>
          <div>
            <dt>{t('federation.invite.field.expiry')}</dt>
            <!-- A countdown, not a timestamp: what the reader needs is whether it still works
                 when the other person pastes it, and a wall-clock time makes them do the maths. -->
            <dd
              class="expiry"
              class:expired={expiry?.expired === true}
              class:unknown={expiry?.expired === null}
              data-testid="invite-expiry">{remainingText()}</dd
            >
          </div>
        </dl>

        <label class="field" for="federation-invite-text">
          <span>{t('federation.invite.text.label')}</span>
          <!-- Read-only rather than disabled: a disabled textarea cannot be selected, and
               selecting it by hand is the fallback when the clipboard is refused. -->
          <textarea id="federation-invite-text" class="mono" readonly rows="10" value={inviteText}></textarea>
        </label>

        <div class="row">
          <button type="button" class="btn btn-primary" onclick={() => void copy()}>
            {copied ? t('federation.invite.copy.done') : t('federation.invite.copy.action')}
          </button>
          <button type="button" class="btn btn-ghost" onclick={() => void issue()}>{t('federation.invite.issue.again')}</button>
        </div>
        {#if copied}
          <p class="hint" role="status">{t('federation.invite.copy.hint')}</p>
        {/if}
      {/if}
    </div>
  {:else}
    <form
      class="sheet-body scroll"
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void accept();
      }}
    >
      <p class="intro">{t('federation.invite.accept.intro')}</p>

      {#if localRefusal !== ''}
        <div class="blocked" role="alert">
          <strong>{t('federation.invite.accept.local.title')}</strong>
          <!-- This console's own words: the text never became an invitation, so there is no
               daemon sentence to relay. -->
          <span>{localRefusal}</span>
        </div>
      {/if}

      {#if refusal !== null}
        <div class="blocked" role={refusal.family === 'unavailable' ? 'status' : 'alert'}>
          <strong>{t(`federation.invite.accept.refused.${refusal.family}`)}</strong>
          <!-- The daemon's sentence verbatim: it carries the two fingerprints on a mismatch,
               which is the whole point of that refusal. -->
          <code class="mono backend">{refusal.message}</code>
          {#if refusal.family === 'document'}
            <p>{t('federation.invite.accept.refused.document.fix')}</p>
          {:else if refusal.family === 'registry'}
            <p>{t('federation.invite.accept.refused.registry.fix')}</p>
          {:else if refusal.family === 'unavailable'}
            <p>{t('federation.invite.accept.refused.unavailable.fix')}</p>
          {/if}
        </div>
      {/if}

      <label class="field" for="federation-invite-paste">
        <span>{t('federation.invite.paste.label')}</span>
        <textarea
          id="federation-invite-paste"
          class="mono"
          class:invalid={localRefusal !== ''}
          rows="10"
          bind:value={invitationText}
          aria-describedby="federation-invite-paste-hint"
        ></textarea>
        <span class="hint" id="federation-invite-paste-hint">{t('federation.invite.paste.hint')}</span>
      </label>

      <label class="field" for="federation-invite-label">
        <span>{t('federation.invite.label.label')}</span>
        <!-- Optional on purpose: the daemon falls back to the sender's label, so an empty field
             registers exactly the document that arrived (spec S3). -->
        <input id="federation-invite-label" type="text" bind:value={acceptLabel} placeholder={t('federation.invite.label.placeholder')} />
        <span class="hint">{t('federation.invite.label.hint')}</span>
      </label>

      <label class="field" for="federation-invite-endpoint">
        <span>
          {t('federation.invite.endpoint.label')}
          {#if endpointRequired}<span class="required" aria-hidden="true">*</span>{/if}
        </span>
        <!-- The receiver knows an address the sender cannot: on two machines of one host the
             document's endpoint names a place this side never reaches, and registering it
             leaves the peer unreachable with no message saying why (spec S31). -->
        <input
          id="federation-invite-endpoint"
          type="text"
          class="mono"
          bind:value={acceptEndpoint}
          class:invalid={endpointRefusal !== ''}
          placeholder={t('federation.invite.endpoint.placeholder')}
          aria-required={endpointRequired}
          aria-describedby="federation-invite-endpoint-hint"
          oninput={() => (endpointRefusal = '')}
        />
        <!-- Three states, and the middle one is what the screen used to lose: the document
             carries an address and this box may be left alone; it carries none and the box is the
             only source; or the text is not yet an invitation and there is nothing to say. -->
        <span class="hint" id="federation-invite-endpoint-hint">
          {#if endpointRequired}
            {t('federation.invite.endpoint.missing')}
          {:else if carriedEndpoint !== ''}
            {t('federation.invite.endpoint.carried', { endpoint: carriedEndpoint })}
          {:else}
            {t('federation.invite.endpoint.hint')}
          {/if}
        </span>
        {#if endpointRefusal !== ''}
          <span class="field-refusal" role="alert">{endpointRefusal}</span>
        {/if}
      </label>

      <!-- Remote only, same reason as the enrolment form: the daemon asks a paired device for a
           code on this write, and the local console runs on the operator's own machine. An empty
           box submits; the daemon's 401 says what is missing and where to create it. -->
      {#if companion.remote}
        <label class="field" for="federation-invite-code">
          <span>{t('federation.code.label')}</span>
          <input
            id="federation-invite-code"
            type="text"
            class="mono"
            bind:value={acceptCode}
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            aria-describedby="federation-invite-code-hint"
          />
          <span class="hint" id="federation-invite-code-hint">{t('federation.code.hint')}</span>
        </label>
      {/if}

      <div class="row">
        <button type="submit" class="btn btn-primary" disabled={accepting}>
          {accepting ? t('federation.invite.accept.pending') : t('federation.invite.accept.action')}
        </button>
        <button type="button" class="btn btn-ghost" onclick={close}>{t('federation.invite.cancel')}</button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  /* Only what this sheet adds. Everything else -- `.sheet`, `.sheet-head`, `.field`, `.blocked`,
     `.btn` -- comes from app.css, so this dialog cannot drift from the other two. */
  .invite-switch {
    display: flex;
    gap: 0.5rem;
    padding: 0 1rem;
    border-bottom: 1px solid var(--border-1);
  }

  .invite-switch [aria-selected='true'] {
    color: var(--accent-ink);
    box-shadow: inset 0 -2px 0 var(--accent-ink);
  }

  .facts {
    display: grid;
    gap: 0.75rem;
    margin: 0 0 1rem;
  }

  .facts dt {
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .facts dd {
    margin: 0.125rem 0 0;
    overflow-wrap: anywhere;
  }

  /* The expiry is the one value with a state, and it is never colour alone: `.expired` also
     changes the word, so it reads the same without colour vision. */
  .expiry.expired {
    color: var(--danger-ink, #b3261e);
    font-weight: 600;
  }

  .expiry.unknown {
    color: var(--text-2);
    font-style: italic;
  }

  .field textarea {
    width: 100%;
    resize: vertical;
  }

  /* The class lands on the `textarea` (`class:invalid` above), not on the `.field` label, so the
     descendant selector matched nothing: the border was written and never applied, and only the
     `role="alert"` was telling the reader anything. `svelte-check` reported it as an unused
     selector, which is the only reason it was found. */
  /* The mark and the reason share the border's colour, so they read as one thing and the reader
     does not have to connect a red box with a sentence in another colour. */
  .required {
    color: var(--danger);
  }

  .field-refusal {
    display: block;
    color: var(--danger);
    font-size: 0.85em;
  }

  .field textarea.invalid {
    border-color: var(--danger-ink, #b3261e);
  }
</style>

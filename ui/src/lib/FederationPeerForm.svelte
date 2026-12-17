<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import type { Peer } from '#lib/federation-peers.ts';

  /** The settings wire shape, camelCase as the daemon sends it (spec S29). */
  type FederationSettings = { federationDefaultLevel?: unknown };

  /**
   * The field names the daemon prefixes its refusals with. Every message that starts with
   * one of these followed by `: ` is also a pointer at an input (spec S26).
   */
  const FIELDS = ['label', 'signingKey', 'transportKey', 'endpoint', 'address', 'level'] as const;
  type FieldName = (typeof FIELDS)[number];

  let {
    open = $bindable(false),
    onadded
  }: { open?: boolean; onadded?: (peer: Peer) => void } = $props();

  /** Native `<dialog>`, same convention as `FederationPanel.svelte`: modal, inert behind. */
  let dialog = $state<HTMLDialogElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  /** Element focused before the form opened; focus returns there when it closes. */
  let returnTo: HTMLElement | null = null;

  // Five fields and NO fingerprint: the daemon derives it from the signing key, and a
  // caller who could type one could register a key under a fingerprint it does not hash
  // to -- the exact lie the registry refuses to load. When a peer is already registered
  // the 409 message carries the fingerprint, which is what the person who pasted the
  // wrong key actually needs (spec S24, S27).
  //
  // Signing and transport stay two separate fields on purpose. Pasting the transport key
  // into the signing slot is the mistake a human makes, and the daemon names it: "signing
  // key has no nodekey: prefix; that is a transportKey and it belongs in transportKey".
  // A single combined field would destroy that sentence (spec S25).
  let label = $state('');
  let signingKey = $state('');
  let transportKey = $state('');
  let endpoint = $state('');
  /**
   * The peer's tailcat address, optional. Secret in practice, so nothing reads it back: the
   * console sends it once and the list only ever reports whether one exists.
   */
  let address = $state('');
  /** Empty means "use the daemon's default": the field is omitted, not sent empty (S29). */
  let level = $state('');
  /**
   * The authorization code that authorizes THIS write from a paired device.
   *
   * The daemon asks for one on the federation writes made from a remote console and never on the
   * operator's own machine, so the field is rendered only where `companion.remote` (see the markup
   * below). Empty is a legitimate submit: the daemon's 401 says what is missing and where to create
   * it, and that sentence is shown verbatim -- a client-side refusal would say it worse.
   */
  let code = $state('');

  let submitting = $state(false);
  /** The daemon's sentence, exactly as it arrived. Never reworded (spec S26). */
  let error = $state('');
  /** The field the daemon named, so the input it points at can be marked (spec S26). */
  let invalidField = $state<FieldName | null>(null);
  /** The status, so a 409 can be shown as a conflict and never as a chance to overwrite. */
  let status = $state(0);

  /** The daemon's default level, or `null` while this console does not know it (S21). */
  let defaultLevel = $state<string | null>(null);
  /** False until the settings read has answered: "not read yet" is not "cannot read". */
  let defaultLevelAsked = $state(false);

  const levelHint = $derived(
    defaultLevel !== null
      ? t('federation.peer.form.level.hint', { level: levelWord(defaultLevel) })
      : defaultLevelAsked
        ? t('federation.peer.form.level.hint.unknown')
        : t('federation.peer.form.level.hint.reading')
  );

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // A refusal from the last attempt describes a submit that is now over. The values
      // stay, so a second try does not start from an empty form.
      error = '';
      invalidField = null;
      status = 0;
      dialog.showModal();
      // Focus enters the form. The heading, not the first input, so a screen reader says
      // what was opened before it starts reading fields.
      heading?.focus();
      void loadDefaultLevel();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  /**
   * Escape closes a modal dialog and closing restores focus, but a programmatic `close()`
   * is not guaranteed to. Doing it here keeps "focus returns to the trigger" true whichever
   * path closed the form.
   */
  function handleDialogClose() {
    const target = returnTo;
    returnTo = null;
    open = false;
    target?.focus();
  }

  async function loadDefaultLevel() {
    defaultLevelAsked = false;
    defaultLevel = null;
    try {
      const response = await companion.getSettings();
      const value = (response.settings as FederationSettings | undefined)?.federationDefaultLevel;
      // `undefined` is "this console does not know", never `read`: inventing a default
      // would tell the operator the daemon will grant a level it never stated (spec S21).
      defaultLevel = typeof value === 'string' ? value : null;
    } catch {
      defaultLevel = null;
    } finally {
      defaultLevelAsked = true;
    }
  }

  /**
   * The backend's own error text out of the body the console client hands back.
   *
   * A refusal arrives as `{ "error": "…" }`, and the client surfaces that body as
   * `ApiError.message`. The reader needs the sentence, not the JSON envelope around it, so
   * the envelope is unwrapped when it parses and anything else -- a transport failure, a
   * proxy page, an empty body -- is shown exactly as it arrived. Nothing here substitutes a
   * generic sentence for what the daemon said (spec S26).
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
   * The field a refusal names, or `null`.
   *
   * `label: a peer needs a label` names the field; extracting the name to point at the input
   * is not paraphrasing the message, and the sentence itself is still shown untouched (spec
   * S26). A 409 names no field: it says the peer is already registered, which is not one
   * input's fault.
   */
  function fieldNamedIn(message: string): FieldName | null {
    return FIELDS.find((field) => message.startsWith(field + ': ')) ?? null;
  }

  /** Hint id, plus the daemon's message when the daemon pointed at this field (S26). */
  function describedBy(field: FieldName, hintId: string): string {
    return invalidField === field ? hintId + ' federation-peer-error' : hintId;
  }

  function levelWord(value: string): string {
    if (value === 'read') return t('federation.level.read');
    if (value === 'write') return t('federation.level.write');
    return value; // a level this console does not know keeps its raw spelling
  }

  function reset() {
    label = '';
    signingKey = '';
    transportKey = '';
    endpoint = '';
    address = '';
    level = '';
    code = '';
    error = '';
    invalidField = null;
    status = 0;
  }

  async function submit() {
    if (submitting) return;
    submitting = true;
    error = '';
    invalidField = null;
    status = 0;
    try {
      const body: Record<string, string> = {
        label,
        signingKey,
        transportKey,
        endpoint
      };
      // Empty means "this peer has no address", and the daemon models that absence as a
      // real state: a peer without one is reachable over direct HTTP only. An empty string
      // would instead be sent as an address and refused by name (a tailcat address starts
      // with "tcp"), so the field is omitted when nothing was typed.
      if (address.trim() !== '') body.address = address;

      // Empty means "the daemon's default". An empty string would be sent as a level and
      // refused by name, so the field is omitted instead: absence is what asks for the
      // default (spec S29).
      if (level !== '') body.level = level;

      // The code belongs to the remote surface: it authorizes this one write from a paired device,
      // and the local console -- the operator's own machine -- is never asked for one. An empty box
      // sends nothing, so the daemon answers 401 with the sentence that says a code is required and
      // where to create it; nothing here refuses the submit first.
      if (companion.remote && code.trim() !== '') body.code = code.trim();

      const peer = await companion.request<Peer>('/api/federation/peers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });

      // 201 carries the peer in the same shape as one row of the list, so the page appends
      // it instead of re-reading the registry: the counters and the active filter are
      // derived from that list and follow on their own (spec S28, T11).
      reset();
      open = false;
      onadded?.(peer);
    } catch (cause) {
      // Shown as it arrived. A 400 also marks the field it names; a 409 keeps its own
      // sentence, fingerprint included, and this form offers no way to overwrite the peer
      // it names -- replacing one is a remove and a deliberate second add (spec S26, S27).
      error = backendText(errorMessage(cause));
      invalidField = fieldNamedIn(error);
      status = cause instanceof ApiError ? cause.status : 0;
    } finally {
      submitting = false;
    }
  }

  $effect(() => { $langStore; });
</script>

<dialog
  class="sheet peer-form"
  bind:this={dialog}
  aria-modal="true"
  aria-labelledby="federation-peer-form-title"
  onclose={handleDialogClose}
  oncancel={(event) => {
    event.preventDefault();
    open = false;
  }}
>
  <div class="sheet-grip" aria-hidden="true"></div>
  <header class="sheet-head">
    <div class="head-copy">
      <span class="eyebrow">{t('federation.peer.form.eyebrow')}</span>
      <h2 id="federation-peer-form-title" tabindex="-1" bind:this={heading}>{t('federation.peer.form.title')}</h2>
    </div>
    <button
      type="button"
      class="btn btn-ghost btn-icon"
      aria-label={t('federation.peer.form.close.aria')}
      onclick={() => (open = false)}
    ><Icon name="close" /></button>
  </header>

  <form
    id="federation-peer-form"
    class="sheet-body scroll"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
  >
    <!-- `novalidate` on purpose, with `required` still on the inputs: the daemon is the one
         that names the field AND the mistake in the same sentence, and a native browser
         bubble would replace that sentence with wording this form never shows (spec S26).
         The `required` attribute stays so assistive technology announces the fields as
         required. -->
    <p class="intro">{t('federation.peer.form.intro')}</p>

    {#if error !== ''}
      <div class="blocked" role="alert">
        <strong>{t('federation.peer.form.error.title')}</strong>
        <!-- The daemon's sentence, verbatim and untranslated (spec S26). Marking the field
             it names happens beside it; this text is never edited to say it better. -->
        <code class="mono backend" id="federation-peer-error">{error}</code>
        {#if status === 409}
          <!-- Said once, and never as a control: a peer is not overwritten, so removing it
               and registering it again is the visible decision this form will not take for
               the operator (spec S27). -->
          <p>{t('federation.peer.form.conflict')}</p>
        {/if}
      </div>
    {/if}

    <div class="field">
      <label for="federation-peer-label">{t('federation.peer.form.label.label')}</label>
      <input
        id="federation-peer-label"
        class="input"
        type="text"
        bind:value={label}
        required
        autocomplete="off"
        aria-invalid={invalidField === 'label'}
        aria-describedby={describedBy('label', 'federation-peer-label-hint')}
      />
      <p class="hint" id="federation-peer-label-hint">{t('federation.peer.form.label.hint')}</p>
    </div>

    <div class="field">
      <label for="federation-peer-signing-key">{t('federation.peer.form.signingKey.label')}</label>
      <input
        id="federation-peer-signing-key"
        class="input mono"
        type="text"
        bind:value={signingKey}
        required
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        aria-invalid={invalidField === 'signingKey'}
        aria-describedby={describedBy('signingKey', 'federation-peer-signing-key-hint')}
      />
      <p class="hint" id="federation-peer-signing-key-hint">{t('federation.peer.form.signingKey.hint')}</p>
    </div>

    <div class="field">
      <label for="federation-peer-transport-key">{t('federation.peer.form.transportKey.label')}</label>
      <input
        id="federation-peer-transport-key"
        class="input mono"
        type="text"
        bind:value={transportKey}
        required
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        aria-invalid={invalidField === 'transportKey'}
        aria-describedby={describedBy('transportKey', 'federation-peer-transport-key-hint')}
      />
      <p class="hint" id="federation-peer-transport-key-hint">{t('federation.peer.form.transportKey.hint')}</p>
    </div>

    <div class="field">
      <label for="federation-peer-endpoint">{t('federation.peer.form.endpoint.label')}</label>
      <input
        id="federation-peer-endpoint"
        class="input"
        type="text"
        bind:value={endpoint}
        required
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        placeholder={t('federation.peer.form.endpoint.placeholder')}
        aria-invalid={invalidField === 'endpoint'}
        aria-describedby={describedBy('endpoint', 'federation-peer-endpoint-hint')}
      />
      <p class="hint" id="federation-peer-endpoint-hint">{t('federation.peer.form.endpoint.hint')}</p>
    </div>

    <div class="field">
      <label for="federation-peer-address">{t('federation.peer.form.address.label')}</label>
      <!-- Mono like the two keys, and no `required`: this field is optional, and the daemon
           refuses a wrong one by name (`address: a tailcat address starts with "tcp" …`),
           which the alert above shows verbatim while this input is marked. -->
      <input
        id="federation-peer-address"
        class="input mono"
        type="text"
        bind:value={address}
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        aria-invalid={invalidField === 'address'}
        aria-describedby={describedBy('address', 'federation-peer-address-hint')}
      />
      <p class="hint" id="federation-peer-address-hint">{t('federation.peer.form.address.hint')}</p>
    </div>

    <div class="field">
      <label for="federation-peer-level">{t('federation.peer.form.level.label')}</label>
      <select
        id="federation-peer-level"
        class="input"
        bind:value={level}
        aria-invalid={invalidField === 'level'}
        aria-describedby={describedBy('level', 'federation-peer-level-hint')}
      >
        <!-- Empty is the default, and it is a real choice rather than a missing answer:
             the daemon applies its own level only when the request omits one (spec S29). -->
        <option value="">{t('federation.peer.form.level.default')}</option>
        <option value="read">{t('federation.level.read')}</option>
        <option value="write">{t('federation.level.write')}</option>
      </select>
      <!-- What "the default" currently is, read from the daemon instead of assumed. When it
           cannot be read the hint says so rather than naming a level nobody chose (S21). -->
      <p class="hint" id="federation-peer-level-hint">{levelHint}</p>
    </div>

    <!-- Rendered on the remote console only: the daemon asks a paired device for a code on this
         write and never asks the operator's own machine. Mono, because the code is read from a
         screen on the other computer and typed here. Not `required`: an empty box submits, and
         the daemon's own 401 -- «a code is required… create one on the computer and type it
         here» -- is the refusal shown, verbatim like every other one on this form. -->
    {#if companion.remote}
      <div class="field">
        <label for="federation-peer-code">{t('federation.code.label')}</label>
        <input
          id="federation-peer-code"
          class="input mono"
          type="text"
          bind:value={code}
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby="federation-peer-code-hint"
        />
        <p class="hint" id="federation-peer-code-hint">{t('federation.code.hint')}</p>
      </div>
    {/if}
  </form>

  <footer class="sheet-foot">
    <button type="button" class="btn" onclick={() => (open = false)}>{t('federation.peer.form.cancel')}</button>
    <button
      type="submit"
      form="federation-peer-form"
      class="btn btn-primary"
      disabled={submitting}
      aria-busy={submitting}
    >{submitting ? t('federation.peer.form.pending') : t('federation.peer.form.submit')}</button>
  </footer>
</dialog>

<style>
  .head-copy {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: calc(4px * var(--dens));
  }

  .head-copy h2:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  .intro {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-2);
    max-width: 70ch;
  }

  .field {
    display: grid;
    gap: calc(6px * var(--dens));
  }

  .field label {
    font-size: 0.85rem;
    font-weight: 600;
  }

  .hint {
    margin: 0;
    font-size: 0.78rem;
    color: var(--text-2);
  }

  /* A marked field is the daemon's message pointed at the input it named: the border marks
     the field, the sentence itself stays in the alert above, untouched (spec S26). */
  .field .input[aria-invalid='true'] {
    border-color: var(--danger);
    box-shadow: 0 0 0 3px var(--danger-soft);
  }

  .backend {
    display: block;
    padding: calc(6px * var(--dens)) calc(8px * var(--dens));
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    color: var(--text-2);
    font-size: 0.76rem;
    overflow-wrap: anywhere;
  }

  /* A refusal is the daemon's answer, not a transport shape this console invented: the same
     block the settings panel uses for the same event. */
  .blocked {
    display: grid;
    gap: calc(6px * var(--dens));
    justify-items: start;
    padding: calc(12px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: 0.84rem;
  }

  .blocked p {
    margin: 0;
    color: var(--text-2);
  }

  .btn[aria-busy='true'] {
    cursor: progress;
  }
</style>

<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import type { Settings } from '#lib/types.ts';

  /**
   * `GET /api/federation/identity`, with the backend's exact JSON names (spec S17).
   *
   * `fingerprint` and `publicKey` are PRESENT and `null` when this daemon has no identity,
   * never absent: an absent key cannot be told apart from a value nobody read, so the type
   * keeps `null` (spec S21). `restartRequired` is the daemon's own admission that the
   * setting and the bound listener disagree (spec S18), and `listening` only means the
   * listener bound at startup -- it is not a liveness probe (spec S22).
   */
  type FederationIdentity = {
    fingerprint: string | null;
    publicKey: string | null;
    address: string;
    listening: boolean;
    restartRequired: boolean;
    reason: string | null;
  };

  /**
   * The settings wire shape: the console's `Settings` plus the federation fields the daemon
   * sends in camelCase (snake_case here would read as `undefined` and start the switch off
   * in silence -- the most expensive failure of this delivery).
   *
   * Both are `unknown` on purpose: this panel only draws a control when the payload
   * actually carried a boolean, because `undefined` is "I do not know" and not `false`
   * (spec S21).
   */
  type FederationSettings = Settings & {
    federationEnabled?: unknown;
    federationDefaultLevel?: unknown;
  };

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  /** Element focused before the panel opened; focus returns there when it closes. */
  let returnTo: HTMLElement | null = null;

  let identity = $state<FederationIdentity | null>(null);
  let identityError = $state('');

  /** The settings document exactly as read, plus the raw federation field. */
  let settings = $state<Settings | null>(null);
  /** False until the settings request has answered one way or another: "not read yet" and
   * "read, and the field was absent" are different statements (spec S21). */
  let settingsLoaded = $state(false);
  let settingsError = $state('');

  /** The value the daemon last confirmed. `null` = this console does not know it (S21). */
  let enabled = $state<boolean | null>(null);
  /** What the switch shows. Only differs from `enabled` while a save is in flight or failed. */
  let draftEnabled = $state(false);
  let saving = $state(false);
  let saved = $state(false);
  /** The daemon's own refusal text, exactly as it arrived (spec S23). */
  let saveError = $state('');

  /** The default level for peers registered from now on; `null` = not known (spec S21). */
  let defaultLevel = $state<string | null>(null);
  /** What the select shows. Only differs from `defaultLevel` while saving or after a refusal. */
  let draftLevel = $state('read');
  let savingLevel = $state(false);
  let savedLevel = $state(false);
  /** The daemon's own refusal text for the level, exactly as it arrived (spec S23). */
  let levelError = $state('');

  /** Copy outcome, shown next to the values. Deliberately not a live region. */
  let copyNote = $state('');
  let fingerprintEl = $state<HTMLElement | null>(null);
  let publicKeyEl = $state<HTMLElement | null>(null);

  const fingerprint = $derived(identity?.fingerprint ?? null);
  const publicKey = $derived(identity?.publicKey ?? null);
  /** Only the daemon may say the change has not applied yet (spec S18). */
  const restartRequired = $derived(identity?.restartRequired === true);
  const describedBy = $derived(
    restartRequired ? 'federation-enabled-hint federation-enabled-restart' : 'federation-enabled-hint'
  );

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      // Spec S16: focus enters the panel. The heading, not the close button, so a screen
      // reader announces what was opened before it offers the way out.
      heading?.focus();
      void loadAll();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  /**
   * The browser closes a modal dialog with Escape, and closing restores focus, but a
   * programmatic `close()` is not guaranteed to restore it. Doing it here makes the
   * "focus returns to the trigger" rule independent of which path closed the panel.
   */
  function handleDialogClose() {
    const target = returnTo;
    returnTo = null;
    open = false;
    target?.focus();
  }

  async function loadAll() {
    copyNote = '';
    saved = false;
    saveError = '';
    savedLevel = false;
    levelError = '';
    await Promise.all([loadIdentity(), loadSettings()]);
  }

  async function loadIdentity() {
    identityError = '';
    try {
      identity = await companion.request<FederationIdentity>('/api/federation/identity');
    } catch (cause) {
      identity = null;
      identityError = errorMessage(cause);
    }
  }

  async function loadSettings() {
    settingsLoaded = false;
    settingsError = '';
    try {
      const response = await companion.getSettings();
      applySettings(response.settings ?? null);
    } catch (cause) {
      // The same rule as an absent field: a failed read is "I do not know", and painting it
      // as an off switch would state something nobody chose (spec S21).
      settingsError = errorMessage(cause);
      applySettings(null);
    } finally {
      settingsLoaded = true;
    }
  }

  /** Take the daemon's answer as the truth, including "the field is not there". */
  function applySettings(next: Settings | null) {
    settings = next;
    const raw = next as FederationSettings | null;
    const value = raw?.federationEnabled;
    enabled = typeof value === 'boolean' ? value : null;
    draftEnabled = enabled === true;
    const level = raw?.federationDefaultLevel;
    defaultLevel = typeof level === 'string' ? level : null;
    draftLevel = defaultLevel === 'write' ? 'write' : 'read';
  }

  /**
   * Save the switch.
   *
   * `federationDefaultLevel` travels unchanged on this path even though this panel now
   * renders it: a save is about one control, and omitting the other field would let the
   * daemon's default rewrite a stored choice from a screen that was not asked about it
   * (spec S29).
   */
  async function saveEnabled() {
    if (settings === null || saving) return;
    const next = draftEnabled;
    saving = true;
    saved = false;
    saveError = '';
    try {
      const payload: FederationSettings = { ...settings };
      payload.federationEnabled = next;
      const level = (settings as FederationSettings).federationDefaultLevel;
      // Carried through, never invented: this save is about the switch, so the level keeps
      // whatever the daemon last confirmed (spec S29).
      if (typeof level === 'string') payload.federationDefaultLevel = level;
      // The project's own settings path, not a hand-rolled fetch: same route, same client,
      // same error shape as the settings page.
      const response = await companion.saveSettings(payload);
      applySettings(response.settings ?? null);
      // Re-read the identity AFTER the write, so the restart note reflects what the daemon
      // now says instead of what this panel expected it to say (spec S18).
      await loadIdentity();
      saved = true;
    } catch (cause) {
      // Settings 400s are PLAIN TEXT (spec S23): shown exactly as they arrived, never parsed
      // as JSON and never replaced with a sentence this console invented. Nothing was
      // stored, so the switch goes back to the value the daemon last confirmed.
      saveError = errorMessage(cause);
      draftEnabled = enabled === true;
    } finally {
      saving = false;
    }
  }

  /**
   * Save the default level for peers registered from now on.
   *
   * Rendered again because the setting finally has a consumer: the enrolment form offers
   * "use the default", so this control answers a question that screen can actually ask.
   * Spec S29 reverts the S19 omission, which existed only because nothing applied the value
   * to a new peer. What it grants is narrow on purpose: peers registered after the save,
   * never a peer that already exists. A default that rewrites rows is a silent permission
   * change, so it is not offered as one.
   */
  async function saveLevel() {
    if (settings === null || savingLevel) return;
    const next = draftLevel;
    savingLevel = true;
    savedLevel = false;
    levelError = '';
    try {
      const payload: FederationSettings = { ...settings };
      payload.federationDefaultLevel = next;
      // The same echo in the other direction: this save is about the level, so the switch
      // travels as the daemon last confirmed it instead of being reset by a payload that
      // omitted it.
      if (enabled !== null) payload.federationEnabled = enabled;
      const response = await companion.saveSettings(payload);
      applySettings(response.settings ?? null);
      savedLevel = true;
    } catch (cause) {
      // Plain text, verbatim (spec S23). Nothing was stored, so the select goes back to the
      // value the daemon last confirmed.
      levelError = errorMessage(cause);
      draftLevel = defaultLevel === 'write' ? 'write' : 'read';
    } finally {
      savingLevel = false;
    }
  }

  /**
   * Copy a value with the plain clipboard API only.
   *
   * `navigator.clipboard` throws outright outside a secure context, so the failure path is
   * the common path on a LAN address: it selects the text (one keystroke away from a manual
   * copy) and says the copy did not happen. It never claims success it did not get.
   */
  async function copy(value: string, element: HTMLElement | null) {
    copyNote = '';
    try {
      await navigator.clipboard.writeText(value);
      copyNote = t('federation.panel.copied');
    } catch {
      selectText(element);
      copyNote = t('federation.panel.copy.failed');
    }
  }

  function selectText(element: HTMLElement | null) {
    if (element === null || typeof window === 'undefined') return;
    const selection = window.getSelection();
    if (selection === null) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  $effect(() => { $langStore; });
</script>

<dialog
  class="sheet panel"
  bind:this={dialog}
  aria-modal="true"
  aria-labelledby="federation-panel-title"
  onclose={handleDialogClose}
  oncancel={(event) => {
    event.preventDefault();
    open = false;
  }}
>
  <div class="sheet-grip" aria-hidden="true"></div>
  <header class="sheet-head">
    <div class="head-copy">
      <span class="eyebrow">{t('federation.panel.eyebrow')}</span>
      <!-- The panel's accessible name, and where focus lands on open: tabindex="-1" makes
           it focusable programmatically without adding the heading to the tab order. -->
      <h2 id="federation-panel-title" tabindex="-1" bind:this={heading}>{t('federation.panel.title')}</h2>
    </div>
    <button
      type="button"
      class="btn btn-ghost btn-icon"
      aria-label={t('federation.panel.close.aria')}
      onclick={() => (open = false)}
    ><Icon name="close" /></button>
  </header>

  <div class="sheet-body scroll">
    <section class="block" aria-labelledby="federation-identity">
      <h3 id="federation-identity">{t('federation.panel.identity.title')}</h3>

      {#if identityError}
        <div class="blocked" role="alert">
          <strong>{t('federation.panel.error.title')}</strong>
          <p>{t('federation.panel.error.body')}</p>
          <!-- The daemon's own text, untranslated: it is data the reader may need to search
               for, like `hint` and `reason` on the peer list. -->
          <code class="mono backend">{identityError}</code>
          <button type="button" class="btn btn-sm" onclick={() => void loadIdentity()}>{t('federation.retry')}</button>
        </div>
      {:else if identity === null}
        <p class="muted">{t('federation.panel.loading')}</p>
      {:else}
        {#if fingerprint !== null && publicKey !== null}
          <div class="value">
            <div class="value-copy">
              <span class="label">{t('federation.panel.fingerprint.label')}</span>
              <code class="mono full" bind:this={fingerprintEl}>{fingerprint}</code>
              <span class="hint">{t('federation.panel.fingerprint.hint')}</span>
            </div>
            <button
              type="button"
              class="btn btn-sm copy"
              aria-label={t('federation.panel.copy.aria', { label: t('federation.panel.fingerprint.label') })}
              onclick={() => void copy(fingerprint, fingerprintEl)}
            ><Icon name="copy" size={14} />{t('federation.panel.copy')}</button>
          </div>

          <div class="value">
            <div class="value-copy">
              <span class="label">{t('federation.panel.publicKey.label')}</span>
              <code class="mono full" bind:this={publicKeyEl}>{publicKey}</code>
              <span class="hint">{t('federation.panel.publicKey.hint')}</span>
            </div>
            <button
              type="button"
              class="btn btn-sm copy"
              aria-label={t('federation.panel.copy.aria', { label: t('federation.panel.publicKey.label') })}
              onclick={() => void copy(publicKey, publicKeyEl)}
            ><Icon name="copy" size={14} />{t('federation.panel.copy')}</button>
          </div>
        {:else}
          <!-- Both are shown together because they answer different questions: the
               fingerprint is what the other node uses to recognise you, the public key is
               what it copies into its registry. Showing one forces the operator to ask for
               the other out of band (spec S17). -->
          <p class="notice">{t('federation.panel.noIdentity')}</p>
          {#if identity.reason !== null}
            <!-- The daemon's reason, verbatim: translated it would drift from the text in
                 the logs (spec S8/S21). -->
            <code class="mono backend">{identity.reason}</code>
          {/if}
        {/if}

        {#if copyNote !== ''}
          <!-- Short and not a live region: a copy is a direct response to a press, and an
               announcement would interrupt whatever the reader is on. -->
          <p class="copy-note">{copyNote}</p>
        {/if}

        <dl class="pairs">
          <div>
            <dt>{t('federation.panel.address.label')}</dt>
            <dd><code class="mono full">{identity.address}</code></dd>
          </div>
          <div>
            <dt>{t('federation.panel.listening.label')}</dt>
            <dd>{identity.listening ? t('federation.panel.listening.bound') : t('federation.panel.listening.unbound')}</dd>
          </div>
        </dl>
        <!-- Spec S22: the flag is set at startup and never cleared, so it is never worded as
             "running" or "alive". The hint says exactly what the flag can and cannot mean. -->
        <p class="hint">{t('federation.panel.listening.hint')}</p>
      {/if}
    </section>

    <section class="block" aria-labelledby="federation-switch">
      <h3 id="federation-switch">{t('federation.panel.enabled.title')}</h3>

      {#if settingsError !== ''}
        <!-- A failed settings read is not an off switch: this console has no value, and
             drawing one would teach the operator a setting nobody chose (spec S21). -->
        <div class="blocked" role="alert">
          <strong>{t('federation.panel.settings.error.title')}</strong>
          <p>{t('federation.panel.settings.failed.body')}</p>
          <code class="mono backend">{settingsError}</code>
          <button type="button" class="btn btn-sm" onclick={() => void loadSettings()}>{t('federation.retry')}</button>
        </div>
      {:else if !settingsLoaded}
        <p class="muted">{t('federation.panel.loading')}</p>
      {:else if enabled === null}
        <!-- The field was absent from the payload. `undefined` is "I do not know", and an
             absent field painted as `false` lies in the direction nobody audits: nobody
             checks a switch that is already off (spec S21). -->
        <div class="blocked" role="alert">
          <strong>{t('federation.panel.settings.error.title')}</strong>
          <p>{t('federation.panel.settings.absent.body')}</p>
        </div>
      {:else}
        <label class="switch-field">
          <input
            type="checkbox"
            bind:checked={draftEnabled}
            disabled={saving || savingLevel}
            aria-describedby={describedBy}
            onchange={() => void saveEnabled()}
          />
          <span>{t('federation.panel.enabled.label')}</span>
        </label>
        <p class="hint" id="federation-enabled-hint">{t('federation.panel.enabled.hint')}</p>

        {#if restartRequired}
          <!-- Only the daemon's `restartRequired` puts this note here, and it is re-read
               after every successful save: while it is shown, the switch is a request, not
               something that already happened (spec S18). -->
          <p class="restart" id="federation-enabled-restart">
            <Icon name="alert" size={14} />{t('federation.panel.restart.required')}
          </p>
        {/if}

        {#if saving}
          <p class="hint">{t('federation.panel.saving')}</p>
        {:else if saved}
          <p class="hint">{t('federation.panel.saved')}</p>
        {/if}

        {#if saveError !== ''}
          <div class="blocked" role="alert">
            <strong>{t('federation.panel.save.error.title')}</strong>
            <!-- Plain text, verbatim (spec S23). No JSON.parse: this body is not JSON, and a
                 parse would replace the sentence that says what to fix. -->
            <code class="mono backend">{saveError}</code>
          </div>
        {/if}

        <!-- The default level is rendered again because it finally has a consumer: the
             enrolment form's empty level means "use this", so this control changes an
             answer some other screen is waiting for (spec S29 reverts S19). Both controls
             are disabled while either save is in flight, so two writes cannot race and
             leave one of the two fields describing a value nobody chose. -->
        <h4 class="sub">{t('federation.panel.level.title')}</h4>
        {#if defaultLevel === null}
          <!-- An absent field is not `read`: nobody chose that value, and a select showing
               `read` would state a default this console never read (spec S21). -->
          <div class="blocked" role="alert">
            <strong>{t('federation.panel.settings.error.title')}</strong>
            <p>{t('federation.panel.level.absent.body')}</p>
          </div>
        {:else}
          <div class="field">
            <label for="federation-default-level">{t('federation.panel.level.label')}</label>
            <select
              id="federation-default-level"
              class="input"
              bind:value={draftLevel}
              disabled={savingLevel || saving}
              aria-describedby="federation-default-level-hint"
              onchange={() => void saveLevel()}
            >
              <option value="read">{t('federation.level.read')}</option>
              <option value="write">{t('federation.level.write')}</option>
            </select>
            <!-- What this does NOT do is as important as what it does: it applies to peers
                 registered from now on and never rewrites the level of one that exists. -->
            <p class="hint" id="federation-default-level-hint">{t('federation.panel.level.hint')}</p>
            {#if savingLevel}
              <p class="hint">{t('federation.panel.saving')}</p>
            {:else if savedLevel}
              <p class="hint">{t('federation.panel.saved')}</p>
            {/if}
            {#if levelError !== ''}
              <div class="blocked" role="alert">
                <strong>{t('federation.panel.level.error.title')}</strong>
                <!-- Plain text, verbatim (spec S23): the same rule as the switch above. -->
                <code class="mono backend">{levelError}</code>
              </div>
            {/if}
          </div>
        {/if}
      {/if}
    </section>
  </div>

  <footer class="sheet-foot">
    <button type="button" class="btn btn-primary" onclick={() => (open = false)}>{t('federation.panel.done')}</button>
  </footer>
</dialog>

<style>
  .panel {
    padding: 0;
  }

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

  .block {
    display: grid;
    gap: calc(10px * var(--dens));
    padding: calc(16px * var(--dens));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
  }

  .block h3 {
    margin: 0;
    font-size: 0.95rem;
  }

  /* A second control inside the same block: the default level is part of "federation on
     this daemon" but is not the same decision, so it is separated without pretending to be
     its own card. */
  .sub {
    margin: calc(4px * var(--dens)) 0 0;
    padding-top: calc(12px * var(--dens));
    border-top: 1px solid var(--border);
    font-size: 0.88rem;
  }

  .value {
    display: flex;
    align-items: flex-start;
    gap: calc(10px * var(--dens));
    min-width: 0;
  }

  .value-copy {
    display: grid;
    gap: calc(3px * var(--dens));
    min-width: 0;
    flex: 1;
  }

  .label {
    font-size: 0.78rem;
    font-weight: 650;
    color: var(--text-2);
  }

  /* Both values are shown in full and wrap instead of truncating: a shortened key cannot be
     copied into a registry, and the copy control is the whole point (spec S17). */
  .full {
    font-size: 0.76rem;
    overflow-wrap: anywhere;
    user-select: all;
    color: var(--text);
  }

  .copy {
    flex: none;
  }

  .copy-note {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-2);
  }

  .hint {
    margin: 0;
    font-size: 0.78rem;
    color: var(--text-2);
  }

  .pairs {
    display: grid;
    gap: calc(8px * var(--dens));
    margin: 0;
  }

  .pairs div {
    display: grid;
    gap: calc(2px * var(--dens));
  }

  .pairs dt {
    font-size: 0.76rem;
    color: var(--text-2);
  }

  .pairs dd {
    margin: 0;
    font-size: 0.86rem;
  }

  /* The switch is a real checkbox with a visible label and a 44px hit area. */
  .switch-field {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    min-height: 44px;
    cursor: pointer;
    font-weight: 600;
  }

  .switch-field input {
    flex: none;
    width: 20px;
    height: 20px;
    margin: 0;
    accent-color: var(--accent);
  }

  .switch-field input:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  /* A request, not a result: the note has to read as "not yet", so it is not a success
     chip and it is not coloured like one. */
  .restart {
    display: flex;
    align-items: flex-start;
    gap: calc(6px * var(--dens));
    margin: 0;
    padding-left: calc(10px * var(--dens));
    border-left: 2px solid var(--accent-line);
    color: var(--text);
    font-size: 0.8rem;
  }

  .notice {
    margin: 0;
    font-size: 0.86rem;
  }

  /* Backend text and reads that could not be made: the same shape, because both are the
     console saying what it could not get, never what it assumed. */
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

  .backend {
    display: block;
    padding: calc(6px * var(--dens)) calc(8px * var(--dens));
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    color: var(--text-2);
    font-size: 0.76rem;
    overflow-wrap: anywhere;
  }
</style>

<!--
  The authorization code (feature federation-authorize-block).

  A remote client may invite, accept and remove, but each of those writes needs a code an admin
  types in on the other device, the way pairing works. This sheet is the half that issues it.

  Two things the screen must say, or the reader will get a 401 they cannot interpret:

  1. WHICH operation the code is for. The daemon ties the code to one of invite/accept/remove and
     redeems it only for that one.
  2. That it is SPENT when used. A code is one use. Someone who reads it as a reusable password
     will try it twice and see a refusal that says nothing about why.
-->
<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import {
    FEDERATION_OPERATIONS,
    codeExpiry,
    isUnavailable,
    type AuthorizationCode,
    type FederationOperation
  } from '#lib/federation-invite.ts';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  let returnTo: HTMLElement | null = null;

  let operation = $state<FederationOperation>('invite');
  let issuing = $state(false);
  let issued = $state<AuthorizationCode | null>(null);
  let refusal = $state('');
  /**
   * True when the daemon cannot issue at all, as opposed to a request that went wrong. The two
   * 503s live here: no identity, or no transport key, and both are fixed elsewhere.
   */
  let unavailable = $state(false);
  let copied = $state(false);
  let now = $state(Date.now());

  $effect(() => {
    if (!open || issued === null) return;
    const timer = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(timer);
  });

  const expiry = $derived(issued === null ? null : codeExpiry(issued, now));

  function remainingText(): string {
    if (expiry === null || expiry.remainingMs === null) return t('federation.authorize.expiry.unknown');
    if (expiry.expired === true) return t('federation.authorize.expiry.expired');
    const totalMinutes = Math.max(0, Math.ceil(expiry.remainingMs / 60_000));
    return t('federation.authorize.expiry.minutes', { minutes: totalMinutes });
  }

  async function issue(): Promise<void> {
    issuing = true;
    refusal = '';
    unavailable = false;
    copied = false;
    try {
      issued = await companion.request<AuthorizationCode>('/api/federation/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operation })
      });
      now = Date.now();
    } catch (cause) {
      refusal = errorMessage(cause);
      unavailable = cause instanceof ApiError && isUnavailable(cause.status);
      issued = null;
    } finally {
      issuing = false;
    }
  }

  async function copy(): Promise<void> {
    if (issued === null) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      copied = true;
    } catch {
      copied = false;
      refusal = t('federation.authorize.copy.failed');
    }
  }

  /** A code belongs to one operation, so changing the choice discards the one on screen. */
  function choose(next: FederationOperation) {
    if (next === operation) return;
    operation = next;
    issued = null;
    refusal = '';
    copied = false;
  }

  function handleDialogClose(): void {
    open = false;
    returnTo?.focus();
    returnTo = null;
  }

  $effect(() => {
    if (open === true) {
      if (dialog !== null && !dialog.open) {
        returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();
      }
      heading?.focus();
    } else if (dialog !== null && dialog.open) {
      dialog.close();
    }
  });

  $effect(() => {
    if (open === true) return;
    issued = null;
    refusal = '';
    unavailable = false;
    copied = false;
  });

  /** The label of an operation. The code itself is never translated: it is a token. */
  function operationLabel(value: string): string {
    return t(`federation.authorize.operation.${value}`);
  }
</script>

<dialog
  class="sheet authorize"
  bind:this={dialog}
  aria-modal="true"
  aria-labelledby="federation-authorize-title"
  onclose={handleDialogClose}
  oncancel={(event) => {
    event.preventDefault();
    open = false;
  }}
>
  <div class="sheet-grip" aria-hidden="true"></div>
  <header class="sheet-head">
    <div class="head-copy">
      <span class="eyebrow">{t('federation.authorize.eyebrow')}</span>
      <h2 id="federation-authorize-title" tabindex="-1" bind:this={heading}>{t('federation.authorize.title')}</h2>
    </div>
    <button type="button" class="btn btn-ghost btn-icon" aria-label={t('federation.authorize.close.aria')} onclick={() => (open = false)}
      ><Icon name="close" /></button>
  </header>

  <div class="sheet-body scroll">
    <p class="intro">{t('federation.authorize.intro')}</p>

    <fieldset class="operations">
      <legend>{t('federation.authorize.operation.legend')}</legend>
      {#each FEDERATION_OPERATIONS as candidate (candidate)}
        <label class="option" class:on={operation === candidate}>
          <input
            type="radio"
            name="federation-authorize-operation"
            value={candidate}
            checked={operation === candidate}
            onchange={() => choose(candidate)} />
          <span class="option-text">
            <strong>{operationLabel(candidate)}</strong>
            <span class="muted">{t(`federation.authorize.operation.${candidate}.hint`)}</span>
          </span>
        </label>
      {/each}
    </fieldset>

    {#if refusal !== ''}
      <!-- role="status" for a 503: it is a precondition, not a failure of the request, and the
           step that clears it is elsewhere in the console. -->
      <div class="blocked" role={unavailable ? 'status' : 'alert'}>
        <strong>{t(unavailable ? 'federation.authorize.unavailable.title' : 'federation.authorize.error.title')}</strong>
        <code class="mono backend">{refusal}</code>
      </div>
    {/if}

    {#if issued === null}
      <div class="row">
        <button type="button" class="btn btn-primary" disabled={issuing} onclick={() => void issue()}>
          {issuing ? t('federation.authorize.issue.pending') : t('federation.authorize.issue.action')}
        </button>
      </div>
    {:else}
      <div class="code-block">
        <span class="code-label">{t('federation.authorize.code.label')}</span>
        <!-- The code as the daemon sent it, hyphen included: reformatting it produces a code
             the daemon cannot redeem. Monospace and large so it can be read aloud across a room. -->
        <output class="code mono" data-testid="authorization-code">{issued.code}</output>
        <span class="expiry" class:expired={expiry?.expired === true} class:unknown={expiry?.expired === null} data-testid="authorization-expiry">
          {remainingText()}
        </span>
      </div>

      <!-- The two facts that prevent the 401 nobody can read. Stated as conditions, not as
           warnings: "one use" and "this operation" are what the code IS. -->
      <ul class="rules">
        <li>{t('federation.authorize.rule.operation', { operation: operationLabel(issued.operation) })}</li>
        <li>{t('federation.authorize.rule.single')}</li>
        <li>{t('federation.authorize.rule.other')}</li>
      </ul>

      <div class="row">
        <button type="button" class="btn btn-primary" onclick={() => void copy()}>
          {copied ? t('federation.authorize.copy.done') : t('federation.authorize.copy.action')}
        </button>
        <button type="button" class="btn btn-ghost" onclick={() => void issue()}>{t('federation.authorize.issue.again')}</button>
      </div>
    {/if}
  </div>
</dialog>

<style>
  .operations {
    display: grid;
    gap: calc(8px * var(--dens));
    margin: 0 0 calc(16px * var(--dens));
    padding: 0;
    border: 0;
    min-width: 0;
  }

  .operations legend {
    padding: 0 0 calc(8px * var(--dens));
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .option {
    display: flex;
    gap: calc(10px * var(--dens));
    align-items: flex-start;
    padding: calc(10px * var(--dens));
    border: 1px solid var(--border-1);
    border-radius: 10px;
    cursor: pointer;
  }

  .option.on {
    border-color: var(--accent-ink);
    background: var(--accent-soft);
  }

  .option-text {
    display: grid;
    gap: calc(2px * var(--dens));
  }

  .option-text .muted {
    color: var(--text-2);
    font-size: 0.8125rem;
  }

  .code-block {
    display: grid;
    gap: calc(6px * var(--dens));
    justify-items: start;
    margin: 0 0 calc(16px * var(--dens));
    padding: calc(14px * var(--dens));
    border: 1px solid var(--border-1);
    border-radius: 12px;
    background: var(--surface);
  }

  .code-label {
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  /* Large and tracked out: this is read across a room and typed on another device. */
  .code {
    font-size: 1.75rem;
    letter-spacing: 0.12em;
    font-weight: 600;
  }

  .expiry {
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .expiry.expired {
    color: var(--danger-ink, #b3261e);
    font-weight: 600;
  }

  .expiry.unknown {
    font-style: italic;
  }

  .rules {
    display: grid;
    gap: calc(6px * var(--dens));
    margin: 0 0 calc(16px * var(--dens));
    padding-left: calc(18px * var(--dens));
    color: var(--text-2);
    font-size: 0.875rem;
  }
</style>

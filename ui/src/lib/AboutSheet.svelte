<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import { companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { toasts } from '#lib/toast.svelte.ts';
  import { certificateDownloadUrl, routeCertificateDownload, routeDetail, routeLabelKey, tlsRouteNeedsTrust } from '#lib/preferred-route.ts';
  import type { SettingsResponse } from './types.ts';

  let { open = $bindable(false) }: { open?: boolean } = $props();
  let dialog = $state<HTMLDialogElement | null>(null);
  let about = $state<SettingsResponse['about'] | null>(null);
  let loading = $state(false);
  let loadError = $state('');

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  });

  $effect(() => {
    if (!open || !companion.isAdmin) return;
    loading = true;
    loadError = '';
    void companion.getSettings()
      .then((settings) => (about = settings.about))
      .catch((error) => (loadError = errorMessage(error)))
      .finally(() => (loading = false));
  });

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toasts.show(t('about.copytoast', { label }), 'success');
    } catch {
      toasts.show(t('about.copyfail'), 'error');
    }
  }

  function close() {
    open = false;
  }

  const pageOrigin = typeof location === 'undefined' ? '' : location.origin;
  const certificateUrl = $derived(pageOrigin ? certificateDownloadUrl(pageOrigin) : '');
$effect(() => { $langStore; });
</script>

<dialog class="sheet about-sheet" bind:this={dialog} aria-labelledby="about-title" onclose={() => (open = false)} oncancel={(event) => { event.preventDefault(); close(); }} onclick={(event) => { if (event.target === dialog) close(); }}>
  <div class="sheet-grip" aria-hidden="true"></div>
  <header class="sheet-head">
    <div class="head-copy">
      <span class="eyebrow">Gentle Companion</span>
      <h2 id="about-title">{t('about.title')}</h2>
    </div>
    <button class="btn btn-ghost btn-icon" aria-label={t('about.close.aria')} onclick={close}><Icon name="close" /></button>
  </header>
  <div class="sheet-body scroll">
    <div class="status-row">
      <span class="dot {companion.connection}" aria-hidden="true"></span>
      <strong>{({ connecting: t('about.connection.connecting'), online: t('about.connection.online'), offline: t('about.connection.offline'), disconnected: t('about.connection.disconnected'), revoked: t('about.connection.revoked') })[companion.connection]}</strong>
      <span class="badge">{companion.version ? `v${companion.version}` : t('about.version.unavailable')}</span>
    </div>
    {#if companion.connectionError}
      <p class="error" role="alert">{companion.connectionError}</p>
      <button class="btn btn-sm" disabled={companion.connection === 'connecting'} onclick={() => companion.reconnect()}>{t('about.retry')}</button>
    {/if}
    {#if companion.routes.length}
      <section class="route-block" aria-labelledby="route-title">
        <h3 id="route-title">{t('connection.route.title')}</h3>
        <div class="route-options" role="radiogroup" aria-labelledby="route-title">
          <label class="route-option">
            <input type="radio" name="preferred-route" value="auto" checked={companion.preferredRoute === 'auto'} onchange={() => companion.setPreferredRoute('auto')} />
            <span class="route-copy"><strong>{t('connection.route.auto')}</strong><span class="hint">{t('connection.route.auto.hint')}</span></span>
          </label>
          {#each companion.routes as route (route.kind)}
            {@const certUrl = routeCertificateDownload(route, pageOrigin)}
            <label class="route-option">
              <input type="radio" name="preferred-route" value={route.kind} checked={companion.preferredRoute === route.kind} onchange={() => companion.setPreferredRoute(route.kind)} />
              <span class="route-copy">
                <strong>{t(routeLabelKey(route.kind))}</strong>
                {#if routeDetail(route)}<span class="route-detail mono">{routeDetail(route)}</span>{/if}
                {#if companion.usedRoute === route.kind}<span class="chip">{t('connection.route.status.used')}</span>{/if}
                {#if !route.available}<span class="chip warn" title={route.error}>{t('connection.route.status.off')}</span>{/if}
                {#if companion.failedRoutes.includes(route.kind)}<span class="chip warn">{t('connection.route.status.failed')}</span>{/if}
                {#if tlsRouteNeedsTrust(route, pageOrigin)}
                  <span class="route-cert">{t('connection.route.tls.trust')} <a href={certUrl} download="companion-cert.pem">{t('connection.route.tls.download')}</a></span>
                {/if}
              </span>
            </label>
          {/each}
        </div>
        {#if companion.routes.length === 1}
          <p class="hint">{t('connection.route.only_direct')}</p>
        {/if}
        {#if companion.routeFallback}
          <p class="route-notice" role="status">{t(companion.routes.find((route) => route.kind === companion.routeFallback?.preferred)?.available === false ? 'connection.route.fallback.off' : 'connection.route.fallback', { preferred: t(routeLabelKey(companion.routeFallback.preferred)), used: t(routeLabelKey(companion.routeFallback.used)) })}</p>
        {/if}
        {#if companion.routeCertificateHint}
          <p class="route-notice" role="status">{t('connection.route.tls.failed')} <a href={certificateUrl} download="companion-cert.pem">{t('connection.route.tls.download')}</a></p>
        {/if}
        {#if companion.routeCorsHint}
          <p class="route-notice" role="status">{t('connection.route.cors.hint', { origin: companion.routeCorsHint })}</p>
        {/if}
      </section>
    {/if}
    {#if companion.isAdmin}
      {#if loading}<p class="muted">{t('about.loading')}</p>
      {:else if loadError}<p class="error" role="alert">{t('about.loaderror', { error: loadError })}</p>
      {:else if about}
        <dl class="details">
          {#each [
            { label: t('about.adminurl'), value: about.adminUrl },
            { label: t('about.deviceurl'), value: about.deviceUrl },
            { label: t('about.datadir'), value: about.dataDir },
            { label: t('about.tempdir'), value: about.tempDir }
          ] as item (item.label)}
            <div class="detail">
              <dt>{item.label}</dt>
              <dd><code>{item.value}</code><button class="btn btn-ghost btn-sm" aria-label={t('about.copy.aria', { label: item.label })} onclick={() => copyValue(item.value, item.label)}><Icon name="copy" />{t('about.copy')}</button></dd>
            </div>
          {/each}
        </dl>
      {/if}
    {/if}
  </div>
  <footer class="sheet-foot"><button class="btn btn-primary" onclick={close}>{t('about.done')}</button></footer>
</dialog>

<style>
  .about-sheet { padding: 0; }
  .head-copy { display: grid; gap: calc(4px * var(--dens)); flex: 1; min-width: 0; }
  .status-row { display: flex; align-items: center; gap: calc(10px * var(--dens)); padding: calc(14px * var(--dens)); border-radius: var(--radius); background: var(--bg-sunken); }
  .status-row .badge { margin-left: auto; }
  .details { display: grid; gap: calc(10px * var(--dens)); margin: calc(18px * var(--dens)) 0 0; }
  .detail { display: grid; gap: calc(5px * var(--dens)); }
  dt { color: var(--text-2); font-size: 0.82rem; font-weight: 650; }
  dd { display: flex; align-items: center; justify-content: space-between; gap: calc(8px * var(--dens)); min-width: 0; margin: 0; }
  dd code { overflow-wrap: anywhere; color: var(--text); }
  dd button { flex: none; }
  .error { color: var(--danger); }
  .route-block { display: grid; gap: calc(8px * var(--dens)); margin-top: calc(18px * var(--dens)); }
  .route-block h3 { margin: 0; font-size: 0.82rem; font-weight: 650; color: var(--text-2); }
  .route-options { display: grid; gap: calc(6px * var(--dens)); }
  .route-option { display: flex; align-items: flex-start; gap: calc(8px * var(--dens)); padding: calc(8px * var(--dens)) calc(10px * var(--dens)); border-radius: var(--radius); background: var(--bg-sunken); cursor: pointer; }
  .route-option input { margin: calc(2px * var(--dens)) 0 0; }
  .route-copy { display: grid; gap: 2px; min-width: 0; }
  .route-detail { color: var(--text-2); overflow-wrap: anywhere; font-size: 0.78rem; }
  .route-copy .hint { color: var(--text-2); font-size: 0.78rem; }
  .route-cert { color: var(--text-2); font-size: 0.78rem; }
  .route-cert a, .route-notice a { color: var(--accent-text); font-weight: 600; }
  .route-copy .chip { justify-self: start; }
  .chip.warn { color: var(--warning); }
  .route-notice { margin: 0; padding: calc(8px * var(--dens)) calc(10px * var(--dens)); border-radius: var(--radius); background: var(--bg-sunken); color: var(--warning); font-size: 0.82rem; }
</style>

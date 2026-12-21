<script lang="ts">
  import Icon, { type IconName } from '#lib/Icon.svelte';
  import { devicePermissions, type PermissionValue } from '#lib/device-permissions.svelte.ts';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import { toasts } from '#lib/toast.svelte.ts';

  $effect(() => devicePermissions.init());

  const labels = $derived<Record<PermissionValue, string>>({
    granted: t('permissions.label.granted'),
    denied: t('permissions.label.denied'),
    prompt: t('permissions.label.prompt'),
    unsupported: t('permissions.label.unsupported'),
    insecure: t('permissions.label.insecure'),
    policy: t('permissions.label.policy')
  });

  async function enableNotifications() {
    const result = await devicePermissions.requestNotifications();
    if (result === 'denied') toasts.show(t('permissions.toast.denied'), 'error');
  }

  async function enableCamera() {
    const result = await devicePermissions.requestCamera();
    if (result === 'granted') toasts.show(t('permissions.toast.camera'), 'success');
    else if (devicePermissions.cameraError) toasts.show(devicePermissions.cameraError, 'error');
  }

  /**
   * The browser owns a granted permission; a page cannot take it back. Saying so
   * is more useful than a disabled button that looks broken.
   */
  function explainRevoke() {
    toasts.show(t('permissions.notifications.revoke.hint'), 'info');
  }

  async function testNotification() {
    // Two notifications on purpose (Ricardo): one normal, like the idle/stopped alerts, and one
    // with requireInteraction: true, like the ask alerts. A desktop that drops transient
    // notifications hides the first and keeps the second, so the test shows what this browser
    // actually does with both shapes instead of assuming one.
    const title = t('permissions.notifications.test');
    const body = t('permissions.notifications.test.description');
    const normal = await devicePermissions.notify(title, body, { tag: 'pi-companion-test' });
    const interactive = await devicePermissions.notify(title, body, { tag: 'pi-companion-test-interactive', requireInteraction: true });
    if (!normal || !interactive) toasts.show(t('permissions.notifications.test.fail'), 'error');
  }

  function hint(kind: 'notifications' | 'camera', state: PermissionValue) {
    if (kind === 'camera' && devicePermissions.cameraError) return devicePermissions.cameraError;
    if (state === 'policy') return t('permissions.camera.policy.hint');
    if (state === 'insecure') return t('permissions.camera.insecure.hint');
    if (state === 'denied') return t('permissions.camera.denied.hint');
    if (kind === 'notifications') {
      if (state === 'unsupported') return devicePermissions.needsInstall ? t('permissions.notifications.unsupported.hint.install') : t('permissions.notifications.unsupported.hint');
      return t('permissions.notifications.prompt.hint');
    }
    if (state === 'unsupported') return t('permissions.camera.unsupported.hint');
    return t('permissions.camera.hint');
  }

  const rows = $derived<{ kind: 'notifications' | 'camera'; icon: IconName; title: string; state: PermissionValue }[]>([
    { kind: 'notifications', icon: 'bell', title: t('permissions.notifications.title'), state: devicePermissions.notifications },
    { kind: 'camera', icon: 'camera', title: t('permissions.camera.title'), state: devicePermissions.camera }
  ]);
$effect(() => { $langStore; });
</script>

<ul class="permissions">
  {#each rows as row (row.kind)}
    <li>
      <span class="permission-icon" aria-hidden="true"><Icon name={row.icon} /></span>
      <div class="permission-copy">
        <strong>{row.title} <span class="badge {row.state}">{labels[row.state]}</span></strong>
        <p class="subtle">{hint(row.kind, row.state)}</p>
      </div>
      <div class="permission-actions">
        {#if row.kind === 'notifications'}
          {#if row.state === 'prompt'}
            <button class="btn btn-primary btn-sm" class:primary={false} type="button" onclick={enableNotifications}>{t('permissions.notifications.prompt.cta')}</button>
          {:else if row.state === 'granted'}
            <label class="toggle">
              <input type="checkbox" checked={devicePermissions.notificationsEnabled} onchange={(event) => devicePermissions.setNotificationsEnabled(event.currentTarget.checked)} />
              <span class="primary">{t('permissions.notifications.toggle')}</span>
            </label>
            <button class="btn btn-ghost btn-sm" class:primary={false} type="button" onclick={testNotification}>{t('permissions.notifications.test')}</button>
            <!-- Ricardo: "Si se desmarca el checkbox no hay método de fijar el
                 estado... debería aparecer un botón para poder No permitir".
                 He is right: the checkbox only silences alerts inside the app.
                 A granted browser permission cannot be revoked from here, so the
                 button states that plainly instead of pretending to revoke. -->
            <button class="btn btn-ghost btn-sm revoke-hint" class:primary={false} type="button" onclick={explainRevoke}>{t('permissions.notifications.revoke')}</button>
          {/if}
        {:else if row.state === 'prompt' || row.state === 'denied' || row.state === 'unsupported'}
          <button class="btn btn-primary btn-sm" type="button" onclick={enableCamera} disabled={devicePermissions.cameraPending}>{devicePermissions.cameraPending ? t('permissions.camera.requesting') : row.state === 'prompt' ? t('permissions.camera.prompt.cta') : t('permissions.camera.retry.cta')}</button>
        {/if}
      </div>
    </li>
  {/each}
</ul>

<style>
  .permissions { display: grid; gap: calc(10px * var(--dens)); padding: 0; margin: 0; list-style: none; }
  /* Was `--bg-sunken` (#000000): a pure black block against the plum surfaces,
   * which Ricardo read as a hole with misaligned text. Every other card in the
   * system sits on surface-2, so this follows them. */
  /* `auto` on the trailing column resolved to 0px at desktop widths (measured:
   * `36px 708px 0px` at 1440), because a wrapping flex container reports a
   * near-zero min-content width. The action buttons then overflowed their own
   * grid cell and landed on top of the copy, which is what Ricardo saw as
   * skewed text. `min-content` keeps the buttons on one line and reserves their
   * real width; the copy column is the one that gives way, which is correct -
   * it is the only column that can wrap meaningfully. */
  .permissions li { display: grid; grid-template-columns: auto minmax(0, 1fr) min-content; align-items: start; gap: calc(12px * var(--dens)); padding: calc(12px * var(--dens)) calc(14px * var(--dens)); border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--border); }
  .permission-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--surface); color: var(--accent); align-self: center; }
  /* The checkbox sat inside a label that inherited the row's baseline
   * alignment, so its background painted a taller box than the glyph and read
   * as a shadow above and below. Centring it against the text fixes both. */
  .toggle input[type='checkbox'] { align-self: center; }
  .permission-copy { min-width: 0; }
  /* In es-ES "Permitida" is longer than "Granted", and the whole badge wrapped
   * to its own line while the eye still read it as part of the title. The badge
   * must stay on one line; the TITLE is what gives way. */
  .permission-copy strong { display: flex; flex-wrap: wrap; align-items: baseline; gap: calc(8px * var(--dens)); min-width: 0; }
  .permission-copy strong > span.badge { flex: none; white-space: nowrap; }
  .permission-copy p { margin: calc(3px * var(--dens)) 0 0; }
  .permission-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: calc(8px * var(--dens)); min-width: 0; }
  .badge.granted { color: var(--ok); }
  .badge.denied, .badge.insecure, .badge.policy { color: var(--danger); }
  .toggle { display: inline-flex; align-items: center; gap: calc(6px * var(--dens)); font-size: 0.85rem; cursor: pointer; }
  @media (max-width: 560px) {
    .permissions li { grid-template-columns: auto minmax(0, 1fr); }
    .permission-actions { grid-column: 1 / -1; justify-content: flex-start; }
  }
</style>

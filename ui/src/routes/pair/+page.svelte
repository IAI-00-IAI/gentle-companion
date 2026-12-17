<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import jsQR from 'jsqr';
  import logo from '../../assets/gentle-companion.webp';
  import Icon from '#lib/Icon.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { WorkspaceConnectionError } from '#lib/workspace-connection.ts';
  import { readClaimRefusal, type PairingRefusal } from '#lib/pairing-refusal.ts';
  import { cameraAvailability, cameraFailure, devicePermissions, openCameraStream } from '#lib/device-permissions.svelte.ts';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import { showsPairingForm, showsRevokedNotice } from '#lib/pairing-state.ts';

  const invite = $derived(page.url.searchParams.get('invite'));
  // A revoked device keeps its screen instead of a dead end: the token is already gone, so
  // pairing again is the only useful action and must stay reachable.
  const showsForm = $derived(showsPairingForm({ hasToken: Boolean(companion.token), connection: companion.connection, invite: Boolean(invite) }));
  const showsRevoked = $derived(showsRevokedNotice({ hasToken: Boolean(companion.token), connection: companion.connection, invite: Boolean(invite) }));
  let name = $state(guessName());
  let code = $state('');
  let pairing = $state(false);
  /**
   * Why the claim failed, classified.
   *
   * The server answers a spent invitation with 401 and a sentence; the old screen showed
   * «sin conexión», because without a token every following call also answers 401 and the cascade
   * was summarised as an outage. An answer from the server is not a network state.
   */
  let refusal = $state<PairingRefusal | null>(null);
  /** The raw failure, kept for the case where nothing answered at all. */
  let error = $state('');
  let scannerAvailable = $state(false);
  let scanning = $state(false);
  let cameraPrompt = $state(false);
  let cameraDenied = $state(false);
  let cameraError = $state('');
  let cameraPending = $state(false);
  let cameraAttempt = 0;
  let video = $state<HTMLVideoElement>();
  let stream: MediaStream | undefined;
  let frame = 0;
  let lastScan = 0;
  let scanCanvas = $state<HTMLCanvasElement>();

  function guessName() {
    if (typeof navigator === 'undefined') return t('pair.name.my');
    const agent = navigator.userAgent;
    if (/iPhone/.test(agent)) return 'iPhone';
    if (/iPad/.test(agent)) return 'iPad';
    if (/Android/.test(agent)) return t('pair.name.android');
    if (/Mac/.test(agent)) return t('pair.name.mac');
    if (/Windows/.test(agent)) return t('pair.name.windows');
    return t('pair.name.my');
  }

  onMount(() => {
    scannerAvailable = cameraAvailability() === 'prompt';
    devicePermissions.init();
    if (devicePermissions.camera === 'policy') cameraError = cameraFailure(undefined).message;
  });


  onDestroy(stopCamera);

  // Already paired: nothing to do here.
  $effect(() => {
    if (companion.booted && companion.paired && !pairing) void goto('/', { replaceState: true });
  });

  function stopCamera() {
    cameraAttempt++;
    cameraPending = false;
    if (frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(frame);
    frame = 0;
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    scanning = false;
    if (video) video.srcObject = null;
  }

  async function claim(source: { invite: string } | { code: string }) {
    error = '';
    pairing = true;
    stopCamera();
    try {
      await companion.claim(source, name.trim());
      await goto('/', { replaceState: true });
    } catch (e) {
      // `WorkspaceConnectionError` is the only case where nothing answered: fetch threw or the
      // deadline passed. Everything else is a response, and a response has a body worth showing.
      const reached = !(e instanceof WorkspaceConnectionError);
      refusal = readClaimRefusal({
        status: e instanceof ApiError ? e.status : null,
        body: e instanceof ApiError ? e.body : null,
        reached
      });
      error = e instanceof Error ? e.message : String(e);
    } finally {
      pairing = false;
    }
  }

  /**
   * The sentence for what the reader can DO, written out rather than built from the advice code.
   *
   * A built key (`'pair.refused.' + advice`) is a key no catalog scan can prove exists, and `t()`
   * would show the key itself to a person if it did not.
   */
  function adviceKey(refusal: PairingRefusal): string {
    if (refusal.advice === 'ask-for-a-new-link') return 'pair.refused.newlink';
    if (refusal.advice === 'fix-the-address') return 'pair.refused.address';
    return 'pair.refused.retry';
  }

  function handleCodeInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const compact = input.value.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase();
    code = compact.length > 4 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    if (invite) void claim({ invite });
    else if (code.replace(/[^a-z0-9]/gi, '').length === 8) void claim({ code });
  }

  function inspectFrame() {
    if (!scanning || !video || !scanCanvas) return;
    frame = requestAnimationFrame(inspectFrame);
    if (performance.now() - lastScan < 120 || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    lastScan = performance.now();
    const context = scanCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    const scale = Math.min(1, 480 / video.videoWidth);
    scanCanvas.width = Math.round(video.videoWidth * scale);
    scanCanvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, scanCanvas.width, scanCanvas.height);
    const pixels = context.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    const result = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' });
    if (!result) return;
    try {
      const url = new URL(result.data, location.href);
      const token = url.searchParams.get('invite');
      if (!token) return;
      stopCamera();
      void claim({ invite: token });
    } catch {
      cameraError = t('pair.cameraerror.invalidqr');
    }
  }

  function startCamera() {
    cameraError = '';
    cameraDenied = false;
    // Skip the explainer once the browser has already granted the camera.
    if (devicePermissions.camera === 'granted') void allowCamera();
    else cameraPrompt = true;
  }

  async function allowCamera() {
    if (cameraPending) return;
    cameraError = '';
    cameraDenied = false;
    if (cameraAvailability() !== 'prompt') {
      const failure = cameraFailure(undefined);
      cameraError = failure.message;
      devicePermissions.markCamera(failure.state);
      return;
    }
    stopCamera();
    const attempt = cameraAttempt;
    cameraPending = true;
    let acquired = false;
    try {
      const nextStream = await openCameraStream();
      // A dismissed scanner/unmounted page must not keep a late grant running.
      if (attempt !== cameraAttempt) {
        nextStream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = nextStream;
      acquired = true;
      cameraPrompt = false;
      devicePermissions.markCamera('granted');
      scanning = true;
      await tick();
      if (attempt !== cameraAttempt || !video) return stopCamera();
      video.srcObject = stream;
      await video.play();
      if (attempt === cameraAttempt) frame = requestAnimationFrame(inspectFrame);
    } catch (e) {
      if (attempt !== cameraAttempt) return;
      stopCamera();
      if (acquired) {
        // Playback failure is not permission denial: the camera was acquired.
        cameraError = t('pair.cameraerror.preview');
      } else {
        const failure = cameraFailure(e);
        cameraDenied = failure.state === 'denied';
        devicePermissions.markCamera(failure.state);
        cameraError = failure.message;
      }
    } finally {
      if (attempt === cameraAttempt) cameraPending = false;
    }
  }
$effect(() => { $langStore; });
</script>

<svelte:head><title>{t('pair.title')}</title></svelte:head>

<div class="wrap">
  <section class="card pair">
    <img src={logo} alt="Gentle Companion" width="64" height="64" />

    {#if showsRevoked}
      <!-- Explained above the form, never instead of it: a revoked device still has to be
           able to pair again without reinstalling the app. -->
      <span class="eyebrow">{t('pair.revoked.eyebrow')}</span>
      <h1>{t('pair.revoked.title')}</h1>
      <p class="muted">{t('pair.revoked.body1')}<strong>{t('pair.devices')}</strong>{t('pair.revoked.body2')}</p>
    {/if}
    {#if showsForm}
      <!-- The revoked block above already explains the situation and names the action, so
           repeating "not paired yet / connect this device" here stacked two headings that
           said the same thing. One explanation, then the form. -->
      {#if !showsRevoked}
        <span class="eyebrow">{invite ? t('pair.eyebrow.invite') : t('pair.eyebrow.notpaired')}</span>
        <h1>{invite ? t('pair.h1.invite') : t('pair.h1.notpaired')}</h1>
        <p class="muted">{t('pair.intro')}</p>
      {/if}

      {#if !invite}
        <section class="scanner" aria-label={t('pair.scanner.label')}>
          {#if scannerAvailable}
            {#if scanning}
              <video bind:this={video} playsinline muted aria-label={t('pair.camera.view.aria')}></video>
              <button class="btn btn-ghost" type="button" onclick={stopCamera}>{t('pair.stopcamera')}</button>
            {:else if cameraPrompt}
              <div class="camera-permission" role="group" aria-label={t('pair.camera.permission')}>
                <Icon name="devices" size={24} />
                <div>
                  <strong>{t('pair.camera.prompt')}</strong>
                  <p class="subtle">{t('pair.camera.explain')}</p>
                </div>
                <div class="camera-actions">
                  <button class="btn btn-primary" type="button" onclick={allowCamera} disabled={cameraPending}>{cameraPending ? t('pair.camera.requesting') : t('pair.camera.allow')}</button>
                  <button class="btn btn-ghost" type="button" onclick={() => { stopCamera(); cameraPrompt = false; }}>{t('pair.camera.notnow')}</button>
                </div>
              </div>
            {:else}
              <button class="btn" type="button" onclick={startCamera}><Icon name="devices" />{t('pair.camera.scan')}</button>
            {/if}
          {:else}
            <p class="subtle">
              {t('pair.scanner.unavail1')}
              <code>/pair?invite=…</code>
              {t('pair.scanner.unavail2')}
            </p>
          {/if}
          {#if cameraError}
            <p class="error" role="alert">{cameraError}</p>
            {#if cameraDenied}
              <p class="subtle small">On iPhone/iPad Safari: open Website Settings for this site, set Camera to Allow, reload, then scan again.</p>
            {/if}
          {/if}
          <canvas bind:this={scanCanvas} class="scan-canvas" aria-hidden="true"></canvas>
        </section>
        <div class="divider"><span>{t('pair.divider')}</span></div>
      {/if}

      <form onsubmit={submit}>
        {#if !invite}
          <div class="field">
            <label for="pair-code">{t('pair.code.label')}</label>
            <input id="pair-code" class="input pair-code" value={code} oninput={handleCodeInput} placeholder="XXXX-XXXX" maxlength="9" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required aria-describedby="pair-code-hint" />
            <span id="pair-code-hint" class="subtle small">{t('pair.code.hint')}</span>
          </div>
        {/if}
        <div class="field">
          <label for="device-name">{t('pair.name.label')}</label>
          <input id="device-name" class="input" bind:value={name} maxlength="80" required autocomplete="off" />
        </div>
        {#if refusal !== null}
          <div class="error" role="alert">
            <!-- The server's own sentence when it gave one, verbatim: it names which of the
                 causes applied, and rewording would lose that. -->
            <strong>{t(adviceKey(refusal))}</strong>
            {#if refusal.serverText !== null}
              <code class="mono backend">{refusal.serverText}</code>
            {/if}
            {#if refusal.advice === 'ask-for-a-new-link'}
              <!-- The one action that works, said plainly: a spent invitation cannot be retried.
                   The code is one use and expires, and the person has to know before spending it. -->
              <p>{t('pair.refused.newlink.hint')}</p>
            {/if}
          </div>
        {:else if error}
          <p class="error" role="alert">{error}</p>
        {/if}
        <button class="btn btn-primary" disabled={pairing || !name.trim() || (!invite && code.replace(/[^a-z0-9]/gi, '').length !== 8)}>{pairing ? t('pair.connecting') : t('pair.connect')}</button>
      </form>
      <p class="subtle small"><Icon name="check" size={14} />{t('pair.note')}</p>
    {/if}
  </section>
</div>

<style>
  .wrap {
    min-height: 100%;
    display: grid;
    place-items: center;
    padding: max(24px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom));
    background: radial-gradient(circle at 50% 0%, var(--accent-soft), transparent 60%);
  }

  .pair {
    width: min(460px, 100%);
    display: grid;
    gap: calc(12px * var(--dens));
    padding: calc(28px * var(--dens));
  }

  .pair img { border-radius: 15px; margin-bottom: calc(6px * var(--dens)); }
  form { display: grid; gap: calc(14px * var(--dens)); margin-top: calc(6px * var(--dens)); }
  .field { display: grid; gap: calc(6px * var(--dens)); }
  .field label { font-weight: 600; }
  .pair-code { font: 700 1.2rem/1 var(--mono); letter-spacing: 0.16em; }
  .scanner { display: grid; justify-items: center; gap: calc(10px * var(--dens)); padding: calc(16px * var(--dens)); border: 1px solid var(--border); border-radius: var(--clay-radius); background: var(--surface-2); }
  .camera-permission { width: 100%; display: grid; gap: calc(10px * var(--dens)); justify-items: start; }
  .camera-permission p { margin: calc(2px * var(--dens)) 0 0; }
  .camera-actions { display: flex; gap: calc(8px * var(--dens)); flex-wrap: wrap; width: 100%; }
  .camera-actions .btn { min-height: 44px; }
  video { width: min(100%, 320px); max-height: 280px; border-radius: 14px; object-fit: cover; }
  .scan-canvas { display: none; }
  .divider { display: flex; align-items: center; gap: calc(12px * var(--dens)); color: var(--text-3); font-size: 0.82rem; }
  .divider::before, .divider::after { content: ''; height: 1px; flex: 1; background: var(--border); }
  .error { color: var(--danger); font-size: 0.85rem; }
  .small { display: flex; gap: calc(6px * var(--dens)); font-size: 0.8rem; }

  @media (max-width: 480px) { .pair { padding: calc(22px * var(--dens)); } }
</style>

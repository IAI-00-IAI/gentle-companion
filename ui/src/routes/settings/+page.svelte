<script lang="ts">
  import { onMount } from 'svelte';
  import PageHero from '#lib/PageHero.svelte';
  import Icon, { type IconName } from '#lib/Icon.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import DevicePermissions from '#lib/DevicePermissions.svelte';
  import { theme, CATALOGUE_THEMES, DENSITIES, type ThemePreference, type CatalogueTheme } from '#lib/theme.svelte.ts';
  import { CUSTOM_PALETTE_FIELDS, type PaletteMode } from '#lib/custom-palette.ts';
  import { langStore, setLang, LOCALES, localeName, t } from '#lib/i18n.svelte.ts';
  import { errorMessage, toasts } from '#lib/toast.svelte.ts';
  import type { PortalStatus, Settings, SettingsResponse, SshStatus, TailcatStatus } from '#lib/types.ts';
  import { portalLight, PORTAL_LIGHT_KEY, seedPortalStatus } from '#lib/portal-tunnel.ts';
  import { sshLight, SSH_LIGHT_KEY, seedSshStatus } from '#lib/ssh-tunnel.ts';
  import { HEADLESS_LOSS_KEYS, dialogTimeoutNotice } from '#lib/reactivate.ts';
  import { addGateway, addOperator, addPeerPrefix, gatewaySessionCollides, gatewayState, normalizeGatewayMode, normalizeGatewaysFrom, normalizeOperators, normalizePeerPrefixes, pickDefaultOperator, removeGateway, removeOperator, removePeerPrefix } from '#lib/rooms.ts';
  import { estimatedCost, providerSnapshots, reportedTime, snapshotStatus, sourceLabel, usagePercent, weeklyConsumption } from '#lib/usage.ts';

  let tab = $state<'general' | 'usage'>('general');
  let usageNow = $state(Date.now());
  const weekly = $derived(weeklyConsumption(companion.sessions, companion.usageSnapshots, usageNow));
  const usage = $derived(providerSnapshots(companion.sessions, companion.usageSnapshots).map(snapshot => ({
    ...snapshot, ...weekly.get(snapshot.provider.toLowerCase())
  })));

  onMount(() => {
    const timer = setInterval(() => { usageNow = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  function tabKey(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    tab = event.key === 'Home' ? 'general' : event.key === 'End' ? 'usage' : tab === 'general' ? 'usage' : 'general';
    const button = event.currentTarget as HTMLButtonElement;
    button.parentElement?.querySelector<HTMLButtonElement>(`#settings-${tab}-tab`)?.focus();
  }

  let data = $state<SettingsResponse | null>(null);
  let draft = $state<Settings>({ publicUrl: '', pairingTtlMinutes: 5, maxUploadMb: 25, allowedUploadTypes: [], bridgeEnabled: true, tailcatEnabled: false, tailcatAddress: '', tailcatPort: 0, deviceBind: '', pairingHttps: false, tlsSelfSigned: false, portalEnabled: false, relayUrl: '', portalName: '', portalUrl: '', allowedOrigins: [], sshEnabled: false, sshHost: '', sshUser: '', sshPort: 0, sshKeyPath: '', sshRemoteBind: '', allowHeadlessSessions: false, dialogTimeoutSeconds: 600, maxManagedSessions: 4, sessionRoots: [], voiceHelperIdleSeconds: 0, voiceHome: '', intercomOperators: ['companion'], intercomOperator: 'companion', intercomFederatedSession: 'companion', intercomGateways: [], intercomGatewayMode: 'auto', intercomGatewayOperator: 'companion', intercomGatewaySession: 'companion-gateway', intercomGatewayPeers: [] });
  /**
   * The path being typed into the session-roots editor. Only a staging value: a root reaches the
   * daemon by being added to the draft and then saved, which is what validates it.
   */
  let rootDraft = $state('');
  /** The operator name being typed into the rooms list; added by the button or Enter. */
  let operatorDraft = $state('');
  let operatorError = $state('');
  /** The gateway being typed into the federation list; added by the button or Enter. */
  let gatewayDraft = $state('');
  let gatewayError = $state('');
  let peerDraft = $state('');
  let peerError = $state('');
  // Gateway light: seeded from the context (companion) and refreshed from every settings read,
  // which carries `intercomGateway` beside tailcatStatus/sshStatus.
  let gatewayStatus = $state<{ active: boolean | null; error: string; appliedBy: string }>({
    active: companion.intercomGatewayActive,
    error: companion.intercomGatewayError,
    appliedBy: companion.intercomGatewayAppliedBy
  });
  /** Comma or newline separated MIME patterns, edited as text. */
  let typesText = $state('');
  /** Comma or newline separated origins, edited as text like the upload types. */
  let originsText = $state('');
  let saving = $state(false);
  let error = $state('');
  let loadError = $state('');
  /** Live tailcat tunnel state from the daemon (green/red/amber indicator). */
  let tailcatStatus = $state<TailcatStatus | null>(null);
  /**
   * Live portal tunnel state. The settings GET does not carry one (the daemon only broadcasts
   * `portal.update` until 8e7e76f, which puts it in the settings GET like tailcatStatus: the page
   * uses that when present and keeps `seedPortalStatus` as the fallback. Every frame replaces it.
   */
  let portalStatus = $state<PortalStatus | null>(null);
  /**
   * Live SSH tunnel state. Since CODY's 207050c the settings GET carries `sshStatus` (like
   * `tailcatStatus`), so the page uses it when present; the seed stays as the fallback for a daemon
   * that answers without it. Every `ssh.update` frame replaces it.
   */
  let sshStatus = $state<SshStatus | null>(null);

  const parseTypes = (text: string) =>
    text
      .split(/[\s,]+/)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);

  /** Same shape as the upload types: origins carry no spaces, so both separators are safe here. */
  const parseOrigins = (text: string) =>
    text
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter(Boolean);

  const dirty = $derived(
    Boolean(data) &&
      (draft.publicUrl.trim() !== data!.settings.publicUrl ||
        Number(draft.pairingTtlMinutes) !== data!.settings.pairingTtlMinutes ||
        Number(draft.maxUploadMb) !== data!.settings.maxUploadMb ||
        draft.bridgeEnabled !== data!.settings.bridgeEnabled ||
        draft.tailcatEnabled !== data!.settings.tailcatEnabled ||
        Number(draft.tailcatPort) !== data!.settings.tailcatPort ||
        // Four fields saved by save() but missing from this comparison. Toggling
        // any of them left `dirty` false, so the save bar never appeared and the
        // change could not be persisted at all - the UI showed the box checked
        // and silently dropped it. Ricardo: "solo 1 dispara el guardar".
        draft.tlsSelfSigned !== data!.settings.tlsSelfSigned ||
        draft.pairingHttps !== data!.settings.pairingHttps ||
        draft.deviceBind.trim() !== data!.settings.deviceBind ||
        draft.tailcatAddress.trim() !== data!.settings.tailcatAddress ||
        // Portal tunnel. Every field save() sends is compared here: a field outside this
        // check is a field whose edit never shows the save bar, which is how a switch gets
        // dropped in silence.
        draft.portalEnabled !== data!.settings.portalEnabled ||
        draft.relayUrl.trim() !== data!.settings.relayUrl ||
        draft.portalName.trim() !== data!.settings.portalName ||
        // Discovered by the daemon, round-tripped like tailcatAddress, so a stale page cannot
        // look "clean" while holding a URL the daemon no longer has.
        draft.portalUrl.trim() !== data!.settings.portalUrl ||
        parseOrigins(originsText).join(',') !== (data!.settings.allowedOrigins ?? []).join(',') ||
        // SSH tunnel. Every field save() sends is compared here for the same reason: a field
        // outside this check is a field whose edit never shows the save bar.
        draft.sshEnabled !== data!.settings.sshEnabled ||
        draft.sshHost.trim() !== data!.settings.sshHost ||
        draft.sshUser.trim() !== data!.settings.sshUser ||
        Number(draft.sshPort) !== Number(data!.settings.sshPort) ||
        draft.sshKeyPath.trim() !== data!.settings.sshKeyPath ||
        draft.sshRemoteBind.trim() !== data!.settings.sshRemoteBind ||
        // Sessions the daemon may revive. Every field save() sends is compared here, for the same
        // reason as the two blocks above: a field outside this check is one whose edit never shows
        // the save bar and is dropped in silence.
        draft.allowHeadlessSessions !== data!.settings.allowHeadlessSessions ||
        Number(draft.dialogTimeoutSeconds) !== Number(data!.settings.dialogTimeoutSeconds) ||
        Number(draft.maxManagedSessions) !== Number(data!.settings.maxManagedSessions) ||
        // The session roots, compared as the list they are: order matters (the daemon keeps it)
        // and a NUL separator cannot appear in a canonical path, so two different lists can
        // never compare equal here.
        (draft.sessionRoots ?? []).join('\u0000') !== (data!.settings.sessionRoots ?? []).join('\u0000') ||
        // Voice: the idle recycle and the explicit voice root. Both are sent on save, so both
        // are compared here: a field outside this check never shows the save bar.
        Number(draft.voiceHelperIdleSeconds) !== Number(data!.settings.voiceHelperIdleSeconds) ||
        draft.voiceHome.trim() !== (data!.settings.voiceHome ?? '') ||
        // Rooms: the operator list and the default operator. Both are sent on save, so both are
        // compared here; the list is compared as a list (order matters to the daemon).
        (draft.intercomOperators ?? []).join('\u0000') !== (data!.settings.intercomOperators ?? []).join('\u0000') ||
        draft.intercomOperator !== data!.settings.intercomOperator ||
        // Federation: the virtual session and the gateway list, both sent on save.
        draft.intercomFederatedSession.trim() !== (data!.settings.intercomFederatedSession ?? '') ||
        (draft.intercomGateways ?? []).join('\u0000') !== (data!.settings.intercomGateways ?? []).join('\u0000') ||
        // Daemon gateway (F5): mode, operator, session and peer prefixes, all sent on save.
        normalizeGatewayMode(draft.intercomGatewayMode) !== normalizeGatewayMode(data!.settings.intercomGatewayMode) ||
        (draft.intercomGatewayOperator ?? '').trim() !== (data!.settings.intercomGatewayOperator ?? 'companion') ||
        (draft.intercomGatewaySession ?? '').trim() !== (data!.settings.intercomGatewaySession ?? 'companion-gateway') ||
        (draft.intercomGatewayPeers ?? []).join('\u0000') !== (data!.settings.intercomGatewayPeers ?? []).join('\u0000') ||
        parseTypes(typesText).join(',') !== (data!.settings.allowedUploadTypes ?? []).join(','))
  );

  const themes = $derived([
    { value: 'system' as ThemePreference, label: t('settings.theme.system.label'), hint: t('settings.theme.system.hint'), icon: 'monitor' as IconName },
    { value: 'light' as ThemePreference, label: t('settings.theme.light.label'), hint: t('settings.theme.light.hint'), icon: 'sun' as IconName },
    { value: 'dark' as ThemePreference, label: t('settings.theme.dark.label'), hint: t('settings.theme.dark.hint'), icon: 'moon' as IconName }
  ]);

  // Palettes from the gentle-shell catalogue. Ricardo: "Que se adopten los temas
  // de gentle-shell." Only the dark palettes exist there, so the control is
  // disabled in the light theme and says why rather than silently doing nothing.
  const catalogues = $derived(
    CATALOGUE_THEMES.map((value) => ({
      value,
      label: t(`settings.catalogue.${value}.label`),
      hint: t(`settings.catalogue.${value}.hint`)
    }))
  );

  // The custom palette's editable tokens. The token list comes from lib/custom-palette.ts,
  // which is also what the store applies and app.html paints, so adding a token there
  // cannot leave a colour nobody can edit. The labels are written out as literal keys (not
  // built from the token) so test/i18n-keys.test.ts still sees them: a label that resolves
  // to its own name is the bug that test exists for.
  const paletteLabels = $derived<Record<string, string>>({
    '--bg': t('settings.palette.bg.label'),
    '--surface': t('settings.palette.surface.label'),
    '--border': t('settings.palette.border.label'),
    '--text': t('settings.palette.text.label'),
    '--text-2': t('settings.palette.text-2.label'),
    '--text-3': t('settings.palette.text-3.label'),
    '--accent': t('settings.palette.accent.label'),
    '--accent-ink': t('settings.palette.accent-ink.label'),
    '--danger': t('settings.palette.danger.label'),
    '--ok': t('settings.palette.ok.label')
  });

  const paletteFields = $derived(
    CUSTOM_PALETTE_FIELDS.map((field) => ({
      token: field.token,
      // `--text-2` -> `palette-text-2`: an input id someone can point a label at.
      id: `palette-${field.token.slice(2)}`,
      label: paletteLabels[field.token],
      // What the input shows: the colour the palette holds -- the seed captured from the palette
      // in force when it was first selected, then whatever the person picks -- and the Companion
      // dark value when it holds none, which is what clearing the palette falls back to.
      value: theme.customPalette[field.token] ?? field.base
    }))
  );

  // Ricardo: "Falta la opción de poder nombrar y añadir la paleta que se personaliza". The
  // store owns the library; the page reads the active one to show its name, and the list to
  // let another be applied or deleted.
  const activePalette = $derived(theme.palettes.find((palette) => palette.id === theme.activePaletteId));

  // The theme a palette is for, in both the badge and the mode control. Literal keys, not a key
  // built from the mode, so test/i18n-keys.test.ts still sees them: a label that resolves to its
  // own name is the bug that test exists for.
  const paletteModes: readonly PaletteMode[] = ['dark', 'light'];
  const paletteModeLabel = (mode: PaletteMode): string =>
    mode === 'dark' ? t('settings.palette.mode.dark') : t('settings.palette.mode.light');
  /** True when the active palette is for the other theme, so nothing it holds is painted. */
  const paletteModeMismatch = $derived(
    activePalette !== undefined && (activePalette.mode === 'dark') !== (theme.resolved === 'dark')
  );

  // Compact vs comfortable spacing. Ricardo: "se desaprovecha mucho el espacio,
  // especialmente en vista mobile". The store owns the attribute; the label says
  // what each mode does to the numbers instead of leaving it to guesswork.
  const densities = $derived(
    DENSITIES.map((value) => ({
      value,
      label: t(`settings.density.${value}.label`),
      hint: t(`settings.density.${value}.hint`),
      icon: (value === 'compact' ? 'minimize' : 'maximize') as IconName
    }))
  );

  const statusClass = (status: TailcatStatus) => {
    if (status.running) return 'ok';
    if (status.error) return 'error';
    if (status.enabled) return 'pending';
    return 'off';
  };

  const statusText = (status: TailcatStatus) => {
    if (status.running) return t('settings.tailcat.running');
    if (status.error) return t('settings.tailcat.error');
    if (status.enabled) return t('settings.tailcat.starting');
    return t('settings.tailcat.disabled');
  };

  // The portal light shares the tailcat one's classes: same four colours, same rules. What it
  // reports differs -- `portalLight` owns that order (off beats a stale error, an error beats
  // "starting", green needs both a running child and a URL) and is asserted on its own.
  const portalClass = (status: PortalStatus) => portalLight(status);

  const portalText = (status: PortalStatus) => t(PORTAL_LIGHT_KEY[portalLight(status)]);

  // Same four colours, same shared classes. `sshLight` owns the order (off beats a stale error,
  // an error beats "starting", green needs a running child) and is asserted on its own.
  const sshClass = (status: SshStatus) => sshLight(status);

  const sshText = (status: SshStatus) => t(SSH_LIGHT_KEY[sshLight(status)]);

  function apply(response: SettingsResponse) {
    const settings: Settings = {
      publicUrl: response.settings?.publicUrl ?? '',
      pairingTtlMinutes: Number(response.settings?.pairingTtlMinutes ?? 5),
      maxUploadMb: Number(response.settings?.maxUploadMb ?? 25),
      allowedUploadTypes: Array.isArray(response.settings?.allowedUploadTypes)
        ? response.settings.allowedUploadTypes
        : [],
      bridgeEnabled: response.settings?.bridgeEnabled ?? true,
      tailcatEnabled: response.settings?.tailcatEnabled ?? false,
      tailcatAddress: response.settings?.tailcatAddress ?? '',
      tailcatPort: Number(response.settings?.tailcatPort ?? 0),
      deviceBind: response.settings?.deviceBind ?? '',
      pairingHttps: response.settings?.pairingHttps ?? false,
      tlsSelfSigned: response.settings?.tlsSelfSigned ?? false,
      portalEnabled: response.settings?.portalEnabled ?? false,
      relayUrl: response.settings?.relayUrl ?? '',
      portalName: response.settings?.portalName ?? '',
      portalUrl: response.settings?.portalUrl ?? '',
      allowedOrigins: Array.isArray(response.settings?.allowedOrigins)
        ? response.settings.allowedOrigins
        : [],
      sshEnabled: response.settings?.sshEnabled ?? false,
      sshHost: response.settings?.sshHost ?? '',
      sshUser: response.settings?.sshUser ?? '',
      sshPort: Number(response.settings?.sshPort ?? 0),
      sshKeyPath: response.settings?.sshKeyPath ?? '',
      sshRemoteBind: response.settings?.sshRemoteBind ?? '',
      allowHeadlessSessions: response.settings?.allowHeadlessSessions ?? false,
      dialogTimeoutSeconds: Number(response.settings?.dialogTimeoutSeconds ?? 600),
      maxManagedSessions: Number(response.settings?.maxManagedSessions ?? 4),
      // The daemon answers with what it stored, canonicalised: the editor shows the daemon's
      // paths, never the text that was typed here.
      sessionRoots: Array.isArray(response.settings?.sessionRoots)
        ? response.settings.sessionRoots.filter((root): root is string => typeof root === 'string')
        : [],
      voiceHelperIdleSeconds: Number(response.settings?.voiceHelperIdleSeconds ?? 0),
      voiceHome: response.settings?.voiceHome ?? '',
      intercomOperators: normalizeOperators(response.settings?.intercomOperators ?? ['companion']),
      intercomOperator: pickDefaultOperator(
        normalizeOperators(response.settings?.intercomOperators ?? ['companion']),
        response.settings?.intercomOperator ?? 'companion'
      ),
      intercomFederatedSession: response.settings?.intercomFederatedSession ?? 'companion',
      intercomGateways: normalizeGatewaysFrom(response.settings?.intercomGateways ?? []),
      intercomGatewayMode: normalizeGatewayMode(response.settings?.intercomGatewayMode),
      intercomGatewayOperator: response.settings?.intercomGatewayOperator ?? 'companion',
      intercomGatewaySession: response.settings?.intercomGatewaySession ?? 'companion-gateway',
      intercomGatewayPeers: normalizePeerPrefixes(response.settings?.intercomGatewayPeers ?? [])
    };
    const gateway = response.intercomGateway;
    gatewayStatus = gateway
      ? {
          active: typeof gateway.gatewayActive === 'boolean' ? gateway.gatewayActive : null,
          error: typeof gateway.gatewayError === 'string' ? gateway.gatewayError : '',
          appliedBy: typeof gateway.gatewayAppliedBy === 'string' ? gateway.gatewayAppliedBy : ''
        }
      : { active: companion.intercomGatewayActive, error: companion.intercomGatewayError, appliedBy: companion.intercomGatewayAppliedBy };
    tailcatStatus = response.tailcatStatus ?? null;
    portalStatus = response.portalStatus ?? seedPortalStatus(settings);
    sshStatus = response.sshStatus ?? seedSshStatus(settings);
    data = { ...response, settings };
    draft = { ...settings };
    rootDraft = '';
    operatorDraft = '';
    operatorError = '';
    gatewayDraft = '';
    gatewayError = '';
    peerDraft = '';
    peerError = '';
    typesText = settings.allowedUploadTypes.join(', ');
    originsText = settings.allowedOrigins.join(', ');
  }

  /**
   * Add the typed directory to the draft.
   *
   * Nothing is validated here: the daemon canonicalises the list and refuses a relative, missing,
   * non-directory or system root path with its own sentence, and that sentence is what the save
   * bar shows. Duplicates are skipped because the daemon would drop them silently on save and the
   * editor would then look like it lost an entry.
   */
  function addRoot() {
    const path = rootDraft.trim();
    if (!path) return;
    if (!draft.sessionRoots.includes(path)) draft.sessionRoots = [...draft.sessionRoots, path];
    rootDraft = '';
  }

  function removeRoot(path: string) {
    draft.sessionRoots = draft.sessionRoots.filter((root) => root !== path);
  }

  function addOperatorToDraft() {
    const result = addOperator(draft.intercomOperators, operatorDraft);
    if (!result.ok) {
      operatorError = result.error;
      return;
    }
    operatorError = '';
    draft.intercomOperators = result.operators;
    operatorDraft = '';
  }

  function removeOperatorFromDraft(name: string) {
    const result = removeOperator(draft.intercomOperators, name);
    if (!result.ok) {
      operatorError = result.error;
      return;
    }
    operatorError = '';
    draft.intercomOperators = result.operators;
    if (!draft.intercomOperators.includes(draft.intercomOperator)) {
      draft.intercomOperator = pickDefaultOperator(draft.intercomOperators, '');
    }
  }

  function addGatewayToDraft() {
    const result = addGateway(draft.intercomGateways, gatewayDraft);
    if (!result.ok) {
      gatewayError = result.error;
      return;
    }
    gatewayError = '';
    draft.intercomGateways = result.gateways;
    gatewayDraft = '';
  }

  function removeGatewayFromDraft(gateway: string) {
    const result = removeGateway(draft.intercomGateways, gateway);
    if (!result.ok) return;
    draft.intercomGateways = result.gateways;
    gatewayError = '';
  }

  function addPeerToDraft() {
    const result = addPeerPrefix(draft.intercomGatewayPeers ?? [], peerDraft);
    if (!result.ok) {
      peerError = result.error;
      return;
    }
    peerError = '';
    draft.intercomGatewayPeers = result.peers;
    peerDraft = '';
  }

  function removePeerFromDraft(peer: string) {
    const result = removePeerPrefix(draft.intercomGatewayPeers ?? [], peer);
    if (!result.ok) return;
    draft.intercomGatewayPeers = result.peers;
    peerError = '';
  }

  const gatewayLight = $derived(gatewayState(gatewayStatus.active, gatewayStatus.error, gatewayStatus.appliedBy));
  const gatewayStatusKnown = $derived(
    gatewayStatus.active !== null || gatewayStatus.error !== '' || gatewayStatus.appliedBy !== ''
  );

  onMount(() => {
    if (!companion.isAdmin) return;
    companion.onTailcatUpdate = (status) => { tailcatStatus = status; };
    companion.onPortalUpdate = (status) => { portalStatus = status; };
    companion.onSshUpdate = (status) => { sshStatus = status; };
    void (async () => {
      try {
        apply(await companion.getSettings());
      } catch (e) {
        loadError = errorMessage(e);
      }
    })();
    return () => {
      companion.onTailcatUpdate = undefined;
      companion.onPortalUpdate = undefined;
      companion.onSshUpdate = undefined;
    };
  });

  async function save() {
    error = '';
    saving = true;
    try {
      apply(
        await companion.saveSettings({
          publicUrl: draft.publicUrl.trim(),
          pairingTtlMinutes: Number(draft.pairingTtlMinutes),
          maxUploadMb: Number(draft.maxUploadMb),
          allowedUploadTypes: parseTypes(typesText),
          bridgeEnabled: draft.bridgeEnabled,
          tailcatEnabled: draft.tailcatEnabled,
          tailcatAddress: draft.tailcatAddress,
          tailcatPort: Number(draft.tailcatPort),
          deviceBind: draft.deviceBind.trim(),
          pairingHttps: draft.pairingHttps,
          tlsSelfSigned: draft.tlsSelfSigned,
          portalEnabled: draft.portalEnabled,
          relayUrl: draft.relayUrl.trim(),
          portalName: draft.portalName.trim(),
          // Round-tripped like tailcatAddress: the daemon keeps its own value while the portal
          // runs, so a stale page echoing an older URL cannot wipe it.
          portalUrl: draft.portalUrl.trim(),
          allowedOrigins: parseOrigins(originsText),
          sshEnabled: draft.sshEnabled,
          sshHost: draft.sshHost.trim(),
          sshUser: draft.sshUser.trim(),
          sshPort: Number(draft.sshPort),
          sshKeyPath: draft.sshKeyPath.trim(),
          sshRemoteBind: draft.sshRemoteBind.trim(),
          allowHeadlessSessions: draft.allowHeadlessSessions,
          // Sent as a number because the daemon refuses a string for a `u64` with its own field
          // name ("dialogTimeoutSeconds must be a non-negative whole number."), and that sentence
          // is what the save bar shows.
          dialogTimeoutSeconds: Number(draft.dialogTimeoutSeconds),
          maxManagedSessions: Number(draft.maxManagedSessions),
          // Sent as typed: the daemon canonicalises each entry and answers a 400 with its own
          // sentence for a relative, missing, file or system-root path, and that sentence is
          // what the save bar shows verbatim.
          sessionRoots: [...draft.sessionRoots],
          // Both sent as the daemon expects: a number for the u64 (the daemon refuses a string
          // with its own sentence) and the path trimmed (empty means auto-detect).
          voiceHelperIdleSeconds: Number(draft.voiceHelperIdleSeconds),
          voiceHome: draft.voiceHome.trim(),
          // Sent as the edited list and its default: the daemon refuses an invalid name, a
          // duplicate, an empty list or a default outside the list with its own sentence, and
          // that sentence is what the save bar shows.
          intercomOperators: [...draft.intercomOperators],
          intercomOperator: draft.intercomOperator,
          intercomFederatedSession: draft.intercomFederatedSession.trim(),
          intercomGateways: [...draft.intercomGateways],
          // Daemon gateway: the daemon validates the operator, the session (distinct from the
          // federation one) and the peer prefixes and refuses with its own sentence.
          intercomGatewayMode: normalizeGatewayMode(draft.intercomGatewayMode),
          intercomGatewayOperator: (draft.intercomGatewayOperator ?? '').trim(),
          intercomGatewaySession: (draft.intercomGatewaySession ?? '').trim(),
          intercomGatewayPeers: [...(draft.intercomGatewayPeers ?? [])]
        })
      );
      toasts.show(t('settings.toast.saved'), 'success');
    } catch (e) {
      error = errorMessage(e);
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{t('settings.hero.title')} · Gentle Companion</title></svelte:head>

<div class="page automation-workspace">
  <PageHero art="settings" eyebrow={t('settings.hero.eyebrow')} title={t('settings.hero.title')} subtitle={t('settings.hero.subtitle')} />

  <div class="settings-tabs" role="tablist" aria-label={t('settings.tabs.label')}>
    <button id="settings-general-tab" type="button" role="tab" aria-selected={tab === 'general'} aria-controls="settings-general-panel" tabindex={tab === 'general' ? 0 : -1} onclick={() => { tab = 'general'; }} onkeydown={tabKey}>{t('settings.tab.general')}</button>
    <button id="settings-usage-tab" type="button" role="tab" aria-selected={tab === 'usage'} aria-controls="settings-usage-panel" tabindex={tab === 'usage' ? 0 : -1} onclick={() => { tab = 'usage'; }} onkeydown={tabKey}>{t('settings.tab.usage')}</button>
  </div>

  <div class="settings-panel stack" id="settings-general-panel" role="tabpanel" aria-labelledby="settings-general-tab" tabindex="0" hidden={tab !== 'general'}>
  <section class="card tile section" aria-labelledby="appearance">
    <div class="section-copy">
      <h2 id="appearance">{t('settings.appearance.title')}</h2>
      <p class="muted">{t('settings.appearance.hint')}</p>
    </div>
    <div class="themes" role="radiogroup" aria-labelledby="appearance">
      {#each themes as option (option.value)}
        <button class="theme-option" role="radio" aria-checked={theme.preference === option.value} onclick={() => theme.set(option.value)}>
          <span class="swatch {option.value}" aria-hidden="true"><Icon name={option.icon} /></span>
          <strong>{option.label}</strong>
          <span class="subtle">{option.hint}</span>
        </button>
      {/each}
    </div>
  </section>

  <section class="card tile section" aria-labelledby="catalogue">
    <div class="section-copy">
      <h2 id="catalogue">{t('settings.catalogue.label')}</h2>
      <p class="muted">{t('settings.catalogue.hint')}</p>
    </div>
    <div class="themes catalogue" role="radiogroup" aria-labelledby="catalogue">
      {#each catalogues as option (option.value)}
        <button
          class="theme-option"
          role="radio"
          aria-checked={theme.catalogue === option.value}
          disabled={option.value === 'custom' ? undefined : theme.resolved !== 'dark'}
          onclick={() => theme.setCatalogue(option.value)}>
          <span
            class="swatch catalogue-{option.value}"
            aria-hidden="true"
            style:--swatch-bg={theme.customPalette['--bg']}
            style:--swatch-border={theme.customPalette['--border']}
            style:--swatch-accent={theme.customPalette['--accent']}><Icon name="sparkle" /></span>
          <strong>{option.label}</strong>
          <span class="subtle">{option.hint}</span>
        </button>
      {/each}
    </div>
    {#if theme.resolved !== 'dark'}
      <p class="muted catalogue-note">{t('settings.catalogue.darkonly')}</p>
    {/if}
    {#if theme.catalogue === 'custom'}
      <div class="palette-editor">
        <p class="muted palette-hint">{t('settings.palette.hint')}</p>
        <!-- The name of the palette in force. Renaming keeps the id, so the document keeps
             painting this palette and the selection survives the edit. -->
        <div class="palette-name">
          <label for="palette-name">{t('settings.palette.name.label')}</label>
          <input
            id="palette-name"
            class="input"
            type="text"
            value={activePalette?.name ?? ''}
            onchange={(event) => theme.renameCustomPalette(theme.activePaletteId, event.currentTarget.value)} />
        </div>
        <!-- The theme the active palette is for. A palette only paints in its own theme, so
             this has to be changeable: a palette created in the dark theme can be moved to the
             light one instead of being retyped. -->
        <div class="palette-mode" role="group" aria-label={t('settings.palette.mode.label')}>
          <span class="palette-mode-label">{t('settings.palette.mode.label')}</span>
          {#each paletteModes as mode (mode)}
            <button
              type="button"
              class="btn btn-sm"
              aria-pressed={activePalette?.mode === mode}
              onclick={() => theme.setCustomPaletteMode(theme.activePaletteId, mode)}>
              {paletteModeLabel(mode)}
            </button>
          {/each}
        </div>
        {#if paletteModeMismatch && activePalette}
          <!-- Why the colours below are not on screen: the palette is for the other theme. -->
          <p class="muted palette-mode-note">
            {t('settings.palette.mode.mismatch', { mode: paletteModeLabel(activePalette.mode) })}
          </p>
        {/if}
        <!-- The saved palettes. A button per row applies it and says which theme it is for; the
             row's own delete button removes it, and is disabled while it is the only one left. -->
        <div class="palette-list" role="group" aria-label={t('settings.palette.list.aria')}>
          {#each theme.palettes as palette (palette.id)}
            <div class="palette-row">
              <button
                type="button"
                class="btn btn-sm palette-apply"
                aria-pressed={palette.id === theme.activePaletteId}
                onclick={() => theme.selectCustomPalette(palette.id)}>
                {palette.name}
                <span class="palette-mode-badge">{paletteModeLabel(palette.mode)}</span>
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-sm palette-delete"
                disabled={theme.palettes.length === 1}
                aria-label={t('settings.palette.delete.aria', { name: palette.name })}
                title={theme.palettes.length === 1
                  ? t('settings.palette.delete.last')
                  : t('settings.palette.delete.aria', { name: palette.name })}
                onclick={() => theme.deleteCustomPalette(palette.id)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          {/each}
          <button type="button" class="btn btn-sm palette-add" onclick={() => theme.addCustomPalette()}>
            <Icon name="plus" size={14} />
            {t('settings.palette.add')}
          </button>
        </div>
        <div class="palette-colors" role="group" aria-label={t('settings.palette.group.aria')}>
          {#each paletteFields as field (field.token)}
            <!-- A div rather than a label wrapping the input: the reset button inside a label
                 would also open the colour picker when it is pressed. -->
            <div class="palette-color">
              <label for={field.id}>{field.label}</label>
              <input
                id={field.id}
                type="color"
                value={field.value}
                oninput={(event) => theme.setCustomToken(field.token, event.currentTarget.value)} />
              <!-- One token only: this is the undo for a colour that was changed by mistake,
                   without throwing away the rest of the palette. -->
              <button
                type="button"
                class="btn btn-ghost btn-sm palette-token-reset"
                aria-label={t('settings.palette.token.reset', { token: field.label })}
                title={t('settings.palette.token.reset', { token: field.label })}
                onclick={() => theme.resetCustomToken(field.token)}>
                <Icon name="refresh" size={14} />
              </button>
            </div>
          {/each}
        </div>
        <button type="button" class="btn palette-reset" onclick={() => theme.resetCustomPalette()}>
          {t('settings.palette.reset')}
        </button>
      </div>
    {/if}
  </section>

  <section class="card tile section" aria-labelledby="density">
    <div class="section-copy">
      <h2 id="density">{t('settings.density.label')}</h2>
      <p class="muted">{t('settings.density.hint')}</p>
    </div>
    <div class="themes density" role="radiogroup" aria-labelledby="density">
      {#each densities as option (option.value)}
        <button class="theme-option" role="radio" aria-checked={theme.density === option.value} onclick={() => theme.setDensity(option.value)}>
          <span class="swatch" aria-hidden="true"><Icon name={option.icon} /></span>
          <strong>{option.label}</strong>
          <span class="subtle">{option.hint}</span>
        </button>
      {/each}
    </div>
  </section>

  <section class="card tile section" aria-labelledby="language">
    <div class="section-copy">
      <h2 id="language">{t('lang.label')}</h2>
    </div>
    <div class="lang" role="group" aria-label={t('lang.label')}>
      {#each LOCALES as locale}
        <button
          class="lang-btn"
          class:active={$langStore === locale}
          aria-pressed={$langStore === locale}
          onclick={() => setLang(locale)}
        >
          {localeName(locale)}
        </button>
      {/each}
    </div>
  </section>

  <section class="card tile section" aria-labelledby="device-permissions">
    <div class="section-copy">
      <h2 id="device-permissions">{t('settings.notifications.title')}</h2>
      <p class="muted">{t('settings.notifications.hint')}</p>
    </div>
    <DevicePermissions />
  </section>

  {#if !companion.isAdmin}
    <!-- Daemon settings live on the computer running Pi. -->
  {:else if loadError}
    <div class="card empty"><span class="empty-icon"><Icon name="alert" /></span><h2>{t('settings.loaderror.title')}</h2><p>{loadError}</p></div>
  {:else if data}
    <form class="stack" onsubmit={(event) => { event.preventDefault(); void save(); }}>
      <section class="card tile section" aria-labelledby="pairing">
        <div class="section-copy">
          <h2 id="pairing">{t('settings.pairing.title')}</h2>
          <p class="muted">{t('settings.pairing.hint')}</p>
        </div>
        <div class="fields">
          <div class="field">
            <label for="public-url">{t('settings.pairing.publicurl.label')}</label>
            <input id="public-url" class="input" type="url" inputmode="url" placeholder={t('settings.pairing.publicurl.placeholder')}
              bind:value={draft.publicUrl} disabled={data.effective.publicUrlFromEnv} autocomplete="off" spellcheck="false" />
            {#if data.effective.publicUrlFromEnv}
              <span class="hint">{t('settings.pairing.publicurl.hint.env', { env: 'GENTLE_COMPANION_PUBLIC_URL', url: data.effective.publicUrl })}</span>
            {:else}
              <span class="hint">{t('settings.pairing.publicurl.hint.default', { url: data.about.deviceUrl })}</span>
            {/if}
          </div>
          <div class="field short">
            <label for="ttl">{t('settings.pairing.ttl.label')}</label>
            <div class="unit"><input id="ttl" class="input" type="number" min="1" max="60" inputmode="numeric" bind:value={draft.pairingTtlMinutes} required /><span>{t('settings.pairing.ttl.unit')}</span></div>
            <span class="hint">{t('settings.pairing.ttl.hint')}</span>
          </div>
        </div>
      </section>

      <section class="card tile section" aria-labelledby="files">
        <div class="section-copy">
          <h2 id="files">{t('settings.files.title')}</h2>
          <p class="muted">{t('settings.files.hint')}</p>
        </div>
        <div class="fields">
          <div class="field short">
            <label for="max-upload">{t('settings.files.max.label')}</label>
            <div class="unit"><input id="max-upload" class="input" type="number" min="1" max={data.limits.maxUploadMb} inputmode="numeric" bind:value={draft.maxUploadMb} required /><span>{t('settings.files.max.unit')}</span></div>
            <span class="hint">{t('settings.files.max.hint', { max: data.limits.maxUploadMb })}</span>
          </div>
          <div class="field">
            <label for="upload-types">{t('settings.files.types.label')}</label>
            <input id="upload-types" class="input" type="text" placeholder={t('settings.files.types.placeholder')} bind:value={typesText}
              autocomplete="off" spellcheck="false" aria-describedby="upload-types-hint" />
            <span class="hint" id="upload-types-hint">{t('settings.files.types.hint')}</span>
          </div>
        </div>
      </section>

      <section class="card tile section" aria-labelledby="bridge">
        <div class="section-copy">
          <h2 id="bridge">{t('settings.bridge.title')}</h2>
          <p class="muted">{t('settings.bridge.label')}</p>
        </div>
        <div class="fields">
          <label class="check-field"><input type="checkbox" bind:checked={draft.bridgeEnabled} aria-describedby="bridge-hint" /><span>{t('settings.bridge.label')}</span></label>
          <span class="hint" id="bridge-hint">{t('settings.bridge.hint')}</span>
        </div>
      </section>

      <section class="card tile section" aria-labelledby="tailcat">
        <div class="section-copy">
          <h2 id="tailcat">{t('settings.tailcat.title')}</h2>
          <p class="muted">{t('settings.tailcat.hint')}</p>
          {#if tailcatStatus}
            <p class="tailcat-status {statusClass(tailcatStatus)}" aria-live="polite">
              <span class="dot" aria-hidden="true"></span>
              <span class="tailcat-status-text">{statusText(tailcatStatus)}</span>
            </p>
          {/if}
          <p class="muted tailcat-status-hint">{t('settings.tailcat.status.hint')}</p>
        </div>
        <div class="fields">
          <label class="check-field">
            <input type="checkbox" bind:checked={draft.tailcatEnabled} aria-describedby="tailcat-hint" />
            <span>{t('settings.tailcat.label')}</span>
          </label>
          <div class="field">
            <label for="device-bind">{t('settings.device.bind.label')}</label>
            <div class="unit">
              <input id="device-bind" class="input" type="text" placeholder="0.0.0.0:43722" bind:value={draft.deviceBind} />
            </div>
            <span class="hint">{t('settings.device.bind.hint')}</span>
          </div>
          <div class="field">
            <label class="check-field" for="tls-self-signed">
              <input id="tls-self-signed" type="checkbox" bind:checked={draft.tlsSelfSigned} aria-describedby="tls-hint" />
              <span>{t('settings.tls.label')}</span>
            </label>
            <span class="hint" id="tls-hint">{t('settings.tls.hint')}</span>
          </div>
          <div class="field">
            <label class="check-field" for="pairing-https">
              <input id="pairing-https" type="checkbox" bind:checked={draft.pairingHttps} aria-describedby="pairing-https-hint" />
              <span>{t('settings.pairing.https.label')}</span>
            </label>
            <span class="hint" id="pairing-https-hint">{t('settings.pairing.https.hint')}</span>
          </div>
          <div class="field">
            <label for="tailcat-port">{t('settings.tailcat.port.label')}</label>
            <div class="unit">
              <input id="tailcat-port" class="input" type="number" min="0" max="65535" bind:value={draft.tailcatPort} />
            </div>
            <span class="hint">{t('settings.tailcat.port.hint')}</span>
          </div>
          {#if tailcatStatus && tailcatStatus.running}
            <div class="field">
              <label for="tailcat-address">{t('settings.tailcat.address.label')}</label>
              <div class="unit">
                <input id="tailcat-address" class="input" type="text" readonly value={tailcatStatus.address} />
                <button type="button" class="btn copy" onclick={() => { if (tailcatStatus) navigator.clipboard.writeText(tailcatStatus.address); }}><Icon name="copy" size={14} /></button>
              </div>
              {#if data?.tailcatQrSvg}
                <div class="qr tailcat-qr">{@html data.tailcatQrSvg}</div>
                <span class="hint">{t('settings.tailcat.qr.hint')}</span>
              {/if}
              <span class="hint" id="tailcat-hint">{t('settings.tailcat.address.hint')}</span>
            </div>
          {:else if tailcatStatus && tailcatStatus.error}
            <div class="field field-error">
              <span class="hint" id="tailcat-hint" role="alert">{t('settings.tailcat.error')}: {tailcatStatus.error}</span>
            </div>
          {:else if draft.tailcatEnabled}
            <div class="field">
              <span class="hint">{t('settings.tailcat.starting')}</span>
            </div>
          {:else}
            <span class="hint">{t('settings.tailcat.disabled.hint')}</span>
          {/if}
        </div>
      </section>

      <section class="card tile section" aria-labelledby="portal">
        <div class="section-copy">
          <h2 id="portal">{t('settings.portal.title')}</h2>
          <p class="muted">{t('settings.portal.hint')}</p>
          {#if portalStatus}
            <p class="tailcat-status {portalClass(portalStatus)}" aria-live="polite">
              <span class="dot" aria-hidden="true"></span>
              <span class="tailcat-status-text">{portalText(portalStatus)}</span>
            </p>
          {/if}
          <p class="muted tailcat-status-hint">{t('settings.portal.status.hint')}</p>
          <p class="muted tailcat-status-hint">{t('settings.portal.install.hint')}</p>
        </div>
        <div class="fields">
          <label class="check-field">
            <input id="portal-enabled" type="checkbox" bind:checked={draft.portalEnabled} aria-describedby="portal-hint" />
            <span>{t('settings.portal.label')}</span>
          </label>
          <div class="field">
            <label for="relay-url">{t('settings.portal.relay.label')}</label>
            <input id="relay-url" class="input" type="url" inputmode="url" placeholder={t('settings.portal.relay.placeholder')}
              bind:value={draft.relayUrl} autocomplete="off" spellcheck="false" aria-describedby="relay-url-hint" />
            <span class="hint" id="relay-url-hint">{t('settings.portal.relay.hint')}</span>
          </div>
          <div class="field">
            <label for="portal-name">{t('settings.portal.name.label')}</label>
            <input id="portal-name" class="input" type="text" placeholder={t('settings.portal.name.placeholder')}
              bind:value={draft.portalName} autocomplete="off" spellcheck="false" aria-describedby="portal-name-hint" />
            <span class="hint" id="portal-name-hint">{t('settings.portal.name.hint')}</span>
          </div>
          <div class="field">
            <label for="portal-origins">{t('settings.portal.origins.label')}</label>
            <input id="portal-origins" class="input" type="text" placeholder={t('settings.portal.origins.placeholder')}
              bind:value={originsText} autocomplete="off" spellcheck="false" aria-describedby="portal-origins-hint" />
            <span class="hint" id="portal-origins-hint">{t('settings.portal.origins.hint')}</span>
          </div>
          {#if portalStatus && portalStatus.running && portalStatus.url}
            <div class="field">
              <label for="portal-url">{t('settings.portal.url.label')}</label>
              <div class="unit">
                <input id="portal-url" class="input" type="text" readonly value={portalStatus.url} />
                <button type="button" class="btn copy" id="portal-copy" onclick={() => { if (portalStatus) navigator.clipboard.writeText(portalStatus.url); }}><Icon name="copy" size={14} /></button>
              </div>
              <span class="hint" id="portal-hint">{t('settings.portal.url.hint')}</span>
              {#if data?.portalQrSvg}
                <div class="qr portal-qr">{@html data.portalQrSvg}</div>
                <span class="hint">{t('settings.portal.qr.hint')}</span>
              {/if}
            </div>
          {:else if portalStatus && portalStatus.error}
            <div class="field field-error">
              <span class="hint" id="portal-hint" role="alert">{t('settings.portal.error')}: {portalStatus.error}</span>
            </div>
          {:else if draft.portalEnabled}
            <div class="field">
              <span class="hint" id="portal-hint">{t('settings.portal.starting')}</span>
            </div>
          {:else}
            <span class="hint" id="portal-hint">{t('settings.portal.disabled.hint')}</span>
          {/if}
        </div>
      </section>

      <!-- The outward variant, and optional: the hint below says so before any field is read. -->
      <section class="card tile section" aria-labelledby="ssh">
        <div class="section-copy">
          <h2 id="ssh">{t('settings.ssh.title')}</h2>
          <p class="muted">{t('settings.ssh.hint')}</p>
          {#if sshStatus}
            <p class="tailcat-status {sshClass(sshStatus)}" aria-live="polite">
              <span class="dot" aria-hidden="true"></span>
              <span class="tailcat-status-text">{sshText(sshStatus)}</span>
            </p>
          {/if}
          <p class="muted tailcat-status-hint">{t('settings.ssh.status.hint')}</p>
          <p class="muted tailcat-status-hint">{t('settings.ssh.optional.hint')}</p>
          <p class="muted tailcat-status-hint">{t('settings.ssh.publicurl.hint')}</p>
        </div>
        <div class="fields">
          <label class="check-field">
            <input id="ssh-enabled" type="checkbox" bind:checked={draft.sshEnabled} aria-describedby="ssh-hint" />
            <span>{t('settings.ssh.label')}</span>
          </label>
          <div class="field">
            <label for="ssh-host">{t('settings.ssh.host.label')}</label>
            <input id="ssh-host" class="input" type="text" placeholder={t('settings.ssh.host.placeholder')}
              bind:value={draft.sshHost} autocomplete="off" spellcheck="false" aria-describedby="ssh-host-hint" />
            <span class="hint" id="ssh-host-hint">{t('settings.ssh.host.hint')}</span>
          </div>
          <div class="field">
            <label for="ssh-user">{t('settings.ssh.user.label')}</label>
            <input id="ssh-user" class="input" type="text" placeholder={t('settings.ssh.user.placeholder')}
              bind:value={draft.sshUser} autocomplete="off" spellcheck="false" aria-describedby="ssh-user-hint" />
            <span class="hint" id="ssh-user-hint">{t('settings.ssh.user.hint')}</span>
          </div>
          <div class="field short">
            <label for="ssh-port">{t('settings.ssh.port.label')}</label>
            <div class="unit">
              <!-- 0 means the ssh default (22), which is what the daemon stores, so 0 is allowed. -->
              <input id="ssh-port" class="input" type="number" min="0" max="65535" inputmode="numeric" bind:value={draft.sshPort} aria-describedby="ssh-port-hint" />
            </div>
            <span class="hint" id="ssh-port-hint">{t('settings.ssh.port.hint')}</span>
          </div>
          <div class="field">
            <label for="ssh-key">{t('settings.ssh.key.label')}</label>
            <input id="ssh-key" class="input" type="text" placeholder={t('settings.ssh.key.placeholder')}
              bind:value={draft.sshKeyPath} autocomplete="off" spellcheck="false" aria-describedby="ssh-key-hint" />
            <span class="hint" id="ssh-key-hint">{t('settings.ssh.key.hint')}</span>
          </div>
          <div class="field">
            <label for="ssh-remote-bind">{t('settings.ssh.bind.label')}</label>
            <input id="ssh-remote-bind" class="input" type="text" placeholder={t('settings.ssh.bind.placeholder')}
              bind:value={draft.sshRemoteBind} autocomplete="off" spellcheck="false" aria-describedby="ssh-bind-hint" />
            <span class="hint" id="ssh-bind-hint">{t('settings.ssh.bind.hint')}</span>
          </div>
          <!-- No URL to copy and no QR: ssh discovers no address, so the QR keeps carrying the public
               address the operator typed. The error field is gated by the light's own rule, not by
               `error` alone: off beats a stale error, so a stopped tunnel shows grey and no red. -->
          {#if sshStatus && sshLight(sshStatus) === 'error'}
            <div class="field field-error">
              <span class="hint" id="ssh-hint" role="alert">{t('settings.ssh.error')}: {sshStatus.error}</span>
            </div>
          {:else if draft.sshEnabled}
            <div class="field">
              <span class="hint" id="ssh-hint">{t('settings.ssh.starting')}</span>
            </div>
          {:else}
            <span class="hint" id="ssh-hint">{t('settings.ssh.disabled.hint')}</span>
          {/if}
        </div>
      </section>

      <!-- Sessions the daemon may revive without anyone at the keyboard. The three fields are the
           daemon's own contract (server/src/config.rs `validate()`): allowHeadlessSessions off,
           dialogTimeoutSeconds 600, maxManagedSessions 4, with 86400 and 1..64 as the limits it
           refuses outside. A refusal names the field and reaches the save bar verbatim. -->
      <section class="card tile section" aria-labelledby="sessions">
        <div class="section-copy">
          <h2 id="sessions">{t('settings.sessions.title')}</h2>
          <p class="muted">{t('settings.sessions.hint')}</p>
          {#if draft.allowHeadlessSessions}
            {@const timeout = dialogTimeoutNotice(draft.dialogTimeoutSeconds)}
            <!-- The same warning the session page shows. Turning the switch on is what makes a
                 resume headless possible at all, so it belongs where the switch lives. -->
            <p class="headless-notice">{t('session.reactivate.headless.title')}</p>
            <ul class="headless-losses">
              {#each HEADLESS_LOSS_KEYS as key (key)}<li>{t(key)}</li>{/each}
              <li>{t(timeout.key, timeout.params)}</li>
            </ul>
          {/if}
        </div>
        <div class="fields">
          <!-- Which directories a NEW session may start in. Saved through the same PUT as the rest
               of the page, so the daemon's own refusal (relative path, missing, a file, a system
               root) arrives in the save bar verbatim. Without any root the daemon creates
               nothing, and the sentence below says so where the list would be empty. -->
          <div class="field roots-field">
            <span class="roots-label" id="session-roots-label">{t('settings.sessions.roots.label')}</span>
            {#if draft.sessionRoots.length === 0}
              <p class="hint warn" role="status">{t('settings.sessions.roots.empty')}</p>
            {:else}
              <ul class="roots" aria-labelledby="session-roots-label">
                {#each draft.sessionRoots as root (root)}
                  <li>
                    <code title={root}>{root}</code>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm roots-remove"
                      aria-label={t('settings.sessions.roots.remove', { path: root })}
                      title={t('settings.sessions.roots.remove', { path: root })}
                      onclick={() => removeRoot(root)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
            <label for="session-root-add">{t('settings.sessions.roots.add.label')}</label>
            <div class="unit">
              <input
                id="session-root-add"
                class="input"
                type="text"
                placeholder={t('settings.sessions.roots.add.placeholder')}
                bind:value={rootDraft}
                autocomplete="off"
                spellcheck="false"
                aria-describedby="session-roots-hint"
                onkeydown={(event) => {
                  // Enter stages the path instead of submitting the whole form: an unsaved page
                  // has no business saving because someone finished typing a directory.
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addRoot();
                }} />
              <button type="button" class="btn roots-add" onclick={addRoot}>
                <Icon name="plus" size={14} />{t('settings.sessions.roots.add.action')}
              </button>
            </div>
            <span class="hint" id="session-roots-hint">{t('settings.sessions.roots.hint')}</span>
          </div>
          <div class="field">
            <label class="check-field" for="allow-headless">
              <input id="allow-headless" type="checkbox" bind:checked={draft.allowHeadlessSessions} aria-describedby="allow-headless-hint" />
              <span>{t('settings.sessions.headless.label')}</span>
            </label>
            <span class="hint" id="allow-headless-hint">{t('settings.sessions.headless.hint')}</span>
          </div>
          <div class="field short">
            <label for="dialog-timeout">{t('settings.sessions.timeout.label')}</label>
            <div class="unit">
              <!-- 0 is a value, not an absence: it disables the timeout. -->
              <input id="dialog-timeout" class="input" type="number" min="0" max="86400" inputmode="numeric" bind:value={draft.dialogTimeoutSeconds} aria-describedby="dialog-timeout-hint" />
              <span>{t('settings.sessions.timeout.unit')}</span>
            </div>
            <span class="hint" id="dialog-timeout-hint">{t('settings.sessions.timeout.hint')}</span>
          </div>
          <div class="field short">
            <label for="max-managed">{t('settings.sessions.max.label')}</label>
            <input id="max-managed" class="input" type="number" min="1" max="64" inputmode="numeric" bind:value={draft.maxManagedSessions} aria-describedby="max-managed-hint" />
            <span class="hint" id="max-managed-hint">{t('settings.sessions.max.hint')}</span>
          </div>
        </div>
      </section>

      <!-- Local dictation. The model stays loaded in RAM inside the helper process; the idle
           recycle closes it after N seconds (0 = never), and voiceHome overrides the directory
           the daemon searches for the gentle-shell install. The daemon's own refusals reach the
           save bar verbatim (idle > 86400, a relative voiceHome). -->
      <section class="card tile section" aria-labelledby="voice">
        <div class="section-copy">
          <h2 id="voice">{t('settings.voice.title')}</h2>
          <p class="muted">{t('settings.voice.hint')}</p>
        </div>
        <div class="fields">
          <div class="field short">
            <label for="voice-idle">{t('settings.voice.idle.label')}</label>
            <div class="unit">
              <!-- 0 is a value, not an absence: it never recycles the helper. -->
              <input id="voice-idle" class="input" type="number" min="0" max="86400" inputmode="numeric" bind:value={draft.voiceHelperIdleSeconds} aria-describedby="voice-idle-hint" />
              <span>{t('settings.voice.idle.unit')}</span>
            </div>
            <span class="hint" id="voice-idle-hint">{t('settings.voice.idle.hint')}</span>
          </div>
          <div class="field">
            <label for="voice-home">{t('settings.voice.home.label')}</label>
            <input id="voice-home" class="input" type="text" placeholder={t('settings.voice.home.placeholder')} bind:value={draft.voiceHome} autocomplete="off" spellcheck="false" aria-describedby="voice-home-hint" />
            <span class="hint" id="voice-home-hint">{t('settings.voice.home.hint')}</span>
          </div>
        </div>
      </section>

      <!-- The named operators that sign room requests. The daemon signs with the default one and
           every console can pick another from the list; each name is also an ACL participant, so
           the help says it has to be in each room's ACL too. A refusal (bad name, duplicate,
           empty list, default outside the list) arrives in the save bar verbatim. -->
      <section class="card tile section" aria-labelledby="rooms-settings">
        <div class="section-copy">
          <h2 id="rooms-settings">{t('settings.rooms.title')}</h2>
          <p class="muted">{t('settings.rooms.hint')}</p>
        </div>
        <div class="fields">
          <div class="field">
            <span class="roots-label" id="rooms-operators-label">{t('settings.rooms.operators.label')}</span>
            <ul class="roots" aria-labelledby="rooms-operators-label">
              {#each draft.intercomOperators as name (name)}
                <li>
                  <code title={name}>{name}</code>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm roots-remove"
                    disabled={draft.intercomOperators.length <= 1}
                    aria-label={t('settings.rooms.operators.remove', { name })}
                    title={t('settings.rooms.operators.remove', { name })}
                    onclick={() => removeOperatorFromDraft(name)}>
                    <Icon name="trash" size={14} />
                  </button>
                </li>
              {/each}
            </ul>
            <label for="rooms-operator-add">{t('settings.rooms.operators.add.label')}</label>
            <div class="unit">
              <input
                id="rooms-operator-add"
                class="input"
                type="text"
                placeholder={t('settings.rooms.operators.add.placeholder')}
                bind:value={operatorDraft}
                autocomplete="off"
                spellcheck="false"
                maxlength="64"
                aria-describedby="rooms-operators-hint"
                onkeydown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addOperatorToDraft();
                }} />
              <button type="button" class="btn roots-add" onclick={addOperatorToDraft}>
                <Icon name="plus" size={14} />{t('settings.rooms.operators.add.action')}
              </button>
            </div>
            {#if operatorError}
              <p class="hint warn" role="alert">{t(operatorError)}</p>
            {/if}
            <span class="hint" id="rooms-operators-hint">{t('settings.rooms.operators.hint')}</span>
          </div>
          <div class="field short">
            <label for="rooms-default-operator">{t('settings.rooms.default.label')}</label>
            <select id="rooms-default-operator" class="input" bind:value={draft.intercomOperator} aria-describedby="rooms-default-hint">
              {#each draft.intercomOperators as name (name)}
                <option value={name}>{name}</option>
              {/each}
            </select>
            <span class="hint" id="rooms-default-hint">{t('settings.rooms.default.hint')}</span>
          </div>
          <div class="field">
            <label for="rooms-federated-session">{t('settings.rooms.federated.label')}</label>
            <input id="rooms-federated-session" class="input" type="text" bind:value={draft.intercomFederatedSession} autocomplete="off" spellcheck="false" maxlength="64" aria-describedby="rooms-federated-hint" />
            <span class="hint" id="rooms-federated-hint">{t('settings.rooms.federated.hint')}</span>
          </div>
          <div class="field">
            <span class="roots-label" id="rooms-gateways-label">{t('settings.rooms.gateways.label')}</span>
            {#if draft.intercomGateways.length}
              <ul class="roots" aria-labelledby="rooms-gateways-label">
                {#each draft.intercomGateways as gateway (gateway)}
                  <li>
                    <code title={gateway}>{gateway}</code>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm roots-remove"
                      aria-label={t('settings.rooms.gateways.remove', { gateway })}
                      title={t('settings.rooms.gateways.remove', { gateway })}
                      onclick={() => removeGatewayFromDraft(gateway)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
            <label for="rooms-gateway-add">{t('settings.rooms.gateways.add.label')}</label>
            <div class="unit">
              <input
                id="rooms-gateway-add"
                class="input"
                type="text"
                placeholder={t('settings.rooms.gateways.add.placeholder')}
                bind:value={gatewayDraft}
                autocomplete="off"
                spellcheck="false"
                aria-describedby="rooms-gateways-hint"
                onkeydown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addGatewayToDraft();
                }} />
              <button type="button" class="btn roots-add" onclick={addGatewayToDraft}>
                <Icon name="plus" size={14} />{t('settings.rooms.gateways.add.action')}
              </button>
            </div>
            {#if gatewayError}
              <p class="hint warn" role="alert">{t(gatewayError)}</p>
            {/if}
            <span class="hint" id="rooms-gateways-hint">{t('settings.rooms.gateways.hint')}</span>
          </div>
          <div class="field">
            <span class="roots-label" id="rooms-gateway-label">{t('settings.rooms.gateway.label')}</span>
            <span class="hint" id="rooms-gateway-hint">{t('settings.rooms.gateway.hint')}</span>
            {#if gatewayStatusKnown}
              <p class="hint gateway-light {gatewayLight}" role="status">
                {t(`settings.rooms.gateway.status.${gatewayLight}`)}{#if gatewayLight === 'error' && gatewayStatus.error}: {gatewayStatus.error}{/if}
              </p>
            {/if}
          </div>
          <div class="field short">
            <label for="rooms-gateway-mode">{t('settings.rooms.gateway.mode.label')}</label>
            <select id="rooms-gateway-mode" class="input" bind:value={draft.intercomGatewayMode} aria-describedby="rooms-gateway-mode-hint">
              <option value="auto">{t('settings.rooms.gateway.mode.auto')}</option>
              <option value="pi">{t('settings.rooms.gateway.mode.pi')}</option>
              <option value="daemon">{t('settings.rooms.gateway.mode.daemon')}</option>
            </select>
            <span class="hint" id="rooms-gateway-mode-hint">{t('settings.rooms.gateway.mode.hint')}</span>
          </div>
          <div class="field">
            <label for="rooms-gateway-operator">{t('settings.rooms.gateway.operator.label')}</label>
            <input id="rooms-gateway-operator" class="input" type="text" bind:value={draft.intercomGatewayOperator} autocomplete="off" spellcheck="false" maxlength="64" aria-describedby="rooms-gateway-operator-hint" />
            <span class="hint" id="rooms-gateway-operator-hint">{t('settings.rooms.gateway.operator.hint')}</span>
          </div>
          <div class="field">
            <label for="rooms-gateway-session">{t('settings.rooms.gateway.session.label')}</label>
            <input id="rooms-gateway-session" class="input" type="text" bind:value={draft.intercomGatewaySession} autocomplete="off" spellcheck="false" maxlength="64" aria-describedby="rooms-gateway-session-hint" />
            {#if gatewaySessionCollides(draft.intercomGatewaySession ?? '', draft.intercomFederatedSession)}
              <p class="hint warn" role="status">{t('settings.rooms.gateway.session.conflict')}</p>
            {/if}
            <span class="hint" id="rooms-gateway-session-hint">{t('settings.rooms.gateway.session.hint')}</span>
          </div>
          <div class="field">
            <span class="roots-label" id="rooms-gateway-peers-label">{t('settings.rooms.gateway.peers.label')}</span>
            {#if (draft.intercomGatewayPeers ?? []).length}
              <ul class="roots" aria-labelledby="rooms-gateway-peers-label">
                {#each draft.intercomGatewayPeers ?? [] as peer (peer)}
                  <li>
                    <code title={peer}>{peer}</code>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm roots-remove"
                      aria-label={t('settings.rooms.gateway.peers.remove', { peer })}
                      title={t('settings.rooms.gateway.peers.remove', { peer })}
                      onclick={() => removePeerFromDraft(peer)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
            <label for="rooms-gateway-peer-add">{t('settings.rooms.gateway.peers.add.label')}</label>
            <div class="unit">
              <input
                id="rooms-gateway-peer-add"
                class="input"
                type="text"
                placeholder={t('settings.rooms.gateway.peers.add.placeholder')}
                bind:value={peerDraft}
                autocomplete="off"
                spellcheck="false"
                maxlength="8"
                aria-describedby="rooms-gateway-peers-hint"
                onkeydown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addPeerToDraft();
                }} />
              <button type="button" class="btn roots-add" onclick={addPeerToDraft}>
                <Icon name="plus" size={14} />{t('settings.rooms.gateway.peers.add.action')}
              </button>
            </div>
            {#if peerError}
              <p class="hint warn" role="alert">{t(peerError)}</p>
            {/if}
            <span class="hint" id="rooms-gateway-peers-hint">{t('settings.rooms.gateway.peers.hint')}</span>
          </div>
        </div>
      </section>

      <!-- Appears only with unsaved edits (or a save error), docked at the bottom in thumb reach. -->
      {#if dirty || error}
        <div class="savebar" role="region" aria-label={t('settings.savebar.label')}>
          <div class="savebar-copy">
            {#if error}
              <span class="error" role="alert"><Icon name="alert" size={16} />{error}</span>
            {:else}
              <span class="chip on"><span class="dot idle" aria-hidden="true"></span><span>{t('settings.savebar.chip')}</span></span>
            {/if}
          </div>
          <div class="savebar-actions">
            <button type="button" class="btn" onclick={() => { error = ''; if (data) apply(data); }} disabled={saving}><Icon name="close" size={16} />{t('settings.savebar.discard')}</button>
            <button class="btn btn-primary" disabled={!dirty || saving}><Icon name="check" size={16} />{saving ? t('settings.savebar.saving') : t('settings.savebar.save')}</button>
          </div>
        </div>
      {/if}
    </form>
  {/if}
  </div>

  <div class="settings-panel" id="settings-usage-panel" role="tabpanel" aria-labelledby="settings-usage-tab" tabindex="0" hidden={tab !== 'usage'}>
    <section class="card tile usage-section" aria-labelledby="provider-usage-heading">
      <div class="section-copy">
        <h2 id="provider-usage-heading">{t('settings.usage.title')}</h2>
        <p class="muted">{t('settings.usage.hint1')}</p>
        <p class="subtle">{t('settings.usage.hint2')}</p>
        <p class="subtle">{t('settings.usage.hint3')}</p>
      </div>
      {#if companion.connection !== 'online'}
        <p class="usage-notice" role="status">{t('settings.usage.disconnected')}</p>
      {/if}
      {#if usage.length}
        <!-- The scroll region is focusable so keyboard users can scroll every table column. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="usage-scroll" role="region" aria-label={t('settings.usage.scroll.aria')} class:primary={false} tabindex="0">
          <table class="usage-table">
            <caption class="primary">{t('settings.usage.caption')}</caption>
            <thead><tr><th scope="col">{t('settings.usage.col.provider')}</th><th scope="col">{t('settings.usage.col.weekly')}</th><th scope="col">{t('settings.usage.col.fivehour')}</th><th scope="col">{t('settings.usage.col.tokens')}</th><th scope="col">{t('settings.usage.col.cost')}</th><th scope="col">{t('settings.usage.col.last')}</th></tr></thead>
            <tbody>
              {#each usage as snapshot (snapshot.provider.toLowerCase())}
                <tr>
                  <th scope="row"><strong>{snapshot.provider}</strong><span class="subtle">{sourceLabel(snapshot.source)}</span></th>
                  <td><strong>{snapshot.weekly ? usagePercent(snapshot.weekly) : t('settings.usage.notreported')}</strong>{#if snapshot.weekly?.resetsAt}<span class="subtle">{t('settings.usage.resets', { time: reportedTime(snapshot.weekly.resetsAt) })}</span>{/if}</td>
                  <td><strong>{snapshot.fiveHour ? usagePercent(snapshot.fiveHour) : t('settings.usage.notreported')}</strong>{#if snapshot.fiveHour?.resetsAt}<span class="subtle">{t('settings.usage.resets', { time: reportedTime(snapshot.fiveHour.resetsAt) })}</span>{/if}</td>
                  <td>{snapshot.weeklyTokens === undefined ? '—' : snapshot.weeklyTokens.toLocaleString()}</td>
                  <td>{snapshot.weeklyCost === undefined ? '—' : estimatedCost({ amount: snapshot.weeklyCost })}</td>
                  <td>
                    {#if snapshot.weekly || snapshot.fiveHour}<span>{t('settings.usage.account', { status: snapshotStatus(snapshot, usageNow), time: reportedTime(snapshot.updatedAt) })}</span>{/if}
                    {#if snapshot.sessionUpdatedAt}<span>{t('settings.usage.session', { id: snapshot.sessionId?.slice(0, 8), status: snapshotStatus({ ...snapshot, updatedAt: snapshot.sessionUpdatedAt, ended: snapshot.sessionEnded ?? snapshot.ended }, usageNow), time: reportedTime(snapshot.sessionUpdatedAt) })}</span>{/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="usage-cards" class:primary={false} aria-label={t('settings.usage.caption')}>
          {#each usage as snapshot (snapshot.provider.toLowerCase())}
            <article class="usage-card">
              <div class="usage-card-head"><strong>{snapshot.provider}</strong><span class="subtle">{sourceLabel(snapshot.source)}</span></div>
              <dl>
                <div><dt>{t('settings.usage.col.weekly')}</dt><dd>{snapshot.weekly ? usagePercent(snapshot.weekly) : t('settings.usage.notreported')}{#if snapshot.weekly?.resetsAt}<small>{t('settings.usage.resets', { time: reportedTime(snapshot.weekly.resetsAt) })}</small>{/if}</dd></div>
                <div><dt>{t('settings.usage.col.fivehour')}</dt><dd>{snapshot.fiveHour ? usagePercent(snapshot.fiveHour) : t('settings.usage.notreported')}{#if snapshot.fiveHour?.resetsAt}<small>{t('settings.usage.resets', { time: reportedTime(snapshot.fiveHour.resetsAt) })}</small>{/if}</dd></div>
                <div><dt>{t('settings.usage.col.tokens')}</dt><dd>{snapshot.weeklyTokens === undefined ? '—' : snapshot.weeklyTokens.toLocaleString()}</dd></div>
                <div><dt>{t('settings.usage.col.cost')}</dt><dd>{snapshot.weeklyCost === undefined ? '—' : estimatedCost({ amount: snapshot.weeklyCost })}</dd></div>
              </dl>
              <div class="usage-card-foot">
                {#if snapshot.weekly || snapshot.fiveHour}<div>{t('settings.usage.account', { status: snapshotStatus(snapshot, usageNow), time: reportedTime(snapshot.updatedAt) })}</div>{/if}
                {#if snapshot.sessionUpdatedAt}<div>{t('settings.usage.session', { id: snapshot.sessionId?.slice(0, 8), status: snapshotStatus({ ...snapshot, updatedAt: snapshot.sessionUpdatedAt, ended: snapshot.sessionEnded ?? snapshot.ended }, usageNow), time: reportedTime(snapshot.sessionUpdatedAt) })}</div>{/if}
              </div>
            </article>
          {/each}
        </div>
      {:else}
        <div class="usage-empty"><Icon name="activity" /><h3>{t('settings.usage.empty.title')}</h3><p class="muted">{t('settings.usage.empty.body')}</p></div>
      {/if}
    </section>
  </div>
</div>

<style>
  .check-field {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    min-height: 44px;
  }

  /* The global form-control rules give inputs a 40px min-height and a focus shadow that
     look wrong on a checkbox, especially in the light theme. AutomationEditor already
     neutralises them the same way; without this the box renders inside a stray frame.

     Measured two further faults, both from those same global rules:
       width     13px instead of 18px - the box is a flex child and `width` alone does
                 not stop flex-shrink, so it was squeezed into a tall rectangle. That
                 rectangle is what Ricardo read as "shadow above and below".
       background rgb(247,243,245) - the global input background is the LIGHT surface,
                 so in the dark theme the box paints a pale block around a native
                 checkbox. `flex: none` plus a transparent background fixes both.
     Scoped to `.check-field`, so no other input changes. */
  .check-field input {
    flex: none;
    min-height: auto;
    width: 18px;
    height: 18px;
    background: transparent;
    accent-color: var(--accent);
    box-shadow: none;
  }

  .stack {
    display: grid;
    gap: calc(24px * var(--dens));
  }

  .settings-panel[hidden] { display: none; }
  .settings-tabs { display: flex; gap: calc(8px * var(--dens)); padding: calc(6px * var(--dens)); border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: var(--clay-soft); }
  .settings-tabs button { min-height: 44px; padding: calc(10px * var(--dens)) calc(20px * var(--dens)); border: 1px solid transparent; border-radius: 12px; background: transparent; color: var(--text-2); font: inherit; font-weight: 600; cursor: pointer; }
  .settings-tabs button[aria-selected='true'] { border-color: var(--border-strong); background: var(--surface-2); color: var(--text); box-shadow: var(--clay-soft); }
  .settings-tabs button:focus-visible, .usage-scroll:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .usage-section { display: grid; gap: calc(20px * var(--dens)); padding: calc(24px * var(--dens)); min-width: 0; }
  .usage-scroll { max-width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; }
  .usage-cards { display: none; }
  .usage-table { width: 100%; min-width: 850px; border-collapse: collapse; text-align: left; font-size: 0.88rem; }
  .usage-table caption { padding: calc(12px * var(--dens)) calc(16px * var(--dens)); text-align: left; color: var(--text-2); font-size: 0.82rem; }
  .usage-table th, .usage-table td { padding: calc(14px * var(--dens)) calc(16px * var(--dens)); border-top: 1px solid var(--border); vertical-align: top; }
  .usage-table thead { color: var(--text-2); background: var(--surface-2); }
  .usage-table tbody th { font-weight: 400; }
  .usage-table .subtle { display: block; margin-top: calc(5px * var(--dens)); font-size: 0.76rem; font-weight: 400; overflow-wrap: anywhere; }
  .usage-table strong { font-variant-numeric: tabular-nums; }
  .usage-notice { padding: calc(12px * var(--dens)) calc(16px * var(--dens)); border: 1px solid var(--border); border-radius: 12px; color: var(--text-2); background: var(--surface-2); font-size: 0.88rem; }
  .usage-empty { display: grid; gap: calc(8px * var(--dens)); padding: calc(16px * var(--dens)) 0; justify-items: start; }
  .usage-empty h3 { margin: 0; font-size: 1rem; }
  @media (max-width: 760px) {
    .usage-scroll { display: none; }
    .usage-cards { display: grid; gap: calc(12px * var(--dens)); min-width: 0; }
    .usage-card { display: grid; gap: calc(14px * var(--dens)); padding: calc(16px * var(--dens)); border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: var(--clay-soft); }
    .usage-card-head { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: calc(8px * var(--dens)); }
    .usage-card-head strong { font-size: .95rem; overflow-wrap: anywhere; }
    .usage-card-head .subtle { font-size: .72rem; }
    .usage-card dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: calc(14px * var(--dens)); margin: 0; }
    .usage-card dt { color: var(--text-2); font-size: .72rem; margin-bottom: calc(5px * var(--dens)); }
    .usage-card dd { margin: 0; font-size: 1rem; font-weight: 650; overflow-wrap: anywhere; }
    .usage-card dd small { display: block; margin-top: calc(4px * var(--dens)); font-size: .7rem; font-weight: 400; color: var(--text-2); }
    .usage-card-foot { padding-top: calc(10px * var(--dens)); border-top: 1px solid var(--border); font-size: .71rem; color: var(--text-2); }
  }

  .section {
    display: grid;
    grid-template-columns: minmax(0, 240px) minmax(0, 1fr);
    gap: calc(24px * var(--dens));
    padding: calc(24px * var(--dens));
  }

  .section-copy {
    display: grid;
    align-content: start;
    gap: calc(4px * var(--dens));
  }

  .section-copy p {
    font-size: 0.88rem;
  }

  .fields .field,
  .fields .input,
  .unit,
  .unit .input {
    width: 100%;
    max-width: none;
  }

  .field {
    display: grid;
    align-content: start;
    gap: calc(7px * var(--dens));
  }
  .fields {
    display: grid;
    gap: calc(20px * var(--dens));
  }

  .short {
    max-width: 260px;
  }

  .unit {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
  }

  .unit .input {
    width: 100%;
    min-width: 0;
    flex: 1;
  }

  .unit span {
    color: var(--text-2);
    font-size: 0.9rem;
  }

  .themes {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: calc(10px * var(--dens));
  }

  .theme-option {
    display: grid;
    justify-items: start;
    gap: calc(2px * var(--dens));
    padding: calc(12px * var(--dens));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    text-align: left;
    transition: border-color 150ms var(--ease);
  }

  .theme-option:hover {
    border-color: var(--text-3);
  }

  .theme-option[aria-checked='true'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .theme-option .subtle {
    font-size: 0.8rem;
  }

  .lang {
    display: flex;
    gap: calc(6px * var(--dens));
    padding: calc(5px * var(--dens));
    border-radius: 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    width: fit-content;
    max-width: 100%;
  }

  .lang-btn {
    min-height: calc(34px * var(--dens));
    border-color: transparent;
    background: transparent;
    border-radius: 9px;
    padding-inline: 14px;
    font: inherit;
    font-size: calc(.82rem * var(--dens-fs));
    font-weight: 600;
    color: var(--text-2);
    cursor: pointer;
  }

  .lang-btn:hover {
    color: var(--text);
    background: var(--surface);
  }

  .lang-btn.active {
    background: var(--surface);
    border-color: var(--border);
    color: var(--accent-text);
    box-shadow: var(--clay-soft);
    font-weight: 700;
  }

  .swatch {
    display: grid;
    place-items: center;
    width: 100%;
    height: 56px;
    margin-bottom: calc(8px * var(--dens));
    border-radius: 9px;
    border: 1px solid var(--border);
  }

  .swatch.light {
    background: #f8f5f7;
    color: #A8517E;
  }

  .swatch.dark {
    background: #1a1218;
    color: #FFB1DD;
  }

  .swatch.system {
    background: linear-gradient(135deg, #f8f5f7 0 50%, #1a1218 50% 100%);
    color: #F095C8;
  }

  /* The catalogue has five options, not three: copying .themes verbatim would
   * put five cards in a three-column grid. */
  .themes.catalogue {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }

  /* Two options, not three: same grid, one column fewer. */
  .themes.density {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .theme-option:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  /* Swatches read their own palette, so the preview cannot drift from the
   * tokens catalogue.css actually applies. */
  .swatch.catalogue-none {
    background: #1a1218;
    color: #FFB1DD;
  }

  .swatch.catalogue-cute {
    background: #060407;
    color: #F095C8;
  }

  .swatch.catalogue-gentle {
    background: #06080f;
    color: #E0C15A;
  }

  .swatch.catalogue-sexy {
    background: #060407;
    color: #F43888;
  }

  /* The custom swatch is the person's own palette, so it reads the live values the page
   * passes in; the fallbacks are the Companion dark ones, which is what a fresh custom
   * palette starts as. */
  .swatch.catalogue-custom {
    background: var(--swatch-bg, #1a1218);
    border-color: var(--swatch-border, #342230);
    color: var(--swatch-accent, #F095C8);
  }

  .palette-editor {
    margin-top: calc(14px * var(--dens));
    padding-top: calc(14px * var(--dens));
    border-top: 1px solid var(--border-soft);
    display: grid;
    gap: calc(12px * var(--dens));
  }

  .palette-hint {
    margin: 0;
    font-size: 0.82rem;
  }

  .palette-name {
    display: grid;
    gap: calc(6px * var(--dens));
    font-size: 0.85rem;
    color: var(--text-2);
  }

  /* The saved palettes wrap: one row per palette, with the add action last. */
  .palette-list {
    display: flex;
    flex-wrap: wrap;
    gap: calc(8px * var(--dens));
  }

  /* Which theme the active palette is for, and the control that changes it. */
  .palette-mode {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: calc(8px * var(--dens));
  }

  .palette-mode-label {
    font-size: 0.85rem;
    color: var(--text-2);
  }

  .palette-mode [aria-pressed='true'] {
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .palette-mode-note {
    margin: 0;
    font-size: 0.82rem;
  }

  /* The mode inside a row: readable, small, and not a second thing to press. */
  .palette-mode-badge {
    margin-left: calc(6px * var(--dens));
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-2);
  }

  .palette-row {
    display: inline-flex;
    align-items: center;
    gap: calc(2px * var(--dens));
  }

  /* The active palette reads as chosen without becoming a different kind of control. */
  .palette-apply[aria-pressed='true'] {
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .palette-delete {
    flex: none;
    min-height: calc(30px * var(--dens));
    color: var(--text-2);
  }

  .palette-colors {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: calc(10px * var(--dens));
  }

  .palette-color {
    display: flex;
    align-items: center;
    gap: calc(10px * var(--dens));
    padding: calc(8px * var(--dens)) calc(10px * var(--dens));
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: 0.85rem;
    color: var(--text-2);
  }

  .palette-color label {
    flex: 1;
    min-width: 0;
    cursor: pointer;
  }

  .palette-color input[type='color'] {
    width: calc(34px * var(--dens));
    height: calc(26px * var(--dens));
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: none;
    cursor: pointer;
  }

  /* Small enough to sit beside a swatch without becoming the thing you press by accident. */
  .palette-token-reset {
    flex: none;
    min-height: calc(26px * var(--dens));
    padding: calc(2px * var(--dens)) calc(6px * var(--dens));
    color: var(--text-2);
  }

  .palette-reset {
    justify-self: start;
  }

  .catalogue-note {
    margin: calc(10px * var(--dens)) 0 0;
    font-size: 0.82rem;
  }

  .savebar {
    position: sticky;
    bottom: 12px;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: calc(12px * var(--dens));
    padding: calc(10px * var(--dens)) calc(10px * var(--dens)) calc(10px * var(--dens)) calc(16px * var(--dens));
    border: 1px solid var(--accent-line);
    border-radius: var(--radius-bento);
    background: var(--surface);
    box-shadow: var(--shadow);
    animation: savebar-in 200ms var(--ease);
  }

  .savebar-copy {
    min-width: 0;
  }

  .savebar-actions {
    display: flex;
    gap: calc(8px * var(--dens));
  }

  .savebar-actions .btn {
    min-width: 112px;
    border-radius: 14px;
  }

  @keyframes savebar-in {
    from {
      transform: translateY(12px);
    }
  }

  .error {
    display: inline-flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    color: var(--danger);
    font-size: 0.9rem;
  }

  @media (max-width: 760px) {
    .usage-section { padding: calc(18px * var(--dens)); }
    .settings-tabs button { flex: 1; }
    .section {
      grid-template-columns: minmax(0, 1fr);
      gap: calc(16px * var(--dens));
      padding: calc(18px * var(--dens));
    }

    .themes {
      gap: calc(8px * var(--dens));
    }

    .themes.catalogue {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .short {
      max-width: none;
    }

    .lang {
      width: 100%;
    }

    .lang-btn {
      flex: 1;
    }

    .savebar {
      flex-direction: column;
      align-items: stretch;
      padding: calc(12px * var(--dens));
    }

    .savebar-actions .btn {
      flex: 1;
      min-height: 48px;
    }
  }

  .tailcat-qr,
  .portal-qr {
    width: 180px;
    margin: calc(10px * var(--dens)) 0 calc(6px * var(--dens));
  }
  .tailcat-qr :global(svg),
  .portal-qr :global(svg) {
    width: 100%;
    height: auto;
    display: block;
  }

  .tailcat-status {
    display: inline-flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    font-size: 0.9rem;
    margin: calc(6px * var(--dens)) 0 calc(2px * var(--dens));
  }
  .tailcat-status .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    flex: none;
    background: #94a3b8;
  }
  .tailcat-status.ok .dot { background: #22c55e; }
  .tailcat-status.error .dot { background: #ef4444; }
  .tailcat-status.pending .dot { background: #eab308; }
  .tailcat-status.off .dot { background: #94a3b8; }
  .tailcat-status-hint { margin-top: calc(2px * var(--dens)); font-size: 0.85rem; }
  .field-error .hint { color: var(--danger); }

  /* The session-roots editor: one row per allowed directory, each with its own remove button. A
     canonical path is not editable in place -- the daemon would re-canonicalise whatever was
     typed -- so a wrong root is removed and added again. */
  .roots-field .roots-label {
    font-size: 0.85rem;
    font-weight: 600;
  }

  .roots {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: calc(6px * var(--dens));
  }

  .roots li {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    min-width: 0;
    padding: calc(4px * var(--dens)) calc(4px * var(--dens)) calc(4px * var(--dens)) calc(12px * var(--dens));
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-sunken);
  }

  .roots li code {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-2);
  }

  .roots-remove {
    flex: none;
  }

  .roots-add {
    flex: none;
  }

  .field .hint.warn {
    color: var(--warning);
  }

  /* The headless warning inside the Sessions section: a nested list, because each line is its own
     absence (voice, the three relayed dialogs, an extension's own dialog, the timeout). */
  .headless-notice {
    margin: 0;
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    color: var(--text);
    background: var(--surface-2);
    font-size: 0.84rem;
    font-weight: 600;
  }

  .headless-losses {
    margin: 0;
    padding-left: calc(20px * var(--dens));
    color: var(--text-2);
    font-size: 0.82rem;
    display: grid;
    gap: calc(4px * var(--dens));
  }

  .gateway-light.applying { color: var(--ok); }
  .gateway-light.paused { color: var(--warning); }
  .gateway-light.unconfigured { color: var(--text-2); }
  .gateway-light.error { color: var(--danger); }
</style>

<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import SessionCard from '#lib/SessionCard.svelte';
  import FederatedSessionRow from '#lib/FederatedSessionRow.svelte';
  import { readFederatedPeer, type FederatedPeerRow } from '#lib/federation-sessions.ts';
  import { displayName, isLocalAlias, readAliases, type AliasMap } from '#lib/federation-aliases.ts';
  import PageHero from '#lib/PageHero.svelte';
  import PullToRefresh from '#lib/PullToRefresh.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import { prettyPath, sessionTitle } from '#lib/format.ts';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import { goto } from '$app/navigation';
  import {
    createSessionAnswerState,
    createSessionBody,
    createSessionErrorState,
    createSessionPath,
    createdSessionVisible,
    cwdPickerMode,
    modelSuggestions,
    sessionRootOptions,
    type CreateSessionAnswer,
    type NewSessionState
  } from '#lib/new-session.ts';
  import { HEADLESS_LOSS_KEYS, dialogTimeoutNotice } from '#lib/reactivate.ts';
  import { CAPABILITY_REASON_KEY, sessionCapabilityReason } from '#lib/session-capability.ts';

  /**
   * The filter values this screen offers, and only those: `all` plus the three states worth
   * separating. `sharing_off`, `reconnecting` and `disconnected_live` are alive and stay in `all` --
   * they are states to read on a row, not reasons to hide a session here.
   */
  type Filter = 'all' | 'active' | 'idle' | 'ended';
  let filter = $state<Filter>('all');

  /**
   * Sessions other machines share with me, flattened for this list (S9).
   *
   * Only `answered` rows contribute: a peer that did not answer or answered something that was not
   * federation says nothing about its sessions, and listing an empty block under "shared" would
   * turn "I never reached it" into "it shares nothing" -- the distinction the federation panel
   * already keeps and this list must not lose.
   */
  let federated = $state<{ peer: string; row: FederatedPeerRow }[]>([]);
  let aliases = $state<AliasMap>({});
  let federatedLoad = 0;

  /**
   * The daemon answers this live, one call per peer; a cached row is how a session that no longer
   * exists went on being offered as writable after a peer restarted. So it is asked again on mount,
   * on refresh, and whenever the daemon connection or the local sessions change.
   */
  async function loadFederated(): Promise<void> {
    const token = ++federatedLoad;
    try {
      const answer = await companion.request<{ peers: unknown[] }>('/api/federation/sessions');
      if (token !== federatedLoad) return;
      federated = (answer.peers ?? [])
        .map(readFederatedPeer)
        .filter((row): row is FederatedPeerRow => row !== null && row.fetch === 'answered' && (row.sessions?.length ?? 0) > 0)
        .map((row) => ({ peer: row.label || row.fingerprint.slice(0, 8), row }));
    } catch {
      if (token !== federatedLoad) return;
      // No federated block rather than a broken list: this screen's own job is the sessions of
      // this daemon, and a federation route that fails must not take it down.
      federated = [];
    }
  }

  $effect(() => {
    aliases = readAliases(typeof localStorage === 'undefined' ? null : localStorage);
  });

  $effect(() => {
    // Read so the effect re-runs when the connection state or the set of sessions moves, not on
    // every status letter: a peer's row does not change because one local session became active.
    void companion.connection;
    void companion.sessions.map((session) => session.id).join('|');
    void loadFederated();
  });

  /** Every foreign session, flattened, so one list can render both kinds. */
  const federatedSessions = $derived(
    federated.flatMap(({ peer, row }) =>
      (row.sessions ?? []).map((session) => ({
        key: row.fingerprint + ':' + session.id,
        peer,
        fingerprint: row.fingerprint,
        id: session.id,
        level: session.level,
        pendingAsks: session.pendingAsks,
        granted: session.granted,
        // The peer's own last-call state, carried through the same flattening as the grant: a field
        // that exists in the aggregate and reaches no row is how `watched` shipped disconnected.
        fetch: row.fetch
      }))
    )
  );
  let query = $state('');

  /**
   * The «Nueva sesión» dialog.
   *
   * The daemon spawns the process and answers 201 before the bridge registers the session, so a
   * `goto` on the 201 would land on the detail page's «not found» card. The dialog therefore waits
   * for the id it was given to appear in the session list and navigates then, with its own
   * «Open session» button for a session that registers late or never.
   */
  let newDialog = $state<HTMLDialogElement | null>(null);
  let creating = $state(false);
  let newState = $state<NewSessionState | null>(null);
  let newCwd = $state('');
  let newName = $state('');
  let newModel = $state('');
  let newPrompt = $state('');
  /**
   * The directories the daemon allows, from `sessionRoots`.
   *
   * `/api/settings` is admin-only, so a device reads nothing here: the cwd is free text there and
   * the daemon's own `cwd_not_allowed` sentence is the only answer it gets.
   */
  let roots = $state<string[]>([]);
  let rootsRead = $state(false);
  /** The dialog timeout the headless warning names; null while unknown (a device, or no settings). */
  let dialogTimeoutSeconds = $state<number | null>(null);
  /** Why this console may not open a session right now, or null when it may. */
  const capabilityReason = $derived(sessionCapabilityReason({ sessionsCreate: companion.sessionsCreate, allowHeadlessSessions: companion.allowHeadlessSessions, remote: companion.remote }));
  const cwdMode = $derived(cwdPickerMode(roots));
  const modelChoices = $derived(modelSuggestions(companion.sessions));
  /** The dialog-timeout line of the headless notice, in the three states the setting can be in. */
  const headlessTimeout = $derived(dialogTimeoutNotice(dialogTimeoutSeconds));

  $effect(() => {
    if (rootsRead || !companion.booted || !companion.isAdmin) return;
    rootsRead = true;
    void companion
      .getSettings()
      .then((response) => {
        roots = sessionRootOptions(response?.settings?.sessionRoots);
        const seconds = Number(response?.settings?.dialogTimeoutSeconds);
        dialogTimeoutSeconds = Number.isFinite(seconds) ? seconds : null;
      })
      .catch(() => {
        // Unreadable settings are «nothing known»: free text and the unknown-timeout sentence.
        roots = [];
        dialogTimeoutSeconds = null;
      });
  });

  function openNew() {
    if (capabilityReason !== null) return;
    newState = null;
    newCwd = '';
    newName = '';
    newModel = '';
    newPrompt = '';
    newDialog?.showModal();
  }

  function closeNew() {
    newDialog?.close();
  }

  async function submitNew() {
    if (creating) return;
    newState = null;
    creating = true;
    try {
      const answer = await companion.request<CreateSessionAnswer>(createSessionPath(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(createSessionBody({ cwd: newCwd, name: newName, model: newModel, prompt: newPrompt }))
      });
      newState = createSessionAnswerState(answer);
    } catch (error) {
      newState = createSessionErrorState(error);
    } finally {
      creating = false;
    }
  }

  /** The created session is in the list: nothing left to wait for, so open it. */
  $effect(() => {
    if (!createdSessionVisible(newState, companion.sessions)) return;
    const id = newState?.sessionId;
    if (!id) return;
    closeNew();
    void goto('/sessions/' + encodeURIComponent(id));
  });

  function openCreated() {
    const id = newState?.sessionId;
    if (!id) return;
    closeNew();
    void goto('/sessions/' + encodeURIComponent(id));
  }

  const counts = $derived({
    all: companion.sessions.length,
    active: companion.sessions.filter((s) => s.status === 'active').length,
    idle: companion.sessions.filter((s) => s.status === 'idle').length,
    ended: companion.sessions.filter((s) => s.status === 'ended').length
  });

  const filters = $derived([
    { value: 'all' as Filter, label: t('sessions.filter.all') },
    { value: 'active' as Filter, label: t('sessions.filter.working') },
    { value: 'idle' as Filter, label: t('sessions.filter.waiting') },
    { value: 'ended' as Filter, label: t('sessions.filter.ended') }
  ]);

  const shown = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    return companion.sessions.filter((session) => {
      if (filter !== 'all' && session.status !== filter) return false;
      if (!needle) return true;
      return [sessionTitle(session), session.shortTitle, prettyPath(session.cwd), session.mainModel ?? '']
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  });
$effect(() => { $langStore; });
</script>

<svelte:head><title>{t('sessions.title')} · Gentle Companion</title></svelte:head>

<PullToRefresh onrefresh={() => Promise.all([companion.refresh(), loadFederated()])} />
<div class="page automation-workspace">
  <PageHero art="sessions" eyebrow={t('sessions.eyebrow')} title={t('sessions.title')} subtitle={t('sessions.subtitle')}>
    <button class="btn-bento primary" disabled={capabilityReason !== null} onclick={openNew}><Icon name="plus" />{t('sessions.new.action')}</button>
  </PageHero>
  {#if capabilityReason}
    <!-- The reason sits below the hero, full width: inside the hero row a long sentence became a
         third flex item beside the copy block and the button, and pushed the title and subtitle
         out of shape. -->
    <p class="capability-notice" role="status">{t(CAPABILITY_REASON_KEY[capabilityReason])}</p>
  {/if}

  <div class="toolbar clay">
    <label class="search">
      <span class="field-label">{t('sessions.search.label')}</span>
      <span class="search-field"><Icon name="search" size={16} /><input class="input" type="search" placeholder={t('sessions.search.placeholder')} bind:value={query} autocomplete="off" /></span>
    </label>
    <div class="filter-field">
      <span class="field-label" id="session-status-label">{t('sessions.status.label')}</span>
      <div class="segmented scroll-x" role="group" aria-labelledby="session-status-label">
        {#each filters as option (option.value)}
          <button aria-pressed={filter === option.value} onclick={() => (filter = option.value)}>
            {option.label}<span class="badge count quiet">{counts[option.value]}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>

  {#if companion.sessions.length || federatedSessions.length}
    <p class="list-summary" role="status">
      {#if federatedSessions.length}
        {t('sessions.showing.with_federated', {
          count: shown.length,
          total: companion.sessions.length,
          unit: companion.sessions.length === 1 ? t('sessions.plural.local.one') : t('sessions.plural.local.many'),
          fcount: federatedSessions.length,
          ftotal: federatedSessions.length,
          funit: federatedSessions.length === 1 ? t('sessions.plural.federated.one') : t('sessions.plural.federated.many')
        })}
      {:else}
        {t('sessions.showing', { count: shown.length, total: companion.sessions.length, unit: companion.sessions.length === 1 ? t('sessions.plural.one') : t('sessions.plural.many') })}
      {/if}
    </p>
  {/if}

  {#if federatedSessions.length}
    <!-- Foreign sessions in the same screen as the own ones, each marked by origin (S6/S9).
         Apart and after, because a mixed list with no mark makes the reader guess which machine a
         session would run on, and the mark is the whole of S6. -->
    <section class="federated-block" aria-labelledby="sessions-federated-title">
      <h2 id="sessions-federated-title" class="federated-heading">{t('sessions.federated.title')}</h2>
      <p class="federated-intro">{t('sessions.federated.intro')}</p>
      <ul class="session-list" aria-label={t('sessions.federated.title')}>
        {#each federatedSessions as entry (entry.key)}
          <li>
            <FederatedSessionRow
              peer={entry.peer}
              name={displayName(null, aliases, entry.fingerprint, entry.id)}
              id={entry.id}
              level={entry.level}
              localName={isLocalAlias(null, aliases, entry.fingerprint, entry.id)}
              fingerprint={entry.fingerprint}
              pendingAsks={entry.pendingAsks}
              granted={entry.granted}
              fetch={entry.fetch}
            />
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if shown.length}
    {#if federatedSessions.length}
      <!-- A visible heading for the own list: once the federated block is above it, an unlabelled
           list right after it reads as part of the same group. -->
      <h2 id="sessions-local-title" class="federated-heading local-heading">{t('sessions.local.title')}</h2>
    {/if}
    <ul class="session-list" aria-label={federatedSessions.length ? t('sessions.local.title') : t('sessions.title')}>
      {#each shown as session (session.id)}<li><SessionCard {session} /></li>{/each}
    </ul>
  {:else if companion.sessions.length}
    <div class="card empty">
      <span class="empty-icon"><Icon name="search" /></span>
      <h2>{t('sessions.empty.matching.title')}</h2>
      <p>{t('sessions.empty.matching.body')}</p>
      <button class="btn btn-sm" onclick={() => ((query = ''), (filter = 'all'))}>{t('sessions.clear')}</button>
    </div>
  {:else}
    <div class="card empty">
      <span class="empty-icon"><Icon name="sessions" /></span>
      {#if companion.connection !== 'online'}
        <h2>{t('sessions.empty.waiting.title')}</h2>
        <p>{t('sessions.empty.waiting.body')}</p>
      {:else if companion.isAdmin}
        <h2>{t('sessions.empty.none.title')}</h2>
        <p>{t('sessions.empty.none.body')}</p>
      {:else}
        <h2>{t('sessions.empty.shared.title')}</h2>
        <p>{t('sessions.empty.shared.body')}</p>
      {/if}
    </div>
  {/if}
</div>

<!-- Starting a session here. Every refusal is the daemon's, verbatim: it names the directory,
     the limit or the switched-off setting, and this dialog never guesses a different reason. -->
<dialog bind:this={newDialog} class="dialog new-session" aria-labelledby="new-session-title">
  <form onsubmit={(event) => { event.preventDefault(); void submitNew(); }}>
    <h2 id="new-session-title">{t('sessions.new.title')}</h2>
    <p class="muted">{t('sessions.new.hint')}</p>

    <div class="field">
      <label for="new-session-cwd">{t('sessions.new.cwd.label')}</label>
      {#if cwdMode === 'select'}
        <!-- The daemon's own allowed directories: anything else is refused, so the operator is not
             asked to type a path the daemon will reject. -->
        <select id="new-session-cwd" class="input" bind:value={newCwd} required>
          <option value="">—</option>
          {#each roots as root (root)}<option value={root}>{root}</option>{/each}
        </select>
      {:else}
        <input id="new-session-cwd" class="input" type="text" placeholder={t('sessions.new.cwd.placeholder')}
          bind:value={newCwd} autocomplete="off" spellcheck="false" required />
      {/if}
      <span class="hint">{t('sessions.new.cwd.hint')}</span>
      {#if rootsRead && companion.isAdmin && roots.length === 0}
        <!-- Only when this console read the settings: a device knows nothing about the roots. -->
        <p class="hint warn" role="status">{t('sessions.new.cwd.noroots')}</p>
      {/if}
    </div>

    <div class="field">
      <label for="new-session-name">{t('sessions.new.name.label')}</label>
      <input id="new-session-name" class="input" type="text" placeholder={t('sessions.new.name.placeholder')}
        bind:value={newName} autocomplete="off" maxlength="120" />
    </div>

    <div class="field">
      <label for="new-session-model">{t('sessions.new.model.label')}</label>
      <!-- A datalist, not a select: the only model list this API has travels in a session
           snapshot, so on a machine with no sessions there is nothing to offer and a model id
           still has to be typeable. -->
      <input id="new-session-model" class="input" type="text" list="new-session-models"
        placeholder={t('sessions.new.model.placeholder')} bind:value={newModel} autocomplete="off" spellcheck="false" />
      <datalist id="new-session-models">
        {#each modelChoices as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
      </datalist>
      <span class="hint">{t('sessions.new.model.hint')}</span>
    </div>

    <div class="field">
      <label for="new-session-prompt">{t('sessions.new.prompt.label')}</label>
      <textarea id="new-session-prompt" class="input textarea" rows="3"
        placeholder={t('sessions.new.prompt.placeholder')} bind:value={newPrompt}></textarea>
    </div>

    <!-- What the daemon will start: the same warning the session page shows for a resume, because
         a new session is spawned headless too. -->
    <div class="headless-notice" role="note">
      <strong>{t('session.reactivate.headless.title')}</strong>
      <p>{t('sessions.new.headless.hint')}</p>
      <ul>
        {#each HEADLESS_LOSS_KEYS as key (key)}<li>{t(key)}</li>{/each}
        <li>{t(headlessTimeout.key, headlessTimeout.params)}</li>
      </ul>
    </div>

    {#if newState}
      <p class="new-session-state {newState.phase}" role={newState.phase === 'error' ? 'alert' : 'status'}>
        <span>{t(newState.messageKey, { limit: newState.limit })}</span>
        <!-- The daemon's own sentence, verbatim: it names the path, the limit or the process. -->
        {#if newState.detail}<span class="detail">{newState.detail}</span>{/if}
        {#if newState.pid}<span class="mono">{t('sessions.new.pid', { pid: newState.pid })}</span>{/if}
      </p>
      {#if newState.phase === 'created'}
        <p class="muted" role="status">{t('sessions.new.waiting')}</p>
      {/if}
    {/if}

    <div class="dialog-actions">
      <button type="button" class="btn" onclick={closeNew}>{t('sessions.new.cancel')}</button>
      {#if newState?.phase === 'created' && newState.sessionId}
        <button type="button" class="btn" onclick={openCreated}><Icon name="chevron" size={16} />{t('sessions.new.open')}</button>
      {/if}
      <!-- Once the daemon answered 201 the session exists: submitting again would spawn a second
           one, so the action stays disabled while the dialog waits to open it. -->
      <button class="btn btn-primary" disabled={creating || newState?.phase === 'created'} aria-busy={creating}>
        <Icon name="plus" size={16} />{creating ? t('sessions.new.busy') : t('sessions.new.submit')}
      </button>
    </div>
  </form>
</dialog>

<style>
  .federated-block {
    display: grid;
    gap: calc(8px * var(--dens));
    margin-top: calc(24px * var(--dens));
  }

  .federated-heading {
    font-size: 1rem;
  }

  .local-heading {
    margin-top: calc(18px * var(--dens));
  }

  .federated-intro {
    margin: 0 0 calc(4px * var(--dens));
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .toolbar { display: grid; grid-template-columns: minmax(220px, 1fr) auto; align-items: end; gap: calc(18px * var(--dens)); padding: calc(18px * var(--dens)); border-radius: 22px; box-shadow: var(--clay-raised); }
  .search, .filter-field { display: grid; gap: calc(8px * var(--dens)); min-width: 0; }
  .field-label { color: var(--text-2); font-size: 0.76rem; font-weight: 650; }
  .search-field { display: block; position: relative; min-width: 0; color: var(--text-3); }
  .search-field :global(.icon) { position: absolute; left: 13px; top: 50%; translate: 0 -50%; pointer-events: none; }
  .search .input { width: 100%; min-height: 48px; border-radius: 15px; box-shadow: var(--clay-pressed); }
  /* Two classes plus the input: the generic `.automation-workspace input` padding rule would
     otherwise win on specificity and drop the room for the magnifier icon (the placeholder sat
     on top of it). */
  .search .search-field input.input { padding-left: 40px; }
  .segmented { max-width: 100%; min-width: 0; border-radius: 15px; padding: calc(4px * var(--dens)); box-shadow: var(--clay-pressed); }
  .segmented button { min-height: 44px; padding: calc(9px * var(--dens)) calc(12px * var(--dens)); border-radius: 12px; }
  .session-list { display: grid; gap: calc(16px * var(--dens)); padding: 0; margin: 0; list-style: none; min-width: 0; }
  .session-list li { min-width: 0; }
  .list-summary { margin: calc(-4px * var(--dens)) calc(4px * var(--dens)) calc(-4px * var(--dens)); color: var(--text-2); font-size: 0.8rem; }
  .capability-notice { margin: 0; padding: calc(10px * var(--dens)) calc(12px * var(--dens)); border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2); color: var(--text-2); font-size: 0.82rem; overflow-wrap: anywhere; }
  @media (max-width: 1100px) {
    .toolbar { grid-template-columns: minmax(0, 1fr); gap: calc(16px * var(--dens)); padding: calc(16px * var(--dens)); }
    .segmented { width: 100%; }
    .segmented button { flex: 1 0 auto; }
  }

  /* The new-session dialog. Narrow enough to stay a sheet on a phone, where the keyboard takes
     half the screen. */
  .dialog.new-session {
    width: min(520px, calc(100vw - 24px));
    max-height: calc(100dvh - 48px);
    overflow: auto;
    padding: calc(20px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow);
  }

  .dialog.new-session::backdrop {
    background: var(--overlay);
    backdrop-filter: blur(2px);
  }

  .dialog.new-session form {
    display: grid;
    gap: calc(10px * var(--dens));
  }

  .dialog.new-session h2 {
    margin: 0;
  }

  .dialog.new-session .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: calc(8px * var(--dens));
    flex-wrap: wrap;
    margin-top: calc(4px * var(--dens));
  }

  .new-session-state {
    display: grid;
    gap: calc(4px * var(--dens));
    margin: 0;
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border-radius: 12px;
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    font-size: 0.86rem;
  }

  .new-session-state.error {
    border-color: var(--danger);
  }

  .new-session-state .detail {
    color: var(--text-2);
    font-size: 0.82rem;
  }

  .new-session-state .mono {
    font-family: var(--mono);
    color: var(--text-3);
    font-size: 0.8rem;
  }

  /* The headless notice: a list, because each line is its own absence (voice, the three relayed
     dialogs, an extension's own dialog, the timeout). */
  .headless-notice {
    display: grid;
    gap: calc(6px * var(--dens));
    padding: calc(10px * var(--dens)) calc(12px * var(--dens));
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 0.84rem;
  }

  .headless-notice ul {
    margin: 0;
    padding-left: calc(18px * var(--dens));
    color: var(--text-2);
    display: grid;
    gap: calc(3px * var(--dens));
  }

  .headless-notice p {
    margin: 0;
    color: var(--text-2);
    font-size: 0.82rem;
  }

  .field .hint.warn {
    color: var(--warning);
  }
</style>

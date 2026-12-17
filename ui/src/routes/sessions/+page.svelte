<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import SessionCard from '#lib/SessionCard.svelte';
  import FederatedSessionRow from '#lib/FederatedSessionRow.svelte';
  import { readFederatedPeer, type FederatedPeerRow } from '#lib/federation-sessions.ts';
  import { displayName, isLocalAlias, readAliases, type AliasMap } from '#lib/federation-aliases.ts';
  import PageHero from '#lib/PageHero.svelte';
  import PullToRefresh from '#lib/PullToRefresh.svelte';
  import clayIcon from '../../assets/clay/chat-bubble.webp';
  import { companion } from '#lib/companion.svelte.ts';
  import { prettyPath, sessionTitle } from '#lib/format.ts';
  import { t , langStore} from '#lib/i18n.svelte.ts';;
  import type { SessionStatus } from '#lib/types.ts';

  type Filter = 'all' | SessionStatus;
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

  const counts = $derived({
    all: companion.sessions.length,
    active: companion.sessions.filter((s) => s.status === 'active').length,
    idle: companion.sessions.filter((s) => s.status === 'idle').length,
    stopped: companion.sessions.filter((s) => s.status === 'stopped').length
  });

  const filters = $derived([
    { value: 'all' as Filter, label: t('sessions.filter.all') },
    { value: 'active' as Filter, label: t('sessions.filter.working') },
    { value: 'idle' as Filter, label: t('sessions.filter.waiting') },
    { value: 'stopped' as Filter, label: t('sessions.filter.ended') }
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
  <PageHero icon={clayIcon} eyebrow={t('sessions.eyebrow')} title={t('sessions.title')} subtitle={t('sessions.subtitle')} />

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

  {#if companion.sessions.length}<p class="list-summary" role="status">{t('sessions.showing', { count: shown.length, total: companion.sessions.length, unit: companion.sessions.length === 1 ? t('sessions.plural.one') : t('sessions.plural.many') })}</p>{/if}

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
    <ul class="session-list" aria-label={t('sessions.title')}>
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

<style>
  .federated-block {
    display: grid;
    gap: calc(8px * var(--dens));
    margin-top: calc(24px * var(--dens));
  }

  .federated-heading {
    font-size: 1rem;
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
  .search .input { width: 100%; min-height: 48px; padding-left: calc(38px * var(--dens)); border-radius: 15px; box-shadow: var(--clay-pressed); }
  .segmented { max-width: 100%; min-width: 0; border-radius: 15px; padding: calc(4px * var(--dens)); box-shadow: var(--clay-pressed); }
  .segmented button { min-height: 44px; padding: calc(9px * var(--dens)) calc(12px * var(--dens)); border-radius: 12px; }
  .session-list { display: grid; gap: calc(16px * var(--dens)); padding: 0; margin: 0; list-style: none; min-width: 0; }
  .session-list li { min-width: 0; }
  .list-summary { margin: calc(-4px * var(--dens)) calc(4px * var(--dens)) calc(-4px * var(--dens)); color: var(--text-2); font-size: 0.8rem; }
  @media (max-width: 1100px) {
    .toolbar { grid-template-columns: minmax(0, 1fr); gap: calc(16px * var(--dens)); padding: calc(16px * var(--dens)); }
    .segmented { width: 100%; }
    .segmented button { flex: 1 0 auto; }
  }
</style>

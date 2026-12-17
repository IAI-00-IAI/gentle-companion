<!--
  The federated side of the sessions screen (feature federated-sessions-ui, specs S1, S2, S5, S6).

  Two questions, deliberately kept apart because they answer in opposite ways:

  - **What may I do on their machine?** Their sessions, at the level THEIR daemon computed.
  - **What may they do on mine?** My shared sessions, and whether this peer is narrowed.

  S6 decides the labels: own sessions are own, another peer's are federated, and they are never
  merged into one indistinguishable list. The origin decides the word, not this component.
-->
<script lang="ts">
  import Icon from '#lib/Icon.svelte';
  import { ApiError, companion } from '#lib/companion.svelte.ts';
  import { errorMessage } from '#lib/toast.svelte.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import {
    aliasKey,
    displayName,
    readAliases,
    setAlias,
    writeAliases,
    type AliasMap
  } from '#lib/federation-aliases.ts';
  import {
    grantSummaryKey,
    grantsBody,
    isAboutSessions,
    readFederatedPeer,
    readPeerGrant,
    readSharedCandidates,
    sessionLevelKey,
    stateKey,
    type FederatedPeerRow,
    type PeerGrantRow,
    type PeerSession
  } from '#lib/federation-sessions.ts';

  let { labelFor, onchanged }: {
    /** A peer's label by fingerprint, so a grant row names the same peer the list names. */
    labelFor?: (fingerprint: string) => string | undefined;
    /** Lets the page refresh its peer list after a grant changes. */
    onchanged?: () => void;
  } = $props();

  /** What each peer shares with me, and whether it answered at all. */
  let rows = $state<FederatedPeerRow[]>([]);
  let asking = $state(false);
  let askError = $state('');

  /** My grants, per peer: what they may reach on this machine. */
  let grants = $state<PeerGrantRow[]>([]);
  let grantsError = $state('');

  /**
   * The sessions this daemon shares, as candidates for a grant.
   *
   * From `GET /api/sessions`, which already answers it, so no route was added: a second answer to
   * one question is one that goes stale. `remoteEnabled` means "shared with devices and peers",
   * NOT "shared with this peer" -- so picking one grants nothing. The grant grants, and the
   * server intersects it when it reads.
   */
  let candidates = $state<{ id: string; name: string | null }[]>([]);

  /**
   * The names this person gave to sessions on other machines.
   *
   * Local on purpose: the federated route sends `{ id, level }` with no name, and a label I invent
   * is not a fact about their machine. It is never sent back and never stored in a grant; when the
   * owner's own alias arrives it wins over this one.
   */
  let aliases = $state<AliasMap>({});
  /** The session whose alias is being edited, `<fingerprint>:<id>`, and the draft. */
  let renaming = $state<string | null>(null);
  let renameDraft = $state('');

  $effect(() => {
    aliases = readAliases(typeof localStorage === 'undefined' ? null : localStorage);
  });

  /** The name to show for a foreign session: theirs if the route ever sends one, else mine, else the id. */
  function nameOfSession(fingerprint: string, id: string, resolved: string | null = null): string {
    return displayName(resolved, aliases, fingerprint, id);
  }

  function startRename(fingerprint: string, id: string): void {
    const key = aliasKey(fingerprint, id);
    renaming = key;
    renameDraft = aliases[key] ?? '';
  }

  function commitRename(fingerprint: string, id: string): void {
    aliases = setAlias(aliases, aliasKey(fingerprint, id), renameDraft);
    writeAliases(typeof localStorage === 'undefined' ? null : localStorage, aliases);
    renaming = null;
    renameDraft = '';
  }

  /** The panel's own narrowing editor, one peer at a time. */
  let editing = $state<string | null>(null);
  let draft = $state<PeerSession[] | null>(null);
  let saving = $state(false);
  let saveError = $state('');
  let saved = $state(false);

  async function ask(): Promise<void> {
    asking = true;
    askError = '';
    try {
      const answer = await companion.request<{ peers: unknown[] }>('/api/federation/sessions');
      rows = (answer.peers ?? []).map(readFederatedPeer).filter((row): row is FederatedPeerRow => row !== null);
    } catch (cause) {
      // The route's own sentence. Rewording it would hide which of the two failures this is:
      // the registry unreadable, or this console not allowed to ask.
      askError = errorMessage(cause);
      rows = [];
    } finally {
      asking = false;
    }
  }

  async function loadCandidates(): Promise<void> {
    try {
      const answer = await companion.request<{ sessions: unknown[] }>('/api/sessions');
      candidates = (answer.sessions ?? [])
        .map(readSharedCandidates)
        .filter((entry): entry is { id: string; name: string | null } => entry !== null);
    } catch {
      // Not an error of its own: without candidates the editor still works by name, which is the
      // path that accepts a session that does not exist yet.
      candidates = [];
    }
  }

  async function loadGrants(): Promise<void> {
    grantsError = '';
    try {
      const answer = await companion.request<{ peers: unknown[] }>('/api/federation/peers');
      grants = (answer.peers ?? []).map(readPeerGrant).filter((row): row is PeerGrantRow => row !== null);
    } catch (cause) {
      grantsError = errorMessage(cause);
      grants = [];
    }
  }

  $effect(() => {
    // The roster is a live answer from each peer. When this console's own connection moves (a
    // reconnection after a daemon restart, or coming back online), rows kept from the previous
    // one are stale: a session that no longer exists would go on being offered as writable.
    void companion.connection;
    void ask();
    void loadGrants();
    void loadCandidates();
  });

  function nameOf(fingerprint: string): string {
    const known = labelFor?.(fingerprint);
    if (known) return known;
    const row = rows.find((candidate) => candidate.fingerprint === fingerprint) ?? grants.find((candidate) => candidate.fingerprint === fingerprint);
    return row?.label || fingerprint.slice(0, 8);
  }

  /** A row's sessions, or `null` when the answer said nothing about sessions. */
  function sessionsOf(row: FederatedPeerRow): PeerSession[] | null {
    return isAboutSessions(row.fetch) ? row.sessions : null;
  }

  function startEditing(row: PeerGrantRow): void {
    editing = row.fingerprint;
    saved = false;
    saveError = '';
    // `null` (not narrowed) becomes an empty draft the owner can add to; `[]` (narrowed to none)
    // starts empty too, but the choice below is what keeps them apart when saving.
    draft = row.sessions === null ? null : row.sessions.map((session) => ({ ...session }));
  }

  function stopEditing(): void {
    editing = null;
    draft = null;
    saveError = '';
    saved = false;
  }

  /** `every` vs `only` vs `none`, which is what the daemon's three states mean. */
  let mode = $state<'every' | 'only' | 'none'>('every');

  $effect(() => {
    if (editing === null) return;
    const row = grants.find((candidate) => candidate.fingerprint === editing);
    if (!row) return;
    mode = row.sessions === null ? 'every' : row.sessions.length === 0 ? 'none' : 'only';
  });

  function toggle(id: string, level: 'read' | 'write'): void {
    if (draft === null) draft = [];
    const existing = draft.find((session) => session.id === id);
    if (existing) {
      draft = draft.map((session) => (session.id === id ? { ...session, level } : session));
      return;
    }
    draft = [...draft, { id, level }];
  }

  function pick(id: string): void {
    if (draft === null) draft = [];
    if (draft.some((session) => session.id === id)) {
      draft = draft.filter((session) => session.id !== id);
      return;
    }
    // A newly picked session starts at `read`: the narrower grant, because widening is a decision
    // the owner makes explicitly and narrowing one they do not have to undo.
    draft = [...draft, { id, level: 'read' }];
  }

  /** Enough of a uuid to recognise it beside the label, not enough to hide which one it is. */
  function shortId(id: string): string {
    return id.length > 16 ? id.slice(0, 8) + '…' : id;
  }

  let newName = $state('');

  /**
   * Adds a session by the identifier a grant carries.
   *
   * Left as free text on purpose: the owner may name a session that does not exist yet, and the
   * daemon accepts it as a declaration. It grants nothing until a shared session has that id.
   */
  function addByName(): void {
    const id = newName.trim();
    if (id === '') return;
    if (draft === null) draft = [];
    if (!draft.some((session) => session.id === id)) draft = [...draft, { id, level: 'read' }];
    newName = '';
  }

  async function save(fingerprint: string): Promise<void> {
    saving = true;
    saveError = '';
    saved = false;
    try {
      const body = mode === 'every' ? null : mode === 'none' ? [] : (draft ?? []);
      const updated = await companion.request<unknown>(
        '/api/federation/peers/' + encodeURIComponent(fingerprint) + '/sessions',
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: grantsBody(body)
        }
      );
      // The daemon answers with the peer as it now stands, so this is a confirmation and not a
      // guess: the row is replaced with what it said.
      const row = readPeerGrant(updated);
      if (row) grants = grants.map((current) => (current.fingerprint === row.fingerprint ? row : current));
      saved = true;
      onchanged?.();
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      saveError = status === 404 ? t('federation.sessions.grant.conflict') : errorMessage(cause);
    } finally {
      saving = false;
    }
  }
</script>

<div class="federated">
  <!-- What each peer shares with me. Only `answered` is a statement about sessions. -->
  <section class="card summary" aria-labelledby="federated-sessions-title">
    <div class="card-head">
      <h2 id="federated-sessions-title">{t('federation.sessions.list.title')}</h2>
      <button type="button" class="btn btn-ghost btn-sm" disabled={asking} onclick={() => void ask()}>
        {asking ? t('federation.sessions.asking') : t('federation.sessions.refresh')}
      </button>
    </div>

    {#if askError !== ''}
      <div class="blocked" role="alert">
        <strong>{t('federation.notRegistry.title')}</strong>
        <code class="mono backend">{askError}</code>
      </div>
    {:else if rows.length === 0 && !asking}
      <p class="subtle">{t('federation.empty.none.body')}</p>
    {:else}
      <ul class="peer-rows">
        {#each rows as row (row.fingerprint)}
          <li class="peer-row" class:not-sessions={!isAboutSessions(row.fetch)}>
            <div class="peer-head">
              <strong>{nameOf(row.fingerprint)}</strong>
              <!-- The state, worded by the key: three phrases that must not be read as one. -->
              <span class="badge state" class:answered={isAboutSessions(row.fetch)}>{t(stateKey(row.fetch))}</span>
            </div>
            {#if !isAboutSessions(row.fetch)}
              <!-- Said beside it, not instead of it: the reader needs to know this row is about
                   reaching the peer and not about what it shares. -->
              <p class="subtle separate">{t('federation.sessions.list.separate')}</p>
              {#if row.reason}<code class="mono reason">{row.reason}</code>{/if}
            {:else if sessionsOf(row)?.length === 0}
              <p class="subtle">{t('federation.sessions.list.none.complete')}</p>
            {:else}
              <ul class="session-grants">
                {#each sessionsOf(row) ?? [] as session (session.id)}
                  <li>
                    {#if renaming === aliasKey(row.fingerprint, session.id)}
                      <input
                        class="input mono alias-input"
                        bind:value={renameDraft}
                        aria-label={t('federation.sessions.alias.label')}
                        onkeydown={(event) => {
                          if (event.key === 'Enter') { event.preventDefault(); commitRename(row.fingerprint, session.id); }
                          if (event.key === 'Escape') { event.preventDefault(); renaming = null; }
                        }}
                      />
                      <button type="button" class="btn btn-ghost btn-sm" onclick={() => commitRename(row.fingerprint, session.id)}>
                        {t('federation.sessions.alias.save')}
                      </button>
                    {:else}
                      <!-- The name, and the id beside it ALWAYS.
                           It used to appear only when the name was one I had typed, on the theory that
                           an alias of mine is not a fact about their machine and only the id is. That
                           was right about what is a fact and wrong about what the reader needs: the
                           id is how a grant is addressed, so a row without it cannot be matched to
                           anything the daemon says -- and Ricardo found exactly that. -->
                      <span class="session-name">{nameOfSession(row.fingerprint, session.id)}</span>
                      <span class="subtle mono id-tail" title={session.id}>{session.id.slice(0, 8)}</span>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm"
                        aria-label={t('federation.sessions.alias.edit')}
                        onclick={() => startRename(row.fingerprint, session.id)}
                      >{t('federation.sessions.alias.edit.short')}</button>
                    {/if}
                    <!-- The level says which machine executes. Not "Write". -->
                    <span class="badge level" class:write={session.level === 'write'} title={t(sessionLevelKey(session.level) + '.hint')}>
                      {t(sessionLevelKey(session.level), { peer: nameOf(row.fingerprint) })}
                    </span>
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
      <p class="hint">{t('federation.sessions.alias.hint')}</p>
    {/if}
  </section>

  <!-- What they may reach on THIS machine, and the narrowing editor (spec S1). -->
  <section class="card list-card" aria-labelledby="federated-grants-title">
    <div class="card-head">
      <h2 id="federated-grants-title">{t('federation.sessions.grant.title')}</h2>
    </div>

    {#if grantsError !== ''}
      <div class="blocked" role="alert">
        <strong>{t('federation.notRegistry.title')}</strong>
        <code class="mono backend">{grantsError}</code>
      </div>
    {:else if grants.length === 0}
      <p class="subtle">{t('federation.sessions.grant.none.yet')}</p>
    {:else}
      <ul class="peer-rows">
        {#each grants as row (row.fingerprint)}
          <li class="peer-row">
            <div class="peer-head">
              <strong>{nameOf(row.fingerprint)}</strong>
              <span class="subtle">{t(grantSummaryKey(row.sessions))}</span>
              {#if editing !== row.fingerprint}
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => startEditing(row)}>
                  {t('federation.sessions.grant.edit')}
                </button>
              {/if}
            </div>

            {#if editing === row.fingerprint}
              <div class="editor">
                <p class="intro">{t('federation.sessions.grant.intro')}</p>

                <fieldset class="modes">
                  <legend class="sr-only">{t('federation.sessions.grant.title')}</legend>
                  {#each [['every', 'federation.sessions.grant.unrestricted.choice'], ['only', 'federation.sessions.grant.narrowed.choice'], ['none', 'federation.sessions.grant.none.choice']] as [value, key] (value)}
                    <label class="option" class:on={mode === value}>
                      <input type="radio" name="grant-mode-{row.fingerprint}" value={value} checked={mode === value} onchange={() => (mode = value as typeof mode)} />
                      <span>{t(key)}</span>
                    </label>
                  {/each}
                </fieldset>

                {#if mode === 'only'}
                  <p class="hint">{t('federation.sessions.grant.candidates')}</p>
                  <!-- The sessions this daemon actually shares, offered by the id a grant must
                       carry and labelled with the name a person reads. Picking one grants nothing:
                       the grant grants, and the server intersects it. -->
                  <div class="picks">
                    {#each [...new Set([
                      ...candidates.map((c) => c.id),
                      ...(row.sessions ?? []).map((s) => s.id)
                    ])] as id (id)}
                      {@const chosen = (draft ?? []).find((session) => session.id === id)}
                      {@const shown = candidates.find((c) => c.id === id)?.name ?? id}
                      <label class="option" class:on={Boolean(chosen)}>
                        <input type="checkbox" checked={Boolean(chosen)} onchange={() => pick(id)} />
                        <span class="candidate">{shown}{#if shown !== id}<span class="subtle mono id-tail">{id.slice(0, 8)}</span>{/if}</span>
                        {#if chosen}
                          <!-- `read` and `write` are the only two the daemon accepts; an
                               unrecognised value here would be a 400 the owner cannot act on. -->
                          <select
                            value={chosen.level === 'write' ? 'write' : 'read'}
                            onchange={(event) => toggle(id, (event.currentTarget as HTMLSelectElement).value === 'write' ? 'write' : 'read')}
                          >
                            <option value="read">{t('federation.session.level.read')}</option>
                            <option value="write">{t('federation.session.level.write', { peer: nameOf(row.fingerprint) })}</option>
                          </select>
                        {/if}
                      </label>
                    {/each}
                  </div>

                  <div class="field">
                    <label for="grant-name-{row.fingerprint}">{t('federation.sessions.grant.name')}</label>
                    <div class="add-row">
                      <input id="grant-name-{row.fingerprint}" class="input mono" bind:value={newName} />
                      <button type="button" class="btn btn-ghost btn-sm" onclick={addByName}>{t('federation.sessions.grant.add')}</button>
                    </div>
                    <!-- The rule, stated where it is used: a name that does not exist yet is
                         accepted on purpose, and grants nothing until it does. -->
                    <p class="hint">{t('federation.sessions.grant.add.hint')}</p>
                  </div>
                {/if}

                {#if saveError !== ''}
                  <div class="blocked" role="alert">
                    <strong>{t('federation.sessions.grant.failed')}</strong>
                    <code class="mono backend">{saveError}</code>
                  </div>
                {/if}
                {#if saved}
                  <p class="hint" role="status">{t('federation.sessions.grant.saved')}</p>
                {/if}

                <div class="row">
                  <button type="button" class="btn btn-primary" disabled={saving} onclick={() => void save(row.fingerprint)}>
                    {saving ? t('federation.panel.saving') : t('federation.sessions.grant.save')}
                  </button>
                  <button type="button" class="btn btn-ghost" onclick={stopEditing}>{t('federation.sessions.grant.cancel')}</button>
                </div>
                <p class="hint">{t('federation.sessions.grant.persists')}</p>
              </div>
            {:else if row.sessions !== null && row.sessions.length > 0}
              <ul class="session-grants">
                {#each row.sessions as session (session.id)}
                  {@const grantName = candidates.find((c) => c.id === session.id)?.name ?? null}
                  <li>
                    <span class="session-name">
                      <span>{grantName ?? shortId(session.id)}</span>
                      {#if grantName}<span class="subtle mono id-tail">{shortId(session.id)}</span>{/if}
                    </span>
                    <span class="badge level" class:write={session.level === 'write'}>{t(sessionLevelKey(session.level), { peer: nameOf(row.fingerprint) })}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>

<style>
  .federated {
    display: grid;
    gap: calc(16px * var(--dens));
  }

  .peer-rows {
    display: grid;
    gap: calc(10px * var(--dens));
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .peer-row {
    display: grid;
    gap: calc(8px * var(--dens));
    padding: calc(10px * var(--dens));
    border: 1px solid var(--border-1);
    border-radius: 10px;
  }

  /* A row that says nothing about sessions is visibly not the same kind of row. */
  .peer-row.not-sessions {
    border-style: dashed;
  }

  .peer-head {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    flex-wrap: wrap;
  }

  .session-grants {
    display: grid;
    gap: calc(6px * var(--dens));
    margin: 0;
    padding: 0 0 0 calc(2px * var(--dens));
    list-style: none;
  }

  .session-grants li {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
  }

  .session-name {
    overflow-wrap: anywhere;
  }

  .candidate {
    display: flex;
    gap: calc(6px * var(--dens));
    align-items: baseline;
    min-width: 0;
  }

  .id-tail {
    font-size: 0.75rem;
  }

  .alias-input {
    min-width: 0;
    max-width: 16rem;
  }

  .separate,
  .reason {
    font-size: 0.8125rem;
  }

  .modes,
  .picks {
    display: grid;
    gap: calc(6px * var(--dens));
    margin: 0 0 calc(12px * var(--dens));
    padding: 0;
    border: 0;
    min-width: 0;
  }

  .option {
    display: flex;
    align-items: center;
    gap: calc(8px * var(--dens));
    padding: calc(8px * var(--dens));
    border: 1px solid var(--border-1);
    border-radius: 8px;
    cursor: pointer;
  }

  .option.on {
    border-color: var(--accent-ink);
    background: var(--accent-soft);
  }

  .add-row {
    display: flex;
    gap: calc(8px * var(--dens));
  }

  .editor {
    display: grid;
    gap: calc(12px * var(--dens));
  }
</style>

<!--
  The feed of a session that lives on another machine, as its own view (feature
  federated-session-panel).

  Ricardo: «en el panel de sesiones, las sesiones federadas deberían aparecer como un bloque igual
  que las nativas (con sus etiquetas y el borde discontinuo diferencial), pero el feed se debería
  abrir en un panel aparte, como hacen las nativas, no en el mismo panel de sesiones». The row keeps
  its block treatment; this route is where its feed opens.

  Why this path and not `/sessions/{id}`: that route resolves the id against THIS machine's list and
  would answer «Session not found … or your computer stopped sharing it» about a session that was
  never on this computer. A foreign session is named by the pair (peer fingerprint, id), because ids
  are only unique on the daemon they live on.

  Everything this screen knows about the session comes from `GET /api/federation/sessions` -- the
  same answer the row in the list is built from. So the level here is the peer's own computation
  (S4), never re-derived, and a grant that changes while this URL is open lands in the plain
  sentence below instead of an error page.

  The mark is not repeated: `FederatedFeed` already renders the node band and the level, and the
  owner chose that band as the whole of the mark inside the view.
-->
<script lang="ts">
  import { page } from '$app/state';
  import FederatedFeed from '#lib/FederatedFeed.svelte';
  import Icon from '#lib/Icon.svelte';
  import { companion } from '#lib/companion.svelte.ts';
  import { displayName, readAliases } from '#lib/federation-aliases.ts';
  import { readFederatedPeer } from '#lib/federation-sessions.ts';
  import { t, langStore } from '#lib/i18n.svelte.ts';

  const fingerprint = $derived(page.params.fingerprint ?? '');
  const id = $derived(page.params.id ?? '');

  /** The peer's readable label, resolved the way the row resolves it. */
  let peer = $state('');
  /** What the person calls this session; the feed shows the id beneath it. */
  let name = $state('');
  /** The level the peer's daemon computed for THIS session. */
  let level = $state<string | null>(null);
  /** Whether the list has been asked. Before that, the screen is not empty, it is waiting. */
  let asked = $state(false);
  /**
   * Whether the list actually answered.
   *
   * Kept apart from `found` on purpose: «the pair is not in the list» and «this console could not
   * read the list» are different claims, and only the first one is a fact about the session.
   */
  let listed = $state(false);
  /** Whether the list still holds this pair. A grant can change while the URL is open. */
  let found = $state(false);

  $effect(() => {
    const targetPeer = fingerprint;
    const targetSession = id;
    let cancelled = false;
    if (targetPeer === '' || targetSession === '') {
      asked = true;
      found = false;
      return;
    }
    void (async () => {
      try {
        const answer = await companion.request<{ peers: unknown[] }>('/api/federation/sessions');
        if (cancelled) return;
        listed = true;
        const row = (answer.peers ?? [])
          .map(readFederatedPeer)
          // Only an `answered` row says anything about sessions: a peer that did not answer is not
          // a peer that shares nothing, and it must not be reported as one here either.
          .find((entry) => entry !== null && entry.fingerprint === targetPeer && entry.fetch === 'answered');
        const session = row?.sessions?.find((entry) => entry.id === targetSession);
        if (!row || !session) {
          found = false;
          return;
        }
        peer = row.label || row.fingerprint.slice(0, 8);
        name = displayName(null, readAliases(typeof localStorage === 'undefined' ? null : localStorage), row.fingerprint, session.id);
        level = session.level;
        watched = row.watched === true;
        found = true;
      } catch {
        // The list could not be read, so this console knows nothing about this session. Reusing the
        // «not in the list» sentence here would claim the peer stopped sharing it; `listed` keeps
        // the two apart and the waiting branch below is the honest one.
        if (!cancelled) {
          listed = false;
          found = false;
        }
      } finally {
        if (!cancelled) asked = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  /**
   * `write` is the session's effective level, read exactly as `FederatedSessionRow.svelte` reads it.
   *
   * The level decides whether a prompt can be sent, not what can be read: the feed is the same
   * either way, and only the composer depends on this. Nothing is defaulted to `write` here -- a
   * missing level must not grant a prompt on someone else's machine.
   */
  const canWrite = $derived(level === 'write');

  /**
   * Whether the daemon watches this peer and pushes, so the feed must not poll.
   *
   * Defaults to `false`, which means "poll": the safe direction, because a feed that polls when it
   * did not need to is noise, while one that stops polling when nobody watches goes blank.
   */
  let watched = $state(false);

  $effect(() => {
    $langStore;
  });
</script>

<svelte:head><title>{found ? name : t('sessions.federated.title')} · Gentle Companion</title></svelte:head>

<div class="page federated-detail">
  {#if found}
    <header class="federated-head">
      <a class="btn btn-ghost btn-sm" href="/sessions"><Icon name="back" size={16} />{t('sessions.federated.back')}</a>
      <h1>{name}</h1>
    </header>
    <FederatedFeed {fingerprint} sessionId={id} {name} {peer} {canWrite} showHeading={false} watched={watched} />
  {:else if !asked}
    <p class="subtle" role="status">{t('federation.sessions.asking')}</p>
  {:else if !listed || companion.connection !== 'online'}
    <!-- Not «gone»: this console cannot ask, or could not read the answer, so it cannot tell. Same
         words the own session's detail page uses for the same state. -->
    <div class="card empty">
      <span class="empty-icon"><Icon name="sessions" /></span>
      <h2>{t('session.detail.waiting')}</h2>
      <p>{t('session.detail.waiting.body')}</p>
      <a class="btn btn-sm" href="/sessions"><Icon name="back" size={16} />{t('sessions.federated.back')}</a>
    </div>
  {:else}
    <!-- A plain sentence, not an error page: the peer may have stopped sharing it, or the grant
         may have changed while this URL was open. Both are ordinary, and both are answered by the
         list, which is why the way out is the same back affordance. -->
    <div class="card empty">
      <span class="empty-icon"><Icon name="link" /></span>
      <h2>{t('sessions.federated.gone.title')}</h2>
      <p>{t('sessions.federated.gone.body')}</p>
      <a class="btn btn-sm" href="/sessions"><Icon name="back" size={16} />{t('sessions.federated.back')}</a>
    </div>
  {/if}
</div>

<style>
  /* Bound the column to the viewport so the transcript scrolls inside the panel instead of
     stretching the document. `min-height: 0` at every level is what allows a flex child to shrink
     below its content -- without it the feed pushes the page taller and nothing ever scrolls.
     Same chain the own detail page uses (`.body` → `.term` → `.feed`), scoped here so the shared
     `.page` frame is untouched. */
  .federated-detail {
    height: 100dvh;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .federated-detail :global(.federated-feed) {
    /* The component scrolls its own transcript; the page must not scroll it too, or the composer
       travels with the content instead of staying under it. */
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* The frame is the page frame every list screen uses; the feed keeps its own surface below it.
     Only the head is this route's, and it is the own detail page's head in one row: the way back,
     then the name. */
  .federated-head {
    display: flex;
    align-items: center;
    gap: calc(12px * var(--dens));
    flex-wrap: wrap;
    min-width: 0;
  }

  .federated-head .btn {
    flex: none;
  }

  h1 {
    margin: 0;
    font-size: 1.15rem;
    overflow-wrap: anywhere;
    min-width: 0;
  }
</style>

<!--
  A session that lives on another machine, shown in the sessions list (feature S9).

  Ricardo: «las sesiones que se comparten aparezcan en el bloque de sesiones, pero identificadas
  como compartidas y con el nombre que también identifique al nodo».

  Two marks, and both are load-bearing: the node says WHICH machine, the word «shared» says this is
  not mine. Without them a mixed list makes the reader guess where a click would run.

  Ricardo: «el feed se debería abrir en un panel aparte, como hacen las nativas, no en el mismo
  panel de sesiones». So the row no longer expands: it links to
  `/federation/sessions/{fingerprint}/{id}`, and the feed renders there, in a view of its own.

  That route is NOT `/sessions/{id}`: that one resolves the id against THIS machine's list and would
  answer «not found» about a session that was never here. The pair (fingerprint, id) is what names a
  foreign session, because ids are only unique on the daemon they live on.

  The row itself is unchanged: the same block an own session gets, its labels, and the dashed edge.
  Only the destination is new.
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { t, langStore } from './i18n.svelte.ts';
  import { sessionLevelKey, type PeerSessionsFetch } from '#lib/federation-sessions.ts';

  /**
   * The four words the light can say, written out.
   *
   * A map rather than `'…light.' + fetch`, because a concatenated key cannot be checked: the suite
   * that verifies every key rendered into an attribute found the prefix and nothing after it, and
   * it was right to complain -- a key built at runtime is a key nobody can prove exists.
   */
  const LIGHT_KEY: Record<PeerSessionsFetch, string> = {
    answered: 'sessions.federated.light.answered',
    unreachable: 'sessions.federated.light.unreachable',
    'not-federation': 'sessions.federated.light.not-federation',
    unknown: 'sessions.federated.light.unknown'
  };

  let {
    /** The node this session lives on, already resolved to a readable label. */
    peer,
    /** What the person calls it: their own alias when it arrives, otherwise the local one. */
    name,
    /** The real identifier, always shown as the small print under the name. */
    id,
    /** The level the peer's daemon computed. */
    level,
    /** Whether `name` was invented on this console, so the id is shown beside it. */
    localName = false,
    /** The peer's fingerprint, which is what the console route takes. */
    fingerprint,
    /**
     * How many questions are waiting, or `undefined` when the peer did not say.
     *
     * Not defaulted to `0`: «nothing pending» and «this console cannot tell» would then look the
     * same, and only one of them is about the session.
     */
    pendingAsks,
    /**
     * Whether this console's last call to that peer worked -- the only liveness it has:
     * `answered`, `unreachable`, `not-federation`, or `unknown`.
     *
     * It belongs to the peer, not to the session: reachability is a property of the machine, so
     * every row of one peer carries the same light and the label says `peer` out loud rather than
     * implying the session itself went offline.
     */
    fetch = 'unknown',
    /**
     * What the owner asked for when the peer's own level caps it lower, or `undefined`.
     *
     * The `level` above is the intersection and is always right; this is the half that explains
     * it. Undefined means the grant applied, and then the row says nothing extra.
     */
    granted
  }: {
    peer: string; name: string; id: string; level: string; localName?: boolean; fingerprint: string; pendingAsks?: number; granted?: string; fetch?: PeerSessionsFetch;
  } = $props();

  /**
   * Ricardo: a session shared with WRITE is seen and operated like an own one.
   *
   * So the mark depends on the effective level of THIS session, not on the peer: two rows of the
   * same peer can land on different sides, because a grant can give `write` to one and `read` to
   * another. What makes the indistinction safe is S8 -- every message that crosses carries its
   * origin prefix, written by the server -- so the history still says who wrote each line and the
   * row does not have to.
   */
  const writes = $derived(level === 'write');

  $effect(() => {
    $langStore;
  });
</script>

<!-- `writes` removes the dashed edge and the «shared» mark: with `write`, Ricardo asked for a
     session seen and operated like an own one, and the origin still travels on every line the
     server prefixes (S8). The mark depends on this session's effective level, never on the peer. -->
<article class="session-row clay" class:federated={!writes}>
  <div class="row-main">
    <header class="row-head">
      <div class="title-copy">
        <!-- The whole card is the target, exactly as an own row's is: the link stretches over the
             row, so a tap anywhere opens this session's own view. -->
        <h2><a class="title-link federated-title" href="/federation/sessions/{encodeURIComponent(fingerprint)}/{encodeURIComponent(id)}">{name}</a></h2>
        {#if writes}
          <!-- Indistinguishable on purpose. The history carries the origin on each line (S8), so
               the row does not repeat it: a write session is operated, not annotated. -->
        {:else}
          <p class="node-line">
            <Icon name="link" size={14} />
            <span>{t('sessions.federated.from', { peer })}</span>
            <span class="badge shared">{t('sessions.federated.shared')}</span>
          </p>
        {/if}
      </div>
      <!-- A traffic light, and its name is in the DOM: colour alone would be the only carrier for
           a reader who cannot see it. `unknown` is a state and not a shade to ignore -- it means
           this console got no answer either way. -->
      <span
        class="badge light {fetch}"
        data-testid="peer-light-{fingerprint}"
        role="img"
        aria-label={t(LIGHT_KEY[fetch], { peer })}
        title={t(LIGHT_KEY[fetch], { peer })}
      ></span>
      <span class="badge level" class:write={level === 'write'} title={t(sessionLevelKey(level) + '.hint')}>
        {t(sessionLevelKey(level), { peer })}
      </span>
      {#if granted !== undefined}
        <!-- Correct and mute is the defect: a session that came back lower than it was asked for
             looked like a grant that had never been made. -->
        <span class="badge capped" title={t('federation.session.granted.hint')}>
          {t('federation.session.granted', { asked: t(sessionLevelKey(granted)), got: t(sessionLevelKey(level)) })}
        </span>
      {/if}
    </header>

    <dl class="metadata" aria-label={t('session.metadata')}>
      <div><dt>{t('sessions.federated.id')}</dt><dd><code title={id}>{localName ? id : id.slice(0, 8)}</code></dd></div>
      <!-- Said rather than left blank: the other machine sends no cwd, context or last report,
           and those describe ITS daemon. An empty field would read as «it has none», which is a
           different claim from «it was not sent». -->
      <div class="limited"><dt>{t('session.detail.info')}</dt><dd>{t('sessions.federated.info.limited')}</dd></div>
    </dl>

    {#if pendingAsks !== undefined && pendingAsks > 0}
      <!-- The same badge an own session uses, and only when there is something to say. A zero is
           not drawn here: it is a fact, but it is not news, and the own rows do not draw it either. -->
      <p class="questions">
        <Icon name="question" size={15} />
        <span class="badge count">{pendingAsks}</span>
        <strong>{pendingAsks === 1 ? t('session.questions.1') : t('session.questions.plural')}</strong>
      </p>
    {/if}

    <div class="row-foot">
      <!-- The visible action, and it says only what happens: a link opens, it does not close. It is
           not a second control -- the title link's overlay covers the whole card, so this label is
           part of the same target, and a second anchor would only add a second tab stop to it. -->
      <span class="btn btn-ghost btn-sm">{t('sessions.federated.open')}</span>
    </div>
  </div>
</article>

<style>
  /* Visibly not an own session: a dashed edge and a muted surface. Looking different is half the
     message -- and only for `read`, because with `write` Ricardo asked for the opposite: operated
     like an own one, with the origin carried by each line of the history instead (S8). */
  .session-row.federated {
    /* Dashed, and that is the whole difference now: the surface and the raised shadow come from
       `clay`, exactly as an own session's do. A transparent panel was harder to read and said
       nothing the band does not already say -- the background is not a second label. */
    border-style: dashed;
  }

  /* Positioned so the title link's overlay covers the ROW: without this the stretch would reach the
     nearest positioned ancestor and swallow the page instead of the card. */
  .session-row {
    position: relative;
    cursor: pointer;
  }

  .federated-title {
    font-weight: 600;
  }

  /* Same shape as an own row's title link: readable, no underline, and a 44px target. */
  .title-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    max-width: 100%;
    padding: calc(2px * var(--dens)) 0;
    color: var(--text);
    text-decoration: none;
    overflow-wrap: anywhere;
    outline: none;
  }

  /* The overlay that makes the whole card the target. */
  .title-link::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: inherit;
  }

  .session-row:hover .title-link {
    color: var(--accent-text);
  }

  .session-row:has(.title-link:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  .node-line {
    display: flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    flex-wrap: wrap;
    margin: calc(4px * var(--dens)) 0 0;
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .badge.shared {
    border: 1px solid var(--border-1);
    border-radius: 6px;
    padding: 0 calc(6px * var(--dens));
    font-size: 0.75rem;
  }

  .row-foot {
    margin-top: calc(8px * var(--dens));
  }

  .questions {
    display: flex;
    align-items: center;
    gap: calc(6px * var(--dens));
    margin: calc(8px * var(--dens)) 0 0;
  }
</style>

<!--
  A session that lives on another machine, shown in the sessions list (feature S9).

  Ricardo: «las sesiones que se comparten aparezcan en el bloque de sesiones, pero identificadas
  como compartidas y con el nombre que también identifique al nodo».

  Two marks, and both are load-bearing: the node says WHICH machine, the word «shared» says this is
  not mine. Without them a mixed list makes the reader guess where a click would run.

  There is no action here yet, and that is deliberate rather than unfinished-looking: reading
  another machine's session needs a route that does not exist. So instead of a button that cannot
  work, the row says what is missing. It is the same shape as `no-credential` and the three peer
  states: a state that tells the truth beats a control that fails.

  And it must not look like an own session: no hover, no link cursor, no title link. Looking
  different is half the message; the sentence is the other half.
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { t, langStore } from './i18n.svelte.ts';
  import { sessionLevelKey } from '#lib/federation-sessions.ts';
  import FederatedFeed from './FederatedFeed.svelte';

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
    pendingAsks
  }: {
    peer: string; name: string; id: string; level: string; localName?: boolean; fingerprint: string; pendingAsks?: number;
  } = $props();

  let open = $state(false);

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
        <!-- No link, no href: this session cannot be opened from here yet, and a title that looks
             clickable is a promise the screen cannot keep. -->
        <h2><span class="federated-title">{name}</span></h2>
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
      <span class="badge level" class:write={level === 'write'} title={t(sessionLevelKey(level) + '.hint')}>
        {t(sessionLevelKey(level), { peer })}
      </span>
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
      <!-- The action the route makes possible. It opens the feed in place rather than navigating:
           the session belongs to another machine, and a URL for it would imply it lives here. -->
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        aria-expanded={open}
        onclick={() => (open = !open)}
      >
        {open ? t('sessions.federated.close') : t('sessions.federated.open')}
      </button>
    </div>

    {#if open}
      <!-- `canWrite` is the session's effective level: the level decides whether a prompt can be
           sent, not what can be read, so the feed is the same either way. -->
      <FederatedFeed {fingerprint} sessionId={id} {name} {peer} canWrite={writes} />
    {/if}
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


  .federated-title {
    font-weight: 600;
  }

  .node-line {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin: 4px 0 0;
    font-size: 0.8125rem;
    color: var(--text-2);
  }

  .badge.shared {
    border: 1px solid var(--border-1);
    border-radius: 6px;
    padding: 0 6px;
    font-size: 0.75rem;
  }

  .row-foot {
    margin-top: 8px;
  }

  .questions {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 0 0;
  }
</style>

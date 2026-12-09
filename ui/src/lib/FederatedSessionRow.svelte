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
    localName = false
  }: { peer: string; name: string; id: string; level: string; localName?: boolean } = $props();

  $effect(() => {
    $langStore;
  });
</script>

<article class="session-row federated">
  <div class="row-main">
    <header class="row-head">
      <div class="title-copy">
        <!-- No link, no href: this session cannot be opened from here yet, and a title that looks
             clickable is a promise the screen cannot keep. -->
        <h2><span class="federated-title">{name}</span></h2>
        <p class="node-line">
          <Icon name="link" size={14} />
          <span>{t('sessions.federated.from', { peer })}</span>
          <span class="badge shared">{t('sessions.federated.shared')}</span>
        </p>
      </div>
      <span class="badge level" class:write={level === 'write'} title={t(sessionLevelKey(level) + '.hint')}>
        {t(sessionLevelKey(level), { peer })}
      </span>
    </header>

    <dl class="metadata" aria-label={t('session.metadata')}>
      <div><dt>{t('sessions.federated.id')}</dt><dd><code title={id}>{localName ? id : id.slice(0, 8)}</code></dd></div>
    </dl>

    <div class="row-foot">
      <!-- Where the action will live. Until the route exists this says why, which is a state and
           not a dead button. -->
      <p class="pending" role="note">
        <Icon name="alert" size={15} />
        <span>{t('sessions.federated.pending')}</span>
      </p>
    </div>
  </div>
</article>

<style>
  /* Visibly not an own session: a dashed edge and a muted surface. Looking different is half the
     message. */
  .session-row.federated {
    border-style: dashed;
    background: transparent;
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

  .pending {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    font-size: 0.8125rem;
    color: var(--text-2);
  }
</style>

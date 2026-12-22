<script lang="ts">
  import Icon from './Icon.svelte';
  import AutomatedSessionBadge from './AutomatedSessionBadge.svelte';
  import ArchiveSession from './ArchiveSession.svelte';
  import { companion } from './companion.svelte.ts';
  import { prettyPath, relativeTime, sessionTitle, statusLabel } from './format.ts';
  import { t , langStore} from './i18n.svelte.ts';;
  import type { Session } from './types.ts';

  let { session, highlighted = false }: { session: Session; highlighted?: boolean } = $props();
  const waiting = $derived(companion.pendingAsks(session.id));

  /**
   * Questions a peer left for us on this session: a different count, with the opposite direction.
   *
   * `waiting` is «someone here is waiting on that machine». This is «another machine is waiting on
   * you». Two badges that both said «questions» would be two names for two things, and the reader
   * could not tell which one needs them.
   */
  const federatedWaiting = $derived(companion.federatedAsks(session.id));
  /** The machine that asked, as a fact: the first fingerprint, shortened. Labels are presentation. */
  const federatedPeer = $derived(federatedWaiting[0]?.peer ?? '');
  const title = $derived(sessionTitle(session));
$effect(() => { $langStore; });
</script>

<article class="session-row clay" class:ended={session.status === 'ended'} class:highlighted>
  <div class="row-main">
    <header class="row-head">
      <div class="title-copy">
        <!-- The title link stretches over the whole card, so any tap on the row opens it. -->
        <h2><a class="title-link" href="/sessions/{encodeURIComponent(session.id)}">{title}</a></h2>
        {#if session.readOnly || session.automationId}<AutomatedSessionBadge />{/if}
        {#if session.shortTitle.trim() && session.shortTitle.trim() !== title}<p class="short-title">{session.shortTitle}</p>{/if}
      </div>
      <span class="badge status" class:ok={session.status === 'active'} class:accent={session.status === 'idle'}>
        <span class="dot {session.status}" aria-hidden="true"></span>{statusLabel(session.status)}
      </span>
    </header>

    <p class="workspace"><Icon name="folder" size={15} /><span><span class="workspace-label">{t('session.workspace')}</span><code title={session.cwd}>{prettyPath(session.cwd)}</code></span></p>

    <dl class="metadata" aria-label={t('session.metadata')}>
      <div><dt>{t('session.model')}</dt><dd>{session.mainModel ?? t('session.model.none')}</dd></div>
      {#if session.effort}<div><dt>{t('session.thinking')}</dt><dd>{session.effort}</dd></div>{/if}
      <div><dt>{t('session.started')}</dt><dd>{relativeTime(session.connectedAt)}</dd></div>
      <div><dt>{t('session.sharing')}</dt><dd>{session.remoteEnabled ? t('session.sharing.shared') : t('session.sharing.local')}</dd></div>
    </dl>
    <!-- THREE reasons for the foot, not two. `waiting` counts local questions and `ended` offers
         the archive action; a federated ask needs neither, so with two conditions the badge below
         was inside a block that never rendered -- correct, and absent from the DOM. Measured by ORQ:
         idle session, no local questions, the field in the snapshot, and nothing on screen.
         Only `ended` is one of the reasons: a sharing_off or disconnected_live session is alive and
         keeps its row out of the ended styling. -->
    {#if waiting || session.status === 'ended' || federatedWaiting.length > 0}
      <div class="row-foot">
        {#if waiting}<p class="questions"><Icon name="question" size={15} /><span class="badge count">{waiting}</span><strong>{waiting === 1 ? t('session.questions.1') : t('session.questions.plural')}</strong></p>{/if}
        {#if federatedWaiting.length > 0}
          <!-- Its own sentence, because its meaning is the opposite of the badge above: this one
               waits on the person reading, not on the other machine. The fingerprint identifies it;
               a label would be presentation and may not resolve on this console. -->
          <p class="questions federated">
            <Icon name="question" size={15} />
            <span class="badge count">{federatedWaiting.length}</span>
            <strong>{t(federatedWaiting.length === 1 ? 'session.questions.federated.1' : 'session.questions.federated.plural')}</strong>
            {#if federatedPeer !== ''}<code class="mono peer-tail" title={federatedPeer}>{federatedPeer.slice(0, 8)}</code>{/if}
          </p>
        {/if}
        {#if session.status === 'ended'}<div class="row-actions"><ArchiveSession {session} /></div>{/if}
      </div>
    {/if}
  </div>
</article>

<style>
  .session-row { position: relative; display: block; min-width: 0; padding: calc(20px * var(--dens)); border-radius: 22px; background: var(--surface); box-shadow: var(--clay-raised); cursor: pointer; transition: border-color 150ms var(--ease), box-shadow 150ms var(--ease), transform 150ms var(--ease); }
  .session-row:hover { border-color: var(--accent-line); }
  .session-row:active { box-shadow: var(--clay-pressed); }
  .session-row:has(.title-link:focus-visible) { outline: 2px solid var(--accent); outline-offset: 3px; }
  .session-row.highlighted { border-color: var(--accent-line); background: linear-gradient(115deg, var(--accent-soft), transparent 58%), var(--surface); }
  .ended .row-main { opacity: 0.78; }
  .row-main { display: grid; gap: calc(12px * var(--dens)); min-width: 0; }
  /* Title takes the free space; the status badge always sits top-right. */
  .row-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: calc(12px * var(--dens)); min-width: 0; }
  .title-copy { min-width: 0; }
  h2 { font-size: 1.05rem; line-height: 1.35; letter-spacing: -0.015em; }
  .title-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; padding: calc(2px * var(--dens)) 0; color: var(--text); text-decoration: none; overflow-wrap: anywhere; outline: none; }
  .title-link::after { content: ''; position: absolute; inset: 0; z-index: 1; border-radius: inherit; }
  .session-row:hover .title-link { color: var(--accent-text); }
  .short-title { margin: calc(4px * var(--dens)) 0 0; color: var(--text-2); font-size: 0.83rem; overflow-wrap: anywhere; }
  .status { justify-self: end; margin-top: calc(10px * var(--dens)); white-space: nowrap; box-shadow: var(--clay-soft); }
  .workspace { display: flex; align-items: flex-start; gap: calc(8px * var(--dens)); margin: 0; color: var(--text-2); min-width: 0; }
  .workspace > :global(svg) { flex: none; margin-top: calc(3px * var(--dens)); }
  .workspace > span { display: grid; gap: calc(3px * var(--dens)); min-width: 0; }
  .workspace-label { color: var(--text-3); font-size: 0.7rem; font-weight: 600; }
  .workspace code { font-size: 0.81rem; line-height: 1.5; overflow-wrap: anywhere; }
  .metadata { display: flex; align-items: flex-start; flex-wrap: wrap; gap: calc(8px * var(--dens)); margin: 0; min-width: 0; }
  .metadata > div { display: flex; align-items: baseline; flex-wrap: wrap; gap: calc(5px * var(--dens)); max-width: 100%; padding: calc(7px * var(--dens)) calc(10px * var(--dens)); border-radius: 12px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  dt { color: var(--text-3); font-size: 0.7rem; font-weight: 600; }
  dd { margin: 0; color: var(--text-2); font-size: 0.76rem; overflow-wrap: anywhere; }
  .questions { display: flex; align-items: center; gap: calc(8px * var(--dens)); margin: 0; color: var(--accent-text); font-size: 0.83rem; }
  .questions :global(svg) { flex: none; }
  .row-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: calc(10px * var(--dens)); }
  .row-actions { margin-left: auto; }
  /* Real controls sit above the stretched link. */
  .row-actions :global(.archive) { position: relative; z-index: 2; min-height: 44px; padding: calc(11px * var(--dens)) calc(14px * var(--dens)); border: 1px solid var(--border); border-radius: 15px; background: var(--surface-2); box-shadow: var(--clay-soft); }
  .row-actions :global(.archive:not(:disabled):hover) { background: var(--surface-3); border-color: var(--accent-line); }
  @media (max-width: 1100px) {
    .session-row { padding: calc(18px * var(--dens)); }
  }
  @media (max-width: 420px) {
    .session-row { padding: calc(16px * var(--dens)); }
    .row-head { gap: calc(8px * var(--dens)); }
    .status { margin-top: calc(10px * var(--dens)); }
    .metadata > div { padding: calc(7px * var(--dens)) calc(9px * var(--dens)); }
  }
</style>

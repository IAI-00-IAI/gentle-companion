<script lang="ts">
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { t } from './i18n.svelte.ts';
  import { companion } from './companion.svelte.ts';
  import { toasts } from './toast.svelte.ts';
  import type { AskAnswers, AskQuestion, AskRequest } from './types.ts';

  /**
   * Bottom sheet for Pi's questions: companion_ask_user (1-4 questions, single or multi select,
   * optional free text) and dialogs relayed from other extensions (select / confirm / input).
   * It opens by itself for each new question; "Later" hides it until the user reopens it.
   */
  let { sessionId, asks, open = $bindable(false) }: { sessionId: string; asks: AskRequest[]; open?: boolean } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let toggleButton = $state<HTMLButtonElement | null>(null);
  let index = $state(0);
  // The sheet is a floating panel, not a modal: it can fold down to its header
  // line so the feed is not just readable behind it but fully usable.
  let collapsed = $state(false);
  let picked = $state<Record<string, string[]>>({});
  let other = $state<Record<string, string>>({});
  let otherOn = $state<Record<string, boolean>>({});

  const ask = $derived(asks[Math.min(index, asks.length - 1)]);
  const OTHER = '__other__';

  // Key names, translated where they are painted: with the catalogue in Spanish the sheet used
  // to show English words next to translated aria-labels (Ricardo, 21 dic).
  const sourceLabel: Record<AskRequest['source'], string> = {
    companion: 'ask.source.asking',
    tool: 'ask.source.asking',
    select: 'ask.source.select',
    confirm: 'ask.source.confirm',
    input: 'ask.source.input'
  };

  // Open for every question we have not seen yet; keep "Later" for ones already shown.
    // Long enough for keystrokes already in flight to land in their own field,
  // short enough that a question still feels responsive.
  const OPEN_DELAY_MS = 600;

const seen = new Set<string>();
  $effect(() => {
    let fresh = false;
    for (const item of asks) {
      if (!seen.has(item.requestId)) {
        seen.add(item.requestId);
        fresh = true;
      }
    }
    if (fresh) open = true;
    if (!asks.length) open = false;
    if (index >= asks.length) index = 0;
  });

  // A question can arrive while the user is mid-sentence. Opening the sheet in
  // the same frame steals focus and the next keystroke becomes an answer, so the
  // open is deferred: anything already typed lands where the user was typing.
  let settle = $state(false);

  $effect(() => {
    if (!open) { settle = false; return; }
    const id = setTimeout(() => (settle = true), OPEN_DELAY_MS);
    return () => clearTimeout(id);
  });

  // Where the caret was before the sheet appeared. A non-modal sheet never takes
  // focus, and minimising hands it back instead of stranding it on a button.
  let origin: HTMLElement | null = null;

  $effect(() => {
    if (!dialog) return;
    if (open && settle && !dialog.open) showSheet();
    else if ((!open || !settle) && dialog.open) dialog.close();
  });

  /**
   * Open the question as a non-modal panel.
   *
   * `showModal()` is what made the answer mandatory: it puts the dialog in the top
   * layer with an inert backdrop, so the feed behind it can neither be read nor
   * scrolled -- and the feed is often exactly what the answer needs. `show()`
   * leaves the page live; the sheet carries its own stacking order instead.
   * Opening never takes focus, so whoever was typing keeps typing.
   */
  function showSheet() {
    if (!dialog) return;
    // Reopening from "Later" or the pill is a request to see the question.
    collapsed = false;
    origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.show();
    // Where an engine still moves focus onto the dialog, give it straight back.
    if (document.activeElement === dialog) origin?.focus();
  }

  function minimize() {
    collapsed = true;
    void tick().then(() => {
      // Back to where the caret was if that still exists; otherwise to the expand
      // control, so folding the sheet never strands the keyboard.
      const back = origin && origin.isConnected && origin !== document.body ? origin : toggleButton;
      back?.focus();
    });
  }

  function expand() {
    collapsed = false;
  }

  /**
   * Escape dismisses the sheet, and only the sheet.
   *
   * A non-modal dialog gets no `cancel` event, so this handler is the dismissal.
   * It has to run in the capture phase and stop the event: the composer on the
   * page turns Escape into "stop the running turn", and answering a question must
   * not abort the work that asked it. While the sheet is closed -- including the
   * settle delay before it is on screen -- Escape is left alone and still stops
   * the turn.
   */
  function onEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (!dialog?.open) return;
    event.preventDefault();
    event.stopPropagation();
    later();
  }

  $effect(() => {
    if (!open) return;
    const listener = (event: Event) => onEscape(event as KeyboardEvent);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  });

  // Until the sheet has settled, the form refuses to submit. A stray Enter that
  // arrives in that window must not become an answer on the user's behalf.
  function guarded(e: Event) {
    if (!settle) { e.preventDefault(); return; }
  }

  // New question → fresh form.
  let current = '';
  $effect(() => {
    const id = ask?.requestId ?? '';
    if (id === current) return;
    current = id;
    picked = {};
    other = {};
    otherOn = {};
  });

  function freeText(question: AskQuestion) {
    return question.options.length === 0;
  }

  function answerFor(question: AskQuestion) {
    if (freeText(question)) {
      const text = (other[question.id] ?? '').trim();
      return text ? [text] : [];
    }
    const values = [...(picked[question.id] ?? [])];
    const custom = (other[question.id] ?? '').trim();
    if (otherOn[question.id] && custom) values.push(custom);
    return values;
  }

  const complete = $derived(Boolean(ask) && ask.questions.every((question) => answerFor(question).length > 0));
  function choose(question: AskQuestion, label: string) {
    if (label === OTHER) {
      const on = !otherOn[question.id];
      otherOn = { ...otherOn, [question.id]: on };
      if (!question.multiSelect && on) picked = { ...picked, [question.id]: [] };
      return;
    }
    const current = picked[question.id] ?? [];
    if (question.multiSelect) {
      picked = { ...picked, [question.id]: current.includes(label) ? current.filter((v) => v !== label) : [...current, label] };
      return;
    }
    picked = { ...picked, [question.id]: [label] };
    otherOn = { ...otherOn, [question.id]: false };
    // A single click no longer sends. "Instant" answer was one stray click away
    // from acting on the user's behalf; the confirm button is now always the send.
  }

  function submit() {
    if (!ask || !complete) return;
    const answers: AskAnswers = {};
    for (const question of ask.questions) answers[question.id] = answerFor(question);
    if (!companion.answer(sessionId, ask.requestId, answers)) toasts.show(t('ask.notconnected'), 'error');
  }

  function skip() {
    if (!ask) return;
    if (!companion.dismissAsk(sessionId, ask.requestId)) toasts.show(t('ask.notconnected'), 'error');
  }

  function later() {
    open = false;
  }
</script>

<dialog
  class="sheet ask-sheet"
  bind:this={dialog}
  aria-labelledby="ask-title"
  oncancel={(event) => { event.preventDefault(); later(); }}
  onclick={(event) => { if (event.target === dialog) later(); }}>
  {#if ask}
    <div class="sheet-grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <span class="ask-icon"><Icon name="question" size={18} /></span>
      <div class="head-text">
        <span class="eyebrow">{t(sourceLabel[ask.source])}</span>
        {#if collapsed}
          <strong id="ask-title" class="sr-only">{t(sourceLabel[ask.source])}</strong>
        {:else if ask.title}
          <strong id="ask-title">{ask.title}</strong>
        {:else}
          <strong id="ask-title" class="sr-only">{t('ask.question.sr')}</strong>
        {/if}
      </div>
      {#if collapsed}
        <span class="badge count" role="status">{asks.length}</span>
      {:else if asks.length > 1}
        <div class="pager" role="group" aria-label={t('ask.pager.aria')}>
          <button class="btn btn-ghost btn-icon" aria-label={t('ask.previous.aria')} disabled={index === 0} onclick={() => (index -= 1)}><Icon name="back" size={16} /></button>
          <span class="badge count" role="status">{index + 1}/{asks.length}</span>
          <button class="btn btn-ghost btn-icon" aria-label={t('ask.next.aria')} disabled={index >= asks.length - 1} onclick={() => (index += 1)}><Icon name="chevron" size={16} /></button>
        </div>
      {/if}
      <button
        type="button"
        class="btn btn-ghost btn-icon"
        bind:this={toggleButton}
        aria-label={collapsed ? t('ask.expand.aria') : t('ask.minimize.aria')}
        aria-expanded={!collapsed}
        onclick={() => (collapsed ? expand() : minimize())}><Icon name={collapsed ? 'maximize' : 'minimize'} size={16} /></button>
    </div>

    {#if !collapsed}
      <form class="sheet-body scroll" id="ask-form" onsubmit={(event) => { event.preventDefault(); guarded(event); if (settle) submit(); }}>
        {#each ask.questions as question (question.id)}
          <fieldset class="question">
            <legend>
              {#if question.header}<span class="chip on">{question.header}</span>{/if}
              <span class="q">{question.question}</span>
              {#if question.multiSelect}<span class="subtle hint">{t('ask.multi.hint')}</span>{/if}
            </legend>

            {#if freeText(question)}
              <label class="sr-only" for="free-{question.id}">{t('ask.answer.label')}</label>
              <textarea
                id="free-{question.id}"
                class="textarea"
                rows="3"
                placeholder={question.placeholder || t('ask.answer.typed')}
                bind:value={other[question.id]}></textarea>
            {:else}
              <div class="options">
                {#each question.options as option (option.label)}
                  {@const on = (picked[question.id] ?? []).includes(option.label)}
                  <label class="option" class:on>
                    <input
                      type={question.multiSelect ? 'checkbox' : 'radio'}
                      name="opt-{ask.requestId}-{question.id}"
                      checked={on}
                      onchange={() => choose(question, option.label)} />
                    <span class="mark" aria-hidden="true"><Icon name="check" size={14} /></span>
                    <span class="option-text">
                      <strong>{option.label}</strong>
                      {#if option.description}<span class="muted">{option.description}</span>{/if}
                    </span>
                  </label>
                {/each}
                {#if question.allowCustom}
                  <label class="option" class:on={otherOn[question.id]}>
                    <input
                      type={question.multiSelect ? 'checkbox' : 'radio'}
                      name="opt-{ask.requestId}-{question.id}"
                      checked={Boolean(otherOn[question.id])}
                      onchange={() => choose(question, OTHER)} />
                    <span class="mark" aria-hidden="true"><Icon name="check" size={14} /></span>
                    <span class="option-text"><strong>{t('ask.other.label')}</strong><span class="muted">{t('ask.other.hint')}</span></span>
                  </label>
                  {#if otherOn[question.id]}
                    <label class="sr-only" for="other-{question.id}">{t('ask.other.aria')}</label>
                    <input id="other-{question.id}" class="input" autocomplete="off" placeholder={t('ask.answer.placeholder')} bind:value={other[question.id]} />
                  {/if}
                {/if}
              </div>
            {/if}
          </fieldset>
        {/each}
      </form>

      <div class="sheet-foot">
        <button type="button" class="btn" onclick={later}>{t('ask.later')}</button>
        <button type="button" class="btn btn-ghost" onclick={skip}>{t('ask.skip')}</button>
        <button type="submit" form="ask-form" class="btn btn-primary" disabled={!complete}><Icon name="send" size={16} />{t('ask.answer')}</button>
      </div>
    {/if}
  {/if}
</dialog>

<style>
  /*
   * Non-modal, so the sheet is not in the top layer any more: it needs an order of
   * its own to sit above the feed's positioned parts. Toasts (90) stay above it.
   */
  .ask-sheet {
    z-index: 60;
  }

  .ask-icon {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .head-text {
    display: grid;
    gap: calc(4px * var(--dens));
    min-width: 0;
    flex: 1;
  }

  .head-text strong {
    overflow-wrap: anywhere;
  }

  .pager {
    display: flex;
    align-items: center;
    gap: calc(2px * var(--dens));
  }

  .question {
    display: grid;
    gap: calc(12px * var(--dens));
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  legend {
    display: grid;
    justify-items: start;
    gap: calc(8px * var(--dens));
    padding: 0;
    margin-bottom: calc(12px * var(--dens));
  }

  .q {
    font-size: 1.05rem;
    font-weight: 600;
    line-height: 1.4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .hint {
    font-size: 0.8rem;
  }

  .options {
    display: grid;
    gap: calc(8px * var(--dens));
  }

  .option {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: calc(12px * var(--dens));
    min-height: 52px;
    padding: calc(12px * var(--dens)) calc(14px * var(--dens));
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface-2);
    cursor: pointer;
    transition: border-color 150ms var(--ease), background-color 150ms var(--ease);
  }

  .option:hover {
    border-color: var(--border-strong);
  }

  .option {
    box-shadow: var(--clay-soft);
  }

  .option.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: var(--clay-pressed);
  }

  .option input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .option:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .mark {
    display: grid;
    place-items: center;
    flex: none;
    width: 22px;
    height: 22px;
    margin-top: calc(1px * var(--dens));
    border: 1.5px solid var(--border-strong);
    border-radius: 50%;
    color: transparent;
  }

  .option input[type='checkbox'] ~ .mark {
    border-radius: 7px;
  }

  .option.on .mark {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink);
  }

  .option-text {
    display: grid;
    gap: calc(2px * var(--dens));
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .option-text .muted {
    font-size: 0.85rem;
  }
</style>

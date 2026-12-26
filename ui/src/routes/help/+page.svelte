<script lang="ts">
  import { t, langStore } from '#lib/i18n.svelte.ts';
  import { toasts } from '#lib/toast.svelte.ts';
  import helpEs from '#lib/help/help.es.html?raw';
  import helpEn from '#lib/help/help.en.html?raw';
  import '#lib/help/help.css';

  // The guide's content lives in help.es.html / help.en.html: editing a step, a command or an
  // answer is editing HTML, not hunting an i18n key. i18n keeps only the page title and the copy
  // toast; the language store picks the file.
  const content = $derived($langStore === 'en' ? helpEn : helpEs);

  let container = $state<HTMLDivElement | null>(null);

  async function copyCommand(event: MouseEvent) {
    const trigger = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-copy]');
    if (!trigger) return;
    const value = trigger.dataset.copy ?? '';
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toasts.show(t('help.toast.copy'), 'success');
    } catch {
      toasts.show(t('help.toast.fail'), 'error');
    }
  }

  // Delegated click on the rendered HTML: every button with data-copy copies its own value.
  $effect(() => {
    const node = container;
    if (!node) return;
    const handler = (event: MouseEvent) => { void copyCommand(event); };
    node.addEventListener('click', handler);
    return () => node.removeEventListener('click', handler);
  });
</script>

<svelte:head><title>{t('help.title')}</title></svelte:head>

<div class="page info-page">
  <div class="help-content" bind:this={container}>
    {@html content}
  </div>
</div>

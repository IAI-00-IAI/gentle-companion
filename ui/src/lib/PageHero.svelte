<script lang="ts">
  import type { Snippet } from 'svelte';
  import SectionArt from './SectionArt.svelte';
  import type { SectionArtName } from './section-art.ts';
  import './automation.css';
  let { icon, art, eyebrow, title, subtitle, children }: { icon?: string; art?: SectionArtName; eyebrow: string; title: string; subtitle: string; children?: Snippet } = $props();
</script>
<header class="automation-hero">
  <div class="hero-copy">
    {#if art}<span class="clay-icon section-art-hero"><SectionArt name={art} /></span>{:else if icon}<img class="clay-icon" src={icon} alt="" />{/if}
    <div><span class="eyebrow">{eyebrow}</span><h1>{title}</h1><p class="subtle">{subtitle}</p></div>
  </div>
  {#if children}{@render children()}{/if}
</header>

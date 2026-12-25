<script lang="ts">
  import type { SectionArtName } from './section-art.ts';

  /**
   * Inline section logos (design/section-art). Every fill/stroke is a theme token, so the
   * drawing follows the active theme and any custom palette; the derived tones (--rose-hi,
   * --info-hi…) live in app.css next to the tokens they mix.
   */
  let { name, size = 96, class: className = '' }: { name: SectionArtName; size?: number; class?: string } = $props();
</script>

<svg class="section-art {className}" viewBox="0 0 96 96" width={size} height={size} aria-hidden="true" focusable="false">
  {#if name === 'sessions'}
    <!-- Sesiones: C · Burbuja con cursor -->
    <ellipse cx="48" cy="88" rx="30" ry="4.5" fill="#000" opacity=".35"/>
    <path d="M58 8 h18 a10 10 0 0 1 10 10 v6 a10 10 0 0 1 -10 10 h-5 l-5 5 v-5 h-8 a10 10 0 0 1 -10 -10 v-6 a10 10 0 0 1 10 -10z" fill="var(--info)"/>
    <circle cx="64" cy="21" r="2.4" fill="var(--accent-ink)"/><circle cx="71" cy="21" r="2.4" fill="var(--accent-ink)"/>
    <path d="M12 34 h58 a13 13 0 0 1 13 13 v10 a13 13 0 0 1 -13 13 h-30 l-12 12 v-12 h-4 a13 13 0 0 1 -13 -13 v-10 a13 13 0 0 1 13 -13z" fill="var(--accent)"/>
    <path d="M26 48 l9 6.5 l-9 6.5" fill="none" stroke="var(--accent-ink)" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="41" y="58" width="22" height="4" rx="2" fill="var(--accent-ink)"/>
  {:else if name === 'devices'}
    <!-- Dispositivos: B · Puente entre pantallas -->
    <ellipse cx="48" cy="88" rx="34" ry="4.5" fill="#000" opacity=".35"/>
    <rect x="8" y="26" width="24" height="44" rx="7" fill="var(--surface-3)" stroke="var(--border-strong)" stroke-width="2"/>
    <rect x="12" y="32" width="16" height="28" rx="3" fill="var(--bg-sunken)"/>
    <rect x="56" y="30" width="32" height="24" rx="4" fill="var(--surface-3)" stroke="var(--border-strong)" stroke-width="2"/>
    <rect x="60" y="34" width="24" height="16" rx="2" fill="var(--bg-sunken)"/>
    <rect x="50" y="54" width="44" height="5" rx="2.5" fill="var(--border-strong)"/>
    <path d="M34 48 h10" fill="none" stroke="var(--rose-hi)" stroke-width="3" stroke-dasharray="4 4" stroke-linecap="round"/>
    <circle cx="48" cy="48" r="11" fill="var(--accent)"/>
    <rect x="43.5" y="46.5" width="9" height="7.5" rx="2" fill="var(--accent-ink)"/>
    <path d="M45 46.5 v-2.6 a3 3 0 0 1 6 0 v2.6" fill="none" stroke="var(--accent-ink)" stroke-width="2.2" stroke-linecap="round"/>
  {:else if name === 'automations'}
    <!-- Automatizaciones: A · Reloj y engranaje -->
    <ellipse cx="48" cy="88" rx="30" ry="4.5" fill="#000" opacity=".35"/>
    <circle cx="42" cy="42" r="30" fill="var(--accent)"/>
    <circle cx="42" cy="42" r="23" fill="none" stroke="var(--accent-ink)" stroke-width="2" opacity=".22"/>
    <path d="M42 26 v16 l11 7" fill="none" stroke="var(--accent-ink)" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="42" cy="42" r="3.4" fill="var(--accent-ink)"/>
    <g transform="translate(70 70)">
      <g fill="var(--surface-3)" stroke="var(--border-strong)" stroke-width="1.5">
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(0)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(45)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(90)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(135)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(180)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(225)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(270)"/>
        <rect x="-2.5" y="-18" width="5" height="7" rx="1.8" transform="rotate(315)"/>
      </g>
      <circle r="13.5" fill="var(--surface-3)" stroke="var(--border-strong)" stroke-width="1.5"/>
      <circle r="5.5" fill="var(--bg-sunken)"/>
    </g>
  {:else if name === 'rooms'}
    <!-- Salas: B · Mesa redonda -->
    <ellipse cx="48" cy="88" rx="32" ry="4.5" fill="#000" opacity=".35"/>
    <g stroke="var(--border-strong)" stroke-width="2.4" stroke-dasharray="3 4" fill="none">
      <path d="M22 26 L38 42"/><path d="M74 26 L58 42"/><path d="M48 80 L48 62"/>
    </g>
    <rect x="26" y="36" width="44" height="28" rx="14" fill="var(--accent)"/>
    <rect x="34" y="45" width="28" height="4.5" rx="2.2" fill="var(--accent-ink)"/>
    <rect x="34" y="53" width="18" height="4.5" rx="2.2" fill="var(--accent-ink)" opacity=".55"/>
    <circle cx="20" cy="20" r="10" fill="var(--surface-3)" stroke="var(--border-strong)" stroke-width="2"/><circle cx="20" cy="17.5" r="3.2" fill="var(--rose-hi)"/><path d="M14.5 26 a6 6 0 0 1 11 0" fill="var(--rose-hi)"/>
    <circle cx="76" cy="20" r="10" fill="var(--info)" stroke="var(--border-strong)" stroke-width="2"/><circle cx="76" cy="17.5" r="3.2" fill="var(--accent-ink)"/><path d="M70.5 26 a6 6 0 0 1 11 0" fill="var(--accent-ink)"/>
    <circle cx="48" cy="76" r="10" fill="var(--ok)" stroke="var(--border-strong)" stroke-width="2"/><circle cx="48" cy="73.5" r="3.2" fill="var(--accent-ink)"/><path d="M42.5 82 a6 6 0 0 1 11 0" fill="var(--accent-ink)"/>
  {:else if name === 'federation'}
    <!-- Federación: B · Intersección -->
    <ellipse cx="48" cy="88" rx="30" ry="4.5" fill="#000" opacity=".35"/>
    <circle cx="36" cy="46" r="25" fill="var(--accent)" opacity=".92"/>
    <circle cx="60" cy="46" r="25" fill="var(--info)" opacity=".82"/>
    <path d="M48 25 a25 25 0 0 1 0 42 a25 25 0 0 1 0 -42z" fill="var(--text)" opacity=".28"/>
    <rect x="39" y="38" width="18" height="16" rx="5" fill="var(--surface)"/>
    <rect x="42" y="42" width="12" height="2.6" rx="1.3" fill="var(--accent)"/>
    <rect x="42" y="47" width="8" height="2.6" rx="1.3" fill="var(--text-2)"/>
    <circle cx="26" cy="46" r="3" fill="var(--accent-ink)" opacity=".5"/><circle cx="70" cy="46" r="3" fill="var(--accent-ink)" opacity=".5"/>
  {:else if name === 'settings'}
    <!-- Ajustes: A · Sliders -->
    <ellipse cx="48" cy="88" rx="30" ry="4.5" fill="#000" opacity=".35"/>
    <rect x="12" y="20" width="72" height="10" rx="5" fill="var(--surface-2)" stroke="var(--border)" stroke-width="2"/>
    <rect x="12" y="43" width="72" height="10" rx="5" fill="var(--surface-2)" stroke="var(--border)" stroke-width="2"/>
    <rect x="12" y="66" width="72" height="10" rx="5" fill="var(--surface-2)" stroke="var(--border)" stroke-width="2"/>
    <circle cx="34" cy="25" r="10" fill="var(--accent)" stroke="var(--accent-ink)" stroke-width="1.5"/>
    <circle cx="64" cy="48" r="10" fill="var(--info)" stroke="var(--accent-ink)" stroke-width="1.5"/>
    <circle cx="44" cy="71" r="10" fill="var(--accent)" stroke="var(--accent-ink)" stroke-width="1.5"/>
    <circle cx="31" cy="22" r="2.4" fill="var(--rose-hi)"/><circle cx="61" cy="45" r="2.4" fill="var(--info-hi)"/><circle cx="41" cy="68" r="2.4" fill="var(--rose-hi)"/>
  {/if}
</svg>

<style>
  .section-art { display: block; flex: none; }
</style>

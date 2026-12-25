/**
 * Section logos chosen by Ricardo in the design/section-art canvas.
 *
 * They are drawn with the theme's CSS tokens (accent, surface, text, ok, info, border…), so
 * they must stay inline SVG inside a Svelte component: an <img src="…svg"> cannot read the
 * document's CSS variables and would lose the theme. One name per section page.
 */
export const SECTION_ART_NAMES = ['sessions', 'devices', 'automations', 'rooms', 'federation', 'settings'] as const;
export type SectionArtName = (typeof SECTION_ART_NAMES)[number];

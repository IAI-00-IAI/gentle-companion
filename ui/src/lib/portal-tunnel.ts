// The Portal tunnel's light and the status the Settings page starts from.
//
// Kept out of the page so the four states can be asserted by calling them, not by reading markup.
// The colours are the tailcat ones, and the honesty rule is the same: the light reports what the
// daemon observed, never what the user asked for.

import type { PortalStatus, Settings } from './types.ts';

export type PortalLight = 'ok' | 'error' | 'pending' | 'off';

/**
 * Which light the daemon's status earns.
 *
 * Order matters. `off` first: a stopped tunnel with an error left over from a failed start is
 * stopped, and painting it red would say the tunnel is failing when nobody asked it to run. Red
 * next, because an error is what the user needs to read. Green needs both halves -- `running` and
 * a `url` -- since a tunnel whose URL never arrived publishes nothing a phone could open; that
 * case stays amber, the daemon's own "starting" state (it waits up to 20 s for a ready URL).
 */
export function portalLight(status: PortalStatus): PortalLight {
  if (!status.enabled) return 'off';
  if (status.error) return 'error';
  if (status.running && status.url) return 'ok';
  return 'pending';
}

/** One i18n key per light, written out so the catalogues can be checked for it. */
export const PORTAL_LIGHT_KEY: Record<PortalLight, string> = {
  ok: 'settings.portal.running',
  pending: 'settings.portal.starting',
  error: 'settings.portal.error',
  off: 'settings.portal.disabled'
};

/**
 * The status the page starts from before the first `portal.update` frame arrives.
 *
 * The settings GET carries `tailcatStatus` and no portal equivalent: the daemon only ever
 * broadcasts the portal one. `portalUrl` is the field the daemon writes when `portal expose`
 * reported a ready URL, and clears when the tunnel is turned off, so a non-empty value is the
 * daemon's own evidence that the child was up -- enough to paint a truthful light on a page
 * opened long after the tunnel started, instead of a blank until somebody saves.
 */
export function seedPortalStatus(settings: Pick<Settings, 'portalEnabled' | 'portalUrl' | 'relayUrl' | 'portalName'>): PortalStatus {
  return {
    enabled: settings.portalEnabled,
    running: settings.portalEnabled && Boolean(settings.portalUrl),
    url: settings.portalUrl,
    relayUrl: settings.relayUrl,
    name: settings.portalName,
    error: ''
  };
}

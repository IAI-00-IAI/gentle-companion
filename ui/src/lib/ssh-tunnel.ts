// The SSH tunnel's light, and the status the Settings page starts from.
//
// Kept out of the page so the four states can be asserted by calling them, not by reading markup.
// The colours are the tailcat ones, and the honesty rule is the same: the light reports what the
// daemon observed, never what the user asked for.

import type { Settings, SshStatus } from './types.ts';

export type SshLight = 'ok' | 'error' | 'pending' | 'off';

/**
 * Which light the daemon's status earns.
 *
 * Order matters, and it is not the tailcat helper's order (`server/src/ssh_tunnel.rs` clears the
 * error when the child stops, but a stop can leave the last failure behind). `off` first: a tunnel
 * nobody asked to run must not be painted red for an error it accumulated while it was asked to.
 * Red next, because an error is the sentence the user has to read. Green then needs `running` --
 * ssh prints no URL, so a live child is the whole of the evidence. What is left is amber: enabled,
 * not running, no error. That is a real state, not a hole: the supervisor retries with backoff
 * (5 s -> 60 s), so an initial failure appears and later disappears on its own.
 */
export function sshLight(status: SshStatus): SshLight {
  if (!status.enabled) return 'off';
  if (status.error) return 'error';
  if (status.running) return 'ok';
  return 'pending';
}

/** One i18n key per light, written out so the catalogues can be checked for it. */
export const SSH_LIGHT_KEY: Record<SshLight, string> = {
  ok: 'settings.ssh.running',
  pending: 'settings.ssh.starting',
  error: 'settings.ssh.error',
  off: 'settings.ssh.disabled'
};

/**
 * The status the page starts from before the first `ssh.update` frame arrives.
 *
 * The settings GET carries `tailcatStatus` and no ssh equivalent: the daemon only ever broadcasts
 * the ssh one. Unlike the portal there is nothing here the daemon discovered -- `sshHost` is what
 * the operator typed, not evidence that a child was up -- so an enabled tunnel seeds as *not
 * running* and the light starts amber. Claiming green would be an invented observation; amber is
 * exactly "enabled, waiting for the daemon to say otherwise", which the next frame corrects.
 */
export function seedSshStatus(settings: Pick<Settings, 'sshEnabled' | 'sshHost'>): SshStatus {
  return {
    enabled: settings.sshEnabled,
    running: false,
    host: settings.sshHost,
    error: ''
  };
}

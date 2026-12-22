/**
 * Whether this console may open, reactivate or terminate sessions, and when not, why.
 *
 * `/api/context` carries the two facts (backend 5d1907f): `sessionsCreate` — the device's own
 * capability on the device surface, always true on the local console — and `allowHeadlessSessions`,
 * the daemon-wide switch that gates the device route. The local console is never gated by the
 * switch (it defaults to false and the local console still works), so the rule below only applies
 * it to a remote surface. One pure function so the three controls (Reactivar, Terminar, Nueva
 * sesión) cannot disagree about when they are offered.
 */
export type CapabilityReason = 'no_capability' | 'headless_off' | null;

/** The i18n key for each reason, written out so the catalogues can be checked for it. */
export const CAPABILITY_REASON_KEY: Record<Exclude<CapabilityReason, null>, string> = {
  no_capability: 'session.capability.reason.no_capability',
  headless_off: 'session.capability.reason.headless_off'
};

export type SessionCapabilityContext = {
  /** The device's capability (always true on the local console). */
  sessionsCreate: boolean;
  /** The daemon-wide switch; gates the device route only. */
  allowHeadlessSessions: boolean;
  /** True when this console is talking to the daemon over the device surface. */
  remote: boolean;
};

export function sessionCapabilityReason(ctx: SessionCapabilityContext): CapabilityReason {
  if (!ctx.sessionsCreate) return 'no_capability';
  if (ctx.remote && !ctx.allowHeadlessSessions) return 'headless_off';
  return null;
}

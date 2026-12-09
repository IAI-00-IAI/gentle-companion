// What a peer's answer about its sessions actually says (feature federated-sessions-ui).
//
// ORQ's three states, and the reason they need separating: a list that came back empty, a
// connection that did not answer, and a reply that was not federation at all look identical on
// screen, and only ONE of them is about sessions.
//
//   unreachable     nothing came back            -> about the connection
//   not-federation  something answered, not a federation reply -> about the identity
//   empty           a federation reply, no sessions            -> about the sessions
//
// This is the `not-json` lesson from the federation panel, one layer down: a `200` with a portal
// page and a `200` with an empty list must never be the same outcome.

/** What a peer answered when asked which sessions it shares. */
export type PeerSessionsOutcome = 'ok' | 'unreachable' | 'not-federation';

export interface PeerSessionsRead {
  outcome: PeerSessionsOutcome;
  /** Empty unless `outcome === 'ok'`, so a caller cannot render a stale or invented list. */
  sessions: PeerSession[];
  /** The daemon's sentence when there is one. Never invented for an outcome that has none. */
  detail: string | null;
}

export interface PeerSession {
  /** The session's name on the peer's own daemon. Never a path, never an id. */
  name: string;
  /** `read` or `write` as the peer's daemon computed it. */
  level: string;
}

/**
 * The fingerprint a federation reply must carry, exactly like `whoami`'s.
 *
 * A reply without it did not come from a federation daemon, whatever its status code was.
 */
export function isFederationReply(value: unknown): value is { sessions: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  // `sessions` is the field this route exists to send; its absence is the difference between
  // "not federation" and "federation with nothing to share".
  return Array.isArray((value as Record<string, unknown>).sessions);
}

/**
 * Read a peer's answer.
 *
 * `null` for the body means nothing came back. A body that is not a federation reply is
 * `not-federation`, never an empty list: an empty list is a claim about sessions, and these two
 * cases make no claim about them at all.
 */
export function readPeerSessions(body: unknown, detail: string | null = null): PeerSessionsRead {
  if (body === null || body === undefined) {
    return { outcome: 'unreachable', sessions: [], detail };
  }
  if (!isFederationReply(body)) {
    return { outcome: 'not-federation', sessions: [], detail };
  }
  const sessions = (body.sessions as unknown[])
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const record = entry as Record<string, unknown>;
      const name = record.name;
      const level = record.level;
      // A malformed entry is dropped rather than shown with a guessed level: an unknown level
      // rendered as "Read" would understate what the peer may do on that machine.
      if (typeof name !== 'string' || name === '' || typeof level !== 'string') return null;
      return { name, level };
    })
    .filter((entry): entry is PeerSession => entry !== null);
  return { outcome: 'ok', sessions, detail };
}

/**
 * Whether an outcome is about sessions or about reaching the peer.
 *
 * The screen groups by this: a peer that did not answer is not a peer that shares nothing, and
 * putting both under "no sessions" is the defect this whole file exists to prevent.
 */
export function isAboutSessions(outcome: PeerSessionsOutcome): boolean {
  return outcome === 'ok';
}

/** The i18n key for an outcome, so the screen never words it itself. */
export function outcomeKey(outcome: PeerSessionsOutcome): string {
  if (outcome === 'unreachable') return 'federation.sessions.unreachable';
  if (outcome === 'not-federation') return 'federation.sessions.not-federation';
  return 'federation.sessions.empty';
}

/** The i18n key for a session's level, keyed on the level a peer's daemon computed. */
export function sessionLevelKey(level: string | null): string {
  if (level === 'read') return 'federation.session.level.read';
  if (level === 'write') return 'federation.session.level.write';
  if (level === null || level === '') return 'federation.session.level.none';
  // An unrecognised level is shown as unknown, never folded into one this console knows: the
  // peer may have granted more than this build understands.
  return 'federation.session.level.unknown';
}

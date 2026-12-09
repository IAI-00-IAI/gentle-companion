// Reading what a peer answered about its sessions (feature federated-sessions-ui).
//
// The producer classifies. This file does NOT decide whether a peer was unreachable or whether it
// answered something that was not federation: the console route does, because that is a fact about
// the exchange (`¿llegó? ¿era federación? ¿la lista estaba vacía?`) and not an interpretation about
// how to paint it.
//
// The reason is the one ORQ gave, and it is the same one that keeps the S4 intersection in the
// route: two clients that classify will classify differently, and the day there is a PWA and a
// panel, one will say "did not answer" and the other "shares nothing" about the same peer with no
// way to tell which is lying. The client that shows must not decide.
//
// So what is left here is deliberately small:
//
//   - accept the `outcome` the route computed, and never derive one;
//   - refuse to treat an outcome this build does not know as any of the ones it does;
//   - read the sessions only when the producer says there are any, and drop a malformed entry
//     rather than showing it with a guessed level.

/** What the route said happened, as the route spelled it. */
export type PeerSessionsOutcome = 'ok' | 'unreachable' | 'not-federation' | 'unknown';

/** One peer's answer, as the console route returns it. */
export interface PeerSessionsReport {
  fingerprint: string;
  outcome: PeerSessionsOutcome;
  /** Present only when the producer said `ok`. */
  sessions: PeerSession[];
}

export interface PeerSession {
  /** The session's name on the peer's own daemon. Never a path, never an id. */
  name: string;
  /** `read` or `write` as the peer's daemon computed it. */
  level: string;
}

/** The three outcomes the producer can report. `unknown` is this console's, not its. */
const KNOWN_OUTCOMES: readonly string[] = ['ok', 'unreachable', 'not-federation'];

/**
 * Read one entry of the route's answer.
 *
 * An outcome this build does not know becomes `unknown` rather than being folded into a known one:
 * a future daemon may report a fourth state, and guessing it would put a phrase about sessions on
 * an answer that said nothing about them.
 */
export function readPeerReport(entry: unknown): PeerSessionsReport | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const fingerprint = record.fingerprint;
  if (typeof fingerprint !== 'string' || fingerprint === '') return null;

  const raw = record.outcome;
  const outcome: PeerSessionsOutcome =
    typeof raw === 'string' && KNOWN_OUTCOMES.includes(raw) ? (raw as PeerSessionsOutcome) : 'unknown';

  // Sessions are read only when the producer said there are some. Taking them otherwise would let
  // a payload put a list next to "did not answer", and the screen would have to choose which to
  // believe -- the choice this file exists to avoid.
  const sessions = outcome === 'ok' ? readSessions(record.sessions) : [];
  return { fingerprint, outcome, sessions };
}

/**
 * The sessions a peer shared, with malformed entries dropped.
 *
 * A dropped entry is not shown with a guessed level: an unknown level rendered as `Read` when the
 * peer actually holds `Write` understates what it may do on its own machine, and understating
 * someone else's permission is the dangerous direction.
 */
export function readSessions(value: unknown): PeerSession[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const record = entry as Record<string, unknown>;
      const name = record.name;
      const level = record.level;
      if (typeof name !== 'string' || name === '' || typeof level !== 'string') return null;
      return { name, level };
    })
    .filter((entry): entry is PeerSession => entry !== null);
}

/**
 * Whether an outcome is a statement about sessions or about reaching the peer.
 *
 * The screen groups by this. Only `ok` says anything about sessions; `unreachable` is about the
 * connection, `not-federation` about the identity, and `unknown` about this console being older
 * than the daemon.
 */
export function isAboutSessions(outcome: PeerSessionsOutcome): boolean {
  return outcome === 'ok';
}

/** The i18n key for an outcome, so the screen never words it itself. */
export function outcomeKey(outcome: PeerSessionsOutcome): string {
  if (outcome === 'unreachable') return 'federation.sessions.unreachable';
  if (outcome === 'not-federation') return 'federation.sessions.not-federation';
  if (outcome === 'unknown') return 'federation.sessions.unknown';
  return 'federation.sessions.empty';
}

/** The i18n key for a session's level, keyed on the level a peer's daemon computed. */
export function sessionLevelKey(level: string | null): string {
  if (level === 'read') return 'federation.session.level.read';
  if (level === 'write') return 'federation.session.level.write';
  if (level === null || level === '') return 'federation.session.level.none';
  // An unrecognised level is shown as unknown, never folded into one this console knows: the peer
  // may have granted more than this build understands.
  return 'federation.session.level.unknown';
}

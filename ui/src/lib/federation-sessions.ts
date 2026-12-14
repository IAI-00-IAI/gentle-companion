// Reading the console's answer about federated sessions (feature federated-sessions-ui).
//
// The producer classifies. This file does NOT decide whether a peer was reachable or whether it
// answered something that was not federation: `/api/federation/sessions` does, because that is a
// fact about the exchange and not an interpretation about how to paint it. Two clients that
// classify will classify differently, and then one says "did not answer" and the other "shares
// nothing" about the same peer with no way to tell which is lying.
//
// The wire names below are the route's, not this file's (`state`, `narrowed`, `sessions`,
// `reason`). They were read from `api_federated_sessions` and `peer_report` in the daemon, not
// chosen here: a field named differently would read as `undefined` and the screen would quietly
// show the wrong thing.

/**
 * Whether MY call to that peer worked, as the aggregate route spells it.
 *
 * Called `fetch` and not `state` since `ae4af1e`, because `/api/federation/peers` already has a
 * `state` and they are different measurements: that one is the peer's health from a probe ladder
 * that may be ten minutes old, this one is whether this call just succeeded. One name for both
 * made a screen compare them.
 */
export type PeerSessionsFetch = 'answered' | 'not-federation' | 'unreachable' | 'unknown';

/**
 * Kept as an alias so the many call sites do not have to be renamed at once.
 *
 * @deprecated read `PeerSessionsFetch`: the field it describes is `fetch` now.
 */
export type PeerSessionsState = PeerSessionsFetch;

/** One peer's row from `GET /api/federation/sessions`. */
export interface FederatedPeerRow {
  fingerprint: string;
  label: string;
  /** The peer's level **here**, on this daemon. Not what it grants us. */
  level: string | null;
  /**
   * Whether this console's call to the peer worked. Absent in the payload means `unknown`, never
   * `answered`: a missing field is not one of the three states, it is "I cannot tell whether this
   * call was made" -- the `null` vs `[]` lesson on a third surface.
   */
  fetch: PeerSessionsState;
  /** The daemon's sentence when it gave one. Never invented. */
  reason: string | null;
  /**
   * `null` when the answer says nothing about sessions -- which is the case for `not-federation`
   * and `unreachable`. An empty array is only ever "answered, and shares nothing".
   */
  sessions: PeerSession[] | null;
  /** Only meaningful when `sessions` is not null. */
  narrowed: boolean | null;
  /**
   * Whether the daemon has a live watcher for this peer, so the console must not poll it.
   *
   * Read by presence: absent means "does not watch", and that keeps polling -- the safe direction,
   * because a feed that polls when it need not is noise, while one that stops when nobody watches
   * is blank.
   */
  watched: boolean;
}

/**
 * One session a peer shares, at the level its own daemon computed. Never recomputed here (S4).
 *
 * The identifier is `id`, which is the key of that daemon's `sessions` map -- a UUID for Pi -- and
 * **not the readable name**. Measured 2026-12-09: `GET /api/sessions/<id>/activity` resolves and
 * `/api/sessions/<name>/activity` answers 404. The field was called `name` in the first contract
 * and read as «the readable name» to everyone who touched it, which is the `nodeKey` shape again:
 * a field that reads as one thing and is another.
 */
export interface PeerSession {
  id: string;
  level: string;
  /**
   * What the owner asked for, when the peer's own level caps it lower -- `undefined` otherwise.
   *
   * The effective `level` is the intersection, so it is always right and sometimes useless: a peer
   * held at `read` with a session granted `write` shows `read`, which is correct and explains
   * nothing. The daemon emits this field **only when it differs** from `level`, so an absent value
   * means "the grant was applied", and the row must not change at all.
   */
  granted?: string;
  /**
   * How many questions are waiting for an answer on that session, or `undefined` when the peer did
   * not say.
   *
   * Three states, and the third is the one a careless screen loses:
   *
   *   0          none open right now, which is a fact
   *   n > 0      n open right now
   *   undefined  this console does not know -- NOT zero
   *
   * The route omits the field rather than sending `0` when it cannot tell, so a screen that
   * defaulted it would say «nothing pending» about a session it knows nothing about.
   */
  pendingAsks?: number;
}

/** One peer row from `GET /api/federation/peers`, reduced to what this screen needs. */
export interface PeerGrantRow {
  fingerprint: string;
  label: string;
  level: string | null;
  /**
   * Three states, and `null` is not `[]`:
   *
   *   null  not narrowed -- the peer's level applies to every session I share
   *   []    narrowed to none -- the owner granted nothing
   *   […]   narrowed to those, each with its own level
   *
   * It is the only place in this feature where a null means "everything", which is why it is
   * named here rather than left to the reader.
   */
  sessions: PeerSession[] | null;
}

const KNOWN_STATES: readonly string[] = ['answered', 'not-federation', 'unreachable'];

/**
 * Read one row of the federated-sessions answer.
 *
 * A state this build does not know becomes `unknown` rather than being folded into a known one:
 * a newer daemon may report a fourth state, and guessing it would put a phrase about sessions on
 * an answer that said nothing about them.
 */
export function readFederatedPeer(entry: unknown): FederatedPeerRow | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const fingerprint = record.fingerprint;
  if (typeof fingerprint !== 'string' || fingerprint === '') return null;

  // `fetch` since `ae4af1e`. An absent field falls to `unknown`, which is not any of the three
  // states: it says "I cannot tell whether this call was made", and treating it as `answered` or
  // `unreachable` would both be claims the payload did not make.
  const rawFetch = record.fetch;
  const state: PeerSessionsState =
    typeof rawFetch === 'string' && KNOWN_STATES.includes(rawFetch) ? (rawFetch as PeerSessionsState) : 'unknown';

  // Sessions are read only when the producer said it answered. A payload that carried a list next
  // to "did not answer" must not win: the producer said nothing came back, and a spare field is
  // not evidence against the field that decides.
  const sessions = state === 'answered' ? readSessions(record.sessions) : null;
  const narrowed = state === 'answered' && typeof record.narrowed === 'boolean' ? record.narrowed : null;

  return {
    fingerprint,
    label: typeof record.label === 'string' ? record.label : '',
    level: typeof record.level === 'string' ? record.level : null,
    fetch: state,
    reason: typeof record.reason === 'string' ? record.reason : null,
    sessions,
    narrowed,
    watched: record.watched === true
  };
}

/** One row of `GET /api/federation/peers`, keeping the three-state `sessions` intact. */
export function readPeerGrant(entry: unknown): PeerGrantRow | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const fingerprint = record.fingerprint;
  if (typeof fingerprint !== 'string' || fingerprint === '') return null;
  // `null` stays `null`: it is "not narrowed", and turning it into `[]` would say the opposite --
  // that the owner granted no sessions.
  const sessions = record.sessions === null || record.sessions === undefined ? null : readSessions(record.sessions);
  return {
    fingerprint,
    label: typeof record.label === 'string' ? record.label : '',
    level: typeof record.level === 'string' ? record.level : null,
    sessions
  };
}

/**
 * The sessions a peer shared, with malformed entries dropped.
 *
 * A dropped entry is not shown with a guessed level: an unknown level rendered as `Read` when the
 * peer actually holds `Write` understates what it may do on its own machine, and understating
 * someone else's permission is the dangerous direction -- it makes the reader act on a machine
 * they would have left alone.
 *
 * An entry keyed by `name` is dropped: that field does not exist any more, and accepting it would
 * keep alive the contract this was renamed to kill.
 */
export function readSessions(value: unknown): PeerSession[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const record = entry as Record<string, unknown>;
      const id = record.id;
      const level = record.level;
      if (typeof id !== 'string' || id === '' || typeof level !== 'string') return null;
      // Read by presence, never by truthiness: `0` is a fact and an absent field is not.
      const pending = record.pendingAsks;
      const pendingAsks = typeof pending === 'number' && Number.isFinite(pending) && pending >= 0 ? pending : undefined;
      // Present-and-different only: the daemon omits it when the grant applied, and a row that
      // read it by truthiness would explain a limit that never happened.
      const asked = record.granted;
      const granted = typeof asked === 'string' && asked !== '' && asked !== level ? asked : undefined;
      // Built field by field so every branch returns the same type: three shapes inferred from
      // three ternaries defeat the predicate that filters the nulls.
      const session: PeerSession = { id, level };
      if (pendingAsks !== undefined) session.pendingAsks = pendingAsks;
      if (granted !== undefined) session.granted = granted;
      return session;
    })
    .filter((entry): entry is PeerSession => entry !== null);
}

/**
 * Whether a state is a statement about sessions or about reaching the peer.
 *
 * The screen groups by this. Only `answered` says anything about sessions; `not-federation` is
 * about the identity, `unreachable` about the connection, and `unknown` about this console being
 * older than the daemon.
 */
export function isAboutSessions(state: PeerSessionsState): boolean {
  return state === 'answered';
}

/** The i18n key for a state, so the screen never words it itself. */
export function stateKey(state: PeerSessionsState): string {
  if (state === 'unreachable') return 'federation.sessions.unreachable';
  if (state === 'not-federation') return 'federation.sessions.not-federation';
  if (state === 'unknown') return 'federation.sessions.unknown';
  return 'federation.sessions.empty';
}

/** What a peer's `sessions` field says about the narrowing, as a key the screen can render. */
export function grantSummaryKey(sessions: PeerSession[] | null): string {
  if (sessions === null) return 'federation.sessions.grant.unrestricted';
  if (sessions.length === 0) return 'federation.sessions.grant.empty';
  return 'federation.sessions.grant.list';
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

/**
 * The body `PUT /api/federation/peers/{fingerprint}/sessions` expects.
 *
 * `null` removes the narrowing and `[]` narrows to nothing. They are different requests and the
 * caller must say which it means: this function does not pick one when the list is empty.
 */
export function grantsBody(sessions: PeerSession[] | null): string {
  return JSON.stringify({ sessions });
}

/**
 * The sessions this daemon shares, as candidates for a grant.
 *
 * `GET /api/sessions` already answers this, so no route was added for it: a second answer to one
 * question is a second answer that goes stale.
 *
 * **`remoteEnabled` is «this session is shared with devices and peers», not «shared with THIS
 * peer».** So this is a list of candidates, and picking one grants nothing: the grant is what
 * grants, and the server intersects it when it reads. The hint beside the editor says that.
 *
 * The identifier is `id` and not `name`, and that was measured, not assumed: `valid_session_id`
 * accepts only alphanumerics, `-` and `_`, and `GET …/activity` answers 200 for the uuid and 404
 * for the readable name. A grant holding the name would name a session the daemon cannot find.
 */
export interface SharedSessionCandidate {
  /** What a grant must carry: the map key, which is the session's `id`. */
  id: string;
  /** What a person reads. Never sent to the daemon, because it does not resolve. */
  name: string | null;
}

export function readSharedCandidates(entry: unknown): SharedSessionCandidate | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  if (record.remoteEnabled !== true) return null;
  const id = record.id;
  if (typeof id !== 'string' || id === '') return null;
  const name = typeof record.name === 'string' && record.name !== '' ? record.name : null;
  return { id, name };
}

// The invitation, as this console reads it (feature federation-invite-ui, T1).
//
// Pure and dependency free: the component renders what this module decides.
//
// Two reasons this file exists at all instead of calling the endpoint directly:
//
// 1. `POST /api/federation/invite` takes `invitation` as a JSON *value*, not a string. Sending
//    the pasted text as-is makes `document.get(field)` return `None` over a string, so the
//    daemon answers `signingPublicKey: an invitation must carry …` -- a complaint about a field
//    that is present, about the real cause (the text was never parsed). Parsing here means the
//    reader is told what actually happened.
// 2. The daemon's refusals come from two different places and mean different things: the
//    parser rejects the *document*, the registry rejects the *row*. The screen has to say which.

/**
 * Whether the receiver has to supply the address, given what the document carries (spec S31).
 *
 * The sender omits `endpoint` when it listens on loopback: it does not know the address the other
 * side reaches it at, so it says nothing rather than guessing. That is honest and it leaves the
 * peer with nowhere to ask — measuring then fails with «no endpoint recorded for this peer», three
 * clicks later and phrased as a reproach.
 *
 * So the requirement is conditional, not general: a peer reachable only through a tunnel is a
 * documented, legitimate state and must not be refused. What must not happen is accepting one
 * silently when the invitation carried no address, because then nobody knows one exists.
 */
export function needsEndpoint(document: InviteDocument): boolean {
  const endpoint = document.endpoint;
  return typeof endpoint !== 'string' || endpoint.trim() === '';
}

/** The document `GET /api/federation/invite` returns, with the backend's exact names. */
export interface InviteDocument {
  kind: string;
  version: number;
  label: string;
  signingPublicKey: string;
  transportKey: string;
  address: string | null;
  endpoint: string | null;
  issuedAt: string;
  expiresInHours: number;
  fingerprint: string;
}

export const INVITE_KIND = 'gentle-companion/invite';
export const INVITE_VERSION = 1;

/**
 * Why a pasted text is not an invitation at all.
 *
 * Deliberately separate from the daemon's own refusals (`expired`, `fingerprint-mismatch`, and
 * the rest): those describe a document that parsed. These describe text that never got that
 * far, and saying "the invitation expired" about a string of prose would be a lie about which
 * check failed.
 */
export type ParseReason =
  | 'empty'
  | 'not-json'
  | 'not-an-object'
  | 'wrong-kind'
  | 'wrong-version';

export type ParseOutcome =
  | { ok: true; invite: InviteDocument }
  | { ok: false; reason: ParseReason; detail: string };

/**
 * Read a pasted invitation.
 *
 * `kind` and `version` are checked because they are the document's own statement of what it is.
 * A `v2` document read as `v1` would have fields this console does not know and could silently
 * register a peer with the half of it that happens to line up.
 */
export function parseInviteText(text: string): ParseOutcome {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'empty', detail: 'paste the invitation text first' };
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: 'not-json', detail: 'this is not JSON' };
  }
  return readInviteValue(value);
}

/** `parseInviteText` without the string step, for text arriving already decoded. */
export function readInviteValue(value: unknown): ParseOutcome {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      reason: 'not-an-object',
      detail: Array.isArray(value) ? 'an invitation is an object, not a list' : 'an invitation is an object'
    };
  }
  const document = value as Record<string, unknown>;
  if (document.kind !== INVITE_KIND) {
    // Absent and wrong are reported as one thing on purpose: both mean "this did not come from
    // an invitation", and naming `undefined` as the kind would read as a parsing artefact.
    return {
      ok: false,
      reason: 'wrong-kind',
      detail: `expected kind "${INVITE_KIND}", got ${JSON.stringify(document.kind) ?? 'none'}`
    };
  }
  if (document.version !== INVITE_VERSION) {
    return {
      ok: false,
      reason: 'wrong-version',
      detail: `this console reads version ${INVITE_VERSION}, the invitation says ${JSON.stringify(document.version) ?? 'nothing'}`
    };
  }
  return { ok: true, invite: document as unknown as InviteDocument };
}

export interface InviteExpiry {
  /** Epoch milliseconds, or `null` when `issuedAt` is not a date this console can read. */
  expiresAt: number | null;
  /** Milliseconds left; negative once past. `null` when unreadable. */
  remainingMs: number | null;
  /**
   * True only when it is known to have expired. `null` for unreadable, because "I cannot read
   * the date" is not "it is still valid" -- the distinction the settings panel already keeps
   * between `undefined` and `false` (spec S21 of the peers feature).
   */
  expired: boolean | null;
}

/**
 * When the invitation stops being usable, from its own two fields.
 *
 * The daemon enforces this too; this is what the reader sees before sending it. Computed from
 * `issuedAt` + `expiresInHours` rather than assuming the constant, so a daemon that changes its
 * lifetime does not leave the console describing the old one.
 *
 * The boundary follows the daemon exactly: `parse_invite` refuses only when `age > lifetime`, so at
 * exactly the lifetime the document is still usable. Being stricter here would hide a document the
 * daemon would have accepted, which is the one direction a console must not invent.
 */
export function inviteExpiry(invite: InviteDocument, now: number): InviteExpiry {
  const issued = Date.parse(invite.issuedAt);
  if (Number.isNaN(issued) || !Number.isFinite(invite.expiresInHours)) {
    return { expiresAt: null, remainingMs: null, expired: null };
  }
  const expiresAt = issued + invite.expiresInHours * 3_600_000;
  const remainingMs = expiresAt - now;
  return { expiresAt, remainingMs, expired: remainingMs < 0 };
}

/**
 * Which side refused an import, so the screen can point at the right thing.
 *
 * - `document`: `parse_invite` said the paper is bad. Retrying changes nothing; the sender has to
 *   issue a new one.
 * - `registry`: the document was fine and `add_peer` refused the row, which today means one peer
 *   is already registered under that fingerprint.
 * - `unavailable`: the daemon cannot issue at all (no identity, no transport key).
 */
export type RefusalFamily = 'document' | 'registry' | 'unavailable' | 'unknown';

/**
 * Classify a refusal by the status the daemon chose, which is now the whole answer.
 *
 * `eca8e2a` separated the families in the server, so this reads codes and no longer sentences:
 *
 * ```
 * 400  the parser refused the document (InviteError, with its `field`)
 * 409  the registry refused the row (AddError::AlreadyExists, with the fingerprint)
 * 500  our fault, not the caller's (AddError::Write)
 * 503  this daemon cannot look at the document yet (no identity, no transport key)
 * ```
 *
 * The sentence fallback that used to live here is gone on purpose: while the import mapped
 * every error to 400, reading `already registered` out of the text was the only way to tell a
 * duplicate from a bad paper -- a rule borrowed from prose. With the status fixed, keeping that
 * fallback would let a wording change silently reclassify a refusal.
 */
export function refusalFamily(status: number): RefusalFamily {
  if (status === 409) return 'registry';
  if (status === 400) return 'document';
  if (status === 503) return 'unavailable';
  return 'unknown';
}

/**
 * A refusal this daemon cannot fix by the reader retrying the same document.
 *
 * The two `503`s are not failures of the request: one means there is no identity, the other that
 * the tunnel is not running, and both are fixed elsewhere in the console. ORQ's rule: a 503 the
 * user cannot resolve by reading "error" is a dead end, so the screen shows it as a state with
 * the step that clears it.
 */
export function isUnavailable(status: number): boolean {
  return status === 503;
}

/**
 * The field the daemon named, when it named one.
 *
 * `parse_invite` sends `field` next to the message precisely so a caller does not have to read
 * the sentence. Taken only when it is a string; never guessed from the wording.
 */
export function refusalField(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const field = (body as Record<string, unknown>).field;
  return typeof field === 'string' && field !== '' ? field : null;
}

/**
 * The daemon's sentence, verbatim. Never reworded: it carries the two fingerprints.
 *
 * On the 409 this is the only place the fingerprint appears -- the body is `{ error }`, with the
 * fingerprint inside the sentence (`peer <fp> is already registered`), not next to it. Inventing
 * a `fingerprint` field here would be a contract this daemon does not have.
 */
export function refusalText(body: unknown): string | null {
  if (typeof body === 'string') return body === '' ? null : body;
  if (typeof body !== 'object' || body === null) return null;
  const error = (body as Record<string, unknown>).error;
  return typeof error === 'string' && error !== '' ? error : null;
}

/**
 * Why the registry could not be read, as distinct from an empty registry.
 *
 * ORQ's point, one layer above the invitation: on the device the console asks
 * `/api/federation/peers`, and today that route answers **HTML with a 200**. When the device
 * routes are mounted it will answer JSON with a token, and a console that does not send the
 * credential will keep receiving HTML and keep showing "no peers" -- a `200` again, and the most
 * expensive kind of wrong: the screen looks like a fact.
 *
 * `no-credential` is therefore its own outcome, not an error and not emptiness:
 *
 * ```
 * ok          the registry answered with a list, even an empty one
 * no-credential  this console has no device token, so it cannot even ask
 * not-json    the route answered 200 with something that is not a registry
 * denied      401/403: the daemon looked at the request and refused it
 * unreachable 502-504 and friends: the tunnel, not the registry
 * failed      anything else, reported as what it was
 * ```
 */
export type RegistryOutcome = 'ok' | 'no-credential' | 'not-json' | 'denied' | 'unreachable' | 'failed';

export interface RegistryRead<T> {
  outcome: RegistryOutcome;
  /** The list when `outcome === 'ok'`; empty otherwise, so a caller cannot render a stale list. */
  peers: T[];
  /** The daemon's sentence when there is one. Never invented for an outcome that has none. */
  detail: string | null;
}

/** Statuses that describe the tunnel, not the registry, and are already a named error. */
const UNREACHABLE_STATUSES = [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530];

/**
 * Classify a failed registry read.
 *
 * The distinction this exists for is `no-credential` against `not-json`: both arrive as a
 * success-looking response, and only the second is the daemon's fault. The first one is
 * answered by pairing this device, and telling the reader "no peers yet" instead would send them
 * to look for a problem in the registry that is not there.
 */
export function classifyRegistryFailure(input: {
  status: number | null;
  contentType: string | null;
  remote: boolean;
  hasToken: boolean;
}): RegistryOutcome {
  const { status, contentType, remote, hasToken } = input;
  // A remote console without a token never got an answer worth interpreting.
  if (remote && !hasToken) return 'no-credential';
  if (status !== null && UNREACHABLE_STATUSES.includes(status)) return 'unreachable';
  if (status === 401 || status === 403) return 'denied';
  // 200 with HTML is the case that matters: the route does not exist for this caller, or the
  // token was not accepted, and the daemon fell through to serving the app shell.
  if (contentType !== null && !/\bapplication\/(?:[\w.-]+\+)?json\b/i.test(contentType)) return 'not-json';
  return 'failed';
}

/** Read a registry response that arrived as text, so `not-json` is detected instead of thrown. */
export function readRegistryBody<T>(contentType: string | null, body: string): RegistryRead<T> {
  const isJson = contentType !== null && /\bapplication\/(?:[\w.-]+\+)?json\b/i.test(contentType);
  if (!isJson) return { outcome: 'not-json', peers: [], detail: null };
  try {
    const parsed: unknown = JSON.parse(body);
    const peers = (parsed as { peers?: unknown } | null)?.peers;
    if (!Array.isArray(peers)) return { outcome: 'not-json', peers: [], detail: null };
    return { outcome: 'ok', peers: peers as T[], detail: null };
  } catch {
    return { outcome: 'not-json', peers: [], detail: null };
  }
}

// --- authorization codes --------------------------------------------------------------------
//
// A remote client may invite, accept and remove, but each write needs an admin code typed in by a
// person, the same way pairing works. The server issues the code, redeems it once and ties it to
// one operation. That "one operation, one use" is the whole of its safety, so the screen has to
// say BOTH things or the reader will try to reuse it and get a 401 they cannot interpret.

/** The operations the daemon accepts. Exactly these three; anything else is a 400. */
export type FederationOperation = 'invite' | 'accept' | 'remove';

export const FEDERATION_OPERATIONS: FederationOperation[] = ['invite', 'accept', 'remove'];

/** `POST /api/federation/authorize` answer, with the backend's exact names. */
export interface AuthorizationCode {
  /** Shown as `XXXX-XXXX`. Carry it as the daemon sent it: the hyphen is part of the answer. */
  code: string;
  operation: string;
  /**
   * Epoch SECONDS, not milliseconds -- `now_secs() + ttl` on the server. Milliseconds here would
   * place the expiry in 1970 and the screen would say every fresh code is expired.
   */
  expiresAt: number;
}

export interface CodeExpiry {
  expiresAt: number | null;
  remainingMs: number | null;
  /** `null` when the field cannot be read: unknown is not "still valid". */
  expired: boolean | null;
}

/**
 * When the code stops working, converted from the daemon's seconds.
 *
 * A code expires at the same moment its pairing entry does, so this is the daemon's own answer and
 * not a second opinion about the TTL.
 */
export function codeExpiry(authorization: AuthorizationCode, now: number): CodeExpiry {
  if (!Number.isFinite(authorization.expiresAt)) {
    return { expiresAt: null, remainingMs: null, expired: null };
  }
  const expiresAt = authorization.expiresAt * 1000;
  const remainingMs = expiresAt - now;
  // `<= 0` here, unlike the invitation: a code is consumed and gone the instant it lapses, and
  // there is no boundary the daemon still honours (it compares `expires_at >= now` to keep, and
  // redemption checks the same value, so exactly zero is already unusable).
  return { expiresAt, remainingMs, expired: remainingMs <= 0 };
}

/**
 * Whether a WRITE from this console would need a code entered first.
 *
 * This is about consuming a code, not issuing one: the admin issues it on the local console and
 * the remote client types it. On loopback the daemon trusts the local admin, so demanding a code
 * there would be a step that changes nothing -- and a reader who learns to skip one dialog skips
 * it on the device too.
 */
export function needsAuthorizationCode(remote: boolean): boolean {
  return remote;
}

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
 * Classify a refusal by what the daemon said, not by an assumption about status codes.
 *
 * A `409` is the registry by definition. A `400` is the document -- today. A `503` cannot be the
 * document's fault: the daemon has not looked at it yet. Anything else stays `unknown` instead of
 * being folded into a family it was never observed to belong to.
 */
export function refusalFamily(status: number, body: unknown): RefusalFamily {
  if (status === 409) return 'registry';
  if (status === 503) return 'unavailable';
  // The sentence is more specific evidence than the status, so it is read first among the
  // remaining codes. The registry currently answers 400 for a duplicate because the import maps
  // every `AddError` to 400; reading the sentence keeps the screen honest until that status is
  // fixed, and stops being load-bearing the moment it is.
  const text = refusalText(body);
  if (text !== null && /already registered/i.test(text)) return 'registry';
  if (status === 400) return 'document';
  return 'unknown';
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

/** The daemon's own sentence, verbatim. Never reworded: it carries the two fingerprints. */
export function refusalText(body: unknown): string | null {
  if (typeof body === 'string') return body === '' ? null : body;
  if (typeof body !== 'object' || body === null) return null;
  const error = (body as Record<string, unknown>).error;
  return typeof error === 'string' && error !== '' ? error : null;
}

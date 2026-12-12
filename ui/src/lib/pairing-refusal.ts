// What a refusal from the pairing route means, and what it does NOT mean (feature pairing).
//
// Measured with two `curl`s by INFRA, which is the whole diagnosis:
//
//   POST /api/pairing/claim  (first time)   -> 200 {"deviceId":…, "token":…}
//   POST /api/pairing/claim  (same invite)  -> 401 {"…":"Pairing invitation is invalid or already used."}
//
// The reason is already in the body, in clear text. What was missing is that the screen showed
// «sin conexión» instead of it.
//
// And the mechanism explains the whole night: the claim is the LAST call of the flow. If the link
// is spent there is no token, and every following call (`/api/sessions`) answers 401 too. The
// screen saw a cascade of 401s and summarised it as a network state -- an error at step 3 reported
// as "there is no network" at step 5.
//
// A response from the server is not an outage. That is the same class as the `200 text/html` from
// the catch-all: a real answer read as its opposite.

export interface PairingRefusal {
  /** What the server said, verbatim. Never reworded: it names which cause it was. */
  serverText: string | null;
  /** What this console can tell the reader to do about it. */
  advice: 'ask-for-a-new-link' | 'retry-later' | 'fix-the-address';
}

/**
 * Read a failed claim.
 *
 * `401` and `403` on this route mean the invitation was not accepted -- spent, expired, unknown, or
 * the wrong origin. The body says which in its own words, so this does not invent a distinction the
 * route does not make; it only decides what the reader can DO, which is what a screen owes them.
 *
 * `WorkspaceConnectionError` is the other case and it is genuinely different: nothing answered.
 */
export function readClaimRefusal(input: { status: number | null; body: unknown; reached: boolean }): PairingRefusal {
  if (!input.reached) {
    // fetch threw or timed out: no status ever arrived. This IS a connection problem, and it is
    // the only case on this route where that is true.
    return { serverText: null, advice: 'fix-the-address' };
  }
  const text = serverSentence(input.body);
  if (input.status === 401 || input.status === 403) {
    // The one action that works: a spent or expired invitation cannot be retried, a fresh one can.
    return { serverText: text, advice: 'ask-for-a-new-link' };
  }
  if (input.status === 409) {
    // Two devices claiming at once, or an invitation already consumed by this device.
    return { serverText: text, advice: 'ask-for-a-new-link' };
  }
  return { serverText: text, advice: 'retry-later' };
}

/** The server's own sentence from the body, when the body carried one. */
export function serverSentence(body: unknown): string | null {
  if (typeof body === 'string') return body.trim() === '' ? null : body.trim();
  if (typeof body !== 'object' || body === null) return null;
  const record = body as Record<string, unknown>;
  // `error` is what this daemon uses; `message` is the other name servers commonly pick. Both are
  // read by name, never by scanning the object for the first string.
  for (const key of ['error', 'message', 'reason']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/**
 * Whether a failure is about the invitation rather than about the network.
 *
 * The distinction the screen was missing: a 401 from the claim is an answer, and saying «sin
 * conexión» about an answer is how a spent link looks like a dead tunnel.
 */
export function isInvitationProblem(status: number | null): boolean {
  return status === 401 || status === 403 || status === 409;
}

export class ApiError extends Error {
  readonly status: number;
  /**
   * The refusal's body when it was JSON, `null` when it was not.
   *
   * The message is the body read as text, flattened and cut at 300 characters, which is right for
   * showing a sentence and wrong for reading a field: `parse_invite` sends
   * `{"error": …, "field": "signingPublicKey"}` precisely so a caller does not have to find the
   * field in the wording. Without this member the console read `cause.body`, a property that did
   * not exist on the type, and only `svelte-check` could see it.
   *
   * `null` rather than `{}`: an empty object would let a caller read `.field` and get `undefined`
   * as though the daemon had been silent about a field, which is not the same statement as
   * "this refusal was not JSON".
   */
  readonly body: Record<string, unknown> | null;

  constructor(status: number, message: string, body: Record<string, unknown> | null = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * The 401s that mean the device credential itself was refused, not a handler refusing an action.
 *
 * The daemon answers 401 in two situations that look identical in the status line: `authorize_device`
 * and `bearer_token` refuse the token before the handler runs (these three sentences), and a
 * handler may refuse for its own reason afterwards -- an authorization code typed wrong is a 401
 * too. Only the first kind means the pairing is dead; treating the second as one unpairs the
 * device on the first typo. The daemon sends these as plain text; `ApiError.message` is the body
 * flattened, so the comparison is exact after the same normalisation.
 */
const CREDENTIAL_REFUSAL_TEXTS = [
  'Invalid device token.',
  'Missing device credential.',
  'Invalid authorization header.',
];

export function isCredentialRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  return CREDENTIAL_REFUSAL_TEXTS.includes(String(error.message).replace(/\s+/g, ' ').trim());
}

export class WorkspaceConnectionError extends Error {
  /**
   * True when the failure was a transport error (fetch threw) rather than an HTTP status
   * the server answered with. TLS rejection and an unreachable host are indistinguishable
   * here — both are `TypeError: Failed to fetch` — which is why the caller has to combine
   * this with other evidence before blaming a certificate.
   */
  transportFailure: boolean;

  constructor(message: string, transportFailure = false) {
    super(message);
    this.transportFailure = transportFailure;
  }
}

export function unreachableMessage(online = typeof navigator === 'undefined' || navigator.onLine !== false) {
  return online
    ? 'Cannot reach your workspace. The tunnel may be closed, or the workspace or daemon may be unavailable.'
    : 'Your device is offline. Connect to the internet to reach your workspace.';
}

/**
 * Alternative transport for workspaceRequest: performs one request and resolves to a
 * Response. The tunnel mode (tailcat-transport.ts) injects one so requests ride the
 * tailcat tunnel; when omitted, workspaceRequest uses plain fetch exactly as before.
 * responseType is passed so a transport can refuse shapes it cannot carry (e.g. binary
 * downloads over the tunnel shim).
 */
export type RequestTransport = (path: string, init: RequestInit, responseType: 'json' | 'blob') => Promise<Response>;

/**
 * The statuses a tunnel or reverse proxy answers when it cannot reach the workspace.
 *
 * They are a connection failure by default; a body naming an `outcome` is the daemon speaking
 * through one of them, and `workspaceRequest` reads it as `ApiError` instead.
 */
const GATEWAY_STATUSES = [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530];

/**
 * A refusal body, when the text is a JSON object. `null` for an HTML page or anything else that is
 * not an object: a reverse-proxy page and a bare string carry no fields to read.
 */
function jsonRefusal(text: string, contentType: string | null): Record<string, unknown> | null {
  if (contentType?.includes('text/html') || /<!doctype|<html|<head/i.test(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // Not JSON: the flattened text is all the daemon gave.
    return null;
  }
}

/** Never expose a reverse proxy's HTML error page as an API error or JSON parse error. */
export async function workspaceRequest<T>(path: string, init: RequestInit = {}, timeoutMs?: number, responseType: 'json' | 'blob' = 'json', transport?: RequestTransport): Promise<T> {
  // Tunnel dials are slow (DERP relay handshake: 0.5-6s observed) and every tunnel
  // request pays one; the LAN default of 10s aborts them mid-flight (net::ERR_ABORTED)
  // and the UI drops to 'interrupted' despite a healthy WS. 30s still bounds a hung
  // stream while leaving room for two slow dials (retry + response).
  const timeout = timeoutMs ?? (transport ? 30_000 : 10_000);
  const deadline = AbortSignal.timeout(timeout);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  try {
    const response = transport
      ? await transport(path, { ...init, signal }, responseType)
      : await fetch(path, { ...init, signal, cache: 'no-store' });
    if (GATEWAY_STATUSES.includes(response.status)) {
      // A tunnel or reverse proxy answers these with a page or plain text. The daemon itself
      // answers one of them too, and when it does it sends JSON naming an `outcome` (the
      // reactivate endpoint's `spawn_failed` and `terminate_failed`). Reading the body first is
      // what keeps that sentence: classified as a connection failure it would report a tunnel
      // that is fine, and would take the whole console offline over one refused action.
      const text = await response.text();
      const body = jsonRefusal(text, response.headers.get('content-type'));
      if (body && typeof body.outcome === 'string') {
        const message = typeof body.message === 'string' && body.message ? body.message : text.replace(/\s+/g, ' ').trim().slice(0, 300);
        throw new ApiError(response.status, message, body);
      }
      throw new WorkspaceConnectionError(`Workspace unavailable (HTTP ${response.status}). The tunnel or its connection to your workspace may be down.`);
    }
    if (!response.ok) {
      const text = await response.text();
      const html = response.headers.get('content-type')?.includes('text/html') || /<!doctype|<html|<head/i.test(text);
      const message = html ? '' : text.replace(/\s+/g, ' ').trim().slice(0, 300);
      // Parsed from the SAME text the message came from, so the two cannot describe different
      // answers. An object only: a JSON array or a bare string is not a refusal with fields.
      const body = jsonRefusal(text, response.headers.get('content-type'));
      throw new ApiError(response.status, message || `The workspace rejected this request (HTTP ${response.status}).`, body);
    }
    if (response.status === 204) return undefined as T;
    if (responseType === 'blob') {
      if (!/^attachment\b/i.test(response.headers.get('content-disposition') ?? '')) {
        throw new WorkspaceConnectionError('The workspace did not return a file download. Check the tunnel and retry.');
      }
      return await response.blob() as T;
    }
    if (!/\bapplication\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) {
      throw new WorkspaceConnectionError('This address did not return a workspace response. Check that the tunnel is running and you opened the current Gentle Companion URL.');
    }
    try {
      return await response.json() as T;
    } catch (error) {
      if (signal.aborted) throw error;
      throw new WorkspaceConnectionError('The workspace returned an unreadable response. Check the tunnel and retry the connection.');
    }
  } catch (error) {
    // Caller cancellation is not a connection failure.
    if (init.signal?.aborted) throw error;
    if (error instanceof ApiError || error instanceof WorkspaceConnectionError) throw error;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new WorkspaceConnectionError(unreachableMessage(false));
    if (deadline.aborted) {
      throw new WorkspaceConnectionError('The workspace did not respond in time. Check your network and that the tunnel and Gentle Companion daemon are running.');
    }
    // fetch threw: no HTTP status ever arrived. Mark it so the caller can weigh whether a
    // rejected certificate is the likely cause.
    throw new WorkspaceConnectionError(unreachableMessage(), true);
  }
}

/**
 * Who may reach one session from a device: the wire shape of
 * `GET`/`PUT /api/sessions/{id}/devices`, the body each save sends, and the sentences the dialog
 * draws.
 *
 * Kept out of the component because these are contract facts, not markup. The routes, the two
 * body shapes and the `revokedDeviceIds` field come from `get_session_devices` and
 * `put_session_devices` in `server/src/main.rs`; the operator reads a refusal verbatim, so the
 * daemon's sentence is carried here as `detail` and never rewritten.
 *
 * Local console only: both routes live on the daemon's local surface (`local_router`), and a
 * device is answered 404. The dialog is hidden there, not locked.
 */
import { ApiError } from './workspace-connection.ts';

/** `all` = every paired device (the stored default), `selected` = only the ids in the allowlist. */
export type SessionAclMode = 'all' | 'selected';

/** One paired device, as the daemon answers it: sorted by name, id and name only. */
export type SessionDevice = { id: string; name: string };

/** The daemon's answer. `GET` sends everything but `revokedDeviceIds`; `PUT` adds that. */
export type SessionDevicesAnswer = {
  sessionId?: string;
  /** `all` | `selected`. Anything else is read as `all`, exactly as the daemon reads it. */
  mode?: string;
  /** The allowlist, empty in `all` — the daemon stores nothing per device there. */
  deviceIds?: string[];
  devices?: SessionDevice[];
  /** Devices that lost access because of this save. Only the ids arrive; names are local. */
  revokedDeviceIds?: string[];
};

/** What the dialog draws: the answer, normalised, with the revoked ids resolved to names. */
export type SessionAclView = {
  mode: SessionAclMode;
  deviceIds: string[];
  devices: SessionDevice[];
  revoked: SessionDevice[];
};

/** A catalogue key plus the params it interpolates. Keys, not prose: both catalogues carry them. */
export type SessionAclMessage = { key: string; params: Record<string, string | number> };

export type SessionAclErrorState = { messageKey: string; detail: string };

export function sessionDevicesPath(sessionId: string): string {
  return '/api/sessions/' + encodeURIComponent(sessionId) + '/devices';
}

function uniqueIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !id) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The body one save sends.
 *
 * `all` never carries ids — the daemon removes the stored entry for it. `selected` always carries
 * the list, empty included: an empty allowlist is a decision (only this console), and sending
 * `all` instead would grant every paired device.
 */
export function sessionAclBody(
  mode: SessionAclMode,
  deviceIds: readonly string[] = []
): { mode: 'all' } | { mode: 'selected'; deviceIds: string[] } {
  if (mode === 'all') return { mode: 'all' };
  return { mode: 'selected', deviceIds: uniqueIds(deviceIds) };
}

/** The answer as the dialog draws it. Both routes go through here, so the form round-trips. */
export function sessionAclView(answer: SessionDevicesAnswer | null | undefined): SessionAclView {
  const mode: SessionAclMode = answer?.mode === 'selected' ? 'selected' : 'all';
  const devices: SessionDevice[] = Array.isArray(answer?.devices)
    ? answer.devices
        .filter((device): device is SessionDevice => Boolean(device) && typeof device.id === 'string')
        .map((device) => ({
          id: device.id,
          name: typeof device.name === 'string' && device.name.trim() ? device.name : device.id
        }))
    : [];
  const nameOf = (id: string) => devices.find((device) => device.id === id)?.name ?? id;
  return {
    mode,
    deviceIds: mode === 'selected' ? uniqueIds(answer?.deviceIds) : [],
    devices,
    revoked: uniqueIds(answer?.revokedDeviceIds).map((id) => ({ id, name: nameOf(id) }))
  };
}

/**
 * The line under the form: what this draft will do once saved.
 *
 * Read from the draft, never from the last answer, so an edit that has not been saved is not
 * described as if it had. The empty `selected` case is the one that must not be silent — it takes
 * every device away.
 */
export function sessionAclSummary(input: {
  mode: SessionAclMode;
  deviceIds: readonly string[];
  devices: readonly SessionDevice[];
}): SessionAclMessage {
  if (input.mode === 'all') {
    return { key: 'session.acl.summary.all', params: { count: input.devices.length } };
  }
  const ids = uniqueIds(input.deviceIds);
  if (!ids.length) return { key: 'session.acl.summary.console', params: {} };
  const names = ids.map((id) => input.devices.find((device) => device.id === id)?.name ?? id);
  return { key: 'session.acl.summary.selected', params: { names: names.join(', ') } };
}

/**
 * What a save took away, in the two shapes it can be said in: by name when every revoked id is a
 * device this console knows, by count otherwise — an id printed as a name is worse than a number.
 * `null` when nothing was revoked, so the dialog draws nothing at all.
 */
export function sessionAclRevokedMessage(view: Pick<SessionAclView, 'revoked'>): SessionAclMessage | null {
  const revoked = view.revoked;
  if (!revoked.length) return null;
  const named = revoked.filter((device) => device.name !== device.id);
  if (named.length === revoked.length) {
    return { key: 'session.acl.revoked.named', params: { names: named.map((device) => device.name).join(', ') } };
  }
  return { key: 'session.acl.revoked.count', params: { count: revoked.length } };
}

/**
 * A refusal: a headline of its own plus the daemon's sentence, verbatim.
 *
 * 404 is the session the daemon no longer has, 400 is a body it rejects (an unknown device id, a
 * mode it does not know, a missing list) and carries the reason in the sentence itself. Anything
 * else is a transport or daemon failure with the sentence it managed to send.
 */
export function sessionAclErrorState(error: unknown): SessionAclErrorState {
  const detail = error instanceof Error ? error.message : String(error);
  if (error instanceof ApiError) {
    const messageKey =
      error.status === 404 ? 'session.acl.error.notfound'
        : error.status === 400 ? 'session.acl.error.bad'
          : 'session.acl.error.failed';
    return { messageKey, detail };
  }
  return { messageKey: 'session.acl.error.failed', detail };
}

// Grouping logic for the federation peers screen (feature federation-peers-ui, T5).
//
// Pure and dependency free: the page renders what this module decides, so every rule
// lives here once and can be tested without a DOM. The screen answers one question --
// "can I talk to this peer, and if not, what do I do?" -- so the groups are about what
// the reader can act on, not about the shape of the backend record.

/** Raw state code as the backend reports it. Deliberately `string`: a seventh code may arrive. */
export type PeerState = string;

/** One row of `GET /api/federation/peers`, with the backend's exact JSON names. */
export interface Peer {
  fingerprint: string;
  seen_fingerprint: string | null;
  label: string;
  level: string | null;
  last_seen: string | null;
  state: PeerState | null;
  hint: string | null;
  reachable: boolean | null;
  version: string | null;
  measured_at: string | null;
  reason: string | null;
  /**
   * Whether the tunnel is a route for this peer. The address value itself is never sent:
   * `tailcat --help` says an address is normally a secret, so the console only learns that
   * one exists (server `peer_report`). A peer without an address is reachable over direct
   * HTTP only, which is a fact about the record and not a verdict on the peer's health.
   *
   * Named for what the consumer asks, not for the storage: the record could grow the address
   * from a side file or DNS someday and this keeps meaning the same thing, where a field
   * called `has_address` would have to be renamed with clients against it.
   */
  tunnel_route: boolean;
  /**
   * Whether a direct endpoint is registered, as a fact rather than a value.
   *
   * The endpoint can be a tunnel secret, so the daemon sends its presence and not its text --
   * the same reasoning as `tunnel_route` above. It exists because the console could not tell
   * whether a level change kept the address: the route preserves it and the row had nothing to
   * say, so an operator who once lost an address had no way to see that this time it survived.
   */
  has_endpoint: boolean;
}

export type GroupId = 'all' | 'action' | 'ready' | 'unanswered' | 'unmeasured';

/** Fixed presentation order of the summary filters (spec S2). */
export const GROUP_ORDER: GroupId[] = ['all', 'action', 'ready', 'unanswered', 'unmeasured'];

export interface GroupSummary {
  id: GroupId;
  count: number;
}

export interface ActionBreakdown {
  waitingOnOwner: number;
  needsInvestigation: number;
}

export interface PeerSummary {
  groups: GroupSummary[];
  total: number;
  action: ActionBreakdown;
  unrecognised: string[];
}

// The six states this UI knows. `blocked` and `unpaired` wait on their owner; only
// `identity-mismatch` needs the reader to investigate (spec S3).
const KNOWN_STATE_GROUPS = new Map<PeerState, GroupId>([
  ['ready', 'ready'],
  ['offline', 'unanswered'],
  ['blocked', 'action'],
  ['unpaired', 'action'],
  ['identity-mismatch', 'action'],
  ['unknown', 'unmeasured']
]);

const KNOWN_STATE_LABEL_KEYS = new Map<PeerState, string>([
  ['unknown', 'federation.state.unknown'],
  ['offline', 'federation.state.offline'],
  ['blocked', 'federation.state.blocked'],
  ['unpaired', 'federation.state.unpaired'],
  ['identity-mismatch', 'federation.state.identityMismatch'],
  ['ready', 'federation.state.ready']
]);

/**
 * The one group a peer belongs to, or `null` when its state is a code this UI does not
 * know. `state: null` is `unmeasured`: the peer was never measured (spec S10), which is
 * a different fact from `unknown` (measured, and the result was unknown).
 *
 * A code we do not recognise gets no group on purpose. Folding it into `unmeasured`
 * would claim nobody asked about this peer; folding it into `action` would claim a
 * remedy we cannot name (spec S9). It stays visible in `all` and is listed raw.
 */
export function groupOf(peer: Peer): GroupId | null {
  if (peer.state === null) return 'unmeasured';
  return KNOWN_STATE_GROUPS.get(peer.state) ?? null;
}

/**
 * Counts for the summary menu. Always returns all five groups, in `GROUP_ORDER`, even
 * when a count is zero: "a `0` says it was checked and there are none; a missing filter
 * says the concept does not exist" (spec S2).
 */
export function summarise(peers: Peer[]): PeerSummary {
  const counts = new Map<GroupId, number>(GROUP_ORDER.map(id => [id, 0]));
  let waitingOnOwner = 0;
  let needsInvestigation = 0;
  const unrecognised: string[] = [];

  for (const peer of peers) {
    counts.set('all', (counts.get('all') ?? 0) + 1);
    const group = groupOf(peer);
    if (group !== null) {
      counts.set(group, (counts.get(group) ?? 0) + 1);
    } else if (peer.state !== null && !unrecognised.includes(peer.state)) {
      unrecognised.push(peer.state);
    }
    if (peer.state === 'blocked' || peer.state === 'unpaired') waitingOnOwner += 1;
    if (peer.state === 'identity-mismatch') needsInvestigation += 1;
  }

  return {
    groups: GROUP_ORDER.map(id => ({ id, count: counts.get(id) ?? 0 })),
    // Unrecognised peers are still peers: total counts every row the backend returned.
    total: peers.length,
    action: { waitingOnOwner, needsInvestigation },
    unrecognised
  };
}

/** Members of one group; `all` returns every peer, including unrecognised states. */
export function peersIn(peers: Peer[], id: GroupId): Peer[] {
  return id === 'all' ? [...peers] : peers.filter(peer => groupOf(peer) === id);
}

/**
 * Timestamp of the measurement the backend recorded, or `null` when it is missing or
 * unparseable. Never falls back to `last_seen`: `last_seen` is when the peer was last
 * heard from, a different fact. A freshness claim the data does not support must be
 * `null` so the screen stays silent instead of saying "measured 4 min ago" (spec S13).
 */
export function measuredAtMs(peer: Peer): number | null {
  if (peer.measured_at === null) return null;
  const ms = Date.parse(peer.measured_at);
  return Number.isNaN(ms) ? null : ms;
}

/** True only for a peer whose state is `null`, i.e. never measured at all (spec S10). */
export function isNeverMeasured(peer: Peer): boolean {
  return peer.state === null;
}

/**
 * Whether a rotated signing key can be offered for this peer at all (spec S4, S5).
 *
 * Two conditions, and both are the daemon's, not a preference of this screen:
 *
 * - `identity-mismatch` only. Accepting a rotation is not a general "replace the key"
 *   control: a control available on every peer is one used by mistake the day somebody
 *   rotates on purpose (spec S4).
 * - and only when the mismatch named the key that answered. Without `seen_fingerprint`
 *   there is nothing to hash the supplied key against, so `accept-key` answers 409; the
 *   screen must not invite a request that cannot succeed (spec S3).
 *
 * Kept here, beside the grouping rules, so the row and the dialog consult one expression
 * instead of restating a state comparison in two places.
 */
export function canAcceptKey(peer: Peer): boolean {
  return peer.state === 'identity-mismatch' && peer.seen_fingerprint !== null;
}

/**
 * i18n key for a known state, or `null` for anything else -- including `state: null`,
 * where the caller shows the backend's `reason` instead of a word for a state that was
 * never assigned. An unknown code renders raw; naming it here would invent a seventh
 * state (spec S9).
 */
export function stateLabelKey(peer: Peer): string | null {
  if (peer.state === null) return null;
  return KNOWN_STATE_LABEL_KEYS.get(peer.state) ?? null;
}

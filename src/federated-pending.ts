/**
 * **The list of federated questions a peer is waiting on, as the intercom extension reports it.**
 *
 * The companion does not decide what a pending question is; it publishes what another extension knows, so the
 * console can show it. **That means this module's job is refusal, not invention:** validate the shape, and
 * keep the last known good list when the report cannot be believed. A half-understood list of questions is
 * worse than a stale one, because a stale one is at least true about the past.
 */

import type { FederatedAsk } from "./protocol.js";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Session ids and ask ids share one alphabet: 1–64 of `[A-Za-z0-9_-]`. */
const validId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);

/**
 * **The peer is hex, and its length is not ours to fix.** The prefix carries eight hex; the structured origin
 * carries all sixty-four. Accept what either side can send rather than rewriting one into the other —
 * a truncated or padded fingerprint stops matching the key it belongs to.
 */
const validPeer = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8,64}$/.test(value);

/** A local session id, shown to a human: bounded, and never a path or a command. */
const validSession = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f]/.test(value);

/**
 * `undefined` means «this report cannot be trusted, keep what you had» — **never «no pending questions»**,
 * which is `[]` and must be sent explicitly.
 *
 * Two refusals are deliberate and worth naming:
 *
 * - **A duplicate `(peer, ask)`** rejects the whole list. Two entries for one question would render twice and
 *   one of them would be a lie; deduplicating here would hide a bug in the producer, which is exactly the
 *   habit that makes a bug live for months.
 * - **More than 200 entries** rejects. The list is shown in a console, not paged, so an unbounded one is a
 *   rendering promise this side cannot keep.
 *
 * Order is preserved as given: the sender orders by `(peer, ask)` so a redraw shows no movement that is not a
 * change, and re-sorting here would give the same list two orders.
 */
export function normalizeFederatedPending(value: unknown): FederatedAsk[] | undefined {
  const raw = record(value).asks;
  if (!Array.isArray(raw) || raw.length > 200) return undefined;
  const seen = new Set<string>();
  const items: FederatedAsk[] = [];
  for (const entry of raw) {
    const item = record(entry);
    if (!validPeer(item.peer) || !validId(item.ask) || !validSession(item.session)) return undefined;
    const key = `${item.peer}\u0000${item.ask}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    items.push({ peer: item.peer, ask: item.ask, session: item.session });
  }
  return items;
}

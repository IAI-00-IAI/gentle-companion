// When a newly activated service worker should reload the page (feature service-worker-refresh).
//
// The defect this fixes is not in the worker: it is that the page never asks. `+layout.svelte`
// registers `/service-worker.js` and stops there, so:
//
//   - the browser decides on its own when to look for a new worker (navigations, or roughly a day),
//     which is why a deployed fix can stay invisible for hours;
//   - when a new worker does activate, a page that is already loaded keeps running the chunks it
//     fetched from the previous build, and the next navigation mixes them.
//
// `skipWaiting` and `clients.claim` are already in the worker, so activation is immediate. What is
// missing is the client's side of that handshake, and it has exactly two rules -- both of which
// break something visible when they are wrong:
//
//   1. Reload on `controllerchange` only when a controller ALREADY existed. On a first visit the
//      worker claims the page and fires the same event; reloading there would reload every first
//      load, forever.
//   2. Reload at most once. `controllerchange` can fire again if the worker is replaced while the
//      reload is in flight, and a second reload turns a stale page into a reload loop.
//
// Both rules are decisions, not side effects, so they live here and are tested.

/** The browser state this decision needs, so it can be exercised without a DOM. */
export interface ControllerChangeInput {
  /** Whether a worker controlled this page BEFORE the change was observed. */
  hadController: boolean;
  /** Whether this page has already reloaded once for a worker change. */
  alreadyReloaded: boolean;
}

/**
 * Whether to reload now.
 *
 * `false` in the two cases above, and the reason is the visible failure each one causes:
 * a first visit that reloads, and a page that never stops reloading.
 */
export function shouldReloadForWorker(input: ControllerChangeInput): boolean {
  return input.hadController && !input.alreadyReloaded;
}

/**
 * Whether a periodic update check is worth asking for.
 *
 * The browser checks on navigation; a page left open on a phone does not navigate. Asking every
 * few minutes is what turns "the fix is deployed" into "the fix is on screen" without a manual
 * reload. Too often is a request per client against a static file the daemon already serves from
 * memory, so the interval is deliberately coarse.
 */
export const UPDATE_CHECK_INTERVAL_MS = 5 * 60_000;

/** Whether enough time has passed since the last check to ask again. */
export function shouldCheckForUpdate(lastCheckMs: number, nowMs: number): boolean {
  if (!Number.isFinite(lastCheckMs)) return true;
  return nowMs - lastCheckMs >= UPDATE_CHECK_INTERVAL_MS;
}

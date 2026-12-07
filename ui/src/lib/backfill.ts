/**
 * The backwards backfill: how many older pages one gesture may fetch, and when to stop.
 *
 * Today the feed asks for one page per gesture. That is not what this file changes -- it makes
 * the decision testable without a DOM, which is the part that has no harness in this repo.
 *
 * Three stops, and they are different:
 *
 * - `hasMore` says whether there is anything left to ask for. It is the backend's answer, not
 *   ours: when it is false, asking again is a request that cannot produce data.
 * - the page cap limits how much ONE gesture may fetch. Without it, a chain runs to the end of
 *   the history and each page is a read: the cost is the disk, not the memory.
 * - cancellation stops a chain already running. With pages served from the transcript file a
 *   fetch is slower than a memory read, so a reader who has scrolled back down is waiting on
 *   reads nobody will look at.
 *
 * The cancellation check is called BEFORE and AFTER every page, not only at the start: a page
 * that is already in flight cannot be unsent, and the point is not to start the next one.
 */
export interface BackfillOptions {
  /** Ask the backend whether anything older exists. Re-read every iteration: it can change. */
  hasMore: () => boolean;
  /** Fetch one page. Resolves false when the fetch produced nothing. */
  loadOne: () => Promise<boolean>;
  /** True when the reader has left the top of the feed and the chain should stop. */
  cancelled: () => boolean;
  /**
   * Pages one gesture may fetch. Defaults to 1.
   *
   * Not 3: the feed keeps a 300-entry window, so three pages bring 150 and discard 150 at the far
   * end, and the scroll moves by tens of thousands of pixels in one step. One page of 50 slides;
   * three jump. Raise this only with a measurement of how the scroll behaves, not because it feels
   * smoother to fetch more.
   */
  maxPages?: number;
}

/**
 * Fetch older pages until one of the three stops holds. Returns how many pages were fetched.
 *
 * A chain that stops because it was cancelled is not a failure and not an empty answer: the
 * caller can start another gesture. Returning the count rather than a boolean keeps the two
 * apart -- `0` with `hasMore()` true and no cancellation means the first load produced nothing,
 * which is an error worth showing; `0` because the reader left is nothing to report.
 */
export async function backfill({ hasMore, loadOne, cancelled, maxPages = 1 }: BackfillOptions): Promise<number> {
  let fetched = 0;
  // Before the first page: a reader who is already back down should not cause a read.
  if (cancelled()) return 0;
  while (fetched < maxPages && hasMore()) {
    const produced = await loadOne();
    if (!produced) break;
    fetched += 1;
    // After the page: the reader may have turned around while it was in flight.
    if (cancelled()) break;
  }
  return fetched;
}

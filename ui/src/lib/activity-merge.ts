/**
 * A refetch may add to what is rendered; it may never take it away.
 *
 * The daemon keeps a session's activity in memory, so a restarted daemon answers
 * with an empty log. Replacing the rendered feed with that answer blanks a
 * session somebody is reading, and it reports the daemon's forgetting as if it
 * were a fact about the conversation. Merging keeps the reader where they were
 * while the daemon's replay refills whatever it can.
 *
 * Entries present on both sides keep the rendered copy: it is what the reader is
 * looking at, and an id is not a version. Entries with no usable id are kept
 * rather than dropped, because "cannot key it" is not "duplicate".
 */
export function mergeActivityById<T extends { id: unknown }>(
  rendered: T[],
  fresh: T[],
  keep?: number,
  /** Which end gives way when the window is full: the newest, or the oldest. */
  drop: 'newest' | 'oldest' = 'newest',
): T[] {
  const merged: T[] = [];
  const seen = new Set<number>();
  for (const entry of rendered) {
    merged.push(entry);
    if (typeof entry.id === 'number') seen.add(entry.id);
  }
  for (const entry of fresh) {
    if (typeof entry.id === 'number') {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
    }
    merged.push(entry);
  }
  // The cap lives here, not in the caller, because every path that adds entries goes through this
  // function: the live reducer, a refetch, and the backwards pager. Putting it in one caller is how
  // the pager grew to 3,267 entries while the ceiling was documented at 300.
  //
  // Which end gives way depends on WHY the window is full. New live entries arrive at the bottom
  // while the reader follows, so the oldest are irrelevant: drop those. Older pages arrive at the
  // top while the reader walks back, so the newest are the ones behind them: drop those, or the
  // page just fetched would be thrown away before it could be read.
  if (typeof keep !== 'number' || merged.length <= keep) return merged;
  // `drop: 'oldest'` discards the entries at the top, so what survives is the tail.
  return drop === 'oldest' ? merged.slice(-keep) : merged.slice(0, keep);
}

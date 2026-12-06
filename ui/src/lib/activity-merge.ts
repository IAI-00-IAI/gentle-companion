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
export function mergeActivityById<T extends { id: unknown }>(rendered: T[], fresh: T[]): T[] {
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
  return merged;
}

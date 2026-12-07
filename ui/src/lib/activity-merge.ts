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
 * looking at, and an id is not a version. Entries that cannot be keyed are kept
 * rather than dropped, because "cannot key it" is not "duplicate".
 *
 * `id` alone was not enough, and that is what put the same blocks on screen twice. `id` is a
 * client counter (`activity.ts` `nextId++`), not the daemon's `seq`: every replay of the same
 * record -- a refetch of the store window, a page of the archive the reader already has -- hands
 * out fresh ids, so a dedupe keyed on `id` could never fire for the case it exists for. The
 * reader's report, "look at the date and time to tell them apart", is the fingerprint of exactly
 * this: two entries, different ids, same text and same `at`.
 *
 * So identity is the record's content, not its id: every field except `id` and `status`. `status`
 * is excluded because it is progress on the same record (`running` becomes `ok`), and treating
 * that as a different record would render a tool call twice while it finished. Two records that
 * share a timestamp stay two records, because the text is part of the key -- keying on time alone
 * would collapse a burst of entries emitted in the same millisecond, trading a visible duplicate
 * for an invisible loss.
 */
function contentKey(entry: Record<string, unknown>): string | null {
  // No `at` means this entry cannot be told apart from another copy by content either: a record
  // with no time and no id is not something to guess about.
  if (typeof entry.at !== 'number') return null;
  const parts: string[] = [];
  for (const field of Object.keys(entry).sort()) {
    if (field === 'id' || field === 'status') continue;
    const value = entry[field];
    // Only primitives take part: a nested object is not identity, and serialising one would make
    // the key expensive for no gain.
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(field + '=' + String(value));
    }
  }
  return parts.join('\u0000');
}
export function mergeActivityById<T extends { id: unknown }>(
  rendered: T[],
  fresh: T[],
  keep?: number,
  /** Which end gives way when the window is full: the newest, or the oldest. */
  drop: 'newest' | 'oldest' = 'newest',
): T[] {
  const merged: T[] = [];
  const seenIds = new Set<number>();
  const seenContent = new Set<string>();
  const remember = (item: T) => {
    const record = item as unknown as Record<string, unknown>;
    if (typeof item.id === 'number') seenIds.add(item.id);
    const key = contentKey(record);
    if (key !== null) seenContent.add(key);
  };
  const alreadyKnown = (item: T) => {
    if (typeof item.id === 'number' && seenIds.has(item.id)) return true;
    const key = contentKey(item as unknown as Record<string, unknown>);
    return key !== null && seenContent.has(key);
  };
  for (const entry of rendered) {
    merged.push(entry);
    remember(entry);
  }
  for (const entry of fresh) {
    if (alreadyKnown(entry)) continue;
    merged.push(entry);
    remember(entry);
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

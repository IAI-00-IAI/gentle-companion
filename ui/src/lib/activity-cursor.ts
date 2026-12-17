/**
 * The cursor rule for walking the activity feed backwards.
 *
 * The daemon answers older pages from two sources: its in-memory store (by `seq`, pages carry
 * `first_seq`) and the transcript archive (by byte offset, pages carry `next_before_offset` but no
 * `first_seq`). A store page also reports `next_before_offset`, the byte where the store's window
 * begins — the archive frontier.
 *
 * The walk must consume the store first and only then jump to the archive. Jumping straight to the
 * byte cursor the first page hands back skips every entry the store holds between that page and
 * the frontier: neither source then answers them. Measured on 17 dic: a session with ~14.000 stored
 * entries lost everything between its newest 50 and the frontier (~2,5 h of feed).
 *
 * `first_seq` is the source marker: present only on store pages (the archive has no `seq`).
 */

export type ActivityCursor = { byte: number | null; seq: number | null; older: boolean };

export type ActivityPageMeta = {
  hasMore?: boolean;
  next_before_offset?: number | null;
  oldestSeq?: number | null;
  first_seq?: number | null;
};

/** Which page to ask for next: the store by `seq` while it has more, then the archive by byte. */
export function activityCursorParam(state: { byte: number | null; seq: number | null }): string {
  if (state.seq !== null && state.seq > 1) return 'before=' + state.seq;
  if (state.byte !== null && state.byte > 0) return 'before_offset=' + state.byte;
  return '';
}

/** What to remember after a page: which source answered, and whether the walk goes on. */
export function adoptActivityCursor(
  held: { byte: number | null },
  page: ActivityPageMeta,
): ActivityCursor {
  const next = typeof page.next_before_offset === 'number' ? page.next_before_offset : null;
  // The lower byte wins: a refetch that answers the newer page again must not raise a cursor the
  // reader has already walked past, or the next gesture re-reads pages that are on screen.
  const byte = next !== null && next > 0 ? (held.byte === null ? next : Math.min(held.byte, next)) : held.byte;
  const fromStore = typeof page.first_seq === 'number';
  if (fromStore) {
    const oldest = page.oldestSeq;
    const seq = typeof oldest === 'number' && oldest > 1 ? oldest : null;
    // The archive can still hold history behind the store's window even when the store's own
    // `hasMore` is false: the byte cursor is the second reason to keep walking.
    const older = (page.hasMore === true && seq !== null) || (byte !== null && byte > 0);
    return { byte, seq, older };
  }
  // The archive answered: there is no `seq` to continue with, only the byte where its page begins.
  const older = byte !== null && byte > 0 && page.hasMore === true;
  return { byte, seq: null, older };
}

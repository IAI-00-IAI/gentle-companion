// What a federated feed can actually show (feature federated-feed).
//
// The server projects the feed with a WHITELIST before it leaves the other machine: `tool.start`
// arrives with `toolName` only, `tool.end` with `toolName` and `isError`. No `input`, no `args`, no
// `result`, no `cwd`, no paths.
//
// So this is not the local reducer with holes in it. Reusing `replayActivity` would produce tool
// entries whose body is the empty string, and an empty body under a tool name reads as "it ran and
// returned nothing" -- which is a claim, and a false one. The difference between "there is nothing
// to show" and "it showed nothing" is the whole point of this file.
//
// What it says instead: which tool ran, whether it failed, and what Pi and the person said. Qué
// pasó, no dónde y con qué.

/** One line of a federated feed, already reduced. */
export interface FederatedFeedLine {
  /** Stable key: the seq the other daemon assigned, which is unique per session. */
  seq: number;
  /** Epoch millis as the peer reported them, or `null` when it gave none. */
  at: number | null;
  kind: 'user' | 'assistant' | 'thinking' | 'tool' | 'error' | 'other';
  /** Who spoke, or which tool ran. Never a path. */
  title: string;
  /** The text, or empty for a tool call: a tool has no body here and must not look like it has one. */
  body: string;
  /** Only meaningful for `kind === 'tool'`. */
  failed?: boolean;
  /** Raw event name, for an event this build does not know. */
  event?: string;
}

/** What the proxy returns, with the fields this console reads. */
export interface FederatedFeedPage {
  session: string;
  /** Cursor for the next forward page. `null` when there is nothing to page yet. */
  lastSeq: number | null;
  messages: unknown[];
}

/**
 * Reduce one page of a federated feed.
 *
 * Order is the peer's order: `seq` ascending, which is how the daemon sends it. Nothing is sorted
 * here, because sorting would hide a peer that sent them wrong.
 */
export function reduceFederatedPage(page: FederatedFeedPage | null): FederatedFeedLine[] {
  if (page === null || !Array.isArray(page.messages)) return [];
  const lines: FederatedFeedLine[] = [];
  for (const raw of page.messages) {
    if (typeof raw !== 'object' || raw === null) continue;
    const message = raw as Record<string, unknown>;
    const seq = typeof message.seq === 'number' ? message.seq : null;
    if (seq === null) continue; // without a seq it cannot be keyed or ordered
    const at = typeof message.at === 'number' ? message.at : null;
    const event = typeof message.event === 'string' ? message.event : '';
    const payload = (typeof message.payload === 'object' && message.payload !== null
      ? message.payload
      : {}) as Record<string, unknown>;

    const line = reduceOne(seq, at, event, payload);
    if (line !== null) lines.push(line);
  }
  return lines;
}

function reduceOne(seq: number, at: number | null, event: string, payload: Record<string, unknown>): FederatedFeedLine | null {
  switch (event) {
    case 'user.message':
      return {
        seq,
        at,
        kind: 'user',
        title: text(payload.title) ?? 'You',
        body: text(payload.text) ?? ''
      };
    case 'assistant.delta':
      // The projection sends deltas; consecutive ones are joined by `mergeFederatedDeltas`.
      return {
        seq,
        at,
        kind: payload.kind === 'thinking' ? 'thinking' : 'assistant',
        title: payload.kind === 'thinking' ? 'Thinking' : 'Pi',
        body: text(payload.delta) ?? ''
      };
    case 'tool.start':
      // `toolName` and nothing else. An empty body says "no result is available here", and the
      // screen says that once, not per row.
      return {
        seq,
        at,
        kind: 'tool',
        title: text(payload.toolName) ?? 'tool',
        body: '',
        failed: false
      };
    case 'tool.end':
      return {
        seq,
        at,
        kind: 'tool',
        title: text(payload.toolName) ?? 'tool',
        body: '',
        failed: payload.isError === true
      };
    case 'provider.error':
      return {
        seq,
        at,
        kind: 'error',
        title: text(payload.title) ?? 'Provider error',
        body: text(payload.message) ?? ''
      };
    case 'session.start':
    case 'session.shutdown':
    case 'agent.start':
    case 'agent.end':
    case 'agent.settled':
      return { seq, at, kind: 'other', title: event, body: '', event };
    default:
      // An event this build does not know is shown raw rather than dropped: a newer daemon may
      // send one, and silently hiding it would make the feed claim nothing happened.
      return event === '' ? null : { seq, at, kind: 'other', title: event, body: '', event };
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Join consecutive deltas of the same speaker into one line.
 *
 * The peer sends one message per delta, and a page of 50 is mostly deltas. Rendering them apart
 * would make one sentence look like forty. Only adjacent lines of the same kind and title merge --
 * merging across an interruption would hide that the interruption happened.
 */
export function mergeFederatedDeltas(lines: FederatedFeedLine[]): FederatedFeedLine[] {
  const merged: FederatedFeedLine[] = [];
  for (const line of lines) {
    const last = merged[merged.length - 1];
    const joinable =
      last !== undefined &&
      (line.kind === 'assistant' || line.kind === 'thinking') &&
      last.kind === line.kind &&
      last.title === line.title;
    if (joinable) {
      merged[merged.length - 1] = {
        ...last,
        // The earliest `at` is kept: the line began there, and that is when it started.
        at: last.at ?? line.at,
        body: last.body + line.body
      };
      continue;
    }
    merged.push(line);
  }
  return merged;
}

/**
 * Whether the page was empty because the session is quiet or because nothing was returned.
 *
 * Both look like an empty list on screen and mean different things, so the screen asks this
 * instead of deciding by length alone.
 */
export function emptyFeedReason(page: FederatedFeedPage | null): 'not-loaded' | 'quiet' | 'unreadable' {
  if (page === null) return 'not-loaded';
  if (!Array.isArray(page.messages)) return 'unreadable';
  return 'quiet';
}

/**
 * Join an older page onto what is already rendered, without duplicating a line.
 *
 * The route takes the same cursors as an own session's activity (`before`, `since`,
 * `before_offset`, `limit`), so paging is a client decision and no new cursor is invented here.
 *
 * Two rules, and each has a visible failure:
 *
 *  - dedupe by `seq`, because a page boundary can hand back the record the previous page ended on;
 *  - order by `seq`, because an older page is older. Inside one page the peer's order is kept as it
 *    arrives (see `reduceFederatedPage`); across pages, `seq` is what says which came first, and it
 *    is the daemon's own counter.
 */
export function mergeFederatedPages(older: FederatedFeedLine[], current: FederatedFeedLine[]): FederatedFeedLine[] {
  const bySeq = new Map<number, FederatedFeedLine>();
  for (const line of older) bySeq.set(line.seq, line);
  // The rendered copy wins on a shared seq: it is what the reader is looking at.
  for (const line of current) bySeq.set(line.seq, line);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** The cursor for the page before these lines, or `null` when there is nothing older to ask for. */
export function olderCursor(lines: FederatedFeedLine[]): number | null {
  if (lines.length === 0) return null;
  const first = lines[0].seq;
  // `before=1` would answer nothing, and asking again is a request that cannot produce data.
  return first > 1 ? first : null;
}

/**
 * Rooms (`rooms-v1`) on the console: what the daemon's room endpoints answer and what the page
 * derives from it.
 *
 * Contract (agreed with CODY, backed by gentle-intercom's `docs/rooms-cli-contract.md`):
 *   GET  /api/rooms?operator=<name>                       -> { rooms: [{ room, members, lastSeq }] }
 *   GET  /api/rooms/{room}/entries?since&limit&operator   -> { room, entries, nextSeq }
 *   WS   { type: "rooms.update" }                         -> signal only, no content
 *   /api/context -> intercom: { available, operators, defaultOperator }
 *   errors: { outcome, code?, message, reason? } with the CLI `error` verbatim
 *
 * The broker owns the truth (ACL, seq, pagination); this module only normalises shapes, builds
 * the request windows and maps outcomes to catalogue keys. Pure, so all of it is called in tests.
 */
import { ApiError } from './workspace-connection.ts';

export type RoomEntryKind = 'message' | 'proposal' | 'decision';

export type RoomInfo = {
  room: string;
  members: number;
  lastSeq: number;
};

export type RoomEntry = {
  seq: number;
  id: string;
  room: string;
  kind: RoomEntryKind;
  from: { id: string; name?: string };
  ts: number;
  text: string;
  replyTo?: string;
  topic?: string;
  basis?: string[];
  supersedes?: string;
  origin?: { room: string; id: string; chain: string[] };
  /** Where the entry was written from: the device the daemon stamped (the broker persists it). */
  via?: { device?: string; label?: string };
  /** Inline attachments (text files / snippets); local rooms only. */
  attachments?: RoomAttachment[];
};

/** An attachment in a room entry: the broker's `Attachment`, content inline (text only). */
export type RoomAttachmentType = 'file' | 'snippet' | 'context';
export type RoomAttachment = { type: RoomAttachmentType; name: string; content: string; language?: string; sha256?: string };
export const ROOM_ATTACHMENT_TYPES = ['file', 'snippet', 'context'] as const;
export const ROOM_MAX_ATTACHMENTS = 5;
/** Each attachment's content is text and at most 64 KB (UTF-8 bytes), like the daemon's limit. */
export const ROOM_ATTACHMENT_MAX_BYTES = 64 * 1024;
export const ROOM_ATTACHMENTS_TOTAL_MAX_BYTES = 200 * 1024;
export const ROOM_ATTACHMENT_NAME_MAX = 200;

export function isRoomAttachmentType(value: unknown): value is RoomAttachmentType {
  return typeof value === 'string' && (ROOM_ATTACHMENT_TYPES as readonly string[]).includes(value);
}

/** UTF-8 byte length of a string (what the daemon's size caps count). */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** One attachment from the wire, normalised; malformed rows dropped. */
export function roomAttachmentFrom(raw: unknown): RoomAttachment | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!isRoomAttachmentType(item.type) || !name || name.length > ROOM_ATTACHMENT_NAME_MAX || typeof item.content !== 'string') return null;
  const attachment: RoomAttachment = { type: item.type, name, content: item.content };
  if (typeof item.language === 'string' && item.language.trim()) attachment.language = item.language.trim();
  if (typeof item.sha256 === 'string' && item.sha256.trim()) attachment.sha256 = item.sha256.trim();
  return attachment;
}

/** Total UTF-8 bytes of a set of attachments. */
export function attachmentsBytes(attachments: RoomAttachment[]): number {
  return attachments.reduce((total, attachment) => total + utf8Bytes(attachment.content), 0);
}

/** The attachment list limits checked before asking: count, name, each size, total size. */
export function roomAttachmentsRefusal(attachments: RoomAttachment[]): string[] {
  const errors: string[] = [];
  if (!attachments.length) return errors;
  if (attachments.length > ROOM_MAX_ATTACHMENTS) errors.push('rooms.composer.error.attachments_max');
  let total = 0;
  for (const attachment of attachments) {
    if (!attachment.name || attachment.name.length > ROOM_ATTACHMENT_NAME_MAX) errors.push('rooms.composer.error.attachment_name');
    const bytes = utf8Bytes(attachment.content);
    total += bytes;
    if (bytes > ROOM_ATTACHMENT_MAX_BYTES) errors.push('rooms.composer.error.attachment_too_large');
  }
  if (total > ROOM_ATTACHMENTS_TOTAL_MAX_BYTES) errors.push('rooms.composer.error.attachments_total');
  return [...new Set(errors)];
}

/** What `/api/context` says about intercom: whether it answers and which named operators exist. */
export type IntercomContext = {
  available: boolean;
  operators: string[];
  defaultOperator: string;
  /** Optional gateway status (F5); null / empty when the daemon does not report it yet. */
  gatewayActive: boolean | null;
  gatewayError: string;
  gatewayAppliedBy: string;
};

/** The operator name is also its CLI session id: one token, `[A-Za-z0-9._-]`, 1..64. */
export function isValidOperator(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(name);
}

/** The operator list as the daemon stores it: valid names, trimmed, duplicates dropped. */
export function normalizeOperators(raw: unknown): string[] {
  const source = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const operators: string[] = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!isValidOperator(name) || seen.has(name)) continue;
    seen.add(name);
    operators.push(name);
  }
  return operators;
}

export type OperatorListResult = { ok: true; operators: string[] } | { ok: false; error: string };

/** Add one operator: 1-64 of `[A-Za-z0-9._-]`, no duplicates (case-sensitive, like the daemon). */
export function addOperator(operators: string[], name: string): OperatorListResult {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!isValidOperator(clean)) return { ok: false, error: 'settings.rooms.operators.invalid' };
  if (operators.includes(clean)) return { ok: false, error: 'settings.rooms.operators.duplicate' };
  return { ok: true, operators: [...operators, clean] };
}

/** Remove one operator; the list is never left empty (the daemon refuses that). */
export function removeOperator(operators: string[], name: string): OperatorListResult {
  const next = operators.filter((operator) => operator !== name);
  if (next.length === operators.length) return { ok: true, operators: [...operators] };
  if (next.length === 0) return { ok: false, error: 'settings.rooms.operators.last' };
  return { ok: true, operators: next };
}

/** The default operator must be one of the list; otherwise the first one. */
export function pickDefaultOperator(operators: string[], active: string): string {
  const clean = typeof active === 'string' ? active.trim() : '';
  return operators.includes(clean) ? clean : (operators[0] ?? '');
}

const NO_INTERCOM: IntercomContext = { available: false, operators: [], defaultOperator: '', gatewayActive: null, gatewayError: '', gatewayAppliedBy: '' };

/**
 * Normalise `context.intercom`. An older daemon has no field at all and must read as "intercom
 * unavailable", never as an empty but available console.
 */
export function intercomContext(raw: unknown): IntercomContext {
  if (!raw || typeof raw !== 'object') return NO_INTERCOM;
  const source = raw as {
    available?: unknown; operators?: unknown; defaultOperator?: unknown;
    gatewayActive?: unknown; gatewayError?: unknown; gatewayAppliedBy?: unknown;
  };
  const operators = Array.isArray(source.operators)
    ? [...new Set(source.operators.filter(isValidOperator))]
    : [];
  const fallback = operators[0] ?? '';
  const chosen = isValidOperator(source.defaultOperator) && operators.includes(source.defaultOperator)
    ? source.defaultOperator
    : fallback;
  return {
    available: source.available === true && operators.length > 0,
    operators,
    defaultOperator: chosen,
    gatewayActive: typeof source.gatewayActive === 'boolean' ? source.gatewayActive : null,
    gatewayError: typeof source.gatewayError === 'string' ? source.gatewayError : '',
    gatewayAppliedBy: typeof source.gatewayAppliedBy === 'string' ? source.gatewayAppliedBy : ''
  };
}

/**
 * Which operator signs this console's requests. A stored choice survives while it is still one
 * of the configured operators; otherwise the daemon's default wins (an operator removed from
 * the list must not keep signing as a name the daemon will refuse with `operator_not_configured`).
 */
export function pickOperator(stored: string | null | undefined, context: IntercomContext): string {
  if (isValidOperator(stored) && context.operators.includes(stored)) return stored;
  if (isValidOperator(context.defaultOperator) && context.operators.includes(context.defaultOperator)) {
    return context.defaultOperator;
  }
  return context.operators[0] ?? '';
}

function operatorQuery(operator: string): string {
  const clean = operator.trim();
  return clean ? '?operator=' + encodeURIComponent(clean) : '';
}

/** Append `host=` to a path that may already carry a query (`?` or none). */
function withHost(path: string, host?: string): string {
  const clean = (host ?? '').trim();
  if (!clean) return path;
  return path + (path.includes('?') ? '&' : '?') + 'host=' + encodeURIComponent(clean);
}

export function hostQuery(host?: string): string {
  const clean = (host ?? '').trim();
  return clean ? '&host=' + encodeURIComponent(clean) : '';
}

/** The room list including the federated groups (`GET /api/rooms?include=federated`). */
export function roomsFederatedListPath(operator: string): string {
  const clean = operator.trim();
  const params = new URLSearchParams();
  if (clean) params.set('operator', clean);
  params.set('include', 'federated');
  return '/api/rooms?' + params.toString();
}

export function roomsPath(operator: string): string {
  return '/api/rooms' + operatorQuery(operator);
}

export function roomEntriesPath(
  room: string,
  options: { since?: number; limit?: number; operator?: string; host?: string } = {}
): string {
  const params: string[] = [];
  const since = options.since ?? 0;
  params.push('since=' + Math.max(0, Math.trunc(since)));
  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.push('limit=' + Math.min(200, Math.max(1, Math.trunc(options.limit))));
  }
  const operator = (options.operator ?? '').trim();
  if (operator) params.push('operator=' + encodeURIComponent(operator));
  const host = (options.host ?? '').trim();
  if (host) params.push('host=' + encodeURIComponent(host));
  return '/api/rooms/' + encodeURIComponent(room) + '/entries?' + params.join('&');
}

export const ROOMS_PAGE_SIZE = 50;

/** The newest window of a room: the last `limit` entries of `lastSeq`. */
export function tailWindow(lastSeq: number, limit: number = ROOMS_PAGE_SIZE): { since: number; limit: number } {
  const total = Math.max(0, Math.trunc(lastSeq));
  return { since: Math.max(0, total - limit), limit };
}

/** The window just before `oldestSeq` (`seq > since`, so `since` is the one before the first wanted). */
export function olderWindow(oldestSeq: number, limit: number = ROOMS_PAGE_SIZE): { since: number; limit: number } {
  const first = Math.max(1, Math.trunc(oldestSeq));
  return { since: Math.max(0, first - 1 - limit), limit };
}

/** Entries in ascending `seq`, duplicated seqs kept once (older page first, then newer). */
export function mergeEntries(older: RoomEntry[], newer: RoomEntry[]): RoomEntry[] {
  const bySeq = new Map<number, RoomEntry>();
  for (const entry of older) bySeq.set(entry.seq, entry);
  for (const entry of newer) bySeq.set(entry.seq, entry);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

/** Whether anything precedes the first loaded entry. */
export function hasOlderEntries(entries: RoomEntry[]): boolean {
  return entries.length > 0 && entries[0].seq > 1;
}

function asKind(value: unknown): RoomEntryKind | null {
  return value === 'message' || value === 'proposal' || value === 'decision' ? value : null;
}

function asEntry(raw: unknown): RoomEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const kind = asKind(source.kind);
  const from = source.from && typeof source.from === 'object' ? (source.from as Record<string, unknown>) : null;
  if (!kind || typeof source.seq !== 'number' || typeof source.id !== 'string' || typeof source.text !== 'string') return null;
  if (!from || typeof from.id !== 'string') return null;
  const entry: RoomEntry = {
    seq: source.seq,
    id: source.id,
    room: typeof source.room === 'string' ? source.room : '',
    kind,
    from: typeof from.name === 'string' && from.name.trim() ? { id: from.id, name: from.name } : { id: from.id },
    ts: typeof source.ts === 'number' ? source.ts : 0,
    text: source.text
  };
  if (typeof source.replyTo === 'string' && source.replyTo) entry.replyTo = source.replyTo;
  if (typeof source.topic === 'string' && source.topic) entry.topic = source.topic;
  if (Array.isArray(source.basis) && source.basis.every((item) => typeof item === 'string')) {
    entry.basis = [...(source.basis as string[])];
  }
  if (typeof source.supersedes === 'string' && source.supersedes) entry.supersedes = source.supersedes;
  if (Array.isArray(source.attachments)) {
    const attachments = source.attachments.map(roomAttachmentFrom).filter((item): item is RoomAttachment => item !== null);
    if (attachments.length) entry.attachments = attachments;
  }
  if (source.via && typeof source.via === 'object') {
    const via = source.via as Record<string, unknown>;
    const device = typeof via.device === 'string' ? via.device.trim() : '';
    const label = typeof via.label === 'string' ? via.label.trim() : '';
    if (device || label) {
      entry.via = { ...(device ? { device } : {}), ...(label ? { label } : {}) };
    }
  }
  if (source.origin && typeof source.origin === 'object') {
    const origin = source.origin as Record<string, unknown>;
    if (typeof origin.room === 'string' && typeof origin.id === 'string') {
      const chain = Array.isArray(origin.chain) ? origin.chain.filter((item): item is string => typeof item === 'string') : [];
      entry.origin = { room: origin.room, id: origin.id, chain };
    }
  }
  return entry;
}

/** One entry from an answer (the `entry` a 201 carries); null when the shape is not an entry. */
export function roomEntryFrom(raw: unknown): RoomEntry | null {
  return asEntry(raw);
}

/** The room list the daemon answered; malformed rows are dropped instead of crashing the page. */
export function roomListFrom(answer: unknown): RoomInfo[] {
  if (!answer || typeof answer !== 'object') return [];
  const rooms = (answer as { rooms?: unknown }).rooms;
  if (!Array.isArray(rooms)) return [];
  const result: RoomInfo[] = [];
  for (const raw of rooms) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.room !== 'string' || !item.room) continue;
    result.push({
      room: item.room,
      members: typeof item.members === 'number' ? item.members : 0,
      lastSeq: typeof item.lastSeq === 'number' ? item.lastSeq : 0
    });
  }
  return result;
}

/**
 * One entries page: ascending entries, the room's last assigned seq (`nextSeq`) and whether the
 * read came from the local cache of an offline federated room (`cached`).
 */
export function roomEntriesFrom(answer: unknown): { entries: RoomEntry[]; nextSeq: number; cached: boolean } {
  if (!answer || typeof answer !== 'object') return { entries: [], nextSeq: 0, cached: false };
  const source = answer as { entries?: unknown; nextSeq?: unknown; cached?: unknown };
  const entries = Array.isArray(source.entries)
    ? source.entries.map(asEntry).filter((entry): entry is RoomEntry => entry !== null)
    : [];
  entries.sort((left, right) => left.seq - right.seq);
  const nextSeq = typeof source.nextSeq === 'number' ? source.nextSeq : entries.at(-1)?.seq ?? 0;
  return { entries, nextSeq, cached: source.cached === true };
}

export type FederatedRoom = { room: string; host: string; level?: string; lastSeq?: number; members?: number; federated: true };
export type FederatedGroup =
  | { host: string; ok: true; rooms: FederatedRoom[] }
  | { host: string; ok: false; code: string; error: string; rooms: FederatedRoom[] };

/** The room list answer with federated groups: local rooms and each gateway's rooms or failure. */
export function roomsPageFrom(answer: unknown): { rooms: RoomInfo[]; federated: FederatedGroup[] } {
  const rooms = roomListFrom(answer);
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  const federated: FederatedGroup[] = [];
  if (Array.isArray(source.federated)) {
    for (const raw of source.federated) {
      if (!raw || typeof raw !== 'object') continue;
      const group = raw as Record<string, unknown>;
      if (typeof group.host !== 'string' || !group.host.trim()) continue;
      const host = group.host.trim();
      if (group.ok === true && Array.isArray(group.rooms)) {
        const list: FederatedRoom[] = [];
        for (const rawRoom of group.rooms) {
          if (!rawRoom || typeof rawRoom !== 'object') continue;
          const item = rawRoom as Record<string, unknown>;
          if (typeof item.room !== 'string' || !item.room.trim()) continue;
          const entry: FederatedRoom = { room: item.room.trim(), host: typeof item.host === 'string' && item.host.trim() ? item.host.trim() : host, federated: true };
          if (typeof item.level === 'string' && item.level.trim()) entry.level = item.level.trim();
          if (typeof item.lastSeq === 'number') entry.lastSeq = item.lastSeq;
          if (typeof item.members === 'number') entry.members = item.members;
          list.push(entry);
        }
        federated.push({ host, ok: true, rooms: list });
      } else {
        federated.push({
          host,
          ok: false,
          code: typeof group.code === 'string' ? group.code : '',
          error: typeof group.error === 'string' ? group.error : '',
          rooms: []
        });
      }
    }
  }
  return { rooms, federated };
}

/** How a reader knows the room: `#name`. */
export function roomTitle(room: string): string {
  return '#' + room.replace(/^#+/, '');
}

/** Who wrote an entry: the name the daemon knows, or the raw id when there is none. */
export function entryAuthor(entry: RoomEntry): string {
  return entry.from.name?.trim() || entry.from.id;
}

const KIND_KEYS: Record<RoomEntryKind, string> = {
  message: 'rooms.kind.message',
  proposal: 'rooms.kind.proposal',
  decision: 'rooms.kind.decision'
};

export function entryKindKey(kind: RoomEntryKind): string {
  return KIND_KEYS[kind];
}

/** `#seq` of a referenced entry when it is loaded; otherwise the short id, so the link still names it. */
export function entryReferenceLabel(id: string, seqById: Map<string, number>): string {
  const seq = seqById.get(id);
  return seq === undefined ? '…' : '#' + seq;
}

/** Ids of decisions a loaded entry supersedes (for the struck-through marker). */
export function supersededIds(entries: RoomEntry[]): Set<string> {
  const result = new Set<string>();
  for (const entry of entries) if (entry.supersedes) result.add(entry.supersedes);
  return result;
}

/** Decisions among `entries` whose id was not in `known` (what the toast announces). */
export function newDecisions(known: Set<string>, entries: RoomEntry[]): RoomEntry[] {
  return entries.filter((entry) => entry.kind === 'decision' && !known.has(entry.id));
}

/** The cursor key: cursors belong to an operator, because another operator has another ACL. */
export const ROOMS_CURSOR_PREFIX = 'gentle-companion-rooms-cursors:';
export const ROOMS_OPERATOR_KEY = 'gentle-companion-rooms-operator';
/** Whether the rooms panel is expanded: only an explicit 'closed' folds it. */
export const ROOMS_PANEL_KEY = 'gentle-companion-rooms-panel';

export function parsePanelOpen(raw: string | null | undefined): boolean {
  return raw !== 'closed';
}

export function cursorsKey(operator: string): string {
  return ROOMS_CURSOR_PREFIX + operator;
}

export function parseCursors(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [room, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[room] = Math.trunc(value);
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Seed cursors for rooms never seen before at their `lastSeq`: history is not unread. A new room
 * that appears with entries counted from 1 is seeded at its lastSeq too — its old entries are
 * history by the time the console first sees it.
 */
export function seedCursors(cursors: Record<string, number>, rooms: RoomInfo[]): Record<string, number> {
  const result: Record<string, number> = { ...cursors };
  for (const room of rooms) if (!(room.room in result)) result[room.room] = room.lastSeq;
  return result;
}

export function roomUnread(room: RoomInfo, cursor: number | undefined): number {
  if (cursor === undefined) return 0;
  return Math.max(0, room.lastSeq - cursor);
}

export function totalUnread(rooms: RoomInfo[], cursors: Record<string, number>): number {
  return rooms.reduce((total, room) => total + roomUnread(room, cursors[room.room]), 0);
}

export function moveCursor(cursors: Record<string, number>, room: string, seq: number): Record<string, number> {
  const value = Math.max(0, Math.trunc(seq));
  if ((cursors[room] ?? 0) >= value) return cursors;
  return { ...cursors, [room]: value };
}

/** What the page draws for a refusal or a failed read. */
export type RoomsErrorState = {
  outcome: string;
  messageKey: string;
  /** The daemon's sentence verbatim; empty when it sent none. */
  detail: string;
};

const OUTCOME_KEYS: Record<string, string> = {
  operator_not_configured: 'rooms.error.operator_not_configured',
  room_forbidden: 'rooms.error.room_forbidden',
  room_not_found: 'rooms.error.room_not_found',
  room_invalid: 'rooms.error.room_invalid',
  intercom_unavailable: 'rooms.error.intercom_unavailable',
  intercom_timeout: 'rooms.error.intercom_timeout',
  intercom_failed: 'rooms.error.intercom_failed',
  bad_request: 'rooms.error.bad_request',
  room_duplicate: 'rooms.error.room_duplicate',
  room_last_admin: 'rooms.error.room_last_admin',
  room_refused: 'rooms.error.room_refused',
  room_unsupported: 'rooms.error.room_unsupported',
  gateway_not_configured: 'rooms.error.gateway_not_configured',
  gateway_invalid: 'rooms.error.gateway_not_configured',
  federated_session_conflict: 'rooms.error.federated_session_conflict',
  federated_session_invalid: 'rooms.error.federated_session_invalid',
  room_host_offline: 'rooms.error.room_host_offline',
  room_timeout: 'rooms.error.room_timeout'
};

/** Map the daemon's `{outcome, code, message}` refusal to a catalogue key and its sentence. */
export function roomsErrorState(error: unknown): RoomsErrorState {
  if (error instanceof ApiError) {
    const body = (error.body ?? {}) as { outcome?: unknown; message?: unknown };
    const outcome = typeof body.outcome === 'string' ? body.outcome : '';
    const messageKey = OUTCOME_KEYS[outcome] ?? 'rooms.error.failed';
    const detail = typeof body.message === 'string' && body.message ? body.message : (error.message ?? '');
    return { outcome, messageKey, detail };
  }
  return { outcome: '', messageKey: 'rooms.error.failed', detail: error instanceof Error ? error.message : String(error) };
}

/** Short form of an entry's text for a toast: one line, bounded. */
export function entrySummary(entry: RoomEntry, max = 90): string {
  const flat = entry.text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max - 1).trimEnd() + '…';
}


// ---------------------------------------------------------------------------
// F2: participating (posting entries, creating or joining a room, leaving it)
// ---------------------------------------------------------------------------

export const MAX_ROOM_NAME_LEN = 64;

/**
 * The daemon's room-name rule (`valid_room_name`): 1..64 characters, the first a letter or
 * digit, the rest letters, digits, dot, underscore or hyphen. Validating here keeps a bad name
 * from turning into a 400 the page could have prevented.
 */
export function validRoomName(name: unknown): name is string {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= MAX_ROOM_NAME_LEN
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}

function operatorTail(operator: string): string {
  const clean = operator.trim();
  return clean ? '?operator=' + encodeURIComponent(clean) : '';
}

/** `POST /api/rooms/{room}/entries` (body `{}`-free: the entry; 201 `{room, seq, entry, entryId}`). */
export function roomEntryPostPath(room: string, operator: string, host?: string): string {
  return withHost('/api/rooms/' + encodeURIComponent(room) + '/entries' + operatorTail(operator), host);
}

/** `POST /api/rooms/{room}/join` (body `{}`; first join creates the room with this operator as admin). */
export function roomJoinPath(room: string, operator: string, host?: string): string {
  return withHost('/api/rooms/' + encodeURIComponent(room) + '/join' + operatorTail(operator), host);
}

/** `POST /api/rooms/{room}/leave` (body `{}`). */
export function roomLeavePath(room: string, operator: string, host?: string): string {
  return withHost('/api/rooms/' + encodeURIComponent(room) + '/leave' + operatorTail(operator), host);
}

/** What the composer holds before it becomes a request body. */
export type RoomDraft = {
  kind: RoomEntryKind;
  text: string;
  topic: string;
  replyTo: string;
  basis: string[];
  supersedes: string;
  attachments: RoomAttachment[];
};

/** The body the daemon validates, per its kind table (`message | proposal | decision`). */
export type RoomEntryBody = {
  kind: RoomEntryKind;
  text: string;
  topic?: string;
  replyTo?: string;
  basis?: string[];
  supersedes?: string;
  attachments?: RoomAttachment[];
};

export type RoomDraftResult =
  | { ok: true; body: RoomEntryBody }
  | { ok: false; errors: string[] };

export function emptyDraft(kind: RoomEntryKind = 'message'): RoomDraft {
  return { kind, text: '', topic: '', replyTo: '', basis: [], supersedes: '', attachments: [] };
}

/**
 * Build and validate the POST body from the composer, with the daemon's kind table:
 *
 *   message   text required; topic FORBIDDEN (never sent); basis/supersedes forbidden; replyTo OK
 *   proposal  text required; topic REQUIRED; basis/supersedes forbidden; replyTo OK
 *   decision  text required; topic optional; replyTo OK; basis and supersedes OK
 *
 * `supersedes` must name a decision loaded in this room and `replyTo` an entry loaded in it:
 * the broker would refuse either with `E_ROOM_REF` (400), so the page says it before asking.
 * Errors are catalogue keys, rendered by the page.
 */
export function roomDraftBody(
  draft: RoomDraft,
  known: { entryIds?: Set<string>; decisionIds?: Set<string>; federated?: boolean } = {}
): RoomDraftResult {
  const errors: string[] = [];
  const kind = draft.kind;
  if (kind !== 'message' && kind !== 'proposal' && kind !== 'decision') {
    return { ok: false, errors: ['rooms.composer.error.kind_invalid'] };
  }
  const text = typeof draft.text === 'string' ? draft.text.trim() : '';
  if (!text) errors.push('rooms.composer.error.text_required');
  const topic = typeof draft.topic === 'string' ? draft.topic.trim() : '';
  if (kind === 'proposal' && !topic) errors.push('rooms.composer.error.topic_required');
  const replyTo = typeof draft.replyTo === 'string' ? draft.replyTo.trim() : '';
  if (replyTo && known.entryIds && !known.entryIds.has(replyTo)) {
    errors.push('rooms.composer.error.reply_unknown');
  }
  const basis = Array.isArray(draft.basis)
    ? [...new Set(draft.basis.map((id) => String(id).trim()).filter(Boolean))]
    : [];
  const supersedes = typeof draft.supersedes === 'string' ? draft.supersedes.trim() : '';
  if (kind === 'decision' && supersedes && known.decisionIds && !known.decisionIds.has(supersedes)) {
    errors.push('rooms.composer.error.supersedes_decision');
  }
  // Attachments: local rooms only (the daemon refuses them with a host), and the daemon's caps.
  const attachments = Array.isArray(draft.attachments) ? draft.attachments : [];
  if (attachments.length) {
    if (known.federated) errors.push('rooms.composer.error.attachments_federated');
    else errors.push(...roomAttachmentsRefusal(attachments));
  }
  if (errors.length) return { ok: false, errors };

  const body: RoomEntryBody = { kind, text };
  if (kind !== 'message' && topic) body.topic = topic;
  if (replyTo) body.replyTo = replyTo;
  if (kind === 'decision' && basis.length) body.basis = basis;
  if (kind === 'decision' && supersedes) body.supersedes = supersedes;
  if (attachments.length) body.attachments = attachments;
  return { ok: true, body };
}

/** The 201 answer: the appended entry plus its seq and id (`room` echoed). */
export function roomPostAnswer(answer: unknown): { room: string; seq: number; entry: RoomEntry | null; entryId: string } {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  const entry = asEntry(source.entry);
  const seq = typeof source.seq === 'number' ? source.seq : entry?.seq ?? 0;
  const entryId = typeof source.entryId === 'string' ? source.entryId : entry?.id ?? '';
  return { room: typeof source.room === 'string' ? source.room : '', seq, entry, entryId };
}

/**
 * The outcome of `POST /api/rooms/{room}/entries`: a `201` with the appended entry, or a federated
 * `202` with `queued: true` when the gateway is offline (the write waits in the local outbox; it
 * is NOT in the room yet, so it must not be inserted in the log).
 */
export type RoomPostOutcome =
  | { kind: 'posted'; room: string; seq: number; entry: RoomEntry | null; entryId: string }
  | { kind: 'queued'; room: string; host: string; requestId: string; message: string };

export function roomPostOutcome(answer: unknown): RoomPostOutcome {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (source.queued === true) {
    return {
      kind: 'queued',
      room: typeof source.room === 'string' ? source.room : '',
      host: typeof source.host === 'string' ? source.host : '',
      requestId: typeof source.requestId === 'string' ? source.requestId : '',
      message: typeof source.message === 'string' ? source.message : ''
    };
  }
  return { kind: 'posted', ...roomPostAnswer(answer) };
}

/** The join answer: `{room, seq?}` (seq is the cursor to start reading from). */
export function roomJoinAnswer(answer: unknown): { room: string; seq: number | null } {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  return {
    room: typeof source.room === 'string' ? source.room : '',
    seq: typeof source.seq === 'number' ? source.seq : null
  };
}

/** The decisions loaded in a room, in reading order: candidates to supersede. */
export function loadedDecisions(entries: RoomEntry[]): RoomEntry[] {
  return entries.filter((entry) => entry.kind === 'decision');
}


// ---------------------------------------------------------------------------
// F3: administering a room's ACL
// ---------------------------------------------------------------------------

/** The ordered levels a room ACL grants (`read < comment < propose < decide < admin`). */
export const ROOM_LEVELS = ['read', 'comment', 'propose', 'decide', 'admin'] as const;
export type RoomLevel = (typeof ROOM_LEVELS)[number];

/**
 * What an ACL participant resolves to in the broker (additive field from LABY's `resolved`):
 * `connected` (a live session matched by full id or full name, carrying its `sessionId` and
 * `name`), `offline` (a full session UUID no live session has), `federated` (`<id>@fed:<hex>`),
 * `link` (`#sala`) or `unknown` (anything else: a typo, an offline name, a disconnected operator).
 */
export const ROOM_ACL_RESOLVED_STATUSES = ['connected', 'offline', 'federated', 'link', 'unknown'] as const;
export type RoomAclResolvedStatus = (typeof ROOM_ACL_RESOLVED_STATUSES)[number];
export type RoomAclResolved = { status: RoomAclResolvedStatus; sessionId?: string; name?: string };
export type RoomAclEntry = { participant: string; level: RoomLevel; resolved?: RoomAclResolved };

export function isAclResolvedStatus(value: unknown): value is RoomAclResolvedStatus {
  return typeof value === 'string' && (ROOM_ACL_RESOLVED_STATUSES as readonly string[]).includes(value);
}

/** Normalise one `resolved` object; an unknown status or a non-object is dropped, never kept. */
export function roomAclResolvedFrom(raw: unknown): RoomAclResolved | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const source = raw as Record<string, unknown>;
  if (!isAclResolvedStatus(source.status)) return undefined;
  const resolved: RoomAclResolved = { status: source.status };
  const sessionId = typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (sessionId) resolved.sessionId = sessionId;
  if (name) resolved.name = name;
  return resolved;
}

export type RoomAclResolvedDisplay = { key: string; params?: Record<string, string> };

/**
 * The catalogue entry an ACL row draws for its `resolved`: «conectado como <name|sessionId>»
 * when a live session matched, the plain status otherwise. Null when the daemon sent none.
 */
export function aclResolvedDisplay(resolved: RoomAclResolved | undefined): RoomAclResolvedDisplay | null {
  if (!resolved) return null;
  if (resolved.status === 'connected') {
    const who = resolved.name ?? resolved.sessionId ?? '';
    return who ? { key: 'rooms.acl.resolved.connected_as', params: { name: who } } : { key: 'rooms.acl.resolved.connected' };
  }
  return { key: 'rooms.acl.resolved.' + resolved.status };
}

export function isRoomLevel(value: unknown): value is RoomLevel {
  return typeof value === 'string' && (ROOM_LEVELS as readonly string[]).includes(value);
}

export function levelLabelKey(level: RoomLevel): string {
  return 'rooms.level.' + level;
}

/** `GET/PUT /api/rooms/{room}/acl?operator=` — the same route reads and writes the grant list. */
export function roomAclPath(room: string, operator: string, host?: string): string {
  return withHost('/api/rooms/' + encodeURIComponent(room) + '/acl' + operatorTail(operator), host);
}

/**
 * The ACL answer: `{room, acl: [{participant, level, resolved?}], warning?}`. Malformed rows are
 * dropped; `warning` is the non-blocking sentence a grant returns for a participant that matches
 * nothing (`''` when absent — never an error).
 */
export function roomAclFrom(answer: unknown): { room: string; acl: RoomAclEntry[]; warning: string } {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  const acl: RoomAclEntry[] = [];
  if (Array.isArray(source.acl)) {
    for (const raw of source.acl) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.participant !== 'string' || !item.participant.trim() || !isRoomLevel(item.level)) continue;
      const entry: RoomAclEntry = { participant: item.participant, level: item.level };
      const resolved = roomAclResolvedFrom(item.resolved);
      if (resolved) entry.resolved = resolved;
      acl.push(entry);
    }
  }
  const warning = typeof source.warning === 'string' ? source.warning.trim() : '';
  return { room: typeof source.room === 'string' ? source.room : '', acl, warning };
}

export type RoomAclBody =
  | { action: 'grant'; participant: string; level: RoomLevel }
  | { action: 'revoke'; participant: string };

export type RoomAclDraftResult = { ok: true; body: RoomAclBody } | { ok: false; errors: string[] };

/**
 * The body `PUT /api/rooms/{room}/acl` takes: `{action: "grant", participant, level}` or
 * `{action: "revoke", participant}`. A participant must be non-empty; a grant must name a
 * level of the ordered list. Errors are catalogue keys the dialog renders.
 */
export function roomAclBody(action: 'grant' | 'revoke', participant: string, level?: string): RoomAclDraftResult {
  const name = typeof participant === 'string' ? participant.trim() : '';
  if (!name) return { ok: false, errors: ['rooms.acl.error.participant_required'] };
  if (action === 'revoke') return { ok: true, body: { action: 'revoke', participant: name } };
  if (!isRoomLevel(level)) return { ok: false, errors: ['rooms.acl.error.level_invalid'] };
  return { ok: true, body: { action: 'grant', participant: name, level } };
}

/** The level the signed operator holds in this room, or null when not listed. */
export function operatorLevel(acl: RoomAclEntry[], operator: string): RoomLevel | null {
  return acl.find((entry) => entry.participant === operator)?.level ?? null;
}

/** Only an `admin` of the room may change its ACL; the daemon enforces it, the page says it. */
export function canAdministerAcl(level: RoomLevel | null): boolean {
  return level === 'admin';
}


/**
 * Where an entry was written from, as the card signs it: the device the daemon stamped
 * (`via.device`, the paired device's name, or `via.label` when present) or the local console
 * when there is no `via` — the daemon sends none from the local console, and a CLI/TUI entry
 * without the flag reads as the console too.
 */
export function entryVia(entry: RoomEntry): { device: string; console: boolean } {
  const device = entry.via?.device?.trim() ?? '';
  const label = entry.via?.label?.trim() ?? '';
  const chosen = label || device;
  if (!chosen || chosen.toLowerCase() === 'console') return { device: '', console: true };
  return { device: chosen, console: false };
}


// ---------------------------------------------------------------------------
// F4: local room-to-room links
// ---------------------------------------------------------------------------

/** The levels a link may carry (a link forwards entries at this level; no `read`/`admin`). */
export const ROOM_LINK_LEVELS = ['comment', 'propose', 'decide'] as const;
export type RoomLinkLevel = (typeof ROOM_LINK_LEVELS)[number];

export type RoomLinkFilter = { kinds?: RoomEntryKind[]; topics?: string[] };
export type RoomLink = { from: string; level: RoomLinkLevel; filter?: RoomLinkFilter };

export function isRoomLinkLevel(value: unknown): value is RoomLinkLevel {
  return typeof value === 'string' && (ROOM_LINK_LEVELS as readonly string[]).includes(value);
}

/** `GET/PUT /api/rooms/{room}/links?operator=`. */
export function roomLinksPath(room: string, operator: string, host?: string): string {
  return withHost('/api/rooms/' + encodeURIComponent(room) + '/links' + operatorTail(operator), host);
}

/** A link whose SOURCE is the open room: it forwards into `room` (the destination). */
export type RoomOutgoingLink = { room: string; level: RoomLinkLevel; filter?: RoomLinkFilter };

function linkFilterFrom(raw: unknown): RoomLinkFilter | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const filter = raw as Record<string, unknown>;
  const kinds = Array.isArray(filter.kinds)
    ? [...new Set(filter.kinds.filter((kind): kind is RoomEntryKind => kind === 'message' || kind === 'proposal' || kind === 'decision'))]
    : [];
  const topics = Array.isArray(filter.topics)
    ? [...new Set(filter.topics.filter((topic): topic is string => typeof topic === 'string' && topic.trim() !== '').map((topic) => topic.trim()))]
    : [];
  if (!kinds.length && !topics.length) return undefined;
  return { ...(kinds.length ? { kinds } : {}), ...(topics.length ? { topics } : {}) };
}

/**
 * The links answer: `{room, links:[{from, level, filter?}], outgoing?:[{room, level, filter?}]}`.
 * `links` are the incoming links into this room; `outgoing` (when the daemon sends it) are the
 * links whose source is this room, pointing at their destination. Malformed rows are dropped.
 */
export function roomLinksFrom(answer: unknown): { room: string; links: RoomLink[]; outgoing: RoomOutgoingLink[] } {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  const links: RoomLink[] = [];
  if (Array.isArray(source.links)) {
    for (const raw of source.links) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.from !== 'string' || !item.from.trim() || !isRoomLinkLevel(item.level)) continue;
      const link: RoomLink = { from: item.from.trim(), level: item.level };
      const filter = linkFilterFrom(item.filter);
      if (filter) link.filter = filter;
      links.push(link);
    }
  }
  const outgoing: RoomOutgoingLink[] = [];
  if (Array.isArray(source.outgoing)) {
    for (const raw of source.outgoing) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const target = typeof item.room === 'string' ? item.room.trim() : (typeof item.to === 'string' ? item.to.trim() : '');
      if (!target || !isRoomLinkLevel(item.level)) continue;
      const link: RoomOutgoingLink = { room: target, level: item.level };
      const filter = linkFilterFrom(item.filter);
      if (filter) link.filter = filter;
      outgoing.push(link);
    }
  }
  return { room: typeof source.room === 'string' ? source.room : '', links, outgoing };
}

export function parseLinkTopics(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const topic = part.trim();
    if (topic) seen.add(topic);
  }
  return [...seen];
}

export type RoomLinkBody =
  | { action: 'link'; from: string; level: RoomLinkLevel; kinds?: RoomEntryKind[]; topics?: string[] }
  | { action: 'unlink'; from: string };

export type RoomLinkDraftResult = { ok: true; body: RoomLinkBody } | { ok: false; errors: string[] };

/**
 * The body `PUT /api/rooms/{room}/links` takes: `{action:"link", from, level, kinds?, topics?}` or
 * `{action:"unlink", from}`. `from` must be a valid room name, the level one of the three link
 * levels; empty kinds/topics are omitted (no filter = everything). Errors are catalogue keys.
 */
export function roomLinkBody(
  action: 'link' | 'unlink',
  from: string,
  level?: string,
  filter: { kinds?: RoomEntryKind[]; topics?: string[] } = {}
): RoomLinkDraftResult {
  const name = typeof from === 'string' ? from.trim().replace(/^#+/, '') : '';
  if (!name) return { ok: false, errors: ['rooms.links.error.from_required'] };
  if (!validRoomName(name)) return { ok: false, errors: ['rooms.links.error.from_invalid'] };
  if (action === 'unlink') return { ok: true, body: { action: 'unlink', from: name } };
  if (!isRoomLinkLevel(level)) return { ok: false, errors: ['rooms.links.error.level_invalid'] };
  const kinds = Array.isArray(filter.kinds)
    ? [...new Set(filter.kinds.filter((kind): kind is RoomEntryKind => kind === 'message' || kind === 'proposal' || kind === 'decision'))]
    : [];
  const topics = Array.isArray(filter.topics)
    ? [...new Set(filter.topics.map((topic) => String(topic).trim()).filter(Boolean))]
    : [];
  const body: RoomLinkBody = { action: 'link', from: name, level };
  if (kinds.length) body.kinds = kinds;
  if (topics.length) body.topics = topics;
  return { ok: true, body };
}


// ---------------------------------------------------------------------------
// ACL participant picker: what a participant string can be, and how it reads
// ---------------------------------------------------------------------------

/**
 * What the broker compares a participant against (verified in gentle-intercom's broker):
 * `SessionInfo.id` (the long UUID), `SessionInfo.name` (full session name or alias), both
 * case-insensitively — the short 8-hex id does NOT match — plus operator names (CLI operators
 * register id = name = `--name`). Federated participants use `<sessionId>@fed:<fp8>`.
 * The broker does not validate existence: any non-empty string is stored literally.
 */
export type ParticipantSource = 'operator' | 'session' | 'federated' | 'link' | 'external';
export type ParticipantContext = { operators: string[]; sessions: { id: string; name?: string | null }[] };

export function isFederatedParticipant(value: string): boolean {
  return /^[^\s@]+@fed:[A-Za-z0-9]+$/.test(value.trim());
}

export function participantSource(participant: string, context: ParticipantContext): ParticipantSource {
  const needle = participant.trim().toLowerCase();
  if (!needle) return 'external';
  if (context.operators.some((operator) => operator.trim().toLowerCase() === needle)) return 'operator';
  if (context.sessions.some((session) => session.id.trim().toLowerCase() === needle || (session.name ?? '').trim().toLowerCase() === needle)) {
    return 'session';
  }
  if (isFederatedParticipant(participant)) return 'federated';
  if (/^#[^\s]+$/.test(participant.trim())) return 'link';
  return 'external';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Short visible form: a long UUID keeps its first 8 and last 4 (`01a1f3db…2f58`); the rest as is. */
export function abbreviateParticipant(value: string): string {
  const clean = value.trim();
  return UUID_RE.test(clean) ? clean.slice(0, 8) + '…' + clean.slice(-4) : clean;
}

export type ParticipantDisplay = { label: string; full: string; source: ParticipantSource };

/** How one ACL entry reads in the list: session name when known, the (abbreviated) string otherwise. */
export function participantDisplay(participant: string, context: ParticipantContext): ParticipantDisplay {
  const clean = participant.trim();
  const source = participantSource(clean, context);
  if (source === 'session') {
    const needle = clean.toLowerCase();
    const session = context.sessions.find((item) => item.id.trim().toLowerCase() === needle || (item.name ?? '').trim().toLowerCase() === needle);
    const name = (session?.name ?? '').trim();
    if (session && name) return { label: name, full: name + ' · ' + session.id, source };
    return { label: abbreviateParticipant(session ? session.id : clean), full: session ? session.id : clean, source };
  }
  return { label: abbreviateParticipant(clean), full: clean, source };
}

export type ParticipantOption = { value: string; source: 'operator' | 'session'; label: string; detail: string };

/**
 * The pickable known participants: the configured operators first (value = operator name), then
 * the companion sessions (value = the long session id, label = its name or short id). A session
 * whose id or name repeats an earlier option is skipped.
 */
export function participantOptions(context: ParticipantContext): ParticipantOption[] {
  const seen = new Set<string>();
  const options: ParticipantOption[] = [];
  for (const raw of context.operators) {
    const operator = raw.trim();
    const key = operator.toLowerCase();
    if (!operator || seen.has(key)) continue;
    seen.add(key);
    options.push({ value: operator, source: 'operator', label: operator, detail: operator });
  }
  for (const session of context.sessions) {
    const id = (session.id ?? '').trim();
    if (!id) continue;
    const key = id.toLowerCase();
    const name = (session.name ?? '').trim();
    const nameKey = name.toLowerCase();
    if (seen.has(key) || (nameKey && seen.has(nameKey))) continue;
    seen.add(key);
    if (nameKey) seen.add(nameKey);
    options.push({ value: id, source: 'session', label: name || abbreviateParticipant(id), detail: abbreviateParticipant(id) });
  }
  return options;
}

/** Whether a typed string names a configured operator or a known session (a match that will work). */
export function matchesKnownParticipant(text: string, context: ParticipantContext): boolean {
  const source = participantSource(text, context);
  return text.trim() !== '' && (source === 'operator' || source === 'session');
}


// ---------------------------------------------------------------------------
// Federated rooms: gateways, outbox and flush
// ---------------------------------------------------------------------------

/** `<gatewaySessionId>@fed:<fp8>`: 1-64 safe chars before `@fed:`, exactly 8 hex after. */
export function isValidGateway(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}@fed:[0-9a-fA-F]{8}$/.test(value.trim());
}

/** The gateway identity as the daemon stores it: trimmed and with the fingerprint lowercased. */
export function normalizeGateway(value: string): string {
  const trimmed = value.trim();
  if (!isValidGateway(trimmed)) return '';
  const at = trimmed.lastIndexOf('@fed:');
  return trimmed.slice(0, at) + '@fed:' + trimmed.slice(at + 5).toLowerCase();
}

/** The gateway list as the daemon stores it: valid, normalised, unique. */
export function normalizeGatewaysFrom(raw: unknown): string[] {
  const source = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const gateways: string[] = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const gateway = normalizeGateway(item);
    if (!gateway || seen.has(gateway)) continue;
    seen.add(gateway);
    gateways.push(gateway);
  }
  return gateways;
}

export type GatewayListResult = { ok: true; gateways: string[] } | { ok: false; error: string };

export function addGateway(gateways: string[], raw: string): GatewayListResult {
  const gateway = normalizeGateway(typeof raw === 'string' ? raw : '');
  if (!gateway) return { ok: false, error: 'settings.rooms.gateways.invalid' };
  if (gateways.includes(gateway)) return { ok: false, error: 'settings.rooms.gateways.duplicate' };
  return { ok: true, gateways: [...gateways, gateway] };
}

export function removeGateway(gateways: string[], gateway: string): GatewayListResult {
  return { ok: true, gateways: gateways.filter((item) => item !== gateway) };
}

/** The virtual federation session id: 1-64 letters, digits, '-' or '_'. */
export function isValidFederatedSession(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.trim());
}

export type GatewayMode = 'auto' | 'pi' | 'daemon';
export const GATEWAY_MODES: GatewayMode[] = ['auto', 'pi', 'daemon'];

export function isGatewayMode(value: unknown): value is GatewayMode {
  return typeof value === 'string' && (GATEWAY_MODES as string[]).includes(value);
}

/** The gateway mode, defaulting to `auto` (yields to a live Pi gateway) when absent or unknown. */
export function normalizeGatewayMode(raw: unknown): GatewayMode {
  return isGatewayMode(raw) ? raw : 'auto';
}

/** The gateway session id has the same shape as the federated one (1-64 letters, digits, '-' or '_'). */
export function isValidGatewaySession(value: unknown): value is string {
  return isValidFederatedSession(value);
}

/** True when the gateway session would collide with the federated one; the daemon refuses it with 400. */
export function gatewaySessionCollides(session: string, federatedSession: string): boolean {
  const a = typeof session === 'string' ? session.trim() : '';
  const b = typeof federatedSession === 'string' ? federatedSession.trim() : '';
  return a !== '' && a === b;
}

/** A gateway peer prefix is 8 hex characters; the daemon lowercases before comparing. */
export function normalizePeerPrefix(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim().toLowerCase();
  return /^[0-9a-f]{8}$/.test(value) ? value : '';
}

export function normalizePeerPrefixes(raw: unknown): string[] {
  const source = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const peers: string[] = [];
  for (const item of source) {
    const peer = normalizePeerPrefix(item);
    if (!peer || seen.has(peer)) continue;
    seen.add(peer);
    peers.push(peer);
  }
  return peers;
}

export type PeerListResult = { ok: true; peers: string[] } | { ok: false; error: string };

export function addPeerPrefix(peers: string[], raw: string): PeerListResult {
  const peer = normalizePeerPrefix(raw);
  if (!peer) return { ok: false, error: 'settings.rooms.gateway.peers.invalid' };
  if (peers.includes(peer)) return { ok: false, error: 'settings.rooms.gateway.peers.duplicate' };
  return { ok: true, peers: [...peers, peer] };
}

export function removePeerPrefix(peers: string[], peer: string): PeerListResult {
  return { ok: true, peers: peers.filter((item) => item !== peer) };
}

export type GatewayState = 'applying' | 'paused' | 'unconfigured' | 'error' | 'unknown';

/**
 * The gateway light from the daemon's optional status fields: `appliedBy === 'pi'` means the
 * daemon is in Pi mode (paused on purpose, so the reason text the daemon sends there is not an
 * error), then `error` wins, then `active`. When the daemon reports none of them the state is
 * `unknown` and the page shows only the configured mode.
 *
 * An empty peer list is the default configuration, not a failure: the daemon reports it as an
 * error string ("intercomGatewayPeers is empty; no peer may send room envelopes.") and the page
 * shows it neutral, as "not configured yet", instead of painting the fresh install red.
 */
export function gatewayState(active: boolean | null, error: string, appliedBy: string): GatewayState {
  if (appliedBy === 'pi') return 'paused';
  if (error) {
    if (/^intercomGatewayPeers is empty/i.test(error.trim())) return 'unconfigured';
    return 'error';
  }
  if (active === true) return 'applying';
  return 'unknown';
}

/** `GET /api/rooms/outbox?operator=` — the writes queued for an offline gateway. */
export function roomOutboxPath(operator: string): string {
  return '/api/rooms/outbox' + operatorTail(operator);
}

/** `POST /api/rooms/flush?operator=` body `{}` or `{room?}` -> `{sent, kept, refused}`. */
export function roomFlushPath(operator: string): string {
  return '/api/rooms/flush' + operatorTail(operator);
}

export type RoomOutboxEntry = { room: string; host: string; envelope: unknown };

/** The outbox answer: `{outbox: [{room, host, envelope?}]}`, malformed rows dropped. */
export function roomOutboxFrom(answer: unknown): RoomOutboxEntry[] {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (!Array.isArray(source.outbox)) return [];
  const outbox: RoomOutboxEntry[] = [];
  for (const raw of source.outbox) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.room !== 'string' || !item.room.trim()) continue;
    outbox.push({
      room: item.room.trim(),
      host: typeof item.host === 'string' ? item.host.trim() : '',
      envelope: item.envelope ?? null
    });
  }
  return outbox;
}

/** The flush answer: `{sent, kept, refused}` (never a refusal for `kept > 0`). */
export function roomFlushFrom(answer: unknown): { sent: number; kept: number; refused: number } {
  const source = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0);
  return { sent: count(source.sent), kept: count(source.kept), refused: count(source.refused) };
}

/** A gateway host reads short: keep the full `<gw>@fed:<fp8>` (the fp8 is what identifies it). */
export function gatewayLabel(host: string): string {
  return host.trim();
}


// ---------------------------------------------------------------------------
// Federated rooms seen before: the daemon lists no rooms for an offline gateway, but the
// mirror still answers cached reads for the ones this console already knew, so they are
// remembered per operator and kept in the list (marked offline) while the gateway is down.
// ---------------------------------------------------------------------------

export const ROOMS_FEDERATED_PREFIX = 'gentle-companion-rooms-federated:';
export function federatedKey(operator: string): string {
  return ROOMS_FEDERATED_PREFIX + operator;
}

/**
 * Fold a fresh list answer with the rooms remembered from a previous one: a healthy gateway
 * replaces its remembered rooms; an offline gateway keeps the rooms it had (rooms = []) so the
 * cached copies stay reachable. `remembered` in the result is what to persist.
 */
export function mergeFederatedGroups(
  groups: FederatedGroup[],
  remembered: Record<string, FederatedRoom[]>
): { groups: FederatedGroup[]; remembered: Record<string, FederatedRoom[]> } {
  const next: Record<string, FederatedRoom[]> = {};
  const merged: FederatedGroup[] = groups.map((group) => {
    if (group.ok) {
      next[group.host] = group.rooms;
      return group;
    }
    const cached = remembered[group.host] ?? [];
    if (cached.length) next[group.host] = cached;
    return { ...group, rooms: cached };
  });
  return { groups: merged, remembered: next };
}

/** The remembered rooms per host, read defensively from storage. */
export function parseRememberedFederated(raw: string | null | undefined): Record<string, FederatedRoom[]> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, FederatedRoom[]> = {};
    for (const [host, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!host.trim() || !Array.isArray(value)) continue;
      const rooms: FederatedRoom[] = [];
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const room = item as Record<string, unknown>;
        if (typeof room.room !== 'string' || !room.room.trim()) continue;
        const entry: FederatedRoom = {
          room: room.room.trim(),
          host: typeof room.host === 'string' && room.host.trim() ? room.host.trim() : host,
          federated: true
        };
        if (typeof room.level === 'string' && room.level.trim()) entry.level = room.level.trim();
        if (typeof room.lastSeq === 'number') entry.lastSeq = room.lastSeq;
        if (typeof room.members === 'number') entry.members = room.members;
        rooms.push(entry);
      }
      if (rooms.length) result[host] = rooms;
    }
    return result;
  } catch {
    return {};
  }
}

export function serializeRememberedFederated(remembered: Record<string, FederatedRoom[]>): string {
  return JSON.stringify(remembered);
}

/** The room entry of a (host, room) pair among the merged groups — offline ones included. */
export function federatedRoom(groups: FederatedGroup[], room: string, host: string): FederatedRoom | null {
  for (const group of groups) {
    if (group.host !== host) continue;
    const found = group.rooms.find((item) => item.room === room);
    if (found) return found;
  }
  return null;
}

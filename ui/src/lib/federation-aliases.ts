// The name a person gives to a session that lives on another machine (feature federated-sessions).
//
// The federated route sends `{ id, level }` and nothing else, so a session shared by another node
// arrives as a UUID. A UUID is not a name: eleven of them in a list are eleven opaque strings, and
// the owner cannot tell which is which. S10 asks for the alias, in one of two ways: that it travels
// with the session, or that the owner can give it one here.
//
// The first is not available yet (the route has no such field). The second is this file, and it is
// deliberately LOCAL:
//
//   - it is not stored in the grant, because a grant belongs to MY daemon and describes MY
//     sessions; this labels somebody else's;
//   - it is not sent anywhere, because a label I invented is not a fact about their machine, and
//     writing it back would let my guess overwrite their truth;
//   - it does not age the way a copied name would, because it is never presented as theirs -- the
//     screen shows it beside the id, never instead of it.
//
// When the route does carry the owner's own alias, that one wins: it is authoritative and this is
// a local convenience. The two are not merged, because a resolved name and an invented one look
// identical on screen and mean different things.
//
// Pure: the storage adapter is passed in, so this is testable without a browser.

/** Where the aliases live, keyed by `fingerprint:id` so two nodes can use the same id. */
export type AliasMap = Record<string, string>;

/** The storage this module needs, narrowed to the two calls it uses. */
export interface AliasStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ALIAS_STORAGE_KEY = 'gentle-companion.federation.session-aliases';

/** The key for one session on one node. The pair is the identity: ids only need to be unique there. */
export function aliasKey(fingerprint: string, id: string): string {
  return fingerprint + ':' + id;
}

/**
 * Read the stored aliases, discarding anything that is not a plain string pair.
 *
 * A corrupt entry is dropped rather than shown: a label read back wrong is worse than an id,
 * because an id at least says "I do not know what this is".
 */
export function readAliases(store: AliasStore | null): AliasMap {
  if (store === null) return {};
  let raw: string | null = null;
  try {
    raw = store.getItem(ALIAS_STORAGE_KEY);
  } catch {
    // Storage can refuse (private mode, denied permission). No aliases, not a broken screen.
    return {};
  }
  if (raw === null || raw === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const aliases: AliasMap = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string' && value !== '') aliases[key] = value;
  }
  return aliases;
}

/** Write the aliases back, silently doing nothing when storage refuses. */
export function writeAliases(store: AliasStore | null, aliases: AliasMap): void {
  if (store === null) return;
  try {
    store.setItem(ALIAS_STORAGE_KEY, JSON.stringify(aliases));
  } catch {
    // Same as reading: a preference that cannot be saved is not a reason to lose the screen.
  }
}

/**
 * Set, or clear, one alias.
 *
 * An empty or whitespace-only label clears it, because "I no longer know what this is" has to be
 * expressible: otherwise a wrong label, once typed, is permanent.
 */
export function setAlias(aliases: AliasMap, key: string, label: string): AliasMap {
  const trimmed = label.trim();
  const next: AliasMap = { ...aliases };
  if (trimmed === '') delete next[key];
  else next[key] = trimmed;
  return next;
}

/**
 * What to show for a session: the owner's own alias when the route sends one, otherwise the local
 * label, otherwise the id.
 *
 * `resolved` is the name the daemon reported. It wins because it is a fact about their machine and
 * this is my memory of it; when both exist they are the same session and the owner's word beats
 * mine.
 */
export function displayName(resolved: string | null, aliases: AliasMap, fingerprint: string, id: string): string {
  if (resolved !== null && resolved !== '') return resolved;
  return aliases[aliasKey(fingerprint, id)] ?? id;
}

/** Whether the shown name was invented here, so the screen can say so instead of implying it is theirs. */
export function isLocalAlias(resolved: string | null, aliases: AliasMap, fingerprint: string, id: string): boolean {
  if (resolved !== null && resolved !== '') return false;
  return aliases[aliasKey(fingerprint, id)] !== undefined;
}

/**
 * The session's model, thinking effort and permission mode: the wire shapes the console sends and
 * the presentation rules it draws with.
 *
 * Kept out of the component because these are contract facts, not markup: the command names and
 * their fields come from Pi (`src/bridge.ts`, `setModel` / `setThinkingLevel`) and from gentle-shell
 * (`docs/yolo-host-ui.md`), and the correlation id has to satisfy the bridge's own guard.
 */

export type AvailableModel = { id: string; provider: string; name: string };

/** Pi's `ThinkingLevel` (pi-agent-core): exactly the names `setThinkingLevel` accepts. */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** Gentle Shell's permission modes, in escalating order (lib/permission-mode-policy.ts). */
export const PERMISSION_MODES = ['normal', 'auto', 'yolo', 'super-yolo'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** Where each mode's name comes from. Brand names stay identical in every locale. */
export const PERMISSION_LABELS: Record<PermissionMode, string> = {
  normal: 'session.detail.permission.normal',
  auto: 'session.detail.permission.auto',
  yolo: 'session.detail.permission.yolo',
  'super-yolo': 'session.detail.permission.super'
};

/**
 * A correlation id both ends accept: the bridge answers only `/^[A-Za-z0-9_-]{8,80}$/`
 * (`src/bridge.ts:520`) and the daemon forwards the same id to it as the envelope's `requestId`.
 * `crypto.randomUUID()` is 36 characters of exactly that alphabet.
 */
export function newRequestId(): string {
  return crypto.randomUUID();
}

/**
 * The value `model_select` takes: `provider/id`, which the daemon resolves against the registry.
 *
 * A model without a provider keeps its bare id — the daemon also accepts an unambiguous id, and
 * prefixing an empty provider would name a model that does not exist.
 */
export function modelIdentifier(model: { provider?: string | null; id: string }): string {
  return model.provider ? model.provider + '/' + model.id : model.id;
}

/** One provider's models: the unit the picker draws and collapses. */
export type ModelGroup = { provider: string; models: AvailableModel[] };

/** The model a session reports, as far as the list can name it (`mainModelProvider` may be absent). */
export type CurrentModel = { provider?: string | null; id?: string | null };

/** Models grouped for a labelled picker, in the order the registry listed their providers. */
export function groupModelsByProvider(models: AvailableModel[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  for (const model of models) {
    const existing = groups.find((group) => group.provider === model.provider);
    if (existing) existing.models.push(model);
    else groups.push({ provider: model.provider, models: [model] });
  }
  return groups;
}

/**
 * Lowercase without diacritics: «mas» must find «Más» and «OLlama» must find «ollama».
 *
 * NFD splits an accented letter into base + combining mark, and the mark is what gets dropped;
 * folding by locale instead would leave «á» unmatched against «a».
 */
function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * The groups that still offer a model matching `query`, each holding only its matching models.
 *
 * A model matches by name, by id, or by its provider's name — typing «anthropic» is a request for
 * that provider's models, not for the one model that happens to be called that. An empty query
 * returns every group unchanged, and no match returns nothing, so the picker can say so instead of
 * drawing an empty list.
 */
export function filterModelGroups(groups: ModelGroup[], query: string): ModelGroup[] {
  const needle = fold(query.trim());
  if (!needle) return groups;
  const matches: ModelGroup[] = [];
  for (const group of groups) {
    const providerMatches = fold(group.provider).includes(needle);
    const models = providerMatches
      ? group.models
      : group.models.filter((model) => fold(model.name).includes(needle) || fold(model.id).includes(needle));
    if (models.length) matches.push({ provider: group.provider, models });
  }
  return matches;
}

/**
 * The providers the picker expands on open: the one holding the model in use, and no other.
 *
 * The list is 500 models long (`src/bridge.ts`), so expanding all of it buries the current one. A
 * session with no model reports opens nothing — the picker stays collapsed rather than guessing
 * which provider is in use. When the host does not name the provider, an id found in exactly one
 * group still names it; an id in several groups names none of them.
 */
export function defaultOpenProviders(groups: ModelGroup[], current: CurrentModel): string[] {
  const provider = current.provider;
  if (provider && groups.some((group) => group.provider === provider)) return [provider];
  const id = current.id;
  if (!id) return [];
  const holders = groups.filter((group) => group.models.some((model) => model.id === id));
  return holders.length === 1 ? [holders[0].provider] : [];
}

export function modelSelectCommand(model: { provider?: string | null; id: string }) {
  return { type: 'model_select' as const, modelId: modelIdentifier(model) };
}

export function thinkingLevelCommand(level: ThinkingLevel) {
  return { type: 'thinking_level' as const, level };
}

export function permissionModeCommand(mode: PermissionMode) {
  return { type: 'permission_mode' as const, mode };
}

export type CommandReceipt = { status: 'accepted' | 'rejected'; message?: string };

export type PermissionDisplay = { icon: 'sparkle' | 'rocket' | 'flame' | 'shield'; labelKey: string; accent: boolean };

/**
 * How a permission mode looks at a glance, or `null` when it must draw nothing.
 *
 * `normal` is the default look, so it has no chip; and an absent mode means the host did not answer
 * (`permissionMode` is optional in the snapshot), which is «unknown» — never `normal`.
 */
export function permissionDisplay(mode: PermissionMode | null | undefined): PermissionDisplay | null {
  switch (mode) {
    case 'normal':
      // Reported normal gets its own neutral chip: without one, a session on normal had no
      // control at all and there was no way to reach yolo from it. Absent stays null.
      return { icon: 'shield', labelKey: PERMISSION_LABELS.normal, accent: false };
    case 'auto':
      return { icon: 'sparkle', labelKey: PERMISSION_LABELS.auto, accent: false };
    case 'yolo':
      return { icon: 'rocket', labelKey: PERMISSION_LABELS.yolo, accent: true };
    case 'super-yolo':
      return { icon: 'flame', labelKey: PERMISSION_LABELS['super-yolo'], accent: true };
    default:
      return null;
  }
}

/**
 * Read `command.result` out of one bridge event, or `null` for anything else.
 *
 * The bridge emits it as `{ type: "event", event: "command.result", payload: { requestId, status,
 * message? } }` (`src/bridge.ts:520`); only the two documented statuses are read, because turning an
 * unknown status into "rejected" would report a refusal nobody made.
 */
export function commandReceipt(message: unknown): { requestId: string; receipt: CommandReceipt } | null {
  const frame = message as { type?: unknown; event?: unknown; payload?: Record<string, unknown> } | null;
  if (!frame || frame.type !== 'event' || frame.event !== 'command.result') return null;
  const payload = frame.payload;
  if (!payload || typeof payload.requestId !== 'string' || !payload.requestId) return null;
  const status = payload.status;
  if (status !== 'accepted' && status !== 'rejected') return null;
  const receipt: CommandReceipt = { status };
  if (typeof payload.message === 'string') receipt.message = payload.message;
  return { requestId: payload.requestId, receipt };
}

/**
 * What a receipt means for the control that sent the command.
 *
 * `accepted` closes it and leaves no error — the new value arrives in the session snapshot, which is
 * the only thing that knows the value took effect. `rejected` keeps it open with the daemon's message
 * **verbatim**: that text names the actual reason (not idle, no auth, refused by the host), and
 * rewording it in the console would invent a different one.
 */
export function receiptOutcome(receipt: CommandReceipt | null | undefined): { done: boolean; error: string } {
  if (!receipt) return { done: false, error: '' };
  if (receipt.status === 'accepted') return { done: true, error: '' };
  return { done: false, error: receipt.message ?? '' };
}

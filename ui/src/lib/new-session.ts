/**
 * Starting a new shared session from the companion: the wire shape of `POST /api/sessions`,
 * which directories the picker may offer, and what each outcome means for the dialog.
 *
 * Kept out of the component for the same reason as `reactivate.ts` and `terminate.ts`: the
 * outcomes and their status codes are contract facts (`server/src/main.rs` `create_session`),
 * and the operator reads the daemon's sentence verbatim. Rewording it here would invent a
 * different diagnosis.
 */
import { ApiError } from './workspace-connection.ts';
import type { Session } from './types.ts';

/** The daemon's answer body. Only `outcome` is always there (see `create_session`). */
export type CreateSessionAnswer = {
  /** The id of the session the daemon spawned, on 201 (and on a `prompt_failed`). */
  sessionId?: string;
  /** `created`, or one of the refusals: `bad_request`, `cwd_not_allowed`, `managed_limit`, … */
  outcome?: string;
  /** The process the daemon spawned, on 201. */
  pid?: number;
  /** The canonical directory the session runs in, on 201. */
  cwd?: string;
  /** The daemon's own sentence. Shown verbatim, never replaced by a console one. */
  message?: string;
  /** `managed_limit` carries the refused limit beside its sentence. */
  code?: string;
  limit?: number;
};

/** What the dialog draws: the session that now exists, or a refusal with its sentence. */
export type NewSessionPhase = 'created' | 'error';

export type NewSessionState = {
  outcome: string;
  phase: NewSessionPhase;
  messageKey: string;
  /** The daemon's `message`, verbatim; empty when it sent none. */
  detail: string;
  sessionId?: string;
  pid?: number;
  /** Present only for `managed_limit`, which is the one refusal that names a number. */
  limit?: number;
};

/** The fields the dialog edits; every one but `cwd` is optional in the daemon's body. */
export type CreateSessionInput = {
  cwd: string;
  name?: string;
  model?: string;
  prompt?: string;
};

/**
 * The body to send.
 *
 * Trimmed, and an empty optional field is left out entirely: the daemon treats `Some("")` and an
 * absent field the same way (`create_session` trims and maps both to `None`), so dropping it keeps
 * the body to what the operator actually chose.
 */
export function createSessionBody(input: CreateSessionInput): Record<string, string> {
  const body: Record<string, string> = { cwd: typeof input.cwd === 'string' ? input.cwd.trim() : '' };
  for (const key of ['name', 'model', 'prompt'] as const) {
    const value = input[key];
    if (typeof value === 'string' && value.trim() !== '') body[key] = value.trim();
  }
  return body;
}

export function createSessionPath(): string {
  return '/api/sessions';
}

/**
 * The directories the picker may offer, read from the settings' `sessionRoots`.
 *
 * Defensive on purpose: a device cannot read `/api/settings` (admin only), and an older daemon
 * sends no field at all. Both are "nothing known", never a broken list, so the dialog falls back
 * to free text instead of offering a selector with nothing in it.
 */
export function sessionRootOptions(roots: unknown): string[] {
  if (!Array.isArray(roots)) return [];
  const options: string[] = [];
  for (const entry of roots) {
    if (typeof entry !== 'string') continue;
    const path = entry.trim();
    if (path === '' || options.includes(path)) continue;
    options.push(path);
  }
  return options;
}

/** `select` only with roots to select from; otherwise the cwd is free text. */
export function cwdPickerMode(roots: unknown): 'select' | 'text' {
  return sessionRootOptions(roots).length > 0 ? 'select' : 'text';
}

/**
 * Model suggestions for the dialog's datalist.
 *
 * There is no global model catalogue in this API: `availableModels` travels in each session
 * snapshot, so the union of the sessions this console already knows is the only list an operator
 * can be shown. It is a suggestion, not a constraint -- the daemon validates the value itself
 * (`Invalid model pattern.`) and a brand-new machine has no sessions to read.
 *
 * Deduplicated by `provider/id` because the same model appears once per live session, and sorted
 * so the list does not reorder as sessions come and go.
 */
export function modelSuggestions(sessions: readonly Session[] | null | undefined): { value: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const session of sessions ?? []) {
    const models = Array.isArray(session?.availableModels) ? session.availableModels : [];
    for (const model of models) {
      if (!model || typeof model.id !== 'string' || model.id.trim() === '') continue;
      const provider = typeof model.provider === 'string' ? model.provider.trim() : '';
      const value = provider ? provider + '/' + model.id : model.id;
      if (seen.has(value)) continue;
      const name = typeof model.name === 'string' && model.name.trim() !== '' ? model.name.trim() : value;
      seen.set(value, name);
    }
  }
  return [...seen.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.value.localeCompare(b.value));
}

/** Outcome → the sentence the dialog shows. Keys, not prose: both catalogues carry them. */
const OUTCOME_VIEW: Record<string, { phase: NewSessionPhase; messageKey: string }> = {
  created: { phase: 'created', messageKey: 'sessions.new.state.created' },
  bad_request: { phase: 'error', messageKey: 'sessions.new.state.bad_request' },
  cwd_not_allowed: { phase: 'error', messageKey: 'sessions.new.state.cwd_not_allowed' },
  managed_limit: { phase: 'error', messageKey: 'sessions.new.state.managed_limit' },
  already_managed: { phase: 'error', messageKey: 'sessions.new.state.already_managed' },
  session_locked: { phase: 'error', messageKey: 'sessions.new.state.session_locked' },
  spawn_failed: { phase: 'error', messageKey: 'sessions.new.state.spawn_failed' },
  prompt_failed: { phase: 'error', messageKey: 'sessions.new.state.prompt_failed' },
  device_not_allowed: { phase: 'error', messageKey: 'sessions.new.state.device_not_allowed' },
  headless_disabled: { phase: 'error', messageKey: 'sessions.new.state.headless_disabled' },
  unauthorized: { phase: 'error', messageKey: 'sessions.new.state.unauthorized' }
};

/**
 * What one answer means.
 *
 * An outcome this console does not know is read as a refusal: a 4xx/5xx carrying a new outcome
 * must never be drawn as "the session exists". `created` is the only success there is, and it is
 * the daemon's own word.
 */
export function createSessionAnswerState(answer: CreateSessionAnswer | null | undefined): NewSessionState {
  const outcome = typeof answer?.outcome === 'string' ? answer.outcome : '';
  const view = OUTCOME_VIEW[outcome] ?? { phase: 'error' as const, messageKey: 'sessions.new.state.failed' };
  const state: NewSessionState = {
    outcome,
    phase: view.phase,
    messageKey: view.messageKey,
    detail: typeof answer?.message === 'string' ? answer.message : ''
  };
  if (typeof answer?.sessionId === 'string' && answer.sessionId !== '') state.sessionId = answer.sessionId;
  if (typeof answer?.pid === 'number' && answer.pid > 0) state.pid = answer.pid;
  if (typeof answer?.limit === 'number' && Number.isFinite(answer.limit)) state.limit = answer.limit;
  return state;
}

/**
 * The same mapping for a refusal the transport threw.
 *
 * When the daemon answered with JSON (`json_reply`), the outcome, the limit and the sentence are
 * in `ApiError.body`, while `message` is that JSON flattened into one string. When it answered
 * with plain text -- `(StatusCode::BAD_REQUEST, "…")` from `create_session`'s argument checks --
 * the sentence is the message and there is no body.
 */
export function createSessionErrorState(error: unknown): NewSessionState {
  if (error instanceof ApiError) {
    const body = error.body ?? {};
    const answer: CreateSessionAnswer = {
      outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
      pid: typeof body.pid === 'number' ? body.pid : undefined,
      limit: typeof body.limit === 'number' ? body.limit : undefined
    };
    const state = createSessionAnswerState(answer);
    if (!state.detail && typeof error.message === 'string') return { ...state, detail: error.message };
    return state;
  }
  return {
    outcome: '',
    phase: 'error',
    messageKey: 'sessions.new.state.failed',
    detail: error instanceof Error ? error.message : String(error)
  };
}

/**
 * Whether the session this dialog created is visible yet.
 *
 * A 201 means the daemon spawned the process, not that the bridge has registered: the snapshot
 * arrives with `session.register`, so navigating on the id alone shows the detail page's "not
 * found" card for as long as that takes. The dialog waits for the id it was given instead, and
 * this is the one place that decides it.
 */
export function createdSessionVisible(
  state: NewSessionState | null,
  sessions: readonly Session[] | null | undefined
): boolean {
  if (!state || state.phase !== 'created' || !state.sessionId) return false;
  return (sessions ?? []).some((session) => session?.id === state.sessionId);
}

/**
 * Bringing a session back from the companion: the wire shape of `POST /api/sessions/{id}/reactivate`,
 * which statuses offer it, and what each outcome means for the page.
 *
 * Kept out of the component because these are contract facts, not markup. The outcomes and their
 * status codes come from `server/src/main.rs` `reactivate_session`; the phrases inside the refusals
 * come from `managed_sessions::SpawnError` and from the handler itself, and the operator reads them
 * verbatim — rewording them here would invent a different diagnosis.
 */
import { ApiError } from './workspace-connection.ts';
import type { SessionStatus } from './types.ts';

/** The daemon's answer body. Every field but `outcome` is optional (see `reactivate_session`). */
export type ReactivateAnswer = {
  sessionId?: string;
  /** `already_shared`, `shared`, `reactivating`, `resuming`, or one of the refusals. */
  outcome?: string;
  status?: string;
  /** The live process, for `resuming`, `process_alive` and `reconnecting`. */
  pid?: number;
  /** The daemon's own sentence. Shown verbatim, never replaced by a console one. */
  message?: string;
};

/**
 * What the panel draws.
 *
 * `settled` draws no sentence at all: the session came back, and its new status removes the panel.
 * `notice` is a plain sentence (a refusal that is not the operator's fault), `error` is one that
 * names what to do, `waiting` is an in-flight resume, and `confirm-terminate` is the one step that
 * stops a running process, so it asks first.
 */
export type ReactivatePhase = 'settled' | 'notice' | 'waiting' | 'confirm-terminate' | 'error';

export type ReactivateState = {
  outcome: string;
  phase: ReactivatePhase;
  messageKey: string;
  /** The daemon's `message`, verbatim; empty when it sent none. */
  detail: string;
  /** The pid the answer names, when it names one. */
  pid?: number;
};

/**
 * The statuses whose detail page offers the action.
 *
 * `sharing_off`: the process is alive and sharing was turned off — the daemon revives the channel
 * with no new process. The other three have no channel at all, so the daemon can only resume them
 * with a spawned process; it degrades by what it answers.
 */
export const REACTIVATE_OFFERED: readonly SessionStatus[] = [
  'sharing_off',
  'ended',
  'disconnected_live',
  'reconnecting'
];

export function reactivateOffered(status: SessionStatus | null | undefined): boolean {
  return status !== null && status !== undefined && (REACTIVATE_OFFERED as readonly string[]).includes(status);
}

export function reactivatePath(sessionId: string): string {
  return '/api/sessions/' + encodeURIComponent(sessionId) + '/reactivate';
}

/**
 * The body to send. `{}` first: `terminate` stops a running Pi process, so it is only sent after
 * the daemon answered `process_alive` and the operator confirmed that exact step.
 */
export function reactivateBody(terminate = false): { terminate: true } | Record<string, never> {
  return terminate ? { terminate: true } : {};
}

/** Outcome → the sentence the panel shows. Keys, not prose: both catalogues carry them. */
const OUTCOME_VIEW: Record<string, { phase: ReactivatePhase; messageKey: string }> = {
  already_shared: { phase: 'settled', messageKey: 'session.reactivate.state.already_shared' },
  shared: { phase: 'settled', messageKey: 'session.reactivate.state.shared' },
  reactivating: { phase: 'waiting', messageKey: 'session.reactivate.state.reactivating' },
  resuming: { phase: 'waiting', messageKey: 'session.reactivate.state.resuming' },
  process_alive: { phase: 'confirm-terminate', messageKey: 'session.reactivate.state.process_alive' },
  reconnecting: { phase: 'notice', messageKey: 'session.reactivate.state.reconnecting' },
  already_managed: { phase: 'notice', messageKey: 'session.reactivate.state.already_managed' },
  session_locked: { phase: 'error', messageKey: 'session.reactivate.state.session_locked' },
  managed_limit: { phase: 'error', messageKey: 'session.reactivate.state.managed_limit' },
  headless_disabled: { phase: 'error', messageKey: 'session.reactivate.state.headless_disabled' },
  not_found: { phase: 'error', messageKey: 'session.reactivate.state.not_found' },
  no_session_file: { phase: 'error', messageKey: 'session.reactivate.state.no_session_file' },
  spawn_failed: { phase: 'error', messageKey: 'session.reactivate.state.spawn_failed' },
  terminate_failed: { phase: 'error', messageKey: 'session.reactivate.state.terminate_failed' }
};

/**
 * What one answer means.
 *
 * An outcome this console does not know is read as a refusal: a 4xx/5xx carrying a new outcome must
 * never be drawn as "the session is back", and `bad_request` reaches here through the same path.
 */
export function reactivateAnswerState(answer: ReactivateAnswer | null | undefined): ReactivateState {
  const outcome = typeof answer?.outcome === 'string' ? answer.outcome : '';
  const view = OUTCOME_VIEW[outcome] ?? { phase: 'error' as const, messageKey: 'session.reactivate.state.failed' };
  const state: ReactivateState = {
    outcome,
    phase: view.phase,
    messageKey: view.messageKey,
    detail: typeof answer?.message === 'string' ? answer.message : ''
  };
  if (typeof answer?.pid === 'number' && answer.pid > 0) state.pid = answer.pid;
  return state;
}

/**
 * The same mapping for a refusal the transport threw.
 *
 * Two shapes arrive here and both matter. When the daemon answered with JSON (`json_reply`), the
 * outcome, the pid and the sentence are in `ApiError.body`, while `message` is that JSON flattened
 * into one string. When it answered with plain text (`(StatusCode, String)`), the sentence is the
 * message and there is no body. The last case is `WorkspaceConnectionError`, whose message is the
 * only evidence there is.
 */
export function reactivateErrorState(error: unknown): ReactivateState {
  if (error instanceof ApiError) {
    const body = error.body ?? {};
    const answer: ReactivateAnswer = {
      outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
      pid: typeof body.pid === 'number' ? body.pid : undefined
    };
    const state = reactivateAnswerState(answer);
    if (!state.detail && typeof error.message === 'string') return { ...state, detail: error.message };
    return state;
  }
  return {
    outcome: '',
    phase: 'error',
    messageKey: 'session.reactivate.state.failed',
    detail: error instanceof Error ? error.message : String(error)
  };
}

/**
 * Whether the waiting answer has been answered by the session itself.
 *
 * `reactivating` and `resuming` are 202s: the daemon sent a command or spawned a process and has not
 * seen the session register yet. The console waits for `session.register` (or the `session.update`
 * that follows it) instead of guessing a duration — and clears the line the moment the snapshot is
 * live again, because that snapshot is the only thing that knows the session is back.
 */
export function reactivateSettled(state: ReactivateState | null, status: SessionStatus | null | undefined): boolean {
  if (!state || state.phase !== 'waiting') return false;
  return status === 'active' || status === 'idle';
}

/**
 * The sentence that explains why this session is being offered.
 *
 * Three conditions, three different promises: `sharing_off` revives a channel, `ended` resumes from
 * the transcript, and the two lost-connection states ask the daemon to make it reachable again. The
 * distinct wording matters because the same button does different things — and because none of
 * these is an end except `ended`, which is why the choice lives here and not as an inline test in
 * the composer's rules.
 */
export function reactivateHintKey(status: SessionStatus | null | undefined): string {
  if (status === 'sharing_off') return 'session.reactivate.hint.sharing_off';
  if (status === 'ended') return 'session.reactivate.hint.ended';
  return 'session.reactivate.hint.reconnecting';
}

/**
 * Whether the action offered here resumes headless — a process the daemon spawns — rather than
 * reviving a dormant channel.
 *
 * `sharing_off` is the one status where the daemon may answer `shared` without spawning, so there
 * the warning waits for the outcome it actually got. The other three have no live channel left, so a
 * resume is certain before the click; `process_alive` is certain too, because its only way forward
 * stops the running process and resumes in its place.
 */
export function headlessResume(
  status: SessionStatus | null | undefined,
  state: ReactivateState | null
): boolean {
  if (state) {
    if (state.outcome === 'resuming') return true;
    if (state.phase === 'confirm-terminate') return true;
    if (state.outcome === 'shared' || state.outcome === 'already_shared') return false;
  }
  return status === 'ended' || status === 'disconnected_live' || status === 'reconnecting';
}

/**
 * What a headless resume loses. A list because each line is a separate absence, and the operator
 * reads them one at a time: voice/custom dialogs exist only in a TUI, the three relay-able dialogs
 * arrive in the feed instead of a prompt, and an extension that draws its own dialog says so.
 */
export const HEADLESS_LOSS_KEYS: readonly string[] = [
  'session.reactivate.headless.voice',
  'session.reactivate.headless.dialogs',
  'session.reactivate.headless.custom'
];

/**
 * The dialog-timeout line of that notice, in the three states the setting can be in.
 *
 * `null` is "this console could not read the settings" (the GET is admin-only), which is not the
 * same statement as 0 — 0 disables the timeout, and telling an operator that dialogs wait forever
 * when they do not would be wrong in the one direction that strands a session.
 */
export function dialogTimeoutNotice(
  seconds?: number | null
): { key: string; params?: { seconds: number } } {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return { key: 'session.reactivate.headless.timeout.unknown' };
  }
  if (seconds <= 0) return { key: 'session.reactivate.headless.timeout.none' };
  return { key: 'session.reactivate.headless.timeout.seconds', params: { seconds } };
}

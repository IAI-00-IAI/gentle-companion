/**
 * Handing a daemon-managed headless session back to the local TUI:
 * `POST /api/sessions/{id}/handoff` (body `{}`) and what each outcome means for the page.
 *
 * Same shape as `terminate.ts` and for the same reason: the outcomes, their status codes and the
 * payload an accepted call returns are contract facts (`server/src/main.rs`, `handoff_managed_session`),
 * and the operator reads the daemon's sentence verbatim.
 */
import { ApiError } from './workspace-connection.ts';

/** The daemon's answer body for handoff. */
export type HandoffAnswer = {
  sessionId?: string;
  /** `handed_off`, `not_managed`, `process_alive`, `not_found`, `no_session_file`, `terminate_failed`, `bad_request`, `device_not_allowed`. */
  outcome?: string;
  /** Ready to paste in a local terminal; only on `handed_off`. */
  command?: string;
  /** The working directory the command must run in; only on `handed_off`. */
  cwd?: string;
  name?: string;
  pid?: number;
  /** The daemon's own sentence, shown verbatim when present. */
  message?: string;
};

/**
 * What the handoff control draws.
 *
 * `handed` carries the command and the directory to paste; `notice` is an actionable sentence (the
 * session exists but was not handed off, and the daemon said why); `error` names what happened.
 */
export type HandoffPhase = 'handed' | 'notice' | 'error';

export type HandoffState = {
  outcome: string;
  phase: HandoffPhase;
  messageKey: string;
  /** The daemon's `message`, verbatim; empty when it sent none. */
  detail: string;
  /** The paste-ready command; only on `handed`. */
  command: string;
  /** The directory the command must run in; only on `handed`. */
  cwd: string;
  pid?: number;
};

export function handoffPath(sessionId: string): string {
  return '/api/sessions/' + encodeURIComponent(sessionId) + '/handoff';
}

const HANDOFF_VIEW: Record<string, { phase: HandoffPhase; messageKey: string }> = {
  handed_off: { phase: 'handed', messageKey: 'session.handoff.state.handed_off' },
  not_managed: { phase: 'notice', messageKey: 'session.handoff.state.not_managed' },
  process_alive: { phase: 'notice', messageKey: 'session.handoff.state.process_alive' },
  not_found: { phase: 'error', messageKey: 'session.handoff.state.not_found' },
  no_session_file: { phase: 'error', messageKey: 'session.handoff.state.no_session_file' },
  terminate_failed: { phase: 'error', messageKey: 'session.handoff.state.terminate_failed' },
  bad_request: { phase: 'error', messageKey: 'session.handoff.state.bad_request' },
  device_not_allowed: { phase: 'error', messageKey: 'session.handoff.state.device_not_allowed' }
};

/**
 * What one answer means; an unknown outcome is read as a refusal, never as success.
 *
 * `handed` is only reachable with a `command` to paste: a `handed_off` answer missing it is a
 * refusal, because the page would otherwise announce a handoff with nothing to act on.
 */
export function handoffAnswerState(answer: HandoffAnswer | null | undefined): HandoffState {
  const outcome = typeof answer?.outcome === 'string' ? answer.outcome : '';
  const command = typeof answer?.command === 'string' ? answer.command.trim() : '';
  const cwd = typeof answer?.cwd === 'string' ? answer.cwd : '';
  let view = HANDOFF_VIEW[outcome] ?? { phase: 'error' as const, messageKey: 'session.handoff.state.failed' };
  if (view.phase === 'handed' && !command) {
    view = { phase: 'error', messageKey: 'session.handoff.state.failed' };
  }
  const state: HandoffState = {
    outcome,
    phase: view.phase,
    messageKey: view.messageKey,
    detail: typeof answer?.message === 'string' ? answer.message : '',
    command: view.phase === 'handed' ? command : '',
    cwd: view.phase === 'handed' ? cwd : ''
  };
  if (typeof answer?.pid === 'number' && answer.pid > 0) state.pid = answer.pid;
  return state;
}

/** The same mapping for a refusal the transport threw (JSON body or plain text). */
export function handoffErrorState(error: unknown): HandoffState {
  if (error instanceof ApiError) {
    const body = error.body ?? {};
    const answer: HandoffAnswer = {
      outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
      command: typeof body.command === 'string' ? body.command : undefined,
      cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      pid: typeof body.pid === 'number' ? body.pid : undefined
    };
    const state = handoffAnswerState(answer);
    if (!state.detail && typeof error.message === 'string') return { ...state, detail: error.message };
    return state;
  }
  return {
    outcome: '',
    phase: 'error',
    messageKey: 'session.handoff.state.failed',
    detail: error instanceof Error ? error.message : String(error),
    command: '',
    cwd: ''
  };
}

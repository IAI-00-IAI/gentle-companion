/**
 * Stopping a session the daemon manages itself: the wire shape of
 * `POST /api/sessions/{id}/terminate` (body `{}`) and what each outcome means for the page.
 *
 * Kept out of the component for the same reason as `reactivate.ts`: the outcomes and their
 * status codes are contract facts (`server/src/main.rs`), and the operator reads the daemon's
 * sentence verbatim.
 */
import { ApiError } from './workspace-connection.ts';

/** The daemon's answer body for terminate. */
export type TerminateAnswer = {
  sessionId?: string;
  /** `terminated`, `not_managed`, `not_found`, `headless_disabled`, `terminate_failed`. */
  outcome?: string;
  pid?: number;
  /** The daemon's own sentence, shown verbatim when present. */
  message?: string;
};

/**
 * What the managed-session control draws.
 *
 * `settled` draws no sentence: the process is gone and the `session.update` patch clears
 * `managed`, so the control unmounts. `notice` is a plain sentence, `error` names what to do.
 */
export type TerminatePhase = 'settled' | 'notice' | 'error';

export type TerminateState = {
  outcome: string;
  phase: TerminatePhase;
  messageKey: string;
  /** The daemon's `message`, verbatim; empty when it sent none. */
  detail: string;
  pid?: number;
};

export function terminatePath(sessionId: string): string {
  return '/api/sessions/' + encodeURIComponent(sessionId) + '/terminate';
}

const TERMINATE_VIEW: Record<string, { phase: TerminatePhase; messageKey: string }> = {
  terminated: { phase: 'settled', messageKey: 'session.terminate.state.terminated' },
  not_managed: { phase: 'notice', messageKey: 'session.terminate.state.not_managed' },
  not_found: { phase: 'error', messageKey: 'session.terminate.state.not_found' },
  headless_disabled: { phase: 'error', messageKey: 'session.terminate.state.headless_disabled' },
  terminate_failed: { phase: 'error', messageKey: 'session.terminate.state.terminate_failed' }
};

/** What one answer means; an unknown outcome is read as a refusal, never as success. */
export function terminateAnswerState(answer: TerminateAnswer | null | undefined): TerminateState {
  const outcome = typeof answer?.outcome === 'string' ? answer.outcome : '';
  const view = TERMINATE_VIEW[outcome] ?? { phase: 'error' as const, messageKey: 'session.terminate.state.failed' };
  const state: TerminateState = {
    outcome,
    phase: view.phase,
    messageKey: view.messageKey,
    detail: typeof answer?.message === 'string' ? answer.message : ''
  };
  if (typeof answer?.pid === 'number' && answer.pid > 0) state.pid = answer.pid;
  return state;
}

/** The same mapping for a refusal the transport threw (JSON body or plain text). */
export function terminateErrorState(error: unknown): TerminateState {
  if (error instanceof ApiError) {
    const body = error.body ?? {};
    const answer: TerminateAnswer = {
      outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
      pid: typeof body.pid === 'number' ? body.pid : undefined
    };
    const state = terminateAnswerState(answer);
    if (!state.detail && typeof error.message === 'string') return { ...state, detail: error.message };
    return state;
  }
  return {
    outcome: '',
    phase: 'error',
    messageKey: 'session.terminate.state.failed',
    detail: error instanceof Error ? error.message : String(error)
  };
}

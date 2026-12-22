export type TempFile = {
  source?: 'user' | 'agent';
  id: string;
  name: string;
  path: string;
  size: number;
  mime?: string;
  createdAt: string;
};

export type AskOption = { label: string; description?: string };

/** One question in an ask. No options + allowCustom means free text. */
export type AskQuestion = {
  id: string;
  question: string;
  header?: string;
  options: AskOption[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  placeholder?: string;
};

/**
 * A pending question shown in the companion UI. `source` is "companion" for the
 * companion_ask_user tool, "tool" for another extension's question tool (e.g. pi-jar's
 * jar_ask), otherwise the relayed ctx.ui dialog kind.
 */
export type AskRequest = {
  requestId: string;
  source: "companion" | "tool" | "select" | "confirm" | "input";
  title?: string;
  questions: AskQuestion[];
  createdAt: string;
};

/** Answers keyed by question id; each value lists chosen option labels and/or custom text. */
export type AskAnswers = Record<string, string[]>;

export type UsageWindow = { usedPercent: number; resetsAt?: string };
export type ProviderUsage = {
  provider: string;
  source?: string;
  updatedAt: string;
  weekly?: UsageWindow;
  fiveHour?: UsageWindow;
  /** Observed consumption in this shared Pi session, not account quota utilization. */
  sessionTokens?: number;
  sessionCost?: number;
  /** Native consumption freshness, independent of the account quota report. */
  sessionUpdatedAt?: string;
};
export type SessionTelemetry = {
  context?: { tokens?: number; window?: number; percent?: number; source?: string };
  cost?: { amount: number; currency?: string; source?: string };
  providers?: ProviderUsage[];
};

export type TerminalPopup = { id: string; lines: string[]; width: number };

export type BackgroundWorkItem = { id: string; name: string; state?: string; startedAt?: number };
export type BackgroundWork = { shells: BackgroundWorkItem[]; agents: BackgroundWorkItem[] };

export type SessionTask = { id: string; title: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string; details?: string; parentId?: string };

export type SessionSnapshot = {
  tasks?: SessionTask[];
  backgroundWork?: BackgroundWork;
  popups?: TerminalPopup[];
  id: string;
  name?: string | null;
  cwd: string;
  pid: number;
  shortTitle: string;
  /**
   * Live states: `active` / `idle`. Non-live states, owned by the daemon:
   * `sharing_off` (process alive, sharing turned off), `reconnecting` (bridge socket lost,
   * inside the grace period), `disconnected_live` (grace expired, process still alive),
   * `ended` (explicit session shutdown or the process is gone).
   */
  status: "active" | "idle" | "sharing_off" | "reconnecting" | "disconnected_live" | "ended";
  /** Epoch seconds when the bridge socket was last lost (reconnecting/disconnected_live/ended). */
  disconnectedAt?: number;
  /** Epoch seconds when the session ended (ended). */
  endedAt?: number;
  mainModel?: string | null;
  /** The model's provider, separate from its id: two providers can serve the same id. */
  mainModelProvider?: string | null;
  /** Models this Pi session can select (ctx.modelRegistry.getAvailable), bounded to 500. */
  availableModels?: SessionModel[];
  effort?: string | null;
  /**
   * Gentle Shell's permission mode for this session (normal/auto/yolo/super-yolo), when the host could
   * tell. **Absent is «unknown»**: a plain Pi session, or a host that does not answer the
   * permission-mode channel. Never default it to `normal`.
   */
  permissionMode?: PermissionModeName;
  telemetry?: SessionTelemetry;
  remoteEnabled: boolean;
  commands?: { name: string; description?: string; source: 'extension' | 'prompt' | 'skill' }[];
  connectedAt: string;
  /** Questions waiting for an answer. Kept in the snapshot so late-joining browsers see them. */
  asks: AskRequest[];
  /**
   * **Questions other machines are waiting on us to answer**, reported by the intercom extension.
   *
   * **A separate field from `asks`, and the separation is the substance:** `asks` holds questions the local
   * console asked a human, keyed by a request id minted here. These are questions a peer asked and our agent
   * may answer, keyed by `(peer fingerprint, ask id)` — **the id is the peer's, not ours.** Writing both into
   * one field would have one producer overwrite the other, silently, whenever the two kinds of question
   * overlapped in time.
   */
  federatedAsks?: FederatedAsk[];
  /**
   * `true` when the last report from the intercom could not be read: `federatedAsks` is then the last
   * known good list, not a current answer. `false` after any readable report, including `[]`.
   * Absent means the field was never reported; `[]` with `false` means «none waiting».
   */
  federatedAsksStale?: boolean;
};

/**
 * One question another machine is waiting on.
 *
 * **`peer` is the signing fingerprint**, not the label: a label is presentation, proposed by the peer at
 * pairing time and renameable, and **a key of identity that depends on a presentation leaves questions
 * orphaned the day someone renames.** `session` is local and only for showing where it arrived.
 */
export type FederatedAsk = { peer: string; ask: string; session: string };

export type GitWorktree = { path: string; branch: string; changedFiles: number | null; stagedFiles: number | null; unstagedFiles: number | null; error?: string };
export type GitChanges = { scope?: 'session'; diff: string; files: { path: string; untracked: boolean }[]; worktree: string; branch: string; worktrees: GitWorktree[]; warnings: string[] };

export type SessionModel = { id: string; provider: string; name: string };

/** Gentle Shell's per-session permission mode (gentle-shell lib/yolo-session-policy.ts). */
export type PermissionModeName = "normal" | "auto" | "yolo" | "super-yolo";

export type BrowserCommand =
  | { type: "popup_input"; popupId: string; data: string }
  | { type: "popup_close"; popupId: string }
  | { type: "prompt"; text: string }
  | { type: "steer"; text: string }
  | { type: "abort" }
  | { type: "plan"; text?: string }
  | { type: "git_diff"; staged?: boolean; worktree?: string; requestId?: string }
  | { type: "model_select"; modelId: string }
  | { type: "thinking_level"; level: string }
  | { type: "permission_mode"; mode: string }
  | { type: "ask_answer"; requestId: string; answers: AskAnswers }
  | { type: "ask_cancel"; requestId: string }
  | { type: "session.reactivate" };

export type BridgeMessage =
  | { type: "register"; session: SessionSnapshot; features?: string[] }
  | { type: "session.update"; session: Partial<SessionSnapshot> }
  | { type: "event"; event: string; payload: unknown }
  | ({ type: "git.diff"; staged: boolean; diff: string; error?: string; requestId?: string } & Partial<Omit<GitChanges, 'diff'>>)
  | { type: "file.delete"; requestId: string; fileId: string }
  | { type: "error"; message: string };

export type ServerMessage =
  // `requestId` arrives when the console asked for a correlated receipt (the server's
  // command.receipt): it is the top-level one, apart from any id inside the command.
  | { type: "command"; command: BrowserCommand; requestId?: string }
  | { type: "temp.files"; files: TempFile[] }
  | { type: "file.delete.result"; requestId: string; ok: boolean; error?: string }
  | { type: "settings"; dialogTimeoutSeconds: number }
  | { type: "ping" };

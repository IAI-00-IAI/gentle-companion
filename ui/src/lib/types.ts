/**
 * The session's own state, as the daemon reports it (mirrors `src/protocol.ts`).
 *
 * `active`/`idle`: Pi is connected and shared. `sharing_off`: the process is alive and sharing was
 * turned off on purpose. `reconnecting`: the bridge socket is lost and still inside the 30 s grace.
 * `disconnected_live`: the grace expired without a socket, but the process is alive.
 * `ended`: an explicit `session.shutdown`, or a process that is gone. **Only `ended` means the
 * session is over** -- the other four are a live session in a different condition.
 */
export type SessionStatus = 'active' | 'idle' | 'sharing_off' | 'reconnecting' | 'disconnected_live' | 'ended';

export type AutomationAction =
  | { type: 'command'; command: string; args: string[]; cwd?: string; timeoutSeconds?: number }
  | { type: 'pi'; prompt: string; cwd: string; timeoutSeconds?: number };

export type AutomationDraft = {
  name: string;
  enabled: boolean;
  preconditions: AutomationAction[];
  actions: AutomationAction[];
  postActions: AutomationAction[];
  schedule: string | null;
  timezone?: string;
  historyLimit?: number;
  maxRetries?: number;
  retryIntervalSeconds?: number;
};
export type Automation = AutomationDraft & { id: string; createdAt: number; updatedAt: number; nextRunAt?: number | null };
export type AutomationRun = {
  id: string;
  automationId: string;
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'succeeded' | 'failed' | 'stopped' | 'skipped';
  result: string;
  sessionId?: string;
};

export type GitWorktree = { path: string; branch: string; changedFiles: number | null; stagedFiles: number | null; unstagedFiles: number | null; error?: string };

export type UsageWindow = { usedPercent: number; resetsAt?: string };

/** Provider account limits, reported by any compatible extension. */
export type ProviderUsage = {
  provider: string;
  source?: string;
  updatedAt: string;
  weekly?: UsageWindow;
  fiveHour?: UsageWindow;
  sessionTokens?: number;
  sessionCost?: number;
  sessionUpdatedAt?: string;
  /** Daemon-owned cumulative deltas for the UTC calendar week beginning Monday. */
  weeklyUsage?: { startsAt: string; tokens?: number; cost?: number };
};

export type SessionTelemetry = {
  context?: { tokens?: number; window?: number; percent?: number; source?: string };
  cost?: { amount: number; currency?: string; source?: string };
  providers?: ProviderUsage[];
};

export type TerminalPopup = { id: string; lines: string[]; width: number };

export type BackgroundWorkItem = { id: string; name: string; state?: string; startedAt?: number };

export type SessionTask = { id: string; title: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string; details?: string; parentId?: string };

export type Session = {
  tasks?: SessionTask[];
  backgroundWork?: { shells: BackgroundWorkItem[]; agents: BackgroundWorkItem[] };
  popups?: TerminalPopup[];
  id: string;
  name?: string | null;
  shortTitle: string;
  cwd: string;
  pid: number;
  status: SessionStatus;
  /** Epoch seconds when the bridge socket was last lost (reconnecting, disconnected_live, or an end that came from a drop). */
  disconnectedAt?: number;
  /** Epoch seconds of the explicit end, for the statuses that carry one. */
  endedAt?: number;
  mainModel?: string | null;
  mainModelProvider?: string | null;
  /** Models this Pi session can switch to (≤500, see src/bridge.ts `availableModels`). */
  availableModels?: { id: string; provider: string; name: string }[];
  effort?: string | null;
  /**
   * The mode gentle-shell's policy reports for this session. **Absent means unknown** (a host without
   * gentle-shell, or a non-interactive one), never `normal`.
   */
  permissionMode?: 'normal' | 'auto' | 'yolo' | 'super-yolo';
  telemetry?: SessionTelemetry;
  remoteEnabled: boolean;
  commands?: { name: string; description?: string; source: 'extension' | 'prompt' | 'skill' }[];
  readOnly?: boolean;
  /**
   * True when the daemon spawned this session itself (a headless resume, see `maxManagedSessions`).
   * **Absent today**: `list_sessions` returns the bridge snapshot and the snapshot carries no such
   * field yet, so nothing here may infer it from a status, a pid or a name. Optional for that
   * reason: the control it gates appears only once the daemon starts sending it.
   */
  managed?: boolean;
  automationId?: string;
  automationRunId?: string;
  connectedAt: string;
  /** Questions waiting for an answer (mirrors src/protocol.ts AskRequest). */
  asks?: AskRequest[];
  /**
   * Questions OTHER machines are waiting on us to answer (mirrors `src/protocol.ts`).
   *
   * A separate field from `asks` and the separation is the substance: `asks` holds questions this
   * console asked a human, keyed by an id minted here; these are questions a peer asked, keyed by
   * `(peer fingerprint, ask id)` -- the id is the peer's, not ours. One field for both would let
   * one producer overwrite the other whenever the two kinds overlapped in time.
   */
  federatedAsks?: FederatedAsk[];
};

/**
 * One question another machine is waiting on, or `null` when the payload is not a list at all.
 *
 * `peer` is the signing fingerprint and not the label: a label is presentation, proposed at pairing
 * time and renameable, and an identity keyed by presentation stops resolving the day somebody
 * renames the peer. The label is for painting; the fingerprint is for matching.
 */
export type FederatedAsk = { peer: string; ask: string; session: string };

export type AskOption = { label: string; description?: string };

export type AskQuestion = {
  id: string;
  question: string;
  header?: string;
  options: AskOption[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  placeholder?: string;
};

export type AskRequest = {
  requestId: string;
  /** "companion" for Pi's companion_ask_user tool; otherwise a relayed extension dialog. */
  source: 'companion' | 'tool' | 'select' | 'confirm' | 'input';
  title?: string;
  questions: AskQuestion[];
  createdAt: string;
};

export type AskAnswers = Record<string, string[]>;

export type TempFile = {
  source?: 'user' | 'agent';
  id: string;
  name: string;
  path: string;
  size: number;
  /** MIME type the daemon accepted the upload as. */
  mime?: string;
  createdAt: number | string;
};

export type PairedDevice = {
  id: string;
  name: string;
  pairedAt: number;
  lastSeen: number;
  /** Browser user agent recorded at pairing. */
  userAgent?: string;
  connected: boolean;
  connections: number;
  /**
   * Whether this device may create and manage sessions (`PATCH /api/devices/{id}`).
   *
   * Always sent by `list_devices`, and separate from `allowHeadlessSessions`: either one off is
   * enough for the daemon to refuse a create with its own 403 outcome.
   */
  sessionsCreate: boolean;
};

export type Pairing = {
  code: string;
  url: string;
  qrSvg: string;
  expiresAt: number;
  /** Tailcat address encoded in the URL fragment when the tunnel is running (T3). */
  tunnelAddr?: string;
  /** Device port encoded next to the tunnel address (T3); undefined means the default. */
  tunnelPort?: number;
  /** Whether this invitation grants the device the create/manage sessions capability. */
  sessionsCreate: boolean;
};

export type Settings = {
  publicUrl: string;
  pairingTtlMinutes: number;
  maxUploadMb: number;
  /** MIME allowlist for uploads (`image/*`, `application/pdf`); empty allows everything. */
  allowedUploadTypes: string[];
  /** Lets devices fetch files and open localhost servers the agent mentioned, after a prompt. */
  bridgeEnabled: boolean;
  /** When true, the daemon runs a tailcat tunnel to expose the device surface. */
  tailcatEnabled: boolean;
  /** Tailcat address published by the daemon. Empty when disabled or not started. */
  tailcatAddress: string;
  /** Port exposed by the Tailcat tunnel. 0 means use the daemon device port. */
  tailcatPort: number;
  /** Bind address for the device surface, e.g. 0.0.0.0:43722. Empty derives it from the public URL. */
  deviceBind: string;
  /** When true, the daemon runs `portal expose` against a Portal relay (HTTPS device surface). */
  portalEnabled: boolean;
  /** Portal relay URL, e.g. https://relay.example.com. Required to enable the portal (400 otherwise). */
  relayUrl: string;
  /** Stable short name requested from the relay (one DNS label); empty asks for a random one. */
  portalName: string;
  /** URL the relay reported ready. Discovered by the daemon: read-only here, round-tripped like tailcatAddress. */
  portalUrl: string;
  /** Extra origins the device surface admits, next to GENTLE_COMPANION_ALLOWED_ORIGINS. */
  allowedOrigins: string[];
  /**
   * When true, the daemon keeps an inverse SSH tunnel (`ssh -R`) to a host you own.
   *
   * The outward variant, and optional: `ssh -L` from your machine or a private network
   * (`deviceBind`) reaches the device surface with none of this.
   */
  sshEnabled: boolean;
  /** The public host whose sshd accepts the reverse forward, e.g. vps.example.com. */
  sshHost: string;
  /** The ssh user on that host. */
  sshUser: string;
  /** sshd port. 0 means the ssh default (22). */
  sshPort: number;
  /** Private key file on this machine; empty uses ssh's own defaults / ssh-agent. */
  sshKeyPath: string;
  /**
   * Where sshd listens on the remote side: `[addr:]port`, e.g. 0.0.0.0:443 (needs
   * `GatewayPorts yes`) or 127.0.0.1:43723 behind a reverse proxy on that host.
   */
  sshRemoteBind: string;
  /** Point the pairing QR at the HTTPS surface instead of the plain-HTTP address. */
  pairingHttps: boolean;
  /**
   * Generate and serve a self-signed certificate for the HTTPS surface. Persisted, unlike
   * the environment variable, which the supervisor rewrites on every upgrade.
   */
  tlsSelfSigned: boolean;
  /**
   * Whether a device (or this console) may resume an ended session as a headless RPC process.
   * Off by default; the local console can always reactivate and the daemon answers 403 otherwise.
   */
  allowHeadlessSessions: boolean;
  /** How long a dialog waits for an answer in a shared session. 0 disables it; at most 86400. */
  dialogTimeoutSeconds: number;
  /** How many headless sessions the daemon may manage at once, 1..64. */
  maxManagedSessions: number;
  /**
   * Directories a NEW session may start in, stored canonicalised by the daemon.
   *
   * Empty denies every new session: the daemon answers `cwd_not_allowed` ("No session roots are
   * configured. Add allowed directories in Settings.") before it looks at the requested path.
   */
  sessionRoots: string[];
  /**
   * Seconds of inactivity after which the voice helper process (which keeps the ~670 MB Parakeet
   * model loaded) is recycled. 0 disables it (never recycle); at most 86400.
   */
  voiceHelperIdleSeconds: number;
  /** Explicit voice root (`.../voice` with `models/` and `runtime/`); empty = auto-detect. */
  voiceHome: string;
  /**
   * The named operators that sign room requests (1-64 `[A-Za-z0-9._-]`, no duplicates, at least
   * one), and the default one the daemon signs with. Each name is a room ACL participant too.
   */
  intercomOperators: string[];
  intercomOperator: string;
  /**
   * The virtual session that represents this computer in federated rooms (1-64 safe chars) and
   * the configured gateways as `<gateway>@fed:<fp8>`; their rooms appear in `/rooms`.
   */
  intercomFederatedSession: string;
  intercomGateways: string[];
  /**
   * Daemon gateway (F5): `auto` yields to a live Pi gateway session, `pi` keeps the daemon out,
   * `daemon` always applies. The operator signs the broker requests, the session is the virtual
   * one the daemon announces (must differ from `intercomFederatedSession`) and the peers are the
   * fingerprint prefixes allowed to send room envelopes to it.
   */
  intercomGatewayMode?: 'auto' | 'pi' | 'daemon';
  intercomGatewayOperator?: string;
  intercomGatewaySession?: string;
  intercomGatewayPeers?: string[];
};

export type TailcatStatus = {
  enabled: boolean;
  running: boolean;
  address: string;
  port: number;
  error: string;
};

/**
 * Live Portal tunnel state, from the daemon's `portal.update` frame (same shape as tailcat.update).
 *
 * The settings GET does not carry it: `portal.update` is the only producer, so a page that has not
 * received one yet seeds its start state from `portalUrl` (see `portal-tunnel.ts`).
 */
export type PortalStatus = {
  enabled: boolean;
  running: boolean;
  url: string;
  relayUrl: string;
  name: string;
  error: string;
};

/**
 * Live SSH tunnel state, from the daemon's `ssh.update` frame (same shape as tailcat.update).
 *
 * The settings GET does not carry it: `ssh.update` is the only producer, so a page that has not
 * received one yet seeds its start state from the settings (see `ssh-tunnel.ts`). There is no
 * discovered address either: ssh prints no URL, so the public address stays the operator's.
 */
export type SshStatus = {
  enabled: boolean;
  running: boolean;
  host: string;
  error: string;
};

export type SettingsResponse = {
  settings: Settings;
  effective: { publicUrl: string; publicUrlFromEnv: boolean };
  limits: { maxUploadMb: number };
  tailcatStatus: TailcatStatus;
  /** Live SSH tunnel state, same pattern as tailcatStatus (CODY 207050c). */
  sshStatus?: SshStatus;
  /** Live portal tunnel state (8e7e76f): url is present only while the relay serves. */
  portalStatus?: PortalStatus;
  /** Live daemon gateway state (F5), same pattern as tailcatStatus. */
  intercomGateway?: { gatewayActive?: boolean; gatewayError?: string; gatewayAppliedBy?: string };
  tailcatQrSvg?: string;
  /** Pairing QR (fresh invite) rendered for the portal address; null when the portal has no url. */
  portalQrSvg?: string | null;
  about: { version: string; adminUrl: string; deviceUrl: string; dataDir: string; tempDir: string };
};

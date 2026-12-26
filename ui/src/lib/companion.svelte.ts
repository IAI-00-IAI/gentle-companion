import { MAX_ENTRIES, reduceBridgeMessage, replayActivity, type ActivityEntry } from './activity.ts';
import { mergeActivityById } from './activity-merge.ts';
import { activityCursorParam, adoptActivityCursor } from './activity-cursor.ts';
import { sortSessions } from './format.ts';
import { retainUsageSnapshots, type UsageSnapshot } from './usage.ts';
import { commandReceipt, type CommandReceipt } from './model-controls.ts';
import { intercomContext } from './rooms.ts';
import { toasts } from './toast.svelte.ts';
import { LiveConnection, type Connection, type LiveSocket } from './connection.ts';
export type { Connection } from './connection.ts';
import { ApiError, WorkspaceConnectionError, isCredentialRefusal, unreachableMessage, workspaceRequest, type RequestTransport } from './workspace-connection.ts';
export { ApiError } from './workspace-connection.ts';
import { readTunnelConfig, DEFAULT_TUNNEL_PORT, TUNNEL_ADDR_KEY, TUNNEL_PORT_KEY, type TunnelConfig } from './tailcat-tunnel.ts';
import { createTunnelSocket, createTunnelTransport } from './tailcat-transport.ts';
import { warmRuntimeCache } from './tailcat-runtime.ts';
import {
  DIRECT_PROBE_TIMEOUT_MS,
  TUNNEL_PROBE_TIMEOUT_MS,
  isCrossOriginRoute,
  tlsRouteNeedsTrust,
  isRoutePreference,
  localRoutes,
  mergeRoutes,
  parseRoutes,
  readPreferredRoute,
  routeAttempts,
  routeBaseUrl,
  routeFallback as routeFallbackFor,
  routeHealthUrl,
  routeWsUrl,
  writePreferredRoute,
  type Route,
  type RouteKind,
  type RoutePreference
} from './preferred-route.ts';
import { diag, diagSeq } from './diagnostics.ts';
import { httpsLinkFor } from './https-link.ts';
import { looksLikeUntrustedCertificate, certificateUrlFor } from './tls-diagnosis.ts';
import type { AskAnswers, AskRequest, FederatedAsk, GitWorktree, PairedDevice, Pairing, PortalStatus, Session, SettingsResponse, Settings, SshStatus, TailcatStatus, TempFile } from './types.ts';

/**
 * Single live connection to the daemon, shared by every page.
 *
 * - `connecting` / `online` / `offline`: normal socket lifecycle, with backoff reconnects.
 * - `disconnected`: the computer ended this device's connection (close 4001). The device is
 *   still paired; it reconnects only when the user asks.
 * - `revoked`: the computer removed this device (close 4003 or HTTP 401). The stored
 *   credential is deleted and the device must pair again.
 */
const TOKEN_KEY = 'piCompanionDeviceToken';

/**
 * The paired device's stored credential, if this browser has one. Never throws: a locked-down
 * storage must degrade to "no token" (local console behaviour), not fail the boot.
 */
function storedDeviceToken(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Tunnel mode: re-read on each use so the QR pairing fragment (consumed at boot) activates it. */
function tunnelConfig(): TunnelConfig | null {
  return readTunnelConfig(typeof localStorage === 'undefined' ? null : localStorage);
}

/** Transport for a cross-origin route (tls/portal/ssh): every relative path is sent to that base URL. */
function httpRouteTransport(base: string): RequestTransport {
  return (path, init) => fetch(base + path, init);
}

type Diff = { staged: boolean; text: string; at: number; error?: string; scope?: 'session'; files?: { path: string; untracked: boolean }[]; worktree?: string; branch?: string; worktrees?: GitWorktree[]; warnings?: string[]; loading?: boolean };
type UploadPolicy = { maxUploadMb: number; allowedUploadTypes: string[] };

class Companion {
  booted = $state(false);
  bootError = $state('');
  connectionError = $state('');
  uploadPolicy = $state<UploadPolicy>({ maxUploadMb: 25, allowedUploadTypes: [] });
  /** What this console knows about intercom: whether it answers and which named operators exist. */
  intercomAvailable = $state(false);
  intercomOperators = $state<string[]>([]);
  intercomOperator = $state('');
  /** Optional daemon gateway status (F5); null/empty when the daemon does not report it yet. */
  intercomGatewayActive = $state<boolean | null>(null);
  intercomGatewayError = $state('');
  intercomGatewayAppliedBy = $state('');
  remote = $state(false);
  /** Whether this surface may open/resume sessions: the device's capability, always true locally. */
  sessionsCreate = $state(true);
  /** The daemon-wide switch for headless sessions; it gates the device route only. */
  allowHeadlessSessions = $state(true);
  version = $state('');
  /** Port of the daemon's HTTPS surface, or 0 when it has none. */
  httpsPort = $state(0);
  /**
   * True when the last failure most likely means the browser does not trust this origin's
   * certificate. Set only when the evidence points that way; a dropped network must not
   * send the user to install a CA that changes nothing.
   */
  certificateUntrusted = $state(false);
  token = $state<string | null>(null);
  connection = $state<Connection>('connecting');
  /** Which route this device prefers to try first; `auto` keeps the natural order (direct first). */
  preferredRoute = $state<RoutePreference>('auto');
  /** Routes this client can try right now: the page origin, plus the Tailcat tunnel when configured. */
  routes = $state<Route[]>(localRoutes(null));
  /** Route the last boot actually used, or null before it. */
  usedRoute = $state<RouteKind | null>(null);
  /** Routes probed in the last boot that did not answer. */
  failedRoutes = $state<RouteKind[]>([]);
  /** Set when the boot fell back from the preferred route; null when the preference was honoured. */
  get routeFallback() {
    return routeFallbackFor(this.preferredRoute, this.usedRoute);
  }
  /**
   * The page's origin when the preferred cross-origin route did not answer: the daemon only
   * answers CORS for the origins in its allowlist, so the popover names the origin to add.
   */
  get routeCorsHint(): string | null {
    if (typeof location === 'undefined') return null;
    if (!this.failedRoutes.includes(this.preferredRoute as RouteKind)) return null;
    const route = this.routes.find((entry) => entry.kind === this.preferredRoute) ?? null;
    // The tls route is always the https twin of an allowed origin, so a tls failure is not about
    // the allowlist: the certificate hint owns that case (routeCertificateHint).
    if (!route || route.kind === 'tls') return null;
    return isCrossOriginRoute(route, location.origin) ? location.origin : null;
  }
  /**
   * True when the preferred `tls` route failed and the page is not already served over it: the
   * browser may be rejecting the self-signed certificate (indistinguishable from an unreachable
   * host in JS), so the popover points at the certificate download.
   */
  get routeCertificateHint(): boolean {
    if (typeof location === 'undefined') return false;
    if (!this.failedRoutes.includes(this.preferredRoute as RouteKind)) return false;
    const route = this.routes.find((entry) => entry.kind === this.preferredRoute) ?? null;
    return tlsRouteNeedsTrust(route, location.origin);
  }

  sessions = $state<Session[]>([]);
  usageSnapshots = $state<UsageSnapshot[]>([]);
  devices = $state<PairedDevice[]>([]);
  // Per-session live data. Raw state + reassignment keeps streaming cheap.
  activity = $state.raw<Record<string, ActivityEntry[]>>({});
  files = $state.raw<Record<string, TempFile[]>>({});
  diffs = $state.raw<Record<string, Diff>>({});
  /**
   * Answers to correlating commands (`command.result`), keyed by the `requestId` this console minted.
   *
   * Display only. The daemon relays them to every open companion and never records them as activity
   * (`server/src/main.rs:6463`), because a receipt is a conversation between one console and one
   * bridge — the value that actually took effect arrives in the session snapshot.
   */
  receipts = $state.raw<Record<string, CommandReceipt>>({});
  /** Ids this console minted and is still waiting on, so a neighbour tab's answers are not stored here. */
  private pendingReceipts = new Set<string>();
  private diffRequests = new Map<string, string>();

  private live = new LiveConnection({
    enabled: () => this.booted && this.paired && navigator.onLine !== false,
    create: (): LiveSocket => {
      // Same direct-first policy as effectiveTransport(): LAN when the probe said
      // the page origin serves the daemon, tunnel only otherwise. Emitting a tunnel
      // socket while LAN works detours through the DERP relay (slow) and dies when
      // the phone's WAN is down even though the daemon is one hop away.
      const wsRoute = routeWsUrl(this.activeRoute);
      if (wsRoute) {
        diag('ws', `create route=${this.activeRoute?.kind} url=${wsRoute} remote=${this.remote} token=${this.token ? 'yes' : 'no'}`);
        return this.remote ? new WebSocket(wsRoute, ['pi-companion', 'token.' + this.token]) : new WebSocket(wsRoute);
      }
      const tunnel = this.directUsable === true ? null : tunnelConfig();
      diag('ws', `create tunnel=${tunnel ? tunnel.addr.slice(0, 10) + '…:' + tunnel.port : 'off'} direct=${this.directUsable} remote=${this.remote} token=${this.token ? 'yes' : 'no'}`);
      if (tunnel) return createTunnelSocket(tunnel, { token: this.token ?? '' });
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws/browser';
      return this.remote ? new WebSocket(url, ['pi-companion', 'token.' + this.token]) : new WebSocket(url);
    },
    state: (state) => {
      diag('ws', `state -> ${state}`);
      if (state === 'online') return; // Confirm the workspace snapshot before enabling commands.
      this.connectionEpoch++;
      this.connection = state;
      if (state === 'disconnected' || state === 'revoked') {
        clearTimeout(this.retryTimer);
        this.connectionError = '';
      }
    },
    online: () => {
      diag('ws', 'socket open, confirming snapshot');
      const epoch = this.connectionEpoch;
      void this.refresh().then(() => {
        if (epoch !== this.connectionEpoch) return;
        this.connection = 'online';
        this.connectionError = '';
        this.retryMs = 1000;
        clearTimeout(this.retryTimer);
      }).catch(() => {});
    },
    message: (data) => { try { this.handle(JSON.parse(data)); } catch { /* ignore malformed frames */ } },
    lost: () => {
      diag('ws', `lost: navigator.onLine=${navigator.onLine} connection=${this.connection}`);
      this.connectionError ||= navigator.onLine ? 'Live updates disconnected. Retrying automatically.' : unreachableMessage(false);
      if (this.remote) void this.request('/api/sessions').catch(() => {});
    },
    revoked: () => this.forget()
  });
  /** Highest activity `seq` applied per session; live frames at or below it are replays. */
  private activitySeq = new Map<string, number>();
  /** Live frames that arrived while a session's activity log was being fetched. */
  private activityBuffer = new Map<string, any[]>();
  /**
   * Whether the daemon still holds older activity for a session, and the seq of
   * the oldest entry we have. Ricardo approved: one page ahead, 50 events a page,
   * driven by scroll, end marked by the server.
   *
   * `older` means "the store has more below what I hold", never "history is
   * complete". The log keeps the last 800 entries in RAM, so anything older than
   * that is gone - the page bound is a payload limit, not an archive.
   */
  private activityOlder = new Map<string, boolean>();
  /**
   * Where the next older page begins, per session: the `next_before_offset` the daemon
   * answered with, in bytes, in that session's transcript.
   *
   * Why this replaced `ActivityEntry.id`: `id` is a client counter that starts at 1 in every
   * process (activity.ts:15), not the daemon's `seq`. Using it as a cursor works only while
   * `id` and `seq` happen to track each other, which holds while one refill produces entries in
   * the order the daemon numbered them - and breaks with a second load, or with a
   * `replayActivity` that restarts the counter, at which point the cursor silently points into
   * the wrong region of the history. Two numbers that coincide by accident are not a cursor.
   *
   * A byte offset is one: Pi only appends to the transcript and never rewrites a line, so the
   * byte where a page begins keeps meaning that page. `next_before_offset` is exact by
   * construction, not a guess the client has to adjust; `0` means the walk reached the start of
   * the file, and past that there is nothing to ask for.
   */
  private activityCursor = new Map<string, number>();
  /**
   * The seq to walk back from, for a session whose store answers `hasMore: true` with no byte
   * cursor.
   *
   * A session that was already live when the daemon started never had its transcript read into
   * the store, so no archive frontier is recorded and the tail page comes back with
   * `next_before_offset: null` while honestly saying more exists. Measured on a live CODY session:
   * `hasMore: true`, no cursor, and `before=192` then answered 22 older messages from the store.
   * Without this the walk stopped at the first page and the feed could not scroll back at all.
   */
  private activitySeqCursor = new Map<string, number>();
  /** In-flight guard so a scroll gesture cannot fire two pages at once. */
  private activityLoadingOlder = new Set<string>();
  static readonly ACTIVITY_PAGE = 50;
  private connectionEpoch = 0;
  private retryMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private devicesTimer: ReturnType<typeof setTimeout> | undefined;
  private booting = false;
  /** Tunnel-mode HTTP transport; undefined keeps the plain-fetch path for local/remote. */
  private tunnelTransport: RequestTransport | undefined;
  private tunnelFor: TunnelConfig | null = null;

  /** Current tunnel transport, rebuilt when the stored config appears or changes. */
  private currentTunnelTransport(): RequestTransport | undefined {
    const current = tunnelConfig();
    if (!current) return undefined;
    if (!this.tunnelTransport || this.tunnelFor?.addr !== current.addr || this.tunnelFor?.port !== current.port) {
      this.tunnelTransport = createTunnelTransport(current);
      this.tunnelFor = current;
    }
    return this.tunnelTransport;
  }

  get isAdmin() {
    return !this.remote;
  }

  get paired() {
    return !this.remote || Boolean(this.token);
  }

  session(id: string) {
    return this.sessions.find((session) => session.id === id) ?? null;
  }

  /** Pending questions per live session. They travel in the session snapshot, so late joiners see them. */
  get asks(): Record<string, AskRequest[]> {
    const result: Record<string, AskRequest[]> = {};
    for (const session of this.sessions) {
      if (session.status !== 'ended' && session.asks?.length) result[session.id] = session.asks;
    }
    return result;
  }

  /**
   * The questions other machines are waiting on US to answer, for one session.
   *
   * Kept apart from `pendingAsks`, which counts questions waiting on a peer's session: the two mean
   * opposite things, and only this one asks the human reading to do something -- so only this one
   * may light a badge that says so.
   *
   * Read defensively: a snapshot from a session opened before the field existed does not carry it,
   * and that is «nothing known», not a broken list.
   *
   * **No de-duplication here, and the reason is not an oversight.** The producer keeps them in a
   * `Map` keyed by `peer:ask`, so the same question cannot appear twice; counting the array as given
   * is honest while that holds. Measured 2026-12-15 (ORQ): `buildFederatedPending` maps the values of
   * `replyTracker.listPending()`, whose key for a federated ask IS `${fingerprint}:${ask}`.
   *
   * The day the producer changes store, this is the line to revisit -- not before: a dedupe nobody
   * needs hides the day the field starts arriving twice.
   */
  federatedAsks(id: string): FederatedAsk[] {
    const session = this.session(id);
    return Array.isArray(session?.federatedAsks) ? session.federatedAsks : [];
  }

  pendingAsks(id: string) {
    return this.asks[id]?.length ?? 0;
  }

  /**
   * Resolves the transport for one request: direct LAN when the page origin itself
   * serves the daemon (the QR's URL IS the daemon), the tunnel otherwise. Probing
   * per boot: a phone in the daemon's LAN must not detour through the DERP relay
   * (slow, and unreachable when the phone's WAN is down — e.g. USB tethering),
   * while the same phone off-LAN has only the tunnel. The probe result is cached
   * until a boot failure, so steady-state adds no latency.
   */
  private directUsable: boolean | null = null;
  /** The cross-origin route (tls/portal/ssh) chosen for this session, or null for direct/Tailcat. */
  private activeRoute: Route | null = null;

  private effectiveTransport(): RequestTransport | undefined {
    const base = routeBaseUrl(this.activeRoute);
    if (base) return httpRouteTransport(base);
    if (!tunnelConfig()) return undefined;
    if (this.directUsable === null) return this.currentTunnelTransport(); // first boot: tunnel is the only known-good path
    return this.directUsable ? undefined : this.currentTunnelTransport();
  }

  /** Probes the direct path: does a plain fetch to our own origin answer as the daemon? */
  private async probeDirect(): Promise<boolean> {
    try {
      const response = await fetch('/api/context', { signal: AbortSignal.timeout(DIRECT_PROBE_TIMEOUT_MS), cache: 'no-store' });
      if (!response.ok) return false;
      const body = await response.json() as { remote?: boolean; version?: string };
      return typeof body.remote === 'boolean' && typeof body.version === 'string';
    } catch { return false; }
  }

  /**
   * Probes the Tailcat path: does the stored tunnel answer as the daemon? The timeout is the
   * cold-start budget (the bridge runtime loads before the request can be sent), not the LAN's.
   */
  private async probeTunnel(): Promise<boolean> {
    const config = tunnelConfig();
    if (!config) return false;
    try {
      const body = await workspaceRequest<{ remote?: boolean; version?: string }>(
        '/api/context', {}, TUNNEL_PROBE_TIMEOUT_MS, 'json', createTunnelTransport(config)
      );
      return !!body && typeof body.remote === 'boolean' && typeof body.version === 'string';
    } catch { return false; }
  }

  /** Probes a cross-origin route (tls/portal/ssh) with the daemon's cheap health endpoint. */
  private async probeHttpRoute(route: Route): Promise<boolean> {
    const url = routeHealthUrl(route);
    if (!url) return false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DIRECT_PROBE_TIMEOUT_MS), cache: 'no-store' });
      if (!response.ok) return false;
      const body = await response.json() as { ok?: boolean };
      return body.ok === true;
    } catch { return false; }
  }

  /**
   * The same page over the daemon's HTTPS surface, or null when there is nothing to link
   * to. Only offered from a plain-HTTP page: on HTTPS the link would be a no-op, and on
   * the tunnel the address is not the daemon's.
   */
  get httpsLink(): string | null {
    if (typeof location === 'undefined') return null;
    return httpsLinkFor(location.href, this.httpsPort);
  }

  /** Where to download the certificate that would fix an untrusted one, if that applies. */
  get certificateUrl(): string | null {
    if (!this.certificateUntrusted) return null;
    if (typeof location === 'undefined') return null;
    return certificateUrlFor(location.href);
  }

  async boot() {
    if (this.booting || (this.booted && !this.bootError)) return;
    this.booting = true;
    this.connection = 'connecting';
    clearTimeout(this.retryTimer);
    try {
      // The device's preferred route is a client-side choice (localStorage); re-read it so a
      // change made in another tab is honoured.
      this.preferredRoute = readPreferredRoute(typeof localStorage === 'undefined' ? null : localStorage);
      this.activeRoute = null;
      diag('boot', `start #${diagSeq()} tunnel=${JSON.stringify(tunnelConfig())} direct=${this.directUsable} preferred=${this.preferredRoute}`);
      // Route selection: try the preferred route first (the natural order for `auto`: the page's
      // own origin first, the LAN never detours through a relay), and keep the first one that
      // answers. A preferred route that does not answer falls back to the next one and the UI
      // says so; the stored preference is never changed behind the user's back.
      this.routes = localRoutes(tunnelConfig());
      const candidates = routeAttempts(this.routes, this.preferredRoute);
      const failed: RouteKind[] = [];
      let chosen: RouteKind | null = null;
      for (const route of candidates) {
        const ok = route.kind === 'direct' ? await this.probeDirect() : await this.probeTunnel();
        diag('boot', `route probe ${route.kind} -> ${ok}`);
        if (ok) {
          chosen = route.kind;
          break;
        }
        failed.push(route.kind);
      }
      this.failedRoutes = failed;
      this.usedRoute = chosen;
      // Nothing answered: keep the first candidate so the context request below fails with the
      // real transport error (an untrusted certificate is told apart from an unreachable server).
      this.directUsable = chosen !== null ? chosen === 'direct' : candidates[0]?.kind === 'direct';
      // The tunnel needs the vendored runtime on the device. Warm it whenever it is
      // configured, not only on the LAN: a phone whose default network is mobile data
      // fails the direct probe and would otherwise never cache it, and the tunnel
      // cannot fetch it from an origin it has left. Warming is best-effort.
      if (tunnelConfig()) void warmRuntimeCache();
      // No explicit timeout: workspaceRequest already gives tunnel transports 30s and
      // direct requests 10s. Pinning the LAN value here aborts a cold tunnel boot, whose
      // runtime load runs through the relay before this request is even sent.
      // The device token has to ride the context request. `remote_context` answers
      // `sessionsCreate` from the bearer's device record (server/src/main.rs), and without the
      // header it answers false: reading the token only after this call left every device
      // booting with the capability denied even when the daemon had granted it.
      const storedToken = storedDeviceToken();
      const contextHeaders: RequestInit = storedToken
        ? { headers: { authorization: 'Bearer ' + storedToken } }
        : {};
      const context = await workspaceRequest<{ remote: boolean; version: string; uploadPolicy?: UploadPolicy; tailcatStatus?: TailcatStatus; httpsPort?: number; sessionsCreate?: boolean; allowHeadlessSessions?: boolean; intercom?: unknown; routes?: unknown }>('/api/context', contextHeaders, undefined, 'json', this.effectiveTransport());
      if (this.directUsable === false && tunnelConfig()) {
        // Tunnel worked: re-probe direct on the next boot (the phone may have moved).
        this.directUsable = null;
      }
      diag('boot', `context ok remote=${context.remote} version=${context.version}`);
      if (!context || typeof context.remote !== 'boolean' || typeof context.version !== 'string') {
        throw new WorkspaceConnectionError('This address is not responding as a Gentle Companion workspace. Check the current tunnel URL.');
      }
      this.setUploadPolicy(context.uploadPolicy);
      this.applyIntercom(context.intercom);
      this.remote = context.remote;
      // Absent means an older daemon that did not gate anything: do not disable the controls.
      this.sessionsCreate = context.sessionsCreate !== false;
      this.allowHeadlessSessions = context.allowHeadlessSessions !== false;
      this.version = context.version;
      this.token = this.remote ? storedToken : null;
      if (context.tailcatStatus && typeof context.tailcatStatus.running === 'boolean') this.onTailcatUpdate?.(context.tailcatStatus);
      this.httpsPort = typeof context.httpsPort === 'number' && context.httpsPort > 0 ? context.httpsPort : 0;
      // F2: the daemon lists its tunnels (only for a device with a valid token; a local console
      // is direct by definition, so the list is only offered to a remote client). A preferred
      // cross-origin tunnel is probed now that the context told us it exists: if it answers, the
      // rest of the session goes through it; if not, the route that answered stays and the
      // popover says why.
      const serverRoutes = this.remote ? parseRoutes(context.routes) : [];
      this.routes = mergeRoutes(tunnelConfig(), serverRoutes);
      if (this.remote && this.preferredRoute !== 'auto' && this.preferredRoute !== 'direct' && this.preferredRoute !== 'tailcat') {
        const preferred = this.routes.find((route) => route.kind === this.preferredRoute);
        if (preferred && routeBaseUrl(preferred) && preferred.available && chosen !== preferred.kind) {
          const ok = await this.probeHttpRoute(preferred);
          diag('boot', `route probe ${preferred.kind} -> ${ok}`);
          if (ok) {
            this.activeRoute = preferred;
            this.directUsable = false;
            this.usedRoute = preferred.kind;
          } else {
            failed.push(preferred.kind);
            this.failedRoutes = [...failed];
          }
        }
      }
      this.bootError = '';
      this.connectionError = '';
      this.certificateUntrusted = false;
      this.booted = true;
    } catch (error) {
      diag('boot', `context FAILED: ${error instanceof Error ? error.message : String(error)}`);
      this.certificateUntrusted = looksLikeUntrustedCertificate({
        protocol: typeof location === 'undefined' ? '' : location.protocol,
        transportFailure: error instanceof WorkspaceConnectionError && error.transportFailure,
        online: navigator.onLine !== false,
        httpsPort: this.httpsPort || (typeof location !== 'undefined' && location.protocol === 'https:' ? Number(location.port) : 0)
      });
      if (this.certificateUntrusted) diag('boot', 'failure looks like an untrusted certificate');
      this.bootError = error instanceof Error ? error.message : unreachableMessage();
      this.unavailable(this.bootError);
      this.booted = true;
      return;
    } finally {
      this.booting = false;
    }
    if (!this.paired) return;
    try {
      await this.refresh();
      if (this.paired) this.connect();
    } catch { /* request() exposes connection errors and schedules recovery */ }
  }

  private scheduleRetry() {
    clearTimeout(this.retryTimer);
    if (!navigator.onLine || this.connection === 'disconnected' || this.connection === 'revoked') return;
    this.retryTimer = setTimeout(() => {
      if (this.bootError) void this.boot();
      else if (this.paired) this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, 15_000);
  }

  private unavailable(message: string) {
    if (this.connection === 'disconnected' || this.connection === 'revoked') return;
    // The phone may have moved between LAN and mobile: forget the direct-path probe
    // so the next boot re-evaluates instead of retrying a dead path forever.
    this.directUsable = null;
    this.activeRoute = null;
    this.connectionError = message;
    this.connection = 'offline';
    this.connectionEpoch++;
    this.live.stop();
    this.scheduleRetry();
  }

  networkOffline() {
    if (this.connection === 'disconnected' || this.connection === 'revoked') return;
    this.unavailable(unreachableMessage(false));
  }

  async request<T>(path: string, init: RequestInit = {}, timeoutMs?: number, responseType: 'json' | 'blob' = 'json'): Promise<T> {
    const headers = new Headers(init.headers);
    const token = this.token;
    if (this.remote && token) headers.set('authorization', 'Bearer ' + token);
    try {
      return await workspaceRequest<T>(path, { ...init, headers }, timeoutMs, responseType, this.effectiveTransport());
    } catch (error) {
      diag('req', `${path} FAILED: ${error instanceof Error ? error.message : String(error)}`);
      if (isCredentialRefusal(error) && this.remote && this.token === token && path !== '/api/pairing/claim') this.forget();
      else if (error instanceof WorkspaceConnectionError) this.unavailable(error.message);
      else if (error instanceof ApiError && error.status === 403 && path === '/api/sessions') {
        this.unavailable('The workspace denied this connection (HTTP 403). Open the current device URL and check the daemon’s allowed origins and device permissions.');
      }
      throw error;
    }
  }

  async refresh() {
    await Promise.all([this.refreshSessions(), this.refreshDevices()]);
    await Promise.all([
      ...Object.keys(this.files).filter((id) => this.session(id)).map((id) => this.refreshFiles(id)),
      // Catch up on anything said while this device was offline, asleep or closed.
      ...[...this.activitySeq.keys()].filter((id) => this.session(id)).map((id) => this.loadActivity(id).catch(() => {}))
    ]);
  }

  /**
   * Load a session's recent activity from the daemon. Called when a session is opened and
   * after every (re)connect, so the feed survives reloads, closed tabs and dropped sockets.
   */
  async loadActivity(sessionId: string) {
    if (this.activityBuffer.has(sessionId)) return;
    this.activityBuffer.set(sessionId, []);
    if (!this.activitySeq.has(sessionId)) this.activitySeq.set(sessionId, 0);
    try {
      // Ask for one page rather than the whole log: measured at 640 KB and 800
      // messages on a long session. The daemon answers a request without `limit`
      // exactly as before, so an older daemon still works.
      // `first_seq` is deliberately not read: a page read from the archive has no `seq` to
      // report and the field is absent there, not zero. Presence is the thing to look for, and
      // nothing here needs it - the cursor below carries the continuity.
      const log = await this.request<{
        seq: number; messages: unknown[]; hasMore?: boolean; oldestSeq?: number | null; next_before_offset?: number;
      }>('/api/sessions/' + encodeURIComponent(sessionId) + '/activity?limit=' + Companion.ACTIVITY_PAGE);
      if (!log || !Array.isArray(log.messages)) return;
      const fresh = replayActivity(log.messages);
      // Only a non-empty answer is evidence about history. An empty one can mean the
      // daemon restarted and its in-memory store forgot the session, not that the
      // session began here, so it must not clear the "older available" flag - nor the
      // cursor, which would claim the walk had reached the start of the file.
      if (fresh.length > 0) {
        // The cursor rule lives in activity-cursor.ts: the store is walked by `seq` first (the
        // page carries `first_seq`), and only an archive answer (no `first_seq`) hands over the
        // byte cursor. See the module header for the gap this closes.
        const adopted = adoptActivityCursor({ byte: this.activityCursor.get(sessionId) ?? null }, log);
        if (adopted.byte !== null) this.activityCursor.set(sessionId, adopted.byte);
        if (adopted.seq !== null) this.activitySeqCursor.set(sessionId, adopted.seq);
        else this.activitySeqCursor.delete(sessionId);
        this.activityOlder.set(sessionId, adopted.older);
      }
      // Never take away what is already rendered: a refetch adds. See activity-merge.ts.
      // A refetch brings newer entries at the bottom: if the window is full, the oldest are the
      // ones further from what the reader is looking at.
      let entries = mergeActivityById(this.activity[sessionId] ?? [], fresh, MAX_ENTRIES, 'oldest');
      // Likewise the sequence: an empty answer reports seq 0 because the daemon is new,
      // and adopting that would make live messages from its fresh counter look newer
      // than they are.
      let seq = fresh.length > 0 ? Number(log.seq) || 0 : this.activitySeq.get(sessionId) ?? 0;
      for (const message of this.activityBuffer.get(sessionId) ?? []) {
        if (typeof message.seq === 'number' && message.seq <= seq) continue;
        entries = reduceBridgeMessage(entries, message);
        if (typeof message.seq === 'number') seq = message.seq;
      }
      this.activitySeq.set(sessionId, seq);
      this.activity = { ...this.activity, [sessionId]: entries };
    } finally {
      this.activityBuffer.delete(sessionId);
    }
  }

  /**
   * Prepend one page of older activity, walking the transcript by file offset. The gesture that
   * decides how many pages this may fetch lives in the page (backfill.ts); this is one page.
   *
   * Returns false when the fetch produced nothing, which is what stops a backfill chain: either
   * the daemon has no more archive for this session, or a page came back empty. It is not an
   * error, and it is not retried - a page that failed to arrive has failed.
   */
  async loadOlderActivity(sessionId: string): Promise<boolean> {
    // Someone else is already fetching this session. Not a page produced, so the chain stops
    // rather than spinning on a fetch another gesture owns.
    if (this.activityLoadingOlder.has(sessionId)) return false;
    if (this.activityOlder.get(sessionId) !== true) return false;
    const current = this.activity[sessionId];
    if (!current || current.length === 0) return false;
    this.activityLoadingOlder.add(sessionId);
    try {
      // A byte offset, not `before=<seq>`: `before` names a position in the daemon's in-memory
      // counter, which `merge_delta` can renumber, and it stops at the frontier of the store.
      // With no cursor stored yet the parameter is omitted, and the daemon answers its default
      // page - the tail - which is what the first gesture after an open gets.
      const cursorParam = activityCursorParam({
        byte: this.activityCursor.get(sessionId) ?? null,
        seq: this.activitySeqCursor.get(sessionId) ?? null,
      });
      const params = ['limit=' + Companion.ACTIVITY_PAGE];
      if (cursorParam !== '') params.unshift(cursorParam);
      const page = await this.request<{
        seq: number; messages: unknown[]; hasMore?: boolean; next_before_offset?: number; oldestSeq?: number;
      }>('/api/sessions/' + encodeURIComponent(sessionId) + '/activity?' + params.join('&'));
      if (!page || !Array.isArray(page.messages) || page.messages.length === 0) {
        this.activityOlder.set(sessionId, false);
        return false;
      }
      const older = replayActivity(page.messages);
      // Where this page begins, in bytes. `undefined` means a daemon that cannot say, and such a
      // page cannot be walked: the next request would ask the same question again and prepend the
      // same entries a second time. Stop rather than repeat it.
      // `0` is the start of the file: nothing exists before byte 0, so the walk is over whatever
      // `hasMore` says. The daemon already refuses to claim more from offset 0; stating it here too
      // costs one comparison and keeps a daemon that ever disagreed from asking for a page that
      // cannot exist.
      // Prepend, and let the merge do it: it keeps what is already rendered and only adds what is
      // not (activity-merge.ts). A page that overlaps what we hold costs nothing here; a page
      // that replaced the feed would lose the reader's place.
      // Paging back brings OLDER entries at the top, so the window gives way at the bottom: the
      // newest are the ones the reader already scrolled past to get here. Dropping the other end
      // would throw away the page just fetched before it could be read, and the walk would go
      // nowhere while claiming to work.
      this.activity = { ...this.activity, [sessionId]: mergeActivityById(older, current, MAX_ENTRIES, 'newest') };
      const adopted = adoptActivityCursor({ byte: this.activityCursor.get(sessionId) ?? null }, page);
      if (adopted.byte !== null) this.activityCursor.set(sessionId, adopted.byte);
      if (adopted.seq !== null) this.activitySeqCursor.set(sessionId, adopted.seq);
      else this.activitySeqCursor.delete(sessionId);
      this.activityOlder.set(sessionId, adopted.older);
      return adopted.older;
    } finally {
      this.activityLoadingOlder.delete(sessionId);
    }
  }

  /** Whether more older activity can still be requested for a session. */
  hasOlderActivity(sessionId: string): boolean {
    return this.activityOlder.get(sessionId) === true;
  }

  async refreshSessions() {
    const result = await this.request<{ sessions: Session[]; usageSnapshots?: UsageSnapshot[] }>('/api/sessions');
    if (!result || !Array.isArray(result.sessions)) {
      const error = new WorkspaceConnectionError('The workspace returned an invalid session list. Check the tunnel URL and retry.');
      this.unavailable(error.message);
      throw error;
    }
    this.sessions = sortSessions(result.sessions);
    this.usageSnapshots = retainUsageSnapshots(
      Array.isArray(result.usageSnapshots) ? result.usageSnapshots : this.usageSnapshots,
      this.sessions, this.remote
    );
  }

  async refreshDevices() {
    if (!this.isAdmin) return;
    const result = await this.request<{ devices: PairedDevice[] }>('/api/devices');
    if (!result || !Array.isArray(result.devices)) {
      const error = new WorkspaceConnectionError('The workspace returned an invalid device list. Check the tunnel URL and retry.');
      this.unavailable(error.message);
      throw error;
    }
    this.devices = result.devices;
  }

  private dropSession(sessionId: string) {
    this.sessions = this.sessions.filter((session) => session.id !== sessionId);
    const { [sessionId]: _activity, ...activity } = this.activity;
    const { [sessionId]: _files, ...files } = this.files;
    const { [sessionId]: _diffs, ...diffs } = this.diffs;
    this.activity = activity;
    this.activitySeq.delete(sessionId);
    this.files = files;
    this.diffs = diffs;
  }

  /** Archive only the daemon's ended-session record; never Pi's local history. */
  async archiveSession(sessionId: string) {
    const session = this.session(sessionId);
    if (!session || session.status !== 'ended') throw new Error('Only ended sessions can be archived.');
    await this.request('/api/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    this.dropSession(sessionId);
  }

  private setUploadPolicy(policy?: UploadPolicy) {
    if (!policy || !Number.isFinite(policy.maxUploadMb) || policy.maxUploadMb < 1 || policy.maxUploadMb > 100 || !Array.isArray(policy.allowedUploadTypes) || !policy.allowedUploadTypes.every((type) => typeof type === 'string')) return;
    this.uploadPolicy = { maxUploadMb: policy.maxUploadMb, allowedUploadTypes: [...policy.allowedUploadTypes] };
  }

  async refreshUploadPolicy() {
    const context = await this.request<{ uploadPolicy?: UploadPolicy; sessionsCreate?: boolean; allowHeadlessSessions?: boolean; intercom?: unknown }>('/api/context');
    this.setUploadPolicy(context.uploadPolicy);
    if (typeof context.sessionsCreate === 'boolean') this.sessionsCreate = context.sessionsCreate;
    if (typeof context.allowHeadlessSessions === 'boolean') this.allowHeadlessSessions = context.allowHeadlessSessions;
    this.applyIntercom(context.intercom);
    return this.uploadPolicy;
  }

  /** The context is the source for intercom; the daemon only signals changes (`intercom.update`). */
  private applyIntercom(raw: unknown) {
    const context = intercomContext(raw);
    this.intercomAvailable = context.available;
    this.intercomOperators = context.operators;
    this.intercomOperator = context.defaultOperator;
    this.intercomGatewayActive = context.gatewayActive;
    this.intercomGatewayError = context.gatewayError;
    this.intercomGatewayAppliedBy = context.gatewayAppliedBy;
  }

  async refreshFiles(sessionId: string) {
    const result = await this.request<{ files: TempFile[] }>(
      '/api/sessions/' + encodeURIComponent(sessionId) + '/files'
    );
    if (!result || !Array.isArray(result.files)) {
      const error = new WorkspaceConnectionError('The workspace returned an invalid file list. Check the tunnel URL and retry.');
      this.unavailable(error.message);
      throw error;
    }
    this.files = { ...this.files, [sessionId]: result.files };
  }

  /**
   * Stores the route this device tries first and re-evaluates the transport now. `auto` restores
   * the natural order (direct first). The preference is per device and never travels to the
   * daemon: the server does not know which route a client prefers.
   */
  setPreferredRoute(preference: RoutePreference) {
    const next = isRoutePreference(preference) ? preference : 'auto';
    if (next === this.preferredRoute) return;
    this.preferredRoute = next;
    writePreferredRoute(typeof localStorage === 'undefined' ? null : localStorage, next);
    diag('route', `preferred -> ${next}`);
    // Forget the last choice and boot again so the new order is actually probed.
    this.directUsable = null;
    this.activeRoute = null;
    this.booted = false;
    this.bootError = '';
    this.live.stop();
    void this.boot();
  }

  connect() {
    clearTimeout(this.retryTimer);
    if (!navigator.onLine) return this.networkOffline();
    this.live.start();
  }

  reconnect() {
    clearTimeout(this.retryTimer);
    this.retryMs = 1000;
    if (this.bootError || !this.booted) void this.boot();
    else this.live.reconnect();
  }

  watchConnectivity() {
    const resume = () => {
      if (document.visibilityState !== 'visible' || this.connection === 'disconnected' || this.connection === 'revoked') return;
      if (this.bootError || !this.booted || this.connection === 'offline') this.reconnect();
      else this.live.resume();
    };
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
      this.live.stop();
      clearTimeout(this.retryTimer);
      clearTimeout(this.devicesTimer);
    };
  }

  /** Drop this device's credential (revoked or explicitly unpaired). */
  forget() {
    if (!this.remote) return;
    localStorage.removeItem(TOKEN_KEY);
    this.token = null;
    this.connection = 'revoked';
    this.connectionError = '';
    clearTimeout(this.retryTimer);
    this.live.revoke();
    this.sessions = [];
    this.usageSnapshots = [];
  }

  /** Observer for session snapshot changes (device notifications hook in here). */
  onSessionChange?: (previous: Session, next: Session) => void;
  /** Observer for tailcat tunnel status changes (live green/red/amber indicator). */
  onTailcatUpdate?: (status: TailcatStatus) => void;
  /** Observer for portal tunnel status changes (same four-state indicator, own relay). */
  onPortalUpdate?: (status: PortalStatus) => void;
  /** Observer for SSH tunnel status changes (same four-state indicator, a host of your own). */
  onSshUpdate?: (status: SshStatus) => void;
  /** Observer for one pushed federated event, already projected by the peer's daemon. */
  onFederatedEvent?: (frame: { peer: string; session: string; message: unknown }) => void;
  /** Observer for a federated channel that closed, with the reason the daemon gave. */
  onFederatedClosed?: (frame: { peer: string; session: string; reason: string }) => void;
  /** Observer for `rooms.update`: a signal with no content, the rooms page re-reads with its operator. */
  onRoomsUpdate?: () => void;

  private handle(message: any) {
    switch (message.type) {
      case 'usage.snapshot':
        this.usageSnapshots = retainUsageSnapshots(this.usageSnapshots, [message.session as UsageSnapshot], this.remote);
        break;
      case 'session.register': {
        const next = message.session as Session;
        const others = this.sessions.filter((session) => session.id !== next.id);
        this.sessions = sortSessions(this.remote && !next.remoteEnabled ? others : [...others, next]);
        this.usageSnapshots = retainUsageSnapshots(this.usageSnapshots, [next], this.remote);
        break;
      }
      case 'session.removed':
        this.dropSession(message.sessionId);
        break;
      case 'session.update': {
        const patch = message.patch ?? {};
        const known = this.sessions.some((session) => session.id === message.sessionId);
        if (this.remote && patch.remoteEnabled === true && !known) {
          void this.refreshSessions().catch(() => {});
          break;
        }
        const previous = this.sessions.find((session) => session.id === message.sessionId);
        if (previous) {
          const next = { ...previous, ...patch };
          this.onSessionChange?.(previous, next);
          this.usageSnapshots = retainUsageSnapshots(this.usageSnapshots, [next], this.remote);
        } else if (patch.remoteEnabled === false && this.remote) {
          this.usageSnapshots = this.usageSnapshots.filter(snapshot => snapshot.id !== message.sessionId);
        }
        this.sessions = sortSessions(
          this.sessions
            .map((session) => (session.id === message.sessionId ? { ...session, ...patch } : session))
            .filter((session) => !this.remote || session.remoteEnabled)
        );
        break;
      }
      case 'resync':
        // This socket fell behind and the daemon dropped frames; re-read the snapshots so a
        // missed question or status change shows up now instead of at the next reconnect.
        // The context is re-read too: a device's create/resume capability lives there, and the
        // daemon announces a capability flip with this message because `devices.update` never
        // reaches a device socket (`visible_to_device` in server/src/main.rs).
        void this.refresh().catch(() => {});
        void this.refreshUploadPolicy().catch(() => {});
        break;
      case 'files.update':
        this.files = { ...this.files, [message.sessionId]: message.files };
        break;
      case 'devices.update':
        // Several sockets can open/close at once; coalesce refreshes. A paired device has no
        // device list (`refreshDevices` returns early when not admin) and learns its own
        // `sessionsCreate`/`allowHeadlessSessions` from `/api/context`, so a capability flipped on
        // the local console must re-read the context too, or the open device keeps the button
        // disabled until it reloads.
        clearTimeout(this.devicesTimer);
        this.devicesTimer = setTimeout(() => {
          void this.refreshDevices().catch(() => {});
          void this.refreshUploadPolicy().catch(() => {});
        }, 150);
        break;
      case 'intercom.update':
        // The daemon announces that the named operators (or the default) changed; the context is
        // the source, so re-read it. Coalesced with the same timer `devices.update` uses.
        void this.refreshUploadPolicy().catch(() => {});
        break;
      case 'rooms.update':
        // Signal only: the daemon never broadcasts entry content (that would cross ACLs). The
        // rooms page re-reads with the operator it has selected.
        this.onRoomsUpdate?.();
        break;
      case 'tailcat.update':
        const status = message.status as TailcatStatus;
        if (status && typeof status.running === 'boolean') this.onTailcatUpdate?.(status);
        break;
      case 'portal.update':
        const portal = message.status as PortalStatus;
        if (portal && typeof portal.running === 'boolean') this.onPortalUpdate?.(portal);
        break;
      case 'ssh.update':
        const ssh = message.status as SshStatus;
        if (ssh && typeof ssh.running === 'boolean') this.onSshUpdate?.(ssh);
        break;
      case 'federated.event':
        // The daemon watches the peer and pushes; the frame carries the same projected event the
        // GET would have returned, so the feed's own reducer handles it.
        this.onFederatedEvent?.({
          peer: String(message.peer ?? ''),
          session: String(message.session ?? ''),
          message: message.message
        });
        break;
      case 'federated.closed':
        this.onFederatedClosed?.({
          peer: String(message.peer ?? ''),
          session: String(message.session ?? ''),
          reason: String(message.reason ?? '')
        });
        break;
      case 'bridge.event':
        this.handleBridge(message.sessionId, message.message);
        break;
    }
  }

  private handleBridge(sessionId: string, inner: any) {
    if (!sessionId || !inner) return;
    // Before the activity reducer: a receipt is an answer to one console's command, not something
    // that happened in the session, and it must not become a feed entry.
    const correlated = commandReceipt(inner);
    if (correlated) {
      // The daemon relays every browser's results to every browser; an answer to another console's
      // command is not state this tab may hold, and keeping it would grow this map forever.
      if (this.pendingReceipts.delete(correlated.requestId)) {
        this.receipts = { ...this.receipts, [correlated.requestId]: correlated.receipt };
      }
      return;
    }
    if (inner.type === 'git.diff') {
      const expected = this.diffRequests.get(sessionId);
      if (expected && inner.requestId && inner.requestId !== expected) return;
      const error = typeof inner.error === 'string' ? inner.error : undefined;
      const previous = this.diffs[sessionId];
      this.diffs = { ...this.diffs, [sessionId]: { staged: Boolean(inner.staged), text: inner.diff ?? '', at: Date.now(), error,
        worktree: typeof inner.worktree === 'string' ? inner.worktree : previous?.worktree,
        branch: typeof inner.branch === 'string' ? inner.branch : undefined,
        worktrees: Array.isArray(inner.worktrees) ? inner.worktrees : previous?.worktrees,
        files: Array.isArray(inner.files) ? inner.files : undefined,
        scope: inner.scope === 'session' ? 'session' : undefined,
        warnings: Array.isArray(inner.warnings) ? inner.warnings : [], loading: false } };
      if (error) toasts.show(error, 'error');
      return;
    }
    if (typeof inner.seq === 'number') {
      const pending = this.activityBuffer.get(sessionId);
      if (pending) { pending.push(inner); return; }
      if (inner.seq <= (this.activitySeq.get(sessionId) ?? 0)) return;
      this.activitySeq.set(sessionId, inner.seq);
    }
    const current = this.activity[sessionId] ?? [];
    const next = reduceBridgeMessage(current, inner);
    if (next !== current) this.activity = { ...this.activity, [sessionId]: next };
  }

  requestDiff(sessionId: string, staged: boolean, worktree?: string): boolean {
    const requestId = crypto.randomUUID();
    this.diffRequests.set(sessionId, requestId);
    if (!this.send(sessionId, { type: 'git_diff', staged, worktree, requestId })) { this.diffRequests.delete(sessionId); return false; }
    const previous = this.diffs[sessionId];
    this.diffs = { ...this.diffs, [sessionId]: { staged, text: '', at: Date.now(), worktree: worktree ?? previous?.worktree,
      branch: previous?.worktree === worktree ? previous?.branch : undefined, worktrees: previous?.worktrees, loading: true } };
    return true;
  }

  /**
   * Send a control frame: a flat object, not the `{ sessionId, command }` envelope.
   *
   * Federated watch frames name a peer and a session of that peer, so they have no local session
   * to address. Keeping them out of `send()` also keeps that method's read-only guard, which is
   * about this daemon's sessions and does not apply to another machine's.
   */
  sendControl(payload: Record<string, unknown>): boolean {
    if (this.connection !== 'online') return false;
    return this.live.send(JSON.stringify(payload));
  }

  send(sessionId: string, command: Record<string, unknown>, requestId?: string) {
    const session = this.session(sessionId);
    if ((session?.readOnly || session?.automationId) && command.type !== 'ask_answer' && command.type !== 'ask_cancel') return false;
    if (this.connection !== 'online') return false;
    // `requestId` travels beside `sessionId`, never inside `command`: the daemon reads it from the
    // envelope and hands it to the bridge (`server/src/main.rs:6332`), which is what turns the answer
    // into `command.result`. Nested inside `command` nobody reads it, and a refusal arrives as an
    // uncorrelated notice instead of an answer to this console.
    const envelope = requestId ? { sessionId, requestId, command } : { sessionId, command };
    if (!this.live.send(JSON.stringify(envelope))) return false;
    if (requestId) this.pendingReceipts.add(requestId);
    return true;
  }

  /** Forget one receipt once its control read it, so the map cannot grow for the life of the tab. */
  clearReceipt(requestId: string) {
    if (!(requestId in this.receipts)) return;
    const { [requestId]: _consumed, ...rest } = this.receipts;
    this.receipts = rest;
  }

  prompt(sessionId: string, text: string, steer: boolean) {
    // The daemon echoes the message into every companion's feed (including this one).
    return this.send(sessionId, { type: steer ? 'steer' : 'prompt', text });
  }

  /** Drop an ask locally right away; the bridge's session.update confirms it. */
  private withoutAsk(sessionId: string, requestId: string) {
    this.sessions = this.sessions.map((session) =>
      session.id === sessionId ? { ...session, asks: (session.asks ?? []).filter((ask) => ask.requestId !== requestId) } : session
    );
  }

  answer(sessionId: string, requestId: string, answers: AskAnswers) {
    if (!this.send(sessionId, { type: 'ask_answer', requestId, answers })) return false;
    this.withoutAsk(sessionId, requestId);
    return true;
  }

  dismissAsk(sessionId: string, requestId: string) {
    if (!this.send(sessionId, { type: 'ask_cancel', requestId })) return false;
    this.withoutAsk(sessionId, requestId);
    return true;
  }

  async upload(sessionId: string, file: File) {
    const session = this.session(sessionId);
    if (session?.readOnly || session?.automationId) throw new Error('Automation sessions do not accept uploads.');
    const data = new FormData();
    data.append('file', file);
    const uploaded = await this.request<TempFile>('/api/sessions/' + encodeURIComponent(sessionId) + '/files', { method: 'POST', body: data }, 60_000);
    if (!uploaded || typeof uploaded.id !== 'string' || typeof uploaded.name !== 'string' || typeof uploaded.path !== 'string' || typeof uploaded.size !== 'number') {
      throw new Error('The workspace could not confirm this upload. Check Shared files before uploading again.');
    }
    // A successful upload must not become a failed/duplicate upload if the follow-up list refresh fails.
    this.files = { ...this.files, [sessionId]: [...(this.files[sessionId] ?? []).filter((file) => file.id !== uploaded.id), uploaded] };
    void this.refreshFiles(sessionId).catch(() => {});
    return uploaded;
  }

  async downloadFile(sessionId: string, file: TempFile) {
    const blob = await this.request<Blob>('/api/sessions/' + encodeURIComponent(sessionId) + '/files/' + encodeURIComponent(file.id), {}, 60_000, 'blob');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    // Give mobile browsers time to start consuming the object URL.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /**
   * Ask the daemon to copy a file the agent mentioned into the session's shared files. Call only
   * after the person confirmed; the daemon still enforces its own scope (working directory and
   * shared temp folder, mentioned by the agent, no credential files).
   */
  async bridgeFile(sessionId: string, reference: string) {
    const file = await this.request<TempFile>('/api/sessions/' + encodeURIComponent(sessionId) + '/bridge/file', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reference })
    }, 60_000);
    if (!file || typeof file.id !== 'string' || typeof file.name !== 'string' || typeof file.size !== 'number') {
      throw new Error('The workspace could not confirm this file. Check Shared files before trying again.');
    }
    this.files = { ...this.files, [sessionId]: [...(this.files[sessionId] ?? []).filter((existing) => existing.id !== file.id), file] };
    void this.refreshFiles(sessionId).catch(() => {});
    return file;
  }

  /** Mint an expiring link that relays to a localhost server the agent mentioned. */
  async bridgeEndpoint(sessionId: string, url: string) {
    const endpoint = await this.request<{ origin: string; path: string; expiresAt: number; leaseSeconds?: number }>('/api/sessions/' + encodeURIComponent(sessionId) + '/bridge/endpoint', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url })
    }, 15_000);
    if (!endpoint || typeof endpoint.path !== 'string' || !endpoint.path.startsWith('/bridge/') || typeof endpoint.origin !== 'string') {
      throw new Error('The workspace returned an invalid bridge link.');
    }
    return endpoint;
  }

  /** Tell the daemon an open preview is still there, so its short lease does not run out. */
  async bridgeRenew(sessionId: string, path: string) {
    await this.request('/api/sessions/' + encodeURIComponent(sessionId) + '/bridge/endpoint/renew', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path })
    }, 10_000);
  }

  /** End a relay link when its preview closes. Only the device or console that opened it can. */
  async bridgeRevoke(sessionId: string, path: string) {
    await this.request('/api/sessions/' + encodeURIComponent(sessionId) + '/bridge/endpoint/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path })
    }, 10_000);
  }

  async removeFile(sessionId: string, fileId: string) {
    await this.request(
      '/api/sessions/' + encodeURIComponent(sessionId) + '/files/' + encodeURIComponent(fileId),
      { method: 'DELETE' }
    );
    await this.refreshFiles(sessionId);
  }

  /**
   * Mint a pairing invitation.
   *
   * The body always carries `sessionsCreate`, including `false`: the daemon defaults the field to
   * false for an empty body, and an explicit value states the console's choice instead of relying
   * on that default (see `start_pairing`). The response echoes the value it stored on the invite.
   */
  startPairing(sessionsCreate = false) {
    return this.request<Pairing>('/api/pairing/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionsCreate: Boolean(sessionsCreate) })
    });
  }

  async claim(source: { invite: string } | { code: string }, deviceName: string) {
    const result = await this.request<{ token: string; tunnelAddr?: string; tunnelPort?: number }>('/api/pairing/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...source, deviceName })
    });

    localStorage.setItem(TOKEN_KEY, result.token);
    this.token = result.token;
    // The claim response carries the tunnel coordinates (feature tailcat-client S3):
    // store them so this device can fall back to the tunnel after leaving the LAN,
    // whether it paired via the QR fragment or by typing the URL directly.
    if (result.tunnelAddr) {
      try {
        localStorage.setItem(TUNNEL_ADDR_KEY, result.tunnelAddr);
        localStorage.setItem(TUNNEL_PORT_KEY, String(result.tunnelPort ?? DEFAULT_TUNNEL_PORT));
        diag('pair', `tunnel stored ${result.tunnelAddr.slice(0, 10)}…:${result.tunnelPort ?? DEFAULT_TUNNEL_PORT}`);
      } catch { /* storage blocked: LAN-only */ }
    }
    // Re-evaluate the transport now that the tunnel may exist.
    this.directUsable = null;
    await this.refresh().catch(() => {});
    this.reconnect();
  }

  async revokeDevice(id: string) {
    await this.request('/api/devices/' + encodeURIComponent(id), { method: 'DELETE' });
    await this.refreshDevices();
  }

  async disconnectDevice(id: string) {
    await this.request('/api/devices/' + encodeURIComponent(id) + '/disconnect', { method: 'POST' });
  }

  /**
   * Grant or withdraw the create/manage sessions capability on one device.
   *
   * The row is updated from the answer the daemon sent, not from the flag this console asked for:
   * a daemon that refused would otherwise leave a switch showing a permission nobody has. A 404
   * ("Device not found.") and a 400 ("sessionsCreate is required.") reach the caller as `ApiError`
   * with the daemon's sentence, which is what the devices page shows.
   */
  async setDeviceSessionsCreate(id: string, sessionsCreate: boolean): Promise<boolean> {
    const answer = await this.request<{ deviceId: string; sessionsCreate: boolean }>(
      '/api/devices/' + encodeURIComponent(id),
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionsCreate: Boolean(sessionsCreate) })
      }
    );
    const stored = typeof answer?.sessionsCreate === 'boolean' ? answer.sessionsCreate : Boolean(sessionsCreate);
    this.devices = this.devices.map((device) =>
      device.id === id ? { ...device, sessionsCreate: stored } : device
    );
    return stored;
  }

  getSettings() {
    return this.request<SettingsResponse>('/api/settings');
  }

  saveSettings(settings: Settings) {
    return this.request<SettingsResponse>('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settings)
    });
  }
}

export const companion = new Companion();

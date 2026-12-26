// Preferred route: which transport a device tries first when the daemon offers more than one.
//
// The daemon can expose several routes at once (the page's own origin, a Tailcat tunnel, and
// in F2 the daemon-reported TLS/Portal/SSH ones). The client used to have a fixed policy
// (direct first, Tailcat otherwise); this module turns that policy into an order the user can
// reorder by naming one route as preferred. The preference is per device, in localStorage: the
// server does not know or care which route a device prefers.
//
// Pure: no DOM, no companion store, so the order and the fallback notice can be asserted by
// calling them.

export type RouteKind = 'direct' | 'tls' | 'tailcat' | 'portal' | 'ssh';

export type Route = {
  kind: RouteKind;
  /** tls/portal/ssh: the public URL to reach the surface. */
  url?: string;
  /** tailcat: the tunnel address and port the bridge dials. */
  addr?: string;
  port?: number;
  /** False when the daemon reports the tunnel configured but not running (F2). */
  available: boolean;
  /** The daemon's reason when it reports the tunnel configured but not running. */
  error?: string;
  /** tls only: whether the daemon's https listener uses its self-signed certificate. */
  selfSigned?: boolean;
  /** tls only, when self-signed: where the daemon publishes the certificate file. */
  certificateUrl?: string;
};

export type RoutePreference = 'auto' | RouteKind;

export const PREFERRED_ROUTE_KEY = 'gentle-companion-preferred-route';

/** Natural fallback order: the page's own origin first (the LAN must never detour through a relay), then tunnels. */
export const ROUTE_ORDER: RouteKind[] = ['direct', 'tls', 'tailcat', 'portal', 'ssh'];

/**
 * Direct probe timeout: a plain fetch to our own origin. A LAN that has not answered in 3 s is
 * not a LAN this device can use right now.
 */
export const DIRECT_PROBE_TIMEOUT_MS = 3_000;

/**
 * Tunnel probe timeout: the same 30 s budget a tunnel request gets (workspace-connection.ts),
 * because a cold tunnel boot loads the vendored bridge runtime (~8 MB) and then pays the DERP
 * dial before the probe request can even be sent. Measured live against a real tailcat tunnel:
 * the 10 s value aborted mid-dial and the client fell back to direct even though the tunnel was
 * healthy.
 */
export const TUNNEL_PROBE_TIMEOUT_MS = 30_000;

export function isRouteKind(value: unknown): value is RouteKind {
  return typeof value === 'string' && (ROUTE_ORDER as string[]).includes(value);
}

export function isRoutePreference(value: unknown): value is RoutePreference {
  return value === 'auto' || isRouteKind(value);
}

/** The stored preference, or `auto` when absent, unreadable or not a known route. */
export function readPreferredRoute(storage: Pick<Storage, 'getItem'> | null): RoutePreference {
  if (!storage) return 'auto';
  try {
    const raw = storage.getItem(PREFERRED_ROUTE_KEY);
    return isRoutePreference(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

/** Writes the preference; storage failures are swallowed (the device falls back to `auto`). */
export function writePreferredRoute(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, preference: RoutePreference): void {
  if (!storage) return;
  try {
    if (preference === 'auto') storage.removeItem(PREFERRED_ROUTE_KEY);
    else storage.setItem(PREFERRED_ROUTE_KEY, preference);
  } catch {
    /* storage blocked: the preference lives for this page only */
  }
}

/**
 * Attempt order: the preferred route first, then the rest in the natural order. `auto` is the
 * natural order unchanged (the behaviour the client always had).
 */
export function routeOrder(preferred: RoutePreference): RouteKind[] {
  if (preferred === 'auto') return [...ROUTE_ORDER];
  return [preferred, ...ROUTE_ORDER.filter((kind) => kind !== preferred)];
}

/** The routes this client can try, in attempt order: only the available ones. */
export function routeAttempts(routes: Route[], preferred: RoutePreference): Route[] {
  const order = routeOrder(preferred);
  return order
    .map((kind) => routes.find((route) => route.kind === kind && route.available))
    .filter((route): route is Route => route !== undefined);
}

/** The local candidates the client knows without asking the daemon (F1): direct, plus Tailcat when configured. */
export function localRoutes(tunnel: { addr: string; port: number } | null): Route[] {
  const routes: Route[] = [{ kind: 'direct', available: true }];
  if (tunnel) routes.push({ kind: 'tailcat', addr: tunnel.addr, port: tunnel.port, available: true });
  return routes;
}

/**
 * Reads the daemon's `routes` block (F2) defensively: only the four tunnel kinds, each with the
 * address it needs to be tried (a tailcat route without `addr`, or a tls/portal/ssh route without
 * `url`, is dropped instead of being offered as a dead option). Anything else in the payload is
 * ignored, so an older daemon (no `routes`) yields an empty list.
 */
export function parseRoutes(raw: unknown): Route[] {
  if (!Array.isArray(raw)) return [];
  const out: Route[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (entry.kind !== 'tls' && entry.kind !== 'tailcat' && entry.kind !== 'portal' && entry.kind !== 'ssh') continue;
    const route: Route = { kind: entry.kind, available: entry.available === true };
    if (typeof entry.url === 'string' && entry.url) route.url = entry.url;
    if (typeof entry.addr === 'string' && entry.addr) route.addr = entry.addr;
    if (typeof entry.port === 'number' && Number.isInteger(entry.port)) route.port = entry.port;
    if (typeof entry.error === 'string' && entry.error) route.error = entry.error;
    if (typeof entry.selfSigned === 'boolean') route.selfSigned = entry.selfSigned;
    if (typeof entry.certificateUrl === 'string' && entry.certificateUrl) route.certificateUrl = entry.certificateUrl;
    if (route.kind === 'tailcat' ? !route.addr : !route.url) continue;
    out.push(route);
  }
  return out;
}

/**
 * The route list the client offers: direct first (always), then the daemon's tunnels. When the
 * daemon reported none (an older daemon, or a remote context without a token) the local Tailcat
 * configuration fills in, which is the F1 behaviour.
 */
export function mergeRoutes(tunnel: { addr: string; port: number } | null, server: Route[]): Route[] {
  const local = localRoutes(tunnel);
  const tunnels = server.filter((route) => route.kind !== 'direct');
  if (tunnels.length === 0) return local;
  return [local[0], ...tunnels];
}

/** Base URL of a cross-origin route (tls/portal/ssh), without trailing slash; null for direct and tailcat. */
export function routeBaseUrl(route: Route | null): string | null {
  if (!route || route.kind === 'direct' || route.kind === 'tailcat' || !route.url) return null;
  return route.url.replace(/\/+$/, '');
}

/** WebSocket URL of a cross-origin route's surface. */
export function routeWsUrl(route: Route | null, path = '/ws/browser'): string | null {
  const base = routeBaseUrl(route);
  if (!base) return null;
  return base.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + path;
}

/** The cheap health URL used to probe a cross-origin route (daemon's GET /api/health). */
export function routeHealthUrl(route: Route | null): string | null {
  const base = routeBaseUrl(route);
  return base ? base + '/api/health' : null;
}

/**
 * URL of the daemon certificate download from the console's own origin: both surfaces serve
 * `/cert.pem` (the same file the https listener uses), so a plain-HTTP page can still fetch it.
 */
export function certificateDownloadUrl(pageOrigin: string): string {
  return pageOrigin.replace(/\/+$/, '') + '/cert.pem';
}

/**
 * True when using this route needs the browser to trust a certificate the page has not already
 * accepted: a `tls` route whose origin differs from the page's own. A browser does not let JS
 * tell a rejected certificate apart from an unreachable host (fetch throws the same TypeError),
 * so this is the one thing the UI can know for sure: whether the page itself already came over
 * that https origin.
 */
export function tlsRouteNeedsTrust(route: Route | null, pageOrigin: string): boolean {
  if (!route || route.kind !== 'tls') return false;
  // A certificate from a real CA needs no installation: only a self-signed one does.
  if (route.selfSigned === false) return false;
  const base = routeBaseUrl(route);
  if (!base) return false;
  try {
    return new URL(base).origin !== pageOrigin;
  } catch {
    return false;
  }
}

/**
 * The certificate download link for a tls route: the daemon's `certificateUrl` when it is on the
 * page's own origin, else `<pageOrigin>/cert.pem` (both surfaces serve the same file, and a plain
 * HTTP page can fetch it before trusting the https listener).
 */
export function routeCertificateDownload(route: Route | null, pageOrigin: string): string {
  if (route?.certificateUrl) {
    try {
      if (new URL(route.certificateUrl).origin === pageOrigin) return route.certificateUrl;
    } catch {
      /* malformed: fall through to the page origin */
    }
  }
  return certificateDownloadUrl(pageOrigin);
}

/** True when the route's URL is on another origin than the page's, so the daemon's CORS allowlist applies. */
export function isCrossOriginRoute(route: Route | null, pageOrigin: string): boolean {
  const base = routeBaseUrl(route);
  if (!base) return false;
  try {
    return new URL(base).origin !== pageOrigin;
  } catch {
    return false;
  }
}

/** i18n key of the route's name. */
export function routeLabelKey(kind: RouteKind): string {
  return `connection.route.${kind}`;
}

/** The secondary line of a route: its URL, or address and port for Tailcat. Empty for direct. */
export function routeDetail(route: Route): string {
  if (route.kind === 'direct') return '';
  if (route.url) return route.url;
  if (route.addr) return `${route.addr}:${route.port ?? ''}`;
  return '';
}

/**
 * The notice when the boot used a different route than the preferred one: the user asked for
 * Portal and got Direct because Portal did not answer. `null` when the preference was honoured
 * or when it is `auto`.
 */
export function routeFallback(
  preferred: RoutePreference,
  used: RouteKind | null
): { preferred: RouteKind; used: RouteKind } | null {
  if (preferred === 'auto' || !used || used === preferred) return null;
  return { preferred, used };
}

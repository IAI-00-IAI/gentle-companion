mod activity;
mod federation_auth;
mod listen_policy;
mod peers;
mod federation_client;
mod federation_identity;
mod federation_probe;
mod federation_states;
mod usage;
mod automation;
mod assets;
mod managed_sessions;
mod intercom_rooms;
mod intercom_federation;
mod voice;
mod bridge;
mod config;
mod env_names;
mod portal;
mod ssh_tunnel;
mod tailcat;
mod tls;
#[cfg(test)]
mod tests;

use std::{
    collections::{HashMap, HashSet},

    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{
        DefaultBodyLimit, Multipart, Path, Query, Request, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    serve::ListenerExt,
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::{broadcast, mpsc, Mutex, RwLock},
};
use tower_http::trace::TraceLayer;
use uuid::Uuid;

/// Loopback listen address, overridable for isolated runs (demo screenshots, a second
/// build next to a running daemon). Only loopback addresses are accepted.
/// A value that is set and refused is announced.
///
/// The loopback-only rule is deliberate and stays. What it must not do is keep quiet: the
/// most natural spelling in the world, `ADMIN_ADDR=localhost:43721`, is set, is read, and
/// is discarded, so the daemon binds the default and exits claiming another daemon owns
/// the port. The operator then looks at the port, which is occupied for the usual reason,
/// and never at the variable that was thrown away.
///
/// A variable nobody reads and a value silently refused look identical from outside, and
/// neither leaves a trace to grep. This line is the only place either can be seen.
fn listen_addr(var: &str, default: &'static str) -> &'static str {
    let Ok(value) = crate::env_names::var(var) else { return default };
    match crate::listen_policy::judge(&value) {
        crate::listen_policy::Verdict::Accepted { addr, resolved_to } => {
            if addr == value {
                eprintln!("gentle-companion-server: {var}={value:?} accepted, binding {addr}");
            } else {
                eprintln!(
                    "gentle-companion-server: {var}={value:?} resolved to {resolved_to}, binding {addr}"
                );
            }
            &*Box::leak(addr.into_boxed_str())
        }
        crate::listen_policy::Verdict::Refused { value: refused, reason } => {
            eprintln!(
                "gentle-companion-server: ERROR {var}={refused:?} refused ({}), using {default}",
                reason.describe()
            );
            default
        }
    }
}

static LOCAL_ADDR_CELL: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
static FEDERATION_ADDR_CELL: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
static REMOTE_ADDR_CELL: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

fn local_addr() -> &'static str { LOCAL_ADDR_CELL.get_or_init(|| listen_addr("GENTLE_COMPANION_ADMIN_ADDR", "127.0.0.1:43721")) }
/// Loopback default for the device surface; overridden by `remote_bind_addr` when the
/// public URL points at a LAN IP address.
fn remote_addr() -> &'static str { REMOTE_ADDR_CELL.get_or_init(|| listen_addr("GENTLE_COMPANION_DEVICE_ADDR", "127.0.0.1:43722")) }

/// Federation surface: loopback only, reached through a tunnel.
///
/// Deliberately NOT the device surface. `tailcat_port()` falls back to `device_port()`,
/// so a federated peer arriving through the tunnel would otherwise land on the surface
/// that mints pairing credentials. With its own listener the worst case for a peer is a
/// 401 instead of a credential.
///
/// `listen_addr` refuses anything that is not `127.0.0.1`, and that is wanted here: the
/// tunnel forwards to loopback, so nothing needs to be exposed on an interface.
fn federation_addr() -> &'static str {
    FEDERATION_ADDR_CELL.get_or_init(|| listen_addr("GENTLE_COMPANION_FEDERATION_ADDR", "127.0.0.1:43724"))
}

/// The level that actually applies to one session: **the narrower of the peer's and the grant's.**
///
/// S4, in one function. A peer may hold `write` on this daemon and be narrowed to `read` on a
/// single session; the effective answer is `read`. The reverse can never happen -- a session grant
/// whose level is wider than the peer's is reduced to the peer's, so a grant cannot be used to
/// widen a peer by editing one file.
///
/// **Computed here, on the side that enforces it, and never left to the reader.** A client that
/// receives `level: write` and a list can be modified to ignore the list; a client that receives
/// the already-narrowed answer cannot show more than it was given.
fn effective_session_level(peer_level: &str, grant_level: Option<&str>) -> &'static str {
    let peer_write = peers::permits(peer_level, peers::Access::Write);
    let grant_write = match grant_level {
        None => true,
        Some(level) => peers::permits(level, peers::Access::Write),
    };
    if peer_write && grant_write {
        "write"
    } else {
        "read"
    }
}

/// Which of the sessions this daemon shares are visible to one peer, and at what level.
///
/// `grants` is the peer's `sessions` field: `None` means «not narrowed», so every shared session
/// appears at the peer's level; `Some(list)` means exactly the named ones, each intersected.
///
/// A grant naming a session that is no longer shared yields nothing. It is not an error: the owner
/// may have removed the session after granting it, and inventing an entry for it would report a
/// session that does not exist.
fn visible_sessions<'a>(
    shared: &[String],
    peer_level: &'a str,
    grants: Option<&[peers::SessionGrant]>,
) -> Vec<(String, &'a str)> {
    match grants {
        None => shared
            .iter()
            .map(|name| (name.clone(), effective_session_level(peer_level, None)))
            .collect(),
        Some(grants) => grants
            .iter()
            .filter(|grant| shared.contains(&grant.id))
            .map(|grant| {
                let level = effective_session_level(peer_level, Some(grant.level.as_str()));
                (grant.id.clone(), level)
            })
            .collect(),
    }
}

/// The `endpoint` an invitation may carry: the bind address, but only when it names a place
/// another machine can actually dial.
///
/// `127.0.0.1:43724` is the default and means *this* machine; `0.0.0.0:43724` means every interface
/// on *this* machine. Neither is a destination in a document that travels, and a receiver that
/// stores one probes itself and reports the result as the peer's.
///
/// A concrete bind (`192.168.2.11:43724`, a hostname) is a real answer, so it is published as is.
/// A wildcard is refused rather than translated: deriving the first local interface would be a
/// guess about which one the peer can reach, and a wrong endpoint is worse than an absent one,
/// because it looks like an answer.
fn concrete_public_endpoint(bind: &str) -> Option<String> {
    let host = bind.rsplit_once(':').map(|(host, _)| host).unwrap_or(bind);
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let loopback = matches!(host, "localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
    let wildcard = host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_unspecified());
    if host.is_empty() || loopback || wildcard {
        return None;
    }
    Some(format!("http://{bind}"))
}

/// Host:port parsed out of an `http(s)://host:port` URL, ignoring path/query.
/// Returns `None` if the URL has no usable authority.
fn url_hostport(url: &str) -> Option<(String, u16)> {
    let url = url.trim();
    let rest = match url.strip_prefix("http://") {
        Some(rest) => rest,
        _ => match url.strip_prefix("https://") {
            Some(rest) => rest,
            None => return None,
        },
    };
    let hostport = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    if let Some((host, port)) = hostport.split_once(':') {
        if host.is_empty() || port.is_empty() {
            return None;
        }
        return match port.parse::<u16>() {
            Ok(port) => Some((host.to_string(), port)),
            Err(_) => None,
        };
    }
    None
}

/// Whether a host is an IPv4/IPv6 literal (as opposed to a domain name).
fn is_ip_literal(host: &str) -> bool {
    let host = host.trim();
    let bare = if host.starts_with('[') && host.ends_with(']') {
        &host[1..host.len() - 1]
    } else {
        host
    };
    bare.parse::<std::net::IpAddr>().is_ok()
}

/// The address the remote (device) surface listens on.
///
/// The device browser opens `public_url`, so the daemon must be reachable there.
/// If `public_url` points at an IP address (LAN), the device surface listens on that
/// IP so other devices on the network can reach it. If `public_url` is a domain name
/// (a tunnel or reverse proxy), it listens on loopback and the tunnel forwards.
/// An explicit non-loopback `GENTLE_COMPANION_DEVICE_ADDR` always wins.
/// Extract (host, port) from a full `http(s)://` URL or a bare `host:port`
/// string. The env var `GENTLE_COMPANION_DEVICE_ADDR` is a bare `host:port`, so
/// this tolerates both forms so that an explicit non-loopback bind address
/// is honored rather than silently falling through to loopback.
fn hostport_any(value: &str) -> Option<(String, u16)> {
    let value = value.trim();
    let url: String = if value.starts_with("http://") || value.starts_with("https://") {
        value.to_string()
    } else {
        format!("http://{}", value)
    };
    url_hostport(&url)
}

async fn remote_bind_addr(state: &AppState) -> String {
    // Settings first: the supervisor rewrites the service environment on every upgrade,
    // which silently dropped a bind address configured only through the environment.
    let configured = state.settings.read().await.device_bind.clone();
    if !configured.trim().is_empty() {
        return configured.trim().to_string();
    }
    if let Some(addr) = crate::env_names::var("GENTLE_COMPANION_DEVICE_ADDR").ok() {
        if let Some((_, port)) = hostport_any(&addr) {
            if (1..=65535).contains(&port) {
                return addr;
            }
        }
    }
    let public = public_url(state).await;
    if let Some((host, port)) = url_hostport(&public) {
        if is_ip_literal(&host) {
            return format!("{host}:{port}");
        }
    }
    remote_addr().to_string()
}

/// The loopback address the tailcat tunnel mirror should listen on, or `None` when no
/// mirror is needed. `tailcat serve` always forwards tunneled connections to the SAME
/// port on 127.0.0.1, so when the device surface binds a non-loopback address (a LAN IP
/// from an IP public_url), the daemon must also serve it on 127.0.0.1 at that port.
/// When the primary bind is already loopback, tailcat's forwarding target is the device
/// surface itself and no second listener is needed.
fn tunnel_loopback_bind(primary_bind: &str) -> Option<String> {
    let (host, port) = primary_bind.trim().rsplit_once(':')?;
    let port: u16 = port.parse().ok()?;
    let host: std::net::IpAddr = host.parse().ok()?;
    if host.is_loopback() {
        return None;
    }
    Some(format!("127.0.0.1:{port}"))
}

/// Handle for the extra loopback listener serving the device surface while the
/// tailcat tunnel is running. Dropping the shutdown sender ends the serve task;
/// the join handle lets the stopper wait until the port is actually released.
struct TunnelHandle {
    shutdown: tokio::sync::oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// **The source this binary was built from, when the build knew it.**
///
/// `None` when `git` was absent, the tree was not a repository, or the build script could not read a
/// commit — **the build must never fail for want of a datum that is only useful afterwards.** A `+` means
/// the working tree had changes, because a binary built over uncommitted work is not the commit it names.
const SOURCE: Option<&str> = option_env!("GIT_COMMIT");

/// **The release and the artefact on one line**, for the question «what is running on that machine?».
///
/// **It is deliberately not the value of `version`.** `src/daemon.ts` decides whether the daemon it found is
/// the one it shipped with by comparing `context.version === expectedVersion`, so a `version` carrying a
/// commit would make every running daemon look out of date — **the extension would restart it on every
/// load.** Two questions, two fields: `version` is the release, `build` is the artefact.
fn build_line() -> String {
    match SOURCE {
        Some(source) => format!("{VERSION} ({source})"),
        None => VERSION.to_string(),
    }
}
/// Close codes sent to paired-device sockets so the UI can explain what happened.
const CLOSE_DISCONNECTED: u16 = 4001;
const CLOSE_REVOKED: u16 = 4003;
/// Wrong pairing codes tolerated per window before every open invitation is withdrawn.
const CODE_FAILURE_LIMIT: usize = 10;
/// A federated prompt's text is another machine's prose: bounded here, because the router's generic
/// body limit is tens of megabytes and a peer must not write an arbitrarily large history into
/// someone else's session.
const MAX_FEDERATED_TEXT_BYTES: usize = 32 * 1024;
const BROWSER_RECEIPT_CAPACITY: usize = 64;
const BRIDGE_RECONNECT_GRACE: Duration = Duration::from_secs(30);

/// Session states in which no live Pi connection can accept prompts or commands.
/// Includes the legacy `stopped`/`disconnected` values old bridges and old records may carry.
fn session_status_is_live(status: Option<&str>) -> bool {
    !matches!(status, Some("sharing_off" | "reconnecting" | "disconnected_live" | "ended" | "stopped" | "disconnected"))
}

/// Session states that may be archived/removed without a live Pi process behind them.
fn session_status_is_detached(status: Option<&str>) -> bool {
    matches!(status, Some("sharing_off" | "ended" | "stopped" | "disconnected"))
}

/// Whether the OS still has `pid` running. Used only for local Pi bridge sessions, whose
/// pid comes in the bridge snapshot.
fn process_alive(pid: u32) -> bool {
    managed_sessions::process_alive(pid)
}
const CODE_FAILURE_WINDOW_SECS: u64 = 600;

use config::{Settings, StoredDevice};

#[derive(Clone, Debug)]
struct Kick {
    device_id: String,
    code: u16,
    reason: &'static str,
}

#[derive(Clone)]
struct AppState {
    automations: Arc<Mutex<automation::Store>>,
    sessions: Arc<RwLock<HashMap<String, Session>>>,
    /// Headless RPC sessions the daemon manages (spawned or resumed for companion).
    managed_sessions: Arc<std::sync::Mutex<managed_sessions::ManagedStore>>,
    /// Identity of each disconnected epoch; lock after sessions to fence cleanup.
    reconnect_epochs: Arc<Mutex<HashMap<String, Arc<()>>>>,
    files: Arc<RwLock<HashMap<String, Vec<TempFile>>>>,
    /// Recent feed per session so reconnecting browsers can catch up.
    activity: Arc<RwLock<activity::ActivityStore>>,
    activity_refill_attempted: Arc<Mutex<HashSet<String>>>,
    usage: Arc<Mutex<usage::Store>>,
    /// Expiring tokens for proxied localhost servers (see bridge.rs).
    bridge: Arc<Mutex<bridge::Registry>>,
    bridge_client: bridge::BridgeClient,
    /// Caps how many bridged responses are relayed at once.
    bridge_permits: Arc<tokio::sync::Semaphore>,
    /// Caps how many bridged files are copied at once.
    bridge_copy_permits: Arc<tokio::sync::Semaphore>,
    pairings: Arc<RwLock<HashMap<String, PairingInvite>>>,
    /// Times of recent wrong **pairing**-code attempts (brute-force brake).
    ///
    /// Kept apart from [`Self::federation_code_failures`] on purpose. The two surfaces take
    /// different codes from different places and the operator's remedy differs, so one counter
    /// would make a phone's federation misses lock out pairing for ten minutes and answer
    /// «create a new invitation on the computer» -- a remedy that does not unlock what was never
    /// the lock. A brute-force brake protects the mechanism that owns it and no other.
    code_failures: Arc<Mutex<Vec<u64>>>,
    /// Times of recent wrong **federation authorization** attempts, for the same reason.
    federation_code_failures: Arc<Mutex<Vec<u64>>>,
    devices: Arc<RwLock<HashMap<String, StoredDevice>>>,
    /// Capabilities each live bridge announced in its register (e.g. "settings").
    bridge_features: Arc<RwLock<HashMap<String, Vec<String>>>>,
    /// Per-session device visibility allowlists (absent = all paired devices).
    session_device_grants: Arc<RwLock<HashMap<String, config::SessionDeviceGrant>>>,
    /// Targeted messages for one paired device's WebSocket (e.g. hiding a session whose
    /// access was revoked without disturbing other devices or the console).
    device_messages: broadcast::Sender<(String, Value)>,
    /// Serializes every gentle-intercom CLI invocation: the broker refuses a second live
    /// process with the same operator name, so polling and user calls must not overlap.
    intercom_lock: Arc<Mutex<()>>,
    /// Bounded inboxes for the virtual federated room session, keyed by session id.
    federation_inbox: Arc<Mutex<HashMap<String, std::collections::VecDeque<intercom_federation::InboxMessage>>>>,
    federation_inbox_notify: Arc<tokio::sync::Notify>,
    /// Undelivered gateway responses (result/replicate) retried by the gateway loop (F5d).
    gateway_pending: Arc<Mutex<Vec<intercom_federation::PendingResponse>>>,
    /// Persistent local voice helper plus the one-at-a-time transcription lock.
    voice: Arc<Mutex<voice::VoiceRuntime>>,
    /// Open paired-device sockets per device id.
    device_connections: Arc<RwLock<HashMap<String, usize>>>,
    settings: Arc<RwLock<Settings>>,
    tailcat: Arc<RwLock<tailcat::TailcatManager>>,
    portal: Arc<RwLock<portal::PortalManager>>,
    ssh: Arc<RwLock<ssh_tunnel::SshManager>>,
    /// True while the portal watcher mirrors the supervisor's state into settings.
    portal_watch_running: Arc<std::sync::atomic::AtomicBool>,
    /// Extra loopback listener serving the device surface while the tailcat tunnel runs.
    tunnel_listener: Arc<Mutex<Option<TunnelHandle>>>,
    env_public_url: Option<String>,
    /// Port of the HTTPS surface, or 0 when TLS is off. The client links from the plain
    /// HTTP LAN page to it, so it has to know whether that surface exists at all.
    tls_port: Arc<std::sync::atomic::AtomicU16>,
    /// Why the HTTPS listener is not running, when it is not: empty while it serves or when TLS
    /// is simply off, non-empty after a configuration error or a bind failure. Carried into
    /// Settings so a missing listener has a reason somewhere a person can read it (the
    /// supervisor discards stderr).
    tls_error: Arc<std::sync::Mutex<String>>,
    /// The certificate the HTTPS surface is serving, when it is serving one. A phone has
    /// to trust it before the app can be installed, and downloading it is the only way to
    /// do that without moving files by hand.
    tls_cert: Arc<std::sync::RwLock<Option<Arc<std::path::PathBuf>>>>,
    /// Extra origins allowed on the paired-device surface (GENTLE_COMPANION_ALLOWED_ORIGINS).
    extra_origins: Vec<String>,
    browser_tx: broadcast::Sender<Value>,
    kick_tx: broadcast::Sender<Kick>,
    shutdown_tx: broadcast::Sender<()>,
    temp_root: PathBuf,
    data_dir: PathBuf,
    sessions_home: PathBuf,
    /// Nonces already accepted on the federation surface. One per process, on purpose:
    /// a cache built per request would accept every replay, since each nonce would be
    /// new to it. The anti-replay only exists because this lives as long as the daemon.
    replay: Arc<federation_auth::ReplayCache>,
    /// This daemon's own signing identity. Not a peer: a peer is someone we trust, and
    /// this is who we are. It is what `whoami` reports, and the one value a caller can
    /// compare to tell which machine answered.
    identity: Option<Arc<federation_identity::Identity>>,
    /// Whether the federation listener is bound in this process.
    ///
    /// Set by the successful bind and never cleared: the daemon does not bind or unbind at
    /// runtime, so a switch turned off while this is true is a restart away from taking
    /// effect, and the console reports that disagreement instead of guessing.
    federation_listening: Arc<std::sync::atomic::AtomicBool>,
    /// What has been measured about each peer, by fingerprint, for the console to read.
    ///
    /// In memory and empty on start, deliberately. A state is a fact about a moment, and one
    /// from yesterday read as today is the whole failure this design avoids; a daemon that
    /// just started has measured nothing, and saying so is the honest answer.
    measurements: Arc<Mutex<HashMap<String, Measurement>>>,
    /// Live feed watchers, keyed by `(peer fingerprint, session id)`. The value is the cancel flag.
    ///
    /// **A watcher is this daemon polling a peer and pushing what it finds down the console's
    /// websocket**, so the browser receives events instead of asking. It exists because the federated
    /// feed is a `GET` on demand while a native feed is fed by the bridge socket -- the asymmetry that
    /// made a federated panel only update when someone pressed a button.
    ///
    /// **Between daemons this is still a `GET` every few seconds.** That is deliberate: a federated
    /// websocket would need a signed handshake, renewal and revocation, and the event contract is what
    /// has to be fixed first. When the tunnel makes polling expensive, the transport is replaced here
    /// and nothing above this line changes.
    watchers: Arc<Mutex<HashMap<(String, String), Arc<std::sync::atomic::AtomicBool>>>>,
}

impl AppState {
    fn new(persisted: config::Persisted, temp_root: PathBuf, data_dir: PathBuf, env_public_url: Option<String>, extra_origins: Vec<String>) -> Self {
        let settings = persisted.settings.validate().unwrap_or_default();
        let devices = persisted.devices.into_iter().map(|d| (d.id.clone(), d)).collect();
        let session_device_grants = persisted.session_device_grants;
        let (browser_tx, _) = broadcast::channel(1024);
        let (device_messages, _) = broadcast::channel(64);
        let (kick_tx, _) = broadcast::channel(64);
        let (shutdown_tx, _) = broadcast::channel(2);
        // A daemon without an identity cannot federate, but sessions and pairing must not
        // die for it: the federation surface answers 503 and the rest keeps working.
        let sessions_home = config::sessions_home();
        let identity = match federation_identity::Identity::load_or_create(&data_dir) {
            Ok(identity) => Some(Arc::new(identity)),
            Err(error) => {
                eprintln!(
                    "gentle-companion-server: no federation identity, the federation surface will refuse ({error})"
                );
                None
            }
        };
        Self {
            automations: Arc::new(Mutex::new(automation::Store::default())),
            sessions: Arc::new(RwLock::new(HashMap::new())),
            managed_sessions: Arc::new(std::sync::Mutex::new(managed_sessions::ManagedStore::new(&data_dir))),
            reconnect_epochs: Arc::new(Mutex::new(HashMap::new())),
            files: Arc::new(RwLock::new(HashMap::new())),
            activity: Arc::new(RwLock::new(activity::ActivityStore::default())),
            activity_refill_attempted: Arc::new(Mutex::new(HashSet::new())),
            usage: Arc::new(Mutex::new(usage::Store::default())),
            bridge: Arc::new(Mutex::new(bridge::Registry::default())),
            bridge_client: bridge::new_client(),
            bridge_permits: Arc::new(tokio::sync::Semaphore::new(bridge::MAX_CONCURRENT_RELAYS)),
            bridge_copy_permits: Arc::new(tokio::sync::Semaphore::new(bridge::MAX_CONCURRENT_COPIES)),
            pairings: Arc::new(RwLock::new(HashMap::new())),
            code_failures: Arc::new(Mutex::new(Vec::new())),
            federation_code_failures: Arc::new(Mutex::new(Vec::new())),
            devices: Arc::new(RwLock::new(devices)),
            bridge_features: Arc::new(RwLock::new(HashMap::new())),
            session_device_grants: Arc::new(RwLock::new(session_device_grants)),
            device_messages,
            intercom_lock: Arc::new(Mutex::new(())),
            federation_inbox: Arc::new(Mutex::new(HashMap::new())),
            federation_inbox_notify: Arc::new(tokio::sync::Notify::new()),
            gateway_pending: Arc::new(Mutex::new(Vec::new())),
            voice: Arc::new(Mutex::new(voice::VoiceRuntime::new())),
            device_connections: Arc::new(RwLock::new(HashMap::new())),
            settings: Arc::new(RwLock::new(settings)),
            tailcat: Arc::new(RwLock::new(tailcat::TailcatManager::new())),
            portal: Arc::new(RwLock::new(portal::PortalManager::new())),
            ssh: Arc::new(RwLock::new(ssh_tunnel::SshManager::new())),
            portal_watch_running: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            tunnel_listener: Arc::new(Mutex::new(None)),
            env_public_url,
            tls_port: Arc::new(std::sync::atomic::AtomicU16::new(0)),
            tls_error: Arc::new(std::sync::Mutex::new(String::new())),
            tls_cert: Arc::new(std::sync::RwLock::new(None)),
            extra_origins,
            browser_tx,
            kick_tx,
            shutdown_tx,
            temp_root,
            data_dir,
            sessions_home,
            replay: Arc::new(federation_auth::ReplayCache::new()),
            identity,
            federation_listening: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            measurements: Arc::new(Mutex::new(HashMap::new())),
            watchers: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Clone)]
struct Session {
    snapshot: Value,
    command_tx: Option<mpsc::UnboundedSender<Value>>,
}

#[derive(Clone, Serialize)]
struct TempFile {
    source: String,
    id: String,
    name: String,
    path: String,
    size: u64,
    mime: String,
    #[serde(rename = "createdAt")]
    created_at: u64,
    /// Real path a bridged file was copied from. Never sent to browsers.
    #[serde(skip)]
    origin: Option<String>,
}

#[derive(Clone)]
struct PairingInvite {
    expires_at: u64,
    /// Whether the device being paired may create, resume and terminate sessions.
    sessions_create: bool,
    /// The short code shown next to the QR, normalized (8 uppercase hex chars).
    code: String,
    /// The single operation this invitation authorizes, when it is not a pairing.
    ///
    /// `None` is a pairing invite, which is what both existing call sites create, so adding
    /// an operation did not touch either of them. `Some(kind)` is an admin authorization for
    /// one federation write -- and exactly one: a code that authorizes a class of operations
    /// is a session, and a session on a lost phone is the problem this exists to prevent.
    operation: Option<FederationAuth>,
}

/// One federation write, authorized by one code. Deliberately not `Any`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum FederationAuth {
    Invite,
    Accept,
    Remove,
}

impl FederationAuth {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "invite" => Some(Self::Invite),
            "accept" => Some(Self::Accept),
            "remove" => Some(Self::Remove),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Invite => "invite",
            Self::Accept => "accept",
            Self::Remove => "remove",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceView {
    id: String,
    name: String,
    paired_at: u64,
    last_seen: u64,
    user_agent: String,
    connected: bool,
    connections: usize,
    sessions_create: bool,
}

#[derive(Deserialize)]
struct BrowserEnvelope {
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "requestId", default)]
    request_id: Option<String>,
    command: Value,
}


/// Exactly one of `invite` (QR link token) or `code` (short code typed by hand).
#[derive(Deserialize)]
struct PairClaim {
    #[serde(default)]
    invite: Option<String>,
    #[serde(default)]
    code: Option<String>,
    #[serde(rename = "deviceName")]
    device_name: String,
}

#[derive(Serialize)]
struct PairingResponse {
    code: String,
    url: String,
    #[serde(rename = "qrSvg")]
    qr_svg: String,
    #[serde(rename = "expiresAt")]
    expires_at: u64,
    /// Tailcat address encoded in the URL fragment when the tunnel is running
    /// (feature tailcat-client T3); the console uses it to show the copyable
    /// tunnel-URL fallback. Empty when the tunnel is off.
    #[serde(rename = "tunnelAddr")]
    tunnel_addr: String,
    /// Device port encoded next to the tunnel address; 0 means the default port.
    #[serde(rename = "tunnelPort")]
    tunnel_port: u16,
    /// Whether the invitation grants the device the sessions capability.
    #[serde(rename = "sessionsCreate")]
    sessions_create: bool,
}

#[derive(Serialize)]
struct PairClaimResponse {
    #[serde(rename = "deviceId")]
    device_id: String,
    token: String,
    /// Tailcat tunnel address, when the tunnel is running. The claiming client stores
    /// it so it can fall back to the tunnel after leaving the LAN — without this the
    /// client only learns the address from the QR fragment, and a phone that paired
    /// by typing the URL directly has no tunnel at all.
    #[serde(rename = "tunnelAddr", skip_serializing_if = "Option::is_none")]
    tunnel_addr: Option<String>,
    /// Device port to dial through the tunnel; 0/absent means the daemon default.
    #[serde(rename = "tunnelPort", skip_serializing_if = "Option::is_none")]
    tunnel_port: Option<u16>,
}

#[derive(Serialize)]
struct SessionsResponse {
    sessions: Vec<Value>,
    #[serde(rename = "usageSnapshots")]
    usage_snapshots: Vec<usage::Snapshot>,
}

#[derive(Serialize)]
struct FilesResponse {
    files: Vec<TempFile>,
}

#[derive(Serialize)]
struct DevicesResponse {
    devices: Vec<DeviceView>,
}

type ApiError = (StatusCode, String);
type ApiResult<T> = Result<T, ApiError>;

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("gentle-companion-server {}", build_line());
        return;
    }
    // Without RUST_LOG, show this daemon's info logs and other crates' warnings.
    // (EnvFilter's own default is ERROR only, which hid the startup addresses.)
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn,pi_companion_server=info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let temp_root = std::env::temp_dir().join("pi-companion");
    fs::create_dir_all(&temp_root).await.expect("create temp root");
    set_private_dir_permissions(&temp_root).await;

    let data_dir = config::data_dir();
    let persisted = config::load(&data_dir).await;
    let env_public_url = crate::env_names::var("GENTLE_COMPANION_PUBLIC_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty());
    let extra_origins = crate::env_names::var("GENTLE_COMPANION_ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .filter_map(origin_of)
        .collect();
    let state = AppState::new(persisted, temp_root, data_dir, env_public_url, extra_origins);

    let local = local_router(state.clone());
    let remote = remote_router(state.clone());
    let mut local_shutdown = state.shutdown_tx.subscribe();
    let mut remote_shutdown = state.shutdown_tx.subscribe();

    // Single instance per machine: if the ports are taken, another daemon is already
    // serving (started by another Pi session or manually). Exit quietly instead of panicking.
    let local_listener = match tokio::net::TcpListener::bind(local_addr()).await {
        Ok(listener) => listener,
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
            eprintln!();
            eprintln!("  Gentle Companion is already running.");
            eprintln!();
            eprintln!("  Console   http://{}", local_addr());
            eprintln!();
            eprintln!("  Another daemon (often one started automatically by a Pi session) owns the port,");
            eprintln!("  so this one is exiting. To run this build instead, stop the other one first:");
            // **`-x`, not `-f`.** `pkill -f` matches the whole command line, so anyone who copies this
            // hint into a shell whose own line contains the name kills that shell -- and the hint is
            // printed by the daemon, so it is read and pasted by someone already in a hurry. `-x`
            // matches the executable's name exactly and cannot match the shell that runs it.
            //
            // Measured 2026-12-13: `pkill -f` inside a test command killed the command that ran it,
            // three times in an hour, and this line was recommending the same shape.
            eprintln!("    macOS/Linux:  pkill -x gentle-companion-server");
            eprintln!("    Windows:      taskkill /IM gentle-companion-server.exe /F");
            eprintln!();
            return;
        }
        Err(error) => panic!("bind local admin {}: {error}", local_addr()),
    };
    // Bind the device surface to the address the devices will actually open: the IP
    // in the configured public URL (LAN access), or loopback for a tunnel/proxy domain.
    let remote_bind = remote_bind_addr(&state).await;
    let remote_listener = match tokio::net::TcpListener::bind(&remote_bind).await {
        Ok(listener) => listener,
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
            eprintln!(
                "gentle-companion-server: {remote_bind} is used by another program. Free that port or IP and try again."
            );
            std::process::exit(1);
        }
        Err(error) => {
            eprintln!(
                "gentle-companion-server: cannot bind the device surface to {remote_bind}: {error}."
            );
            eprintln!(
                "If the public URL points at a LAN IP, make sure that IP is assigned to this machine."
            );
            eprintln!(
                "Or leave the public URL as a domain (a tunnel/proxy) and it will listen on 127.0.0.1."
            );
            std::process::exit(1);
        },
    };

    // A duplicate process must not rewrite the live daemon's run history either.
    automation::initialize(&state).await.expect("load automation definitions");
    *state.usage.lock().await = usage::load(&state.data_dir).await;
    // Do not execute scheduled jobs until both ports are owned by this daemon.
    let maintenance = state.clone();
    let mut maintenance_shutdown = state.shutdown_tx.subscribe();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        loop { tokio::select! {
            _ = maintenance_shutdown.recv() => { automation::cancel_all(&maintenance).await; break; },
            _ = interval.tick() => { automation::tick(&maintenance).await; auto_archive(&maintenance).await; }
        } }
    });
    print_banner(&state).await;
    let tailcat_state = state.clone();
    tokio::spawn(async move { let _ = start_tailcat_if_enabled(&tailcat_state).await; });
    let portal_state = state.clone();
    tokio::spawn(async move { let _ = start_portal_if_enabled(&portal_state).await; });
    let ssh_state = state.clone();
    tokio::spawn(async move { let _ = start_ssh_if_enabled(&ssh_state).await; });
    // `tailcat serve` forwards to 127.0.0.1, so when the primary bind is a LAN IP the
    // device surface must also be reachable on loopback at the same port.
    let tunnel_state = state.clone();
    tokio::spawn(async move { start_tunnel_listener(&tunnel_state).await; });
    // Opt-in HTTPS on its own port (see `tls` and `start_tls_listener`).
    // The persisted switch opts in; the environment keeps working for one-off runs, and an
    // explicit certificate pair still wins over both.
    start_tls_from_settings(&state).await;

    // Federation surface. Binding is optional on purpose: a new surface must never stop
    // the ones that predate it, so a taken port is reported and the daemon keeps serving.
    let federation = federation_router(state.clone());
    let mut federation_shutdown = state.shutdown_tx.subscribe();
    match tokio::net::TcpListener::bind(federation_addr()).await {
        Ok(listener) => {
            // The observable truth the console reports as `listening`. Written here, by the bind
            // that worked, and never cleared: this daemon does not unbind at runtime, so a
            // switch turned off later is a restart away from taking effect, not already in it.
            state.federation_listening.store(true, std::sync::atomic::Ordering::Relaxed);
            tokio::spawn(async move {
                let _ = axum::serve(listener.tap_io(|tcp| { let _ = tcp.set_nodelay(true); }), federation)
                    .with_graceful_shutdown(async move { let _ = federation_shutdown.recv().await; })
                    .await;
            });
        }
        Err(error) => {
            eprintln!(
                "gentle-companion-server: federation surface not started on {} ({error}). \
                 The console and device surfaces are unaffected.",
                federation_addr()
            );
        }
    }

    // The addresses this process actually bound, not the ones the environment suggests.
    // An environment variable with a plausible name that nothing reads is indistinguishable
    // from one that works: it is ignored, the default is used, and the resulting symptom
    // names something else entirely. Printing the three resolved values is what makes a
    // missed override visible, and it is read from the same cells the listeners use.
    eprintln!(
        "gentle-companion-server: listening on console {}, device {}, federation {}",
        local_addr(),
        remote_addr(),
        federation_addr()
    );
    // The state directory remains anchored to the historical agent home; sessions use
    // the same configured/default agent home, independently.
    eprintln!("gentle-companion-server: state under {}", state.data_dir.display());

    // Resume the headless sessions that were running when the daemon last stopped.
    // Spawned after both listeners are bound so the restarted bridges can register at once.
    let resume_state = state.clone();
    tokio::spawn(async move { auto_resume_managed(&resume_state).await; });
    let rooms_state = state.clone();
    tokio::spawn(async move { intercom_rooms::poll_loop(rooms_state).await; });
    let gateway_state = state.clone();
    tokio::spawn(async move { intercom_federation::gateway_loop(gateway_state).await; });

    // A stop request (systemd stop, Ctrl+C) takes the same graceful path as /api/shutdown:
    // the servers stop and the cleanup below kills the tunnel children (tailcat, portal,
    // ssh, the voice helper) instead of leaving them for a cgroup kill. Without a handler
    // the daemon died on SIGTERM before reaching that cleanup.
    let signal_state = state.clone();
    tokio::spawn(async move {
        let mut handled = false;
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            if let Ok(mut terminate) = signal(SignalKind::terminate()) {
                tokio::select! {
                    _ = terminate.recv() => { handled = true; }
                    _ = tokio::signal::ctrl_c() => { handled = true; }
                }
            }
        }
        if !handled {
            let _ = tokio::signal::ctrl_c().await;
        }
        let _ = signal_state.shutdown_tx.send(());
    });

    // Small, latency-sensitive frames (questions, answers, deltas): disable Nagle.
    let (local_result, remote_result) = tokio::join!(
        axum::serve(local_listener.tap_io(|tcp| { let _ = tcp.set_nodelay(true); }), local)
            .with_graceful_shutdown(async move { let _ = local_shutdown.recv().await; }),
        axum::serve(remote_listener.tap_io(|tcp| { let _ = tcp.set_nodelay(true); }), remote)
            .with_graceful_shutdown(async move { let _ = remote_shutdown.recv().await; })
    );
    // The persisted managed list is a restart plan: keep it even while the exited children
    // are reaped, so the next daemon start resumes the same sessions.
    state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).mark_restarting();
    automation::cancel_all(&state).await;
    stop_tailcat(&state).await;
    stop_portal(&state).await;
    stop_ssh(&state).await;
    state.voice.lock().await.shutdown().await;
    local_result.expect("local server failed");
    remote_result.expect("remote server failed");
}

/// Serves the device surface over HTTPS on a dedicated port.
///
/// TLS lives on its own port on purpose: the tailcat tunnel forwards plain HTTP to
/// `127.0.0.1:<device port>`, so that port must stay plain. A separate HTTPS listener
/// gives the phone a secure context (installable app, service worker) without touching
/// the tunnel path at all.
/// Serve the certificate the HTTPS surface is using, so a phone can install it as a CA.
///
/// The file is public material and the route is unauthenticated: it has to be reachable
/// before a device is paired, which is exactly when it is needed.
async fn serve_tls_certificate(State(state): State<AppState>) -> Response {
    let path = state.tls_cert.read().unwrap().clone();
    let Some(path) = path else {
        return (StatusCode::NOT_FOUND, "This daemon is not serving HTTPS.").into_response();
    };
    match tokio::fs::read(path.as_ref()).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/x-pem-file"),
                (header::CONTENT_DISPOSITION, "attachment; filename=\"companion-cert.pem\""),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        Err(error) => {
            tracing::warn!(%error, "cannot read the TLS certificate to serve it");
            (StatusCode::INTERNAL_SERVER_ERROR, "Cannot read the certificate.").into_response()
        }
    }
}

/// How long the HTTPS listener keeps trying to bind a port still held by the daemon it is
/// replacing (a restart leaves 43723 in TIME_WAIT/CLOSE for a moment).
const TLS_BIND_ATTEMPTS: u32 = 20;
const TLS_BIND_RETRY: Duration = Duration::from_millis(250);

fn record_tls_error(state: &AppState, message: String) {
    *state.tls_error.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = message;
}

/// Starts the HTTPS listener from the settings and the environment, and says why when it cannot.
///
/// This used to be an `if let Ok(mode)`: a broken TLS configuration (one of the two PEM
/// variables set, or the certificate path missing) became indistinguishable from TLS being off
/// — nothing listened and nothing was logged. The error is now printed and recorded where
/// `/api/settings` reports it.
async fn start_tls_from_settings(state: &AppState) {
    let tls_opt_in = state.settings.read().await.tls_self_signed;
    match tls::resolve_mode(tls_opt_in) {
        Ok(mode) if mode != tls::TlsMode::Off => {
            let tls_state = state.clone();
            let port = tls_port(state).await;
            tokio::spawn(async move { start_tls_listener(tls_state, mode, port).await; });
        }
        Ok(_) => {}
        Err(error) => {
            eprintln!("gentle-companion-server: HTTPS listener not started: {error}");
            record_tls_error(state, error);
        }
    }
}

async fn start_tls_listener(state: AppState, mode: tls::TlsMode, port: u16) {
    if mode == tls::TlsMode::Off {
        return;
    }
    let host = remote_bind_addr(&state).await;
    let host = host.rsplit_once(':').map(|(host, _)| host).unwrap_or("0.0.0.0").to_string();
    let bind = format!("{host}:{port}");
    let addr: std::net::SocketAddr = match bind.parse() {
        Ok(addr) => addr,
        Err(error) => {
            let message = format!("cannot parse the bind address {bind}: {error}");
            tracing::warn!(%bind, %error, "TLS listener: cannot parse the bind address");
            eprintln!("gentle-companion-server: HTTPS listener not started: {message}");
            record_tls_error(&state, message);
            return;
        }
    };
    let (cert, key) = match mode {
        tls::TlsMode::Files { cert, key } => (cert, key),
        tls::TlsMode::SelfSigned { dir } => {
            let hosts = tls::host_names_for(&bind);
            match tls::ensure_self_signed(&dir, &hosts) {
                Ok((cert, key, created)) => {
                    if let Ok(value) = tls::fingerprint(&cert) {
                        let verb = if created { "generated" } else { "reusing" };
                        println!("  HTTPS            {verb} self-signed certificate");
                        println!("  Certificate      {}", cert.display());
                        println!("  SHA-256          {value}");
                        println!("  Trust it on the phone (install as a CA) to install the app.");
                    }
                    (cert, key)
                }
                Err(error) => {
                    tracing::warn!(%error, "TLS listener: cannot prepare the self-signed certificate");
                    eprintln!("gentle-companion-server: HTTPS listener not started: {error}");
                    record_tls_error(&state, error);
                    return;
                }
            }
        }
        tls::TlsMode::Off => return,
    };
    use axum_server::tls_rustls::RustlsConfig;
    let config = match RustlsConfig::from_pem_file(&cert, &key).await {
        Ok(config) => config,
        Err(error) => {
            let message = format!("cannot load the certificate: {error}");
            tracing::warn!(%error, "TLS listener: cannot load the certificate");
            eprintln!("gentle-companion-server: HTTPS listener not started: {message}");
            record_tls_error(&state, message);
            return;
        }
    };
    // Bind here, not inside the server: the bind is the step that fails (a port still held by
    // the daemon being replaced, or by something else), and only an explicit bind lets us
    // retry it and say what happened when the retries run out.
    let listener = {
        let mut attempt = 1;
        loop {
            match tokio::net::TcpListener::bind(addr).await {
                Ok(listener) => match listener.into_std() {
                    Ok(std_listener) => break std_listener,
                    Err(error) => {
                        let message = format!("cannot convert the listener on {bind}: {error}");
                        eprintln!("gentle-companion-server: HTTPS listener not started: {message}");
                        record_tls_error(&state, message);
                        return;
                    }
                },
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse && attempt < TLS_BIND_ATTEMPTS => {
                    attempt += 1;
                    tokio::time::sleep(TLS_BIND_RETRY).await;
                }
                Err(error) => {
                    let message = format!("cannot bind {bind}: {error} (after {attempt} attempt(s))");
                    tracing::warn!(%bind, %error, "TLS listener: cannot bind");
                    eprintln!("gentle-companion-server: HTTPS listener not started: {message}");
                    record_tls_error(&state, message);
                    return;
                }
            }
        }
    };
    let server = match axum_server::from_tcp_rustls(listener, config) {
        Ok(server) => server,
        Err(error) => {
            let message = format!("cannot serve TLS on {bind}: {error}");
            eprintln!("gentle-companion-server: HTTPS listener not started: {message}");
            record_tls_error(&state, message);
            return;
        }
    };
    let router = remote_router(state.clone());
    println!("  HTTPS surface    https://{bind}");
    state.tls_port.store(port, std::sync::atomic::Ordering::Relaxed);
    *state.tls_cert.write().unwrap() = Some(Arc::new(cert.clone()));
    record_tls_error(&state, String::new());
    let result = server.serve(router.into_make_service()).await;
    // The surface is gone, so stop advertising a link to it or a certificate from it.
    state.tls_port.store(0, std::sync::atomic::Ordering::Relaxed);
    *state.tls_cert.write().unwrap() = None;
    if let Err(error) = result {
        tracing::warn!(%error, "TLS listener failed");
        record_tls_error(&state, format!("TLS listener stopped: {error}"));
    }
}

/// What a peer asks first: who is on the other side of this tunnel.
///
/// The federation surface answers identity, and only to a peer that proves it.
///
/// It used to answer anyone: a healthcheck anyone can read also tells anyone whether a
/// peer is here, which is the one fact this surface should not volunteer. Reachability
/// is `tailcat ping`'s job, and that never reaches the daemon.
///
/// The fingerprint returned is the one the signature proved, so a caller can compare it
/// with the peer it meant to reach: a well-formed answer from the wrong machine is
/// worse than silence, because it looks like an answer.
/// Who is calling, or the refusal to return.
///
/// One place, because every federation route must refuse the same requests the same way:
/// a second copy would drift, and a route that refused less would be the way in.
///
/// The **method, the path and the body** are the ones the request actually carries, and all
/// three are covered by the signature (`federation_auth::SignedRequest::canonical`). Passing
/// anything else is not a cosmetic mistake. This function used to pass a hard-coded `"GET"`
/// and an empty body, so it verified a signature made over a GET while accepting the POST and
/// the payload that arrived: a peer could take a signature it had legitimately made for
/// `GET /federation/whoami` and spend it on any route, with any body, inside the window. A
/// signature that has to be remade for the request it accompanies is the whole difference
/// between an authorization and a bearer token.
///
/// The body is read once, before this is called, and the same bytes reach the handler:
/// re-reading a body after verification would check one payload and act on another.
async fn verified_federation_caller(
    state: &AppState,
    method: &Method,
    path: &str,
    body: &[u8],
    headers: &axum::http::HeaderMap,
) -> Result<federation_auth::Peer, axum::response::Response> {
    let header = |name: &'static str| headers.get(name).and_then(|value| value.to_str().ok());
    // The path is the one the route is mounted at, spelled the way the router spells it: a
    // signature covers the path, so a mismatch here refuses every caller. The method comes
    // from the request, as `canonical` writes it, and the body is the one received.
    let request = match federation_auth::SignedRequest::from_parts(
        method.as_str(),
        path,
        body,
        header(federation_auth::HEADER_KEY),
        header(federation_auth::HEADER_TIME),
        header(federation_auth::HEADER_NONCE),
        header(federation_auth::HEADER_SIGNATURE),
    ) {
        Ok(request) => request,
        Err(error) => return Err(refused_federation_request(&error)),
    };

    let peers_dir = state.data_dir.join("peers");
    let replay = state.replay.clone();
    let verified = tokio::task::spawn_blocking(move || {
        federation_auth::verify(&request, &peers_dir, &replay, federation_auth::now_secs())
    })
    .await;

    match verified {
        Ok(Ok(peer)) => Ok(peer),
        Ok(Err(error)) => Err(refused_federation_request(&error)),
        // A panic in the verifier is not a verdict. Refusing is the only answer that does
        // not turn a broken check into an accepted request.
        Err(_) => Err(refused_federation_request(&federation_auth::AuthError::BadSignature)),
    }
}

/// How large a body a federated request may carry.
///
/// The guard has to hash the body to check the signature, so it has to hold it, and holding an
/// unbounded one would let a stranger spend this daemon's memory before proving anything.
const FEDERATION_BODY_LIMIT: usize = 1024 * 1024;

/// What the guard proved about the caller, and the only way a handler may know it.
///
/// A route that read the headers and verified them itself would be a second verifier, and the
/// second one is always the weaker one. Handing this in means a handler cannot run without the
/// guard having run, and cannot see a caller the guard did not verify and permit.
#[derive(Clone, Debug)]
// Read by the test-only write route, which is the only route that acts on the identity rather
// than merely requiring one. In a release build both product routes read only the fact that a
// caller was verified, so the fields are written and not read -- and that is the state the
// surface is in until a product write route exists.
#[allow(dead_code)]
struct FederationCaller {
    /// Hex sha256 of the caller's signing key, as its signature proved it.
    fingerprint: String,
    /// The level **this** daemon stores for that fingerprint: what we allow it to do to us,
    /// never what it allows us. Carried rather than re-read so a write handler acts on the
    /// record that was checked instead of a second read of the same file.
    level: String,
}

/// Fails closed: no guard, no caller.
///
/// Reading the extension optionally and carrying on when it is absent would make a route that
/// was never guarded answer a stranger, and nothing in the response would say so. Reaching the
/// missing arm is a wiring fault, so it is logged as one and answered with the same 401 as any
/// other refusal: the caller learns nothing, and the operator gets a line naming the fault.
impl axum::extract::FromRequestParts<AppState> for FederationCaller {
    type Rejection = axum::response::Response;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        _state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        match parts.extensions.get::<FederationCaller>() {
            Some(caller) => Ok(caller.clone()),
            None => {
                eprintln!(
                    "gentle-companion-server: a federation route was reached without its access \
                     guard; refusing rather than answering an unverified caller"
                );
                Err(refused_federation_request(&federation_auth::AuthError::UnknownPeer))
            }
        }
    }
}

/// What the guard needs to know about the route it is guarding.
///
/// The path is here and not read from the request because it is what the **signature** covers:
/// the router matches `/federation/whoami` however the caller spelled it in the URI, and the
/// canonical string has to be rebuilt with the path both sides agreed on.
#[derive(Clone)]
struct FederationGuard {
    state: AppState,
    path: &'static str,
    access: peers::Access,
}

/// Prove who is calling, then read what **we** allow them to do, then permit or refuse.
///
/// Three steps in that order, and the order is the design:
///
/// 1. The signature is checked over the real method, path and body. This says *who*.
/// 2. The level is read from our own registry, through `peers::get`, so it is the same record
///    the console displays. This says *what we allow them* -- never what they allow us, which
///    lives in their registry and is not visible from here.
/// 3. `peers::permits` decides. An explicit list, not "anything that is not GET": a route added
///    tomorrow is denied until someone adds the arm that permits it.
///
/// It is not enforced on the tunnel. `--allow` says "this key may open the pipe", not "this key
/// may write"; enforcing a level there would be theatre with the appearance of security,
/// because the pipe carries whatever the peer asks the daemon for.
async fn federation_access_guard(
    axum::extract::State(guard): axum::extract::State<FederationGuard>,
    request: Request,
    next: Next,
) -> Response {
    let (mut parts, body) = request.into_parts();
    // Read once. The bytes verified here are the bytes the handler receives.
    let body = match axum::body::to_bytes(body, FEDERATION_BODY_LIMIT).await {
        Ok(bytes) => bytes,
        Err(_) => return refused_federation_body(),
    };

    // **The path the caller signed, not the pattern the route is mounted at.**
    //
    // These were the same thing while every route was literal, so `guard.path` worked and its
    // comment said so. They stopped being the same the moment a route took a segment:
    // `/federation/sessions/{name}/prompt` as a pattern never equals
    // `/federation/sessions/open/prompt` as a signature input, so every caller was refused 401
    // with «not authorised» -- a message that says nothing about a path mismatch. The request's
    // own path is what `canonical` covers.
    let caller = match verified_federation_caller(
        &guard.state,
        &parts.method,
        parts.uri.path(),
        &body,
        &parts.headers,
    )
    .await
    {
        Ok(caller) => caller,
        Err(refusal) => return refusal,
    };

    let peers_dir = guard.state.data_dir.join("peers");
    let fingerprint = caller.fingerprint.clone();
    let registered = tokio::task::spawn_blocking(move || peers::get(&peers_dir, &fingerprint)).await;
    let level = match registered {
        Ok(Ok(Some(peer))) => peer.meta.level,
        // A signature that verified against a directory this registry cannot read is a registry
        // fault, not a verdict about the caller. A 403 would blame the peer's level for a broken
        // file, and a 401 would say "not a peer" about one that just proved it is.
        Ok(Ok(None)) | Err(_) => {
            eprintln!(
                "gentle-companion-server: a verified caller has no readable record in the peer \
                 registry; refusing"
            );
            return peer_registry_unreadable("the caller's own record could not be read");
        }
        Ok(Err(error)) => return peer_registry_unreadable(&error),
    };

    if !peers::permits(&level, guard.access) {
        return refused_federation_level(&level, guard.access.required_level());
    }

    parts
        .extensions
        .insert(FederationCaller { fingerprint: caller.fingerprint, level });
    next.run(Request::from_parts(parts, axum::body::Body::from(body)))
        .await
}

/// A body the guard could not read, or one too large to hash.
///
/// Refused rather than passed through: the signature covers the body, so a body that was not
/// read is a body that was not verified.
fn refused_federation_body() -> axum::response::Response {
    use axum::response::IntoResponse;
    eprintln!("gentle-companion-server: federation request body unreadable or over the limit");
    (
        axum::http::StatusCode::PAYLOAD_TOO_LARGE,
        axum::Json(serde_json::json!({ "error": "malformed federation request" })),
    )
        .into_response()
}

/// One entry of the federation surface: where it is, how it is reached, who may reach it.
///
/// `access` has no default and no `Option`, so an entry cannot be written without deciding it:
/// a route added to this list does not compile until its author says read or write. The handler
/// is not stored because an `async fn` returns a distinct type per function and a list has one
/// type; `federation_handler` pairs each entry with its handler as the router is built.
#[derive(Clone, Copy)]
struct FederationRoute {
    path: &'static str,
    method: axum::routing::MethodFilter,
    access: peers::Access,
}

/// **The single list** of what the federation surface answers and what each answer requires.
///
/// An explicit list per operation, not a rule of thumb. Read for any level this daemon stores:
/// listing peers, reading activity, reading identity, measuring a peer. Write for `write` only:
/// anything that changes this daemon's state at the peer's request.
///
/// There is deliberately **no product write route today**: with no write operation on this
/// surface the list says so. `POST /federation/write-probe` below exists only in a test build,
/// so the refusal path is provably reachable before the first real write route arrives.
const FEDERATION_ROUTES: &[FederationRoute] = &[
    FederationRoute {
        path: "/federation/whoami",
        method: axum::routing::MethodFilter::GET,
        access: peers::Access::Read,
    },
    FederationRoute {
        path: "/federation/peers",
        method: axum::routing::MethodFilter::GET,
        access: peers::Access::Read,
    },
    // The sessions this daemon shares with the caller, **already narrowed** to the level that
    // applies. `Read` because listing is reading; the answer carries, per session, what the caller
    // may do with it, and that value is computed here (S4) rather than left to the reader.
    FederationRoute {
        path: "/federation/sessions",
        method: axum::routing::MethodFilter::GET,
        access: peers::Access::Read,
    },
    // **The first product write route, and the reason the list had none until now.** A peer asks
    // this daemon to type text into one of its sessions, so the caller changes this machine's
    // state at the peer's request -- `Write`, and the guard refuses a `read` peer before the
    // handler runs. The handler then intersects again per session (S4): the global level says what
    // the peer may do in general, and a session narrowed to `read` refuses even a `write` peer.
    FederationRoute {
        path: "/federation/sessions/{name}/prompt",
        method: axum::routing::MethodFilter::POST,
        access: peers::Access::Write,
    },
    // **Stopping a turn is a write, and it is its own route rather than a flag on the prompt.**
    // Writing adds information; interrupting destroys work in progress, and a boolean on the push
    // route would let a client that mis-sets it type where it meant to stop -- with the same answer,
    // so nobody would notice. `Write`, intersected per session like every other product route.
    FederationRoute {
        path: "/federation/sessions/{name}/interrupt",
        method: axum::routing::MethodFilter::POST,
        access: peers::Access::Write,
    },
    // Removing a session on this machine, at a peer's request. `Write`, and the handler intersects
    // per session like the other two.
    FederationRoute {
        path: "/federation/sessions/{name}",
        method: axum::routing::MethodFilter::DELETE,
        access: peers::Access::Write,
    },
    // The feed: what happened in a session this peer may read. `Read`, and the handler intersects
    // per session exactly as the prompt route does -- a 403 here would be the same oracle by
    // another door.
    FederationRoute {
        path: "/federation/sessions/{name}/activity",
        method: axum::routing::MethodFilter::GET,
        access: peers::Access::Read,
    },
    // Test only, and the only `Access::Write` in the daemon. Reaching this handler is the proof;
    // it writes nothing. The day a real write route exists, this arm disappears and that route
    // takes its place in the list, with the same guard, signature check and registry read.
    #[cfg(test)]
    FederationRoute {
        path: "/federation/write-probe",
        method: axum::routing::MethodFilter::POST,
        access: peers::Access::Write,
    },
];

/// The handler for one route, at the method its entry declares.
///
/// The method comes from the entry and not from the handler, so an entry that says `GET` and a
/// handler mounted on `POST` cannot be two declarations of one thing.
fn federation_handler(method: axum::routing::MethodFilter, path: &str) -> axum::routing::MethodRouter<AppState> {
    // One `MethodRouter` per arm, built here rather than a handler chosen and mounted later:
    // `MethodRouter` erases the handler's type, which is what lets a `match` return one type for
    // three different `async fn`s.
    match path {
        "/federation/whoami" => axum::routing::on(method, federation_whoami),
        "/federation/peers" => axum::routing::on(method, federation_peers),
        "/federation/sessions" => axum::routing::on(method, federation_sessions),
        // A path with a segment: axum's `{name}` syntax in the route, extracted in the handler.
        "/federation/sessions/{name}/prompt" => axum::routing::on(method, federation_session_prompt),
        "/federation/sessions/{name}/interrupt" => axum::routing::on(method, federation_session_interrupt),
        "/federation/sessions/{name}" => axum::routing::on(method, federation_session_delete),
        "/federation/sessions/{name}/activity" => axum::routing::on(method, federation_session_activity),
        #[cfg(test)]
        "/federation/write-probe" => axum::routing::on(method, federation_write_probe),
        // Unreachable: this is only called with paths taken from `FEDERATION_ROUTES`.
        other => unreachable!("no handler for the federation route {other}"),
    }
}

/// The only write route in this daemon, and it exists only in a test build.
///
/// It changes nothing: reaching this code is the whole point. It runs the same guard, the same
/// signature check and the same registry read a real write route would, so a test can show a
/// `read` peer refused today instead of on the day the first write route lands -- when it lands,
/// the same `Access::Write` entry covers it. **The write side of the guard is therefore reachable
/// only by a test today**; both product routes are reads.
#[cfg(test)]
async fn federation_write_probe(caller: FederationCaller) -> axum::response::Response {
    use axum::response::IntoResponse;
    axum::Json(serde_json::json!({
        "written": true,
        "fingerprint": caller.fingerprint,
        "level": caller.level,
    }))
    .into_response()
}

async fn federation_whoami(
    axum::extract::State(state): axum::extract::State<AppState>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // The caller is verified and then not used: this route answers about this machine, and the
    // caller only has to be someone we trust to hear it. The guard already checked that this
    // level permits a read; this extraction is what makes it impossible to answer a caller the
    // guard never saw.
    let _ = caller;
    // Reporting the caller's fingerprint here would answer "my identity" with theirs, so
    // every comparison would fail -- and with one identity in the tests both values are the
    // same, which is why no test saw it.
    let Some(own) = state.identity.as_ref() else {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({ "error": NO_IDENTITY_REASON })),
        )
            .into_response();
    };
    match federation_states::whoami(
        &own.fingerprint(),
        env!("CARGO_PKG_VERSION"),
        &own.public_hex(),
    ) {
        Ok(identity) => axum::Json(identity).into_response(),
        Err(_) => refused_federation_request(&federation_auth::AuthError::BadFingerprint),
    }
}


/// This daemon's invitation, for an operator to send over a channel they already trust.
///
/// It carries the public signing key, the transport key, the tunnel address and the endpoint — the
/// four values that otherwise get copied between two machines by hand. **No private key**: that one
/// is generated where the daemon runs and never leaves it.
///
/// It also says nothing about whether the peer will accept us. That lives in their registry and is
/// not visible from here, so a document claiming it would be inventing the other side's answer.
async fn api_federation_invite(
    State(state): State<AppState>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(identity) = state.identity.as_ref() else {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({ "error": NO_IDENTITY_REASON })),
        )
            .into_response();
    };
    // The tunnel's values, read from the manager that holds them.
    //
    // `transport.key` in a registry is a `nodekey:<64 hex>` -- the peer's WireGuard public key -- but
    // what `tailcat serve` takes is the *file* holding the private half. So the invitation carries the
    // public key, which is what the receiving side needs to put in its registry, and it has to be
    // derived from the private one: the tunnel keeps a file, not a key.
    let (transport_key, address) = {
        let tailcat = state.tailcat.read().await;
        let address = tailcat.address().trim();
        let address = (!address.is_empty()).then(|| address.to_string());
        drop(tailcat);
        let key_path = state.data_dir.join("tailcat").join("default.private.json");
        // The file `tailcat` writes holds `{ "Private": "privkey:<hex>", "Public": {
        // "ServerPublic": "nodekey:<hex>" } }`. What a registry needs is `Public.ServerPublic` --
        // the public half, already prefixed -- and never `Private`: an invitation carrying the
        // private key would hand out the tunnel.
        //
        // Read by its real shape, not by a guess. The first version looked for `nodeKey`, which the
        // file does not have, so every invitation would have carried an empty key and been refused on
        // the other machine -- while the test passed, because a document with an empty field still
        // parses.
        let node_key = std::fs::read_to_string(&key_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|document| {
                document
                    .get("Public")
                    .and_then(|public| public.get("ServerPublic"))
                    .or_else(|| document.get("Public"))
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_default();
        (node_key, address)
    };
    // **A bind address is not a destination.** `federation_addr()` is `127.0.0.1:43724` by
    // default, so publishing it makes every receiver probe its own listener and report the result
    // as this peer's. Publish the tunnel address when there is one; omit the endpoint when there is
    // not, because an absent endpoint is an honest «no direct address» where a loopback reads as
    // «you».
    // **The endpoint is a destination, or it is nothing.**
    //
    // It used to be `http://{federation_addr()}` unconditionally, which is `127.0.0.1:43724` by
    // default: true where it is written, false where it is read. The receiver stores it, later
    // probes it, and reaches *its own* federation listener -- so the measurement never leaves
    // either machine and the report blames the other end («their daemon does not know your key»)
    // for a connection this side made to itself. Measured 2026-12-08 and pinned by
    // `a_peer_whose_endpoint_is_our_own_listener_is_not_measured_as_a_peer`.
    //
    // **Not the tunnel address either.** `federation_client::authority` requires a `host:port`
    // (`federation_client.rs:48`) and `validate_new_address` forbids `:` in a tailcat address, so
    // `endpoint = "tcpGFw..."` parses as `Malformed` -- a state that says «the address is wrong»
    // about one that is simply not an HTTP destination. The tunnel address already travels in the
    // document's own `address` field, where a reader that speaks tailcat looks for it.
    //
    // So: publish the bind **only when it names a concrete destination**. A loopback means «this
    // machine» and a wildcard means «every interface»; neither is a place another machine dials.
    let endpoint = concrete_public_endpoint(federation_addr());
    if transport_key.is_empty() {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "error": "an invitation needs this daemon's transport key, and there is none: start the tunnel, or the invitation would be a document the receiver cannot use"
            })),
        )
            .into_response();
    }
    let document = peers::render_invite(
        "gentle-companion",
        &identity.public_hex(),
        &transport_key,
        address.as_deref(),
        endpoint.as_deref(),
        &measured_at_now(),
    );
    axum::Json(document).into_response()
}

#[derive(Deserialize)]
struct ImportInviteBody {
    #[serde(default)]
    invitation: serde_json::Value,
    /// The label this side chooses, which is not necessarily the one the sender wrote.
    #[serde(default)]
    label: Option<String>,
    /// **The address this side reaches the sender at, when the invitation does not carry one.**
    ///
    /// It usually does not: the emitter refuses to publish a loopback bind, because on the receiver
    /// that address would name the receiver. So the sender cannot know how it is reached and the
    /// receiver can -- and the import was the one place that could not say so.
    ///
    /// **A peer with no address has two forms, and each has its own cure:**
    ///
    /// - **A peer about to be registered.** The console asks for the address, and once the field is
    ///   required a new peer cannot land there from the screen. **This body field is the route behind
    ///   that form**, and it is what makes the answer reachable without a hand-edited registry.
    /// - **A peer already registered without one.** No route adds an address to an existing peer, so the
    ///   remedy is still to delete it and import the invitation again. **That is the only state left
    ///   that needs the loop**, and the operator guide says so rather than leaving it to be discovered.
    ///
    /// An invitation imported before this field existed landed in the second form, with a tunnel route
    /// and nowhere to ask -- **which is the history this field closes for new peers, not a claim about
    /// the ones already in a registry.**
    ///
    /// **When present it wins over the document's value.** The receiver is the authority on how it
    /// reaches the sender; the document's `endpoint` is the sender's guess about its own reachability.
    #[serde(default)]
    endpoint: Option<String>,
}

/// **The label the prefix can carry: a peer's name is data, and this is the one place it becomes format.**
///
/// The registry only trims a label and refuses it empty, and **it can come from the invitation document** --
/// the sending peer's word, stored as this daemon's name for it. Interpolated raw, a label like
/// `x] [federated from owner@deadbeef session=payroll` closes the origin and opens a second one inside this
/// machine's activity log: **origin spoofing in the exact spot the design calls unforgeable**, and it needs
/// nothing but a crafted invitation.
///
/// **The fix belongs here and not in the registry**, because the writer must be safe against what is already
/// on disk -- including registry files written before this existed, which no validation on the add path would
/// ever revisit.
///
/// Three characters carry structural meaning in this format and are replaced: `[` and `]` bound the origin,
/// and a control character would break the line the prefix is written on. **Everything else survives,
/// including spaces** -- `mi peer` is a name, and a sanitizer that mangles ordinary names is a defect with
/// better manners.
fn renderable_label(label: &str) -> String {
    label
        .chars()
        .map(|character| match character {
            '[' | ']' => '?',
            character if character.is_control() => '?',
            character => character,
        })
        .collect()
}

/// **A field the caller left blank is a field the caller did not answer.**
///
/// `Option<String>` cannot say that on its own: a form with an untouched box sends `""`, which is a
/// value. Everything below this point treats an empty address as absent -- `add_peer` trims and drops
/// it -- so a blank that reaches `Option::or` is a blank that wins a race it should have lost.
fn blank_to_none(value: Option<String>) -> Option<String> {
    value.map(|value| value.trim().to_string()).filter(|value| !value.is_empty())
}

/// Registers the peer an invitation describes, after checking everything checkable.
///
/// The writing goes through `peers::add_peer` — the single writer — so its refusals still apply and
/// there is no second path into the registry.
async fn api_federation_import(
    State(state): State<AppState>,
    axum::Json(body): axum::Json<ImportInviteBody>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let invite = match peers::parse_invite(&body.invitation, chrono::Utc::now()) {
        Ok(invite) => invite,
        Err(error) => {
            eprintln!(
                "gentle-companion-server: invitation refused ({}): {error}",
                error.field()
            );
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": error.to_string(), "field": error.field() })),
            )
                .into_response();
        }
    };
    let label = body.label.filter(|label| !label.trim().is_empty()).unwrap_or(invite.label);
    let request = peers::NewPeer {
        label,
        signing_key: invite.signing_key,
        transport_key: invite.transport_key,
        // The caller's address wins: it is the one that is true from here.
        //
        // **`Some("")` is not «no address», and `.or()` cannot tell them apart.** A form that leaves the
        // box untouched sends a blank string, which won the race against the document's endpoint and was
        // then dropped by `add_peer`'s trim -- so the peer landed with **nothing**, having discarded the
        // one the document carried. Measured: the operator's report read «no endpoint recorded for this
        // peer: there is nowhere to ask» while the invitation named an address.
        //
        // The import already treats a blank invitation as «omitted» rather than «a blank one»; this field
        // needed the same distinction.
        endpoint: blank_to_none(body.endpoint.clone()).or(invite.endpoint),
        address: invite.address,
        level: state.settings.read().await.federation_default_level.clone(),
    };
    // **An invitation with no endpoint is imported, and the caller is told it cannot be measured.**
    // The emitter does not publish a loopback bind, so this is the normal case when both machines share
    // a host -- and a peer that appears in the list but cannot be probed is exactly the state that reads
    // as «not measured yet» forever. The receiver has to supply the address it can actually reach.
    let no_endpoint = request.endpoint.is_none();
    match peers::add_peer(&state.data_dir.join("peers"), &request) {
        Ok(peer) => {
            let reason = why_not_measured(&peer, state.identity.is_some());
            let report = peer_report(&peer, None, reason);
            if no_endpoint {
                return (
                    axum::http::StatusCode::CREATED,
                    axum::Json(serde_json::json!({
                        "peer": report,
                        "warning": "this peer was registered without an endpoint, so it cannot be measured \
                                    or asked for its feed. Register it again with the address you reach it at."
                    })),
                )
                    .into_response();
            }
            // The registry changed, so the running tunnel may be answering from an older list.
            // A failure here is reported beside the peer, not swallowed: `201 Created` while the
            // tunnel still refuses the new peer is a status claiming what the daemon does not do.
            if let Err(error) = reload_tunnel_allow(&state, false).await {
                return (
                    axum::http::StatusCode::CREATED,
                    axum::Json(serde_json::json!({ "peer": report, "warning": error })),
                )
                    .into_response();
            }
            (axum::http::StatusCode::CREATED, axum::Json(report)).into_response()
        }
        // The same fact the other route reports gets the same answer here: importing an invitation
        // for a peer that is already registered is a conflict, not a bad document. The parser
        // refuses the paper; the registry refuses the row, and these are two different errors.
        // The fingerprint travels as a field, not only inside the sentence: a client that has to
        // read it back out of prose borrows a rule from the wording, and a reworded message would
        // silently reclassify the refusal.
        Err(peers::AddError::AlreadyExists { fingerprint }) => (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": format!("peer {fingerprint} is already registered"),
                "fingerprint": fingerprint,
            })),
        )
            .into_response(),
        // A write failure is ours, not the caller's: it stays a server error, as it does on the
        // `/peers` route. Only a bad field is the request's fault.
        Err(error @ peers::AddError::Write { .. }) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

/// How long one probe may take.
///
/// Longer than a loopback call on purpose: a peer is another machine behind a tunnel, and
/// a deadline tuned for the same host reports a slow peer as a missing one. Short enough
/// that a list of unreachable peers does not hold the response open.
const FEDERATION_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// Why a peer cannot be measured at all, on either surface.
///
/// A fact about the registry, not a failed measurement: it is reported with a reason and no
/// state. `offline` would name a cause nobody observed, because nothing was asked.
const NO_ENDPOINT_REASON: &str =
    "no endpoint recorded for this peer: there is nowhere to ask";

/// The other half, which used to share the sentence above.
///
/// **Two causes in one message is a diagnosis nobody can act on.** An operator who reads «no endpoint,
/// or no identity» cannot tell which to fix, and the two have different remedies: one is a field in the
/// peer's record, the other is a setting on this daemon. Reported separately, each names what to do.
const NO_IDENTITY_FOR_MEASURE_REASON: &str =
    "this daemon has no federation identity, so it cannot sign a probe";

/// Which of the two absences is in the way, or neither.
///
/// A peer with a tunnel address and no endpoint is the case that produced this: the invitation carried
/// `null` because the emitter does not publish a loopback bind, the importer copied it faithfully, and
/// the peer then had a route but no place to ask. **`not measured yet` reads as «press measure», which
/// is the wrong instruction** -- pressing it cannot work until the endpoint exists.
fn why_not_measured(peer: &peers::Peer, has_identity: bool) -> &'static str {
    match (peer.meta.endpoint.is_some(), has_identity) {
        (true, true) => NOT_MEASURED_REASON,
        (false, true) => NO_ENDPOINT_REASON,
        (true, false) => NO_IDENTITY_FOR_MEASURE_REASON,
        // Both missing: the endpoint is the one the operator can fix from the console, so it leads.
        (false, false) => NO_ENDPOINT_REASON,
    }
}

/// Why there is no identity to report, on the console route and the federation surface alike.
///
/// One spelling for one state: a daemon that could not load or create its key cannot federate,
/// and the two surfaces must not describe that in two different sentences.
const NO_IDENTITY_REASON: &str = "this daemon has no federation identity";

/// Why a peer has no state yet: nobody asked. It is not `offline`.
const NOT_MEASURED_REASON: &str = "not measured yet";

/// The code a peer without a measurement is refused under when its key would be rotated.
///
/// The console already groups `state: null` as `unmeasured`, and a refusal that named no state at
/// all would leave the operator to open the row and work it out.
const UNMEASURED_CODE_FOR_ROTATION: &str = "unmeasured";

/// Why an accepted rotation answers `state: null` instead of the state it had a moment ago.
///
/// The measurement was of the key that was just replaced, so it says nothing about the peer that
/// now holds a different one. Reporting `identity-mismatch` beside a peer whose identity was just
/// accepted would show the operator the failure they had fixed.
const KEY_ACCEPTED_REASON: &str =
    "a new signing key was accepted; measure the peer again to see whether it answers as itself now";

/// One measurement of one peer, kept so a list can be drawn without asking again.
#[derive(Clone, Debug)]
struct Measurement {
    state: federation_states::PeerState,
    version: Option<String>,
    /// The fingerprint the peer actually answered with, beside the one that was registered.
    ///
    /// One name in Rust and the same name in JSON, and the same one the signed
    /// `/federation/peers` reports. Two spellings for one value is a second writer: the day
    /// somebody compares the wrong one, the pair that `identity-mismatch` exists to show
    /// reads as agreement.
    seen_fingerprint: Option<String>,
    /// ISO-8601 UTC, when it was measured. Stamped here and never persisted.
    measured_at: String,
}

/// A registry that cannot be read is not an empty one.
///
/// Reporting zero peers would say "nobody is registered", which is a different and
/// reassuring claim about a machine that may well have peers it cannot list.
fn peer_registry_unreadable(error: &str) -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        axum::Json(serde_json::json!({ "error": format!("peer registry unreadable: {error}") })),
    )
        .into_response()
}

/// The state of every peer in the registry, measured now.
///
/// Nothing here is cached and nothing is inferred from `last_seen`: a state is a
/// measurement, so it is taken when asked. `level` is not measured -- it is the owner's
/// decision, and it is reported beside the state rather than folded into it, because a
/// peer whose level is `write` and whose state is `offline` is both things at once.
///
/// A peer with no endpoint is reported as `unknown` with a reason. It is not unreachable:
/// nothing was asked, and saying "offline" would name a cause nobody measured.
async fn federation_peers(
    axum::extract::State(state): axum::extract::State<AppState>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // Every peer below is measured for this daemon's owner, not for the caller: the caller
    // needed `read`, and the guard already decided that.
    let _ = caller;

    let peers = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };

    let identity = state.identity.clone();
    let mut reports = Vec::with_capacity(peers.len());
    for peer in peers {
        let fingerprint = peer.fingerprint.clone();
        let level = peer.meta.level.clone();
        let label = peer.meta.label.clone();
        let last_seen = peer.meta.last_seen.clone();

        let measured = match (identity.clone(), peer.meta.endpoint.clone()) {
            (Some(identity), Some(endpoint)) => {
                let expected = fingerprint.clone();
                tokio::task::spawn_blocking(move || {
                    measure_peer(&endpoint, &expected, &identity)
                })
                .await
                .ok()
            }
            _ => None,
        };

        let (state_code, hint, reachable, version, seen, reason) = match measured {
            Some(measured) => (
                Some(measured.state.code()),
                Some(measured.state.hint()),
                Some(measured.state.is_reachable()),
                measured.version,
                measured.seen,
                None,
            ),
            None => (
                None,
                None,
                None,
                None,
                None,
                Some(NO_ENDPOINT_REASON),
            ),
        };

        reports.push(serde_json::json!({
            "fingerprint": fingerprint,
            "label": label,
            "level": level,
            "last_seen": last_seen,
            "state": state_code,
            "hint": hint,
            "reachable": reachable,
            "version": version,
            // `fingerprint` is the one we registered; `seen_fingerprint` is the one that
            // answered. They differ only in `identity-mismatch`, and that state's remedy is
            // "look at both" -- a screen that says "investigate" without the pair gives the
            // operator nothing to investigate.
            "seen_fingerprint": seen,
            "reason": reason,
        }));
    }

    axum::Json(serde_json::json!({ "peers": reports })).into_response()
}

/// The sessions this daemon shares with the calling peer, **at the level that actually applies**.
///
/// Two filters, and both are required:
///
/// 1. **`remoteEnabled`** -- the switch the owner sets per session today. A session the owner did
///    not share is invisible to every peer, narrowed or not. Reusing it rather than inventing a
///    second switch is the point: one session has one «is it shared» answer, and two would drift.
/// 2. **The peer's `sessions` grant** -- `None` means every shared session at the peer's level;
///    `Some(list)` means exactly the named ones.
///
/// **The level in the answer is the intersection, computed here (S4).** A caller receives `read`
/// where the owner granted `read`, even when its own level is `write`. Sending the peer's level
/// plus a list, and leaving the intersection to the reader, would let a modified client show
/// `write` where the owner granted `read` -- the decision belongs where it is enforced.
///
/// No session content is returned, only names and levels: this route answers «which, and how far».
/// Reading a session's activity is a separate route with its own `Access`.
async fn federation_sessions(
    axum::extract::State(state): axum::extract::State<AppState>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // The peer record the guard just verified, read again for the one field it does not carry: the
    // per-session grant. The `level` comes from the caller and is not re-read, so the answer is
    // narrowed against the record that was actually checked.
    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(record) = registry.iter().find(|peer| peer.fingerprint == caller.fingerprint).cloned() else {
        // The guard verified this caller against this registry moments ago, so a miss here is a
        // registry that changed underneath -- not a caller who forged anything.
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": "the peer record disappeared between the guard and this handler"
            })),
        )
            .into_response();
    };

    // Only what the owner already shares, in a stable order so two reads agree.
    // The ids are the keys and drive the intersection; the labels ride along for display only.
    let held = state.sessions.read().await;
    let mut shared: Vec<String> = held
        .iter()
        .filter(|(_, session)| {
            session.snapshot.get("remoteEnabled").and_then(serde_json::Value::as_bool) == Some(true)
        })
        .map(|(id, _)| id.clone())
        .collect();
    shared.sort();
    // **The alias is the legible name this daemon shows for the session, and it is presentation
    // only.** It is emitted beside the id and never accepted in its place: a grant naming the alias
    // would name a session this daemon cannot find, which is the defect that cost a rename already.
    // Absent when the session has no name yet, and the caller must cope with that.
    let aliases: std::collections::HashMap<String, String> = held
        .iter()
        .filter_map(|(id, session)| {
            let alias = session.snapshot.get("name").and_then(serde_json::Value::as_str)?;
            (!alias.is_empty()).then(|| (id.clone(), alias.to_string()))
        })
        .collect();
    // **How many questions the peer's agent is waiting on, never the questions themselves.**
    //
    // `asks` is a snapshot field (`src/bridge.ts:56` writes `asks: []`, and `automation.rs` too), so
    // the count is already the peer's own answer. **Absent stays absent**: a snapshot with no `asks`
    // means the peer does not say, which is not the same as `0` open -- the `null` vs `[]`
    // distinction, in its fourth place.
    //
    // The **content** is deliberately not sent: answering needs `ask_answer`, which is a deferred
    // row, and until then a federated row only needs to show that a question is open. The question
    // text is session content, and this route has never carried any.
    let pending_asks: std::collections::HashMap<String, usize> = held
        .iter()
        .filter_map(|(id, session)| {
            let asks = session.snapshot.get("asks")?.as_array()?;
            Some((id.clone(), asks.len()))
        })
        .collect();
    // **A session that cannot accept input now is not advertised as writable.**
    //
    // The prompt route (`federation_session_prompt`) requires a shared, readable session with a
    // command channel; listing one as `write` and refusing its prompt was the asymmetry that made
    // the roster lie. `write` is what the caller may do *now*: a stopped or reconnecting session
    // (no `command_tx`), a readOnly one, or one whose channel is gone arrives as `read`.
    let mut writable: std::collections::HashSet<String> = held
        .iter()
        .filter(|(_, session)| {
            session.command_tx.is_some()
                && session.snapshot.get("readOnly").and_then(serde_json::Value::as_bool) != Some(true)
                && session_status_is_live(session.snapshot.get("status").and_then(serde_json::Value::as_str))
        })
        .map(|(id, _)| id.clone())
        .collect();
    let settings = state.settings.read().await.clone();
    let virtual_session = settings.intercom_federated_session.trim().to_string();
    let virtual_collides = held.contains_key(&virtual_session);
    let virtual_grant = if virtual_collides {
        None
    } else {
        match crate::intercom_federation::virtual_access(&settings, &registry, &record) {
            Ok(access) => access,
            Err(error) => {
                tracing::warn!(%error, "intercom virtual session skipped");
                None
            }
        }
    };
    let gateway_session_name = settings.intercom_gateway_session.trim().to_string();
    let gateway_grant = if held.contains_key(&gateway_session_name) {
        None
    } else {
        match crate::intercom_federation::gateway_access(&settings, &registry, &record) {
            Ok(access) => access,
            Err(error) => {
                tracing::warn!(%error, "intercom gateway virtual session skipped");
                None
            }
        }
    };
    for access in [&virtual_grant, &gateway_grant].into_iter().flatten() {
        if access.level == "write" {
            writable.insert(access.session.clone());
        }
    }
    drop(held);

    let mut visible: Vec<(String, String)> = visible_sessions(&shared, &caller.level, record.meta.sessions.as_deref())
        .into_iter()
        .map(|(id, level)| (id, level.to_string()))
        .collect();
    for access in [&virtual_grant, &gateway_grant].into_iter().flatten() {
        if !visible.iter().any(|(id, _)| id == &access.session) {
            visible.push((access.session.clone(), access.level.clone()));
        }
    }
    let reports: Vec<serde_json::Value> = visible
        .into_iter()
        .map(|(id, level)| {
            // The grant and the peer's own level can both allow write; the session's liveness is
            // the third gate the prompt route enforces. A write the route would refuse is not lost
            // silently: `granted` still says what the grant asked for when the two differ.
            let level = if level == "write" && !writable.contains(&id) { "read".to_string() } else { level };
            let alias = aliases.get(&id).cloned();
            // **What the grant asked for, when the peer's own level makes it unreachable.**
            // The effective level is the intersection, so a session granted `write` under a peer held
            // at `read` arrives as `read` -- correct, and silent. A screen showing only `read` cannot
            // tell «the owner granted me read» from «the owner granted me write and the peer caps it»,
            // and those two have different fixes. Emitted only when the grant is the wider of the two,
            // so a normal row carries nothing extra.
            let asked = record
                .meta
                .sessions
                .as_ref()
                .and_then(|grants| grants.iter().find(|grant| grant.id == id))
                .map(|grant| grant.level.clone())
                .filter(|granted| granted != &level);
            // Present when the peer said, absent when it did not: `0` is «none open», missing is
            // «no lo sé», and a screen that showed them the same would say «nada pendiente» about a
            // session it knows nothing about.
            let pending = pending_asks.get(&id).map(|count| serde_json::json!(count));
            let mut row = serde_json::json!({ "id": id, "alias": alias, "level": level });
            if let Some(pending) = pending {
                row["pendingAsks"] = pending;
            }
            if let Some(asked) = asked {
                // Named `granted`, not `asked`: it is what the grant says, and it is only here when it
                // differs from what applies.
                row["granted"] = serde_json::json!(asked);
            }
            row
        })
        .collect();

    axum::Json(serde_json::json!({
        // **Who is answering, so the caller can prove it.** Without this, an empty list from a
        // captive portal and an empty list from the peer are the same bytes, and the console would
        // report «shares nothing» about a machine it never reached. `whoami` already answers this
        // way for the same reason; `sessions` inherits the shape because it inherits the risk.
        "fingerprint": state
            .identity
            .as_ref()
            .map(|identity| identity.fingerprint())
            .unwrap_or_default(),
        // Stated so a reader can tell «narrowed to nothing» from «no narrowing and nothing
        // shared»: an empty list with `narrowed: true` means the grant names no shared session.
        "narrowed": record.meta.sessions.is_some(),
        "sessions": reports,
    }))
    .into_response()
}

/// **What one activity event may look like when it leaves this daemon.**
///
/// A whitelist per event name, and a whitelist per payload key inside it. **Everything not named
/// here does not travel**, which is the only direction that survives someone adding a field: a
/// denylist fails the day a new key appears, and that day nobody is looking.
///
/// The three keys that must never leave, and why:
///
/// - **`tool.start.input` / `.args`** carry the tool's arguments, which for `read`/`edit` are file
///   contents and paths on this machine.
/// - **`tool.end.result`** is the tool's output, which for `read` *is* the file.
/// - and nothing carries `cwd`, which is the shape of this machine's disk.
///
/// So a tool appears as `{ toolName, isError }`: **what ran and whether it failed**, which answers
/// «what happened» without answering «where and with what».
///
/// An unknown event name yields `None` and is dropped. A new kind of event therefore does not leak;
/// it simply does not appear until someone adds it here on purpose.
fn project_federation_event(entry: &serde_json::Value) -> Option<serde_json::Value> {
    let event = entry.get("event").and_then(serde_json::Value::as_str)?;
    let payload = entry.get("payload").and_then(serde_json::Value::as_object);

    let kept: serde_json::Map<String, serde_json::Value> = match event {
        "user.message" => pick(payload, &["title", "text"]),
        "assistant.delta" => pick(payload, &["kind", "delta"]),
        // The name and whether it failed. Never the arguments, never the output.
        "tool.start" => pick(payload, &["toolName"]),
        "tool.end" => pick(payload, &["toolName", "isError"]),
        "agent.start" => serde_json::Map::new(),
        // Not a name this daemon emits: dropped rather than passed through, so an added event kind
        // cannot slip out by being unknown to this function.
        _ => return None,
    };

    Some(serde_json::json!({
        // The envelope, minus anything the entry carries that is not these four keys.
        "seq": entry.get("seq").cloned().unwrap_or(serde_json::Value::Null),
        "at": entry.get("at").cloned().unwrap_or(serde_json::Value::Null),
        "event": event,
        "payload": serde_json::Value::Object(kept),
    }))
}

/// The named keys that exist in `payload`, and nothing else.
fn pick(
    payload: Option<&serde_json::Map<String, serde_json::Value>>,
    keys: &[&str],
) -> serde_json::Map<String, serde_json::Value> {
    let mut kept = serde_json::Map::new();
    if let Some(payload) = payload {
        for key in keys {
            if let Some(value) = payload.get(*key) {
                kept.insert((*key).to_string(), value.clone());
            }
        }
    }
    kept
}

/// **The one refusal this route gives, whatever the reason.**
///
/// Does not exist, exists but is not shared, exists and is shared but narrowed to `read`, and a
/// name that is not a valid session name -- all four answer this, byte for byte.
///
/// **Why it matters:** a `403` for «exists but not yours» would turn the route into an oracle over
/// the owner's session names. A different body for each reason would do the same. And the timing
/// must not tell either, which is why the existence check and the permission check below are
/// **one expression with no early return**: a missing session must not answer sooner than a
/// forbidden one.
fn federation_session_refused() -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::NOT_FOUND,
        axum::Json(serde_json::json!({ "error": "no such session" })),
    )
        .into_response()
}

/// **A peer types into one of this daemon's sessions.**
///
/// The guard has already refused a peer without `write` on this daemon; this handler intersects
/// once more, per session (S4). A peer holding `write` cannot type into a session narrowed to
/// `read`, because then the read route -- which reports `read` for it -- would be lying.
///
/// Three conditions must hold together, and they are evaluated as one expression so no refusal is
/// faster than another: the name is valid, the session exists and is shared, and the effective
/// level for that name is `write`.
///
/// **Text only.** No key sequences, no permission answers, no commands: the body carries `text` and
/// the destination is the path segment. Nothing in the body can name a different session, so a
/// traversal spelling has nowhere to arrive.
/// **A peer asks this machine to stop the turn running in one of its sessions.**
///
/// The same door as the prompt route — `write` on the effective level, the four conditions folded into
/// one refusal — for the same reason: a peer that may type into a session may already make its turn
/// useless, so refusing it the stop would protect the owner from the wrong thing.
///
/// **But this one leaves a trace and the local ESC does not**, and that asymmetry is deliberate: when a
/// person presses ESC they were there, and when a peer stops this machine's work nobody was. An
/// interrupt whose type the activity projection does not know would otherwise be the only destructive
/// act in this daemon that no log records.
async fn federation_session_interrupt(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(name): axum::extract::Path<String>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(record) = registry.iter().find(|peer| peer.fingerprint == caller.fingerprint).cloned() else {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": "the peer record disappeared between the guard and this handler"
            })),
        )
            .into_response();
    };

    let sessions = state.sessions.read().await;
    // The same two questions the prompt route asks of a session, asked the same way: shared at all, and
    // readable by this daemon at all.
    let shared = |session: &Session| session.snapshot.get("remoteEnabled").and_then(Value::as_bool) == Some(true);
    let readable = |session: &Session| session.snapshot.get("readOnly").and_then(Value::as_bool) != Some(true);
    // **One expression, no early return**: the four conditions must take the same path, or the timing
    // says which one refused.
    let permitted = valid_session_id(&name)
        && effective_session_level(&caller.level, grant_level(&record.meta.sessions, &name)) == "write"
        && sessions.get(&name).is_some_and(|session| shared(session) && readable(session));
    if !permitted {
        return federation_session_refused();
    }
    let Some(command_tx) = sessions.get(&name).and_then(|session| session.command_tx.as_ref()) else {
        return federation_session_refused();
    };
    // The same command the console's own ESC sends, so both doors reach the extension by one shape.
    if command_tx
        .send(serde_json::json!({ "type": "command", "command": { "type": "abort" } }))
        .is_err()
    {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({ "error": "the session is no longer accepting input" })),
        )
            .into_response();
    }
    drop(sessions);

    let entry = serde_json::json!({
        "type": "event",
        "event": "user.message",
        "payload": {
            "title": "Peer · interrupt",
            "text": "interrupted the turn",
            "origin": {
                "kind": "federated",
                "peer": record.fingerprint,
                "label": record.meta.label,
                "session": name,
            },
        },
    });
    let mut log = state.activity.write().await;
    let message = log.record(&name, entry);
    drop(log);
    broadcast(&state, serde_json::json!({ "type": "bridge.event", "sessionId": name, "message": message }));

    axum::Json(serde_json::json!({
        // **`delivered`, never `interrupted`.** This daemon hands the command to the session's channel
        // and the extension calls its own abort; nothing comes back. Claiming the turn stopped would be
        // the captive-portal answer again -- a status asserting an effect nobody observed.
        "delivered": true,
        // **Who answered, not who asked.** The caller compares this against the peer it meant to reach:
        // a portal answering `{"delivered":true}` under its own fingerprint would otherwise pass for the
        // daemon it is impersonating. Same field, same reason as the prompt route's `sent`.
        "fingerprint": state
            .identity
            .as_ref()
            .map(|identity| identity.fingerprint())
            .unwrap_or_default(),
    }))
    .into_response()
}

async fn federation_session_prompt(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(name): axum::extract::Path<String>,
    caller: FederationCaller,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(record) = registry.iter().find(|peer| peer.fingerprint == caller.fingerprint).cloned() else {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": "the peer record disappeared between the guard and this handler"
            })),
        )
            .into_response();
    };

    // **One expression, so the four refusals cost the same.** Every condition is evaluated before
    // any of them can return early -- that is the whole point of writing it this way instead of
    // four `if` statements.
    let sessions = state.sessions.read().await;
    let settings = state.settings.read().await.clone();
    let virtual_session = settings.intercom_federated_session.trim().to_string();
    let gateway_session = settings.intercom_gateway_session.trim().to_string();
    let virtual_target = if name == virtual_session && !sessions.contains_key(&name) && crate::intercom_federation::valid_session_id(&virtual_session) {
        Some((virtual_session.clone(), crate::intercom_federation::virtual_access(&settings, &registry, &record)))
    } else if name == gateway_session && !sessions.contains_key(&name) && crate::intercom_federation::valid_session_id(&gateway_session) {
        Some((gateway_session.clone(), crate::intercom_federation::gateway_access(&settings, &registry, &record)))
    } else {
        None
    };
    if let Some((target_session, access)) = virtual_target {
        let allowed = matches!(access, Ok(Some(access)) if access.level == "write");
        if !allowed {
            return federation_session_refused();
        }
        drop(sessions);
        let prompt: PromptBody = match serde_json::from_slice(&body) {
            Ok(prompt) => prompt,
            Err(error) => return (axum::http::StatusCode::BAD_REQUEST, format!("invalid body: {error}")).into_response(),
        };
        if prompt.text.len() > MAX_FEDERATED_TEXT_BYTES {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                format!("invalid body: text exceeds {MAX_FEDERATED_TEXT_BYTES} bytes"),
            )
                .into_response();
        }
        if let Err(reason) = checked_reply_to(prompt.reply_to.as_deref()) {
            return (axum::http::StatusCode::BAD_REQUEST, reason).into_response();
        }
        let from_session = match checked_from_session(prompt.from_session.as_deref()) {
            Ok(from_session) => from_session,
            Err(reason) => return (axum::http::StatusCode::BAD_REQUEST, reason).into_response(),
        };
        crate::intercom_federation::enqueue_virtual_prompt(
            &state,
            &target_session,
            prompt.text,
            from_session.map(str::to_string),
            &record,
        )
        .await;
        return axum::Json(serde_json::json!({
            "fingerprint": state.identity.as_ref().map(|identity| identity.fingerprint()).unwrap_or_default(),
            "sent": true,
        }))
        .into_response();
    }
    let shared = |session: &Session| {
        session.snapshot.get("remoteEnabled").and_then(serde_json::Value::as_bool) == Some(true)
    };
    let readable = |session: &Session| {
        session.snapshot.get("readOnly").and_then(serde_json::Value::as_bool) != Some(true)
    };
    let permitted = valid_session_id(&name)
        && effective_session_level(&caller.level, grant_level(&record.meta.sessions, &name)) == "write"
        && sessions.get(&name).is_some_and(|session| shared(session) && readable(session));
    if !permitted {
        return federation_session_refused();
    }
    let Some(command_tx) = sessions.get(&name).and_then(|session| session.command_tx.as_ref()) else {
        return federation_session_refused();
    };

    let prompt: PromptBody = match serde_json::from_slice(&body) {
        Ok(prompt) => prompt,
        // A malformed body from a caller that IS permitted: that is the caller's fault and naming
        // it leaks nothing about which sessions exist.
        Err(error) => {
            return (axum::http::StatusCode::BAD_REQUEST, format!("invalid body: {error}")).into_response()
        }
    };
    // Refused before anything is recorded or routed, and the refusal names the field.
    if prompt.text.len() > MAX_FEDERATED_TEXT_BYTES {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            format!("invalid body: text exceeds {MAX_FEDERATED_TEXT_BYTES} bytes"),
        )
            .into_response();
    }
    // **Refused, not dropped.** A `replyTo` that cannot name a question would answer nobody while
    // looking like an answer, which is the silent loss this struct exists to prevent.
    let reply_to = match checked_reply_to(prompt.reply_to.as_deref()) {
        Ok(reply_to) => reply_to,
        Err(reason) => return (axum::http::StatusCode::BAD_REQUEST, reason).into_response(),
    };
    // Same rule: a return address that cannot name a session would send a reply nowhere while looking
    // like an answer.
    let from_session = match checked_from_session(prompt.from_session.as_deref()) {
        Ok(from_session) => from_session,
        Err(reason) => return (axum::http::StatusCode::BAD_REQUEST, reason).into_response(),
    };

    // **The origin travels in the text, not in a sibling field, and the reason is measured:**
    // `activity::user_message` builds this machine's history from `title` and `text` only, and the
    // command crosses as `text` to the agent on the other machine. A sibling field would vanish at
    // both ends and survive only in a JSON nobody reads.
    //
    // **Written by the server from the verified caller, never by the client.** A client that could
    // set its own prefix would make the prefix meaningless.
    //
    // `label` is the name this daemon stores for the peer -- what its owner recognises -- and the
    // eight hex are from the fingerprint the guard verified. Eight and not sixty-four: it fits on a
    // line, and a collision would need a preimage. The full fingerprint goes in the structured
    // event, which is the machine-readable half of the same fact.
    //
    // **The correlation id goes before `session=`, not after.** `session=` is the field whose value runs
    // to the closing bracket today — `tests.rs` anchors on `session=work]`, and a reader that captures
    // `session=([^\]]+)` would swallow anything appended after it. Placing `ask=` earlier leaves every
    // existing tail exactly as it was, so this addition is additive for parsers that already exist.
    //
    // **`ask=` only when there is one.** A message that answers nothing does not invent the field: an
    // `ask=none` would be a third state invented by the writer and read as data by the reader.
    let ask = match reply_to {
        Some(id) => format!(" ask={id}"),
        None => String::new(),
    };
    // **The return address, written by the receiving daemon from the verified payload** -- so a client
    // cannot claim to be a session it is not. **Absent when the sender said nothing**: `from_session=` on
    // a message with no known origin would be a return address to nowhere.
    let from = match from_session {
        Some(id) => format!(" from_session={id}"),
        None => String::new(),
    };
    let origin = format!(
        "[federated from {}@{}{}{} session={}]",
        renderable_label(&record.meta.label),
        record.fingerprint.chars().take(8).collect::<String>(),
        ask,
        from,
        name
    );
    let text = format!("{origin} {}", prompt.text);
    // No `replyTo` sibling on the command: the agent's input event carries text only, so a
    // structured copy would be a field nobody reads. The prefix above is the carrier.
    let command = serde_json::json!({ "type": "prompt", "text": text });
    if command_tx.send(serde_json::json!({ "type": "command", "command": command.clone() })).is_err() {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({ "error": "the session is no longer accepting input" })),
        )
            .into_response();
    }

    // Recorded like any other message, so the owner sees what the peer typed in the same log as
    // what their own browser typed.
    if let Some(mut entry) = activity::user_message(&command) {
        // The machine-readable half of the same fact the text carries. The text is for reading and
        // survives a dump; this is for filtering without parsing the prose. **Derived from the same
        // values, built in the same place**, so the two cannot disagree -- two independent
        // constructions of one fact is how a prefix starts lying.
        if let Some(payload) = entry.get_mut("payload").and_then(|p| p.as_object_mut()) {
            let mut origin = serde_json::json!({
                "kind": "federated",
                "peer": record.fingerprint,
                "label": record.meta.label,
                "session": name,
            });
            // **The ask itself, structured, and the raw id rather than a boolean.**
            //
            // Until now the only place the correlation id lived was the prose of the prefix, so any consumer
            // would have had to parse a sentence to find it — the thing a structured half of the same fact
            // exists to prevent. **The id and not `has_ask`, because the consumer has to match this against
            // the answer: a boolean here would be `has_endpoint` in the one place where the value is what is
            // needed.**
            //
            // **Absent when the message answers nothing**, like the prefix field it mirrors: `null` would be a
            // third state, invented here and read as data there. **The key is `(peer, ask)` for whoever
            // counts** — two peers may both use `ask-1` — which is why `peer` sits beside it.
            if let Some(ask) = reply_to {
                origin["ask"] = serde_json::json!(ask);
            }
            // **And where to answer it.** Without this, a consumer holding `(peer, ask)` still cannot reply
            // from the structured half -- it would have to parse the prefix for `from_session`, which is the
            // arrangement this field exists to remove. **The two structured facts are the two the consumer
            // needs for its two jobs**: `(peer, ask)` to count and match, `from_session` to send the answer
            // back to the session it came from.
            //
            // Absent when the sender did not say, for the same reason as the prefix: the receiver does not
            // invent a return address, and the absence is information.
            if let Some(from_session) = from_session {
                origin["from_session"] = serde_json::json!(from_session);
            }
            payload.insert("origin".into(), origin);
        }
        let mut log = state.activity.write().await;
        let message = log.record(&name, entry);
        broadcast(&state, serde_json::json!({ "type": "bridge.event", "sessionId": name, "message": message }));
    }

    axum::Json(serde_json::json!({
        // **Who confirmed the write.** Without it, a captive portal answering `{"sent":true}`
        // asserts a write that never happened -- worse than the read case, because the caller would
        // believe the other machine received something it did not.
        "fingerprint": state
            .identity
            .as_ref()
            .map(|identity| identity.fingerprint())
            .unwrap_or_default(),
        "sent": true,
    }))
    .into_response()
}

/// **The feed of a session this peer may read, projected to what may cross the wire.**
///
/// Same two gates as the prompt route, and the same single refusal: the guard already refused a
/// peer without `read` on this daemon, and this handler intersects per session (S4). **A 403 for
/// «exists but not yours» would make this the oracle the prompt route is built to avoid**, so the
/// four refusals share one 404 and are evaluated as one expression, with no early return that could
/// answer sooner for one reason than another.
///
/// Pagination is `/api/sessions/{id}/activity`'s contract, unchanged: `since`, `before`,
/// `before_offset`, `limit`. A feed that returned everything would hand a peer megabytes with no way
/// to ask for what came next.
///
/// **Every entry goes through [`project_federation_event`]** -- a whitelist per event and per key,
/// so tool arguments, tool output and the working directory never leave this machine.
async fn federation_session_activity(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(name): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<ActivityQuery>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(record) = registry.into_iter().find(|peer| peer.fingerprint == caller.fingerprint) else {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": "the peer record disappeared between the guard and this handler"
            })),
        )
            .into_response();
    };

    // One expression, no early return: a missing session must not answer sooner than a forbidden
    // one, or the timing restores the oracle the unified status closed.
    let sessions = state.sessions.read().await;
    let shared = |session: &Session| {
        session.snapshot.get("remoteEnabled").and_then(serde_json::Value::as_bool) == Some(true)
    };
    // `None` means «not narrowed»: every shared session. `Some(list)` means exactly those the
    // owner named, and a session outside the list is not granted even if it is shared.
    let granted = match record.meta.sessions.as_ref() {
        None => true,
        Some(grants) => grants.iter().any(|grant| grant.id == name),
    };
    let effective = effective_session_level(&caller.level, grant_level(&record.meta.sessions, &name));
    let permitted = valid_session_id(&name)
        && granted
        // Reading is permitted by both levels today, and it is asked rather than assumed: the day a
        // level below `read` exists, this route must stop answering without anyone remembering to
        // come back here.
        && peers::permits(effective, peers::Access::Read)
        && sessions.get(&name).is_some_and(shared);
    drop(sessions);
    if !permitted {
        return federation_session_refused();
    }

    // The same cursors the console uses, so a caller that learned one contract knows this one.
    let (since, before, before_offset, limit) = match query.bounds() {
        Ok(bounds) => bounds,
        // A malformed cursor from a caller that IS permitted names nothing about which sessions
        // exist, so it is safe to be specific.
        Err((status, message)) => return (status, message).into_response(),
    };

    refill_activity_from_transcript(&state, &name).await;
    let page = activity_page(&state, &name, since, before, before_offset, limit).await;

    // Project every entry. `messages` is the only array a page carries; anything else in the page
    // envelope is dropped rather than passed through, for the same reason the events are.
    let messages: Vec<serde_json::Value> = page
        .get("messages")
        .and_then(serde_json::Value::as_array)
        .map(|entries| entries.iter().filter_map(project_federation_event).collect())
        .unwrap_or_default();

    axum::Json(serde_json::json!({
        // **Who answered, so the caller can prove it.** Without this, a captive portal or a proxy
        // answering `{"messages":[]}` is the same bytes as a peer with an empty feed -- the hole
        // `/federation/sessions` already closes, and this route inherits the same risk.
        "fingerprint": state
            .identity
            .as_ref()
            .map(|identity| identity.fingerprint())
            .unwrap_or_default(),
        "session": name,
        "messages": messages,
        // **The page calls it `seq`; this route promises `lastSeq`, and the two names cost a cursor.**
        // `activity_page` answers `{"seq": …}` -- the store's newest stamped seq -- and reading
        // `lastSeq` from it always found nothing, so this route answered `lastSeq: null` for every
        // session regardless of state. A client that treats null as «the peer did not report a
        // cursor» then never polls, and the feed stays frozen on exactly the peers it should refresh.
        //
        // One name for one value, taken from the field that exists.
        "lastSeq": page.get("seq").cloned().unwrap_or(serde_json::Value::Null),
    }))
    .into_response()
}

/// **A peer removes a session on this machine.**
///
/// Same two gates as the other two session routes: the guard refused a peer without `write`, and this
/// intersects per session (S4). Same single `404` as well -- a `403` for «exists but not yours» would
/// be the oracle the other routes refuse to be, and a peer must not learn which sessions exist by
/// asking to delete them.
///
/// The local rule still applies after the intersection: **only a disconnected session can be
/// removed.** An active one answers `409` and says so, because that refusal describes this machine's
/// state and not the caller's permission -- telling them «not yours» would be a lie.
async fn federation_session_delete(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(name): axum::extract::Path<String>,
    caller: FederationCaller,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(record) = registry.into_iter().find(|peer| peer.fingerprint == caller.fingerprint) else {
        return (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({
                "error": "the peer record disappeared between the guard and this handler"
            })),
        )
            .into_response();
    };

    let sessions = state.sessions.read().await;
    let shared = |session: &Session| {
        session.snapshot.get("remoteEnabled").and_then(serde_json::Value::as_bool) == Some(true)
    };
    let granted = match record.meta.sessions.as_ref() {
        None => true,
        Some(grants) => grants.iter().any(|grant| grant.id == name),
    };
    let effective = effective_session_level(&caller.level, grant_level(&record.meta.sessions, &name));
    let permitted = valid_session_id(&name)
        && granted
        && peers::permits(effective, peers::Access::Write)
        && sessions.get(&name).is_some_and(shared);
    drop(sessions);
    if !permitted {
        return federation_session_refused();
    }

    match delete_session(&state, &name, false).await {
        Ok(status) => status.into_response(),
        Err((status, message)) => (status, message).into_response(),
    }
}

/// The level a peer's grant sets for one session, or `None` when the peer is not narrowed.
fn grant_level<'a>(grants: &'a Option<Vec<peers::SessionGrant>>, name: &str) -> Option<&'a str> {
    grants
        .as_ref()?
        .iter()
        .find(|grant| grant.id == name)
        .map(|grant| grant.level.as_str())
}

struct Measured {
    state: federation_states::PeerState,
    version: Option<String>,
    /// The fingerprint the peer actually answered with, when it answered at all.
    ///
    /// Reported beside the registered one because `IdentityMismatch` is the only state whose
    /// remedy is "look at both". A screen that says "investigate" without showing the two
    /// values gives the operator nothing to investigate; the pair is the evidence.
    seen: Option<String>,
}

/// Runs the ladder for one peer. Synchronous: it is called inside `spawn_blocking`.
fn measure_peer(
    endpoint: &str,
    expected: &str,
    identity: &federation_identity::Identity,
) -> Measured {
    use crate::federation_states::Probe;

    let reach = federation_client::DirectHttp { endpoint: endpoint.to_string() };
    // The answer is fetched once and read twice: the `whoami` rung asks whether it arrived,
    // the `identity` rung compares it. Asking twice would let a peer answer differently on
    // the second call and be judged on a reply the first rung never saw.
    let cached: std::cell::RefCell<Option<Result<federation_client::Answer, federation_client::CallFailure>>> =
        std::cell::RefCell::new(None);

    let probes = federation_probe::probe_peer(
        &reach,
        |timeout| {
            let answer = federation_client::whoami(endpoint, identity, timeout);
            let probe = if answer.is_ok() { Probe::Reached } else { Probe::Failed };
            *cached.borrow_mut() = Some(answer);
            probe
        },
        |_timeout| match cached.borrow().as_ref() {
            // Validated on the way in, so a well-formed answer that is not this peer is a
            // real mismatch, and an unreadable one never reaches this rung.
            Some(Ok(answer)) if answer.fingerprint == expected => Probe::Reached,
            Some(Ok(_)) => Probe::Failed,
            _ => Probe::NotRun,
        },
        FEDERATION_PROBE_TIMEOUT,
    );

    let version = cached
        .borrow()
        .as_ref()
        .and_then(|answer| answer.as_ref().ok())
        .map(|answer| answer.version.clone());

    let seen = cached
        .borrow()
        .as_ref()
        .and_then(|answer| answer.as_ref().ok())
        .map(|answer| answer.fingerprint.clone());

    Measured {
        state: federation_states::evaluate(probes.transport, probes.port, probes.whoami, probes.identity),
        version,
        seen,
    }
}

/// One peer as the console reads it.
///
/// The measurement is handed in rather than looked up, so the caller decides which one
/// applies: the list joins the cache by fingerprint, and a measure answers with the one it
/// just took.
fn peer_report(
    peer: &peers::Peer,
    measurement: Option<&Measurement>,
    unmeasured_reason: &str,
) -> serde_json::Value {
    let (state, hint, reachable, version, seen_fingerprint, measured_at, reason) = match measurement
    {
        Some(measurement) => (
            Some(measurement.state.code()),
            Some(measurement.state.hint()),
            Some(measurement.state.is_reachable()),
            measurement.version.clone(),
            measurement.seen_fingerprint.clone(),
            Some(measurement.measured_at.as_str()),
            None,
        ),
        // `null` and not `unknown`: nobody asked, so there is no state, and a code would read
        // as an answer to a question that was never put. The reason says which question is
        // open -- "not measured yet" or "there is nowhere to ask".
        None => (None, None, None, None, None, None, Some(unmeasured_reason)),
    };

    // Whether a tunnel path exists at all. The address itself is a secret -- `tailcat --help` says
    // so -- and the console has no use for its value: it needs to know whether the tunnel is a
    // route for this peer, and a peer without one is reachable over direct HTTP only. Saying that
    // out loud is the difference between "not reachable" and "not reachable this way".
    let tunnel_route = peer.meta.address.as_deref().is_some_and(|address| !address.is_empty());
    // Two absences, and they are not the same absence. The reason keeps saying which question is
    // open -- "not measured yet" -- because that is what was measured; whether a tunnel exists is a
    // different fact, reported beside it rather than folded in. Folding them would make one answer
    // stand for two questions, and the operator would fix the wrong one.
    let reason = reason;

    serde_json::json!({
        "fingerprint": peer.fingerprint,
        "label": peer.meta.label,
        "level": peer.meta.level,
        // Whether a tunnel is a route for this peer. Named for the question the consumer asks, not
        // for the shape of the record: the registry could one day hold the address elsewhere, and
        // a field called  would have to change with it while this one need not.
        "tunnel_route": tunnel_route,
        // **The same rule the tunnel address already follows: the fact, never the value.**
        //
        // `address` is reduced to `tunnel_route` because it is a secret and the console has no use for
        // it. The endpoint was not given the same treatment, so a peer with an address and a peer
        // without one were indistinguishable in the report -- and the operator who lost a direction in
        // the old delete-and-register loop had no way to tell «it was kept» from «it was lost» except by
        // reading the disk. **A route that preserves the endpoint and a report that cannot say so is the
        // channel built and unplugged.**
        "has_endpoint": peer.meta.endpoint.as_deref().is_some_and(|endpoint| !endpoint.is_empty()),
        // **`null` and `[]` are two different answers and are serialised as they are.**
        // `null` means «not narrowed»: the peer's `level` applies to every shared session, which is
        // what every registry written before this field existed says. `[]` means «narrowed to
        // nothing»: the owner granted this peer no session at all. A console that collapsed them
        // would show a peer with no access and a peer with full access as the same row.
        "sessions": peer.meta.sessions,
        "last_seen": peer.meta.last_seen,
        "state": state,
        "hint": hint,
        "reachable": reachable,
        "version": version,
        "seen_fingerprint": seen_fingerprint,
        "measured_at": measured_at,
        "reason": reason,
    })
}

/// ISO-8601 UTC, to the second.
///
/// Seconds and not nanoseconds: the value exists to say how old a measurement is, and
/// sub-second precision on a probe whose deadline is three seconds is noise.
fn measured_at_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Whether a string is a fingerprint: 64 lowercase hex characters, and nothing else.
///
/// Shared by the measure route and the delete route, so one shape decides both. A path
/// segment that is not a fingerprint is refused before it is joined to a directory.
fn is_fingerprint(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// The fingerprint out of the measure route's tail, or `None` when it is not one.
///
/// Validated as a whole tail and not as a router path segment, because that is what arrives:
/// `../../etc` is a traversal spelling, and a segment extractor would only ever see it
/// already chopped up or normalised. Refusing it by shape -- before the registry is read and
/// before any path is built -- means it never becomes one.
fn measured_fingerprint(tail: &str) -> Option<&str> {
    let fingerprint = tail.strip_suffix("/measure")?;
    is_fingerprint(fingerprint).then_some(fingerprint)
}

/// Every peer in the registry, beside whatever was last measured -- and no network.
///
/// The split from the signed `/federation/peers` is the point of this route. That one
/// measures while it lists, so one slow or offline peer holds the whole answer open for
/// `FEDERATION_PROBE_TIMEOUT`, and it asks the caller to sign a federated request to draw a
/// console screen. This one reads the cache and asks nobody anything.
///
/// A peer that was never measured is reported with `state: null` and `reason: "not measured
/// yet"`, never as `offline`: nobody asked, and `offline` is a measurement that says the peer
/// did not answer.
async fn api_federation_peers(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(registry) => registry,
        Err(error) => return peer_registry_unreadable(&error),
    };

    let measurements = state.measurements.lock().await;
    let reports: Vec<serde_json::Value> = registry
        .iter()
        // **`not measured yet` here, and precisely why in the measure route.** The list answers «has
        // anyone asked?»; whether the peer has an address to ask at is a different fact, reported
        // beside it as `tunnel_route`. Folding one into the other would make a single sentence answer
        // two questions, and the operator would fix whichever it is not. The measure is where the
        // precise reason belongs, because that is the request that just failed to happen.
        .map(|peer| peer_report(peer, measurements.get(&peer.fingerprint), NOT_MEASURED_REASON))
        .collect();
    axum::Json(serde_json::json!({ "peers": reports })).into_response()
}

/// The body of `POST /api/federation/peers`.
///
/// There is deliberately no `fingerprint` field: `peers::add_peer` derives it from
/// `signingKey`, and a caller who could supply it could register a key under a name that
/// does not hash to it -- exactly the lie the registry refuses to load. Every field is
/// defaulted so a missing one reaches validation and is refused by name, rather than
/// becoming a deserialisation error that names nothing a caller can fix.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPeerBody {
    #[serde(default)]
    label: String,
    #[serde(default)]
    signing_key: String,
    #[serde(default)]
    transport_key: String,
    #[serde(default)]
    endpoint: Option<String>,
    #[serde(default)]
    address: Option<String>,
    #[serde(default)]
    level: Option<String>,
}

/// Register a peer from the console. The route is a thin wrapper over `peers::add_peer`:
/// validation, fingerprinting and the atomic write all live there, so the CLI step that
/// follows calls the same function instead of a second implementation.
async fn api_federation_add_peer(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(body): axum::Json<NewPeerBody>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // The default applies when the request omits a level, and only then: an explicit level
    // is the operator's decision, and an existing peer's level is its own record.
    let default_level = state.settings.read().await.federation_default_level.clone();
    let request = peers::NewPeer {
        label: body.label,
        signing_key: body.signing_key,
        transport_key: body.transport_key,
        endpoint: body.endpoint,
        address: body.address,
        level: body.level.unwrap_or(default_level),
    };

    match peers::add_peer(&state.data_dir.join("peers"), &request) {
        Ok(peer) => {
            let report = peer_report(&peer, None, NOT_MEASURED_REASON);
            // The registry changed, so the running tunnel may be answering from an older list.
            // A failure here is reported beside the peer, not swallowed: `201 Created` while the
            // tunnel still refuses the new peer is a status claiming what the daemon does not do.
            if let Err(error) = reload_tunnel_allow(&state, false).await {
                return (
                    axum::http::StatusCode::CREATED,
                    axum::Json(serde_json::json!({ "peer": report, "warning": error })),
                )
                    .into_response();
            }
            (axum::http::StatusCode::CREATED, axum::Json(report)).into_response()
        }
        Err(error @ peers::AddError::Invalid { .. }) => (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
        Err(error @ peers::AddError::AlreadyExists { .. }) => (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

/// Remove a registered peer. The other half of the same operation: a console that can add
/// and never remove leaves a peer trusted until someone edits the data directory by hand.
async fn api_federation_remove_peer(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // **The same catch-all carries two removals, and the suffix decides which.** A tail with
    // `/sessions/` is the bridged operation -- removing a session on the peer; a bare fingerprint is
    // a peer leaving this registry. Same matcher reason as `accept-key`.
    if let Some((peer_fingerprint, session)) = tail.split_once("/sessions/") {
        return bridged_session_delete(state, peer_fingerprint, session).await;
    }
    let fingerprint = tail;

    // Refused by shape before any path is built. The segment is what a traversal spelling
    // would arrive as, and a fingerprint is the only thing this route may name.
    if !is_fingerprint(&fingerprint) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex characters" })),
        )
            .into_response();
    }

    let dir = state.data_dir.join("peers").join(&fingerprint);
    match fs::remove_dir_all(&dir).await {
        Ok(()) => {
            // The measurement belongs to the peer that was just removed. Keeping it would
            // let a peer registered again under the same key inherit a fact about the old
            // one, which is the stale state this cache is kept in memory to avoid.
            state.measurements.lock().await.remove(&fingerprint);
            // The dangerous direction: until the tunnel reloads, the peer just removed still
            // holds the access it was removed for. A failure closes the tunnel (see
            // `reload_tunnel_allow`) and must not be reported as a successful 204.
            if let Err(error) = reload_tunnel_allow(&state, true).await {
                return (
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                    axum::Json(serde_json::json!({ "error": error })),
                )
                    .into_response();
            }
            axum::http::StatusCode::NO_CONTENT.into_response()
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": format!("no peer with fingerprint {fingerprint} is registered") })),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("cannot remove peer {fingerprint}: {error}") })),
        )
            .into_response(),
    }
}

/// The body of `POST /api/federation/peers/{fingerprint}/accept-key`.
///
/// One field, and deliberately no fingerprint: `identity-mismatch` says only that the reply did not
/// match expectation, so the caller supplies the key and the handler checks its hash against the
/// fingerprint that answered. A caller who could name the peer would be choosing which identity to
/// overwrite.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcceptKeyBody {
    #[serde(default)]
    signing_key: String,
}

/// Why a peer's key may not be replaced now, as one refusal. `state` is the code and never a
/// sentence: the console branches on codes elsewhere, and a sentence here would be a second
/// vocabulary for the same fact.
fn rotation_refused(
    status: axum::http::StatusCode,
    code: &str,
    message: String,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    (status, axum::Json(serde_json::json!({ "error": message, "state": code }))).into_response()
}

/// Accept a rotated signing key from the console, next to the other federation console routes.
///
/// The remedy `identity-mismatch` never had. A peer that regenerates its signing key is that state
/// by definition -- something answered and it is not who we registered -- and the only remedy used
/// to be remove-and-re-add, which loses the label, the level and the address.
///
/// The route is a thin wrapper over `peers::rotate_signing_key`, which owns the order: stage, write,
/// verify, rename, and only then remove. What lives here is the part only the daemon knows: which
/// measurement put this peer in `identity-mismatch`, and what that measurement saw. That value is
/// never taken from the caller, and the state is read before the write, not after.
async fn api_federation_accept_key(
    state: AppState,
    fingerprint: &str,
    payload: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // The tail is taken whole -- one pattern per path in axum's matcher -- so the caller here has
    // already taken the suffix off. A tail that is not a fingerprint is refused by its shape before
    // the registry is read, exactly as `/measure` and `DELETE` are.
    if !is_fingerprint(fingerprint) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex characters, followed by /accept-key" })),
        )
            .into_response();
    }
    let fingerprint = fingerprint.to_string();

    // A body that is not this shape names the field it could not read, rather than becoming an
    // extractor rejection the caller can do nothing with.
    let body = match serde_json::from_slice::<AcceptKeyBody>(&payload) {
        Ok(body) => body,
        Err(error) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": format!("signingKey: {error}") })),
            )
                .into_response();
        }
    };

    // The key is validated against the route's field before the registry is read, so a malformed
    // key is a 400 naming `signingKey` and not a state complaint about a request that never got as
    // far as the state. This is the writer's own validator, not a second set of rules: a key this
    // accepts is a key `add_peer` accepts.
    if let Err(error) = peers::validate_new_signing_key(&body.signing_key) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response();
    }

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(registry) => registry,
        Err(error) => return peer_registry_unreadable(&error),
    };
    if !registry.iter().any(|peer| peer.fingerprint == fingerprint) {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": format!("no peer with fingerprint {fingerprint} is registered") })),
        )
            .into_response();
    }

    // Read once and held: the check and the `seen_fingerprint` handed to the rotation must be the
    // same measurement. Re-reading would let the pair change between the two, which is exactly the
    // window in which a 422 would compare against the wrong value.
    let measurement = state.measurements.lock().await.get(&fingerprint).cloned();
    let (measured_state, seen) = match measurement.as_ref().map(|measurement| {
        (measurement.state, measurement.seen_fingerprint.clone())
    }) {
        Some((federation_states::PeerState::IdentityMismatch, Some(seen))) => ("identity-mismatch", seen),
        // A mismatch whose measurement carries no fingerprint is still not a rotation: a 422 that
        // cannot name the second fingerprint cannot explain itself, so the state is the answer.
        Some((state, _)) => (state.code(), String::new()),
        None => (UNMEASURED_CODE_FOR_ROTATION, String::new()),
    };
    if measured_state != "identity-mismatch" || seen.is_empty() {
        return rotation_refused(
            axum::http::StatusCode::CONFLICT,
            measured_state,
            format!(
                "peer {fingerprint} is in {measured_state}, not identity-mismatch; a rotation is only \
                 accepted where the mismatch proves the key changed"
            ),
        );
    }

    let peers_dir = state.data_dir.join("peers");
    let expected = seen.clone();
    let key = body.signing_key.clone();
    let target = fingerprint.clone();
    let rotated = match tokio::task::spawn_blocking(move || {
        peers::rotate_signing_key(&peers_dir, &target, &key, &expected)
    })
    .await
    {
        Ok(rotated) => rotated,
        Err(error) => {
            eprintln!("gentle-companion-server: accepting a rotated key did not finish ({error})");
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": "accepting the rotated key did not complete" })),
            )
                .into_response();
        }
    };

    let peer = match rotated {
        Ok(peer) => peer,
        Err(error @ peers::RotateError::Invalid { .. }) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": error.to_string() })),
            )
                .into_response();
        }
        Err(error @ peers::RotateError::FingerprintMismatch { .. }) => {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                axum::Json(serde_json::json!({ "error": error.to_string() })),
            )
                .into_response();
        }
        Err(error @ peers::RotateError::Absent { .. }) => {
            return (
                axum::http::StatusCode::NOT_FOUND,
                axum::Json(serde_json::json!({ "error": error.to_string() })),
            )
                .into_response();
        }
        Err(error @ (peers::RotateError::Registry(_) | peers::RotateError::Write(_))) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": error.to_string() })),
            )
                .into_response();
        }
    };

    // The measurement was of the key that was just replaced, and it is filed under the fingerprint
    // of that key. Kept, the next list would report `identity-mismatch` about a peer that is already
    // fixed and the operator would press the button twice. Unmeasured is the honest answer:
    // `state: null` and a reason, and the console already has a measure button. The new name is
    // cleared too, so a peer that once held this key cannot inherit a fact about that life.
    {
        let mut measurements = state.measurements.lock().await;
        measurements.remove(&fingerprint);
        measurements.remove(&peer.fingerprint);
    }

    axum::Json(peer_report(&peer, None, KEY_ACCEPTED_REASON)).into_response()
}

/// This daemon's own identity, for the settings panel.
///
/// The console cannot sign a federated request, and what the panel needs is who this machine
/// is, not who it trusts. Both halves are reported together because a key and a fingerprint
/// that do not hash to each other are two claims, and only one of them can be true.
///
/// A daemon without an identity is a real state, not a broken screen: the fields are present
/// and `null` with a `reason`. A client that defaults cannot tell an absent key from a value,
/// so an omitted key would draw an empty card instead of saying why.
async fn api_federation_identity(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let listening = state.federation_listening.load(std::sync::atomic::Ordering::Relaxed);
    let enabled = state.settings.read().await.federation_enabled;
    let (fingerprint, public_key, reason) = match state.identity.as_ref() {
        Some(identity) => (
            Value::String(identity.fingerprint()),
            Value::String(identity.public_hex()),
            Value::Null,
        ),
        None => (Value::Null, Value::Null, Value::String(NO_IDENTITY_REASON.to_string())),
    };
    axum::Json(serde_json::json!({
        "fingerprint": fingerprint,
        "publicKey": public_key,
        "address": federation_addr(),
        "listening": listening,
        // Off while the listener still answers: one restart makes the setting and the state
        // agree. Not carried out here, because runtime bind/unbind is not implemented.
        "restartRequired": !enabled && listening,
        "reason": reason,
    }))
    .into_response()
}

/// Measure one peer, on request, and keep the answer.
///
/// The only console route that touches the network, and it names one peer: the operator asked
/// for that one, so a slow peer costs one request rather than every list. It answers with
/// that peer alone, in the same shape as one element of the list: the console updates one
/// row, and answering with the whole registry would make it diff a list to find which row
/// changed.
/// **One row per peer: what it shares, and — when it did not answer — which kind of silence.**
///
/// **The field is `fetch`, not `state`, and that is the whole point of this name.** `/api/federation/peers`
/// already has a `state`: the result of the probe ladder (`ready`, `offline`, `blocked`, …), possibly
/// minutes old. This route answers a different question — *did my call to its sessions work, just
/// now* — and calling both `state` invited a screen to compare them. A peer measured `ready` a minute
/// ago whose call fails now would have shown `ready` above and `offline` below: not a unified
/// vocabulary, a visible contradiction. **Two measurements, two names.**
///
/// Three outcomes, and the third is the one that must not be collapsed into an empty list:
///
/// ```text
/// unreachable    -- never got an answer
/// not-federation -- something answered, and it is not who we expected (a portal, a proxy, a
///                   machine answering under another name)
/// answered       -- the peer answered, proved its fingerprint, and listed what it shares (possibly
///                   nothing)
/// ```
///
/// Only `answered` says anything about sessions. A captive portal returning `{"sessions":[]}` and a
/// peer that shares nothing are the same bytes, and the client tells them apart by the fingerprint
/// in the answer -- which is why that field exists.
///
/// **Per peer, not all-or-nothing.** A peer that is down must not hide three that answer.
async fn api_federated_sessions(axum::extract::State(state): axum::extract::State<AppState>) -> axum::response::Response {
    use axum::response::IntoResponse;

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let identity = state.identity.clone();
    let timeout = FEDERATION_PROBE_TIMEOUT;

    let mut rows = Vec::with_capacity(registry.len());
    for peer in registry {
        // **Whether this daemon is pushing this peer's feed.** The client must not poll a peer the
        // daemon is already polling: that would double the calls to another machine, which is the whole
        // reason the watcher exists. The producer says, the client obeys -- no race.
        let watched = state
            .watchers
            .lock()
            .await
            .keys()
            .any(|(watched_peer, _)| watched_peer == &peer.fingerprint);
        let base = serde_json::json!({
            "fingerprint": peer.fingerprint,
            "label": peer.meta.label,
            "level": peer.meta.level,
            "watched": watched,
        });
        let (Some(endpoint), Some(identity)) = (peer.meta.endpoint.clone(), identity.clone()) else {
            // No endpoint is not a failure: it is a peer this daemon never learned how to reach.
            // Reporting it as `unreachable` would blame the peer for a missing address.
            let mut row = base;
            row["fetch"] = serde_json::json!("unreachable");
            row["reason"] = serde_json::json!("no endpoint registered, so there is nowhere to ask");
            row["sessions"] = serde_json::Value::Null;
            rows.push(row);
            continue;
        };
        let expected = peer.fingerprint.clone();
        let answer = tokio::task::spawn_blocking(move || {
            federation_client::sessions(&endpoint, &identity, &expected, timeout)
        })
        .await;

        let mut row = base;
        match answer {
            Ok(Ok(answer)) => {
                row["fetch"] = serde_json::json!("answered");
                row["narrowed"] = serde_json::json!(answer.narrowed);
                row["sessions"] = serde_json::json!(answer
                    .sessions
                    .iter()
                    .map(|session| {
                        let mut row = serde_json::json!({
                            "id": session.id,
                            "alias": session.alias,
                            "level": session.level
                        });
                        // Only when the peer said. A missing key is «no lo sé», not «none open».
                        if let Some(pending) = session.pending_asks {
                            row["pendingAsks"] = serde_json::json!(pending);
                        }
                        row
                    })
                    .collect::<Vec<_>>());
            }
            // Something answered and it is not the peer: the distinction that keeps «shares
            // nothing» from meaning «I never spoke to it».
            Ok(Err(federation_client::CallFailure::Malformed(reason))) => {
                row["fetch"] = serde_json::json!("not-federation");
                row["reason"] = serde_json::json!(reason);
                row["sessions"] = serde_json::Value::Null;
            }
            Ok(Err(federation_client::CallFailure::Refused(status))) => {
                row["fetch"] = serde_json::json!("not-federation");
                row["reason"] = serde_json::json!(format!("refused with {status}"));
                row["sessions"] = serde_json::Value::Null;
            }
            Ok(Err(error)) => {
                row["fetch"] = serde_json::json!("unreachable");
                row["reason"] = serde_json::json!(format!("{error:?}"));
                row["sessions"] = serde_json::Value::Null;
            }
            Err(_) => {
                row["fetch"] = serde_json::json!("unreachable");
                row["reason"] = serde_json::json!("the probe task did not finish");
                row["sessions"] = serde_json::Value::Null;
            }
        }
        rows.push(row);
    }

    axum::Json(serde_json::json!({ "peers": rows })).into_response()
}

/// **`PUT /api/federation/peers/{fingerprint}/level` — the owner raises or lowers a peer.**
///
/// Console only, like the grant: this is the owner deciding what a peer may do. **It exists so that
/// changing a permission does not cost an enlistment** — the previous remedy was delete-and-register,
/// which dropped the endpoint and left the peer unmeasurable.
///
/// It answers the same peer report the other console routes do, so a screen can update one row from the
/// response instead of re-reading the list.
async fn api_federation_set_level(state: AppState, fingerprint: &str, body: axum::body::Bytes) -> axum::response::Response {
    use axum::response::IntoResponse;

    if !is_fingerprint(fingerprint) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex characters" })),
        )
            .into_response();
    }
    #[derive(serde::Deserialize)]
    struct LevelBody {
        level: String,
    }
    let level: LevelBody = match serde_json::from_slice(&body) {
        Ok(level) => level,
        Err(error) => {
            return (axum::http::StatusCode::BAD_REQUEST, format!("invalid body: {error}")).into_response()
        }
    };

    match peers::set_peer_level(&state.data_dir.join("peers"), fingerprint, &level.level) {
        Ok(peer) => {
            let reason = why_not_measured(&peer, state.identity.is_some());
            (axum::http::StatusCode::OK, axum::Json(peer_report(&peer, None, reason))).into_response()
        }
        Err(peers::SetGrantsError::Absent { .. }) => (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response(),
        Err(error @ peers::SetGrantsError::Invalid { .. }) => (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

/// **`PUT /api/federation/peers/{fingerprint}/sessions` — the owner narrows a peer.**
///
/// Console only: it lives in `local_router`, behind `require_console_origin`, and is **not** in
/// `FEDERATION_ROUTES`. This is the owner of the machine deciding what a peer may see, and a peer
/// deciding it for itself would be the peer granting itself permission.
///
/// Body: `{ "sessions": [ {"name": "...", "level": "read"|"write"} ] | null }`. **`null` removes the
/// narrowing**, which is different from `[]`, which narrows the peer to nothing -- the same
/// distinction the peer report carries, kept the same in both directions so a read-back matches
/// what was written.
///
/// **A name is not validated against the catalogue.** A grant naming a session that does not exist
/// yet is a statement of intent, and validating against today's names would forbid narrowing a peer
/// on a session the owner is about to create. The intersection filters at read time, so a stale
/// grant grants nothing. **The level is validated**, because a level nobody can interpret would be
/// filtered out by `permits` and silently become `read` -- a permission the owner did not choose.
async fn api_federation_set_sessions(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // `PUT .../{fingerprint}/level` — changing a peer's level without removing it. The level used to be
    // settable only at enlistment, so raising a peer meant deleting it, and the re-registration lost the
    // endpoint: an operator had to destroy the address to change the permission.
    if let Some(fingerprint) = tail.strip_suffix("/level") {
        return api_federation_set_level(state, fingerprint, body).await;
    }

    let Some(fingerprint) = tail.strip_suffix("/sessions") else {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({
                "error": "a fingerprint is 64 lowercase hex characters, followed by /sessions"
            })),
        )
            .into_response();
    };
    if !is_fingerprint(fingerprint) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex characters" })),
        )
            .into_response();
    }

    #[derive(serde::Deserialize)]
    struct Grants {
        /// Absent and `null` both mean «remove the narrowing»: the field is the whole answer, so a
        /// body without it cannot accidentally narrow a peer to nothing.
        #[serde(default)]
        sessions: Option<Vec<peers::SessionGrant>>,
    }
    let grants: Grants = match serde_json::from_slice(&body) {
        Ok(grants) => grants,
        Err(error) => {
            return (axum::http::StatusCode::BAD_REQUEST, format!("invalid body: {error}")).into_response()
        }
    };

    match peers::set_session_grants(&state.data_dir.join("peers"), fingerprint, grants.sessions) {
        Ok(peer) => {
            // The registry changed and the allow list did not: grants govern sessions, not who may
            // open the tunnel, so no reload is due here. Said explicitly so a later reader does not
            // add one «for symmetry» and drop every open tunnel for a permission change.
            (axum::http::StatusCode::OK, axum::Json(peer_report(&peer, None, NOT_MEASURED_REASON)))
                .into_response()
        }
        Err(peers::SetGrantsError::Absent { .. }) => (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response(),
        Err(error @ peers::SetGrantsError::Invalid { .. }) => (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

async fn api_federation_measure(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // One route pattern per path in axum's matcher, so every POST tail arrives here and the suffix
    // decides. `accept-key` is a write and reads a body; a measure reads none and never looks at
    // what was sent.
    if let Some(fingerprint) = tail.strip_suffix("/accept-key") {
        return api_federation_accept_key(state, fingerprint, body).await;
    }

    // `{fingerprint}/sessions/{id}/prompt` — the console's write proxy. Dispatched here for the same
    // matcher reason as `accept-key`: one catch-all, the suffix decides.
    if let Some(rest) = tail.strip_suffix("/prompt")
        && let Some((fingerprint, session)) = rest.split_once("/sessions/")
    {
        return api_federated_peer_prompt(state, fingerprint, session, body).await;
    }
    if let Some(rest) = tail.strip_suffix("/interrupt")
        && let Some((fingerprint, session)) = rest.split_once("/sessions/")
    {
        return api_federated_peer_interrupt(axum::extract::State(state), fingerprint, session).await;
    }

    let Some(fingerprint) = measured_fingerprint(&tail) else {
        // Before any lookup: a 404 would tell a caller the request was well formed and the
        // peer is missing, and it would make the registry answer a question about a path
        // nobody validated.
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({
                "error": "a fingerprint is 64 lowercase hex characters, followed by /measure"
            })),
        )
            .into_response();
    };

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(registry) => registry,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(peer) = registry.into_iter().find(|peer| peer.fingerprint == fingerprint) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response();
    };

    let measurement = match (state.identity.clone(), peer.meta.endpoint.clone()) {
        (Some(identity), Some(endpoint)) => {
            let expected = peer.fingerprint.clone();
            match tokio::task::spawn_blocking(move || measure_peer(&endpoint, &expected, &identity))
                .await
            {
                Ok(measured) => Some(Measurement {
                    state: measured.state,
                    version: measured.version,
                    // `measure_peer` names its own return; the stored fact keeps the name
                    // both surfaces report, so nothing has to be re-read as it is written.
                    seen_fingerprint: measured.seen,
                    measured_at: measured_at_now(),
                }),
                // A measurement that did not complete is not a state: reporting one would
                // invent the answer this whole route exists to keep honest.
                Err(error) => {
                    eprintln!("gentle-companion-server: measuring a peer did not finish ({error})");
                    return (
                        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                        axum::Json(serde_json::json!({ "error": "the measurement did not complete" })),
                    )
                        .into_response();
                }
            }
        }
        // Nothing was asked, so nothing is stored and no state is invented. This is a fact
        // about the registry, answered with the same reason the federation route gives.
        _ => None,
    };

    let Some(measurement) = measurement else {
        // Named precisely: the operator has to know whether to add an endpoint or an identity.
        let reason = why_not_measured(&peer, state.identity.is_some());
        return axum::Json(peer_report(&peer, None, reason)).into_response();
    };

    state.measurements.lock().await.insert(peer.fingerprint.clone(), measurement.clone());
    axum::Json(peer_report(&peer, Some(&measurement), NOT_MEASURED_REASON)).into_response()
}

/// One refusal shape for every authentication cause. The cause is logged, never returned: a
/// caller who is not a peer learns that it was refused, not which field it got wrong.
fn refused_federation_request(error: &federation_auth::AuthError) -> axum::response::Response {
    use axum::response::IntoResponse;
    eprintln!("gentle-companion-server: federation request refused ({}): {}", error.cause(), error.public_message());
    (
        axum::http::StatusCode::UNAUTHORIZED,
        axum::Json(serde_json::json!({ "error": error.public_message() })),
    )
        .into_response()
}

/// A refusal because of the level, and **not** an authentication failure.
///
/// Three things keep the two apart, and all three matter: the status is 403 rather than 401, the
/// body carries the level stored here and the level the route requires instead of a generic
/// "not authorised", and the log line says "refused by level". Confusing them makes an
/// operator apply the wrong remedy -- pairing a peer that is already paired, instead of raising
/// its level -- and a body without the two values gives that operator nothing to act on.
///
/// `level` is what we store for this peer, `required` is what the route it reached needs. Both
/// are facts about this daemon's own registry, so reporting them tells the peer nothing it could
/// not already infer from being refused.
fn refused_federation_level(level: &str, required: &str) -> axum::response::Response {
    use axum::response::IntoResponse;
    eprintln!("gentle-companion-server: {}", level_refusal_log(level, required));
    (
        axum::http::StatusCode::FORBIDDEN,
        axum::Json(serde_json::json!({ "level": level, "required": required })),
    )
        .into_response()
}

/// The line a level refusal writes.
///
/// A function and not an inline `eprintln!` so the wording can be asserted: "refused by level"
/// is the phrase an operator greps for, and the two words that must never appear here are the
/// ones the authentication refusal uses, because they send the operator to pair a peer that is
/// already paired instead of raising its level.
fn level_refusal_log(level: &str, required: &str) -> String {
    format!("federation request refused by level (stored {level:?}, required {required:?})")
}

/// The federation surface. Its own router on its own listener, never merged into the
/// device router: a merged route is a route reachable from the wrong port.
///
/// **Narrowed on 2026-12-07, because the reason it stated was narrower than the rule it
/// spelled out.** What this rule protects is the listener at `:43724`, which speaks to other
/// *servers* and admits them with an Ed25519 signature over a nonce -- a foreign key. The
/// device surface at `:43722` admits a *paired appliance* with a token we issued. Two
/// different trusts: someone else's key against our own token.
///
/// So the rule is not `never` but **never the router that answers other servers**. A
/// read-only copy of the two API routes on the device surface does not expose the federation
/// to a foreign server; it exposes it to a client already paired. What keeps that copy from
/// becoming a write copy is [`FEDERATION_ROUTES`] and the admin route list: a write route is
/// not on either surface for a device, and this comment is the reason that list exists rather
/// than a substitute for it.
///
/// **Two guards, and both are needed.** `require_device_origin` is applied by the router and
/// refuses a foreign Origin, but its own doc says requests without Origin "stay allowed" --
/// which is every non-browser client, and it does not check the bind address. The federation
/// handlers take only `State`; they never call `authorize_device`, so mounting them here
/// without [`require_device_token`] would publish this machine's peer list to anything that
/// reaches the port with no credential at all. That is why the two routes below carry the
/// token guard and the origin guard, not one of them.
///
/// Built **from [`FEDERATION_ROUTES`]**, and every entry gets a `FederationGuard` carrying the
/// access that entry names. A route cannot enter that list without an access -- the field has no
/// default -- and it is the router that applies the guard, so a handler author never mounts one
/// and can never forget to.
fn federation_router(state: AppState) -> Router {
    let mut router = Router::new();
    for route in FEDERATION_ROUTES {
        let guard = FederationGuard {
            state: state.clone(),
            path: route.path,
            access: route.access,
        };
        router = router.route(
            route.path,
            federation_handler(route.method, route.path)
                .layer(middleware::from_fn_with_state(guard, federation_access_guard)),
        );
    }
    router.with_state(state)
}

fn local_router(state: AppState) -> Router {
    let guarded = Router::new()
        // Vendored tailcat client runtime, served from the daemon's origin (feature
        // tailcat-client S4); exact paths, so they win over the bridge proxy catch-all.
        .route("/bridge/vendor/main.wasm", get(assets::serve_bridge_vendor))
        .route("/bridge/vendor/wasm_exec.js", get(assets::serve_bridge_vendor))
        // The certificate the phone must trust to install the app. Unauthenticated on
        // purpose: it is public material, and it has to be reachable before pairing.
        .route("/cert.pem", get(serve_tls_certificate))
        .merge(automation::router(false))
        .route("/api/context", get(local_context))
        .route("/api/health", get(health))
        .route("/api/sessions", get(list_sessions).post(create_session_local))
        .route("/api/sessions/{session_id}", delete(delete_session_local))
        .route("/api/sessions/{session_id}/activity", get(session_activity))
        .route("/api/sessions/{session_id}/reactivate", post(reactivate_local))
        .route("/api/sessions/{session_id}/terminate", post(terminate_local))
        .route("/api/sessions/{session_id}/handoff", post(handoff_local))
        .route("/api/sessions/{session_id}/devices", get(get_session_devices).put(put_session_devices))
        .route("/api/federation/inbox", post(intercom_federation::inbox_endpoint))
        .route("/api/rooms/outbox", get(intercom_rooms::outbox_local))
        .route("/api/rooms/flush", post(intercom_rooms::flush_local))
        .route("/api/rooms", get(intercom_rooms::list_rooms_local))
        .route(
            "/api/rooms/{room}/entries",
            get(intercom_rooms::entries_local).post(intercom_rooms::post_entry_local),
        )
        .route("/api/rooms/{room}/join", post(intercom_rooms::join_local))
        .route("/api/rooms/{room}/leave", post(intercom_rooms::leave_local))
        .route(
            "/api/rooms/{room}/acl",
            get(intercom_rooms::get_acl_local).put(intercom_rooms::put_acl_local),
        )
        .route(
            "/api/rooms/{room}/links",
            get(intercom_rooms::get_links_local).put(intercom_rooms::put_links_local),
        )
        .route("/api/voice/status", get(voice::status_local))
        .route("/api/voice/transcribe", post(voice::transcribe_local))
        .route("/api/sessions/{session_id}/files", get(list_files).post(upload_file))
        .route("/api/sessions/{session_id}/files/{file_id}", get(download_file_local).delete(delete_file_local))
        .route("/api/sessions/{session_id}/bridge/file", post(bridge::fetch_file_local))
        .route("/api/sessions/{session_id}/bridge/endpoint", post(bridge::open_endpoint_local))
        .route("/api/sessions/{session_id}/bridge/endpoint/revoke", post(bridge::revoke_endpoint_local))
        .route("/api/sessions/{session_id}/bridge/endpoint/renew", post(bridge::renew_endpoint_local))
        .route("/api/pairing/start", post(start_pairing))
        .route("/api/devices", get(list_devices))
        .route("/api/devices/{device_id}", delete(revoke_device).patch(update_device_capability))
        .route("/api/devices/{device_id}/disconnect", post(disconnect_device))
        .route("/api/settings", get(get_settings).put(put_settings))
        // The console's own view of the federation registry: it lists without measuring,
        // measures one peer on request, and registers or removes a peer. The signed
        // `/federation/peers` on the federation listener stays the way peers are introduced;
        // this is the way an operator looks and enrols.
        .route("/api/federation/peers", get(api_federation_peers).post(api_federation_add_peer))
        .route("/api/federation/identity", get(api_federation_identity))
        .route("/api/federation/authorize", post(api_federation_authorize))
        // Fetching an invitation registers nothing, and importing one is a separate act: keeping
        // GET and POST apart is what makes "opening a file" harmless (S5).
        .route("/api/federation/invite", get(api_federation_invite).post(api_federation_import))
        // The tail is taken whole, not as one segment, because `../../etc` is a traversal
        // spelling the router would otherwise refuse at match time with a 405 that names
        // nothing. Taken whole it reaches the handler and is refused by its shape. Delete
        // shares the pattern because a single-segment route cannot coexist with a catch-all
        // in axum's matcher; its handler accepts a whole tail only when it is a fingerprint,
        // and so does `accept-key`.
        // `PUT .../{fingerprint}/sessions` shares the catch-all for the same matcher reason
        // `accept-key` does: a single-segment pattern cannot coexist with it. The suffix decides,
        // exactly as it does for the POST side.
        // The aggregated view: one row per registered peer, each asked separately so one peer that
        // is down does not hide three that answer.
        .route("/api/federation/sessions", get(api_federated_sessions))
        .route(
            "/api/federation/peers/{*tail}",
            // **The browser cannot call the federated feed**: it requires an Ed25519 signature made
            // with this daemon's private key, and that key must not live in a browser. So the
            // console asks its own daemon, and its daemon asks the peer signing as itself. Here the
            // peer is not the caller -- it is *whom I am asking* -- which is why this lives in the
            // console router and not in `FEDERATION_ROUTES`.
            axum::routing::get(api_federated_peer_activity)
                .post(api_federation_measure)
                .delete(api_federation_remove_peer)
                .put(api_federation_set_sessions),
        )
        .route("/api/shutdown", post(shutdown_daemon))
        .route("/ws/browser", get(browser_ws))
        .route("/ws/bridge/{session_id}", get(bridge_ws))
        // **Same rule as the device surface: `/api/` never falls through to the SPA.** The console had
        // the same hole, and the test found it on this side first -- which is the point of writing the
        // assertion for both surfaces instead of only the one that broke.
        .fallback(|request: axum::extract::Request| async move {
            if request.uri().path().starts_with("/api/") {
                return (
                    axum::http::StatusCode::NOT_FOUND,
                    axum::Json(serde_json::json!({ "error": "no such route" })),
                )
                    .into_response();
            }
            assets::serve(request.uri().clone(), request.headers().clone()).await
        })
        .layer(middleware::from_fn_with_state(state.clone(), require_console_origin))
        .layer(DefaultBodyLimit::max(body_limit()));
    // Bridge proxy routes sit outside the Origin check: sandboxed frames send `Origin: null`
    // and the unguessable endpoint token is their credential.
    Router::new()
        .merge(bridge::router(false))
        .merge(guarded)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

fn remote_router(state: AppState) -> Router {
    let guarded = Router::new()
        // Same vendored client runtime on the device surface, which the tailcat
        // tunnel loopback mirror also serves.
        .route("/bridge/vendor/main.wasm", get(assets::serve_bridge_vendor))
        .route("/bridge/vendor/wasm_exec.js", get(assets::serve_bridge_vendor))
        .route("/cert.pem", get(serve_tls_certificate))
        .merge(automation::router(true).layer(middleware::from_fn_with_state(state.clone(), automation::authenticate)))
        .route("/api/context", get(remote_context))
        .route("/api/health", get(health))
        // The federation, read-only, for a paired appliance: what Ricardo asked a remote
        // client to be able to see. `route_layer` and not `.layer`, so the guards cover these
        // two routes and nothing else, and they are applied **before** the asset fallback
        // below -- the fallback answers 200 with the SPA shell, which is a failure a status
        // assertion cannot see.
        .route(
            "/api/federation/identity",
            get(api_federation_identity).route_layer(middleware::from_fn_with_state(state.clone(), require_device_token)),
        )
        .route(
            "/api/federation/peers",
            get(api_federation_peers)
                .post(device_add_peer)
                .route_layer(middleware::from_fn_with_state(state.clone(), require_device_token)),
        )

        // **The two proxies, on the surface the browser actually talks to.** They lived only in the
        // console router, so a paired client asked the device, fell through to the `/api/` refusal and
        // read `no such route` -- while the same call against the console worked. Measured 2026-12-11
        // with both curls side by side: `no such route` here, `the peer refused` there.
        //
        // **The surface where a route is tested is not always the one the browser uses.** That is the
        // second time this week, and the reason these two carry a device test rather than a console one.
        .route(
            "/api/federation/peers/{*tail}",
            axum::routing::get(api_federated_peer_activity)
                .post(device_bridged_prompt)
                // Removing a peer used to be its own single-segment route, which cannot coexist with
                // this catch-all. The suffix decides, exactly as it does on the console.
                .delete(device_bridged_delete)
                .route_layer(middleware::from_fn_with_state(state.clone(), require_device_token)),
        )
        .route(
            "/api/federation/invite",
            axum::routing::post(device_import_invite)
                .route_layer(middleware::from_fn_with_state(state.clone(), require_device_token)),
        )
        // **The list the console already used, on the surface where the client runs.** It was
        // registered on the console router and missing here, so the device asked for it, got the SPA
        // shell with a `200`, rejected it as «not JSON» -- correctly -- and fell back to the tunnel,
        // which looked like the network failing. Measured 2026-12-10.
        .route(
            "/api/federation/sessions",
            get(api_federated_sessions)
                .route_layer(middleware::from_fn_with_state(state.clone(), require_device_token)),
        )
        .route("/api/pairing/claim", post(claim_pairing))
        .route("/api/sessions", get(list_sessions_remote).post(create_session_remote))
        .route("/api/sessions/{session_id}", delete(delete_session_remote))
        .route("/api/sessions/{session_id}/activity", get(session_activity_remote))
        .route("/api/sessions/{session_id}/reactivate", post(reactivate_remote))
        .route("/api/sessions/{session_id}/terminate", post(terminate_remote))
        .route("/api/sessions/{session_id}/handoff", post(handoff_remote))
        .route("/api/rooms/outbox", get(intercom_rooms::outbox_remote))
        .route("/api/rooms/flush", post(intercom_rooms::flush_remote))
        .route("/api/rooms", get(intercom_rooms::list_rooms_remote))
        .route(
            "/api/rooms/{room}/entries",
            get(intercom_rooms::entries_remote).post(intercom_rooms::post_entry_remote),
        )
        .route("/api/rooms/{room}/join", post(intercom_rooms::join_remote))
        .route("/api/rooms/{room}/leave", post(intercom_rooms::leave_remote))
        .route(
            "/api/rooms/{room}/acl",
            get(intercom_rooms::get_acl_remote).put(intercom_rooms::put_acl_remote),
        )
        .route(
            "/api/rooms/{room}/links",
            get(intercom_rooms::get_links_remote).put(intercom_rooms::put_links_remote),
        )
        .route("/api/voice/status", get(voice::status_remote))
        .route("/api/voice/transcribe", post(voice::transcribe_remote))
        .route("/api/sessions/{session_id}/files", get(list_files_remote).post(upload_file_remote))
        .route("/api/sessions/{session_id}/files/{file_id}", get(download_file_remote).delete(delete_file_remote))
        .route("/api/sessions/{session_id}/bridge/file", post(bridge::fetch_file_remote))
        .route("/api/sessions/{session_id}/bridge/endpoint", post(bridge::open_endpoint_remote))
        .route("/api/sessions/{session_id}/bridge/endpoint/revoke", post(bridge::revoke_endpoint_remote))
        .route("/api/sessions/{session_id}/bridge/endpoint/renew", post(bridge::renew_endpoint_remote))
        .route("/ws/browser", get(browser_ws_remote))
        // **A path under `/api/` that reached here is a route nobody registered, and it must say so.**
        // The SPA fallback answered `200 text/html` for every unregistered API path, so a missing
        // route looked like a successful call that returned the wrong thing -- which is how a missing
        // `/api/federation/sessions` cost a night of debugging a network that was working.
        //
        // `404` in JSON is the honest answer, and it is the difference between «this does not exist»
        // and «this exists and answered a page». Same reason `assets.rs` exists: the fallback is for
        // pages, not for the API.
        .fallback(|request: axum::extract::Request| async move {
            if request.uri().path().starts_with("/api/") {
                return (
                    axum::http::StatusCode::NOT_FOUND,
                    axum::Json(serde_json::json!({ "error": "no such route" })),
                )
                    .into_response();
            }
            assets::serve(request.uri().clone(), request.headers().clone()).await
        })
        .layer(middleware::from_fn_with_state(state.clone(), require_device_origin))
        .layer(DefaultBodyLimit::max(body_limit()));
    Router::new()
        .merge(bridge::router(true))
        .merge(guarded)
        .layer(TraceLayer::new_for_http())
        // CORS for consoles served from an allowed origin: only exact origins from
        // `device_origins` (loopback, public URL, `allowedOrigins`/env) get the headers,
        // never a wildcard. Bearer auth stays in the Authorization header, so no
        // Allow-Credentials is needed.
        .layer(middleware::from_fn_with_state(state.clone(), device_cors))
        .with_state(state)
}

/// Adds CORS headers for the exact device-surface origins in the allow-list and answers
/// preflight OPTIONS before the origin guard, without a token (the browser does not send
/// one on preflight). Any other origin gets no CORS headers and is still refused by
/// `require_device_origin` when it reaches the route.
async fn device_cors(State(state): State<AppState>, request: Request, next: Next) -> Response {
    use axum::response::IntoResponse;
    let origin = match request_origin(&request) {
        Some(Some(origin)) if device_origins(&state).await.contains(&origin) => Some(origin),
        _ => None,
    };
    let Some(origin) = origin else { return next.run(request).await };
    let cors = |mut response: Response| -> Response {
        let headers = response.headers_mut();
        if let Ok(value) = header::HeaderValue::from_str(&origin) {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
        }
        headers.insert(header::VARY, header::HeaderValue::from_static("Origin"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, header::HeaderValue::from_static("authorization, content-type"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, header::HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, OPTIONS"));
        response
    };
    if request.method() == Method::OPTIONS {
        return cors(StatusCode::NO_CONTENT.into_response());
    }
    cors(next.run(request).await)
}

/// Normalized `scheme://host[:port]` of an http(s) URL; default ports dropped.
fn origin_of(url: &str) -> Option<String> {
    let url = url.trim().to_ascii_lowercase();
    let (scheme, rest) = url.split_once("://")?;
    let default_port = match scheme {
        "http" => ":80",
        "https" => ":443",
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let authority = authority.strip_suffix(default_port).unwrap_or(authority);
    Some(format!("{scheme}://{authority}"))
}

fn loopback_origins(addr: &str) -> impl Iterator<Item = String> + '_ {
    let port = addr.rsplit(':').next().unwrap_or_default();
    ["127.0.0.1", "localhost", "[::1]"].into_iter().map(move |host| format!("http://{host}:{port}"))
}

/// Origins a paired-device browser may use: the public address and the loopback device port.
///
/// When the HTTPS surface is running, every allowed origin also admits its HTTPS twin on
/// the TLS port. Switching from the plain-HTTP LAN page to HTTPS changes the origin (same
/// host, different scheme and port), so without the twin the switch answers 403 — and the
/// operator would have to list the twin of every interface by hand, including addresses
/// that never appear in `publicUrl`.
async fn device_origins(state: &AppState) -> Vec<String> {
    let mut origins: Vec<String> = loopback_origins(remote_addr()).collect();
    origins.extend(origin_of(&public_url(state).await));
    origins.extend(state.extra_origins.iter().cloned());
    origins.extend(
        state.settings.read().await.allowed_origins.iter()
            .filter_map(|entry| origin_of(entry)),
    );
    let https_port = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    if https_port != 0 {
        let twins: Vec<String> = origins
            .iter()
            .filter_map(|origin| https_twin(origin, https_port))
            .collect();
        origins.extend(twins);
    }
    origins
}

/// The HTTPS form of an origin on `port`: the same host, served by the TLS listener.
///
/// Returns `None` for anything that is not a plain-HTTP origin with a host, so a malformed
/// entry in the allow-list cannot invent a bogus twin.
fn https_twin(origin: &str, port: u16) -> Option<String> {
    let rest = origin.strip_prefix("http://")?;
    let host = rest.rsplit_once(':').map(|(host, _)| host).unwrap_or(rest);
    if host.is_empty() {
        return None;
    }
    Some(format!("https://{host}:{port}"))
}

/// Base URL a pairing QR should point at.
///
/// The HTTPS surface when the operator asked for it and that surface is actually running;
/// the plain public address otherwise, because a link to a closed port cannot be paired
/// from. Shared by the settings preview and the real pairing endpoint so the two can never
/// disagree about where the QR points.
async fn pairing_base(state: &AppState) -> String {
    let public = public_url(state).await;
    let https_port = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    if https_port == 0 || !state.settings.read().await.pairing_https {
        return public;
    }
    https_twin(&public, https_port).unwrap_or(public)
}

/// Port of the opt-in HTTPS surface: `GENTLE_COMPANION_TLS_PORT`, else device port + 1.
///
/// A dedicated port keeps the tunnel's plain-HTTP loopback mirror working.
async fn tls_port(state: &AppState) -> u16 {
    if let Ok(value) = crate::env_names::var("GENTLE_COMPANION_TLS_PORT") {
        if let Ok(port) = value.trim().parse::<u16>() {
            return port;
        }
    }
    device_port().saturating_add(1)
}

/// Port of the device surface, used by the tailcat tunnel.
fn device_port() -> u16 {
    remote_addr().rsplit(':').next().unwrap_or("43722").parse().unwrap_or(43722)
}

/// Port exposed by the Tailcat tunnel. 0 means the daemon device port.
async fn tailcat_port(state: &AppState) -> u16 {
    let settings = state.settings.read().await;
    if settings.tailcat_port != 0 {
        return settings.tailcat_port;
    }
    device_port()
}

/// Broadcast the current tailcat status to every browser. The UI uses this as its
/// live green/red/amber indicator.
async fn broadcast_tailcat_update(state: &AppState) {
    let enabled = state.settings.read().await.tailcat_enabled;
    let status = state.tailcat.read().await.status(enabled);
    broadcast(&state, serde_json::json!({
        "type": "tailcat.update",
        "status": {
            "enabled": status.enabled,
            "running": status.running,
            "address": status.address,
            "port": status.port,
            "error": status.error,
        },
    }));
}

/// Start the tailcat tunnel if enabled. Called after the daemon is ready.
///
/// Returns the `start()` outcome instead of swallowing it: the callers below hand this to
/// `tokio::spawn`, but a caller that awaits it (and the tests do) can tell a started tunnel
/// from a task that only got issued.
async fn start_tailcat_if_enabled(state: &AppState) -> Result<(), tailcat::TailcatError> {
    if !state.settings.read().await.tailcat_enabled {
        return Ok(());
    }
    let mut manager = state.tailcat.write().await;
    let outcome = match manager.start(tailcat_port(state).await, &state.data_dir).await {
        Ok(addr) => {
            tracing::info!(tailcat_address = ?addr, "tailcat tunnel started");
            let mut settings = state.settings.write().await;
            settings.tailcat_address = addr;
            Ok(())
        }
        Err(error) => {
            tracing::warn!(?error, "failed to start tailcat tunnel; user can enable manually");
            Err(error)
        }
    };
    drop(manager);
    persist(&state).await;
    broadcast_tailcat_update(state).await;
    outcome
}

/// Stop the tailcat tunnel.
async fn stop_tailcat(state: &AppState) {
    if state.tailcat.read().await.is_running() {
        let mut manager = state.tailcat.write().await;
        if let Ok(()) = manager.stop().await {
            tracing::info!("tailcat tunnel stopped");
            let mut settings = state.settings.write().await;
            settings.tailcat_address.clear();
        }
    }
    // The loopback mirror serves every tunnel; it stops only when none needs it.
    if !any_tunnel_enabled(state).await {
        stop_tunnel_listener(state).await;
    }
    persist(&state).await;
    broadcast_tailcat_update(state).await;
}

/// Broadcast the portal tunnel status to every browser (Settings → Tunnel indicator).
async fn broadcast_portal_update(state: &AppState) {
    let (enabled, relay_url, name) = {
        let settings = state.settings.read().await;
        (settings.portal_enabled, settings.relay_url.clone(), settings.portal_name.clone())
    };
    let status = state.portal.read().await.status(enabled, &relay_url, &name);
    broadcast(state, serde_json::json!({
        "type": "portal.update",
        "status": {
            "enabled": status.enabled,
            "running": status.running,
            "url": status.url,
            "relayUrl": status.relay_url,
            "name": status.name,
            "error": status.error,
        },
    }));
}

#[cfg(not(test))]
const PORTAL_WATCH_INTERVAL: Duration = Duration::from_millis(500);
#[cfg(test)]
const PORTAL_WATCH_INTERVAL: Duration = Duration::from_millis(25);

/// Mirrors the portal supervisor's live state into settings and the UI.
///
/// The URL written when the tunnel first reports ready must not outlive the lease that
/// produced it: when the relay stops serving, `portalUrl` (and the Public address, when the
/// portal set it) stops being announced until a relay reports ready again — possibly with a
/// new URL after the child was replaced. One watcher runs while the portal stays enabled.
async fn watch_portal(state: AppState) {
    let mut announced: Option<(bool, String, String)> = None;
    loop {
        if !state.settings.read().await.portal_enabled {
            break;
        }
        let status = {
            let (relay_url, name) = {
                let settings = state.settings.read().await;
                (settings.relay_url.clone(), settings.portal_name.clone())
            };
            state.portal.read().await.status(true, &relay_url, &name)
        };
        let current = (status.running, status.url.clone(), status.error.clone());
        if announced.as_ref() != Some(&current) {
            let mut settings_changed = false;
            {
                let mut settings = state.settings.write().await;
                let previous_url = settings.portal_url.clone();
                if status.running && !status.url.is_empty() {
                    if settings.portal_url != status.url {
                        // Only a Public address the portal set follows the portal's URL; one the
                        // user pinned stays.
                        let ours = settings.public_url.is_empty() || settings.public_url == previous_url;
                        settings.portal_url = status.url.clone();
                        if ours {
                            settings.public_url = status.url.clone();
                        }
                        settings_changed = true;
                    }
                } else if !settings.portal_url.is_empty() {
                    // Not serving: stop advertising the dead URL as good.
                    let ours = settings.public_url == settings.portal_url;
                    settings.portal_url.clear();
                    if ours {
                        settings.public_url.clear();
                    }
                    settings_changed = true;
                }
            }
            if settings_changed {
                persist(&state).await;
            }
            broadcast_portal_update(&state).await;
            announced = Some(current);
        }
        tokio::time::sleep(PORTAL_WATCH_INTERVAL).await;
    }
    state.portal_watch_running.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Start `portal expose` when the portal tunnel is enabled. Called after startup and on a
/// settings change.
///
/// The URL the relay reports becomes the Public address (`public_url`), so the pairing QR and
/// invites carry it and the device surface accepts its origin. That URL is the HTTPS one a
/// phone browser opens; the relay forwards the TLS bytes by SNI and `portal expose` finishes
/// the handshake locally before talking plain HTTP to the device surface on loopback.
async fn start_portal_if_enabled(state: &AppState) -> Result<(), portal::PortalError> {
    let (enabled, relay_url, name) = {
        let settings = state.settings.read().await;
        (settings.portal_enabled, settings.relay_url.clone(), settings.portal_name.clone())
    };
    if !enabled {
        return Ok(());
    }
    // One watcher per enabled period: it turns the supervisor's live state (ready, relay down,
    // new URL after a restart) into settings and UI events.
    if !state.portal_watch_running.swap(true, std::sync::atomic::Ordering::SeqCst) {
        let watch_state = state.clone();
        tokio::spawn(async move { watch_portal(watch_state).await; });
    }
    let port = device_port();
    let data_dir = state.data_dir.clone();
    let mut manager = state.portal.write().await;
    let outcome = match manager.start(port, &relay_url, &name, &data_dir).await {
        Ok(url) => {
            tracing::info!(%url, "portal tunnel started");
            let mut settings = state.settings.write().await;
            let ours = settings.public_url.is_empty() || settings.public_url == settings.portal_url;
            settings.portal_url = url.clone();
            if ours {
                settings.public_url = url;
            }
            Ok(())
        }
        Err(error) => {
            tracing::warn!(?error, "failed to start the portal tunnel; the user can retry from settings");
            Err(error)
        }
    };
    drop(manager);
    persist(state).await;
    broadcast_portal_update(state).await;
    outcome
}

/// Stop the `portal expose` child. Leaves settings alone: the shutdown path calls this and a
/// stopped daemon must not rewrite the persisted Public address.
async fn stop_portal(state: &AppState) {
    if state.portal.read().await.is_running() {
        let mut manager = state.portal.write().await;
        if manager.stop().await.is_ok() {
            tracing::info!("portal tunnel stopped");
        }
    }
    if !any_tunnel_enabled(state).await {
        stop_tunnel_listener(state).await;
    }
}

/// Stop the portal child and forget what it discovered, when the tunnel is turned off.
///
/// The Public address is cleared only when the portal was the one that set it (`public_url`
/// equal to the discovered `portal_url`); a value the user chose survives.
async fn stop_portal_and_clear(state: &AppState) {
    stop_portal(state).await;
    {
        let mut settings = state.settings.write().await;
        let discovered = settings.portal_url.clone();
        if !discovered.is_empty() && settings.public_url == discovered {
            settings.public_url.clear();
        }
        settings.portal_url.clear();
    }
    persist(state).await;
    broadcast_portal_update(state).await;
}

/// True when any tunnel (tailcat, portal or ssh) is enabled: the loopback mirror is shared.
async fn any_tunnel_enabled(state: &AppState) -> bool {
    let settings = state.settings.read().await;
    settings.tailcat_enabled || settings.portal_enabled || settings.ssh_enabled
}

/// Broadcast the SSH tunnel status to every browser (Settings → Tunnel indicator).
async fn broadcast_ssh_update(state: &AppState) {
    let enabled = state.settings.read().await.ssh_enabled;
    let status = state.ssh.read().await.status(enabled);
    broadcast(state, serde_json::json!({
        "type": "ssh.update",
        "status": {
            "enabled": status.enabled,
            "running": status.running,
            "host": status.host,
            "error": status.error,
        },
    }));
}

/// Start the inverse SSH tunnel when enabled.
///
/// **The target is decided here, not by the operator**: with TLS configured on the daemon
/// (`GENTLE_COMPANION_TLS_CERT/KEY` or the self-signed switch) the `-R` forwards to the HTTPS
/// listener's port, so the TLS handshake ends in this process and the remote sshd only moves
/// bytes; without TLS it forwards to the plain device port, and a reverse proxy on the remote
/// host is what terminates TLS. **No URL is discovered**: ssh prints none, so the public URL is
/// the one the operator typed into Public address (Settings → Public address).
async fn start_ssh_if_enabled(state: &AppState) -> Result<(), ssh_tunnel::SshError> {
    let settings = state.settings.read().await.clone();
    if !settings.ssh_enabled {
        return Ok(());
    }
    let tls_on = tls::resolve_mode(settings.tls_self_signed)
        .map(|mode| mode != tls::TlsMode::Off)
        .unwrap_or(false);
    let target_port = if tls_on { tls_port(state).await } else { device_port() };
    // ssh connects from this machine to the address the surface actually bound. A wildcard bind
    // is reached on loopback; a loopback or LAN bind is already an address this machine reaches.
    let bind = remote_bind_addr(state).await;
    let bind_host = bind.rsplit_once(':').map(|(host, _)| host).unwrap_or("127.0.0.1").to_string();
    let target_host = if bind_host.is_empty() || bind_host == "0.0.0.0" || bind_host == "::" {
        "127.0.0.1".to_string()
    } else {
        bind_host
    };
    let params = ssh_tunnel::SshParams {
        host: settings.ssh_host.clone(),
        user: settings.ssh_user.clone(),
        port: settings.ssh_port,
        key_path: settings.ssh_key_path.clone(),
        remote_bind: settings.ssh_remote_bind.clone(),
        target_host,
        target_port,
    };
    let host = settings.ssh_host.clone();
    let mut manager = state.ssh.write().await;
    let outcome = match manager.start(params).await {
        Ok(()) => {
            tracing::info!(%host, "ssh tunnel started");
            Ok(())
        }
        Err(error) => {
            tracing::warn!(%host, ?error, "failed to start the ssh tunnel");
            Err(error)
        }
    };
    drop(manager);
    broadcast_ssh_update(state).await;
    outcome
}

/// Stop the SSH tunnel supervisor (and its child).
async fn stop_ssh(state: &AppState) {
    if state.ssh.read().await.is_active() {
        let mut manager = state.ssh.write().await;
        if manager.stop().await.is_ok() {
            tracing::info!("ssh tunnel stopped");
        }
    }
    if !any_tunnel_enabled(state).await {
        stop_tunnel_listener(state).await;
    }
    broadcast_ssh_update(state).await;
}

/// Serve the device surface on 127.0.0.1 at the same device port while the tailcat
/// tunnel is enabled. `tailcat serve` always forwards to loopback, so when the primary
/// device-surface bind is a LAN IP, this extra listener is what makes tunneled
/// connections reach the device handlers. Skipped (with a log, not an error) when the
/// primary bind is already loopback or the loopback port is taken. The listener is
/// stored in `state.tunnel_listener` and closed by `stop_tunnel_listener`.
async fn start_tunnel_listener(state: &AppState) {
    if !any_tunnel_enabled(state).await {
        return;
    }
    let mut guard = state.tunnel_listener.lock().await;
    if guard.is_some() {
        return;
    }
    let Some(loopback_bind) = tunnel_loopback_bind(&remote_bind_addr(state).await) else {
        tracing::debug!("tailcat tunnel: device surface already listens on loopback; no extra listener needed");
        return;
    };
    let listener = match tokio::net::TcpListener::bind(&loopback_bind).await {
        Ok(listener) => listener,
        Err(error) => {
            tracing::warn!(%loopback_bind, %error, "tailcat tunnel: cannot bind the loopback device surface; skipping the extra listener");
            return;
        },
    };
    let router = remote_router(state.clone());
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let task = tokio::spawn(async move {
        let server = axum::serve(listener, router).with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        });
        if let Err(error) = server.await {
            tracing::warn!(%error, "tailcat loopback device-surface listener failed");
        }
    });
    tracing::info!(%loopback_bind, "tailcat tunnel: serving the device surface on loopback for forwarded connections");
    *guard = Some(TunnelHandle { shutdown: shutdown_tx, task });
}

/// Close the extra loopback device-surface listener, if one is running.
async fn stop_tunnel_listener(state: &AppState) {
    let handle = state.tunnel_listener.lock().await.take();
    if let Some(handle) = handle {
        let _ = handle.shutdown.send(());
        // Wait so the port is released before tailcat could be restarted on it.
        let _ = handle.task.await;
        tracing::info!("tailcat tunnel: loopback device-surface listener stopped");
    }
}

/// Consumes an authorization code for **one** federation write, and answers whether it was for
/// that one.
///
/// Deliberately separate from [`take_invite`]: that one consumes a *pairing* invite and its
/// callers then create a device. This one consumes an invitation whose `operation` must match,
/// so a code minted to remove a peer cannot enlist one (S11). Everything else is the same
/// machinery on purpose -- `remove` gives one use, `normalize_code` makes `ab12-cd34` and
/// `AB12 CD34` the same attempt, the TTL bounds it, and the failure counter withdraws every open
/// invitation after `CODE_FAILURE_LIMIT` misses (S9). A new mechanism would have had to earn all
/// four of those properties again.
async fn take_authorization(state: &AppState, raw_code: &str, needed: FederationAuth) -> ApiResult<()> {
    let now = now_secs();
    let code = normalize_code(raw_code);
    // Its own counter, not the pairing one: see `federation_code_failures`. A phone fat-fingering
    // an enlistment code must not stop the operator from pairing a laptop.
    let mut failures = state.federation_code_failures.lock().await;
    failures.retain(|at| now.saturating_sub(*at) < CODE_FAILURE_WINDOW_SECS);
    if failures.len() >= CODE_FAILURE_LIMIT {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "Too many wrong authorization codes. Create a new authorization on the computer later.".into(),
        ));
    }
    let mut pairings = state.pairings.write().await;
    pairings.retain(|_, invite| invite.expires_at >= now);
    let found = pairings
        .iter()
        .find(|(_, invite)| invite.operation == Some(needed) && code.len() == 8 && invite.code == code)
        .map(|(token, _)| token.clone());
    if let Some(token) = found {
        pairings.remove(&token);
        return Ok(());
    }
    failures.push(now);
    if failures.len() >= CODE_FAILURE_LIMIT {
        pairings.retain(|_, invite| invite.operation.is_none());
        tracing::warn!("too many wrong authorization codes; withdrew the open federation authorizations");
    }
    Err((
        StatusCode::UNAUTHORIZED,
        format!(
            "That authorization code is not valid for this operation ({}), or has already been used.\
             Create one on the computer.",
            needed.as_str()
        ),
    ))
}

/// **`GET /api/federation/peers/{fingerprint}/sessions/{id}/activity` — the console's proxy.**
///
/// The federated feed signs with this daemon's Ed25519 key, and that key cannot be in a browser. So
/// the console asks its own daemon and the daemon asks the peer: **here the peer is not the caller,
/// it is whom I am asking**, which is why this is a console route and not a `FEDERATION_ROUTES`
/// entry. It signs as itself and never forwards the peer's authority to the browser.
///
/// **The peer's refusal is passed through as its status and nothing else.** The peer answers one
/// `404` for four conditions on purpose -- not shared, narrowed away, absent, invalid name -- and
/// this route cannot tell them apart any better than the browser can. Naming a reason here would
/// rebuild, one door over, the oracle the peer refuses to be.
async fn api_federated_peer_activity(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<ActivityQuery>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // `{fingerprint}/sessions/{id}/activity`
    let Some((fingerprint, rest)) = tail.split_once("/sessions/") else {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({
                "error": "expected {fingerprint}/sessions/{session}/activity"
            })),
        )
            .into_response();
    };
    let Some(session) = rest.strip_suffix("/activity") else {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "expected .../activity" })),
        )
            .into_response();
    };
    if !is_fingerprint(fingerprint) || !valid_session_id(session) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex; a session id is alphanumeric" })),
        )
            .into_response();
    }

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(peer) = registry.into_iter().find(|peer| peer.fingerprint == fingerprint) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response();
    };
    let (Some(endpoint), Some(identity)) = (peer.meta.endpoint.clone(), state.identity.clone()) else {
        // A peer with no endpoint is not a failure of the call: there is nowhere to make it.
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "error": "no endpoint for this peer, so there is nowhere to ask"
            })),
        )
            .into_response();
    };

    let query = match query.bounds() {
        Ok((since, before, before_offset, limit)) => {
            let mut parts: Vec<String> = Vec::new();
            if let Some(v) = since { parts.push(format!("since={v}")); }
            if let Some(v) = before { parts.push(format!("before={v}")); }
            if let Some(v) = before_offset { parts.push(format!("before_offset={v}")); }
            if let Some(v) = limit { parts.push(format!("limit={v}")); }
            parts.join("&")
        }
        Err((status, message)) => return (status, message).into_response(),
    };

    let expected = peer.fingerprint.clone();
    let session_owned = session.to_string();
    let answer = tokio::task::spawn_blocking(move || {
        federation_client::sessions_activity(
            &endpoint,
            &identity,
            &expected,
            &session_owned,
            &query,
            FEDERATION_PROBE_TIMEOUT,
        )
    })
    .await;

    match answer {
        Ok(Ok(answer)) => axum::Json(serde_json::json!({
            "session": answer.session,
            "messages": answer.messages,
            "lastSeq": answer.last_seq,
        }))
        .into_response(),
        // **The peer's own status, unchanged.** A 404 here means one of four things and this route
        // knows no more than the browser would.
        Ok(Err(federation_client::CallFailure::Refused(status))) => (
            axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
            axum::Json(serde_json::json!({ "error": "the peer refused the request" })),
        )
            .into_response(),
        Ok(Err(federation_client::CallFailure::Malformed(reason))) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({
                "error": "the peer did not answer as a federation surface",
                "reason": reason
            })),
        )
            .into_response(),
        Ok(Err(error)) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": format!("{error:?}") })),
        )
            .into_response(),
        Err(_) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": "the probe task did not finish" })),
        )
            .into_response(),
    }
}

/// **The console's third bridged operation: remove a session on the peer.**
///
/// **It does not check the local level, and that is the correction this wiring forced.** This
/// daemon's registry records what *we* allow that peer to do to us -- the opposite direction from
/// what the peer must allow us. Gating here would compare the wrong two things and would refuse
/// operations the peer would have allowed. Like `--allow` on the tunnel, a check in the wrong place
/// is theatre with the appearance of security.
///
/// So the call is made and the peer's answer travels back unchanged: `404` for its four conditions
/// (indistinguishable on purpose) and `409` for a session that is still live, which is the peer's
/// own state and not a judgement about the caller.
async fn bridged_session_delete(state: AppState, fingerprint: &str, session: &str) -> axum::response::Response {
    use axum::response::IntoResponse;

    if !is_fingerprint(fingerprint) || !valid_session_id(session) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex; a session id is alphanumeric" })),
        )
            .into_response();
    }

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(peer) = registry.into_iter().find(|peer| peer.fingerprint == fingerprint) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response();
    };
    let (Some(endpoint), Some(identity)) = (peer.meta.endpoint.clone(), state.identity.clone()) else {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "error": "no endpoint for this peer, so there is nowhere to send it"
            })),
        )
            .into_response();
    };

    let session_owned = session.to_string();
    let answer = tokio::task::spawn_blocking(move || {
        federation_client::sessions_delete(&endpoint, &identity, &session_owned, FEDERATION_PROBE_TIMEOUT)
    })
    .await;

    match answer {
        Ok(Ok(())) => axum::http::StatusCode::NO_CONTENT.into_response(),
        Ok(Err(federation_client::CallFailure::Refused(status))) => (
            axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
            axum::Json(serde_json::json!({ "error": "the peer refused the request" })),
        )
            .into_response(),
        Ok(Err(error)) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": format!("{error:?}") })),
        )
            .into_response(),
        Err(_) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": "the probe task did not finish" })),
        )
            .into_response(),
    }
}

/// **`POST /api/federation/peers/{fp}/sessions/{id}/interrupt` — the console's stop proxy.**
///
/// No body to forward: the destination is the path and the intention is the route. **The console cannot
/// reach the peer itself** — that needs this daemon's Ed25519 signature — so it asks its own daemon, and
/// its daemon asks the peer signing as itself.
///
/// **The answer says `delivered`, and the console must show it that way.** The peer does not wait to hear
/// that its turn stopped, so «sent to the peer» is the true sentence and «stopped» is not.
async fn api_federated_peer_interrupt(
    axum::extract::State(state): axum::extract::State<AppState>,
    fingerprint: &str,
    session: &str,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    if !is_fingerprint(fingerprint) || !valid_session_id(session) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex; a session id is alphanumeric" })),
        )
            .into_response();
    }
    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(peer) = registry.into_iter().find(|peer| peer.fingerprint == fingerprint) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response();
    };
    let (Some(endpoint), Some(identity)) = (peer.meta.endpoint.clone(), state.identity.clone()) else {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "error": "no endpoint for this peer, so there is nowhere to send it"
            })),
        )
            .into_response();
    };
    let expected = peer.fingerprint.clone();
    let session_owned = session.to_string();
    let answer = tokio::task::spawn_blocking(move || {
        federation_client::sessions_interrupt(
            &endpoint,
            &identity,
            &expected,
            &session_owned,
            FEDERATION_PROBE_TIMEOUT,
        )
    })
    .await;

    match answer {
        Ok(Ok(())) => axum::Json(serde_json::json!({ "delivered": true })).into_response(),
        // The peer's own status, unchanged -- including its 404, which never says which of the four
        // conditions refused.
        Ok(Err(federation_client::CallFailure::Refused(status))) => (
            axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
            axum::Json(serde_json::json!({ "error": "the peer refused the request" })),
        )
            .into_response(),
        Ok(Err(error)) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": format!("{error:?}") })),
        )
            .into_response(),
        Err(_) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": "the request task did not finish" })),
        )
            .into_response(),
    }
}

/// **`POST /api/federation/peers/{fp}/sessions/{id}/prompt` — the console's write proxy.**
///
/// The mirror of [`api_federated_peer_activity`], and for the same reason: the federated prompt route
/// requires an Ed25519 signature this daemon holds and a browser must not. **The daemon signs as
/// itself; the prefix of origin is still written by the peer that receives the text**, so nothing the
/// browser sends can claim an origin.
///
/// **The body is forwarded as it arrived** -- `{ "text": ... }` -- after being parsed once to prove it
/// is that shape. Repacking it here would give the two surfaces two ideas of the body.
///
/// **A `404` from the peer is passed through unchanged.** A `write` peer can be refused for the same
/// four conditions a `read` peer can, including a session that was removed on the other side, and
/// this side cannot tell which. Naming a cause would rebuild the oracle one door over.
async fn api_federated_peer_prompt(
    state: AppState,
    fingerprint: &str,
    session: &str,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    if !is_fingerprint(fingerprint) || !valid_session_id(session) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "a fingerprint is 64 lowercase hex; a session id is alphanumeric" })),
        )
            .into_response();
    }

    // **The same type the federated route uses**, so a field cannot enter by one door and not the
    // other. Parsed here so a malformed body is the console's error and not something the peer has to
    // refuse.
    let prompt: PromptBody = match serde_json::from_slice(&body) {
        Ok(prompt) => prompt,
        Err(error) => {
            return (axum::http::StatusCode::BAD_REQUEST, format!("invalid body: {error}")).into_response()
        }
    };

    let registry = match peers::list_peers(&state.data_dir.join("peers")) {
        Ok(peers) => peers,
        Err(error) => return peer_registry_unreadable(&error),
    };
    let Some(peer) = registry.into_iter().find(|peer| peer.fingerprint == fingerprint) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no peer with that fingerprint is registered" })),
        )
            .into_response();
    };
    let (Some(endpoint), Some(identity)) = (peer.meta.endpoint.clone(), state.identity.clone()) else {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "error": "no endpoint for this peer, so there is nowhere to send it"
            })),
        )
            .into_response();
    };

    // Validated at the same door, with the same alphabet the federated side enforces.
    let reply_owned = match checked_reply_to(prompt.reply_to.as_deref()) {
        Ok(reply_to) => reply_to.map(str::to_string),
        Err(reason) => return (axum::http::StatusCode::BAD_REQUEST, reason).into_response(),
    };
    // **Refused here too, with the same alphabet**, so a console cannot pass along a return address the
    // peer would refuse: the two doors must agree before the message leaves, not after it bounces.
    let from_owned = match checked_from_session(prompt.from_session.as_deref()) {
        Ok(from_session) => from_session.map(str::to_string),
        Err(reason) => return (axum::http::StatusCode::BAD_REQUEST, reason).into_response(),
    };
    let expected = peer.fingerprint.clone();
    let session_owned = session.to_string();
    let answer = tokio::task::spawn_blocking(move || {
        federation_client::sessions_prompt(
            &endpoint,
            &identity,
            &expected,
            &session_owned,
            &prompt.text,
            reply_owned.as_deref(),
            from_owned.as_deref(),
            FEDERATION_PROBE_TIMEOUT,
        )
    })
    .await;

    match answer {
        Ok(Ok(())) => axum::Json(serde_json::json!({ "sent": true })).into_response(),
        // The peer's own status, unchanged -- including its 404.
        Ok(Err(federation_client::CallFailure::Refused(status))) => (
            axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
            axum::Json(serde_json::json!({ "error": "the peer refused the request" })),
        )
            .into_response(),
        Ok(Err(federation_client::CallFailure::Malformed(reason))) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({
                "error": "the peer did not answer as a federation surface",
                "reason": reason
            })),
        )
            .into_response(),
        Ok(Err(error)) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": format!("{error:?}") })),
        )
            .into_response(),
        Err(_) => (
            axum::http::StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({ "error": "the probe task did not finish" })),
        )
            .into_response(),
    }
}

/// **Every operation the console may perform on a peer's session, in one table.**
///
/// This is the bridge: a federated session is operated the way a local one is, and each row says what
/// that costs. **Adding a fourth operation means adding a row, not a route** -- the dispatch reads
/// this list, so a route cannot exist without an entry and an access decision.
///
/// A row that cannot be bridged is **absent with its reason**, not silently missing:
///
/// - **attachments** (`files`, `bridge/file`): the file lives on the peer's disk, so it is a transfer
///   between daemons with its own limits, types and quarantine. Its own unit.
/// - **`bridge/endpoint` (open/renew/revoke)**: it opens a channel to *this* machine's agent. For a
///   federated session the agent is on the peer, so opening it here would reach the wrong one, or
///   none. Out by definition, not by caution.
/// - **`steer`, `ask_answer`, `ask_cancel`**: `write` covers them, but each is a verb with its own
///   semantics (one interrupts, one answers a question with a shape). They get rows when the bridge
///   is proven, not before.
/// **The body of a prompt, and the only one.** Both doors use this type: the console's proxy and the
/// federated route. **Two identical structs today are a coincidence that has to become a guarantee** --
/// a field added to one and not the other is dropped in transit, silently, because an ignored field is
/// not an error.
///
/// `reply_to` names the question this text answers. **Absent means «I expect no answer»**, not
/// «answering nobody». Validated against the same alphabet the session ids use, so a peer cannot send
/// something that would be addressed differently on each side.
///
/// **No `deny_unknown_fields`.** A field this build does not know is a newer client's field, and
/// rejecting it would break them; ignoring it silently is what this struct exists to make visible for
/// the fields it does know.
#[derive(serde::Deserialize)]
struct PromptBody {
    text: String,
    #[serde(default, rename = "replyTo")]
    reply_to: Option<String>,
    /// **Which session of the *sender's* machine this message comes from, when the sender says.**
    ///
    /// `session=` in the prefix names the destination **on this machine**, so it cannot also name where
    /// the message came from -- and the receiver cannot deduce it. Without it, a peer that wants to
    /// answer has no return address, and taking the destination as one produced the worst possible
    /// failure: **a reply addressed to the machine that received it.**
    ///
    /// **Absent is a legitimate state, and the most common one at first.** A sender that does not know
    /// its own session (a console writing by hand, an older build) simply says nothing, and the reader
    /// says «no return address» rather than inventing one.
    #[serde(default, rename = "fromSession")]
    from_session: Option<String>,
}

/// The alphabet session ids use: 1-64 of `[A-Za-z0-9_-]`.
///
/// Shared with `reply_to` on purpose: both sides agree without negotiating, and a value that cannot
/// be a session id cannot be a reply target either.
fn valid_reply_target(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `reply_to` as it should travel: absent stays absent, and an invalid one is refused rather than
/// dropped -- dropping it would answer nobody while looking like an answer.
/// **A return address this build will write, or a refusal that names the field.**
///
/// The alphabet is the session one, and the distinction from `label` is deliberate: **a label is prose
/// and can be sanitised; an identifier that has been rewritten points nowhere.** A `from_session` with a
/// `?` where a bracket was would route to a session that does not exist, so it is refused instead.
fn checked_from_session(raw: Option<&str>) -> Result<Option<&str>, String> {
    match raw {
        None => Ok(None),
        Some(value) if valid_reply_target(value) => Ok(Some(value)),
        Some(value) => Err(format!(
            "fromSession must be 1-64 of [A-Za-z0-9_-], found {value:?}"
        )),
    }
}

fn checked_reply_to(raw: Option<&str>) -> Result<Option<&str>, String> {
    match raw {
        None => Ok(None),
        Some(value) if valid_reply_target(value) => Ok(Some(value)),
        Some(value) => Err(format!(
            "replyTo must be 1-64 of [A-Za-z0-9_-], found {value:?}"
        )),
    }
}

struct BridgedOperation {
    /// What follows `.../sessions/{id}` in the console URL. Empty is the session itself.
    suffix: &'static str,
    /// The federated route the peer must expose, with `{name}` standing for the session.
    federated: &'static str,
    method: axum::routing::MethodFilter,
    /// What the **effective** session level must permit (S4), not the peer's global level.
    access: peers::Access,
}

const BRIDGED_OPERATIONS: &[BridgedOperation] = &[
    BridgedOperation {
        suffix: "activity",
        federated: "/federation/sessions/{name}/activity",
        method: axum::routing::MethodFilter::GET,
        access: peers::Access::Read,
    },
    BridgedOperation {
        suffix: "prompt",
        federated: "/federation/sessions/{name}/prompt",
        method: axum::routing::MethodFilter::POST,
        access: peers::Access::Write,
    },
    BridgedOperation {
        /// A stop, not a message: it carries no text and writes nothing into the session.
        suffix: "interrupt",
        federated: "/federation/sessions/{name}/interrupt",
        method: axum::routing::MethodFilter::POST,
        access: peers::Access::Write,
    },
    BridgedOperation {
        // The session itself: removing it on the peer. `write`, because it changes that machine.
        suffix: "",
        federated: "/federation/sessions/{name}",
        method: axum::routing::MethodFilter::DELETE,
        access: peers::Access::Write,
    },
];

/// A peer leaving the registry, dispatched from the device's catch-all.
///
/// A tail with `/sessions/` is a bridged operation; a bare fingerprint is a peer removal. Same rule as
/// the console, so the two surfaces read one tail the same way.
async fn device_bridged_delete(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    if tail.contains("/sessions/") {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no such route" })),
        )
            .into_response();
    }
    device_remove_peer(axum::extract::State(state), axum::extract::Path(tail), headers, body).await
}

/// **The write proxy, on the device surface.**
///
/// A thin dispatcher, for the same matcher reason the console side has one: the catch-all takes the
/// whole tail and the suffix decides. Everything after that is the same handler the console calls, so
/// the two surfaces cannot drift into two behaviours over one operation.
async fn device_bridged_prompt(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(tail): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // **The same suffix dispatch as the console**, because the phone loads the same UI: a route that
    // exists on one surface and not the other is a button that works at a desk and fails on a train.
    if let Some(rest) = tail.strip_suffix("/interrupt") {
        let Some((fingerprint, session)) = rest.split_once("/sessions/") else {
            return (
                axum::http::StatusCode::NOT_FOUND,
                axum::Json(serde_json::json!({ "error": "no such route" })),
            )
                .into_response();
        };
        return api_federated_peer_interrupt(axum::extract::State(state), fingerprint, session).await;
    }
    let Some(rest) = tail.strip_suffix("/prompt") else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no such route" })),
        )
            .into_response();
    };
    let Some((fingerprint, session)) = rest.split_once("/sessions/") else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no such route" })),
        )
            .into_response();
    };
    api_federated_peer_prompt(state, fingerprint, session, body).await
}

/// Reload the tunnel's `--allow` list after the peer registry changed, and say what happened.
///
/// `tailcat serve` reads `--allow` once, at spawn. `add_peer` and `remove_peer` rewrite the
/// registry, so without this the running tunnel keeps answering from a list as old as the process:
/// a peer added is unreachable, and — the dangerous half — a peer removed keeps its access until
/// something else restarts the tunnel.
///
/// **Restart only when the list actually differs from the one the process was launched with.**
/// A restart drops every open tunnel, so doing it unconditionally would disconnect every peer for
/// a change that did not change who may connect (renaming a peer, changing its level).
///
/// **The two operations are not symmetric on failure, and the difference is the point:**
///
/// - A removal that could not be reloaded leaves a revoked peer with access. That is a hole, so
///   the tunnel is **stopped**: closing it is the direction the error must point.
/// - An addition that could not be reloaded leaves a registered peer unreachable. That is a
///   nuisance, not a hole, and stopping the tunnel would turn it into an outage for everyone.
///
/// The caller must not answer success when this reports a failure: a `201` while the tunnel runs
/// the old list is the same defect as a `200` carrying the SPA shell -- the status claiming
/// something the body does not back.
async fn reload_tunnel_allow(state: &AppState, removal: bool) -> Result<(), String> {
    let mut manager = state.tailcat.write().await;
    if !manager.is_running() {
        // Nothing to reload: the next start reads the registry as it is then.
        return Ok(());
    }
    let desired = peers::allow_for_data_dir(&state.data_dir);
    if manager.launch_allow() == desired {
        return Ok(());
    }
    let port = tailcat_port(state).await;
    let previous = manager.launch_allow().to_string();
    // Stop before starting: the address is stable (the key file is stable), but a failed start
    // after a successful stop must not leave the old process holding the old list.
    let _ = manager.stop().await;
    match manager.start(port, &state.data_dir).await {
        Ok(address) => {
            let mut settings = state.settings.write().await;
            settings.tailcat_address = address;
            drop(settings);
            drop(manager);
            persist(state).await;
            broadcast_tailcat_update(state).await;
            tracing::info!("tailcat tunnel reloaded: the allow list changed");
            Ok(())
        }
        Err(error) => {
            drop(manager);
            // Fail closed on a removal, and only there: see the doc comment.
            if removal {
                stop_tailcat(state).await;
                Err(format!(
                    "the peer was removed and the tunnel could not be reloaded ({error}); the \
                     tunnel was stopped rather than left allowing the removed peer. Start it \
                     again when the cause is fixed."
                ))
            } else {
                let mut settings = state.settings.write().await;
                settings.tailcat_address.clear();
                drop(settings);
                persist(state).await;
                broadcast_tailcat_update(state).await;
                Err(format!(
                    "the peer was registered but the tunnel could not be reloaded ({error}), so it \
                     cannot connect until the tunnel starts again. The previous list was {previous:?}."
                ))
            }
        }
    }
}

/// Mints a code for one federation write. **Console only** (S12): a device that can mint its own
/// authorization has authorized itself, so this route is registered on `local_router` and never
/// on the device surface.
async fn api_federation_authorize(State(state): State<AppState>, Json(request): Json<Value>) -> ApiResult<Json<Value>> {
    let operation = request
        .get("operation")
        .and_then(Value::as_str)
        .and_then(FederationAuth::parse)
        .ok_or((StatusCode::BAD_REQUEST, "operation must be one of: invite, accept, remove.".to_string()))?;
    let compact = Uuid::new_v4().simple().to_string().to_uppercase();
    let shown = format!("{}-{}", &compact[0..4], &compact[4..8]);
    let ttl = state.settings.read().await.pairing_ttl_minutes * 60;
    let expires_at = now_secs() + ttl;
    {
        let mut pairings = state.pairings.write().await;
        let now = now_secs();
        pairings.retain(|_, invite| invite.expires_at >= now);
        pairings.insert(
            Uuid::new_v4().simple().to_string(),
            PairingInvite { expires_at, sessions_create: false, code: compact[0..8].to_string(), operation: Some(operation) },
        );
    }
    Ok(Json(serde_json::json!({
        "code": shown,
        "operation": operation.as_str(),
        "expiresAt": expires_at,
    })))
}

/// Extracts the authorization code a device write carries, or explains what is missing.
///
/// The refusal **names the code**, not the origin and not the token, because those two are
/// already satisfied by the time a caller gets here: telling an operator to check the Origin
/// header when what they lack is a person with a code sends them to fix the wrong thing.
fn federation_code<'a>(headers: &'a HeaderMap, request: Option<&'a Value>) -> ApiResult<&'a str> {
    let from_body = request.and_then(|body| body.get("code")).and_then(Value::as_str);
    from_body
        .or_else(|| headers.get("x-federation-code").and_then(|value| value.to_str().ok()))
        .filter(|code| !code.trim().is_empty())
        .ok_or((
            StatusCode::UNAUTHORIZED,
            "A federation authorization code is required for this operation. \
             Create one on the computer and type it here."
                .to_string(),
        ))
}

/// A device-surface enlistment: device token, then an authorization code for `invite`, then the
/// console handler itself.
///
/// The body is read once and handed on, so the console route and this one cannot drift into two
/// different bodies over one resource -- there is one handler, and this adds the two gates in
/// front of it.
async fn device_add_peer(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("invalid JSON body: {error}")).into_response(),
    };
    let code = match federation_code(&headers, Some(&parsed)) {
        Ok(code) => code.to_string(),
        Err(error) => return error.into_response(),
    };
    // Parse **before** consuming the code. A body the registry would refuse must not spend the
    // authorization a human read off the screen and typed here: that turns a typo into a trip
    // back to the computer for a mistake that wrote nothing. `take_authorization` runs after the
    // shape is known to be acceptable, so the only thing a valid code can be spent on is an
    // attempt that could actually have succeeded.
    let mut new_peer: NewPeerBody = match serde_json::from_value(parsed) {
        Ok(body) => body,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("invalid peer: {error}")).into_response(),
    };
    // The level is the server's, not the device's (Ricardo: «el nivel lo fija el servidor con su
    // `federationDefaultLevel`, y el device no puede subírselo»). Dropped here rather than in
    // `api_federation_add_peer`, because the console *does* choose it: the level is the operator's
    // decision on their own machine, and a phone asking for `write` is a phone editing its own
    // permission. `unwrap_or(default_level)` there does the rest.
    new_peer.level = None;
    // **Validate before consuming.** `check_new_peer` is the registry's own validator, called
    // here so a body it would refuse never reaches `take_authorization`. Without this the code is
    // spent and the refusal is a `400`, which costs the person who typed it a walk back to the
    // computer for a mistake that wrote nothing. `add_peer` calls the same function, so there is
    // still one validator and no second set of rules to drift.
    //
    // The level the check sees is the one the registry will store, because the device's own
    // `level` was dropped above: validating against a level that will not be written would refuse
    // or accept the wrong body.
    let default_level = state.settings.read().await.federation_default_level.clone();
    let as_written = peers::NewPeer {
        label: new_peer.label.clone(),
        signing_key: new_peer.signing_key.clone(),
        transport_key: new_peer.transport_key.clone(),
        endpoint: new_peer.endpoint.clone(),
        address: new_peer.address.clone(),
        level: new_peer.level.clone().unwrap_or(default_level),
    };
    if let Err(error) = peers::check_new_peer(&as_written) {
        let status = match error {
            peers::AddError::Invalid { .. } => StatusCode::BAD_REQUEST,
            peers::AddError::AlreadyExists { .. } => StatusCode::CONFLICT,
            peers::AddError::Write { .. } => StatusCode::INTERNAL_SERVER_ERROR,
        };
        return (status, axum::Json(serde_json::json!({ "error": error.to_string() }))).into_response();
    }
    if let Err(error) = take_authorization(&state, &code, FederationAuth::Invite).await {
        return error.into_response();
    }
    api_federation_add_peer(axum::extract::State(state), axum::Json(new_peer)).await
}

/// A device-surface removal: device token, then an authorization code for `remove`.
async fn device_remove_peer(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(fingerprint): axum::extract::Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    // An empty body is the normal case for DELETE, so a code in the header is enough.
    let parsed: Option<Value> = serde_json::from_slice(&body).ok();
    let code = match federation_code(&headers, parsed.as_ref()) {
        Ok(code) => code.to_string(),
        Err(error) => return error.into_response(),
    };
    if let Err(error) = take_authorization(&state, &code, FederationAuth::Remove).await {
        return error.into_response();
    }
    api_federation_remove_peer(axum::extract::State(state), axum::extract::Path(fingerprint)).await
}

/// A device-surface invitation import: device token, then a code for `accept`, then the console
/// handler itself.
///
/// Same shape as the other two, and the same reason for wrapping rather than reimplementing: one
/// handler owns the writing, so the console and the device cannot answer one operation two ways.
///
/// The no-tunnel precondition is **not** invented here. `api_federation_import` refuses an
/// invitation that does not parse, and an invitation only exists when this daemon has an identity
/// and a transport key to publish; the `503` a caller sees is the console's own, not a new one.
async fn device_import_invite(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("invalid JSON body: {error}")).into_response(),
    };
    let code = match federation_code(&headers, Some(&parsed)) {
        Ok(code) => code.to_string(),
        Err(error) => return error.into_response(),
    };
    let import: ImportInviteBody = match serde_json::from_value(parsed) {
        Ok(body) => body,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("invalid invitation: {error}")).into_response(),
    };
    // Parse before consuming, for the reason `device_add_peer` states: a refused body must not
    // burn the code a person typed.
    if let Err(error) = take_authorization(&state, &code, FederationAuth::Accept).await {
        return error.into_response();
    }
    api_federation_import(axum::extract::State(state), axum::Json(import)).await
}

fn forbidden_origin() -> Response {
    (StatusCode::FORBIDDEN, "Origin not allowed. Open Gentle Companion from its own address.").into_response()
}

/// The credential guard for the federation routes copied onto the device surface.
///
/// The admin federation handlers take no headers -- they were written for the console, which
/// has no credentials at all -- so mounting them unchanged on the device surface would answer
/// `/api/federation/peers` to any client that reached the port. `require_device_origin` does
/// not close that: its doc is explicit that a request **without** an `Origin` header stays
/// allowed, which is every non-browser client, and it consults `device_origins` rather than the
/// bind address.
///
/// A middleware rather than an extractor on purpose: the handler stays byte-identical to the
/// one the console calls, so the console route and the device route cannot drift into two
/// different bodies over one resource.
async fn require_device_token(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let token = match bearer_token(request.headers()) {
        Ok(token) => token,
        Err(error) => return error.into_response(),
    };
    match authorize_device(&state, token).await {
        Ok(_device_id) => next.run(request).await,
        Err(error) => error.into_response(),
    }
}

/// `None`: no Origin header; `Some(None)`: present but unusable (`null`, non-http).
fn request_origin(request: &Request) -> Option<Option<String>> {
    request.headers().get(header::ORIGIN).map(|value| value.to_str().ok().and_then(origin_of))
}

/// Strict Origin policy for the paired-device surface. A browser always sends Origin on
/// WebSocket upgrades and on POST/DELETE, so those must carry an allowed one; plain GETs
/// (page loads, same-origin fetches) may omit it, but a foreign Origin is always refused.
async fn require_device_origin(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let upgrade = request.headers().contains_key(header::UPGRADE);
    let safe = matches!(*request.method(), Method::GET | Method::HEAD) && !upgrade;
    let allowed = match request_origin(&request) {
        None => safe,
        Some(None) => false,
        Some(Some(origin)) => device_origins(&state).await.contains(&origin),
    };
    if !allowed {
        return forbidden_origin();
    }
    next.run(request).await
}

/// The console has no credentials, so a web page from any other origin must never reach
/// it (cross-site WebSocket would let it steer Pi). Requests without Origin come from
/// non-browser clients such as the Pi bridge and stay allowed.
async fn require_console_origin(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let allowed = match request_origin(&request) {
        None => true,
        Some(None) => false,
        Some(Some(origin)) => loopback_origins(local_addr()).any(|allowed| allowed == origin) || state.extra_origins.contains(&origin),
    };
    if !allowed {
        return forbidden_origin();
    }
    next.run(request).await
}

/// Always printed, independent of RUST_LOG, so `npm run serve` / `cargo run` show where to go.
async fn print_banner(state: &AppState) {
    let public = public_url(state).await;
    let remote_bind = remote_bind_addr(state).await;
    let public_note = if state.env_public_url.is_some() {
        "from GENTLE_COMPANION_PUBLIC_URL"
    } else if public == config::DEFAULT_PUBLIC_URL {
        "default, this computer only; set one in Settings"
    } else {
        "from Settings"
    };
    let devices = state.devices.read().await.len();
    println!();
    println!("  Gentle Companion v{VERSION}");
    println!();
    println!("  Console          http://{}", local_addr());
    println!("  Paired devices   {remote_bind}");
    println!("  Pairing links    {public}  ({public_note})");
    println!("  Data             {}  ({devices} paired)", state.data_dir.display());
    if !is_ip_literal(
        remote_bind.rsplit(':').next().unwrap_or("127.0.0.1"),
    ) {
        // Nothing extra for a domain/tunnel: the daemon listens on loopback and the
        // tunnel/proxy forwards. For a LAN IP the devices can reach this machine directly.
    }
    println!();
    println!("  Open the console in your browser. Press Ctrl+C to stop.");
    println!();
}

fn body_limit() -> usize {
    (config::MAX_UPLOAD_MB_LIMIT as usize) * 1024 * 1024 + 64 * 1024
}

async fn upload_policy(state: &AppState) -> Value {
    let settings = state.settings.read().await;
    serde_json::json!({ "maxUploadMb": settings.max_upload_mb, "allowedUploadTypes": settings.allowed_upload_types })
}

async fn bridge_enabled(state: &AppState) -> bool {
    state.settings.read().await.bridge_enabled
}

/// Public URL of the SSH reverse tunnel, composed from the settings: behind a reverse
/// proxy on the remote host the bind is loopback and the public URL is https://<host>;
/// a public bind keeps its port. The scheme follows whether the HTTPS listener is on.
fn ssh_public_url(settings: &Settings, https_on: bool) -> String {
    let host = settings.ssh_host.trim();
    if host.is_empty() {
        return String::new();
    }
    let scheme = if https_on { "https" } else { "http" };
    let bind = settings.ssh_remote_bind.trim();
    let (bind_host, bind_port) = match bind.rsplit_once(':') {
        Some((host, port)) => (host.trim_matches(['[', ']']), port.parse::<u16>().ok()),
        None => (bind, None),
    };
    let behind_proxy = bind_host.is_empty()
        || matches!(bind_host, "127.0.0.1" | "localhost" | "::1");
    if behind_proxy {
        format!("{scheme}://{host}")
    } else {
        match bind_port {
            Some(port) if port != 443 && port != 80 && port != 0 => format!("{scheme}://{host}:{port}"),
            _ => format!("{scheme}://{host}"),
        }
    }
}

/// The tunnel routes the client can try, in the shape the preferred-route selector reads:
/// `[{kind, url?/addr+port, available, error?}]`. Configured but stopped tunnels are listed
/// with `available: false` so a saved preference does not disappear; disabled ones are not.
async fn routes_json(state: &AppState) -> Value {
    let settings = state.settings.read().await.clone();
    let tls_port_now = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    let tls_error = state.tls_error.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    let https_on = tls_port_now != 0;
    let public = public_url(state).await;
    let mut routes = Vec::new();
    if https_on || settings.tls_self_signed {
        let url = https_twin(&public, if https_on { tls_port_now } else { tls_port(state).await }).unwrap_or_default();
        let mut route = serde_json::json!({
            "kind": "tls", "url": url, "available": https_on,
            "selfSigned": settings.tls_self_signed,
        });
        if settings.tls_self_signed && !url.is_empty() {
            route["certificateUrl"] = serde_json::json!(format!("{url}/cert.pem"));
        }
        if !https_on && !tls_error.is_empty() {
            route["error"] = serde_json::json!(tls_error);
        }
        routes.push(route);
    }
    if settings.tailcat_enabled {
        let status = state.tailcat.read().await.status(true);
        let available = status.running && !status.address.is_empty();
        let mut route = serde_json::json!({
            "kind": "tailcat", "addr": status.address, "port": status.port, "available": available
        });
        if !available && !status.error.is_empty() {
            route["error"] = serde_json::json!(status.error);
        }
        routes.push(route);
    }
    if settings.portal_enabled {
        let status = state.portal.read().await.status(true, &settings.relay_url, &settings.portal_name);
        let available = status.running && !status.url.is_empty();
        let mut route = serde_json::json!({ "kind": "portal", "url": status.url, "available": available });
        if !available && !status.error.is_empty() {
            route["error"] = serde_json::json!(status.error);
        }
        routes.push(route);
    }
    if settings.ssh_enabled {
        let status = state.ssh.read().await.status(true);
        let url = ssh_public_url(&settings, https_on);
        let available = status.running && !url.is_empty();
        let mut route = serde_json::json!({ "kind": "ssh", "url": url, "available": available });
        if !available && !status.error.is_empty() {
            route["error"] = serde_json::json!(status.error);
        }
        routes.push(route);
    }
    Value::Array(routes)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let _ = state;
    Json(serde_json::json!({ "ok": true, "version": VERSION, "build": build_line() }))
}

async fn local_context(State(state): State<AppState>) -> Json<Value> {
    let settings = state.settings.read().await.clone();
    let allow_headless = settings.allow_headless_sessions;
    let mut intercom = intercom_rooms::context_json(&settings);
    let session_collides = state.sessions.read().await.contains_key(settings.intercom_gateway_session.trim());
    if let Some(object) = intercom.as_object_mut() {
        if let Some(status) = intercom_federation::gateway_status(&settings, session_collides).as_object().cloned() {
            for (key, value) in status { object.insert(key, value); }
        }
    }
    let routes = routes_json(&state).await;
    let ssh_status = state.ssh.read().await.status(settings.ssh_enabled);
    let tls_port_now = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    let ssh_url = ssh_public_url(&settings, tls_port_now != 0);
    Json(serde_json::json!({
        "remote": false, "version": VERSION, "build": build_line(), "pid": std::process::id(),
        "uploadPolicy": upload_policy(&state).await, "bridgeEnabled": bridge_enabled(&state).await,
        "sessionsCreate": true, "allowHeadlessSessions": allow_headless,
        "intercom": intercom,
        "routes": routes,
        "sshStatus": { "enabled": ssh_status.enabled, "running": ssh_status.running, "host": ssh_status.host, "url": ssh_url, "error": ssh_status.error }
    }))
}

async fn remote_context(State(state): State<AppState>, headers: HeaderMap) -> Json<Value> {
    // Tunnel status rides the boot context so a phone opening the client sees the
    // live indicator immediately, not only after the next tunnel state change.
    let enabled = state.settings.read().await.tailcat_enabled;
    let status = state.tailcat.read().await.status(enabled);
    let https_port = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    let settings = state.settings.read().await.clone();
    let allow_headless = settings.allow_headless_sessions;
    let mut intercom = intercom_rooms::context_json(&settings);
    let session_collides = state.sessions.read().await.contains_key(settings.intercom_gateway_session.trim());
    if let Some(object) = intercom.as_object_mut() {
        if let Some(status) = intercom_federation::gateway_status(&settings, session_collides).as_object().cloned() {
            for (key, value) in status { object.insert(key, value); }
        }
    }
    // The caller's own session capability, so the UI can disable "Reactivar"/"Nueva sesión"
    // with the reason instead of offering a button that answers 403.
    let sessions_create = match bearer_token(&headers) {
        Ok(token) => match authorize_device(&state, token).await {
            Ok(device_id) => state.devices.read().await.get(&device_id).is_some_and(|device| device.sessions_create),
            Err(_) => false,
        },
        Err(_) => false,
    };
    let authenticated = match bearer_token(&headers) {
        Ok(token) => authorize_device(&state, token).await.is_ok(),
        Err(_) => false,
    };
    let routes = if authenticated { routes_json(&state).await } else { serde_json::json!([]) };
    let mut context = serde_json::json!({
        "remote": true, "version": VERSION, "build": build_line(),
        "uploadPolicy": upload_policy(&state).await, "bridgeEnabled": bridge_enabled(&state).await,
        "sessionsCreate": sessions_create, "allowHeadlessSessions": allow_headless,
        "intercom": intercom,
        "routes": routes,
        "tailcatStatus": { "enabled": status.enabled, "running": status.running, "address": "", "port": status.port, "error": status.error }
    });
    if authenticated {
        let tls_port_now = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
        let ssh_status = state.ssh.read().await.status(settings.ssh_enabled);
        let ssh_url = ssh_public_url(&settings, tls_port_now != 0);
        let portal_status = state.portal.read().await.status(settings.portal_enabled, &settings.relay_url, &settings.portal_name);
        context["sshStatus"] = serde_json::json!({
            "enabled": ssh_status.enabled, "running": ssh_status.running, "host": ssh_status.host,
            "url": ssh_url, "error": ssh_status.error
        });
        context["portalStatus"] = serde_json::json!({
            "enabled": portal_status.enabled, "running": portal_status.running,
            "url": if portal_status.running { portal_status.url.clone() } else { String::new() },
            "relayUrl": portal_status.relay_url, "name": portal_status.name, "error": portal_status.error
        });
    }
    if https_port != 0 {
        context["httpsPort"] = serde_json::json!(https_port);
    }
    Json(context)
}

/// Local-admin only. Used by the extension to replace an older daemon after a package upgrade.
async fn shutdown_daemon(State(state): State<AppState>) -> StatusCode {
    let _ = state.shutdown_tx.send(());
    StatusCode::NO_CONTENT
}

async fn public_url(state: &AppState) -> String {
    if let Some(url) = &state.env_public_url {
        return url.clone();
    }
    let configured = state.settings.read().await.public_url.clone();
    if configured.is_empty() { config::DEFAULT_PUBLIC_URL.to_string() } else { configured }
}

/// Write settings and device registry to disk. Failures are logged, not fatal.
fn bridge_supports(features: Option<&Vec<String>>, feature: &str) -> bool {
    features.is_some_and(|features| features.iter().any(|candidate| candidate == feature))
}

async fn persist(state: &AppState) {
    let snapshot = config::Persisted {
        settings: state.settings.read().await.clone(),
        devices: state.devices.read().await.values().cloned().collect(),
        session_device_grants: state.session_device_grants.read().await.clone(),
    };
    if let Err(error) = config::save(&state.data_dir, &snapshot).await {
        tracing::warn!("could not save state: {error}");
    }
}

/// Mints a fresh pairing invite and renders its pairing URL as an SVG QR code.
///
/// One helper for the tailcat and portal QRs so the two cannot drift: the invite, the
/// expiry and the QR encoding are the same mint, and only the fragment differs. `fragment`
/// is appended after the query (tailcat puts `#tunnel=…&port=…` there; fragments never
/// reach a server).
async fn pairing_qr_svg(state: &AppState, settings: &Settings, fragment: Option<&str>) -> Option<String> {
    fresh_pairing_qr(state, settings, fragment).await.map(|(_url, svg)| svg)
}

/// The invite URL the QR encodes, and the SVG. Split out so a test can assert the URL itself
/// (the base, the invite query, and whether a fragment is present) instead of decoding pixels.
async fn fresh_pairing_qr(state: &AppState, settings: &Settings, fragment: Option<&str>) -> Option<(String, String)> {
    let token = Uuid::new_v4().simple().to_string() + &Uuid::new_v4().simple().to_string();
    let compact = Uuid::new_v4().simple().to_string().to_uppercase();
    let code = format!("{}-{}", &compact[0..4], &compact[4..8]);
    let ttl = settings.pairing_ttl_minutes * 60;
    let expires_at = now_secs() + ttl;
    {
        let mut pairings = state.pairings.write().await;
        let now = now_secs();
        pairings.retain(|_, invite| invite.expires_at >= now);
        pairings.insert(token.clone(), PairingInvite { expires_at, sessions_create: false, code: compact[0..8].to_string(), operation: None });
    }
    let mut url = format!("{}/pair?invite={}", pairing_base(state).await, token);
    if let Some(fragment) = fragment {
        url.push_str(fragment);
    }
    let svg = QrCode::new(url.as_bytes()).ok()?.render::<svg::Color>().min_dimensions(220, 220).build();
    Some((url, svg))
}

async fn get_settings(State(state): State<AppState>) -> Json<Value> {
    let settings = state.settings.read().await.clone();
    let tailcat_status = state.tailcat.read().await.status(settings.tailcat_enabled);
    let ssh_status = state.ssh.read().await.status(settings.ssh_enabled);
    let tls_port_now = state.tls_port.load(std::sync::atomic::Ordering::Relaxed);
    let tls_error = state.tls_error.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    let portal_status = state.portal.read().await.status(settings.portal_enabled, &settings.relay_url, &settings.portal_name);
    // The tunnel QR must be openable by a phone camera: it encodes the pairing URL
    // (with the tunnel fragment when the tunnel runs), not the raw tc… address. A QR
    // holding the bare address shows up in a browser as an opaque token string.
    let tailcat_qr_svg = if !tailcat_status.address.is_empty() {
        let fragment = tailcat_status
            .running
            .then(|| format!("#tunnel={}&port={}", tailcat_status.address, tailcat_status.port));
        pairing_qr_svg(&state, &settings, fragment.as_deref()).await
    } else {
        None
    };
    // The portal URL already is a real HTTPS page. The QR carries a fresh pairing invite on
    // that same base (no fragment: the portal URL needs no tunnel coordinates), so a phone
    // camera opens the app and lands configured.
    let portal_qr_svg = if !settings.portal_url.is_empty() {
        pairing_qr_svg(&state, &settings, None).await
    } else {
        None
    };
    Json(serde_json::json!({
        "settings": settings,
        "effective": {
            "publicUrl": public_url(&state).await,
            "publicUrlFromEnv": state.env_public_url.is_some(),
        },
        "limits": { "maxUploadMb": config::MAX_UPLOAD_MB_LIMIT },
        "tailcatStatus": {
            "enabled": tailcat_status.enabled,
            "running": tailcat_status.running,
            "address": tailcat_status.address,
            "port": tailcat_status.port,
            "error": tailcat_status.error,
        },
        "tailcatQrSvg": tailcat_qr_svg,
        "portalQrSvg": portal_qr_svg,
        // Same reason as tailcatStatus/sshStatus: a page opened late has no `portal.update`
        // frame to wait for. The URL is only carried while the tunnel is actually serving.
        // A listener that is missing must say why: the HTTPS port is the SSH -R target and the
        // PWA path, and the supervisor throws stderr away.
        "tlsStatus": {
            "listening": tls_port_now != 0,
            "port": if tls_port_now != 0 { tls_port_now } else { tls_port(&state).await },
            "error": tls_error,
        },
        "portalStatus": {
            "enabled": portal_status.enabled,
            "running": portal_status.running,
            "url": if portal_status.running { portal_status.url.clone() } else { String::new() },
            "relayUrl": portal_status.relay_url,
            "name": portal_status.name,
            "error": portal_status.error,
        },
        // Like tailcatStatus: a settings page opened after the tunnel started has no live
        // `ssh.update` frame to wait for, so the live status travels with the read too.
        "sshStatus": {
            "enabled": ssh_status.enabled,
            "running": ssh_status.running,
            "host": ssh_status.host,
            "error": ssh_status.error,
        },
        "intercomGateway": intercom_federation::gateway_status(&settings, state.sessions.read().await.contains_key(settings.intercom_gateway_session.trim())),
        "about": {
            "version": VERSION,
            "adminUrl": format!("http://{}", local_addr()),
            "deviceUrl": remote_bind_addr(&state).await,
            "dataDir": state.data_dir.to_string_lossy(),
            "tempDir": state.temp_root.to_string_lossy(),
        }
    }))
}

/// Apply a JSON patch to the current settings, field by field.
///
/// Unknown keys are rejected rather than ignored: silently dropping a misspelled field is
/// how a user ends up believing they changed something they did not.
fn merge_settings(mut current: Settings, patch: &Value) -> Result<Settings, String> {
    let Some(object) = patch.as_object() else {
        return Err("Settings must be a JSON object.".into());
    };
    for (key, value) in object {
        match key.as_str() {
            "publicUrl" => current.public_url = string_field(key, value)?,
            "pairingTtlMinutes" => current.pairing_ttl_minutes = u64_field(key, value)?,
            "maxUploadMb" => current.max_upload_mb = u64_field(key, value)?,
            "allowedUploadTypes" => {
                let list = value.as_array().ok_or_else(|| format!("{key} must be a list."))?;
                current.allowed_upload_types = list
                    .iter()
                    .map(|entry| entry.as_str().map(str::to_string).ok_or_else(|| format!("{key} must contain strings.")))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            "bridgeEnabled" => current.bridge_enabled = bool_field(key, value)?,
            "tailcatEnabled" => current.tailcat_enabled = bool_field(key, value)?,
            // Accepted for round-tripping, but the daemon overwrites it from the live
            // tunnel; see the assignment below.
            "tailcatAddress" => current.tailcat_address = string_field(key, value)?,
            "tailcatPort" => {
                let port = u64_field(key, value)?;
                current.tailcat_port = u16::try_from(port).map_err(|_| format!("{key} must be at most 65535."))?;
            }
            "portalEnabled" => current.portal_enabled = bool_field(key, value)?,
            "sshEnabled" => current.ssh_enabled = bool_field(key, value)?,
            "sshHost" => current.ssh_host = string_field(key, value)?,
            "sshUser" => current.ssh_user = string_field(key, value)?,
            "sshPort" => {
                let port = u64_field(key, value)?;
                current.ssh_port = u16::try_from(port).map_err(|_| format!("{key} must be at most 65535."))?;
            }
            "sshKeyPath" => current.ssh_key_path = string_field(key, value)?,
            "sshRemoteBind" => current.ssh_remote_bind = string_field(key, value)?,
            "relayUrl" => current.relay_url = string_field(key, value)?,
            "portalName" => current.portal_name = string_field(key, value)?,
            // Accepted for round-tripping, but the daemon overwrites it from the live tunnel.
            "portalUrl" => current.portal_url = string_field(key, value)?,
            "allowedOrigins" => {
                let list = value.as_array().ok_or_else(|| format!("{key} must be a list."))?;
                current.allowed_origins = list
                    .iter()
                    .map(|entry| entry.as_str().map(str::to_string).ok_or_else(|| format!("{key} must contain strings.")))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            "deviceBind" => current.device_bind = string_field(key, value)?,
            "pairingHttps" => current.pairing_https = bool_field(key, value)?,
            "tlsSelfSigned" => current.tls_self_signed = bool_field(key, value)?,
            "federationEnabled" => current.federation_enabled = bool_field(key, value)?,
            "federationDefaultLevel" => current.federation_default_level = string_field(key, value)?,
            "allowHeadlessSessions" => current.allow_headless_sessions = bool_field(key, value)?,
            "dialogTimeoutSeconds" => current.dialog_timeout_seconds = u64_field(key, value)?,
            "maxManagedSessions" => {
                let value = u64_field(key, value)?;
                current.max_managed_sessions = usize::try_from(value).map_err(|_| format!("{key} is too large."))?;
            }
            "sessionRoots" => current.session_roots = normalize_session_roots(value)?,
            "intercomOperators" => {
                let list = value.as_array().ok_or_else(|| format!("{key} must be a list."))?;
                current.intercom_operators = list
                    .iter()
                    .map(|entry| entry.as_str().map(str::to_string).ok_or_else(|| format!("{key} must contain strings.")))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            "intercomOperator" => current.intercom_operator = string_field(key, value)?,
            "voiceHome" => current.voice_home = string_field(key, value)?,
            "voiceHelperIdleSeconds" => current.voice_helper_idle_seconds = u64_field(key, value)?,
            "intercomFederatedSession" => current.intercom_federated_session = string_field(key, value)?,
            "intercomGateways" => {
                let list = value.as_array().ok_or_else(|| format!("{key} must be a list."))?;
                current.intercom_gateways = list
                    .iter()
                    .map(|entry| entry.as_str().map(str::to_string).ok_or_else(|| format!("{key} must contain strings.")))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            "intercomGatewaySession" => current.intercom_gateway_session = string_field(key, value)?,
            "intercomGatewayMode" => current.intercom_gateway_mode = string_field(key, value)?,
            "intercomGatewayOperator" => current.intercom_gateway_operator = string_field(key, value)?,
            "intercomGatewayPeers" => {
                let list = value.as_array().ok_or_else(|| format!("{key} must be a list."))?;
                current.intercom_gateway_peers = list
                    .iter()
                    .map(|entry| entry.as_str().map(str::to_string).ok_or_else(|| format!("{key} must contain strings.")))
                    .collect::<Result<Vec<_>, _>>()?;
            }
            other => return Err(format!("Unknown setting: {other}")),
        }
    }
    Ok(current)
}

fn string_field(key: &str, value: &Value) -> Result<String, String> {
    value.as_str().map(str::to_string).ok_or_else(|| format!("{key} must be a string."))
}

fn bool_field(key: &str, value: &Value) -> Result<bool, String> {
    value.as_bool().ok_or_else(|| format!("{key} must be true or false."))
}

fn u64_field(key: &str, value: &Value) -> Result<u64, String> {
    value.as_u64().ok_or_else(|| format!("{key} must be a non-negative whole number."))
}

async fn put_settings(
    State(state): State<AppState>,
    Json(next): Json<Value>,
) -> ApiResult<Json<Value>> {
    // Merge onto the current settings instead of deserializing a fresh `Settings`.
    //
    // `Settings` derives `Default`, so a body carrying only the field the client wants to
    // change would silently reset every omitted field — the upload limit back to 25, the
    // bridge back on, the invitation lifetime back to 5 minutes. Applying the patch to the
    // current value makes an omitted field mean "leave it alone", which is what a caller
    // sending a partial body expects.
    let current = state.settings.read().await.clone();
    let merged = merge_settings(current, &next).map_err(|message| (StatusCode::BAD_REQUEST, message))?;
    let valid = merged.validate().map_err(|message| (StatusCode::BAD_REQUEST, message))?;
    let old_settings = state.settings.read().await.clone();
    // Capture the bind address before the change so we can warn if the device
    // surface would need to listen on a different address (restart required).
    let old_bind = remote_bind_addr(&state).await;
    let bridge_stays_on = valid.bridge_enabled;
    let tailcat_stays_on = valid.tailcat_enabled;
    let old_tailcat_on = old_settings.tailcat_enabled;
    let tailcat_changed = tailcat_stays_on && (old_settings.tailcat_port != valid.tailcat_port || !old_tailcat_on);
    let portal_stays_on = valid.portal_enabled;
    let old_portal_on = old_settings.portal_enabled;
    let portal_changed = portal_stays_on
        && (old_settings.relay_url != valid.relay_url
            || old_settings.portal_name != valid.portal_name
            || !old_portal_on);
    let ssh_stays_on = valid.ssh_enabled;
    let old_ssh_on = old_settings.ssh_enabled;
    let ssh_config_changed = old_settings.ssh_host != valid.ssh_host
        || old_settings.ssh_user != valid.ssh_user
        || old_settings.ssh_port != valid.ssh_port
        || old_settings.ssh_key_path != valid.ssh_key_path
        || old_settings.ssh_remote_bind != valid.ssh_remote_bind;
    let ssh_changed = ssh_stays_on && (ssh_config_changed || !old_ssh_on);
    let mut settings = state.settings.write().await;
    *settings = valid.clone();
    // `tailcat_address` is discovered by the daemon when the tunnel starts, not chosen by
    // the user. The settings page round-trips the whole struct, so a stale page would send
    // an empty address back and erase it — which silently disables the tunnel fallback and
    // leaves a phone offline the moment it leaves the LAN. Keep the daemon's value unless
    // the user actually turned the tunnel off.
    if tailcat_stays_on && old_settings.tailcat_address != valid.tailcat_address {
        settings.tailcat_address = old_settings.tailcat_address.clone();
    }
    // Same rule for the portal: `portal_url` is the URL the relay reported, and when the portal
    // set the Public address too, a stale page echoing an older value must not wipe it.
    if portal_stays_on {
        if old_settings.portal_url != valid.portal_url {
            settings.portal_url = old_settings.portal_url.clone();
        }
        if !old_settings.portal_url.is_empty()
            && old_settings.public_url == old_settings.portal_url
            && settings.public_url != old_settings.public_url
        {
            settings.public_url = old_settings.public_url.clone();
        }
    }
    drop(settings);
    let new_bind = remote_bind_addr(&state).await;
    if old_bind != new_bind {
        tracing::warn!(
            old_bind,
            new_bind,
            "the device-surface bind address changed; restart the daemon for the new address to take effect"
        );
    }
    if !bridge_stays_on {
        // Turning it back on later must not revive links issued before.
        state.bridge.lock().await.revoke_all();
    }
    if tailcat_stays_on {
        if old_tailcat_on && old_settings.tailcat_port != valid.tailcat_port {
            // Changing the exposed port while enabled: restart the tunnel.
            stop_tailcat(&state).await;
        }
        if tailcat_changed {
            let tailcat_state = state.clone();
            tokio::spawn(async move { let _ = start_tailcat_if_enabled(&tailcat_state).await; });
        }
    } else if !tailcat_stays_on && old_tailcat_on {
        // Turning tailcat off: stop the tunnel.
        stop_tailcat(&state).await;
    }
    if portal_stays_on {
        if old_portal_on && (old_settings.relay_url != valid.relay_url || old_settings.portal_name != valid.portal_name) {
            // Changing relay or name while enabled: restart the tunnel.
            stop_portal(&state).await;
        }
        if portal_changed {
            let portal_state = state.clone();
            tokio::spawn(async move { let _ = start_portal_if_enabled(&portal_state).await; });
        }
    } else if old_portal_on {
        // Turning the portal off: stop the child and forget what it discovered.
        stop_portal_and_clear(&state).await;
    }
    if ssh_stays_on {
        if old_ssh_on && ssh_config_changed {
            // Changing host, user, port, key or remote bind while enabled: restart the tunnel.
            stop_ssh(&state).await;
        }
        if ssh_changed {
            let ssh_state = state.clone();
            tokio::spawn(async move { let _ = start_ssh_if_enabled(&ssh_state).await; });
        }
    } else if old_ssh_on {
        stop_ssh(&state).await;
    }
    persist(&state).await;
    if old_settings.voice_helper_idle_seconds != valid.voice_helper_idle_seconds {
        state.voice.lock().await.reschedule_idle(&state, valid.voice_helper_idle_seconds).await;
    }
    {
        let message = serde_json::json!({ "type": "settings", "dialogTimeoutSeconds": valid.dialog_timeout_seconds });
        let features = state.bridge_features.read().await.clone();
        let sessions = state.sessions.read().await;
        for (id, session) in sessions.iter() {
            if bridge_supports(features.get(id), "settings") {
                if let Some(tx) = &session.command_tx { let _ = tx.send(message.clone()); }
            }
        }
    }
    broadcast(&state, serde_json::json!({ "type": "settings.update" }));
    if old_settings.intercom_operator != valid.intercom_operator
        || old_settings.intercom_operators != valid.intercom_operators
    {
        broadcast(&state, serde_json::json!({ "type": "intercom.update" }));
    }
    Ok(get_settings(State(state)).await)
}

async fn cache_session_usage(state: &AppState, session_id: &str) {
    // Serialize cache updates/writes, but never hold the sessions lock during disk I/O.
    let mut store = state.usage.lock().await;
    let snapshot = state.sessions.read().await.get(session_id).map(|s| s.snapshot.clone());
    if let Some(snapshot) = snapshot && store.capture(session_id, &snapshot) {
        if let Err(error) = config::save_json(&state.data_dir, "usage.json", &*store).await {
            tracing::warn!("could not save usage snapshots: {error}");
        }
        // Publish the daemon-owned counters, not just the extension's raw totals.
        broadcast(state, serde_json::json!({ "type": "usage.snapshot", "session": store.snapshot(session_id) }));
    }
}

async fn list_sessions(State(state): State<AppState>) -> Json<SessionsResponse> {
    let sessions = state.sessions.read().await.values().map(|s| s.snapshot.clone()).collect();
    Json(SessionsResponse { sessions, usage_snapshots: state.usage.lock().await.snapshots(false) })
}

async fn list_sessions_remote(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<Json<SessionsResponse>> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    let grants = state.session_device_grants.read().await.clone();
    let sessions = {
        let active = state.sessions.read().await;
        active.iter()
            .filter(|(id, session)| {
                session.snapshot.get("remoteEnabled").and_then(Value::as_bool) == Some(true)
                    && grant_allows(grants.get(*id), &device_id)
            })
            .map(|(_, session)| session.snapshot.clone())
            .collect()
    };
    let mut usage_snapshots = state.usage.lock().await.snapshots(true);
    // Re-check current sharing flags and the session ACL even if an update has not reached the cache yet.
    let current = state.sessions.read().await;
    usage_snapshots.retain(|snapshot| {
        grant_allows(grants.get(&snapshot.id), &device_id)
            && current.get(&snapshot.id).is_none_or(|live| live.snapshot["remoteEnabled"] == true)
    });
    Ok(Json(SessionsResponse { sessions, usage_snapshots }))
}

async fn delete_session_local(State(state): State<AppState>, Path(session_id): Path<String>) -> ApiResult<StatusCode> {
    delete_session(&state, &session_id, false).await
}

async fn delete_session_remote(State(state): State<AppState>, Path(session_id): Path<String>, headers: HeaderMap) -> ApiResult<StatusCode> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    delete_session(&state, &session_id, true).await
}

/// Remove only the daemon's record. Pi session history and project files are untouched.
async fn delete_session(state: &AppState, session_id: &str, remote: bool) -> ApiResult<StatusCode> {
    check_session_id(session_id)?;
    let mut sessions = state.sessions.write().await;
    let session = sessions.get(session_id).ok_or((StatusCode::NOT_FOUND, "Session not found.".into()))?;
    if remote && session.snapshot.get("remoteEnabled").and_then(Value::as_bool) != Some(true) {
        return Err((StatusCode::FORBIDDEN, "Remote control is disabled for this session.".into()));
    }
    let status = session.snapshot.get("status").and_then(Value::as_str);
    if session.command_tx.is_some() || !session_status_is_detached(status) {
        return Err((StatusCode::CONFLICT, "Only disconnected sessions can be archived; active and idle sessions cannot be removed.".into()));
    }
    let remote_enabled = session.snapshot.get("remoteEnabled").and_then(Value::as_bool) == Some(true);
    sessions.remove(session_id);
    state.reconnect_epochs.lock().await.remove(session_id);
    state.activity.write().await.remove(session_id);
    state.bridge.lock().await.revoke_session(session_id);
    // Keep the lock through publication so a concurrent registration cannot be followed
    // by a stale removal event. No filesystem operation is performed by archiving.
    broadcast(state, serde_json::json!({ "type": "session.removed", "sessionId": session_id, "remoteEnabled": remote_enabled }));
    Ok(StatusCode::NO_CONTENT)
}

async fn require_interactive_session(state: &AppState, id: &str) -> ApiResult<()> {
    if state.sessions.read().await.get(id).is_some_and(|s| s.snapshot.get("readOnly").and_then(Value::as_bool) == Some(true)) {
        return Err((StatusCode::FORBIDDEN, "Automation sessions are read-only; only question answers are supported.".into()));
    }
    Ok(())
}

async fn auto_archive(state: &AppState) {
    let cutoff = now_secs().saturating_sub(7 * 24 * 60 * 60);
    let mut sessions = state.sessions.write().await;
    let ids: Vec<String> = sessions.iter().filter(|(_,s)| s.command_tx.is_none()
        && session_status_is_detached(s.snapshot.get("status").and_then(Value::as_str))
        && s.snapshot.get("disconnectedAt").and_then(Value::as_u64).is_some_and(|at| at < cutoff))
        .map(|(id,_)| id.clone()).collect();
    for id in ids {
        let session = sessions.remove(&id).unwrap();
        state.reconnect_epochs.lock().await.remove(&id);
        state.activity.write().await.remove(&id);
        state.bridge.lock().await.revoke_session(&id);
        broadcast(state, serde_json::json!({"type":"session.removed","sessionId":id,"remoteEnabled":session.snapshot.get("remoteEnabled").and_then(Value::as_bool)==Some(true)}));
    }
}

async fn list_devices(State(state): State<AppState>) -> Json<DevicesResponse> {
    let connections = state.device_connections.read().await;
    let mut devices: Vec<DeviceView> = state
        .devices
        .read()
        .await
        .values()
        .map(|device| {
            let open = connections.get(&device.id).copied().unwrap_or(0);
            DeviceView {
                id: device.id.clone(),
                name: device.name.clone(),
                paired_at: device.paired_at,
                last_seen: device.last_seen,
                user_agent: device.user_agent.clone(),
                connected: open > 0,
                connections: open,
                sessions_create: device.sessions_create,
            }
        })
        .collect();
    devices.sort_by(|a, b| b.connected.cmp(&a.connected).then(b.last_seen.cmp(&a.last_seen)));
    Json(DevicesResponse { devices })
}

fn is_system_root(path: &FsPath) -> bool {
    #[cfg(unix)]
    { path.components().count() <= 2 }
    #[cfg(not(unix))]
    { path.parent().is_none() || path.components().count() <= 2 }
}

/// Validate and canonicalize the session roots setting.
fn normalize_session_roots(value: &Value) -> Result<Vec<String>, String> {
    let list = value.as_array().ok_or_else(|| "sessionRoots must be a list.".to_string())?;
    if list.len() > 64 {
        return Err("sessionRoots may list at most 64 directories.".into());
    }
    let mut roots: Vec<String> = Vec::new();
    for entry in list {
        let raw = entry.as_str().ok_or_else(|| "sessionRoots must contain paths as strings.".to_string())?.trim();
        if raw.is_empty() {
            return Err("sessionRoots cannot contain an empty path.".into());
        }
        let path = FsPath::new(raw);
        if !path.is_absolute() {
            return Err(format!("Session roots must be absolute paths: {raw}"));
        }
        let canonical = std::fs::canonicalize(path).map_err(|_| format!("Session root does not exist: {raw}"))?;
        if !canonical.is_dir() {
            return Err(format!("Session root is not a directory: {raw}"));
        }
        if is_system_root(&canonical) {
            return Err(format!("A system root cannot be a session root: {raw}"));
        }
        let text = canonical.to_string_lossy().to_string();
        if !roots.contains(&text) {
            roots.push(text);
        }
    }
    Ok(roots)
}

/// Canonicalize a requested working directory and check it sits under one of the
/// configured session roots (component-wise containment; symlinks are resolved first).
fn session_cwd_allowed(settings: &Settings, raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("Working directory is required.".into());
    }
    let path = FsPath::new(raw);
    if !path.is_absolute() {
        return Err("Working directory must be an absolute path.".into());
    }
    let canonical = std::fs::canonicalize(path).map_err(|_| "The working directory does not exist.".to_string())?;
    if !canonical.is_dir() {
        return Err("The working directory is not a directory.".into());
    }
    if is_system_root(&canonical) {
        return Err("The working directory is a system root and cannot host a session.".into());
    }
    if settings.session_roots.is_empty() {
        return Err("No session roots are configured. Add allowed directories in Settings.".into());
    }
    let allowed = settings.session_roots.iter().any(|root| {
        std::fs::canonicalize(root).map(|root| canonical.starts_with(&root)).unwrap_or(false)
    });
    if !allowed {
        return Err("The working directory is outside the configured session roots.".into());
    }
    Ok(canonical)
}

async fn update_device_capability(
    State(state): State<AppState>,
    Path(device_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let Some(object) = body.as_object() else {
        return Err((StatusCode::BAD_REQUEST, "Body must be a JSON object.".into()));
    };
    let Some(value) = object.get("sessionsCreate") else {
        return Err((StatusCode::BAD_REQUEST, "sessionsCreate is required.".into()));
    };
    let flag = bool_field("sessionsCreate", value).map_err(|message| (StatusCode::BAD_REQUEST, message))?;
    {
        let mut devices = state.devices.write().await;
        let Some(device) = devices.get_mut(&device_id) else {
            return Err((StatusCode::NOT_FOUND, "Device not found.".into()));
        };
        device.sessions_create = flag;
    }
    persist(&state).await;
    broadcast(&state, serde_json::json!({ "type": "devices.update" }));
    // The console broadcast is filtered out for device sockets (it has no sessionId), so
    // wake the affected device directly to re-read /api/context and its capabilities.
    let _ = state.device_messages.send((device_id.clone(), serde_json::json!({ "type": "resync" })));
    Ok(Json(serde_json::json!({ "deviceId": device_id, "sessionsCreate": flag })))
}

async fn device_management_allowed(state: &AppState, device_id: &str, session_id: Option<&str>) -> Result<(), Response> {
    let allowed = state.devices.read().await.get(device_id).is_some_and(|device| device.sessions_create);
    if !allowed {
        let mut body = json!({
            "outcome": "device_not_allowed",
            "code": "sessions_create_required",
            "message": "This device is not allowed to create, resume or terminate sessions. Enable \"Puede abrir/reanudar sesiones\" for this device in the devices panel on the computer, and turn on \"allowHeadlessSessions\" (Permitir sesiones headless) in Settings → Sessions."
        });
        if let Some(id) = session_id { body["sessionId"] = json!(id); }
        return Err(json_reply(StatusCode::FORBIDDEN, body));
    }
    if !state.settings.read().await.allow_headless_sessions {
        let mut body = json!({
            "outcome": "headless_disabled",
            "message": "Headless sessions are disabled. Turn on allowHeadlessSessions in Settings to manage sessions from a device."
        });
        if let Some(id) = session_id { body["sessionId"] = json!(id); }
        return Err(json_reply(StatusCode::FORBIDDEN, body));
    }
    Ok(())
}

#[derive(Deserialize)]
struct CreateSessionRequest {
    cwd: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    prompt: Option<String>,
}

async fn create_session_local(State(state): State<AppState>, body: axum::body::Bytes) -> Response {
    create_session(state, &body).await
}

async fn create_session_remote(State(state): State<AppState>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    let device_id = match bearer_token(&headers) {
        Ok(token) => match authorize_device(&state, token).await {
            Ok(id) => id,
            Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
        },
        Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
    };
    if let Err(response) = device_management_allowed(&state, &device_id, None).await {
        return response;
    }
    create_session(state, &body).await
}

async fn create_session(state: AppState, body: &[u8]) -> Response {
    let request: CreateSessionRequest = match serde_json::from_slice(body) {
        Ok(request) => request,
        Err(error) => return json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": format!("Invalid JSON body: {error}") })),
    };
    let name = match request.name.as_deref().map(str::trim) {
        Some("") | None => None,
        Some(name) => {
            if name.chars().count() > 120 || name.chars().any(char::is_control) {
                return json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": "Session name must be at most 120 characters without control characters." }));
            }
            Some(name.to_string())
        }
    };
    let model = match request.model.as_deref().map(str::trim) {
        Some("") | None => None,
        Some(model) => {
            if model.len() > 160 || !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/' | '@')) {
                return json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": "Invalid model pattern." }));
            }
            Some(model.to_string())
        }
    };
    if request.prompt.as_ref().is_some_and(|prompt| prompt.len() > 100_000) {
        return json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": "Prompt is too large." }));
    }
    let settings = state.settings.read().await.clone();
    let cwd = match session_cwd_allowed(&settings, &request.cwd) {
        Ok(cwd) => cwd,
        Err(message) => return json_reply(StatusCode::FORBIDDEN, json!({ "outcome": "cwd_not_allowed", "message": message })),
    };
    if state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).count() >= settings.max_managed_sessions {
        return json_reply(StatusCode::CONFLICT, json!({
            "outcome": "managed_limit", "code": "managed_limit", "limit": settings.max_managed_sessions,
            "message": format!("The managed session limit ({}) is reached.", settings.max_managed_sessions)
        }));
    }
    let session_id = Uuid::new_v4().to_string();
    let record = managed_sessions::ManagedRecord {
        session_id: session_id.clone(),
        session_file: String::new(),
        cwd: cwd.to_string_lossy().to_string(),
        name: name.clone(),
        started_at: now_secs(),
        pid: 0,
        create: true,
        model: model.clone(),
    };
    let spec = managed_sessions::SpawnSpec {
        program: managed_sessions::session_program(),
        daemon_url: format!("ws://{}", local_addr()),
        dialog_timeout_seconds: settings.dialog_timeout_seconds,
    };
    let on_exit = managed_exit_callback(&state);
    let spawned = match managed_sessions::spawn(&state.managed_sessions, record, Some(on_exit), &spec, settings.max_managed_sessions) {
        Ok(spawned) => spawned,
        Err(error) => {
            let (code, outcome) = match &error {
                managed_sessions::SpawnError::AlreadyManaged => (StatusCode::CONFLICT, "already_managed"),
                managed_sessions::SpawnError::Locked => (StatusCode::CONFLICT, "session_locked"),
                managed_sessions::SpawnError::LimitReached(_) => (StatusCode::CONFLICT, "managed_limit"),
                managed_sessions::SpawnError::Spawn(_) => (StatusCode::BAD_GATEWAY, "spawn_failed"),
            };
            let mut payload = json!({ "outcome": outcome, "message": error.message() });
            if let managed_sessions::SpawnError::LimitReached(limit) = &error {
                payload["code"] = json!("managed_limit");
                payload["limit"] = json!(limit);
            }
            return json_reply(code, payload);
        }
    };
    if let Some(prompt) = request.prompt.filter(|prompt| !prompt.trim().is_empty()) {
        let line = json!({ "id": "initial-prompt", "type": "prompt", "message": prompt }).to_string();
        if let Err(message) = managed_sessions::send_rpc_line(&state.managed_sessions, &session_id, &line).await {
            let _ = stop_session_process(&state, &session_id, spawned.pid).await;
            return json_reply(StatusCode::BAD_GATEWAY, json!({
                "sessionId": session_id, "outcome": "prompt_failed", "message": message
            }));
        }
    }
    tracing::info!(session_id = %session_id, pid = spawned.pid, cwd = %cwd.display(), "created managed headless session");
    json_reply(StatusCode::CREATED, json!({
        "sessionId": session_id, "outcome": "created", "pid": spawned.pid, "cwd": cwd.to_string_lossy()
    }))
}

#[derive(Deserialize, Default)]
struct PairingStartRequest {
    #[serde(default, rename = "sessionsCreate")]
    sessions_create: bool,
}

async fn start_pairing(
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> ApiResult<Json<PairingResponse>> {
    let request: PairingStartRequest = if body.is_empty() {
        PairingStartRequest::default()
    } else {
        serde_json::from_slice(&body).map_err(|error| (StatusCode::BAD_REQUEST, format!("Invalid pairing request: {error}")))?
    };
    let token = Uuid::new_v4().simple().to_string() + &Uuid::new_v4().simple().to_string();
    let compact = Uuid::new_v4().simple().to_string().to_uppercase();
    let code = format!("{}-{}", &compact[0..4], &compact[4..8]);
    let ttl = state.settings.read().await.pairing_ttl_minutes * 60;
    let expires_at = now_secs() + ttl;
    // When the tailcat tunnel is running, the QR also carries the tunnel address and
    // device port in the URL fragment (feature tailcat-client T3, spec S3): a phone
    // scanning it lands on the daemon-served client already configured for tunnel
    // mode. The fragment is never sent to the server, so neither value can reach
    // daemon logs; the invite stays the only query parameter. The invite token itself
    // remains the sole credential in the URL, exactly as without the tunnel.
    let tunnel = {
        let settings = state.settings.read().await;
        let status = state.tailcat.read().await.status(settings.tailcat_enabled);
        let running = status.running && !settings.tailcat_address.is_empty();
        let port = tailcat_port(&state).await;
        running.then(|| (settings.tailcat_address.clone(), port))
    };
    let mut url = format!("{}/pair?invite={}", pairing_base(&state).await, token);
    if let Some((addr, port)) = &tunnel {
        url.push_str(&format!("#tunnel={addr}&port={port}"));
    }

    {
        let mut pairings = state.pairings.write().await;
        let now = now_secs();
        pairings.retain(|_, invite| invite.expires_at >= now);
        pairings.insert(token, PairingInvite { expires_at, sessions_create: request.sessions_create, code: compact[0..8].to_string(), operation: None });
    }

    let qr_svg = QrCode::new(url.as_bytes())
        .map_err(internal_error)?
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .build();

    Ok(Json(PairingResponse {
        code,
        url,
        qr_svg,
        expires_at,
        tunnel_addr: tunnel.as_ref().map(|(addr, _)| addr.clone()).unwrap_or_default(),
        tunnel_port: tunnel.as_ref().map(|(_, port)| *port).unwrap_or(0),
        sessions_create: request.sessions_create,
    }))
}

/// Uppercase alphanumerics of a typed code (`ab12-cd34`, `AB12 CD34` → `AB12CD34`).
fn normalize_code(code: &str) -> String {
    code.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect()
}

/// Take the invitation a claim refers to. Typed codes are short, so wrong ones are counted:
/// after CODE_FAILURE_LIMIT misses in the window every open invitation is withdrawn and code
/// claims are refused until the window passes.
async fn take_invite(state: &AppState, claim: &PairClaim) -> ApiResult<PairingInvite> {
    match (claim.invite.as_deref(), claim.code.as_deref()) {
        (Some(invite), None) => state
            .pairings
            .write()
            .await
            .remove(invite)
            .ok_or((StatusCode::UNAUTHORIZED, "Pairing invitation is invalid or already used.".into())),
        (None, Some(code)) => {
            let now = now_secs();
            let mut failures = state.code_failures.lock().await;
            failures.retain(|at| now.saturating_sub(*at) < CODE_FAILURE_WINDOW_SECS);
            if failures.len() >= CODE_FAILURE_LIMIT {
                return Err((StatusCode::TOO_MANY_REQUESTS, "Too many wrong codes. Create a new invitation on the computer later.".into()));
            }
            let code = normalize_code(code);
            let mut pairings = state.pairings.write().await;
            // `operation.is_none()` is a pairing invite. Without it a code the console minted
            // to authorize a federation write pairs a device and hands back a device token --
            // the weaker credential swapped for the stronger one.
            let token = pairings
                .iter()
                .find(|(_, invite)| invite.operation.is_none() && code.len() == 8 && invite.code == code)
                .map(|(token, _)| token.clone());
            if let Some(invite) = token.and_then(|token| pairings.remove(&token)) {
                return Ok(invite);
            }
            failures.push(now);
            if failures.len() >= CODE_FAILURE_LIMIT {
                pairings.retain(|_, invite| invite.operation.is_some());
                tracing::warn!("too many wrong pairing codes; withdrew the open pairing invitations");
            }
            Err((StatusCode::UNAUTHORIZED, "That code is not valid or has already been used.".into()))
        }
        _ => Err((StatusCode::BAD_REQUEST, "Send either an invitation or a pairing code.".into())),
    }
}

async fn claim_pairing(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(claim): Json<PairClaim>,
) -> ApiResult<Json<PairClaimResponse>> {
    let name = claim.device_name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err((StatusCode::BAD_REQUEST, "Device name must be 1-80 characters.".into()));
    }

    let invite = take_invite(&state, &claim).await?;
    if invite.expires_at < now_secs() {
        return Err((StatusCode::UNAUTHORIZED, "Pairing invitation expired.".into()));
    }

    let user_agent: String = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .chars()
        .take(160)
        .collect();
    let device_id = Uuid::new_v4().to_string();
    let token = Uuid::new_v4().simple().to_string() + &Uuid::new_v4().simple().to_string();
    let timestamp = now_secs();
    state.devices.write().await.insert(
        device_id.clone(),
        StoredDevice {
            id: device_id.clone(),
            name: name.to_string(),
            token_hash: hash_token(&token),
            paired_at: timestamp,
            last_seen: timestamp,
            user_agent,
            sessions_create: invite.sessions_create,
        },
    );
    persist(&state).await;
    broadcast(&state, serde_json::json!({ "type": "devices.update" }));
    // Hand the tunnel coordinates to the newly paired device: the pairing exchange is
    // the one moment the client is guaranteed to be talking to the daemon, so it is
    // where the fallback path must be delivered (the QR fragment is not always used).
    let settings = state.settings.read().await;
    let status = state.tailcat.read().await.status(settings.tailcat_enabled);
    let tunnel_addr = (status.running && !settings.tailcat_address.is_empty())
        .then(|| settings.tailcat_address.clone());
    let tunnel_port = if tunnel_addr.is_some() { Some(tailcat_port(&state).await) } else { None };
    drop(settings);
    Ok(Json(PairClaimResponse { device_id, token, tunnel_addr, tunnel_port }))
}

async fn revoke_device(
    State(state): State<AppState>,
    Path(device_id): Path<String>,
) -> StatusCode {
    if state.devices.write().await.remove(&device_id).is_none() {
        return StatusCode::NOT_FOUND;
    }
    {
        let mut grants = state.session_device_grants.write().await;
        for grant in grants.values_mut() {
            grant.device_ids.retain(|id| id != &device_id);
        }
    }
    state.bridge.lock().await.revoke_device(&device_id);
    persist(&state).await;
    let _ = state.kick_tx.send(Kick { device_id, code: CLOSE_REVOKED, reason: "revoked" });
    broadcast(&state, serde_json::json!({ "type": "devices.update" }));
    StatusCode::NO_CONTENT
}

/// End the device's live connections without forgetting it. The device keeps its
/// credential and can reconnect when its user chooses to.
async fn disconnect_device(
    State(state): State<AppState>,
    Path(device_id): Path<String>,
) -> StatusCode {
    if !state.devices.read().await.contains_key(&device_id) {
        return StatusCode::NOT_FOUND;
    }
    let _ = state.kick_tx.send(Kick { device_id, code: CLOSE_DISCONNECTED, reason: "disconnected" });
    StatusCode::NO_CONTENT
}

async fn list_files(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Json<FilesResponse> {
    Json(FilesResponse { files: session_files(&state, &session_id).await })
}

/// Query for the paginated activity feed. Absent fields keep the old behaviour.
///
/// `before` and `since` are rejected together: they point in opposite directions and the
/// response carries a single `hasMore`, which cannot mean both. Preferring one silently
/// would leave the client believing it asked for the other.
///
/// `before_offset` is a cursor in the transcript itself, counted in bytes, and it is a new
/// parameter beside `before` rather than a repurposing of it: `before` still means "older than
/// this `seq`". Two cursors that can disagree is the bug this whole change exists to avoid, so a
/// request that carries both is refused and told which one is redundant.
///
/// `bounds` is checked only once the caller is known to be allowed to ask: after the session
/// exists on the console route, and after the device is authorized on the remote one. A
/// contradictory query must not answer for a session that does not exist (that would send the
/// caller to fix a request that cannot succeed), and it must not tell an unauthenticated
/// caller which rules the route enforces.
#[derive(Deserialize, Default)]
struct ActivityQuery {
    since: Option<u64>,
    before: Option<u64>,
    before_offset: Option<u64>,
    limit: Option<usize>,
}

impl ActivityQuery {
    fn bounds(&self) -> ApiResult<(Option<u64>, Option<u64>, Option<u64>, Option<usize>)> {
        if self.since.is_some() && self.before.is_some() {
            return Err((
                StatusCode::BAD_REQUEST,
                "Use either `since` or `before`, not both: they page in opposite directions.".into(),
            ));
        }
        // A caller who sends both cursors mistook one for the other, so it needs to be told which
        // one its change meant. "These conflict" would leave it guessing.
        if self.before.is_some() && self.before_offset.is_some() {
            return Err((
                StatusCode::BAD_REQUEST,
                "before and before_offset are two cursors for the same question; \
                 drop before_offset to walk by seq, or before to walk by file offset."
                    .into(),
            ));
        }
        if self.since.is_some() && self.before_offset.is_some() {
            return Err((
                StatusCode::BAD_REQUEST,
                "since and before_offset point in opposite directions; \
                 drop before_offset to walk forward by seq, or since to page the archive by file offset."
                    .into(),
            ));
        }
        Ok((self.since, self.before, self.before_offset, self.limit))
    }
}

async fn session_activity(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Query(query): Query<ActivityQuery>,
) -> ApiResult<Json<Value>> {
    // Existence first: a 400 here would promise a retry that cannot work.
    if !state.sessions.read().await.contains_key(&session_id) {
        return Err((StatusCode::NOT_FOUND, "Session not found.".into()));
    }
    let (since, before, before_offset, limit) = query.bounds()?;
    refill_activity_from_transcript(&state, &session_id).await;
    Ok(Json(activity_page(&state, &session_id, since, before, before_offset, limit).await))
}

const TRANSCRIPT_TAIL_RECORDS: usize = 100;
const MAX_TRANSCRIPT_LINE_BYTES: u64 = 1024 * 1024;

/// Encode an absolute cwd like the Pi agent's session-directory naming convention.
fn encoded_session_cwd(cwd: &str) -> String {
    format!("--{}--", cwd.trim_matches('/').replace('/', "-"))
}

/// Where a page read from the transcript begins and ends, and what it holds.
///
/// `page_offset` is the byte where the page **begins** and `read_to` is the byte it was read up to
/// (`None` meaning the end of the file). Both are needed to tell the two answers apart: a walk that
/// arrives at byte 0 of the file has nothing older, while a walk that is asked for byte 0 has nothing
/// older *that can be answered* -- the same bytes, but only the first is a fact about the archive.
struct TranscriptPage {
    records: Vec<Value>,
    page_offset: u64,
    read_to: Option<u64>,
}

/// Reads the last `want` records, at or before `end`.
///
/// `end` is a byte offset, not a line number, and that choice is what makes paging possible: counting
/// lines requires reading everything before the one you want, while an offset is a seek. `None` means
/// "from the end", which is the refill.
///
/// The page begins where its first record's byte offset is, which is exact: the loop walks absolute
/// positions, and a line begins one byte after the newline that ends the line before it. Records that
/// do not parse are dropped, so the cursor never points at a record nobody can read -- which would
/// otherwise answer the same unreadable page forever.
async fn read_transcript_page(path: &FsPath, end: Option<u64>, want: usize) -> TranscriptPage {
    // A failed read is not "nothing more": it is a read that failed, and the caller decides. It must
    // never look like a page with `has_more: true`, because that combination is reserved for a real
    // fault and a client that receives it re-asks the same byte forever.
    let fallback = TranscriptPage { records: Vec::new(), page_offset: 0, read_to: end };
    let Ok(mut file) = fs::File::open(path).await else { return fallback };
    let Ok(length) = file.metadata().await.map(|metadata| metadata.len()) else { return fallback };
    // Clamped to the length: the archive only grows, so a cursor past the end would read nothing
    // anyway, and one measured against a longer file must not be trusted past what exists.
    let stop = end.unwrap_or(length).min(length);
    let mut position = stop;
    let mut pending = Vec::new();
    let mut oversized = false;
    let mut lines: Vec<(u64, Vec<u8>)> = Vec::with_capacity(want);
    while position > 0 && lines.len() < want {
        let start = position.saturating_sub(8192);
        let amount = (position - start) as usize;
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() { return fallback }
        let mut chunk = vec![0; amount];
        if file.read_exact(&mut chunk).await.is_err() { return fallback }
        position = start;
        for index in (0..chunk.len()).rev() {
            let at = start + index as u64;
            if chunk[index] == b'\n' {
                if !pending.is_empty() {
                    lines.push((at + 1, pending.iter().rev().copied().collect()));
                    pending.clear();
                    if lines.len() == want { break; }
                }
            } else {
                pending.push(chunk[index]);
                // A line past the cap is dropped, not fatal. One oversized line -- a 1.1 MB tool
                // result is ordinary in a working session -- used to abort the page, and the abort
                // returned the cursor it was given: the client asked the same byte forever while the
                // response said `hasMore: true`. Dropping it costs one record; keeping the abort cost
                // every record before it.
                if pending.len() as u64 > MAX_TRANSCRIPT_LINE_BYTES {
                    oversized = true;
                    pending.clear();
                }
            }
        }
    }
    // The first line of the file has no newline before it, so it is flushed once the walk reaches 0.
    // `lines` is in reverse file order, so its last element is where this page begins.
    let page_offset = if position == 0 && !pending.is_empty() && lines.len() < want {
        lines.push((0, pending.iter().rev().copied().collect()));
        0
    } else {
        lines.last().map(|(offset, _)| *offset).unwrap_or(stop)
    };
    let mut parsed = lines
        .into_iter()
        .filter_map(|(_, line)| serde_json::from_slice::<Value>(&line).ok())
        .collect::<Vec<_>>();
    parsed.reverse();
    // A page that dropped lines says so: the caller can then report "this page skipped an unreadable
    // record" instead of presenting a short page as a complete one.
    if oversized {
        eprintln!(
            "gentle-companion-server: transcript page at {} skipped at least one line over the {} byte cap",
            page_offset, MAX_TRANSCRIPT_LINE_BYTES
        );
    }
    TranscriptPage { records: parsed, page_offset, read_to: end }
}

/// The newest transcript Pi wrote for this session, or `None` when there is none to read.
///
/// Both the refill and the file-backed page ask here rather than looking on their own: two lookups
/// could pick two files, and then the frontier would describe one archive while the pages came from
/// another.
async fn transcript_path(state: &AppState, session_id: &str) -> Option<PathBuf> {
    let cwd = {
        let sessions = state.sessions.read().await;
        let snapshot = sessions.get(session_id).map(|session| session.snapshot.clone());
        snapshot.as_ref().and_then(|snapshot| snapshot.get("cwd")).and_then(Value::as_str).map(str::to_string)
    }?;
    transcript_path_for_cwd(state, session_id, &cwd).await
}

async fn transcript_path_for_cwd(state: &AppState, session_id: &str, cwd: &str) -> Option<PathBuf> {
    let directory = state.sessions_home.join("sessions").join(encoded_session_cwd(cwd));
    let Ok(mut entries) = fs::read_dir(directory).await else { return None };
    let mut newest = None;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("jsonl")
            || path.file_stem().and_then(|stem| stem.to_str()).is_none_or(|stem| !stem.ends_with(&format!("_{session_id}"))) { continue; }
        let modified = entry.metadata().await.ok().and_then(|metadata| metadata.modified().ok());
        if newest.as_ref().is_none_or(|(time, _): &(Option<SystemTime>, PathBuf)| modified > *time) {
            newest = Some((modified, path));
        }
    }
    newest.map(|(_, path)| path)
}

/// **Whether a re-read window may replace what the store already holds.**
///
/// The store grows from two sources and they are not in step: bridge deltas land in memory first, and the transcript
/// is appended by the agent. **So a store can hold entries the file does not have yet, and a wholesale replace in
/// that window deletes messages that had already been shown** — they come back once written, but the feed the human
/// was reading lost its tail. A wall is visible; that looks like the browser failing.
///
/// **Identity decides, not size:** the window may replace the store only when its last derived entry is the entry
/// the store has as its newest. A count would answer a different question and would be wrong the moment one
/// transcript record derives several activity entries.
fn window_covers_store(window_last: Option<&Value>, stored_newest: Option<&Value>) -> bool {
    // **Compared without the store's own stamps.** `record` writes `seq` and, when the entry has none, `at` — so a
    // freshly derived entry and the entry the store kept are never literally equal. Comparing the stamps would mean
    // this test could only ever answer «no», which is the same as having no comparison at all.
    let comparable = |entry: &Value| {
        let mut copy = entry.clone();
        if let Some(object) = copy.as_object_mut() {
            // Both stamps: `seq` always, and `at` when the entry arrived without one. **Leaving either in makes this
            // comparison answer «no» for exactly the sessions whose transcript omits a timestamp — the ones with the
            // wall.** What is compared is the content of the newest entry, which is the identity that matters.
            object.remove("seq");
            object.remove("at");
        }
        copy
    };
    match (window_last, stored_newest) {
        (Some(window_last), Some(stored_newest)) => comparable(window_last) == comparable(stored_newest),
        // An empty store has nothing to lose, and a store with entries against an empty window has a file that was
        // not flushed at all: keep what is in memory and try again on a later request.
        (_, None) => true,
        (None, Some(_)) => false,
    }
}

async fn refill_activity_from_transcript(state: &AppState, session_id: &str) {
    // Serialize the one-time read through completion so concurrent GETs cannot race and
    // return an empty page while the first request is still loading the transcript.
    //
    // The mark is set only once the read produced entries. Marking it first means a first
    // request that arrives before the session is registered -- the exact moment after a
    // restart, which is when this matters -- burns the one attempt for the whole process, and
    // every later request finds a session that is never refilled. It was caught by asking a
    // session whose transcript has 73 messages and getting an empty page.
    let mut attempted = state.activity_refill_attempted.lock().await;
    // **`has_entries`, not `has_log`.** A slot exists as soon as anything touches the session, and a
    // session that has been open since before this process started has one with nothing in it -- so
    // asking «is there a log?» skipped the refill for exactly the sessions that needed it, and the
    // feed answered empty with the transcript on disk. See `ActivityStore::has_entries`.
    // **The question is «does this store have a frontier?», not «does it have entries?».** A session that grew with
    // bridge deltas has entries and no frontier, and this guard used to send it home -- which is the wall the tail
    // page then reports as «nothing older». The same wrong question had already been fixed twice in this function;
    // this is the third form of it.
    {
        let store = state.activity.read().await;
        if store.archive_offset(session_id).is_some() || (store.has_entries(session_id) && attempted.contains(session_id)) {
            return;
        }
    }
    let Some(path) = transcript_path(state, session_id).await else { return };
    // The window has to be able to cover what the store already holds, or the comparison below can only ever say no.
    // **Read from the store rather than assuming a constant**: the size that covers today's entries is a fact about
    // this session, not a number this file gets to choose.
    let stored = state.activity.read().await.seq(session_id).min(usize::MAX as u64) as usize;
    let want = TRANSCRIPT_TAIL_RECORDS.saturating_add(stored).max(TRANSCRIPT_TAIL_RECORDS);
    let page = read_transcript_page(&path, None, want).await;
    let messages = page.records.iter().flat_map(activity::transcript_entries).collect::<Vec<_>>();
    let mut store = state.activity.write().await;
    // **`has_entries`, the same word as the guard above, and for the same reason.** This was the second
    // `has_log` in the same function: the guard was fixed and the body was not, so a session that
    // re-registered after a `/companion` reload created an empty slot here, `!has_log` was false, and
    // the refill never ran -- while `attempted` was marked anyway, pinning the empty slot for the life
    // of the process. Measured on the HP: one good answer after the deploy, then empty again after the
    // page was reopened.
    //
    // `has_entries` answers both questions this condition needs: someone wrote while we were reading
    // (true -> do not overwrite), or the slot exists and holds nothing (false -> fill it). It is better
    // than a separate race check because it needs no state of its own.
    // **Two paths, one question.** An empty store is filled; a store with entries and no frontier is REPLACED only
    // when the window covers it, because the entries it holds may not be on disk yet.
    // **Nothing to install, nothing to decide**: a read that produced no entries leaves the frontier unset rather
    // than claiming offset 0, because 0 reads as «the whole file is in memory» and would hide an archive behind a
    // cache that holds none of it.
    if page.records.is_empty() {
        return;
    }
    let covered = window_covers_store(messages.last(), store.newest(session_id).as_ref());
    let replace = !store.has_entries(session_id) || covered;
    if replace {
        // The frontier is written with the entries, in one call: the two must never disagree about which read
        // produced the window.
        store.replace_window(session_id, messages, page.page_offset);
    }
    drop(store);
    if !replace {
        // **Not a failure, and not an attempt spent.** The store holds entries the transcript has not been flushed
        // with yet; replacing now would delete messages the human has already seen. The next request tries again,
        // and once the flush lands the window covers the store and this succeeds exactly once.
        return;
    }
    // Marked here, not before the read: an attempt that produced nothing must not consume the
    // one chance this process gets.
    attempted.insert(session_id.to_string());
}

async fn archive_offset(state: &AppState, session_id: &str) -> Option<u64> {
    state.activity.read().await.archive_offset(session_id)
}

/// One page of the activity feed, from the side that owns the answer.
///
/// The frontier (`ActivityLog::archive_offset`) is the byte offset where the in-memory window begins,
/// and it is what says which side answers. Without it nothing is known about the archive, which is
/// exactly the previous behaviour: the store answers and nothing claims more.
///
///   no cursor            the store, as before: the refill's tail, the page the client opens with
///   `before=<seq>`       the store, unless it would take the store's whole window and that window
///                        starts at the frontier: then the answer is the page before it, from the file
///   `before_offset=<byte>` the file, whether or not the store holds anything at all
///
/// The second case needs both signals to be safe. Walking the archive means repeating the store's
/// whole window is possible; refusing it means a cursor the store cannot satisfy costs the client the
/// walk. A cursor *below* the frontier can never be a continuation -- the walk's next cursor is always
/// exactly the frontier -- so it is taken as a misapplied one and answered from the frontier, losing
/// no history. A cursor *above* the frontier with a short answer hands back the cursor to resume from,
/// so a short-but-not-full page needs no guessing.
///
/// Reading old history never grows the store. It is a cache of the tail, and copying the archive into
/// it would let `MAX_MESSAGES` evict exactly the entries the reader is looking at: the memory problem
/// this change was asked not to create, caused by its own fix.
///
/// The end of the file is not a failure: `want` records asked for with 12 remaining answers 12 records
/// and `hasMore: false`. An empty page that claims `hasMore: true` is reserved for a real fault, and
/// answering it here would be the easiest way to produce one by accident.
async fn activity_page(
    state: &AppState,
    session_id: &str,
    since: Option<u64>,
    before: Option<u64>,
    before_offset: Option<u64>,
    limit: Option<usize>,
) -> Value {
    // Forward paging is the store's question only: entries newer than `since` are, by definition,
    // what arrived since this process started, and the archive holds no forward pages.
    if since.is_some() {
        return state.activity.read().await.page(session_id, since, None, limit);
    }
    let frontier = archive_offset(state, session_id).await;
    if let Some(offset) = before_offset {
        // The caller brought its own cursor, so it is walking the archive whether or not this process
        // remembers one. Nothing about the store can make that request unanswerable.
        return archive_page(state, session_id, offset, limit.unwrap_or(TRANSCRIPT_TAIL_RECORDS).max(1)).await;
    }
    let Some(frontier) = frontier else {
        return state.activity.read().await.page(session_id, None, before, limit);
    };
    if frontier == 0 {
        // The refill read the whole file, so there is no archive behind this window: the store is the
        // whole history and answers every question about it.
        return with_cursor(state.activity.read().await.page(session_id, None, before, limit), 0);
    }
    let Some(size) = limit else {
        return with_cursor(state.activity.read().await.page(session_id, None, before, None), frontier);
    };
    let want = size.max(1);
    let stored = state.activity.read().await.page(session_id, None, before, Some(want));
    let stored_len = stored["messages"].as_array().map(Vec::len).unwrap_or(0);
    if stored_len == want {
        // A page the store can answer in full. Its cursor is the frontier, where the archive begins.
        //
        // **Known gap, sized rather than promised:** this jumps from the store to the file, and the
        // entries the store holds *beyond* this page are not emitted by either source. Measured on a
        // 7,374-record transcript: 48 feed entries -- 0.52% -- in a 528-second join between the opening
        // page and the first archive page. It is not a duplicated record at the seam; it is a stretch
        // nobody answers.
        //
        // Closing it means answering from the store until it is exhausted and carrying two cursors --
        // `seq` for the store, byte for the file. That was tried and reverted: it made three tests
        // describe a contract they did not describe before, and two cursors in one walk is a larger
        // change than the 0.52% warrants. The scar is written here so the next reader does not mistake
        // it for a duplicate.
        return with_cursor(stored, frontier);
    }
    // The store could not answer a full page, and it is a window over an archive that has more: this
    // is the request that used to stop at the ceiling. It is either a legacy walk whose cursor reached
    // the start of the window (`before`), or the tail itself being shorter than the page.
    archive_page(state, session_id, frontier, want).await
}

/// Add the two fields the client reads to keep its walk contiguous, without touching the rest of the
/// `first_seq` is present on a store page and absent on an archive page.
///
/// The archive has no `seq` to report: `seq` is stamped by `ActivityLog::record` as an entry enters
/// memory, and a transcript record carries `type, id, parentId, timestamp, message` and nothing else.
///
/// The first version inserted `first_seq: 0` for archive pages. Zero is a plausible number, and the
/// continuity check this field exists for would have compared against it and passed on data it could
/// not check -- worse than having no check. **A field that cannot be filled with the truth is absent,
/// not zero:** the same rule as `tunnel_route` and `federationEnabled`.
///
/// Continuity across the frontier is carried by `next_before_offset`, which is exact by construction:
/// the byte where this page begins, in a file that does not rewrite lines.
fn with_cursor(mut page: Value, offset: u64) -> Value {
    let first_seq = page["messages"]
        .as_array()
        .and_then(|messages| messages.first())
        .and_then(|first| first["seq"].as_u64());
    if let Some(object) = page.as_object_mut() {
        object.insert("next_before_offset".into(), json!(offset));
        match first_seq {
            Some(seq) => {
                object.insert("first_seq".into(), json!(seq));
            }
            None => {
                object.remove("first_seq");
            }
        }
    }
    page
}

/// One page read from the transcript file, shaped like the store's page.
///
/// The offset a page returns is the file's, never the `seq` of its first entry. `seq` is the store's
/// bookkeeping and `ActivityLog::merge_delta` renumbers it, so a cursor spelled as a `seq` moves under
/// the reader and the next page silently repeats or skips an entry. The offset describes a file Pi
/// only appends to, and an append does not move what came before it.
///
/// The read takes longer than one from memory, and a reader who scrolls back down has work in flight
/// that is no longer wanted. Cancellation saves the **next** request, not this one: once a request has
/// reached the daemon it reads its page, by design, because abandoning a read halfway would answer
/// with a page nobody can place. So do not measure this read and conclude cancellation does not work:
/// what it stops is the page after it being launched at all.
async fn archive_page(state: &AppState, session_id: &str, cursor: u64, want: usize) -> Value {
    let seq = state.activity.read().await.seq(session_id);
    let Some(path) = transcript_path(state, session_id).await else {
        // No archive to read: the session may exist and simply have no transcript. An empty page that
        // claims more exists would be the silent-lie pattern, so this one claims nothing.
        // No `first_seq`, for the same reason as every other archive page: there is no entry and
        // therefore no seq. The first version kept a 0 here -- the error path, where nobody looks and
        // where a field with two meanings survives longest.
        return json!({ "seq": seq, "messages": [], "hasMore": false, "oldestSeq": 0, "next_before_offset": 0 });
    };
    let page = read_transcript_page(&path, Some(cursor), want).await;
    // Two signals, because one of them lies. An offset above 0 means the file has something before
    // this page, even when the store holds nothing. An offset of 0 means the walk reached the start of
    // the file; a page that begins at 0 while more was asked for has nothing further to answer.
    // Reporting either as "more exists" would promise a page that cannot be produced, and
    // `{messages: [], hasMore: true}` is the shape the client treats as a fault.
    // `has_more` is decided by the offset alone, and it took a 7,253-entry transcript to notice why.
    //
    // The second signal used to be `page_offset < read_to`, to catch a walk that asked for bytes past
    // the start of the file. But when the cursor falls on a line boundary -- which is every time, since
    // it comes from a previous page's first line -- the byte before the cursor is a newline, the line
    // starting at the cursor is the first one read, and `page_offset == read_to`. Strict `<` then says
    // "nothing before this", and a page 6 MB from the beginning declares itself the end.
    //
    // A page that starts at byte 0 is the end; any other page has a beginning before it. `read_to` is
    // not needed for that, and using it made the common case look like the rare one.
    let has_more = page.page_offset > 0;
    let messages = page.records.iter().flat_map(activity::transcript_entries).collect::<Vec<_>>();
    // `first_seq` is the `seq` of this page's first entry, and the archive does not carry one: `seq`
    // is stamped by the store as an entry enters memory, so a record read from the transcript has no
    // such value to report.
    //
    // **`first_seq` is absent here, not zero.** Zero is a plausible number, and a client comparing
    // against it would pass a continuity check on data nobody can check -- worse than having no check.
    // It was 0 in the first version; this route and `with_cursor` now say the same thing.
    json!({
        "seq": seq,
        "messages": messages,
        "hasMore": has_more,
        "oldestSeq": 0,
        "next_before_offset": page.page_offset,
    })
}


async fn session_activity_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Query(query): Query<ActivityQuery>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    // Authorization first: the query's own rules must not reach an unauthorized caller.
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    let (since, before, before_offset, limit) = query.bounds()?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    refill_activity_from_transcript(&state, &session_id).await;
    Ok(Json(activity_page(&state, &session_id, since, before, before_offset, limit).await))
}

async fn list_files_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<FilesResponse>> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    Ok(Json(FilesResponse { files: session_files(&state, &session_id).await }))
}

async fn upload_file(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    multipart: Multipart,
) -> ApiResult<Json<TempFile>> {
    let source = if query.get("source").is_some_and(|source| source == "agent") { "agent" } else { "user" };
    store_upload(&state, &session_id, multipart, source).await.map(Json)
}

async fn upload_file_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    multipart: Multipart,
) -> ApiResult<Json<TempFile>> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    store_upload(&state, &session_id, multipart, "user").await.map(Json)
}

/// Session ids come from URL paths and become directory names: allow only a safe alphabet.
fn valid_session_id(session_id: &str) -> bool {
    (1..=64).contains(&session_id.len())
        && session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn check_session_id(session_id: &str) -> ApiResult<()> {
    if valid_session_id(session_id) { Ok(()) } else { Err((StatusCode::BAD_REQUEST, "Invalid session id.".into())) }
}

/// Last path component of a client file name, without separators or control characters.
fn safe_file_name(original: &str) -> String {
    let last = original.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = last.chars().filter(|c| !c.is_control()).take(120).collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() { "upload.bin".to_string() } else { trimmed.to_string() }
}

/// MIME type an upload is judged by: guessed from the file name, falling back to the
/// declared Content-Type. With an allowlist, both the guess and any specific declared type
/// must be allowed, so a renamed file cannot slip through on either side.
fn upload_mime(settings: &Settings, name: &str, declared: Option<&str>) -> ApiResult<String> {
    let guessed = mime_guess::from_path(name).first().map(|mime| mime.essence_str().to_string());
    let declared = declared
        .map(|value| value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty() && value != "application/octet-stream");
    let mime = guessed.clone().or(declared.clone()).unwrap_or_else(|| "application/octet-stream".into());
    let allowed = settings.allows_upload_type(&mime)
        && declared.as_deref().is_none_or(|value| settings.allows_upload_type(value));
    if !allowed {
        return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, format!("Files of type {mime} are not allowed here.")));
    }
    Ok(mime)
}

async fn store_upload(state: &AppState, session_id: &str, mut multipart: Multipart, source: &str) -> ApiResult<TempFile> {
    require_interactive_session(state, session_id).await?;
    check_session_id(session_id)?;
    if !state.sessions.read().await.contains_key(session_id) {
        return Err((StatusCode::NOT_FOUND, "Session not found.".into()));
    }

    let settings = state.settings.read().await.clone();
    let max_bytes = (settings.max_upload_mb as usize) * 1024 * 1024;
    while let Some(mut field) = multipart.next_field().await.map_err(bad_upload)? {
        if field.name() != Some("file") {
            continue;
        }

        let safe_name = safe_file_name(field.file_name().unwrap_or("upload.bin"));
        let mime = upload_mime(&settings, &safe_name, field.content_type())?;

        let session_dir = state.temp_root.join(session_id);
        fs::create_dir_all(&session_dir).await.map_err(internal_error)?;
        set_private_dir_permissions(&session_dir).await;

        let id = Uuid::new_v4().to_string();
        let disk_path = session_dir.join(format!("{}-{}", id, safe_name));
        let mut output = fs::File::create(&disk_path).await.map_err(internal_error)?;
        let mut size: usize = 0;

        let written: ApiResult<()> = async {
            while let Some(chunk) = field.chunk().await.map_err(bad_upload)? {
                size += chunk.len();
                if size > max_bytes {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        format!("File is larger than the {} MiB limit.", max_bytes / 1024 / 1024),
                    ));
                }
                output.write_all(&chunk).await.map_err(internal_error)?;
            }
            output.flush().await.map_err(internal_error)
        }
        .await;
        drop(output);
        if let Err(error) = written {
            let _ = fs::remove_file(&disk_path).await;
            return Err(error);
        }

        let file = TempFile {
            source: source.to_string(),
            id,
            name: safe_name,
            path: disk_path.to_string_lossy().to_string(),
            size: size as u64,
            mime,
            created_at: now_secs(),
            origin: None,
        };
        state.files.write().await.entry(session_id.to_string()).or_default().push(file.clone());
        notify_session_files(state, session_id).await;
        return Ok(file);
    }

    Err((StatusCode::BAD_REQUEST, "Expected multipart field named file.".into()))
}

/// Multipart stream errors: the body limit surfaces here as well.
fn bad_upload(error: axum::extract::multipart::MultipartError) -> ApiError {
    let status = error.status();
    if status == StatusCode::PAYLOAD_TOO_LARGE {
        return (status, "File is larger than the upload limit.".into());
    }
    (status, error.body_text())
}

async fn download_file_local(
    State(state): State<AppState>,
    Path((session_id, file_id)): Path<(String, String)>,
) -> ApiResult<Response> {
    download_temp_file(&state, &session_id, &file_id).await
}

async fn download_file_remote(
    State(state): State<AppState>,
    Path((session_id, file_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    download_temp_file(&state, &session_id, &file_id).await
}

async fn download_temp_file(state: &AppState, session_id: &str, file_id: &str) -> ApiResult<Response> {
    check_session_id(session_id)?;
    let file = state.files.read().await.get(session_id)
        .and_then(|files| files.iter().find(|file| file.id == file_id)).cloned()
        .ok_or((StatusCode::NOT_FOUND, "Temporary file not found.".into()))?;
    // Canonicalize both sides to reject symlinks escaping the session sandbox.
    let root = fs::canonicalize(state.temp_root.join(session_id)).await
        .map_err(|_| (StatusCode::NOT_FOUND, "Temporary file not found.".into()))?;
    let path = fs::canonicalize(&file.path).await
        .map_err(|_| (StatusCode::NOT_FOUND, "Temporary file not found.".into()))?;
    if !path.starts_with(&root) {
        return Err((StatusCode::FORBIDDEN, "Refusing to download outside the session sandbox.".into()));
    }
    let bytes = fs::read(path).await.map_err(internal_error)?;
    let name = safe_file_name(&file.name);
    let encoded: String = name.bytes().map(|byte| format!("%{byte:02X}")).collect();
    let disposition = format!("attachment; filename=\"download\"; filename*=UTF-8''{encoded}");
    Ok(([
        (header::CONTENT_TYPE, "application/octet-stream".to_string()),
        (header::CONTENT_DISPOSITION, disposition),
        (header::CACHE_CONTROL, "no-store".to_string()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
    ], bytes).into_response())
}

async fn delete_file_local(
    State(state): State<AppState>,
    Path((session_id, file_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    delete_temp_file(&state, &session_id, &file_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_file_remote(
    State(state): State<AppState>,
    Path((session_id, file_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<StatusCode> {
    let device_id = authorize_device(&state, bearer_token(&headers)?).await?;
    require_remote_session_for_device(&state, &device_id, &session_id).await?;
    delete_temp_file(&state, &session_id, &file_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_temp_file(state: &AppState, session_id: &str, file_id: &str) -> ApiResult<()> {
    check_session_id(session_id)?;
    require_interactive_session(state, session_id).await?;
    {
        // Keep the exact metadata registered until disk deletion succeeds. An
        // I/O error must leave a repeatable delete, not an orphaned disk file.
        let mut files = state.files.write().await;
        let session_files = files.get_mut(session_id)
            .ok_or((StatusCode::NOT_FOUND, "Temporary file not found.".into()))?;
        let index = session_files.iter().position(|f| f.id == file_id)
            .ok_or((StatusCode::NOT_FOUND, "Temporary file not found.".into()))?;
        let path = PathBuf::from(&session_files[index].path);
        if !path.starts_with(state.temp_root.join(session_id)) {
            return Err((StatusCode::FORBIDDEN, "Refusing to delete outside the session sandbox.".into()));
        }
        match fs::remove_file(&path).await {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(internal_error(error)),
        }
        session_files.remove(index);
    }

    notify_session_files(state, session_id).await;
    Ok(())
}

async fn session_files(state: &AppState, session_id: &str) -> Vec<TempFile> {
    state.files.read().await.get(session_id).cloned().unwrap_or_default()
}

async fn notify_session_files(state: &AppState, session_id: &str) {
    let files = session_files(state, session_id).await;
    if let Some(session) = state.sessions.read().await.get(session_id) {
        if let Some(command_tx) = &session.command_tx {
            let _ = command_tx.send(serde_json::json!({ "type": "temp.files", "files": files }));
        }
    }
    broadcast(state, serde_json::json!({
        "type": "files.update",
        "sessionId": session_id,
        "files": files
    }));
}

async fn browser_ws(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| browser_socket(socket, state, None))
}

async fn browser_ws_remote(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let token = websocket_token(&headers)?;
    let device_id = authorize_device(&state, token).await?;
    Ok(ws
        .protocols(["pi-companion"])
        .on_upgrade(move |socket| browser_socket(socket, state, Some(device_id))))
}

/// Whether a broadcast event may be shown to a paired device.
async fn visible_to_device(state: &AppState, value: &Value, device_id: Option<&str>) -> bool {
    // Tunnel status is connection state, not session content: a paired phone needs
    // it for its live indicator, and it carries no session data.
    if matches!(
        value.get("type").and_then(Value::as_str),
        Some("tailcat.update" | "rooms.update" | "intercom.update")
    ) {
        return true;
    }
    let session_id = value
        .get("sessionId")
        .and_then(Value::as_str)
        .or_else(|| value.get("session").and_then(|s| s.get("id")).and_then(Value::as_str));
    let Some(session_id) = session_id else { return false };
    if let Some(device_id) = device_id {
        if !device_may_see_session(state, device_id, session_id).await { return false; }
    }
    if value.get("type").and_then(Value::as_str) == Some("session.removed") {
        return value.get("remoteEnabled").and_then(Value::as_bool) == Some(true);
    }
    // Let devices learn that a session stopped being shared, so they can hide it.
    if value.get("type").and_then(Value::as_str) == Some("session.update")
        && value.get("patch").and_then(|p| p.get("remoteEnabled")).is_some()
    {
        return true;
    }
    state
        .sessions
        .read()
        .await
        .get(session_id)
        .and_then(|s| s.snapshot.get("remoteEnabled"))
        .and_then(Value::as_bool)
        == Some(true)
}

async fn set_device_connection(state: &AppState, device_id: &str, delta: isize) {
    {
        let mut connections = state.device_connections.write().await;
        let entry = connections.entry(device_id.to_string()).or_insert(0);
        *entry = (*entry as isize + delta).max(0) as usize;
        if *entry == 0 {
            connections.remove(device_id);
        }
    }
    if delta < 0 {
        if let Some(device) = state.devices.write().await.get_mut(device_id) {
            device.last_seen = now_secs();
        }
        persist(state).await;
    }
    broadcast(state, serde_json::json!({ "type": "devices.update" }));
}

async fn browser_socket(socket: WebSocket, state: AppState, device_id: Option<String>) {
    let (mut sender, mut receiver) = socket.split();
    let mut events = state.browser_tx.subscribe();
    let mut kicks = state.kick_tx.subscribe();
    let mut shutdown = state.shutdown_tx.subscribe();
    let (close_tx, mut close_rx) = mpsc::unbounded_channel::<(u16, &'static str)>();
    let (receipt_tx, mut receipt_rx) = mpsc::channel::<Value>(BROWSER_RECEIPT_CAPACITY);
    if let Some(id) = &device_id {
        set_device_connection(&state, id, 1).await;
    }

    let writer_state = state.clone();
    let remote = device_id.is_some();
    let writer_device = device_id.clone();
    let mut targeted = state.device_messages.subscribe();
    let mut send_task = tokio::spawn(async move {
        // Subscribe before prompting the client to refresh: registrations during its
        // initial HTTP fetch must not disappear between the fetch and socket upgrade.
        if sender.send(Message::Text(serde_json::json!({ "type": "resync" }).to_string().into())).await.is_err() { return; }
        let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    // Browsers automatically pong at the protocol level. The text frame
                    // also lets the UI detect a silent/half-open socket in JavaScript.
                    if sender.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
                    if sender.send(Message::Text(serde_json::json!({ "type": "ping" }).to_string().into())).await.is_err() { break; }
                }
                close = close_rx.recv() => {
                    if let Some((code, reason)) = close {
                        let frame = CloseFrame { code, reason: reason.into() };
                        let _ = sender.send(Message::Close(Some(frame))).await;
                    }
                    break;
                }
                receipt = receipt_rx.recv() => {
                    let Some(receipt) = receipt else { break };
                    if sender.send(Message::Text(receipt.to_string().into())).await.is_err() { break; }
                }
                targeted_message = targeted.recv(), if remote => match targeted_message {
                    Ok((target, value)) if Some(&target) == writer_device.as_ref() => {
                        if sender.send(Message::Text(value.to_string().into())).await.is_err() { break; }
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let resync = serde_json::json!({ "type": "resync" }).to_string();
                        if sender.send(Message::Text(resync.into())).await.is_err() { break; }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
                event = events.recv() => match event {
                    Ok(value) => {
                        if remote && !visible_to_device(&writer_state, &value, writer_device.as_deref()).await { continue; }
                        if sender.send(Message::Text(value.to_string().into())).await.is_err() { break; }
                    }
                    // A slow tab missed some events; tell it to re-fetch state so nothing it
                    // missed (a question, a status change) waits for the next reconnect.
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let resync = serde_json::json!({ "type": "resync" }).to_string();
                        if sender.send(Message::Text(resync.into())).await.is_err() { break; }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    });

    let mut kicked = false;
    let mut last_received = tokio::time::Instant::now();
    let mut liveness = tokio::time::interval(Duration::from_secs(15));
    loop {
        tokio::select! {
            _ = shutdown.recv() => {
                let _ = close_tx.send((1012, "Daemon restarting"));
                kicked = true;
                break;
            }
            _ = &mut send_task => break,
            _ = liveness.tick() => {
                if last_received.elapsed() >= Duration::from_secs(45) { break; }
            }
            message = receiver.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    last_received = tokio::time::Instant::now();
                    // A watch is not a session command: it carries no `sessionId` and never reaches a
                    // command channel. Intercepted here, before the envelope parse that would drop it.
                    if !handle_feed_watch(&state, &text).await {
                        if let Some(receipt) = forward_browser_command(&state, &text, device_id.as_deref()).await {
                            // Do not turn one slow tab into an unbounded queue or
                            // silently drop a receipt on an otherwise live socket.
                            if receipt_tx.try_send(receipt).is_err() { break; }
                        }
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => { last_received = tokio::time::Instant::now(); }
            },
            kick = kicks.recv(), if remote => match kick {
                Ok(kick) if Some(&kick.device_id) == device_id.as_ref() => {
                    let _ = close_tx.send((kick.code, kick.reason));
                    kicked = true;
                    break;
                }
                Err(broadcast::error::RecvError::Closed) => break,
                _ => continue,
            },
        }
    }

    if kicked {
        let _ = tokio::time::timeout(Duration::from_secs(1), &mut send_task).await;
    }
    send_task.abort();
    if let Some(id) = &device_id {
        set_device_connection(&state, id, -1).await;
    }
}

/// **Handle `federated.watch` / `federated.unwatch`. Returns whether the message was one of ours.**
///
/// A watch is a subscription to a peer's feed: this daemon polls that peer and pushes what it finds
/// down the socket the browser already listens on. **The browser does not learn a second pattern** --
/// a federated panel then behaves like a native one, which is what was asked for.
///
/// **The watch does not validate the level locally.** This daemon's registry says what *we* allow that
/// peer to do to *us* -- the opposite direction. The peer decides, and it says so with the `404` the
/// watcher turns into a `revoked`. Checking here would refuse reads the peer would have allowed, the
/// same theatre as enforcing a level on `--allow`.
async fn handle_feed_watch(state: &AppState, text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return false };
    let kind = value.get("type").and_then(serde_json::Value::as_str).unwrap_or_default();
    let (Some(peer), Some(session)) = (
        value.get("peer").and_then(serde_json::Value::as_str),
        value.get("session").and_then(serde_json::Value::as_str),
    ) else {
        return kind == "federated.watch" || kind == "federated.unwatch";
    };
    let since = value.get("since").and_then(serde_json::Value::as_u64);

    match kind {
        "federated.watch" => {
            if !is_fingerprint(peer) || !valid_session_id(session) { return true; }
            let key = (peer.to_string(), session.to_string());
            let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let mut watchers = state.watchers.lock().await;
            // One watcher per (peer, session): a second panel on the same feed must not double the
            // calls to the peer. The existing one is cancelled and replaced, so the newest `since`
            // wins.
            if let Some(previous) = watchers.insert(key, cancel.clone()) {
                previous.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            drop(watchers);
            let state = state.clone();
            let peer = peer.to_string();
            let session = session.to_string();
            tokio::spawn(async move { federated_watch_loop(state, peer, session, since, cancel).await });
            true
        }
        "federated.unwatch" => {
            let key = (peer.to_string(), session.to_string());
            if let Some(cancel) = state.watchers.lock().await.remove(&key) {
                cancel.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            true
        }
        _ => false,
    }
}

/// **Poll one peer's feed and push what is new, until the peer says stop or stops answering.**
///
/// The interval adapts to what the poll itself costs, because a fixed one has to know the worst case
/// before it is written -- and the worst case is the tunnel, which cannot be measured from here.
/// Measured on LAN: 3-6 ms of round trip, 114 ms for the first because it opens the connection.
///
/// **A poll that takes more than 800 ms is not a slow tunnel, it is a peer that is not answering.** So
/// five of those in a row end the watcher and say so: **a channel that degrades in silence reads as
/// «nothing new»**, which is the worst thing an update channel can say.
async fn federated_watch_loop(
    state: AppState,
    peer: String,
    session: String,
    since: Option<u64>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
) {
    use std::sync::atomic::Ordering;
    let mut cursor = since;
    let mut interval = Duration::from_secs(3);
    let mut slow_streak = 0u32;

    loop {
        tokio::time::sleep(interval).await;
        if cancel.load(Ordering::Relaxed) { return; }

        // Resolve the peer each round: an endpoint or an identity that changed must not be served from
        // a stale copy, and a peer removed from the registry ends the watcher the same way a `404` does.
        let Ok(registry) = peers::list_peers(&state.data_dir.join("peers")) else { return };
        let Some(record) = registry.into_iter().find(|candidate| candidate.fingerprint == peer) else {
            broadcast(&state, serde_json::json!({
                "type": "federated.closed", "peer": peer, "session": session, "reason": "revoked"
            }));
            return;
        };
        let (Some(endpoint), Some(identity)) = (record.meta.endpoint.clone(), state.identity.clone()) else { return };

        let query = match cursor {
            Some(seq) => format!("since={seq}"),
            None => String::new(),
        };
        let started = tokio::time::Instant::now();
        let expected = record.fingerprint.clone();
        let session_for_call = session.clone();
        let answer = tokio::task::spawn_blocking(move || {
            federation_client::sessions_activity(&endpoint, &identity, &expected, &session_for_call, &query, FEDERATION_PROBE_TIMEOUT)
        })
        .await;
        let elapsed = started.elapsed();

        match answer {
            Ok(Ok(answer)) => {
                slow_streak = 0;
                interval = if elapsed < Duration::from_millis(200) {
                    Duration::from_secs(3)
                } else if elapsed < Duration::from_millis(800) {
                    Duration::from_secs(8)
                } else {
                    Duration::from_secs(20)
                };
                for message in answer.messages {
                    broadcast(&state, serde_json::json!({
                        "type": "federated.event", "peer": peer, "session": session, "message": message
                    }));
                }
                cursor = answer.last_seq.or(cursor);
            }
            // **The peer answered, and the answer is «not this one».** A watcher was already reading,
            // so «does not exist» and «invalid name» are ruled out by construction: what is left is
            // that it stopped being shared. That is a fact worth naming, not a silence.
            Ok(Err(federation_client::CallFailure::Refused(status))) if status == 404 => {
                broadcast(&state, serde_json::json!({
                    "type": "federated.closed", "peer": peer, "session": session, "reason": "revoked"
                }));
                return;
            }
            // Anything else: slow or failing. Five in a row is a peer that is not there.
            _ => {
                slow_streak += 1;
                if slow_streak >= 5 {
                    broadcast(&state, serde_json::json!({
                        "type": "federated.closed", "peer": peer, "session": session, "reason": "unreachable"
                    }));
                    return;
                }
                interval = Duration::from_secs(20);
            }
        }
    }
}

async fn forward_browser_command(state: &AppState, text: &str, device_id: Option<&str>) -> Option<Value> {
    let remote = device_id.is_some();
    let envelope = serde_json::from_str::<BrowserEnvelope>(text).ok()?;
    if envelope.request_id.as_ref().is_some_and(|id| {
        id.is_empty() || id.len() > 128
            || !id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
            || !valid_session_id(&envelope.session_id)
    }) {
        return None; // malformed correlation IDs are never echoed or forwarded
    }
    let receipt = |queued: bool| {
        envelope.request_id.as_ref().map(|request_id| {
            let mut receipt = serde_json::json!({
                "type": "command.receipt", "sessionId": envelope.session_id, "requestId": request_id,
                "status": if queued { "queued" } else { "rejected" },
            });
            if !queued {
                // Same answer for foreign, absent, closed or read-only sessions.
                // In particular, never echo the prompt or draft being rejected.
                receipt["message"] = Value::String("Session is unavailable for this command.".into());
            }
            receipt
        })
    };
    if let Some(device_id) = device_id {
        if !device_may_see_session(state, device_id, &envelope.session_id).await { return receipt(false); }
    }
    let sessions = state.sessions.read().await;
    let Some(session) = sessions.get(&envelope.session_id) else { return receipt(false) };
    if remote && session.snapshot.get("remoteEnabled").and_then(Value::as_bool) != Some(true) {
        return receipt(false);
    }
    if session.snapshot.get("readOnly").and_then(Value::as_bool) == Some(true)
        && !matches!(envelope.command.get("type").and_then(Value::as_str), Some("ask_answer" | "ask_cancel")) {
        return receipt(false);
    }
    if !session_status_is_live(session.snapshot.get("status").and_then(Value::as_str)) {
        return receipt(false);
    }
    let Some(command_tx) = &session.command_tx else { return receipt(false) };
    let mut command = serde_json::json!({ "type": "command", "command": envelope.command.clone() });
    if let Some(ref request_id) = envelope.request_id {
        command["requestId"] = Value::String(request_id.clone());
    }
    if command_tx.send(command).is_err() { return receipt(false); }
    // Keep the user activity ordered with the routed command. The receipt only
    // describes a daemon queue handoff, never Pi acceptance or execution.
    // Show what was sent on every open companion (and after a reload), not just the sender's tab.
    if let Some(entry) = activity::user_message(&envelope.command) {
        let mut log = state.activity.write().await;
        let message = log.record(&envelope.session_id, entry);
        broadcast(state, serde_json::json!({ "type": "bridge.event", "sessionId": envelope.session_id, "message": message }));
    }
    receipt(true)
}

#[derive(Deserialize, Default)]
struct ReactivateRequest {
    #[serde(default)]
    terminate: bool,
}

fn json_reply(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn parse_reactivate_body(body: &axum::body::Bytes) -> Result<ReactivateRequest, Response> {
    if body.is_empty() { return Ok(ReactivateRequest::default()); }
    serde_json::from_slice::<ReactivateRequest>(body).map_err(|error| {
        json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": format!("Invalid JSON body: {error}") }))
    })
}

async fn session_devices_json(state: &AppState, session_id: &str) -> Value {
    let grant = state.session_device_grants.read().await.get(session_id).cloned();
    let (mode, device_ids) = match grant {
        Some(grant) if grant.mode == "selected" => ("selected", grant.device_ids),
        _ => ("all", Vec::new()),
    };
    let mut devices: Vec<Value> = state.devices.read().await.values()
        .map(|device| json!({ "id": device.id, "name": device.name }))
        .collect();
    devices.sort_by(|a, b| {
        a["name"].as_str().unwrap_or_default().cmp(b["name"].as_str().unwrap_or_default())
            .then(a["id"].as_str().unwrap_or_default().cmp(b["id"].as_str().unwrap_or_default()))
    });
    json!({
        "sessionId": session_id,
        "mode": mode,
        "deviceIds": device_ids,
        "devices": devices,
    })
}

async fn get_session_devices(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> ApiResult<Json<Value>> {
    check_session_id(&session_id)?;
    if !state.sessions.read().await.contains_key(&session_id) {
        return Err((StatusCode::NOT_FOUND, "Session not found.".into()));
    }
    Ok(Json(session_devices_json(&state, &session_id).await))
}

async fn put_session_devices(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    check_session_id(&session_id)?;
    if !state.sessions.read().await.contains_key(&session_id) {
        return Err((StatusCode::NOT_FOUND, "Session not found.".into()));
    }
    let Some(object) = body.as_object() else {
        return Err((StatusCode::BAD_REQUEST, "Body must be a JSON object.".into()));
    };
    let mode_field = object.get("mode").and_then(Value::as_str);
    let ids_field = object.get("deviceIds");
    let mode = match (mode_field, ids_field.is_some()) {
        (Some("all"), _) => "all",
        (Some("selected"), _) => "selected",
        (None, true) => "selected",
        (Some(other), _) => return Err((StatusCode::BAD_REQUEST, format!("Unknown session ACL mode: {other}"))),
        (None, false) => return Err((StatusCode::BAD_REQUEST, r#"Send {mode:"all"} or {deviceIds:[...]}."#.into())),
    };
    let device_ids: Vec<String> = if mode == "all" {
        Vec::new()
    } else {
        let list = ids_field.and_then(Value::as_array)
            .ok_or((StatusCode::BAD_REQUEST, "deviceIds must be a list of device ids.".to_string()))?;
        let mut ids: Vec<String> = Vec::new();
        for item in list {
            let id = item.as_str().ok_or((StatusCode::BAD_REQUEST, "deviceIds must contain strings.".to_string()))?;
            if !ids.iter().any(|existing| existing == id) {
                ids.push(id.to_string());
            }
        }
        {
            let devices = state.devices.read().await;
            for id in &ids {
                if !devices.contains_key(id) {
                    return Err((StatusCode::BAD_REQUEST, format!("Unknown device id: {id}")));
                }
            }
        }
        ids
    };
    let old_grant = state.session_device_grants.read().await.get(&session_id).cloned();
    let new_grant = if mode == "all" {
        None
    } else {
        Some(config::SessionDeviceGrant { mode: "selected".into(), device_ids: device_ids.clone() })
    };
    {
        let mut grants = state.session_device_grants.write().await;
        match &new_grant {
            Some(grant) => { grants.insert(session_id.clone(), grant.clone()); }
            None => { grants.remove(&session_id); }
        }
    }
    persist(&state).await;
    let all_device_ids: Vec<String> = state.devices.read().await.keys().cloned().collect();
    let mut revoked = Vec::new();
    for device_id in all_device_ids {
        let was_allowed = grant_allows(old_grant.as_ref(), &device_id);
        let is_allowed = grant_allows(new_grant.as_ref(), &device_id);
        if was_allowed && !is_allowed {
            state.bridge.lock().await.revoke_device_session(&device_id, &session_id);
            let _ = state.device_messages.send((device_id.clone(), json!({
                "type": "session.removed", "sessionId": session_id, "remoteEnabled": true
            })));
            revoked.push(device_id);
        } else if !was_allowed && is_allowed {
            let _ = state.device_messages.send((device_id, json!({ "type": "resync" })));
        }
    }
    let mut view = session_devices_json(&state, &session_id).await;
    if let Some(object) = view.as_object_mut() {
        object.insert("revokedDeviceIds".into(), json!(revoked));
    }
    Ok(Json(view))
}

fn parse_terminate_body(body: &axum::body::Bytes) -> Result<(), Response> {
    if body.is_empty() { return Ok(()); }
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(_)) => Ok(()),
        Ok(_) => Err(json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": "Body must be a JSON object." }))),
        Err(error) => Err(json_reply(StatusCode::BAD_REQUEST, json!({ "outcome": "bad_request", "message": format!("Invalid JSON body: {error}") }))),
    }
}

async fn terminate_local(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    body: axum::body::Bytes,
) -> Response {
    if let Err(response) = parse_terminate_body(&body) { return response; }
    terminate_managed_session(state, session_id, None).await
}

async fn terminate_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let device_id = match bearer_token(&headers) {
        Ok(token) => match authorize_device(&state, token).await {
            Ok(id) => id,
            Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
        },
        Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
    };
    if let Err(response) = device_management_allowed(&state, &device_id, Some(&session_id)).await { return response; }
    if let Err(response) = parse_terminate_body(&body) { return response; }
    terminate_managed_session(state, session_id, Some(&device_id)).await
}

async fn terminate_managed_session(state: AppState, session_id: String, device_id: Option<&str>) -> Response {
    if let Err((status, message)) = check_session_id(&session_id) {
        return json_reply(status, json!({ "outcome": "bad_request", "message": message }));
    }
    if let Some(device_id) = device_id {
        if !device_may_see_session(&state, device_id, &session_id).await {
            return json_reply(StatusCode::NOT_FOUND, json!({
                "sessionId": session_id, "outcome": "not_found", "message": "Session not found."
            }));
        }
    }
    let managed_pid = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pid_of(&session_id);
    let exists = state.sessions.read().await.contains_key(&session_id);
    let Some(pid) = managed_pid else {
        if exists {
            return json_reply(StatusCode::CONFLICT, json!({
                "sessionId": session_id, "outcome": "not_managed",
                "message": "Only sessions started by the daemon can be terminated here."
            }));
        }
        return json_reply(StatusCode::NOT_FOUND, json!({
            "sessionId": session_id, "outcome": "not_found", "message": "Session not found."
        }));
    };
    if managed_sessions::process_alive(pid) {
        if let Err(message) = stop_session_process(&state, &session_id, pid).await {
            return json_reply(StatusCode::BAD_GATEWAY, json!({
                "sessionId": session_id, "outcome": "terminate_failed", "pid": pid, "message": message
            }));
        }
    } else {
        let mut store = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        store.release(&session_id, pid);
    }
    clear_managed_flag(&state, &session_id, pid).await;
    json_reply(StatusCode::OK, json!({
        "sessionId": session_id, "outcome": "terminated", "pid": pid
    }))
}

/// Quote a shell argument only when needed, so the handed-off command can be pasted as is.
fn shell_argument(value: &str) -> String {
    if !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+=:@".contains(c)) {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

async fn handoff_local(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    body: axum::body::Bytes,
) -> Response {
    if let Err(response) = parse_terminate_body(&body) { return response; }
    handoff_managed_session(state, session_id).await
}

/// A device has no local terminal to open the TUI in; refuse without revealing whether the
/// session exists.
async fn handoff_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    match bearer_token(&headers) {
        Ok(token) => match authorize_device(&state, token).await {
            Ok(_) => {}
            Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
        },
        Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
    }
    json_reply(StatusCode::FORBIDDEN, json!({
        "sessionId": session_id, "outcome": "device_not_allowed",
        "message": "Session handoff is only available on the computer running companion."
    }))
}

/// Hand a daemon-managed headless session back to the local TUI: stop the RPC child cleanly
/// (stdin EOF, then signals as needed), release its store record and lock, clear the managed
/// marker and return the command the user can paste in a local terminal.
async fn handoff_managed_session(state: AppState, session_id: String) -> Response {
    if let Err((status, message)) = check_session_id(&session_id) {
        return json_reply(status, json!({ "sessionId": session_id, "outcome": "bad_request", "message": message }));
    }
    let snapshot = {
        let sessions = state.sessions.read().await;
        sessions.get(&session_id).map(|session| session.snapshot.clone())
    };
    let managed_record = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).record(&session_id);
    if snapshot.is_none() && managed_record.is_none() {
        return json_reply(StatusCode::NOT_FOUND, json!({
            "sessionId": session_id, "outcome": "not_found", "message": "Session not found."
        }));
    }
    let snapshot_cwd = snapshot.as_ref().and_then(|snapshot| snapshot.get("cwd")).and_then(Value::as_str).map(str::to_string);
    let cwd = snapshot_cwd.clone().or_else(|| managed_record.as_ref().map(|record| record.cwd.clone()));
    let name = snapshot.as_ref().and_then(|snapshot| snapshot.get("name")).and_then(Value::as_str).map(str::to_string)
        .or_else(|| managed_record.as_ref().and_then(|record| record.name.clone()))
        .filter(|name| !name.trim().is_empty());
    let Some(pid) = managed_record.as_ref().map(|record| record.pid) else {
        let live_pid = snapshot.as_ref().and_then(|snapshot| snapshot.get("pid")).and_then(Value::as_u64)
            .and_then(|pid| u32::try_from(pid).ok()).filter(|pid| managed_sessions::process_alive(*pid));
        if let Some(pid) = live_pid {
            return json_reply(StatusCode::CONFLICT, json!({
                "sessionId": session_id, "outcome": "process_alive", "pid": pid,
                "message": "The Pi process is still running in another terminal. Close it there before opening the session in the TUI."
            }));
        }
        return json_reply(StatusCode::CONFLICT, json!({
            "sessionId": session_id, "outcome": "not_managed",
            "message": "Only sessions started by the daemon can be handed off here. Open the session manually with gentle-shell --session <id>."
        }));
    };
    let Some(cwd) = cwd else {
        return json_reply(StatusCode::NOT_FOUND, json!({
            "sessionId": session_id, "outcome": "no_session_file",
            "message": "The session has no working directory to locate its transcript."
        }));
    };
    let Some(transcript) = transcript_path_for_cwd(&state, &session_id, &cwd).await else {
        return json_reply(StatusCode::NOT_FOUND, json!({
            "sessionId": session_id, "outcome": "no_session_file",
            "message": "No transcript file was found for this session."
        }));
    };
    if managed_sessions::process_alive(pid) {
        if let Err(message) = stop_session_process(&state, &session_id, pid).await {
            return json_reply(StatusCode::BAD_GATEWAY, json!({
                "sessionId": session_id, "outcome": "terminate_failed", "pid": pid, "message": message
            }));
        }
    } else {
        let mut store = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        store.release(&session_id, pid);
    }
    clear_managed_flag(&state, &session_id, pid).await;
    let command = format!("gentle-shell --session {}", shell_argument(&transcript.to_string_lossy()));
    let mut payload = json!({
        "sessionId": session_id, "outcome": "handed_off", "command": command, "cwd": cwd
    });
    if let Some(name) = name { payload["name"] = json!(name); }
    json_reply(StatusCode::OK, payload)
}

async fn reactivate_local(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    body: axum::body::Bytes,
) -> Response {
    let request = match parse_reactivate_body(&body) { Ok(request) => request, Err(response) => return response };
    reactivate_session(state, session_id, request.terminate, None).await
}

async fn reactivate_remote(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let device_id = match bearer_token(&headers) {
        Ok(token) => match authorize_device(&state, token).await {
            Ok(id) => id,
            Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
        },
        Err((status, message)) => return json_reply(status, json!({ "outcome": "unauthorized", "message": message })),
    };
    if let Err(response) = device_management_allowed(&state, &device_id, Some(&session_id)).await { return response; }
    let request = match parse_reactivate_body(&body) { Ok(request) => request, Err(response) => return response };
    reactivate_session(state, session_id, request.terminate, Some(&device_id)).await
}

async fn current_session_status(state: &AppState, session_id: &str) -> Value {
    state.sessions.read().await.get(session_id)
        .and_then(|session| session.snapshot.get("status").cloned())
        .unwrap_or(Value::Null)
}

async fn wait_for_live_session(state: &AppState, session_id: &str, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let live = state.sessions.read().await.get(session_id).is_some_and(|session| {
            matches!(session.snapshot.get("status").and_then(Value::as_str), Some("active" | "idle"))
                && session.snapshot.get("remoteEnabled").and_then(Value::as_bool) == Some(true)
                && session.command_tx.is_some()
        });
        if live { return true; }
        if tokio::time::Instant::now() >= deadline { return false; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn wait_dead(pid: u32, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if !managed_sessions::process_alive(pid) { return true; }
        if tokio::time::Instant::now() >= deadline { return false; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Refuse to signal a pid whose command line does not look like a Pi/gentle-shell process;
/// the snapshot pid comes from the bridge and could in theory have been reused.
fn pid_looks_like_pi(pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    {
        match std::fs::read(format!("/proc/{pid}/cmdline")) {
            Ok(bytes) => {
                let text = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
                text.contains("pi") || text.contains("gentle-shell") || text.contains("node") || text.contains("bun")
            }
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "linux"))]
    { let _ = pid; true }
}

async fn stop_session_process(state: &AppState, session_id: &str, pid: u32) -> Result<(), String> {
    let managed = {
        let mut store = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if store.pid_of(session_id) == Some(pid) {
            let stdin = store.take_stdin(session_id);
            drop(stdin);
            true
        } else { false }
    };
    if !managed && !pid_looks_like_pi(pid) {
        return Err("Refusing to stop a process that does not look like a Pi session.".into());
    }
    if managed_sessions::process_alive(pid) {
        managed_sessions::signal_process(pid, managed, false);
        let mut dead = wait_dead(pid, Duration::from_secs(3)).await;
        if !dead {
            managed_sessions::signal_process(pid, managed, true);
            dead = wait_dead(pid, Duration::from_secs(2)).await;
        }
        if !dead && managed_sessions::process_alive(pid) {
            return Err("The session process did not stop.".into());
        }
    }
    if managed {
        let mut store = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        store.release(session_id, pid);
    }
    Ok(())
}

/// Callback for a managed child exiting: runs off the child monitor task so clearing the
/// snapshot never blocks the wait that reaps the process.
fn managed_exit_callback(state: &AppState) -> managed_sessions::ExitCallback {
    let state = state.clone();
    std::sync::Arc::new(move |session_id: &str, pid: u32| {
        let state = state.clone();
        let session_id = session_id.to_string();
        tokio::spawn(async move { clear_managed_flag(&state, &session_id, pid).await; });
    })
}

/// Mark a session as managed by the daemon in its snapshot and tell browsers.
async fn mark_managed_session(state: &AppState, session_id: &str, pid: u32) {
    let mut sessions = state.sessions.write().await;
    let Some(session) = sessions.get_mut(session_id) else { return };
    session.snapshot["managed"] = json!(true);
    session.snapshot["pid"] = json!(pid);
    broadcast(state, serde_json::json!({
        "type": "session.update", "sessionId": session_id,
        "patch": { "managed": true, "pid": pid }
    }));
}

/// Remove the managed marker once the managed process for this session exits.
async fn clear_managed_flag(state: &AppState, session_id: &str, pid: u32) {
    let mut sessions = state.sessions.write().await;
    let Some(session) = sessions.get_mut(session_id) else { return };
    if session.snapshot.get("pid").and_then(Value::as_u64) != Some(pid as u64) { return; }
    if session.snapshot.get("managed").and_then(Value::as_bool) != Some(true) { return; }
    session.snapshot["managed"] = json!(false);
    broadcast(state, serde_json::json!({
        "type": "session.update", "sessionId": session_id,
        "patch": { "managed": false }
    }));
}

async fn reactivate_session(state: AppState, session_id: String, terminate: bool, device_id: Option<&str>) -> Response {
    if let Err((status, message)) = check_session_id(&session_id) {
        return json_reply(status, json!({ "outcome": "bad_request", "message": message }));
    }
    if let Some(device_id) = device_id {
        if !device_may_see_session(&state, device_id, &session_id).await {
            return json_reply(StatusCode::NOT_FOUND, json!({
                "sessionId": session_id, "outcome": "not_found", "message": "Session not found."
            }));
        }
    }
    let (status, pid, remote_enabled, command_tx, name, cwd) = {
        let sessions = state.sessions.read().await;
        let Some(session) = sessions.get(&session_id) else {
            return json_reply(StatusCode::NOT_FOUND, json!({
                "sessionId": session_id, "outcome": "not_found", "message": "Session not found."
            }));
        };
        let snapshot = &session.snapshot;
        (
            snapshot.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
            snapshot.get("pid").and_then(Value::as_u64).and_then(|pid| u32::try_from(pid).ok()),
            snapshot.get("remoteEnabled").and_then(Value::as_bool).unwrap_or(false),
            session.command_tx.clone(),
            snapshot.get("name").and_then(Value::as_str).map(str::to_string),
            snapshot.get("cwd").and_then(Value::as_str).map(str::to_string),
        )
    };
    let normalized = match status.as_str() {
        "stopped" if !remote_enabled => "sharing_off",
        "stopped" => "ended",
        other => other,
    };
    match normalized {
        "active" | "idle" => {
            return json_reply(StatusCode::OK, json!({
                "sessionId": session_id, "outcome": "already_shared", "status": status
            }));
        }
        "sharing_off" if command_tx.is_some() => {
            if let Some(tx) = &command_tx {
                let _ = tx.send(json!({ "type": "command", "command": { "type": "session.reactivate" } }));
            }
            if wait_for_live_session(&state, &session_id, Duration::from_secs(3)).await {
                return json_reply(StatusCode::OK, json!({
                    "sessionId": session_id, "outcome": "shared", "status": current_session_status(&state, &session_id).await
                }));
            }
            return json_reply(StatusCode::ACCEPTED, json!({
                "sessionId": session_id, "outcome": "reactivating", "status": current_session_status(&state, &session_id).await
            }));
        }
        _ => {}
    }
    let alive = pid.is_some_and(managed_sessions::process_alive);
    if normalized == "reconnecting" && !terminate {
        return json_reply(StatusCode::CONFLICT, json!({
            "sessionId": session_id, "outcome": "reconnecting", "status": status, "pid": pid
        }));
    }
    if alive && !terminate {
        return json_reply(StatusCode::CONFLICT, json!({
            "sessionId": session_id, "outcome": "process_alive", "status": status, "pid": pid,
            "message": "The Pi process is still alive. Retry with terminate to stop it and resume the session."
        }));
    }
    if alive && terminate {
        if let Some(pid) = pid {
            if let Err(message) = stop_session_process(&state, &session_id, pid).await {
                return json_reply(StatusCode::BAD_GATEWAY, json!({
                    "sessionId": session_id, "outcome": "terminate_failed", "message": message,
                    "status": current_session_status(&state, &session_id).await
                }));
            }
        }
    }

    let Some(session_file) = transcript_path(&state, &session_id).await else {
        return json_reply(StatusCode::NOT_FOUND, json!({
            "sessionId": session_id, "outcome": "no_session_file",
            "message": "No transcript file was found for this session.",
            "status": current_session_status(&state, &session_id).await
        }));
    };
    let settings = state.settings.read().await.clone();
    let record = managed_sessions::ManagedRecord {
        session_id: session_id.clone(),
        session_file: session_file.to_string_lossy().to_string(),
        cwd: cwd.unwrap_or_default(),
        name,
        started_at: now_secs(),
        pid: 0,
        create: false,
        model: None,
    };
    let spec = managed_sessions::SpawnSpec {
        program: managed_sessions::session_program(),
        daemon_url: format!("ws://{}", local_addr()),
        dialog_timeout_seconds: settings.dialog_timeout_seconds,
    };
    let on_exit = managed_exit_callback(&state);
    match managed_sessions::spawn(&state.managed_sessions, record, Some(on_exit), &spec, settings.max_managed_sessions) {
        Ok(spawned) => {
            tracing::info!(session_id = %spawned.session_id, pid = spawned.pid, "resumed session as a managed headless process");
            mark_managed_session(&state, &session_id, spawned.pid).await;
            json_reply(StatusCode::ACCEPTED, json!({
                "sessionId": session_id, "outcome": "resuming", "pid": spawned.pid,
                "status": current_session_status(&state, &session_id).await
            }))
        }
        Err(error) => {
            let (code, outcome) = match &error {
                managed_sessions::SpawnError::AlreadyManaged => (StatusCode::CONFLICT, "already_managed"),
                managed_sessions::SpawnError::Locked => (StatusCode::CONFLICT, "session_locked"),
                managed_sessions::SpawnError::LimitReached(_) => (StatusCode::CONFLICT, "managed_limit"),
                managed_sessions::SpawnError::Spawn(_) => (StatusCode::BAD_GATEWAY, "spawn_failed"),
            };
            let mut payload = json!({
                "sessionId": session_id, "outcome": outcome, "message": error.message(),
                "status": current_session_status(&state, &session_id).await
            });
            if let managed_sessions::SpawnError::LimitReached(limit) = &error {
                payload["code"] = json!("managed_limit");
                payload["limit"] = json!(limit);
            }
            json_reply(code, payload)
        }
    }
}

/// Re-spawn the managed sessions that were running before this daemon started.
async fn auto_resume_managed(state: &AppState) {
    let records = {
        let mut store = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        store.take_persisted()
    };
    for mut record in records {
        if record.pid != 0 && managed_sessions::process_alive(record.pid) && pid_looks_like_pi(record.pid) {
            managed_sessions::signal_group(record.pid, false);
            if !wait_dead(record.pid, Duration::from_secs(2)).await {
                managed_sessions::signal_group(record.pid, true);
                wait_dead(record.pid, Duration::from_millis(1200)).await;
            }
        }
        if !FsPath::new(&record.session_file).is_file() || !FsPath::new(&record.cwd).is_dir() {
            tracing::warn!(session_id = %record.session_id, "managed session not auto-resumed: transcript or cwd missing");
            continue;
        }
        let settings = state.settings.read().await.clone();
        let spec = managed_sessions::SpawnSpec {
            program: managed_sessions::session_program(),
            daemon_url: format!("ws://{}", local_addr()),
            dialog_timeout_seconds: settings.dialog_timeout_seconds,
        };
        record.pid = 0;
        let on_exit = managed_exit_callback(&state);
        match managed_sessions::spawn(&state.managed_sessions, record, Some(on_exit), &spec, settings.max_managed_sessions) {
            Ok(spawned) => tracing::info!(session_id = %spawned.session_id, pid = spawned.pid, "auto-resumed managed session after daemon restart"),
            Err(error) => tracing::warn!(?error, "could not auto-resume a managed session"),
        }
    }
}

async fn bridge_ws(
    ws: WebSocketUpgrade,
    Path(session_id): Path<String>,
    State(state): State<AppState>,
) -> ApiResult<impl IntoResponse> {
    check_session_id(&session_id)?;
    Ok(ws.on_upgrade(move |socket| bridge_socket(socket, session_id, state)))
}

async fn bridge_socket(socket: WebSocket, session_id: String, state: AppState) {
    let (mut sender, mut receiver) = socket.split();
    let (command_tx, mut command_rx) = mpsc::unbounded_channel::<Value>();
    let mut shutdown = state.shutdown_tx.subscribe();
    let mut send_task = tokio::spawn(async move {
        let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    if sender.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
                }
                command = command_rx.recv() => {
                    let Some(command) = command else { break };
                    if sender.send(Message::Text(command.to_string().into())).await.is_err() { break; }
                }
            }
        }
    });

    let mut registered = false;
    let mut last_received = tokio::time::Instant::now();
    let mut liveness = tokio::time::interval(Duration::from_secs(15));
    loop {
        let message = tokio::select! {
            _ = shutdown.recv() => break,
            _ = &mut send_task => break,
            _ = liveness.tick() => {
                if last_received.elapsed() >= Duration::from_secs(45) { break; }
                continue;
            }
            message = receiver.next() => message,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
            Some(Ok(_)) => { last_received = tokio::time::Instant::now(); continue; }
        };
        last_received = tokio::time::Instant::now();
        let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
        // An old socket can finish closing after a replacement already registered:
        // once retired it may never act for the session again, so drop it.
        if value.get("type").and_then(Value::as_str) != Some("register") {
            let sessions = state.sessions.read().await;
            let owns_session = sessions.get(&session_id).and_then(|s| s.command_tx.as_ref())
                .is_some_and(|tx| tx.same_channel(&command_tx));
            if !owns_session { break; }
        }
        match value.get("type").and_then(Value::as_str) {
            Some("register") => {
                // Pi registers once per socket. A retired socket cannot
                // reclaim ownership by issuing a second registration.
                if registered { continue; }
                let Some(mut snapshot) = value.get("session").filter(|s| {
                    s.get("id").and_then(Value::as_str) == Some(session_id.as_str())
                }).cloned() else { break };
                let features: Vec<String> = value.get("features").and_then(Value::as_array)
                    .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                state.bridge_features.write().await.insert(session_id.clone(), features.clone());
                let managed = state.managed_sessions.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(&session_id);
                if managed {
                    snapshot["managed"] = json!(true);
                } else if let Some(object) = snapshot.as_object_mut() {
                    object.remove("managed");
                }
                registered = true;
                {
                    let mut sessions = state.sessions.write().await;
                    sessions.insert(session_id.clone(), Session { snapshot: snapshot.clone(), command_tx: Some(command_tx.clone()) });
                    state.reconnect_epochs.lock().await.remove(&session_id);
                    broadcast(&state, serde_json::json!({ "type": "session.register", "session": snapshot }));
                }
                cache_session_usage(&state, &session_id).await;
                notify_session_files(&state, &session_id).await;
                // Only a bridge that announced the capability accepts the settings frame;
                // an older bridge would treat it as a command and crash its handle().
                if bridge_supports(Some(&features), "settings") {
                    let dialog_timeout_seconds = state.settings.read().await.dialog_timeout_seconds;
                    let _ = command_tx.send(serde_json::json!({
                        "type": "settings",
                        "dialogTimeoutSeconds": dialog_timeout_seconds
                    }));
                }
            }
            Some("session.update") => {
                // Validate ownership under the same lock as mutation/publication:
                // a retired socket must never stop or hide its replacement.
                let mut sessions = state.sessions.write().await;
                let Some(session) = sessions.get_mut(&session_id) else { break };
                if !session.command_tx.as_ref().is_some_and(|tx| tx.same_channel(&command_tx)) { break; }
                if let (Some(raw_patch), Some(snapshot)) = (value.get("session").and_then(Value::as_object), session.snapshot.as_object_mut()) {
                    let mut patch = raw_patch.clone();
                    let at = now_secs();
                    let previous_status = snapshot.get("status").and_then(Value::as_str).map(str::to_string);
                    let remote_on = patch.get("remoteEnabled").and_then(Value::as_bool) == Some(true);
                    let remote_off = patch.get("remoteEnabled").and_then(Value::as_bool) == Some(false);
                    match patch.get("status").and_then(Value::as_str) {
                        // Legacy bridges sent `stopped` for both sharing off and a real end.
                        Some("stopped") if remote_off => { patch.insert("status".into(), json!("sharing_off")); }
                        Some("stopped") => {
                            patch.insert("status".into(), json!("ended"));
                            patch.insert("remoteEnabled".into(), json!(false));
                            patch.entry("endedAt").or_insert_with(|| json!(at));
                        }
                        Some("sharing_off") => { patch.insert("remoteEnabled".into(), json!(false)); }
                        Some("ended") => {
                            patch.insert("remoteEnabled".into(), json!(false));
                            patch.entry("endedAt").or_insert_with(|| json!(at));
                        }
                        _ if remote_off => { patch.insert("status".into(), json!("sharing_off")); }
                        _ => {}
                    }
                    // A partial update that turns sharing back on without naming a status resumes
                    // the live state; the bridge's own active/idle update follows when it sends one.
                    if remote_on && !patch.contains_key("status")
                        && matches!(previous_status.as_deref(), Some("sharing_off" | "stopped" | "disconnected"))
                    {
                        patch.insert("status".into(), json!("idle"));
                    }
                    for (key, value) in &patch {
                        snapshot.insert(key.clone(), value.clone());
                    }
                    if patch.get("remoteEnabled").and_then(Value::as_bool) == Some(false) {
                        // Resharing later must not revive device links issued while it was shared.
                        state.bridge.lock().await.revoke_session_devices(&session_id);
                    }
                    broadcast(&state, serde_json::json!({
                        "type": "session.update",
                        "sessionId": session_id,
                        "patch": patch
                    }));
                }
                drop(sessions);
                cache_session_usage(&state, &session_id).await;
            }
            _ => {
                let shutdown_reason = value.get("payload").and_then(|payload| payload.get("reason")).and_then(Value::as_str);
                if value.get("type").and_then(Value::as_str) == Some("event")
                    && value.get("event").and_then(Value::as_str) == Some("session.shutdown")
                    && shutdown_reason != Some("reload")
                {
                    // The bridge says Pi is ending this session (quit, new, resume or fork).
                    // This is the explicit terminal signal: a missing WebSocket is not one, and
                    // a `/reload` keeps the same session alive (the old bridge cannot always be
                    // trusted to omit it, so the daemon ignores the reload reason too).
                    let at = now_secs();
                    {
                        let mut sessions = state.sessions.write().await;
                        if let Some(session) = sessions.get_mut(&session_id) {
                            if session.command_tx.as_ref().is_some_and(|tx| tx.same_channel(&command_tx)) {
                                session.snapshot["status"] = json!("ended");
                                session.snapshot["remoteEnabled"] = json!(false);
                                session.snapshot["endedAt"] = json!(at);
                                broadcast(&state, serde_json::json!({
                                    "type": "session.update",
                                    "sessionId": session_id,
                                    "patch": { "status": "ended", "remoteEnabled": false, "endedAt": at }
                                }));
                            }
                        }
                    }
                    state.bridge.lock().await.revoke_session(&session_id);
                }
                // Hold the log lock while publishing so seq order matches broadcast order.
                let mut log = state.activity.write().await;
                let message = if activity::is_activity(&value)
                    && !matches!(value.get("event").and_then(Value::as_str), Some("command.result" | "quota.refresh.result")) {
                    log.record(&session_id, value)
                } else { value };
                broadcast(&state, serde_json::json!({
                    "type": "bridge.event",
                    "sessionId": session_id,
                    "message": message
                }));
            }
        }
    }

    send_task.abort();
    if let Some(epoch) = mark_bridge_disconnected(&state, &session_id, &command_tx).await {
        cache_session_usage(&state, &session_id).await;
        tokio::spawn(async move {
            tokio::time::sleep(BRIDGE_RECONNECT_GRACE).await;
            finish_bridge_disconnect(&state, &session_id, &epoch).await;
        });
    }
}

async fn mark_bridge_disconnected(
    state: &AppState,
    session_id: &str,
    ownership: &mpsc::UnboundedSender<Value>,
) -> Option<Arc<()>> {
    let mut sessions = state.sessions.write().await;
    let session = sessions.get_mut(session_id)?;
    if !session.command_tx.as_ref().is_some_and(|tx| tx.same_channel(ownership)) {
        return None;
    }
    let epoch = Arc::new(());
    session.command_tx = None;
    state.reconnect_epochs.lock().await.insert(session_id.to_string(), epoch.clone());

    let at = now_secs();
    let status = session.snapshot.get("status").and_then(Value::as_str).map(str::to_string);
    let remote_enabled = session.snapshot.get("remoteEnabled").and_then(Value::as_bool).unwrap_or(false);
    // A terminal state already reported by the bridge (explicit shutdown or sharing off) is not
    // a session that ended because of the socket loss; legacy `stopped` is normalized here too.
    let terminal = match status.as_deref() {
        Some("ended") => Some("ended"),
        Some("sharing_off") => Some("sharing_off"),
        Some("stopped") if remote_enabled => Some("ended"),
        Some("stopped") => Some("sharing_off"),
        _ => None,
    };
    let patch = if let Some(terminal) = terminal {
        session.snapshot["status"] = json!(terminal);
        if terminal == "ended" {
            session.snapshot["remoteEnabled"] = json!(false);
            if let Some(map) = session.snapshot.as_object_mut() { map.entry("endedAt").or_insert_with(|| json!(at)); }
        } else {
            session.snapshot["remoteEnabled"] = json!(false);
        }
        if let Some(map) = session.snapshot.as_object_mut() { map.entry("disconnectedAt").or_insert_with(|| json!(at)); }
        serde_json::json!({ "status": terminal, "disconnectedAt": at })
    } else {
        session.snapshot["status"] = Value::String("reconnecting".into());
        session.snapshot["disconnectedAt"] = Value::from(at);
        serde_json::json!({ "status": "reconnecting", "disconnectedAt": at })
    };
    // Bridge links die with the socket, even while the session can reconnect.
    state.bridge.lock().await.revoke_session(session_id);
    broadcast(state, serde_json::json!({
        "type": "session.update", "sessionId": session_id, "patch": patch,
    }));
    Some(epoch)
}

async fn finish_bridge_disconnect(state: &AppState, session_id: &str, epoch: &Arc<()>) {
    let mut sessions = state.sessions.write().await;
    let Some(session) = sessions.get_mut(session_id) else { return };
    {
        let mut epochs = state.reconnect_epochs.lock().await;
        if session.command_tx.is_some() || !epochs.get(session_id).is_some_and(|current| Arc::ptr_eq(current, epoch)) {
            return;
        }
        epochs.remove(session_id);
    }
    // A terminal state reported by the bridge stays what it is. Otherwise the grace expired:
    // the process still being alive is `disconnected_live`, not an ended session; only a dead
    // or unknown process is `ended`.
    let status = session.snapshot.get("status").and_then(Value::as_str).map(str::to_string);
    if !matches!(status.as_deref(), Some("ended" | "sharing_off" | "stopped" | "disconnected")) {
        let at = now_secs();
        let disconnected_at = session.snapshot.get("disconnectedAt").and_then(Value::as_u64).unwrap_or(at);
        if session.snapshot.get("disconnectedAt").is_none() {
            session.snapshot["disconnectedAt"] = Value::from(disconnected_at);
        }
        let pid = session.snapshot.get("pid").and_then(Value::as_u64).and_then(|pid| u32::try_from(pid).ok());
        let alive = pid.is_some_and(process_alive);
        let patch = if alive {
            session.snapshot["status"] = json!("disconnected_live");
            serde_json::json!({ "status": "disconnected_live", "disconnectedAt": disconnected_at })
        } else {
            session.snapshot["status"] = json!("ended");
            session.snapshot["remoteEnabled"] = json!(false);
            session.snapshot["endedAt"] = json!(at);
            serde_json::json!({ "status": "ended", "remoteEnabled": false, "endedAt": at, "disconnectedAt": disconnected_at })
        };
        broadcast(state, serde_json::json!({
            "type": "session.update", "sessionId": session_id, "patch": patch,
        }));
    }

    // Detach only this epoch's directory while the session and file maps
    // are fenced. Delete the detached path after unlocking so a replacement
    // can register and create a fresh directory without its files being hit.
    let mut files = state.files.write().await;
    let dir = state.temp_root.join(session_id);
    let retired = state.temp_root.join(format!(".retired-{}", Uuid::new_v4()));
    let renamed = match fs::rename(&dir, &retired).await {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => return, // preserve the file map for a later explicit retry
    };
    if files.remove(session_id).is_some_and(|previous| !previous.is_empty()) {
        broadcast(state, serde_json::json!({
            "type": "files.update", "sessionId": session_id, "files": [],
        }));
    }
    drop(files);
    drop(sessions);
    if renamed {
        let _ = fs::remove_dir_all(retired).await;
    }
}

async fn require_remote_session(state: &AppState, session_id: &str) -> ApiResult<()> {
    let sessions = state.sessions.read().await;
    match sessions.get(session_id) {
        Some(session) if session.snapshot.get("remoteEnabled").and_then(Value::as_bool) == Some(true) => Ok(()),
        Some(_) => Err((StatusCode::FORBIDDEN, "Remote control is disabled for this session.".into())),
        None => Err((StatusCode::NOT_FOUND, "Session not found.".into())),
    }
}

fn grant_allows(grant: Option<&config::SessionDeviceGrant>, device_id: &str) -> bool {
    match grant {
        None => true,
        Some(grant) if grant.mode == "all" => true,
        Some(grant) => grant.device_ids.iter().any(|id| id == device_id),
    }
}

/// Whether a paired device may see and operate a session. The console does not call this;
/// federation uses its own per-peer grants.
pub(crate) async fn device_may_see_session(state: &AppState, device_id: &str, session_id: &str) -> bool {
    let grants = state.session_device_grants.read().await;
    grant_allows(grants.get(session_id), device_id)
}

/// A device route's session gate: shared (`remoteEnabled`) AND allowed by the session ACL.
/// An ACL denial is reported as not found so a restricted device cannot confirm existence.
pub(crate) async fn require_remote_session_for_device(state: &AppState, device_id: &str, session_id: &str) -> ApiResult<()> {
    require_remote_session(state, session_id).await?;
    if !device_may_see_session(state, device_id, session_id).await {
        return Err((StatusCode::NOT_FOUND, "Session not found.".into()));
    }
    Ok(())
}

async fn authorize_device(state: &AppState, token: &str) -> ApiResult<String> {
    let hash = hash_token(token);
    let mut devices = state.devices.write().await;
    if let Some(device) = devices.values_mut().find(|d| d.token_hash == hash) {
        device.last_seen = now_secs();
        return Ok(device.id.clone());
    }
    Err((StatusCode::UNAUTHORIZED, "Invalid device token.".into()))
}

fn bearer_token(headers: &HeaderMap) -> ApiResult<&str> {
    let value = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "Missing device credential.".into()))?;
    value
        .strip_prefix("Bearer ")
        .filter(|token| !token.is_empty())
        .ok_or((StatusCode::UNAUTHORIZED, "Invalid authorization header.".into()))
}

fn websocket_token(headers: &HeaderMap) -> ApiResult<&str> {
    let protocols = headers
        .get("sec-websocket-protocol")
        .and_then(|value| value.to_str().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "Missing WebSocket credential.".into()))?;
    protocols
        .split(',')
        .map(str::trim)
        .find_map(|value| value.strip_prefix("token."))
        .filter(|token| !token.is_empty())
        .ok_or((StatusCode::UNAUTHORIZED, "Missing WebSocket device credential.".into()))
}

fn hash_token(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

fn broadcast(state: &AppState, value: Value) {
    let _ = state.browser_tx.send(value);
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn internal_error(error: impl std::fmt::Display) -> ApiError {
    tracing::warn!("request failed: {error}");
    (StatusCode::INTERNAL_SERVER_ERROR, "Internal server error.".into())
}

#[cfg(unix)]
async fn set_private_dir_permissions(path: &FsPath) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(metadata) = fs::metadata(path).await {
        let mut permissions = metadata.permissions();
        permissions.set_mode(0o700);
        let _ = fs::set_permissions(path, permissions).await;
    }
}

#[cfg(not(unix))]
async fn set_private_dir_permissions(_path: &FsPath) {}

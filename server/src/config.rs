//! Persistent daemon state: user settings and paired devices.
//!
//! Stored as JSON under the companion data directory `state.json`. The directory is
//! `~/.pi/agent/pi-companion` by default, overridable with `GENTLE_COMPANION_HOME`; when running
//! under gentle-shell it is resolved from the agent home (`GENTLE_PI_AGENT_HOME` or
//! `PI_CODING_AGENT_DIR`, defaulting to `~/.pi/agent`). Device credentials are kept only as
//! SHA-256 hashes, next to the device metadata (name, client, pairing and last-seen times).
//! The directory is 0700 and the file 0600 on Unix; the file is created with 0600 before
//! any byte is written and replaced atomically, and a looser mode found on load is
//! tightened.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio::{fs, io::AsyncWriteExt};

pub const DEFAULT_PUBLIC_URL: &str = "http://127.0.0.1:43722";
pub const MAX_UPLOAD_MB_LIMIT: u64 = 100;
const MAX_UPLOAD_TYPES: usize = 50;

/// The level a newly registered peer gets when the operator has not chosen one.
///
/// The narrower grant is the default: a peer that cannot write is a peer whose default was
/// not thought about, and thinking about it is the thing being asked for when a level is set.
pub const DEFAULT_FEDERATION_LEVEL: &str = "read";
/// The levels a peer can be granted, narrowest first.
///
/// Compared exactly and untrimmed. `"wRite"` or `" read"` accepted by a looser comparison
/// would be stored as a value other than the one the caller typed, and the panel would show
/// a level nobody chose.
pub const FEDERATION_LEVELS: [&str; 2] = [DEFAULT_FEDERATION_LEVEL, "write"];

/// Correspondence is on by default: a daemon nobody configured must not look like one that was
/// deliberately cut off.
fn federation_enabled_default() -> bool {
    true
}

fn federation_default_level_default() -> String {
    DEFAULT_FEDERATION_LEVEL.to_string()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Address paired devices use to reach the daemon (tunnel / reverse proxy URL).
    /// Empty means "use GENTLE_COMPANION_PUBLIC_URL or the loopback default".
    pub public_url: String,
    /// Lifetime of a pairing invitation, in minutes.
    pub pairing_ttl_minutes: u64,
    /// Largest file a browser may hand to a session, in MiB.
    pub max_upload_mb: u64,
    /// Optional MIME allowlist for uploads (`image/png`, `image/*`). Empty allows every type.
    pub allowed_upload_types: Vec<String>,
    /// Lets paired devices fetch files and open localhost servers the agent mentioned, after a
    /// confirmation prompt on the device. See bridge.rs.
    pub bridge_enabled: bool,
    /// When true, the daemon runs a tailcat server to expose the device surface over a
    /// WireGuard tunnel, so devices can connect without a public IP.
    pub tailcat_enabled: bool,
    /// Tailcat address (e.g. `tc...`) published by the daemon's tailcat server.
    /// Sensitive: exposes the tunnel. Empty when disabled or not yet started.
    pub tailcat_address: String,
    /// Port exposed by the Tailcat tunnel. 0 means use the daemon device port.
    /// The daemon device port comes from `GENTLE_COMPANION_DEVICE_ADDR` (default 127.0.0.1:43722).
    pub tailcat_port: u16,
    /// When true, the daemon runs `portal expose` against a Portal relay, publishing the
    /// device surface over an HTTPS URL a phone browser can open.
    #[serde(default)]
    pub portal_enabled: bool,
    /// Portal relay API URL, e.g. `https://relay.example.com`. Required to enable the portal.
    #[serde(default)]
    pub relay_url: String,
    /// Stable short name requested with `--name` (one DNS label). A fixed name keeps the
    /// QR's address across restarts; empty asks the relay for a random one.
    #[serde(default)]
    pub portal_name: String,
    /// The URL the portal reported as ready (discovered by the daemon, like tailcat_address).
    #[serde(default)]
    pub portal_url: String,
    /// Extra origins allowed on the paired-device surface, from the Settings panel.
    /// `GENTLE_COMPANION_ALLOWED_ORIGINS` keeps working beside this list.
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    /// When true, the daemon keeps an inverse SSH tunnel (`ssh -R`) to a host the user owns,
    /// publishing the device surface there. Like `portal_enabled`, a third boolean beside the
    /// parked `tunnelMode` selector (branch feat/tunnel-mode): when that is resumed, "ssh"
    /// joins the enum and this folds into it from the boolean, as tailcat/portal do.
    #[serde(default)]
    pub ssh_enabled: bool,
    /// The public host (a VPS the user owns) whose sshd accepts the reverse forward.
    #[serde(default)]
    pub ssh_host: String,
    /// The ssh user on that host.
    #[serde(default)]
    pub ssh_user: String,
    /// sshd port; 0 means the ssh default (22).
    #[serde(default)]
    pub ssh_port: u16,
    /// Private key file on this machine; empty uses ssh's own defaults / ssh-agent.
    #[serde(default)]
    pub ssh_key_path: String,
    /// Where sshd listens on the remote side: `[addr:]port`, e.g. `0.0.0.0:443` (public, needs
    /// `GatewayPorts yes`) or `127.0.0.1:43723` (behind a reverse proxy on that host).
    #[serde(default)]
    pub ssh_remote_bind: String,
    /// Address the device surface binds to, e.g. `0.0.0.0:43722` to answer on every
    /// interface. Empty means derive it from the public URL (a LAN IP binds that IP,
    /// a domain binds loopback). This lives in settings rather than only in the
    /// environment because the supervisor rewrites the service environment on every
    /// upgrade, which silently dropped a manually configured bind address.
    #[serde(default)]
    pub device_bind: String,
    /// Point the pairing QR at the HTTPS surface instead of the plain-HTTP address.
    ///
    /// A phone that pairs over plain HTTP never gets a secure context, so the app cannot
    /// be installed. Opt-in because the HTTPS surface is itself opt-in: asking for an
    /// HTTPS QR while TLS is off falls back to plain HTTP rather than handing the phone a
    /// link to a closed port.
    #[serde(default)]
    pub pairing_https: bool,
    /// Generate and serve a self-signed certificate for the HTTPS surface.
    ///
    /// This lives in settings rather than only in `GENTLE_COMPANION_TLS_SELF_SIGNED` because
    /// `daemon.json` is rewritten from Pi's own environment whenever the supervisor is
    /// reinstalled, so an environment-only switch disappears silently and takes the HTTPS
    /// port with it. Same reasoning as `device_bind`.
    #[serde(default)]
    pub tls_self_signed: bool,
    /// Offer the federation surface on its own listener.
    ///
    /// Turning it off does not unbind a listener that is already bound: this daemon never
    /// binds or unbinds at runtime, so the console reports the disagreement as
    /// `restartRequired` instead of pretending the switch took effect.
    #[serde(default = "federation_enabled_default")]
    pub federation_enabled: bool,
    /// The level granted to a peer registered from now on: `read` or `write`.
    ///
    /// New peers only. An existing peer's level is its own record, and a default that
    /// rewrote it would turn "what new peers get" into a silent permission change.
    #[serde(default = "federation_default_level_default")]
    pub federation_default_level: String,
    /// Whether clients other than the local console may resume an ended session as a
    /// headless RPC process (and stop its live process to do so). Off by default: the local
    /// console may always do it; devices and the UI offer are gated by this switch.
    #[serde(default)]
    pub allow_headless_sessions: bool,
    /// How long an extension dialog waits for an answer in a shared session, in seconds;
    /// 0 disables the timeout. Pushed to bridges so a headless session never hangs forever.
    #[serde(default = "default_dialog_timeout_seconds")]
    pub dialog_timeout_seconds: u64,
    /// How many headless sessions the daemon may manage at once.
    #[serde(default = "default_max_managed_sessions")]
    pub max_managed_sessions: usize,
    /// Directories under which companion may start NEW sessions. Empty denies new
    /// sessions. Saved canonicalized; validated when saved.
    #[serde(default)]
    pub session_roots: Vec<String>,
    /// Named gentle-intercom operators this daemon may act as. Each name is an ACL
    /// participant; the CLI receives `--name <operator>`.
    #[serde(default = "intercom_operators_default")]
    pub intercom_operators: Vec<String>,
    /// Active/default gentle-intercom operator when a request does not pass `?operator=`.
    #[serde(default = "intercom_operator_default")]
    pub intercom_operator: String,
    /// Explicit voice root (`.../voice`, containing `models/` and `runtime/`); empty
    /// auto-detects the gentle-shell config home candidates.
    #[serde(default)]
    pub voice_home: String,
    /// Close the persistent voice helper after this many seconds without a request
    /// (0 disables idle eviction; the model is reloaded on the next transcription).
    #[serde(default)]
    pub voice_helper_idle_seconds: u64,
    /// Virtual federated session id used as the origin for federated room calls.
    #[serde(default = "intercom_federated_session_default")]
    pub intercom_federated_session: String,
    /// Configured room gateways as `<gatewaySessionId>@fed:<fp8>`.
    #[serde(default)]
    pub intercom_gateways: Vec<String>,
    /// Virtual session id this daemon announces as a federated room gateway (F5).
    #[serde(default = "intercom_gateway_session_default")]
    pub intercom_gateway_session: String,
    /// Gateway mode: `auto` (Pi gateway wins when alive, else the daemon), `pi` (daemon
    /// never acts as gateway), `daemon` (daemon acts as gateway).
    #[serde(default = "intercom_gateway_mode_default")]
    pub intercom_gateway_mode: String,
    /// Operator name the daemon uses to apply gateway envelopes against the local broker.
    #[serde(default = "intercom_gateway_operator_default")]
    pub intercom_gateway_operator: String,
    /// Peer fingerprints (8 hex prefix) allowed to send room envelopes to the gateway session.
    #[serde(default)]
    pub intercom_gateway_peers: Vec<String>,
}

fn intercom_operators_default() -> Vec<String> {
    vec!["companion".to_string()]
}

fn intercom_operator_default() -> String {
    "companion".to_string()
}

fn intercom_federated_session_default() -> String {
    "companion".to_string()
}

fn intercom_gateway_session_default() -> String {
    "companion-gateway".to_string()
}

fn intercom_gateway_mode_default() -> String {
    "auto".to_string()
}

fn intercom_gateway_operator_default() -> String {
    "companion".to_string()
}

fn default_dialog_timeout_seconds() -> u64 { 600 }
fn default_max_managed_sessions() -> usize { 4 }

impl Default for Settings {
    fn default() -> Self {
        Self { public_url: String::new(), pairing_ttl_minutes: 5, max_upload_mb: 25, allowed_upload_types: Vec::new(), bridge_enabled: true, tailcat_enabled: false, tailcat_address: String::new(), tailcat_port: 0, portal_enabled: false, relay_url: String::new(), portal_name: String::new(), portal_url: String::new(), allowed_origins: Vec::new(), ssh_enabled: false, ssh_host: String::new(), ssh_user: String::new(), ssh_port: 0, ssh_key_path: String::new(), ssh_remote_bind: String::new(), device_bind: String::new(), pairing_https: false, tls_self_signed: false, federation_enabled: federation_enabled_default(), federation_default_level: federation_default_level_default(), allow_headless_sessions: false, dialog_timeout_seconds: default_dialog_timeout_seconds(), max_managed_sessions: default_max_managed_sessions(), session_roots: Vec::new(), intercom_operators: intercom_operators_default(), intercom_operator: intercom_operator_default(), voice_home: String::new(), voice_helper_idle_seconds: 0, intercom_federated_session: intercom_federated_session_default(), intercom_gateways: Vec::new(), intercom_gateway_session: intercom_gateway_session_default(), intercom_gateway_mode: intercom_gateway_mode_default(), intercom_gateway_operator: intercom_gateway_operator_default(), intercom_gateway_peers: Vec::new() }
    }
}

impl Settings {
    pub fn validate(&self) -> Result<Settings, String> {
        let public_url = self.public_url.trim().trim_end_matches('/').to_string();
        if !public_url.is_empty() && !(public_url.starts_with("http://") || public_url.starts_with("https://")) {
            return Err("Public address must start with http:// or https://".into());
        }
        if public_url.len() > 300 {
            return Err("Public address is too long.".into());
        }
        let device_bind = self.device_bind.trim().to_string();
        if !device_bind.is_empty() {
            let port = device_bind.rsplit_once(':').map(|(_, port)| port).unwrap_or("");
            match port.parse::<u16>() {
                Ok(port) if port > 0 => {}
                _ => return Err("Bind address must be host:port, for example 0.0.0.0:43722.".into()),
            }
        }
        if !(1..=60).contains(&self.pairing_ttl_minutes) {
            return Err("Invitation lifetime must be between 1 and 60 minutes.".into());
        }
        if !(1..=MAX_UPLOAD_MB_LIMIT).contains(&self.max_upload_mb) {
            return Err(format!("Upload limit must be between 1 and {MAX_UPLOAD_MB_LIMIT} MiB."));
        }
        let mut allowed_upload_types: Vec<String> = Vec::new();
        for entry in &self.allowed_upload_types {
            let entry = entry.trim().to_ascii_lowercase();
            if entry.is_empty() {
                continue;
            }
            if !is_mime_pattern(&entry) {
                return Err(format!("\"{entry}\" is not a MIME type like image/png or image/*."));
            }
            if !allowed_upload_types.contains(&entry) {
                allowed_upload_types.push(entry);
            }
        }
        if allowed_upload_types.len() > MAX_UPLOAD_TYPES {
            return Err(format!("Allow at most {MAX_UPLOAD_TYPES} upload types."));
        }
        // Compared exactly, both for case and for surrounding space: a value accepted by a
        // looser comparison is a value stored different from how it was typed, and the panel
        // would then show a level nobody chose. The message names both accepted values
        // because a refusal that only says "invalid" makes the caller guess.
        if !FEDERATION_LEVELS.contains(&self.federation_default_level.as_str()) {
            return Err(format!(
                "Federation default level must be \"read\" or \"write\", found {:?}.",
                self.federation_default_level
            ));
        }
        // `tailcat_port` is a u16 (0..=65535); 0 means "use the daemon device port".
        // Every in-range value is a valid TCP port, so no extra range check is needed.
        let relay_url = self.relay_url.trim().trim_end_matches('/').to_string();
        if !relay_url.is_empty() && !(relay_url.starts_with("https://") || relay_url.starts_with("http://")) {
            return Err("Relay URL must start with https://".into());
        }
        if relay_url.len() > 300 {
            return Err("Relay URL is too long.".into());
        }
        if self.portal_enabled && relay_url.is_empty() {
            return Err("A relay URL is required to enable the portal tunnel.".into());
        }
        let portal_name = self.portal_name.trim().to_string();
        if !portal_name.is_empty()
            && (portal_name.len() > 63
                || portal_name.starts_with('-')
                || portal_name.ends_with('-')
                || !portal_name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        {
            return Err("Portal name must be a DNS label: letters, digits and hyphens, up to 63 characters.".into());
        }
        let mut allowed_origins: Vec<String> = Vec::new();
        for entry in &self.allowed_origins {
            let entry = entry.trim().trim_end_matches('/').to_string();
            if entry.is_empty() {
                continue;
            }
            if !(entry.starts_with("https://") || entry.starts_with("http://"))
                || entry.contains(char::is_whitespace)
            {
                return Err(format!("\"{entry}\" is not an origin like https://example.com."));
            }
            if !allowed_origins.contains(&entry) {
                allowed_origins.push(entry);
            }
        }
        let (ssh_host, ssh_user, ssh_remote_bind, ssh_key_path) = self.validate_ssh()?;
        if self.dialog_timeout_seconds > 86_400 {
            return Err("Dialog timeout must be at most 86400 seconds (0 disables it).".into());
        }
        if !(1..=64).contains(&self.max_managed_sessions) {
            return Err("Max managed sessions must be between 1 and 64.".into());
        }
        let (intercom_operators, intercom_operator) =
            crate::intercom_rooms::validate_operators(&self.intercom_operators, &self.intercom_operator)?;
        let voice_home = self.voice_home.trim().to_string();
        if !voice_home.is_empty() && !std::path::Path::new(&voice_home).is_absolute() {
            return Err("Voice home must be an absolute path.".into());
        }
        if self.voice_helper_idle_seconds > 86_400 {
            return Err("Voice helper idle timeout must be at most 86400 seconds (0 disables it).".into());
        }
        let intercom_federated_session = self.intercom_federated_session.trim().to_string();
        if !crate::intercom_federation::valid_session_id(&intercom_federated_session) {
            return Err("intercomFederatedSession must be 1-64 characters of letters, digits, '-' or '_'.".into());
        }
        let intercom_gateways = crate::intercom_federation::normalize_gateways(&self.intercom_gateways)?;
        let intercom_gateway_session = self.intercom_gateway_session.trim().to_string();
        if !crate::intercom_federation::valid_session_id(&intercom_gateway_session) {
            return Err("intercomGatewaySession must be 1-64 characters of letters, digits, '-' or '_'.".into());
        }
        if intercom_gateway_session == intercom_federated_session {
            return Err("intercomGatewaySession must differ from intercomFederatedSession.".into());
        }
        let intercom_gateway_mode = self.intercom_gateway_mode.trim().to_string();
        if !["auto", "pi", "daemon"].contains(&intercom_gateway_mode.as_str()) {
            return Err("intercomGatewayMode must be \"auto\", \"pi\" or \"daemon\".".into());
        }
        let intercom_gateway_operator = self.intercom_gateway_operator.trim().to_string();
        if !crate::intercom_rooms::valid_operator_name(&intercom_gateway_operator) {
            return Err("intercomGatewayOperator must be 1-64 characters of letters, digits, '.', '_' or '-'.".into());
        }
        let intercom_gateway_peers = crate::intercom_federation::normalize_peer_prefixes(&self.intercom_gateway_peers)?;
        Ok(Settings { public_url, allowed_upload_types, device_bind, relay_url, portal_name, allowed_origins, ssh_host, ssh_user, ssh_remote_bind, ssh_key_path, intercom_operators, intercom_operator, voice_home, intercom_federated_session, intercom_gateways, intercom_gateway_session, intercom_gateway_mode, intercom_gateway_operator, intercom_gateway_peers, ..self.clone() })
    }

    /// The inverse SSH tunnel's own rules, kept in a helper so `validate()` stays readable.
    ///
    /// Host and user may not start with `-`: the argv is handed to ssh directly, and a value
    /// like `-oProxyCommand=…` would be read as an option instead of a destination. The remote
    /// bind is `[addr:]port`; the key path is a plain absolute-ish path with no whitespace, and
    /// its existence is checked when the child starts, not here.
    fn validate_ssh(&self) -> Result<(String, String, String, String), String> {
        let host = self.ssh_host.trim().to_string();
        let user = self.ssh_user.trim().to_string();
        let remote = self.ssh_remote_bind.trim().to_string();
        let key = self.ssh_key_path.trim().to_string();
        if !self.ssh_enabled {
            return Ok((host, user, remote, key));
        }
        for (name, value) in [("sshHost", &host), ("sshUser", &user)] {
            if value.is_empty() {
                return Err(format!("{name} is required to enable the SSH tunnel."));
            }
            if value.starts_with('-') || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(format!("{name} must be a plain host or user name, not an option."));
            }
        }
        if remote.is_empty() {
            return Err("sshRemoteBind is required to enable the SSH tunnel, for example 0.0.0.0:443.".into());
        }
        let (bind_host, port) = match remote.rsplit_once(':') {
            Some((host, port)) => (host, port),
            None => ("", remote.as_str()),
        };
        let port: u16 = port
            .parse()
            .ok()
            .filter(|port| *port > 0)
            .ok_or_else(|| "sshRemoteBind must be [addr:]port, for example 0.0.0.0:443.".to_string())?;
        if !bind_host.is_empty()
            && (bind_host.starts_with('-') || bind_host.chars().any(|c| c.is_whitespace() || c.is_control()))
        {
            return Err("sshRemoteBind address is not a plain address.".into());
        }
        if !key.is_empty() && key.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("sshKeyPath must not contain spaces or control characters.".into());
        }
        Ok((host, user, if bind_host.is_empty() { port.to_string() } else { format!("{bind_host}:{port}") }, key))
    }

    /// Whether an upload of `mime` passes the allowlist (always true when the list is empty).
    pub fn allows_upload_type(&self, mime: &str) -> bool {
        if self.allowed_upload_types.is_empty() {
            return true;
        }
        let mime = mime.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        let Some((kind, _)) = mime.split_once('/') else { return false };
        self.allowed_upload_types.iter().any(|pattern| match pattern.strip_suffix("/*") {
            Some(prefix) => prefix == kind,
            None => *pattern == mime,
        })
    }
}

fn is_mime_pattern(value: &str) -> bool {
    let token = |part: &str| {
        !part.is_empty()
            && part.len() <= 100
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-' | '_'))
    };
    match value.split_once('/') {
        Some((kind, sub)) => token(kind) && (sub == "*" || token(sub)),
        None => false,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDevice {
    pub id: String,
    pub name: String,
    /// SHA-256 of the bearer credential; the credential itself is never stored.
    pub token_hash: String,
    pub paired_at: u64,
    pub last_seen: u64,
    /// Browser user agent at pairing time, shortened. Helps tell devices apart.
    #[serde(default)]
    pub user_agent: String,
    /// Whether this device may create, resume and terminate sessions from the device
    /// surface (capability chosen at pairing or toggled in the devices panel). Default
    /// false: existing paired devices keep only their previous abilities.
    #[serde(default)]
    pub sessions_create: bool,
}

/// Per-session visibility of a shared session for paired devices. Absent or `mode: "all"`
/// means every paired device (the historical behavior); `mode: "selected"` restricts it to
/// the listed device ids. The console always sees every session.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDeviceGrant {
    /// "all" or "selected".
    #[serde(default = "grant_mode_default")]
    pub mode: String,
    #[serde(default)]
    pub device_ids: Vec<String>,
}

fn grant_mode_default() -> String { "all".to_string() }

impl Default for SessionDeviceGrant {
    fn default() -> Self { Self { mode: "all".to_string(), device_ids: Vec::new() } }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Persisted {
    pub settings: Settings,
    pub devices: Vec<StoredDevice>,
    /// Per-session device allowlists, keyed by session id. Missing means all devices.
    pub session_device_grants: std::collections::HashMap<String, SessionDeviceGrant>,
}

/// The base agent home under which companion state lives. Gentle-shell sets
/// `GENTLE_PI_AGENT_HOME` (and `PI_CODING_AGENT_DIR`) to its agent home; plain Pi
/// defaults to `~/.pi/agent`.
pub(crate) fn agent_home() -> PathBuf {
    resolve_agent_home(
        std::env::var_os("GENTLE_PI_AGENT_HOME").map(PathBuf::from),
        std::env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from),
        os_home(),
    )
}

fn os_home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

/// Testable agent-home precedence: gentle-shell agent home, then
/// `PI_CODING_AGENT_DIR`, then `<home>/.pi/agent`.
pub(crate) fn resolve_agent_home(
    gentle_pi_agent_home: Option<PathBuf>,
    pi_coding_agent_dir: Option<PathBuf>,
    home: PathBuf,
) -> PathBuf {
    gentle_pi_agent_home
        .or_else(|| pi_coding_agent_dir)
        .unwrap_or_else(|| home.join(".pi").join("agent"))
}

/// Resolve the transcript home using the same explicit overrides and default as the
/// historical agent home, without letting transcript discovery move daemon state.
pub(crate) fn resolve_sessions_home(
    gentle_pi_agent_home: Option<PathBuf>,
    pi_coding_agent_dir: Option<PathBuf>,
    home: PathBuf,
) -> PathBuf {
    gentle_pi_agent_home
        .or(pi_coding_agent_dir)
        .unwrap_or_else(|| home.join(".pi").join("agent"))
}

/// Runtime sessions home, independent from the state directory's use of `agent_home`.
pub(crate) fn sessions_home() -> PathBuf {
    resolve_sessions_home(
        std::env::var_os("GENTLE_PI_AGENT_HOME").map(PathBuf::from),
        std::env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from),
        os_home(),
    )
}

pub fn data_dir() -> PathBuf {
    let companion_home = crate::env_names::var_os("GENTLE_COMPANION_HOME").map(PathBuf::from);
    let agent_home = agent_home();
    if companion_home.is_some() {
        return resolve_data_dir(companion_home, agent_home);
    }
    // Product startup: move `<agent home>/pi-companion` to `<agent home>/gentle-companion` when
    // the new one does not exist and the old one looks like this daemon's home (announced);
    // a foreign `pi-companion` directory is left untouched and stays in use, with a warning.
    migrate_legacy_home(&agent_home.join("pi-companion"), &agent_home.join("gentle-companion"))
}


/// Testable companion data dir: explicit `GENTLE_COMPANION_HOME` wins; otherwise
/// `<agent home>/pi-companion`.
pub(crate) fn resolve_data_dir(companion_home: Option<PathBuf>, agent_home: PathBuf) -> PathBuf {
    if let Some(explicit) = companion_home {
        return explicit;
    }
    // Default home: `<agent home>/gentle-companion`. Resolution itself is pure; the one-time
    // move from the old name happens in data_dir() (product startup) via migrate_legacy_home.
    agent_home.join("gentle-companion")
}

fn looks_like_companion_home(dir: &Path) -> bool {
    let state = dir.join("state.json");
    if state.exists() {
        match std::fs::read_to_string(&state).ok().and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok()) {
            Some(value) => return value.get("settings").is_some() && value.get("devices").is_some(),
            None => return false,
        }
    }
    ["peers", "service", "tls", "automations.json", "daemon.log", "bin"].iter().any(|name| dir.join(name).exists())
}

fn migrate_legacy_home(legacy: &Path, target: &Path) -> PathBuf {
    if target.exists() || !legacy.exists() {
        return target.to_path_buf();
    }
    if !looks_like_companion_home(legacy) {
        eprintln!("gentle-companion-server: {} exists but does not look like this daemon's home; leaving it untouched and using it.", legacy.display());
        return legacy.to_path_buf();
    }
    match std::fs::rename(legacy, target) {
        Ok(()) => {
            eprintln!("gentle-companion-server: moving the companion home from {} to {}", legacy.display(), target.display());
            target.to_path_buf()
        }
        Err(error) => {
            eprintln!("gentle-companion-server: could not move {} to {} ({error}); using {}", legacy.display(), target.display(), legacy.display());
            legacy.to_path_buf()
        }
    }
}

pub fn state_file(dir: &Path) -> PathBuf {
    dir.join("state.json")
}

pub async fn load(dir: &Path) -> Persisted {
    let path = state_file(dir);
    match fs::read(&path).await {
        Ok(bytes) => {
            tighten_permissions(&path).await;
            serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                tracing::warn!("ignoring unreadable state file: {error}");
                Persisted::default()
            })
        }
        Err(_) => Persisted::default(),
    }
}

pub async fn save(dir: &Path, state: &Persisted) -> std::io::Result<()> {
    save_json(dir, "state.json", state).await
}

pub async fn save_json<T: Serialize>(dir: &Path, filename: &str, state: &T) -> std::io::Result<()> {
    fs::create_dir_all(dir).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).await?;
    }
    let target = dir.join(filename);
    let staging = dir.join(format!(".{filename}.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4().simple()));
    let bytes = serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let result = async {
        let mut file = options.open(&staging).await?;
        file.write_all(&bytes).await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&staging, &target).await
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&staging).await;
    }
    result
}

#[cfg(unix)]
async fn tighten_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(metadata) = fs::metadata(path).await {
        if metadata.permissions().mode() & 0o077 != 0 {
            if let Err(error) = fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).await {
                tracing::warn!("could not restrict {}: {error}", path.display());
            }
        }
    }
}

#[cfg(not(unix))]
async fn tighten_permissions(_path: &Path) {}

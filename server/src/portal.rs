//! Manages the `portal expose` child that publishes the device surface over a Portal relay.
//!
//! When enabled, the daemon spawns `portal expose <device port> --relays <relay>
//! --discovery=false --name <name> --identity-path <data dir>/portal/identity.json
//! --log-format json` and reads the URL it announces on stdout. The relay forwards the
//! browser's TLS bytes by SNI; the Tunnel completes the TLS handshake locally and then
//! talks plain HTTP to the device surface on loopback, exactly like tailcat forwards to
//! loopback today. Only the device port is ever given to the child.
//!
//! Source: portal-tunnel (gosuda, MIT), `cmd/portal-tunnel` (`portal expose`), sdk/expose.go
//! (`RelayStatus`, `announceRelayStatusChange`: line "service ready at <url> (short URL:
//! <alias>)", `--log-format json` puts one zerolog JSON record per line on stdout with
//! `event=relay_status`, `state=ready|connecting|failed`, `public_url`, `alias_url`).

use std::path::Path;
use std::time::Duration;

use tokio::io::AsyncBufReadExt;
use tokio::process::Command;
use tracing::{debug, warn};

/// How long the daemon waits for `portal expose` to report a ready relay.
const READY_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, PartialEq)]
pub enum PortalError {
    NotFound(String),
    Spawn(String),
    ReadyTimeout,
    ReadUrl(String),
    AlreadyRunning,
    NotRunning,
}

impl std::fmt::Display for PortalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PortalError::NotFound(s) => write!(f, "portal binary not found: {s}"),
            PortalError::Spawn(s) => write!(f, "failed to spawn portal: {s}"),
            PortalError::ReadyTimeout => write!(f, "timeout waiting for the portal to report a ready URL"),
            PortalError::ReadUrl(s) => write!(f, "failed to read the portal URL: {s}"),
            PortalError::AlreadyRunning => write!(f, "process already running"),
            PortalError::NotRunning => write!(f, "process not running"),
        }
    }
}

impl std::error::Error for PortalError {}

/// Status of the portal tunnel, exposed to the UI as a live indicator.
#[derive(Clone, Debug, PartialEq)]
pub struct PortalStatus {
    pub enabled: bool,
    pub running: bool,
    pub url: String,
    pub relay_url: String,
    pub name: String,
    pub error: String,
}

/// Builds the `portal expose` arguments.
///
/// `--discovery=false` is not optional in spirit: without it Portal also talks to the public
/// bootstrap relays, and the plan's rule is that the relay in the normal path is ours.
/// `--name` is passed only when set: a fixed name keeps the short URL (and the QR) across
/// restarts; empty asks the relay for a random one. `--identity-path` lives inside the
/// daemon's data directory so the identity (and with it the lease) sits with the rest of
/// the daemon's state and is reused after a restart.
pub(crate) fn expose_args(port: u16, relay_url: &str, name: &str, identity_path: &Path) -> Vec<String> {
    let mut args = vec![
        "expose".to_string(),
        format!("127.0.0.1:{port}"),
        "--relays".to_string(),
        relay_url.trim().trim_end_matches('/').to_string(),
        "--discovery=false".to_string(),
        "--identity-path".to_string(),
        identity_path.to_string_lossy().into_owned(),
        "--log-format".to_string(),
        "json".to_string(),
    ];
    let name = name.trim();
    if !name.is_empty() {
        args.push("--name".to_string());
        args.push(name.to_string());
    }
    args
}

/// Reads one stdout line of `portal expose --log-format json`.
///
/// Returns the URL when the line announces a ready relay: the granted short URL
/// (`alias_url`) when the relay granted the requested name, the canonical `public_url`
/// otherwise. Anything that is not a `relay_status` record with `state == "ready"` and an
/// absolute http(s) URL is ignored — `connecting`, `failed` (Portal retries other relays),
/// and log lines of other events.
pub(crate) fn ready_url_from_line(line: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(line).ok()?;
    if json.get("event").and_then(serde_json::Value::as_str) != Some("relay_status") {
        return None;
    }
    if json.get("state").and_then(serde_json::Value::as_str) != Some("ready") {
        return None;
    }
    let alias = json.get("alias_url").and_then(serde_json::Value::as_str).filter(|value| !value.is_empty());
    let public = json.get("public_url").and_then(serde_json::Value::as_str);
    let url = alias.or(public)?.trim();
    (url.starts_with("https://") || url.starts_with("http://")).then(|| url.to_string())
}

/// Where the portal identity lives: beside the daemon's other state, never in `$HOME`.
pub(crate) fn identity_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("portal").join("identity.json")
}

/// Manages a `portal expose` process.
#[derive(Debug, Default)]
#[must_use]
pub struct PortalManager {
    child: Option<tokio::process::Child>,
    url: String,
    port: u16,
    running: bool,
    error: String,
    /// What the running child was launched with; a change of relay or name restarts it.
    launch_relay: String,
    launch_name: String,
}

impl PortalManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Current status for the UI indicator.
    pub fn status(&self, enabled: bool, relay_url: &str, name: &str) -> PortalStatus {
        PortalStatus {
            enabled,
            running: self.running,
            url: self.url.clone(),
            relay_url: relay_url.to_string(),
            name: name.to_string(),
            error: self.error.clone(),
        }
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    pub fn launch_relay(&self) -> &str {
        &self.launch_relay
    }

    pub fn launch_name(&self) -> &str {
        &self.launch_name
    }

    /// Starts `portal expose` for the device port. Returns the URL the relay reported.
    /// On failure the spawned child is killed and the error is recorded in `self.error`.
    pub async fn start(&mut self, port: u16, relay_url: &str, name: &str, data_dir: &Path) -> Result<String, PortalError> {
        if self.running {
            return Err(PortalError::AlreadyRunning);
        }
        self.error.clear();
        if relay_url.trim().is_empty() {
            let error = PortalError::Spawn("a relay URL is required".to_string());
            self.error = error.to_string();
            return Err(error);
        }

        let hint = portal_install_hint().to_string();
        let portal_bin = find_portal_bin().ok_or_else(|| {
            let error = PortalError::NotFound(hint);
            self.error = error.to_string();
            error
        })?;
        debug!(portal_bin = ?portal_bin, "starting portal expose");

        let state_dir = data_dir.join("portal");
        if let Err(error) = std::fs::create_dir_all(&state_dir) {
            let error = PortalError::Spawn(format!("cannot create {}: {error}", state_dir.display()));
            self.error = error.to_string();
            return Err(error);
        }
        let identity = identity_path(data_dir);
        let args = expose_args(port, relay_url, name, &identity);

        // Same reason as tailcat's serve.log: the child must not hold the parent's stderr
        // pipe open after the daemon goes away.
        let expose_log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(state_dir.join("expose.log"))
            .ok();
        let mut output = Command::new(&portal_bin)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(match expose_log {
                Some(file) => std::process::Stdio::from(file),
                None => std::process::Stdio::null(),
            })
            .spawn()
            .map_err(|e| {
                let error = PortalError::Spawn(e.to_string());
                self.error = error.to_string();
                error
            })?;

        let stdout = output.stdout.take().unwrap();
        let mut line_buf = tokio::io::BufReader::new(stdout);
        let mut line = String::new();
        let ready = tokio::time::timeout(READY_TIMEOUT, async move {
            loop {
                line.clear();
                let bytes = line_buf
                    .read_line(&mut line)
                    .await
                    .map_err(|e| PortalError::ReadUrl(e.to_string()))?;
                if bytes == 0 {
                    return Err(PortalError::ReadyTimeout);
                }
                if let Some(url) = ready_url_from_line(&line) {
                    return Ok(url);
                }
            }
        })
        .await;

        match ready {
            Ok(Ok(url)) => {
                self.child = Some(output);
                self.url = url.clone();
                self.port = port;
                self.running = true;
                self.launch_relay = relay_url.trim().trim_end_matches('/').to_string();
                self.launch_name = name.trim().to_string();
                debug!(%url, "portal expose reported a ready URL");
                Ok(url)
            }
            Ok(Err(err)) => {
                let _ = output.kill().await;
                let _ = output.wait().await;
                self.error = err.to_string();
                warn!(error = ?err, "portal expose failed to start");
                Err(err)
            }
            Err(_) => {
                let _ = output.kill().await;
                let _ = output.wait().await;
                self.error = PortalError::ReadyTimeout.to_string();
                warn!("portal expose failed to start: no ready URL within the timeout");
                Err(PortalError::ReadyTimeout)
            }
        }
    }

    /// Stops the portal child and clears the recorded URL and error.
    pub async fn stop(&mut self) -> Result<(), PortalError> {
        if !self.running {
            return Err(PortalError::NotRunning);
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
            debug!("portal tunnel stopped");
        }
        self.url.clear();
        self.error.clear();
        self.running = false;
        self.launch_relay.clear();
        self.launch_name.clear();
        Ok(())
    }

    #[cfg(test)]
    pub fn set_running_for_test(&mut self, url: &str, port: u16) {
        self.url = url.to_string();
        self.port = port;
        self.running = true;
    }
}

fn portal_install_hint() -> &'static str {
    "build portal from https://github.com/gosuda/portal-tunnel (go build -o portal ./cmd/portal-tunnel) and put it on PATH, or install a release"
}

/// Finds the `portal` binary: PATH first, then the working directory and common locations.
fn find_portal_bin() -> Option<String> {
    #[cfg(unix)]
    if let Ok(output) = std::process::Command::new("which").arg("portal").output() {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    #[cfg(windows)]
    if let Ok(output) = std::process::Command::new("where").arg("portal.exe").output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Some(first) = text.lines().next().map(str::trim).filter(|first| !first.is_empty()) {
                return Some(first.to_string());
            }
        }
    }

    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("portal"));
        candidates.push(cwd.join("bin").join("portal"));
        candidates.push(cwd.join("server").join("portal"));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut base = exe.parent().map(|parent| parent.to_path_buf());
        for _ in 0..=6 {
            let Some(dir) = &base else { break };
            candidates.push(dir.join("portal"));
            candidates.push(dir.join("bin").join("portal"));
            base = dir.parent().map(|parent| parent.to_path_buf());
        }
    }
    #[cfg(unix)]
    {
        candidates.push(std::path::PathBuf::from("/usr/local/bin/portal"));
        candidates.push(std::path::PathBuf::from("/usr/bin/portal"));
    }
    for candidate in candidates {
        if candidate.exists() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

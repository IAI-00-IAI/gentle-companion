//! Manages the `portal expose` child that publishes the device surface over a Portal relay.
//!
//! When enabled, the daemon spawns `portal expose <device port> --relays <relay>
//! --discovery=false --name <name> --identity-path <data dir>/portal/identity.json
//! --log-format json` and keeps reading its stdout for the life of the child: the relay's
//! state changes arrive there as `relay_status` records (`ready` with a URL, `connecting`
//! while reconnecting, `failed` with a reason, `approval` when the relay refuses the lease).
//! The relay forwards the browser's TLS bytes by SNI; `portal expose` completes the TLS
//! handshake locally and then talks plain HTTP to the device surface on loopback. Only the
//! device port is ever given to the child.
//!
//! **Readiness is not a one-time fact**: a child that stays alive while its relay stops
//! serving would leave a green URL that answers nothing — worse than an error. The supervisor
//! reads every line, turns a non-ready state into `running = false` with the reason, and when
//! the relay does not come back within the grace it kills the child and starts a fresh lease
//! with backoff.
//!
//! Source: portal-tunnel (gosuda, MIT), `cmd/portal-tunnel` (`portal expose`), sdk/expose.go
//! (`RelayStatus`, `announceRelayStatusChange`, `relayStatusLogEvent`).

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tracing::{debug, warn};

/// How long the daemon waits for `portal expose` to report a ready relay on start.
#[cfg(not(test))]
const READY_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(test)]
const READY_TIMEOUT: Duration = Duration::from_millis(2500);
/// How long a relay may stay non-ready (connecting/reconnecting) before the child is replaced.
#[cfg(not(test))]
const DEGRADED_GRACE: Duration = Duration::from_secs(60);
#[cfg(test)]
const DEGRADED_GRACE: Duration = Duration::from_millis(400);
#[cfg(not(test))]
const BACKOFF_START: Duration = Duration::from_secs(5);
#[cfg(test)]
const BACKOFF_START: Duration = Duration::from_millis(150);
#[cfg(not(test))]
const BACKOFF_MAX: Duration = Duration::from_secs(60);
#[cfg(test)]
const BACKOFF_MAX: Duration = Duration::from_millis(500);

#[derive(Debug, PartialEq)]
pub enum PortalError {
    NotFound(String),
    Spawn(String),
    ReadyTimeout,
    /// The relay reported a failure (or refused the lease) before a URL was ready.
    RelayFailed(String),
    AlreadyRunning,
    NotRunning,
}

impl std::fmt::Display for PortalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PortalError::NotFound(s) => write!(f, "portal binary not found: {s}"),
            PortalError::Spawn(s) => write!(f, "failed to spawn portal: {s}"),
            PortalError::ReadyTimeout => write!(f, "timeout waiting for the portal to report a ready URL"),
            PortalError::RelayFailed(s) => write!(f, "portal relay failed: {s}"),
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

/// What one stdout line of `portal expose --log-format json` said about the relay.
#[derive(Debug, PartialEq)]
pub(crate) enum PortalEvent {
    /// The relay is ready and announced this URL (alias_url when the name was granted, else
    /// public_url).
    Ready(String),
    /// The relay is not serving right now and may come back (connecting / reconnecting).
    Degraded(String),
    /// The relay failed, the lease was refused, or the exposure was deselected: replace the child.
    Failed(String),
    /// Any other log line.
    Other,
}

fn parse_portal_line(line: &str) -> PortalEvent {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(line) else {
        return PortalEvent::Other;
    };
    if json.get("event").and_then(serde_json::Value::as_str) != Some("relay_status") {
        return PortalEvent::Other;
    }
    let text_of = |key: &str| json.get(key).and_then(serde_json::Value::as_str).map(str::to_string);
    if json.get("deselected").and_then(serde_json::Value::as_bool) == Some(true) {
        return PortalEvent::Failed("relay deselected the exposure".to_string());
    }
    if let Some(approval) = text_of("approval").filter(|value| !value.is_empty()) {
        return PortalEvent::Failed(format!("relay requires approval ({approval})"));
    }
    let state = text_of("state").unwrap_or_default();
    match state.as_str() {
        "ready" => {
            let alias = text_of("alias_url").filter(|value| !value.is_empty());
            let public = text_of("public_url");
            let url = alias.or(public).unwrap_or_default();
            let url = url.trim().to_string();
            if url.starts_with("https://") || url.starts_with("http://") {
                PortalEvent::Ready(url)
            } else {
                PortalEvent::Other
            }
        }
        "connecting" => PortalEvent::Degraded("relay reconnecting".to_string()),
        "failed" => {
            let failure = text_of("failure").filter(|value| !value.is_empty());
            let message = text_of("message").filter(|value| !value.is_empty());
            let reason = match (failure, message) {
                (Some(failure), _) => format!("relay failed ({failure})"),
                (None, Some(message)) => format!("relay failed: {message}"),
                (None, None) => "relay failed".to_string(),
            };
            PortalEvent::Failed(reason)
        }
        _ => PortalEvent::Other,
    }
}

/// Reads one stdout line and returns the ready URL, if the line announces one.
pub(crate) fn ready_url_from_line(line: &str) -> Option<String> {
    match parse_portal_line(line) {
        PortalEvent::Ready(url) => Some(url),
        _ => None,
    }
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

/// Where the portal identity lives: beside the daemon's other state, never in `$HOME`.
pub(crate) fn identity_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("portal").join("identity.json")
}

#[derive(Default)]
struct PortalRunState {
    running: bool,
    url: String,
    error: String,
}

/// What the supervisor was launched with; the child is respawned with the same values.
#[derive(Clone)]
struct PortalSpawn {
    port: u16,
    relay_url: String,
    name: String,
    identity: std::path::PathBuf,
    log_file: std::path::PathBuf,
}

/// Manages and supervises the `portal expose` child.
#[derive(Default)]
#[must_use]
pub struct PortalManager {
    run: Arc<Mutex<PortalRunState>>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    port: u16,
    launch_relay: String,
    launch_name: String,
}

enum ChildEnd {
    Stopped,
    Ended(String),
    Degraded(String),
}

impl PortalManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn set_state(&self, running: bool, error: String, url: Option<String>) {
        let mut state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.running = running;
        state.error = error;
        if let Some(url) = url {
            state.url = url;
        }
    }

    /// Whether a supervisor (and with it a child) exists.
    pub fn is_running(&self) -> bool {
        self.task.is_some()
    }

    /// Current status for the UI indicator.
    pub fn status(&self, enabled: bool, relay_url: &str, name: &str) -> PortalStatus {
        let state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        PortalStatus {
            enabled,
            running: state.running,
            url: state.url.clone(),
            relay_url: relay_url.to_string(),
            name: name.to_string(),
            error: state.error.clone(),
        }
    }

    pub fn url(&self) -> String {
        self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).url.clone()
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn launch_relay(&self) -> &str {
        &self.launch_relay
    }

    pub fn launch_name(&self) -> &str {
        &self.launch_name
    }

    /// Starts the supervisor and waits for the first ready URL (Ok) or the first failure (Err).
    /// On failure the supervisor keeps retrying with backoff while the mode stays on.
    pub async fn start(&mut self, port: u16, relay_url: &str, name: &str, data_dir: &Path) -> Result<String, PortalError> {
        if self.task.is_some() {
            return Err(PortalError::AlreadyRunning);
        }
        self.set_state(false, String::new(), Some(String::new()));
        if relay_url.trim().is_empty() {
            let error = PortalError::Spawn("a relay URL is required".to_string());
            self.set_state(false, error.to_string(), None);
            return Err(error);
        }

        let hint = portal_install_hint().to_string();
        if find_portal_bin().is_none() {
            let error = PortalError::NotFound(hint);
            self.set_state(false, error.to_string(), None);
            return Err(error);
        }
        let state_dir = data_dir.join("portal");
        if let Err(error) = std::fs::create_dir_all(&state_dir) {
            let error = PortalError::Spawn(format!("cannot create {}: {error}", state_dir.display()));
            self.set_state(false, error.to_string(), None);
            return Err(error);
        }
        let spawn = PortalSpawn {
            port,
            relay_url: relay_url.trim().trim_end_matches('/').to_string(),
            name: name.trim().to_string(),
            identity: identity_path(data_dir),
            log_file: state_dir.join("expose.log"),
        };
        self.port = port;
        self.launch_relay = spawn.relay_url.clone();
        self.launch_name = spawn.name.clone();

        let run = self.run.clone();
        let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let mut backoff = BACKOFF_START;
            loop {
                let end = run_child(&spawn, &run, &mut rx).await;
                match end {
                    ChildEnd::Stopped => break,
                    ChildEnd::Ended(message) | ChildEnd::Degraded(message) => {
                        set_run(&run, false, message, None);
                        debug!("portal child ended; will retry after backoff");
                    }
                }
                if wait_or_stop(&mut rx, backoff).await {
                    break;
                }
                backoff = (backoff * 2).min(BACKOFF_MAX);
            }
            set_run(&run, false, String::new(), None);
        });
        self.stop = Some(tx);
        self.task = Some(task);

        let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
        loop {
            let (running, url, error) = {
                let state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                (state.running, state.url.clone(), state.error.clone())
            };
            if running {
                debug!(%url, "portal expose reported a ready URL");
                return Ok(url);
            }
            if !error.is_empty() {
                warn!(%error, "portal expose failed to start");
                return Err(PortalError::RelayFailed(error));
            }
            if tokio::time::Instant::now() >= deadline {
                let message = PortalError::ReadyTimeout.to_string();
                self.set_state(false, message, None);
                warn!("portal expose did not report a ready URL within the timeout");
                return Err(PortalError::ReadyTimeout);
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    /// Stops the supervisor (killing the child) and clears the recorded state.
    pub async fn stop(&mut self) -> Result<(), PortalError> {
        let Some(task) = self.task.take() else {
            return Err(PortalError::NotRunning);
        };
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        let _ = task.await;
        self.set_state(false, String::new(), Some(String::new()));
        Ok(())
    }
}

fn set_run(run: &Arc<Mutex<PortalRunState>>, running: bool, error: String, url: Option<String>) {
    let mut state = run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    state.running = running;
    state.error = error;
    if let Some(url) = url {
        state.url = url;
    }
}

async fn wait_or_stop(rx: &mut tokio::sync::oneshot::Receiver<()>, dur: Duration) -> bool {
    tokio::select! {
        _ = &mut *rx => true,
        _ = tokio::time::sleep(dur) => false,
    }
}

/// Runs one child until it stops, exits, or its relay is degraded beyond the grace.
async fn run_child(spawn: &PortalSpawn, run: &Arc<Mutex<PortalRunState>>, rx: &mut tokio::sync::oneshot::Receiver<()>) -> ChildEnd {
    let mut child = match spawn_portal(spawn) {
        Ok(child) => child,
        Err(error) => return ChildEnd::Ended(error),
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        return ChildEnd::Ended("portal stdout was not available".to_string());
    };
    let stderr_tail = child.stderr.take().map(drain_last_line);
    let mut lines = BufReader::new(stdout).lines();
    let mut degraded_since: Option<tokio::time::Instant> = None;
    let mut saw_ready = false;

    loop {
        let grace_deadline = degraded_since.map(|at| at + DEGRADED_GRACE);
        tokio::select! {
            _ = &mut *rx => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return ChildEnd::Stopped;
            }
            line = lines.next_line() => match line {
                Ok(Some(text)) => match parse_portal_line(&text) {
                    PortalEvent::Ready(url) => {
                        saw_ready = true;
                        degraded_since = None;
                        set_run(run, true, String::new(), Some(url));
                    }
                    PortalEvent::Degraded(reason) => {
                        // Only a downgrade of a connected tunnel is news: before the first
                        // ready this is just the startup retries.
                        if saw_ready {
                            set_run(run, false, reason, None);
                            degraded_since.get_or_insert_with(tokio::time::Instant::now);
                        }
                    }
                    PortalEvent::Failed(reason) => {
                        set_run(run, false, reason.clone(), None);
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        return ChildEnd::Degraded(reason);
                    }
                    PortalEvent::Other => {}
                },
                Ok(None) | Err(_) => {
                    let status = child.wait().await;
                    let message = exit_message("portal exited", status, &stderr_tail);
                    set_run(run, false, message.clone(), None);
                    return ChildEnd::Ended(message);
                }
            },
            _ = async {
                match grace_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                // The relay did not come back within the grace: replace the child so a fresh
                // lease (and possibly another relay URL) is attempted.
                let message = format!("relay not ready for {}s; restarting portal", DEGRADED_GRACE.as_secs());
                set_run(run, false, message.clone(), None);
                let _ = child.kill().await;
                let _ = child.wait().await;
                return ChildEnd::Degraded(message);
            }
        }
    }
}

/// Keeps the last non-empty stderr line (trimmed, at most 300 chars) for the error message.
fn drain_last_line(stderr: tokio::process::ChildStderr) -> Arc<Mutex<String>> {
    let tail = Arc::new(Mutex::new(String::new()));
    let sink = tail.clone();
    tokio::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = line.trim();
                    if !text.is_empty() {
                        let capped: String = text.chars().rev().take(300).collect::<Vec<char>>().into_iter().rev().collect();
                        *sink.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = capped;
                    }
                }
            }
        }
    });
    tail
}

fn exit_message(prefix: &str, exit: Result<std::process::ExitStatus, std::io::Error>, stderr: &Option<Arc<Mutex<String>>>) -> String {
    let code = match exit {
        Ok(status) => status.code().map(|code| code.to_string()).unwrap_or_else(|| "signal".to_string()),
        Err(error) => error.to_string(),
    };
    let detail = stderr
        .as_ref()
        .map(|tail| tail.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone())
        .unwrap_or_default();
    if detail.is_empty() {
        format!("{prefix} ({code})")
    } else {
        format!("{prefix} ({code}): {detail}")
    }
}

fn spawn_portal(spawn: &PortalSpawn) -> Result<Child, String> {
    let bin = find_portal_bin().ok_or_else(|| "portal binary not found on PATH".to_string())?;
    let args = expose_args(spawn.port, &spawn.relay_url, &spawn.name, &spawn.identity);
    // Same reason as tailcat's serve.log: the child must not hold the parent's stderr pipe
    // open after the daemon goes away.
    let expose_log = std::fs::OpenOptions::new().create(true).append(true).open(&spawn.log_file).ok();
    Command::new(&bin)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(match expose_log {
            Some(file) => std::process::Stdio::from(file),
            None => std::process::Stdio::null(),
        })
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("cannot start {bin}: {error}"))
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

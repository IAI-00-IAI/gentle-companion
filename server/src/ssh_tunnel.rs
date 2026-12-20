//! Manages the inverse SSH tunnel that publishes the device surface through a host the user owns.
//!
//! `ssh -N -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes
//!  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10
//!  [-p <port>] [-i <key>] -R <remoteBind>:127.0.0.1:<local target> <user>@<host>`
//!
//! **Where the TLS ends**: in the daemon's own HTTPS listener (`tls.rs`, `GENTLE_COMPANION_TLS_CERT/KEY`)
//! when one is configured — the remote host only forwards TCP, so its sshd sees ciphertext. The
//! remote bind decides how it is reached: `0.0.0.0:443` needs `GatewayPorts yes` and a free 443
//! on that host; `127.0.0.1:<port>` sits behind a reverse proxy on that host, and there TLS ends
//! at the proxy. **The public URL is the operator's**: ssh prints none, so `publicUrl`
//! (Settings → Public address) is the one the QR and the Origin allow-list use.
//!
//! **Readiness**: ssh prints no "ready" line. The child is ready when it is still running after a
//! short settle; if it exits first, the last stderr line is the error (Permission denied, remote
//! port forwarding failed…). A supervisor task restarts it with backoff while the mode is enabled.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tracing::{debug, warn};

/// How long a freshly spawned ssh must stay alive to count as connected.
const SETTLE: Duration = Duration::from_millis(1500);
const BACKOFF_START: Duration = Duration::from_secs(5);
const BACKOFF_MAX: Duration = Duration::from_secs(60);
const START_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, PartialEq)]
pub enum SshError {
    Invalid(String),
    Spawn(String),
    StartFailed(String),
    AlreadyRunning,
    NotRunning,
}

impl std::fmt::Display for SshError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SshError::Invalid(s) => write!(f, "invalid ssh tunnel settings: {s}"),
            SshError::Spawn(s) => write!(f, "failed to spawn ssh: {s}"),
            SshError::StartFailed(s) => write!(f, "ssh tunnel did not start: {s}"),
            SshError::AlreadyRunning => write!(f, "ssh tunnel already running"),
            SshError::NotRunning => write!(f, "ssh tunnel not running"),
        }
    }
}

impl std::error::Error for SshError {}

/// Status of the SSH tunnel, exposed to the UI as a live indicator.
#[derive(Clone, Debug, PartialEq)]
pub struct SshStatus {
    pub enabled: bool,
    pub running: bool,
    pub host: String,
    pub error: String,
}

/// What one `ssh -R` invocation needs. Built by the daemon from Settings plus the local target
/// it decided on (the HTTPS listener's port when TLS is configured, else the device port).
#[derive(Clone, Debug, PartialEq)]
pub struct SshParams {
    pub host: String,
    pub user: String,
    pub port: u16,
    pub key_path: String,
    pub remote_bind: String,
    pub target_host: String,
    pub target_port: u16,
}

/// The ssh arguments. Every value is one argv entry — no shell ever sees them — so a hostile
/// host or user cannot become an option: `validate()` already refuses a leading `-`, and the
/// options below are fixed on purpose (never taken from settings).
pub(crate) fn ssh_args(params: &SshParams) -> Vec<String> {
    let mut args = vec![
        "-N".to_string(),
        "-T".to_string(),
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        "StrictHostKeyChecking=accept-new".to_string(),
        "-o".to_string(),
        "ExitOnForwardFailure=yes".to_string(),
        "-o".to_string(),
        "ServerAliveInterval=15".to_string(),
        "-o".to_string(),
        "ServerAliveCountMax=3".to_string(),
        "-o".to_string(),
        "ConnectTimeout=10".to_string(),
    ];
    if params.port != 0 {
        args.push("-p".to_string());
        args.push(params.port.to_string());
    }
    let key = params.key_path.trim();
    if !key.is_empty() {
        args.push("-i".to_string());
        args.push(key.to_string());
    }
    args.push("-R".to_string());
    args.push(format!("{}:{}:{}", params.remote_bind.trim(), params.target_host, params.target_port));
    args.push(format!("{}@{}", params.user.trim(), params.host.trim()));
    args
}

#[derive(Default)]
struct SshRunState {
    running: bool,
    error: String,
}

/// Supervises one `ssh -R` child: starts it, reports ready once it settles, restarts it with
/// backoff while enabled, and kills it on stop.
#[derive(Default)]
#[must_use]
pub struct SshManager {
    run: Arc<Mutex<SshRunState>>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    host: String,
}

impl SshManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn set_state(&self, running: bool, error: String) {
        let mut state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.running = running;
        state.error = error;
    }

    /// A supervisor (and with it a child) exists.
    pub fn is_active(&self) -> bool {
        self.task.is_some()
    }

    /// Status for the UI indicator; `enabled` comes from Settings.
    pub fn status(&self, enabled: bool) -> SshStatus {
        let state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        SshStatus { enabled, running: state.running, host: self.host.clone(), error: state.error.clone() }
    }

    /// Starts the supervisor and waits for the first outcome: connected (Ok) or the first
    /// failure (Err). On failure the supervisor keeps retrying with backoff in the background
    /// while the mode stays on, so a transient network error recovers without a settings change.
    pub async fn start(&mut self, params: SshParams) -> Result<(), SshError> {
        if self.task.is_some() {
            return Err(SshError::AlreadyRunning);
        }
        if params.host.trim().is_empty() || params.user.trim().is_empty() || params.remote_bind.trim().is_empty() {
            let message = "host, user and remote bind are required".to_string();
            self.set_state(false, message.clone());
            return Err(SshError::Invalid(message));
        }
        let key = params.key_path.trim();
        if !key.is_empty() && !std::path::Path::new(key).exists() {
            let message = format!("ssh key not found at {key}");
            self.set_state(false, message.clone());
            return Err(SshError::StartFailed(message));
        }
        self.host = params.host.clone();
        let host_for_log = params.host.clone();
        self.set_state(false, String::new());

        let run = self.run.clone();
        let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let mut backoff = BACKOFF_START;
            loop {
                let mut child = match spawn_ssh(&params) {
                    Ok(child) => child,
                    Err(error) => {
                        set_run(&run, false, error);
                        if wait_or_stop(&mut rx, backoff).await {
                            break;
                        }
                        backoff = (backoff * 2).min(BACKOFF_MAX);
                        continue;
                    }
                };
                let stderr_tail = child.stderr.take().map(|stderr| drain_last_line(stderr));

                let settled = tokio::select! {
                    _ = &mut rx => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        break;
                    }
                    outcome = tokio::time::timeout(SETTLE, child.wait()) => outcome,
                };
                match settled {
                    Err(_) => {
                        // Still running after the settle: connected.
                        set_run(&run, true, String::new());
                        backoff = BACKOFF_START;
                        debug!(host = %params.host, "ssh tunnel connected");
                        tokio::select! {
                            _ = &mut rx => {
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                break;
                            }
                            exit = child.wait() => {
                                set_run(&run, false, exit_message("ssh exited", exit, &stderr_tail));
                            }
                        }
                    }
                    Ok(exit) => {
                        set_run(&run, false, exit_message("ssh exited", exit, &stderr_tail));
                    }
                }
                if wait_or_stop(&mut rx, backoff).await {
                    break;
                }
                backoff = (backoff * 2).min(BACKOFF_MAX);
            }
            set_run(&run, false, run_error(&run));
        });

        self.stop = Some(tx);
        self.task = Some(task);

        let deadline = tokio::time::Instant::now() + START_TIMEOUT;
        loop {
            let (running, error) = {
                let state = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                (state.running, state.error.clone())
            };
            if running {
                return Ok(());
            }
            if !error.is_empty() {
                warn!(host = %host_for_log, %error, "ssh tunnel failed to start");
                return Err(SshError::StartFailed(error));
            }
            if tokio::time::Instant::now() >= deadline {
                let message = "ssh did not settle in time".to_string();
                self.set_state(false, message.clone());
                return Err(SshError::StartFailed(message));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Stops the supervisor (killing the child) and clears the error.
    pub async fn stop(&mut self) -> Result<(), SshError> {
        let Some(task) = self.task.take() else {
            return Err(SshError::NotRunning);
        };
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        let _ = task.await;
        self.set_state(false, String::new());
        Ok(())
    }
}

fn set_run(run: &Arc<Mutex<SshRunState>>, running: bool, error: String) {
    let mut state = run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    state.running = running;
    state.error = error;
}

fn run_error(run: &Arc<Mutex<SshRunState>>) -> String {
    run.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).error.clone()
}

async fn wait_or_stop(rx: &mut tokio::sync::oneshot::Receiver<()>, dur: Duration) -> bool {
    tokio::select! {
        _ = &mut *rx => true,
        _ = tokio::time::sleep(dur) => false,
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

fn spawn_ssh(params: &SshParams) -> Result<Child, String> {
    let bin = find_ssh_bin().ok_or_else(|| "ssh binary not found on PATH".to_string())?;
    Command::new(&bin)
        .args(ssh_args(params))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("cannot start {bin}: {error}"))
}

fn find_ssh_bin() -> Option<String> {
    #[cfg(unix)]
    if let Ok(output) = std::process::Command::new("which").arg("ssh").output() {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for candidate in [cwd.join("ssh"), cwd.join("bin").join("ssh"), cwd.join("server").join("ssh")] {
            if candidate.exists() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    #[cfg(unix)]
    for candidate in ["/usr/bin/ssh", "/usr/local/bin/ssh", "/bin/ssh"] {
        if std::path::Path::new(candidate).exists() {
            return Some(candidate.to_string());
        }
    }
    None
}

//! Manages the tailcat tunnel server that exposes the device surface.
//!
//! When enabled, the daemon spawns `tailcat serve <port> --json` as a child
//! process and captures the tailcat address from stdout. The address is used
//! by the UI to display the tunnel endpoint for phone clients.

use std::path::Path;
use std::time::Duration;

use tokio::io::AsyncBufReadExt;
use tokio::process::Command;
use tracing::{debug, warn};

/// Errors that can occur while managing the tailcat tunnel.
#[derive(Debug, PartialEq)]
pub enum TailcatError {
    NotFound(String),
    Spawn(String),
    AddressTimeout,
    ReadAddress(String),
    AlreadyRunning,
    NotRunning,
}

impl std::fmt::Display for TailcatError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TailcatError::NotFound(s) => write!(f, "tailcat binary not found: {s}"),
            TailcatError::Spawn(s) => write!(f, "failed to spawn tailcat: {s}"),
            TailcatError::AddressTimeout => write!(f, "timeout waiting for tailcat address"),
            TailcatError::ReadAddress(s) => write!(f, "failed to read tailcat address: {s}"),
            TailcatError::AlreadyRunning => write!(f, "process already running"),
            TailcatError::NotRunning => write!(f, "process not running"),
        }
    }
}

impl std::error::Error for TailcatError {}

/// Manages a tailcat tunnel server process.
/// Status of the tailcat tunnel, exposed to the UI as a live indicator.
#[derive(Clone, Debug, PartialEq)]
pub struct TailcatStatus {
    pub enabled: bool,
    pub running: bool,
    pub address: String,
    pub port: u16,
    pub error: String,
}

/// Manages a tailcat tunnel server process.
#[derive(Debug)]
#[must_use]
pub struct TailcatManager {
    child: Option<tokio::process::Child>,
    address: String,
    port: u16,
    running: bool,
    error: String,
    /// The `--allow` list this process was **started with**, not the current registry.
    ///
    /// `tailcat serve` reads `--allow` once, at spawn. Changing the peer registry therefore does
    /// not change who may connect, and the process keeps answering from a list that is as old as
    /// the process. Comparing the list a restart *would* produce against this one is what makes
    /// «restart only when it changed» possible at all; without it there is nothing to compare to.
    ///
    /// Empty when nothing is running, so a stopped manager never claims a list it does not have.
    launch_allow: String,
}

/// Arguments for `tailcat serve`.
///
/// `--key` points at a key file inside the daemon's data directory. Without it tailcat
/// generates an ephemeral identity, so the tunnel address changes on every start and a
/// paired phone keeps dialling an address that no longer exists. Keeping the key in our
/// own directory (rather than tailcat's global config) means it sits with the rest of the
/// daemon's state and inherits the same permissions.
pub(crate) fn serve_args(port: u16, data_dir: &Path) -> Vec<String> {
    // Who may connect is decided in one place: the peer registry. `allow_for_data_dir`
    // returns "none" for an empty or unreadable registry, so this call can never widen
    // the tunnel by omission.
    let allow = crate::peers::allow_for_data_dir(data_dir);
    serve_args_with_allow(port, data_dir, Some(&allow))
}

/// Build the `tailcat serve` arguments, always closing the tunnel to undeclared clients.
///
/// `tailcat serve --help` is explicit: "--allow STRING ... or 'none' to allow no
/// clients. If empty, all clients are allowed." Measured 2026-12-02: this function
/// passed only --json, --key and the port, so every tunnel the daemon started
/// accepted any client holding the address. The tunnel points at the device surface
/// (`tailcat_port()` falls back to `device_port()`), which is the surface that mints
/// pairing credentials -- so an open tunnel was not "someone can look", it was
/// "someone can pair and stay".
///
/// An absent client list therefore becomes `none`, never an empty string: the empty
/// value is the dangerous one, and a default that is only safe when someone remembers
/// to set it is not a safe default.
///
/// `allow` is passed verbatim when present. Parsing or normalising a key list here
/// would be a second source of truth for who may connect.
pub(crate) fn serve_args_with_allow(
    port: u16,
    data_dir: &Path,
    allow: Option<&str>,
) -> Vec<String> {
    let key = data_dir.join("tailcat").join("default.private.json");
    let allow_value = match allow {
        Some(list) if !list.trim().is_empty() => list.trim().to_string(),
        _ => "none".to_string(),
    };
    vec![
        "serve".to_string(),
        "--json".to_string(),
        "--key".to_string(),
        key.to_string_lossy().into_owned(),
        "--allow".to_string(),
        allow_value,
        port.to_string(),
    ]
}

/// A child that outlives its manager outlives the daemon or the test that started it: an
/// orphaned `tailcat serve` keeps holding the tunnel and its port. Dropping the manager (a
/// test ending, a state going away, the startup task being aborted mid-read) kills the child.
impl Drop for TailcatManager {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.start_kill();
        }
    }
}

impl TailcatManager {
    pub fn new() -> Self {
        Self {
            child: None,
            address: String::new(),
            port: 0,
            running: false,
            error: String::new(),
            launch_allow: String::new(),
        }
    }

    /// Current status for the UI indicator.
    pub fn status(&self, enabled: bool) -> TailcatStatus {
        TailcatStatus {
            enabled,
            running: self.running,
            address: self.address.clone(),
            port: self.port,
            error: self.error.clone(),
        }
    }

    /// Start the tailcat server on the given port, keeping the tunnel's key material in
    /// `data_dir`. Returns the tailcat address.
    /// On failure the spawned child is killed and the error is recorded in `self.error`.
    ///
    /// The data directory is an argument, never `crate::config::data_dir()`: the daemon
    /// passes its own (`AppState::data_dir`), and a test that enables the tunnel must write
    /// into the directory it chose, not into the one the process happens to resolve --
    /// measured as a real tunnel started from `~/.gentle-shell/agent/pi-companion/tailcat`
    /// during a test run.
    pub async fn start(&mut self, port: u16, data_dir: &Path) -> Result<String, TailcatError> {
        if self.running {
            return Err(TailcatError::AlreadyRunning);
        }
        self.error.clear();

        let hint = tailcat_install_hint().to_string();
        let tailcat_bin = find_tailcat_bin().ok_or_else(|| {
            let error = TailcatError::NotFound(hint);
            self.error = error.to_string();
            error
        })?;

        debug!(tailcat_bin = ?tailcat_bin, "starting tailcat server");

        // The key lives in our data dir; tailcat writes it on first start and reuses it
        // afterwards, which is what keeps the tunnel address stable across restarts.
        let key_dir = data_dir.join("tailcat");
        if let Err(error) = std::fs::create_dir_all(&key_dir) {
            let error = TailcatError::Spawn(format!("cannot create {}: {error}", key_dir.display()));
            self.error = error.to_string();
            return Err(error);
        }
        // tailcat will not create the key itself — it fails with "no such file or
        // directory" — so generate it once, and reuse it forever after. This is what keeps
        // the tunnel address stable.
        let key_path = key_dir.join("default.private.json");
        if !key_path.exists() {
            let generated = Command::new(&tailcat_bin)
                .args(["genkey", "--key"])
                .arg(&key_path)
                .stdin(std::process::Stdio::null())
                .output()
                .await;
            match generated {
                Ok(output) if output.status.success() => {
                    debug!(key = %key_path.display(), "generated a persistent tailcat key");
                }
                Ok(output) => {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    let error = TailcatError::Spawn(format!("tailcat genkey failed: {}", stderr.trim()));
                    self.error = error.to_string();
                    return Err(error);
                }
                Err(error) => {
                    let error = TailcatError::Spawn(format!("cannot run tailcat genkey: {error}"));
                    self.error = error.to_string();
                    return Err(error);
                }
            }
        }
        // Computed once here and handed to the child, so the value recorded below is exactly the
        // one the process is running with -- not a re-read that could disagree with it.
        let allow = crate::peers::allow_for_data_dir(data_dir);
        let args = serve_args_with_allow(port, data_dir, Some(&allow));
        // A tailcat that outlives whoever started it must not hold that process's stderr: the
        // inherited handle keeps the parent's pipe open, so anything piping our output --
        // `cargo test ... | tail` -- waits for an EOF that arrives only when this child dies, and
        // `timeout` does not help because it kills the test, not the tunnel. Its own log file keeps
        // the diagnostics without lending it a descriptor that is not its to hold.
        let serve_log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_dir.join("tailcat").join("serve.log"))
            .ok();
        let mut output = Command::new(&tailcat_bin)
            .args(args)
            .kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(match serve_log {
                Some(file) => std::process::Stdio::from(file),
                None => std::process::Stdio::null(),
            })
            .spawn()
            .map_err(|e| {
                let error = TailcatError::Spawn(e.to_string());
                self.error = error.to_string();
                error
            })?;

        // Read the JSON address from stdout.
        let stdout = output.stdout.take().unwrap();
        let mut line_buf = tokio::io::BufReader::new(stdout);
        let mut line = String::new();
        let timeout = Duration::from_secs(10);
        let address = tokio::time::timeout(timeout, async move {
            loop {
                line.clear();
                let bytes = line_buf
                    .read_line(&mut line)
                    .await
                    .map_err(|e| TailcatError::ReadAddress(e.to_string()))?;
                if bytes == 0 {
                    return Err(TailcatError::AddressTimeout);
                }
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&line) {
                    if let Some(addr) = json.get("listenAddr").and_then(|v| v.as_str()) {
                        return Ok(addr.to_string());
                    }
                }
            }
        })
        .await;

        match address {
            Ok(inner) => match inner {
                Ok(addr) => {
                    self.child = Some(output);
                    self.address = addr.clone();
                    self.port = port;
                    self.running = true;
                    self.launch_allow = allow;

                    debug!(address = ?addr, "tailcat server started");
                    Ok(addr)
                }
                Err(err) => {
                    // Address was never read: kill the orphaned child.
                    let _ = output.kill().await;
                    let _ = output.wait().await;
                    self.error = err.to_string();
                    warn!(error = ?err, "tailcat server failed to start: address was never read");
                    Err(err)
                }
            },
            Err(_) => {
                // Timed out waiting for the address: kill the orphaned child.
                let _ = output.kill().await;
                let _ = output.wait().await;
                self.error = TailcatError::AddressTimeout.to_string();
                warn!("tailcat server failed to start: timeout waiting for tailcat address");
                Err(TailcatError::AddressTimeout)
            },
        }
    }

    /// Stop the tailcat server and clear any recorded error.
    pub async fn stop(&mut self) -> Result<(), TailcatError> {
        if !self.running {
            return Err(TailcatError::NotRunning);
        }

        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await.ok();
            let _ = child.wait().await;
            debug!("tailcat tunnel stopped");
        }

        self.address.clear();
        self.error.clear();
        self.running = false;
        // Nothing is running, so nothing was launched with a list.
        self.launch_allow.clear();
        Ok(())
    }

    pub fn address(&self) -> &str {
        &self.address
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// The `--allow` list the running process was launched with. Empty when nothing runs.
    pub fn launch_allow(&self) -> &str {
        &self.launch_allow
    }

    /// Test-only: marks the manager as running with the given address, so router
    /// tests can exercise tunnel-dependent behavior without spawning a process.
    #[cfg(test)]
    pub fn set_running_for_test(&mut self, address: &str, port: u16) {
        self.address = address.to_string();
        self.port = port;
        self.running = true;
    }

    /// Test-only: marks the manager as running **with the allow list it was launched with**, so a
    /// test can exercise the «did it change?» decision without spawning a process. A real start
    /// needs a `tailcat` binary; the decision does not, and the decision is what decides whether a
    /// restart happens at all.
    #[cfg(test)]
    pub fn set_running_with_allow_for_test(&mut self, address: &str, port: u16, allow: &str) {
        self.address = address.to_string();
        self.port = port;
        self.running = true;
        self.launch_allow = allow.to_string();
    }


}

/// Find the tailcat binary. Checks PATH first, then the bundled binaries shipped
/// with this repository (`server/tailcat/<arch>`), then common system locations.
/// Name of the bundled tailcat binary for the current OS/arch, or None (no
/// bundled binary for this platform, fall back to PATH). macOS has no bundled
/// binary; the user must install tailcat separately (e.g. `brew install tailcat`).
fn bundled_tailcat_name() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Some("tailcat-amd64"),
        ("linux", "aarch64") => Some("tailcat-arm64"),
        ("linux", "arm") => Some("tailcat-armv7"),
        ("windows", "x86_64" | "i686") => Some("tailcat-win-amd64.exe"),
        ("windows", "aarch64" | "arm64") => Some("tailcat-win-arm64.exe"),
        _ => None,
    }
}

/// Install hint for the current platform, used in the error message.
fn tailcat_install_hint() -> &'static str {
    match std::env::consts::OS {
        "linux" => "install tailcat from https://github.com/tailscale/tailcat/releases or copy the binary to a PATH directory",
        "macos" => "brew install tailcat",
        "windows" => "download tailcat-<version>_windows_<arch>.zip from https://github.com/tailscale/tailcat/releases and put tailcat.exe on PATH",
        _ => "see https://github.com/tailscale/tailcat for a build for your platform",
    }
}

fn find_tailcat_bin() -> Option<String> {
    // 1) System PATH: `which` on Unix, `PATH`/`where` on Windows.
    #[cfg(unix)]
    if let Ok(output) = std::process::Command::new("which").arg("tailcat").output() {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    #[cfg(windows)]
    {
        if let Some(path) = std::env::var("PATH").ok() {
            for dir in path.split(':') {
                let candidate = std::path::Path::new(dir).join("tailcat.exe");
                if candidate.exists() {
                    return Some(candidate.to_string_lossy().into());
                }
            }
        }
        if let Ok(output) = std::process::Command::new("where").arg("tailcat.exe").output() {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(first) = text.lines().next() {
                    let first = first.trim();
                    if !first.is_empty() {
                        return Some(first.to_string());
                    }
                }
            }
        }
    }

    let cwd = std::env::current_dir().ok();
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();

    if let Some(cwd) = &cwd {
        // Generic names first (dev/test: a binary named `tailcat` in cwd or
        // bin/). These win over the bundled binary, so a local override is
        // honored and the test's fake binary in cwd/ is found.
        candidates.push(cwd.join("tailcat"));
        candidates.push(cwd.join("bin").join("tailcat"));

        // Bundled third-party binaries: pick the one matching this daemon's
        // OS/arch, searched from the repo root or the server directory (covers
        // `cargo run` from either location).
        if let Some(name) = bundled_tailcat_name() {
            candidates.push(cwd.join("vendor").join("tailcat").join(name));
            candidates.push(cwd.join("server").join("vendor").join("tailcat").join(name));
        }
        // Fallback generic names in the server dir.
        candidates.push(cwd.join("server").join("tailcat"));
    }

    // If the daemon binary is not started from the repository root, also look for
    // the bundled binary near the executable. This covers installed or shipped builds
    // where the working directory is unrelated to the source tree.
    if let Some(name) = bundled_tailcat_name() {
        for candidate in bundled_tailcat_candidates_from_executable(name) {
            candidates.push(candidate);
        }
    }

    // If the daemon binary is not started from the repository root, also look for
    // the bundled binary near the executable. This covers installed or shipped builds
    // where the working directory is unrelated to the source tree.
    if let Some(name) = bundled_tailcat_name() {
        for candidate in bundled_tailcat_candidates_from_executable(name) {
            candidates.push(candidate);
        }
    }

    // Common system locations (Unix only).
    #[cfg(unix)]
    {
        candidates.push(std::path::PathBuf::from("/usr/local/bin/tailcat"));
        candidates.push(std::path::PathBuf::from("/usr/bin/tailcat"));
    }
    #[cfg(windows)]
    {
        if let Some(dir) = std::env::var("ProgramFiles").ok() {
            candidates.push(std::path::Path::new(&dir).join("tailcat.exe"));
        }
    }

    for candidate in candidates {
        if candidate.exists() {
            return Some(candidate.to_string_lossy().into());
        }
    }
    None
}

/// Bundled binary candidates found by walking up from the daemon executable.
fn bundled_tailcat_candidates_from_executable(bin_name: &'static str) -> Vec<std::path::PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        let mut base = match exe.parent() {
            Some(parent) => parent.to_path_buf(),
            None => return candidates,
        };
        for _ in 0..=6 {
            candidates.push(base.join("vendor").join("tailcat").join(bin_name));
            candidates.push(base.join("server").join("vendor").join("tailcat").join(bin_name));
            base = match base.parent() {
                Some(parent) => parent.to_path_buf(),
                None => break,
            };
        }
    }
    candidates
}

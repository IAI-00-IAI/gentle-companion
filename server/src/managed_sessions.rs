//! Headless (RPC) sessions the daemon starts or resumes for companion.
//!
//! A managed session is a `gentle-shell --mode rpc --session <file>` process whose stdin
//! stays open (the RPC mode exits cleanly on EOF), whose stdout/stderr go to a per-session
//! log, and whose session id is locked with an exclusive lock file so two processes never
//! write the same transcript. The list is persisted so a daemon restart re-spawns the
//! sessions that were running.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::process::{ChildStdin, Command};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedRecord {
    pub session_id: String,
    pub session_file: String,
    pub cwd: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub started_at: u64,
    #[serde(default)]
    pub pid: u32,
    /// True for a session created from scratch (`--session-id`); false for a resumed transcript.
    #[serde(default)]
    pub create: bool,
    /// Optional model pattern passed to the first launch of a created session.
    #[serde(default)]
    pub model: Option<String>,
}

/// Called after a managed child exits (unless the daemon itself is restarting), so the
/// owning daemon can clear the session's `managed` marker.
pub type ExitCallback = Arc<dyn Fn(&str, u32) + Send + Sync>;

pub struct SpawnSpec {
    pub program: PathBuf,
    pub daemon_url: String,
    pub dialog_timeout_seconds: u64,
}

#[derive(Debug)]
pub enum SpawnError {
    AlreadyManaged,
    Locked,
    LimitReached(usize),
    Spawn(String),
}

impl SpawnError {
    pub fn message(&self) -> String {
        match self {
            SpawnError::AlreadyManaged => "That session is already managed.".into(),
            SpawnError::Locked => "Another process holds this session's lock.".into(),
            SpawnError::LimitReached(limit) => format!("The managed session limit ({limit}) is reached."),
            SpawnError::Spawn(message) => message.clone(),
        }
    }
}

struct LiveEntry {
    record: ManagedRecord,
    _lock: File,
    stdin: Option<ChildStdin>,
    log_path: PathBuf,
}

pub struct ManagedStore {
    state_path: PathBuf,
    locks_dir: PathBuf,
    logs_dir: PathBuf,
    entries: HashMap<String, LiveEntry>,
    restarting: Arc<AtomicBool>,
}

impl ManagedStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            state_path: data_dir.join("managed-sessions.json"),
            locks_dir: data_dir.join("locks"),
            logs_dir: data_dir.join("managed"),
            entries: HashMap::new(),
            restarting: Arc::new(AtomicBool::new(false)),
        }
    }

    fn persist(&self) {
        let records: Vec<ManagedRecord> = self.entries.values().map(|entry| entry.record.clone()).collect();
        let temp = self.state_path.with_extension("json.tmp");
        let result = (|| -> std::io::Result<()> {
            if let Some(parent) = self.state_path.parent() { fs::create_dir_all(parent)?; }
            let mut options = OpenOptions::new();
            options.create(true).truncate(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&temp)?;
            use std::io::Write;
            file.write_all(&serde_json::to_vec_pretty(&records).unwrap_or_else(|_| b"[]".to_vec()))?;
            file.write_all(b"\n")?;
            fs::rename(&temp, &self.state_path)
        })();
        if let Err(error) = result {
            eprintln!("gentle-companion-server: could not persist managed sessions: {error}");
        }
    }

    /// Records from the previous daemon run, removing the file so a failed resume is not
    /// retried forever on every restart.
    pub fn take_persisted(&mut self) -> Vec<ManagedRecord> {
        let text = match fs::read_to_string(&self.state_path) {
            Ok(text) => text,
            Err(_) => return Vec::new(),
        };
        let _ = fs::remove_file(&self.state_path);
        serde_json::from_str::<Vec<ManagedRecord>>(&text).unwrap_or_default()
    }

    pub fn count(&self) -> usize {
        self.entries.len()
    }

    pub fn records(&self) -> Vec<ManagedRecord> {
        self.entries.values().map(|entry| entry.record.clone()).collect()
    }

    pub fn pid_of(&self, session_id: &str) -> Option<u32> {
        self.entries.get(session_id).map(|entry| entry.record.pid)
    }

    pub fn record(&self, session_id: &str) -> Option<ManagedRecord> {
        self.entries.get(session_id).map(|entry| entry.record.clone())
    }

    pub fn contains(&self, session_id: &str) -> bool {
        self.entries.contains_key(session_id)
    }

    /// Close the stdin of a managed child so RPC mode exits on EOF; the caller still signals
    /// and waits for the pid, then calls `release` to drop the lock and remove the record.
    pub fn take_stdin(&mut self, session_id: &str) -> Option<ChildStdin> {
        self.entries.get_mut(session_id).and_then(|entry| entry.stdin.take())
    }

    pub fn release(&mut self, session_id: &str, pid: u32) -> bool {
        let matches = self.entries.get(session_id).is_some_and(|entry| entry.record.pid == pid);
        if matches {
            self.entries.remove(session_id);
            self.persist();
        }
        matches
    }

    pub fn mark_restarting(&self) {
        self.restarting.store(true, Ordering::SeqCst);
    }

    fn acquire_lock(&self, session_id: &str) -> Result<File, SpawnError> {
        if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(SpawnError::Spawn("Invalid session id for a managed lock.".into()));
        }
        fs::create_dir_all(&self.locks_dir).map_err(|error| SpawnError::Spawn(error.to_string()))?;
        let path = self.locks_dir.join(format!("{session_id}.lock"));
        let file = OpenOptions::new().create(true).read(true).write(true).open(&path)
            .map_err(|error| SpawnError::Spawn(error.to_string()))?;
        match file.try_lock() {
            Ok(()) => Ok(file),
            Err(_) => Err(SpawnError::Locked),
        }
    }

    fn open_log(&self, session_id: &str) -> Result<(PathBuf, File, File), SpawnError> {
        fs::create_dir_all(&self.logs_dir).map_err(|error| SpawnError::Spawn(error.to_string()))?;
        let path = self.logs_dir.join(format!("{session_id}.log"));
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path).map_err(|error| SpawnError::Spawn(error.to_string()))?;
        let clone = file.try_clone().map_err(|error| SpawnError::Spawn(error.to_string()))?;
        Ok((path, file, clone))
    }
}

/// The launcher used for managed sessions. `GENTLE_COMPANION_SESSION_PROGRAM` overrides the
/// default `gentle-shell` on PATH (used by tests and unusual installs).
pub fn session_program() -> PathBuf {
    crate::env_names::var_os("GENTLE_COMPANION_SESSION_PROGRAM")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| PathBuf::from("gentle-shell"))
}

pub fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Spawn a headless resume for `record`. The caller must have validated cwd and the session
/// file. `max_managed` is checked before spawning; failures leave nothing running.
pub fn spawn(
    store: &Arc<Mutex<ManagedStore>>,
    mut record: ManagedRecord,
    on_exit: Option<ExitCallback>,
    spec: &SpawnSpec,
    max_managed: usize,
) -> Result<ManagedRecord, SpawnError> {
    let mut guard = store.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.entries.contains_key(&record.session_id) {
        return Err(SpawnError::AlreadyManaged);
    }
    if guard.entries.len() >= max_managed {
        return Err(SpawnError::LimitReached(max_managed));
    }
    if !Path::new(&record.cwd).is_dir() {
        return Err(SpawnError::Spawn("The session working directory no longer exists.".into()));
    }
    if !record.create && !Path::new(&record.session_file).is_file() {
        return Err(SpawnError::Spawn("The session transcript file no longer exists.".into()));
    }
    let lock = guard.acquire_lock(&record.session_id)?;
    let (log_path, log_out, log_err) = guard.open_log(&record.session_id)?;

    let mut cmd = Command::new(&spec.program);
    cmd.arg("--mode").arg("rpc");
    if record.create {
        cmd.arg("--session-id").arg(&record.session_id);
    } else {
        cmd.arg("--session").arg(&record.session_file);
    }
    if let Some(name) = record.name.as_deref().filter(|name| !name.trim().is_empty()) {
        cmd.arg("--name").arg(name);
    }
    if let Some(model) = record.model.as_deref().filter(|model| !model.trim().is_empty()) {
        cmd.arg("--model").arg(model);
    }
    cmd.current_dir(&record.cwd);
    cmd.env("GENTLE_COMPANION_SHARE", "1")
        .env("GENTLE_COMPANION_AUTOSTART", "0")
        .env("GENTLE_COMPANION_URL", &spec.daemon_url)
        .env("GENTLE_COMPANION_DIALOG_TIMEOUT_SECONDS", spec.dialog_timeout_seconds.to_string());
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::from(log_out))
        .stderr(Stdio::from(log_err));
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|error| SpawnError::Spawn(error.to_string()))?;
    let pid = child.id().ok_or_else(|| SpawnError::Spawn("The spawned process has no pid.".into()))?;
    let stdin = child.stdin.take();
    record.started_at = if record.started_at == 0 { now_secs() } else { record.started_at };
    record.pid = pid;

    let store_for_monitor = Arc::clone(store);
    let session_id = record.session_id.clone();
    tokio::spawn(async move {
        let status = child.wait().await;
        let restarting = {
            let mut guard = store_for_monitor.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let restarting = guard.restarting.load(Ordering::SeqCst);
            if !restarting && guard.entries.get(&session_id).is_some_and(|entry| entry.record.pid == pid) {
                guard.entries.remove(&session_id);
                guard.persist();
            }
            restarting
        };
        tracing::info!(%session_id, code = status.ok().and_then(|s| s.code()), "managed headless session exited");
        if !restarting {
            if let Some(callback) = on_exit {
                callback(&session_id, pid);
            }
        }
    });

    guard.entries.insert(record.session_id.clone(), LiveEntry { record: record.clone(), _lock: lock, stdin, log_path });
    guard.persist();
    Ok(record)
}

/// Write one JSONL command to the managed child's RPC stdin (e.g. the initial prompt of a
/// new session). The stdin handle is taken out of the store while writing so the store
/// mutex is never held across an await, then returned.
pub async fn send_rpc_line(store: &Arc<Mutex<ManagedStore>>, session_id: &str, line: &str) -> Result<(), String> {
    let mut stdin = {
        let mut guard = store.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = guard.entries.get_mut(session_id)
            .ok_or_else(|| "The managed session is not running.".to_string())?;
        entry.stdin.take().ok_or_else(|| "The managed session stdin is closed.".to_string())?
    };
    use tokio::io::AsyncWriteExt;
    let result = async {
        stdin.write_all(line.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await?;
        Ok::<(), std::io::Error>(())
    }.await;
    let mut guard = store.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(entry) = guard.entries.get_mut(session_id) { entry.stdin = Some(stdin); }
    result.map_err(|error| error.to_string())
}

/// Whether `pid` is still running, for this daemon's local children and Pi bridges.
pub(crate) fn process_alive(pid: u32) -> bool {
    if pid == 0 { return false; }
    #[cfg(unix)]
    {
        let alive = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0
            || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
        if !alive { return false; }
        #[cfg(target_os = "linux")]
        if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            if let Some(end) = stat.rfind(')') {
                let state = stat[end + 1..].trim_start().chars().next();
                if matches!(state, Some('Z' | 'X' | 'x')) { return false; }
            }
        }
        alive
    }
    #[cfg(windows)]
    {
        use std::process::Command;
        match Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"]).output() {
            Ok(output) => String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| line.trim_start().starts_with(&format!("\"{pid}\""))),
            Err(_) => true,
        }
    }
    #[cfg(not(any(unix, windows)))]
    { true }
}

/// Send SIGTERM (or SIGKILL when `force`) to a managed child's own process group or to a
/// plain pid. Windows uses `taskkill`.
pub fn signal_process(pid: u32, group: bool, force: bool) {
    if pid == 0 { return; }
    #[cfg(unix)]
    unsafe {
        let target = if group { -(pid as libc::pid_t) } else { pid as libc::pid_t };
        let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
        let _ = libc::kill(target, signal);
    }
    #[cfg(windows)]
    {
        use std::process::Command;
        let mut args: Vec<String> = vec!["/PID".into(), pid.to_string(), "/T".into()];
        if force { args.push("/F".into()); }
        let _ = Command::new("taskkill").args(args).output();
    }
    #[cfg(not(any(unix, windows)))]
    { let _ = (group, force); }
}

/// Signal a managed child's process group (it is spawned as its own group leader).
pub fn signal_group(pid: u32, force: bool) {
    signal_process(pid, true, force);
}

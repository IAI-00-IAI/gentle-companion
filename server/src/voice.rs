//! Local voice input for Gentle Companion (option A): companion transcribes audio
//! with the Parakeet model installed by gentle-shell.
//!
//! The daemon never links sherpa-onnx: it keeps one persistent Node helper alive
//! (started lazily on the first transcription) that loads the model/runtime once and
//! serves framed PCM requests on stdin/stdout. If the helper dies, times out, or the
//! installed model/runtime changes, it is recycled. Audio is never written to disk;
//! the helper script lives in the daemon temp root for the helper's lifetime and is
//! removed on shutdown/drop.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::config::Settings;

/// The model folder name carries the first 12 chars of the Hugging Face revision;
/// gentle-shell may bump it, so discovery matches the family prefix and picks the
/// newest complete directory instead of pinning one revision hash.
const MODEL_PREFIX: &str = "parakeet-";
#[cfg(test)]
pub const MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8-2bda32ec70b0";
const MODEL_FILES: [&str; 4] = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];
pub const MIN_SAMPLES: usize = 1600; // 0.1 s at 16 kHz
pub const MAX_SAMPLES: usize = 60 * 16000;
pub const MIN_BYTES: usize = MIN_SAMPLES * 2;
pub const MAX_BYTES: usize = MAX_SAMPLES * 2;
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone)]
pub struct VoiceInstall {
    pub model_dir: PathBuf,
    pub runtime_root: PathBuf,
}

#[derive(Debug, Clone, Copy)]
pub struct VoiceStatus {
    pub installed: bool,
    pub model: bool,
    pub runtime: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct VoiceError {
    pub(crate) status: StatusCode,
    pub(crate) outcome: &'static str,
    code: &'static str,
    message: String,
    recycle: bool,
}

impl VoiceError {
    fn body(&self) -> Value {
        json!({ "outcome": self.outcome, "code": self.code, "message": self.message })
    }

    fn not_installed() -> Self {
        Self {
            status: StatusCode::CONFLICT,
            outcome: "voice_not_installed",
            code: "voice_not_installed",
            message: "The Parakeet voice model is not installed. Run /gentle:voice once in gentle-shell to install it.".into(),
            recycle: false,
        }
    }

    fn empty() -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            outcome: "voice_audio_empty",
            code: "voice_audio_empty",
            message: "No audio was received (at least 0.1 s is required).".into(),
            recycle: false,
        }
    }

    fn invalid_audio() -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            outcome: "voice_invalid_audio",
            code: "voice_invalid_audio",
            message: "Audio must be 16-bit little-endian PCM at 16 kHz mono.".into(),
            recycle: false,
        }
    }

    fn too_long() -> Self {
        Self {
            status: StatusCode::PAYLOAD_TOO_LARGE,
            outcome: "voice_too_long",
            code: "voice_too_long",
            message: "Audio is too long (maximum 60 seconds).".into(),
            recycle: false,
        }
    }

    fn failed() -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            outcome: "voice_transcription_failed",
            code: "voice_transcription_failed",
            message: "Voice transcription failed.".into(),
            recycle: false,
        }
    }

    fn timeout() -> Self {
        Self {
            status: StatusCode::GATEWAY_TIMEOUT,
            outcome: "voice_timeout",
            code: "voice_timeout",
            message: "Voice transcription timed out.".into(),
            recycle: true,
        }
    }

    fn busy() -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            outcome: "voice_busy",
            code: "voice_busy",
            message: "Another transcription is already running.".into(),
            recycle: false,
        }
    }

    fn recycled(mut self) -> Self {
        self.recycle = true;
        self
    }
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|value| value.trim().to_string()).filter(|value| !value.is_empty())
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

/// Candidate voice roots in priority order. `voiceHome` is an explicit override (it is
/// authoritative, no fallback); otherwise the gentle-shell config home candidates and
/// both historical defaults are probed.
pub fn voice_roots(settings: &Settings) -> Vec<PathBuf> {
    let configured = settings.voice_home.trim();
    if !configured.is_empty() {
        return vec![PathBuf::from(configured)];
    }
    let mut roots = Vec::new();
    if let Some(prefix) = env_nonempty("GENTLE_SHELL_PREFIX") {
        roots.push(PathBuf::from(prefix).join("config").join("gentle-ai").join("voice"));
    }
    if let Some(config) = env_nonempty("GENTLE_SHELL_CONFIG_HOME") {
        roots.push(PathBuf::from(config).join("voice"));
    }
    if let Some(config) = env_nonempty("GENTLE_PI_CONFIG_HOME") {
        roots.push(PathBuf::from(&config).join("voice"));
        roots.push(PathBuf::from(config).join("gentle-ai").join("voice"));
    }
    if let Some(home) = home_dir() {
        roots.push(home.join(".gentle-shell").join("gentle-ai").join("voice"));
        roots.push(home.join(".pi").join("gentle-ai").join("voice"));
    }
    let mut unique = Vec::new();
    for root in roots {
        if !unique.contains(&root) {
            unique.push(root);
        }
    }
    unique
}

fn modified_time(path: &Path) -> SystemTime {
    std::fs::metadata(path).and_then(|metadata| metadata.modified()).unwrap_or(UNIX_EPOCH)
}

fn model_dir(root: &Path) -> Option<PathBuf> {
    let models = root.join("models");
    let entries = std::fs::read_dir(&models).ok()?;
    let mut candidates: Vec<(SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(MODEL_PREFIX))
                && MODEL_FILES.iter().all(|file| path.join(file).is_file())
        })
        .map(|path| (modified_time(&path), path))
        .collect();
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    candidates.into_iter().next().map(|(_, path)| path)
}

fn runtime_root(root: &Path) -> Option<PathBuf> {
    let runtime = root.join("runtime");
    let entries = std::fs::read_dir(&runtime).ok()?;
    let mut candidates: Vec<(SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("sherpa-onnx-"))
                && path.join("node_modules").join("sherpa-onnx-node").is_dir()
        })
        .map(|path| (modified_time(&path), path))
        .collect();
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    candidates.into_iter().next().map(|(_, path)| path)
}

pub fn status(settings: &Settings) -> VoiceStatus {
    let mut any_model = false;
    let mut any_runtime = false;
    for root in voice_roots(settings) {
        let has_model = model_dir(&root).is_some();
        let has_runtime = runtime_root(&root).is_some();
        any_model |= has_model;
        any_runtime |= has_runtime;
        if has_model && has_runtime {
            return VoiceStatus { installed: true, model: true, runtime: true };
        }
    }
    VoiceStatus { installed: false, model: any_model, runtime: any_runtime }
}

pub fn installation(settings: &Settings) -> Option<VoiceInstall> {
    for root in voice_roots(settings) {
        if let (Some(model_dir), Some(runtime_root)) = (model_dir(&root), runtime_root(&root)) {
            return Some(VoiceInstall { model_dir, runtime_root });
        }
    }
    None
}

async fn authenticate_device(state: &crate::AppState, headers: &HeaderMap) -> Result<String, Response> {
    let token = match crate::bearer_token(headers) {
        Ok(token) => token,
        Err((status, message)) => {
            return Err(crate::json_reply(status, json!({ "outcome": "unauthorized", "message": message })));
        }
    };
    match crate::authorize_device(state, token).await {
        Ok(device_id) => Ok(device_id),
        Err((status, message)) => {
            Err(crate::json_reply(status, json!({ "outcome": "unauthorized", "message": message })))
        }
    }
}

pub async fn status_local(State(state): State<crate::AppState>) -> Response {
    status_response(&state).await
}

pub async fn status_remote(State(state): State<crate::AppState>, headers: HeaderMap) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    status_response(&state).await
}

async fn status_response(state: &crate::AppState) -> Response {
    let settings = state.settings.read().await.clone();
    let status = status(&settings);
    crate::json_reply(StatusCode::OK, json!({
        "installed": status.installed,
        "model": status.model,
        "runtime": status.runtime,
    }))
}

pub async fn transcribe_local(State(state): State<crate::AppState>, body: Bytes) -> Response {
    transcribe(state, body).await
}

pub async fn transcribe_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    transcribe(state, body).await
}

async fn transcribe(state: crate::AppState, body: Bytes) -> Response {
    let settings = state.settings.read().await.clone();
    let Some(install) = installation(&settings) else {
        let error = VoiceError::not_installed();
        return crate::json_reply(error.status, error.body());
    };
    if body.len() > MAX_BYTES {
        let error = VoiceError::too_long();
        return crate::json_reply(error.status, error.body());
    }
    if body.len() % 2 != 0 {
        let error = VoiceError::invalid_audio();
        return crate::json_reply(error.status, error.body());
    }
    if body.len() < MIN_BYTES {
        let error = VoiceError::empty();
        return crate::json_reply(error.status, error.body());
    }
    let mut runtime = match state.voice.try_lock() {
        Ok(runtime) => runtime,
        Err(_) => {
            let error = VoiceError::busy();
            return crate::json_reply(error.status, error.body());
        }
    };
    match runtime.transcribe(&state, &install, &body, TRANSCRIBE_TIMEOUT).await {
        Ok(text) => crate::json_reply(StatusCode::OK, json!({ "text": text })),
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

struct HelperFailure {
    error: VoiceError,
    recycle: bool,
    retry: bool,
}

impl HelperFailure {
    fn retryable() -> Self {
        Self { error: VoiceError::failed().recycled(), recycle: true, retry: true }
    }

    fn broken() -> Self {
        Self { error: VoiceError::failed().recycled(), recycle: true, retry: false }
    }
}

struct VoiceHelper {
    install_key: (PathBuf, PathBuf),
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    helper_path: PathBuf,
}

impl VoiceHelper {
    async fn start(state: &crate::AppState, install: &VoiceInstall) -> Result<Self, VoiceError> {
        let helper_path = state.temp_root.join(format!("voice-helper-{}.cjs", uuid::Uuid::new_v4().simple()));
        if let Err(error) = tokio::fs::create_dir_all(&state.temp_root).await {
            tracing::warn!(%error, "could not create voice temp dir");
            return Err(VoiceError::failed());
        }
        if let Err(error) = tokio::fs::write(&helper_path, include_str!("voice_transcribe.cjs")).await {
            tracing::warn!(%error, "could not write voice helper");
            return Err(VoiceError::failed());
        }
        let node = env_nonempty("GENTLE_COMPANION_VOICE_NODE").unwrap_or_else(|| "node".to_string());
        let mut command = Command::new(node);
        command
            .arg(&helper_path)
            .arg("--model-dir")
            .arg(&install.model_dir)
            .arg("--runtime-root")
            .arg(&install.runtime_root);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                tracing::warn!(%error, "could not start voice helper");
                let _ = tokio::fs::remove_file(&helper_path).await;
                return Err(VoiceError::failed());
            }
        };
        let Some(stdin) = child.stdin.take() else {
            let _ = tokio::fs::remove_file(&helper_path).await;
            return Err(VoiceError::failed());
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = tokio::fs::remove_file(&helper_path).await;
            return Err(VoiceError::failed());
        };
        Ok(Self {
            install_key: (install.model_dir.clone(), install.runtime_root.clone()),
            child,
            stdin,
            stdout: BufReader::new(stdout),
            helper_path,
        })
    }

    async fn transcribe(&mut self, id: u32, pcm: &[u8], timeout: Duration) -> Result<String, HelperFailure> {
        if let Ok(Some(_)) = self.child.try_wait() {
            return Err(HelperFailure::retryable());
        }
        let mut frame = Vec::with_capacity(8 + pcm.len());
        frame.extend_from_slice(&id.to_le_bytes());
        frame.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        frame.extend_from_slice(pcm);
        if let Err(error) = self.stdin.write_all(&frame).await {
            tracing::warn!(%error, "voice helper write failed");
            return Err(HelperFailure::retryable());
        }
        if let Err(error) = self.stdin.flush().await {
            tracing::warn!(%error, "voice helper flush failed");
            return Err(HelperFailure::retryable());
        }
        let mut line = String::new();
        match tokio::time::timeout(timeout, self.stdout.read_line(&mut line)).await {
            Ok(Ok(0)) => Err(HelperFailure::retryable()),
            Ok(Ok(_)) => {
                let parsed = serde_json::from_str::<Value>(line.trim()).ok();
                let Some(Value::Object(object)) = parsed else {
                    tracing::warn!("voice helper returned no JSON");
                    return Err(HelperFailure::broken());
                };
                if object.get("id").and_then(Value::as_u64) != Some(id as u64) {
                    tracing::warn!("voice helper answered a different request id");
                    return Err(HelperFailure::broken());
                }
                match object.get("ok").and_then(Value::as_bool) {
                    Some(true) => Ok(object.get("text").and_then(Value::as_str).unwrap_or("").to_string()),
                    Some(false) => {
                        let code = object.get("code").and_then(Value::as_str).unwrap_or("internal");
                        tracing::warn!(code, "voice helper reported an error");
                        Err(HelperFailure {
                            error: match code {
                                "empty-audio" => VoiceError::empty(),
                                "too-long" => VoiceError::too_long(),
                                "invalid-audio" => VoiceError::invalid_audio(),
                                _ => VoiceError::failed(),
                            },
                            recycle: false,
                            retry: false,
                        })
                    }
                    None => Err(HelperFailure::broken()),
                }
            }
            Ok(Err(error)) => {
                tracing::warn!(%error, "voice helper read failed");
                Err(HelperFailure::retryable())
            }
            Err(_) => Err(HelperFailure {
                error: VoiceError::timeout(),
                recycle: true,
                retry: false,
            }),
        }
    }

    async fn shutdown(mut self) {
        let _ = self.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
        let _ = tokio::fs::remove_file(&self.helper_path).await;
    }
}

impl Drop for VoiceHelper {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        let _ = std::fs::remove_file(&self.helper_path);
    }
}

/// One persistent helper process per daemon. The helper loads the model once and
/// answers framed requests; it is restarted after a crash, after a timeout, or when
/// the installed model/runtime changes.
pub(crate) struct VoiceRuntime {
    helper: Option<VoiceHelper>,
    next_id: u32,
    last_activity: tokio::time::Instant,
    generation: u64,
}

impl VoiceRuntime {
    pub fn new() -> Self {
        Self { helper: None, next_id: 1, last_activity: tokio::time::Instant::now(), generation: 0 }
    }

    pub async fn transcribe(
        &mut self,
        state: &crate::AppState,
        install: &VoiceInstall,
        pcm: &[u8],
        timeout: Duration,
    ) -> Result<String, VoiceError> {
        let result = self.transcribe_inner(state, install, pcm, timeout).await;
        self.last_activity = tokio::time::Instant::now();
        self.generation = self.generation.wrapping_add(1);
        if self.helper.is_some() {
            let idle_seconds = state.settings.read().await.voice_helper_idle_seconds;
            if idle_seconds > 0 {
                self.spawn_idle_timer(state, idle_seconds);
            }
        }
        result
    }

    async fn transcribe_inner(
        &mut self,
        state: &crate::AppState,
        install: &VoiceInstall,
        pcm: &[u8],
        timeout: Duration,
    ) -> Result<String, VoiceError> {
        let install_key = (install.model_dir.clone(), install.runtime_root.clone());
        if self.helper.as_ref().is_some_and(|helper| helper.install_key != install_key) {
            self.shutdown().await;
        }
        for attempt in 0..2 {
            if self.helper.is_none() {
                match VoiceHelper::start(state, install).await {
                    Ok(helper) => self.helper = Some(helper),
                    Err(error) => return Err(error),
                }
            }
            let id = self.next_id;
            self.next_id = self.next_id.wrapping_add(1);
            let result = self.helper.as_mut().expect("helper started").transcribe(id, pcm, timeout).await;
            match result {
                Ok(text) => return Ok(text),
                Err(failure) => {
                    if failure.recycle {
                        self.shutdown().await;
                    }
                    if failure.retry && attempt == 0 {
                        continue;
                    }
                    return Err(failure.error);
                }
            }
        }
        Err(VoiceError::failed())
    }

    pub async fn shutdown(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if let Some(helper) = self.helper.take() {
            helper.shutdown().await;
        }
    }

    /// Re-arm or cancel idle eviction after the setting changes.
    pub async fn reschedule_idle(&mut self, state: &crate::AppState, idle_seconds: u64) {
        self.generation = self.generation.wrapping_add(1);
        self.last_activity = tokio::time::Instant::now();
        if self.helper.is_some() && idle_seconds > 0 {
            self.spawn_idle_timer(state, idle_seconds);
        }
    }

    fn spawn_idle_timer(&self, state: &crate::AppState, idle_seconds: u64) {
        let generation = self.generation;
        let voice = state.voice.clone();
        let state = state.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(idle_seconds)).await;
            let current_idle = state.settings.read().await.voice_helper_idle_seconds;
            if current_idle == 0 || current_idle != idle_seconds {
                return;
            }
            let mut runtime = voice.lock().await;
            if runtime.generation != generation || runtime.helper.is_none() {
                return;
            }
            if runtime.last_activity.elapsed() < Duration::from_secs(idle_seconds) {
                return;
            }
            runtime.shutdown().await;
        });
    }

    pub fn helper_pid(&self) -> Option<u32> {
        self.helper.as_ref().and_then(|helper| helper.child.id())
    }
}

/// Test/measurement helper: run one transcription through the persistent runtime.
#[cfg(test)]
pub(crate) async fn transcribe_audio(
    state: &crate::AppState,
    install: &VoiceInstall,
    pcm: &[u8],
    timeout: Duration,
) -> Result<String, VoiceError> {
    let mut runtime = state.voice.lock().await;
    runtime.transcribe(state, install, pcm, timeout).await
}

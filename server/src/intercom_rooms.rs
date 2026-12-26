//! Gentle Intercom rooms (`rooms-v1`) for Gentle Companion, F1: read and observe.
//!
//! The daemon never reads the broker's files or speaks its socket. It runs the
//! `gentle-intercom` operator CLI one-shot with `--name <operator> --json` and normalizes
//! its JSON. Every invocation is serialized through [`AppState::intercom_lock`] because the
//! broker refuses a second live process with the same operator name.
//!
//! F1 exposes only the read paths (`GET /api/rooms`, `GET /api/rooms/{room}/entries`) and
//! the `rooms.update` / `intercom.update` signals; mutations belong to F2/F3.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use serde_json::{json, Map, Value};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::config::Settings;

pub const CLI_TIMEOUT: Duration = Duration::from_secs(8);
pub const POLL_INTERVAL: Duration = Duration::from_secs(8);
const ENSURE_BROKER_TIMEOUT_MS: &str = "10000";
const ENSURE_BROKER_WAIT: Duration = Duration::from_millis(12_000);
const BROKER_IDLE_SHUTDOWN_MS: &str = "300000";
const MAX_ROOM_NAME_LEN: usize = 64;
const MAX_OPERATOR_NAME_LEN: usize = 64;

/// Contract name rule: `[A-Za-z0-9._-]{1,64}`.
pub fn valid_operator_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_OPERATOR_NAME_LEN
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The broker's room-name rule (`isRoomName` in gentle-intercom): starts alphanumeric and
/// is 1..64 chars of letters, digits, `.`, `_` or `-`. Validating here keeps a room name
/// from looking like a CLI flag and matches what the broker accepts.
pub fn valid_room_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else { return false };
    name.len() <= MAX_ROOM_NAME_LEN
        && first.is_ascii_alphanumeric()
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Validate and normalize the configured operators and active operator.
pub fn validate_operators(operators: &[String], active: &str) -> Result<(Vec<String>, String), String> {
    if operators.is_empty() {
        return Err("At least one intercom operator is required.".into());
    }
    let mut normalized = Vec::new();
    for raw in operators {
        let name = raw.trim().to_string();
        if !valid_operator_name(&name) {
            return Err(format!(
                "Intercom operator names must be 1-64 characters of letters, digits, '.', '_' or '-' (got {raw:?})."
            ));
        }
        if normalized.contains(&name) {
            return Err(format!("Duplicate intercom operator: {name}"));
        }
        normalized.push(name);
    }
    let active = active.trim().to_string();
    if !normalized.contains(&active) {
        return Err("Intercom operator must be one of intercomOperators.".into());
    }
    Ok((normalized, active))
}

#[derive(Debug, Clone)]
pub struct IntercomError {
    pub status: StatusCode,
    pub outcome: &'static str,
    pub code: Option<String>,
    pub message: String,
    pub reason: Option<String>,
    extra: Option<Value>,
}

impl IntercomError {
    fn new(status: StatusCode, outcome: &'static str, code: Option<&str>, message: impl Into<String>) -> Self {
        Self { status, outcome, code: code.map(str::to_string), message: message.into(), reason: None, extra: None }
    }

    pub fn body(&self) -> Value {
        let mut body = json!({ "outcome": self.outcome, "message": self.message });
        if let Some(code) = &self.code {
            body["code"] = json!(code);
        }
        if let Some(reason) = &self.reason {
            body["reason"] = json!(reason);
        }
        if let Some(Value::Object(extra)) = &self.extra {
            for (key, value) in extra {
                if !body.as_object().is_some_and(|object| object.contains_key(key.as_str())) {
                    body[key] = value.clone();
                }
            }
        }
        body
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "bad_request", Some("bad_request"), message)
    }

    fn failed_body(message: &str) -> Value {
        Self::new(StatusCode::BAD_GATEWAY, "intercom_failed", Some("intercom_failed"), message).body()
    }

    fn operator_not_configured(name: &str) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "operator_not_configured",
            Some("operator_not_configured"),
            format!("Operator {name:?} is not configured."),
        )
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "intercom_unavailable", Some("E_CONNECTION"), message)
    }
}

fn from_cli_error(value: &Value) -> IntercomError {
    let code = value.get("code").and_then(Value::as_str).map(str::to_string);
    let reason = value.get("reason").and_then(Value::as_str).map(str::to_string);
    let message = value
        .get("error")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| reason.clone())
        .unwrap_or_else(|| "gentle-intercom failed.".to_string());
    let (status, outcome) = match code.as_deref() {
        Some("E_ROOM_FORBIDDEN") => (StatusCode::FORBIDDEN, "room_forbidden"),
        Some("E_ROOM_NOT_FOUND") => (StatusCode::NOT_FOUND, "room_not_found"),
        Some("E_ROOM_INVALID" | "E_ROOM_REF" | "E_USAGE" | "E_INVALID") => (StatusCode::BAD_REQUEST, "room_invalid"),
        Some("E_ROOM_DUPLICATE") => (StatusCode::CONFLICT, "room_duplicate"),
        Some("E_ROOM_LAST_ADMIN") => (StatusCode::CONFLICT, "room_last_admin"),
        Some("E_ROOM_REFUSED") => (StatusCode::CONFLICT, "room_refused"),
        Some("E_ROOM_UNSUPPORTED") => (StatusCode::NOT_IMPLEMENTED, "room_unsupported"),
        Some("E_CONNECTION") => (StatusCode::SERVICE_UNAVAILABLE, "intercom_unavailable"),
        Some("room_host_offline") if value.get("queued").and_then(Value::as_bool) == Some(true) => {
            (StatusCode::ACCEPTED, "room_host_offline")
        }
        Some("room_host_offline") => (StatusCode::SERVICE_UNAVAILABLE, "room_host_offline"),
        Some("E_ROOM_TIMEOUT") => (StatusCode::GATEWAY_TIMEOUT, "room_timeout"),
        _ => (StatusCode::BAD_GATEWAY, "intercom_failed"),
    };
    let mut extra = Map::new();
    for field in ["queued", "requestId", "room", "host", "delivered", "confirmed"] {
        if let Some(value) = value.get(field) {
            extra.insert(field.to_string(), value.clone());
        }
    }
    let extra = if extra.is_empty() { None } else { Some(Value::Object(extra)) };
    IntercomError { status, outcome, code, message, reason, extra }
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|value| value.trim().to_string()).filter(|value| !value.is_empty())
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|path| !path.as_os_str().is_empty())
}

/// The agent dir the daemon passes to the CLI. Explicit Pi/gentle-shell env wins; when
/// neither is set we return `None` so the CLI keeps its own default
/// (`~/.gentle-shell/agent`) instead of being pointed at companion's historical `.pi/agent`.
fn explicit_agent_dir() -> Option<PathBuf> {
    env_path("GENTLE_PI_AGENT_HOME").or_else(|| env_path("PI_CODING_AGENT_DIR"))
}

/// Effective agent dir for checking the broker socket and the installed CLI package.
fn effective_agent_dir() -> Option<PathBuf> {
    explicit_agent_dir().or_else(|| {
        env_path("HOME")
            .or_else(|| env_path("USERPROFILE"))
            .map(|home| home.join(".gentle-shell").join("agent"))
    })
}

#[derive(Debug, Clone)]
enum CliProgram {
    Executable(PathBuf),
    NodeScript(PathBuf),
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        for suffix in ["exe", "cmd", "bat"] {
            let candidate = dir.join(format!("{name}.{suffix}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn resolve_cli_override(raw: &str) -> Option<CliProgram> {
    let path = PathBuf::from(raw);
    let looks_like_script = raw.ends_with(".mjs") || raw.ends_with(".js");
    let has_separator = raw.contains('/') || raw.contains('\\');
    if has_separator || looks_like_script {
        if !path.is_file() {
            return None;
        }
        return Some(if looks_like_script { CliProgram::NodeScript(path) } else { CliProgram::Executable(path) });
    }
    find_on_path(raw).map(CliProgram::Executable)
}

/// Resolution order: `GENTLE_INTERCOM_CLI`, agent-home install (`.bin/gentle-intercom`,
/// then `node .../src/cli.mjs`), then `gentle-intercom` on `PATH`. An explicit
/// `GENTLE_INTERCOM_CLI` that does not resolve is authoritative (no silent fallback).
fn resolve_cli() -> Option<CliProgram> {
    if let Some(raw) = env_nonempty("GENTLE_INTERCOM_CLI") {
        return resolve_cli_override(&raw);
    }
    if let Some(agent) = effective_agent_dir() {
        let bin = agent.join("npm/node_modules/.bin/gentle-intercom");
        if bin.is_file() {
            return Some(CliProgram::Executable(bin));
        }
        for relative in ["npm/node_modules/gentle-intercom/src/cli.mjs", "npm/node_modules/gentle-intercom/cli.mjs"] {
            let path = agent.join(relative);
            if path.is_file() {
                return Some(CliProgram::NodeScript(path));
            }
        }
    }
    find_on_path("gentle-intercom").map(CliProgram::Executable)
}

fn broker_socket_exists() -> bool {
    #[cfg(unix)]
    {
        effective_agent_dir()
            .map(|dir| dir.join("gentle-intercom").join("broker.sock").exists())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        // Windows uses a named pipe; there is no cheap filesystem probe, so the CLI
        // resolution decides and a missing broker surfaces as E_CONNECTION on calls.
        true
    }
}

/// `available` in `/api/context`: CLI resolvable. The broker is started on demand by
/// [`ensure_broker`], so a missing socket does not make rooms unavailable.
pub fn available() -> bool {
    resolve_cli().is_some()
}

pub fn context_json(settings: &Settings) -> Value {
    json!({
        "available": available(),
        "operators": settings.intercom_operators,
        "defaultOperator": settings.intercom_operator,
        "federatedSession": settings.intercom_federated_session,
        "gateways": settings.intercom_gateways,
        "gatewaySession": settings.intercom_gateway_session,
        "gatewayMode": settings.intercom_gateway_mode,
        "gatewayOperator": settings.intercom_gateway_operator,
        "gatewayPeers": settings.intercom_gateway_peers,
    })
}

fn resolve_operator(settings: &Settings, requested: Option<&str>) -> Result<String, IntercomError> {
    match requested {
        Some(name) => {
            if settings.intercom_operators.iter().any(|operator| operator == name) {
                Ok(name.to_string())
            } else {
                Err(IntercomError::operator_not_configured(name))
            }
        }
        None => Ok(settings.intercom_operator.clone()),
    }
}

fn host_from_query(query: &HashMap<String, String>) -> Option<&str> {
    query.get("host").map(String::as_str).filter(|value| !value.trim().is_empty())
}

fn host_from_body(object: &Map<String, Value>) -> Result<Option<String>, IntercomError> {
    match object.get("host") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(host)) if !host.trim().is_empty() => Ok(Some(host.clone())),
        _ => Err(IntercomError::bad_request("host must be a non-empty string.")),
    }
}

/// Resolve a configured gateway and the virtual federated session used as `--as`.
async fn federated_scope(
    state: &crate::AppState,
    settings: &Settings,
    host: Option<&str>,
) -> Result<Option<(String, String)>, IntercomError> {
    let Some(host) = host else { return Ok(None) };
    let gateway = crate::intercom_federation::gateway_for_host(settings, host)
        .map_err(IntercomError::bad_request)?
        .ok_or_else(|| {
            IntercomError::new(
                StatusCode::BAD_REQUEST,
                "gateway_not_configured",
                Some("gateway_not_configured"),
                format!("Gateway {host:?} is not configured in intercomGateways."),
            )
        })?;
    let session = settings.intercom_federated_session.trim().to_string();
    if !crate::intercom_federation::valid_session_id(&session) {
        return Err(IntercomError::new(
            StatusCode::BAD_REQUEST,
            "federated_session_invalid",
            Some("federated_session_invalid"),
            "intercomFederatedSession must be 1-64 characters of letters, digits, '-' or '_'.",
        ));
    }
    if state.sessions.read().await.contains_key(&session) {
        return Err(IntercomError::new(
            StatusCode::CONFLICT,
            "federated_session_conflict",
            Some("federated_session_conflict"),
            format!("intercomFederatedSession {session:?} collides with a live session."),
        ));
    }
    Ok(Some((gateway.host, session)))
}

fn with_scope_fields(mut payload: Value, value: &Value) -> Value {
    if let Some(host) = value.get("host") {
        payload["host"] = host.clone();
    }
    if let Some(federated) = value.get("federated") {
        payload["federated"] = federated.clone();
    }
    if let Some(cached) = value.get("cached") {
        payload["cached"] = cached.clone();
    }
    payload
}

fn parse_query_u64(query: &HashMap<String, String>, key: &str) -> Result<Option<u64>, IntercomError> {
    let Some(raw) = query.get(key) else { return Ok(None) };
    if raw.is_empty() || !raw.chars().all(|c| c.is_ascii_digit()) {
        return Err(IntercomError::bad_request(format!("{key} must be a non-negative whole number.")));
    }
    raw.parse::<u64>()
        .map(Some)
        .map_err(|_| IntercomError::bad_request(format!("{key} is too large.")))
}

fn apply_child_env(cmd: &mut Command) {
    if let Some(dir) = explicit_agent_dir() {
        cmd.env("PI_CODING_AGENT_DIR", dir);
    } else {
        // Let the CLI use its own default (`~/.gentle-shell/agent`), not companion's `.pi/agent`.
        cmd.env_remove("PI_CODING_AGENT_DIR");
    }
    // The federated CLI talks back to this daemon for /api/federation/inbox and the
    // federation send proxies; use the address this process actually bound.
    cmd.env("PI_COMPANION_ADMIN_ADDR", crate::local_addr());
}

fn cli_command(program: &CliProgram) -> Command {
    match program {
        CliProgram::Executable(path) => Command::new(path),
        CliProgram::NodeScript(path) => {
            let mut command = Command::new("node");
            command.arg(path);
            command
        }
    }
}

fn missing_cli() -> IntercomError {
    IntercomError::unavailable(
        "gentle-intercom CLI was not found. Install gentle-intercom or set GENTLE_INTERCOM_CLI.",
    )
}

/// Start the local intercom broker on demand with the CLI's own spawner/lock. The
/// longer idle shutdown lets a node without Pi sessions keep the broker between
/// `/api/rooms` requests instead of respawning it every 5 seconds.
async fn ensure_broker(program: &CliProgram) -> Result<(), IntercomError> {
    let mut command = cli_command(program);
    command
        .arg("ensure-broker")
        .arg("--json")
        .arg("--timeout-ms")
        .arg(ENSURE_BROKER_TIMEOUT_MS);
    apply_child_env(&mut command);
    command.env("GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS", BROKER_IDLE_SHUTDOWN_MS);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = command.spawn().map_err(|error| {
        IntercomError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "intercom_unavailable",
            Some("E_CONNECTION"),
            format!("Could not start gentle-intercom ensure-broker: {error}"),
        )
    })?;
    let output = match tokio::time::timeout(ENSURE_BROKER_WAIT, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return Err(IntercomError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "intercom_unavailable",
                Some("E_CONNECTION"),
                format!("gentle-intercom ensure-broker could not be read: {error}"),
            ));
        }
        Err(_) => {
            return Err(IntercomError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "intercom_unavailable",
                Some("E_TIMEOUT"),
                "gentle-intercom broker did not start within 10 seconds.",
            ));
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    match serde_json::from_str::<Value>(stdout.trim()).ok() {
        Some(Value::Object(object)) if object.get("ok").and_then(Value::as_bool) == Some(true) => Ok(()),
        Some(Value::Object(object)) if object.get("ok").and_then(Value::as_bool) == Some(false) => {
            let code = object.get("code").and_then(Value::as_str).unwrap_or("E_CONNECTION").to_string();
            let message = object
                .get("error")
                .and_then(Value::as_str)
                .or_else(|| object.get("reason").and_then(Value::as_str))
                .map(str::to_string)
                .unwrap_or_else(|| "gentle-intercom broker could not be started.".to_string());
            Err(IntercomError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "intercom_unavailable",
                Some(&code),
                message,
            ))
        }
        _ => {
            let message = if !stderr.trim().is_empty() {
                stderr.trim().to_string()
            } else if !stdout.trim().is_empty() {
                stdout.trim().to_string()
            } else {
                "gentle-intercom ensure-broker returned no JSON.".to_string()
            };
            Err(IntercomError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "intercom_unavailable",
                Some("E_CONNECTION"),
                message,
            ))
        }
    }
}

/// Runs the gateway helper (`room gateway-apply`) once: the CLI prints one JSON object on
/// stdout and exits 0 on success, 1 with `{ok:false, code, error}` on failure. No `--json`
/// is passed; the helper always answers JSON.
pub async fn run_gateway_apply(
    lock: &Mutex<()>,
    operator: &str,
    remote_participant: &str,
    envelope_file: &std::path::Path,
) -> Result<Value, IntercomError> {
    let _guard = lock.lock().await;
    let program = resolve_cli().ok_or_else(missing_cli)?;
    let mut command = cli_command(&program);
    command
        .arg("room")
        .arg("gateway-apply")
        .arg("--remote-participant")
        .arg(remote_participant)
        .arg("--envelope-file")
        .arg(envelope_file)
        .arg("--name")
        .arg(operator);
    apply_child_env(&mut command);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = command.spawn().map_err(|error| {
        IntercomError::new(
            StatusCode::BAD_GATEWAY,
            "intercom_failed",
            Some("E_CONNECTION"),
            format!("Could not start gentle-intercom gateway-apply: {error}"),
        )
    })?;
    let output = match tokio::time::timeout(CLI_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return Err(IntercomError::new(
                StatusCode::BAD_GATEWAY,
                "intercom_failed",
                Some("E_CONNECTION"),
                format!("gentle-intercom gateway-apply could not be read: {error}"),
            ));
        }
        Err(_) => {
            return Err(IntercomError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "intercom_timeout",
                Some("E_TIMEOUT"),
                "gentle-intercom gateway-apply did not answer in time.",
            ));
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    match serde_json::from_str::<Value>(stdout.trim()).ok() {
        Some(Value::Object(object)) if object.get("ok").and_then(Value::as_bool) == Some(true) => Ok(Value::Object(object)),
        Some(Value::Object(object)) if object.get("ok").and_then(Value::as_bool) == Some(false) => {
            let code = object.get("code").and_then(Value::as_str).unwrap_or("E_ROOM_INVALID").to_string();
            let message = object
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| "gateway-apply failed".to_string());
            Err(IntercomError::new(StatusCode::BAD_GATEWAY, "gateway_apply_failed", Some(&code), message))
        }
        _ => {
            let message = if !stderr.trim().is_empty() {
                stderr.trim().to_string()
            } else if !stdout.trim().is_empty() {
                stdout.trim().to_string()
            } else {
                "gentle-intercom gateway-apply returned no JSON.".to_string()
            };
            Err(IntercomError::new(StatusCode::BAD_GATEWAY, "gateway_apply_failed", Some("E_ROOM_INVALID"), message))
        }
    }
}

pub async fn run_room_cli(lock: &Mutex<()>, operator: &str, args: &[String]) -> Result<Value, IntercomError> {
    run_room_cli_scoped(lock, operator, args, None, None).await
}

pub async fn run_room_cli_scoped(
    lock: &Mutex<()>,
    operator: &str,
    args: &[String],
    host: Option<&str>,
    origin: Option<&str>,
) -> Result<Value, IntercomError> {
    let _guard = lock.lock().await;
    let program = resolve_cli().ok_or_else(missing_cli)?;
    let mut ensured = false;
    #[cfg(unix)]
    if !broker_socket_exists() {
        ensure_broker(&program).await?;
        ensured = true;
    }
    match run_room_cli_program(&program, operator, args, CLI_TIMEOUT, host, origin).await {
        Err(error) if error.code.as_deref() == Some("E_CONNECTION") && !ensured => {
            ensure_broker(&program).await?;
            run_room_cli_program(&program, operator, args, CLI_TIMEOUT, host, origin).await
        }
        other => other,
    }
}

pub(crate) async fn run_room_cli_with_timeout(
    lock: &Mutex<()>,
    operator: &str,
    args: &[String],
    timeout: Duration,
) -> Result<Value, IntercomError> {
    let _guard = lock.lock().await;
    let program = resolve_cli().ok_or_else(missing_cli)?;
    run_room_cli_program(&program, operator, args, timeout, None, None).await
}

async fn run_room_cli_program(
    program: &CliProgram,
    operator: &str,
    args: &[String],
    timeout: Duration,
    host: Option<&str>,
    origin: Option<&str>,
) -> Result<Value, IntercomError> {
    let mut command = cli_command(program);
    command.arg("room");
    for arg in args {
        command.arg(arg);
    }
    if let Some(host) = host {
        command.arg("--host").arg(host);
        if let Some(origin) = origin {
            command.arg("--as").arg(origin);
        }
    }
    command.arg("--name").arg(operator).arg("--json");
    apply_child_env(&mut command);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = command.spawn().map_err(|error| {
        IntercomError::new(
            StatusCode::BAD_GATEWAY,
            "intercom_failed",
            None,
            format!("Could not start gentle-intercom: {error}"),
        )
    })?;
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return Err(IntercomError::new(
                StatusCode::BAD_GATEWAY,
                "intercom_failed",
                None,
                format!("gentle-intercom could not be read: {error}"),
            ));
        }
        Err(_) => {
            return Err(IntercomError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "intercom_timeout",
                None,
                format!("gentle-intercom did not answer within {} seconds.", timeout.as_secs_f32()),
            ));
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let trimmed = stdout.trim();
    let parsed = serde_json::from_str::<Value>(trimmed).ok();
    match parsed {
        Some(Value::Object(mut object)) => {
            let ok = object.get("ok").and_then(Value::as_bool);
            match ok {
                Some(true) => {
                    object.remove("ok");
                    Ok(Value::Object(object))
                }
                Some(false) => Err(from_cli_error(&Value::Object(object))),
                None => Err(IntercomError::new(
                    StatusCode::BAD_GATEWAY,
                    "intercom_failed",
                    None,
                    if stderr.trim().is_empty() {
                        "gentle-intercom returned JSON without an ok field.".to_string()
                    } else {
                        stderr.trim().to_string()
                    },
                )),
            }
        }
        _ => {
            let message = if !stderr.trim().is_empty() {
                stderr.trim().to_string()
            } else if !trimmed.is_empty() {
                trimmed.to_string()
            } else {
                format!(
                    "gentle-intercom exited with {} and returned no JSON.",
                    output.status.code().map(|code| code.to_string()).unwrap_or_else(|| "a signal".to_string())
                )
            };
            Err(IntercomError::new(StatusCode::BAD_GATEWAY, "intercom_failed", None, message))
        }
    }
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

pub async fn list_rooms_local(
    State(state): State<crate::AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    list_rooms(state, query).await
}

pub async fn list_rooms_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    list_rooms(state, query).await
}

async fn list_rooms(state: crate::AppState, query: HashMap<String, String>) -> Response {
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let args = vec!["list".to_string()];
    if let Some(host) = host_from_query(&query) {
        let scope = match federated_scope(&state, &settings, Some(host)).await {
            Ok(scope) => scope,
            Err(error) => return crate::json_reply(error.status, error.body()),
        };
        let (host, origin) = scope.expect("host scope");
        return match run_room_cli_scoped(&state.intercom_lock, &operator, &args, Some(&host), Some(&origin)).await {
            Ok(value) => {
                let rooms = value.get("rooms").cloned().unwrap_or_else(|| json!([]));
                let mut payload = json!({ "rooms": rooms, "host": host, "federated": true });
                if let Some(cached) = value.get("cached") { payload["cached"] = cached.clone(); }
                crate::json_reply(StatusCode::OK, payload)
            }
            Err(error) => crate::json_reply(error.status, error.body()),
        };
    }
    let local_value = match run_room_cli(&state.intercom_lock, &operator, &args).await {
        Ok(value) => value,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let rooms = local_value.get("rooms").cloned().unwrap_or_else(|| json!([]));
    if query.get("include").map(String::as_str) != Some("federated") {
        return crate::json_reply(StatusCode::OK, json!({ "rooms": rooms }));
    }
    let mut federated = Vec::new();
    for raw_gateway in &settings.intercom_gateways {
        let host = match crate::intercom_federation::parse_gateway(raw_gateway) {
            Ok(gateway) => gateway.host,
            Err(error) => {
                federated.push(json!({ "host": raw_gateway, "ok": false, "code": "gateway_invalid", "error": error }));
                continue;
            }
        };
        let scope = match federated_scope(&state, &settings, Some(&host)).await {
            Ok(Some(scope)) => scope,
            Ok(None) => continue,
            Err(error) => {
                federated.push(json!({ "host": host, "ok": false, "code": error.code, "error": error.message }));
                continue;
            }
        };
        match run_room_cli_scoped(&state.intercom_lock, &operator, &args, Some(&scope.0), Some(&scope.1)).await {
            Ok(value) => {
                let rooms = value.get("rooms").cloned().unwrap_or_else(|| json!([]));
                federated.push(json!({ "host": host, "ok": true, "rooms": rooms }));
            }
            Err(error) => {
                let mut entry = json!({ "host": host, "ok": false, "code": error.code, "error": error.message });
                if let Some(Value::Object(extra)) = &error.extra {
                    if let Some(object) = entry.as_object_mut() {
                        for (key, value) in extra {
                            object.entry(key.clone()).or_insert_with(|| value.clone());
                        }
                    }
                }
                federated.push(entry);
            }
        }
    }
    crate::json_reply(StatusCode::OK, json!({ "rooms": rooms, "federated": federated }))
}

pub async fn entries_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    entries(state, room, query).await
}

pub async fn entries_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    entries(state, room, query).await
}

async fn entries(state: crate::AppState, room: String, query: HashMap<String, String>) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let since = match parse_query_u64(&query, "since") {
        Ok(value) => value.unwrap_or(0),
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let limit = match parse_query_u64(&query, "limit") {
        Ok(value) => value.unwrap_or(50),
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    if !(1..=200).contains(&limit) {
        return crate::json_reply(
            StatusCode::BAD_REQUEST,
            IntercomError::bad_request("limit must be between 1 and 200.").body(),
        );
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let scope = match federated_scope(&state, &settings, host_from_query(&query)).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let args = vec![
        "read".to_string(),
        room.clone(),
        "--since".to_string(),
        since.to_string(),
        "--limit".to_string(),
        limit.to_string(),
    ];
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            let entries = value.get("entries").cloned().unwrap_or_else(|| json!([]));
            let next_seq = value.get("nextSeq").cloned().unwrap_or_else(|| json!(0));
            let room_name = value.get("room").and_then(Value::as_str).map(str::to_string).unwrap_or(room);
            let payload = with_scope_fields(json!({ "room": room_name, "entries": entries, "nextSeq": next_seq }), &value);
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

fn parse_body_object(body: &Bytes, allow_empty: bool) -> Result<Map<String, Value>, IntercomError> {
    if body.is_empty() {
        if allow_empty {
            return Ok(Map::new());
        }
        return Err(IntercomError::bad_request("Body must be a JSON object."));
    }
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Err(IntercomError::bad_request("Body must be a JSON object.")),
        Err(error) => Err(IntercomError::bad_request(format!("Invalid JSON body: {error}"))),
    }
}

fn optional_string_field(object: &Map<String, Value>, key: &str) -> Result<Option<String>, IntercomError> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(IntercomError::bad_request(format!("{key} must be a string."))),
    }
}

const MAX_ATTACHMENTS: usize = 5;
const MAX_ATTACHMENT_CONTENT_BYTES: usize = 65_536;
const MAX_ATTACHMENT_TOTAL_BYTES: usize = 204_800;
const ATTACHMENT_TYPES: [&str; 3] = ["file", "snippet", "context"];
const ATTACHMENT_KEYS: [&str; 5] = ["type", "name", "content", "language", "sha256"];

#[derive(Debug)]
struct EntryInput {
    kind: String,
    text: String,
    topic: Option<String>,
    reply_to: Option<String>,
    basis: Option<Vec<String>>,
    supersedes: Option<String>,
    no_wake: bool,
    attachments: Option<Vec<Value>>,
}

/// Validate the optional `attachments` array with the same limits the broker and CLI
/// enforce: max 5 inline attachments, 64 KiB each, 200 KiB total.
fn parse_attachments(object: &Map<String, Value>) -> Result<Option<Vec<Value>>, IntercomError> {
    let items = match object.get("attachments") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(IntercomError::bad_request("attachments must be a list.")),
    };
    if items.is_empty() {
        return Ok(None);
    }
    if items.len() > MAX_ATTACHMENTS {
        return Err(IntercomError::bad_request(format!("attachments may hold at most {MAX_ATTACHMENTS} items.")));
    }
    let mut total = 0usize;
    let mut normalized = Vec::with_capacity(items.len());
    for item in items {
        let Some(fields) = item.as_object() else {
            return Err(IntercomError::bad_request("each attachment must be an object."));
        };
        for key in fields.keys() {
            if !ATTACHMENT_KEYS.contains(&key.as_str()) {
                return Err(IntercomError::bad_request(format!("unknown attachment field: {key}")));
            }
        }
        let kind = match fields.get("type") {
            Some(Value::String(kind)) if ATTACHMENT_TYPES.contains(&kind.as_str()) => kind.clone(),
            _ => return Err(IntercomError::bad_request("attachment type must be \"file\", \"snippet\" or \"context\".")),
        };
        let name = match fields.get("name") {
            Some(Value::String(name)) if !name.trim().is_empty() && name.chars().count() <= 200 => name.clone(),
            _ => return Err(IntercomError::bad_request("attachment name is required and must be 1-200 characters.")),
        };
        let content = match fields.get("content") {
            Some(Value::String(content)) if content.len() <= MAX_ATTACHMENT_CONTENT_BYTES => content.clone(),
            Some(Value::String(_)) => {
                return Err(IntercomError::bad_request("attachment content must be at most 65536 bytes."))
            }
            _ => return Err(IntercomError::bad_request("attachment content must be a string.")),
        };
        total += content.len();
        if total > MAX_ATTACHMENT_TOTAL_BYTES {
            return Err(IntercomError::bad_request("attachments content total must be at most 204800 bytes."));
        }
        let mut clean = Map::new();
        clean.insert("type".into(), json!(kind));
        clean.insert("name".into(), json!(name));
        clean.insert("content".into(), json!(content));
        if let Some(language) = fields.get("language").filter(|value| !value.is_null()) {
            match language {
                Value::String(language) if language.chars().count() <= 64 => {
                    clean.insert("language".into(), json!(language));
                }
                _ => return Err(IntercomError::bad_request("attachment language must be a string of at most 64 characters.")),
            }
        }
        if let Some(sha) = fields.get("sha256").filter(|value| !value.is_null()) {
            match sha {
                Value::String(sha) if sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) => {
                    clean.insert("sha256".into(), json!(sha));
                }
                _ => return Err(IntercomError::bad_request("attachment sha256 must be 64 lowercase hex characters.")),
            }
        }
        normalized.push(Value::Object(clean));
    }
    Ok(Some(normalized))
}

fn parse_entry_input(object: &Map<String, Value>) -> Result<EntryInput, IntercomError> {
    let kind = match object.get("kind") {
        Some(Value::String(kind)) if matches!(kind.as_str(), "message" | "proposal" | "decision") => kind.clone(),
        _ => return Err(IntercomError::bad_request("kind must be \"message\", \"proposal\" or \"decision\".")),
    };
    let text = match object.get("text") {
        Some(Value::String(text)) if !text.trim().is_empty() => text.clone(),
        _ => return Err(IntercomError::bad_request("text is required and must not be empty.")),
    };
    let topic = optional_string_field(object, "topic")?;
    if let Some(topic) = &topic {
        if topic.trim().is_empty() {
            return Err(IntercomError::bad_request("topic must not be empty."));
        }
    }
    match kind.as_str() {
        "message" => {
            if topic.is_some() {
                return Err(IntercomError::bad_request("topic is only allowed for a proposal or a decision."));
            }
        }
        "proposal" => {
            if topic.is_none() {
                return Err(IntercomError::bad_request("topic is required for a proposal."));
            }
        }
        "decision" => {}
        _ => unreachable!(),
    }
    let reply_to = optional_string_field(object, "replyTo")?;
    if reply_to.as_deref().is_some_and(|value| value.trim().is_empty()) {
        return Err(IntercomError::bad_request("replyTo must not be empty."));
    }
    let basis = match object.get("basis") {
        None | Some(Value::Null) => None,
        Some(Value::Array(items)) => {
            let mut values = Vec::new();
            for item in items {
                match item {
                    Value::String(value) if !value.trim().is_empty() => values.push(value.clone()),
                    _ => return Err(IntercomError::bad_request("basis must be a list of non-empty entry ids.")),
                }
            }
            if kind != "decision" {
                return Err(IntercomError::bad_request("basis is only allowed on a decision."));
            }
            if values.is_empty() { None } else { Some(values) }
        }
        Some(_) => return Err(IntercomError::bad_request("basis must be a list of non-empty entry ids.")),
    };
    let supersedes = optional_string_field(object, "supersedes")?;
    if supersedes.is_some() && kind != "decision" {
        return Err(IntercomError::bad_request("supersedes is only allowed on a decision."));
    }
    if supersedes.as_deref().is_some_and(|value| value.trim().is_empty()) {
        return Err(IntercomError::bad_request("supersedes must not be empty."));
    }
    let no_wake = match object.get("noWake") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(IntercomError::bad_request("noWake must be true or false.")),
    };
    if object.get("noWake").is_some_and(|value| !value.is_null()) && kind != "message" {
        return Err(IntercomError::bad_request("noWake is only allowed on a message."));
    }
    let attachments = parse_attachments(object)?;
    Ok(EntryInput { kind, text, topic, reply_to, basis, supersedes, no_wake, attachments })
}

fn entry_cli_args(room: &str, input: &EntryInput, via_device: Option<&str>) -> Vec<String> {
    let op = match input.kind.as_str() {
        "message" => "post",
        "proposal" => "propose",
        "decision" => "decide",
        _ => unreachable!(),
    };
    let mut args = vec![op.to_string(), room.to_string(), "--text".to_string(), input.text.clone()];
    if let Some(topic) = &input.topic {
        args.push("--topic".to_string());
        args.push(topic.clone());
    }
    if let Some(reply_to) = &input.reply_to {
        args.push("--reply-to".to_string());
        args.push(reply_to.clone());
    }
    if let Some(basis) = &input.basis {
        args.push("--basis".to_string());
        args.push(basis.join(","));
    }
    if let Some(supersedes) = &input.supersedes {
        args.push("--supersedes".to_string());
        args.push(supersedes.clone());
    }
    if input.no_wake {
        args.push("--no-wake".to_string());
    }
    if let Some(via_device) = via_device {
        args.push("--via-device".to_string());
        args.push(via_device.to_string());
    }
    args
}

fn broadcast_rooms_update(state: &crate::AppState) {
    crate::broadcast(state, json!({ "type": "rooms.update" }));
}

pub async fn post_entry_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    post_entry(state, room, query, body, None).await
}

pub async fn post_entry_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    let device_id = match authenticate_device(&state, &headers).await {
        Ok(device_id) => device_id,
        Err(response) => return response,
    };
    post_entry(state, room, query, body, Some(device_id)).await
}

async fn post_entry(
    state: crate::AppState,
    room: String,
    query: HashMap<String, String>,
    body: Bytes,
    device_id: Option<String>,
) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let object = match parse_body_object(&body, false) {
        Ok(object) => object,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    if object.contains_key("via") {
        return crate::json_reply(
            StatusCode::BAD_REQUEST,
            IntercomError::bad_request("via is set by the daemon from the authenticated device.").body(),
        );
    }
    let body_host = match host_from_body(&object) {
        Ok(host) => host,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    if let (Some(query_host), Some(body_host)) = (host_from_query(&query), body_host.as_deref()) {
        if query_host != body_host {
            return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("host in query and body disagree.").body());
        }
    }
    let requested_host = host_from_query(&query).map(str::to_string).or(body_host);
    let scope = match federated_scope(&state, &settings, requested_host.as_deref()).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let input = match parse_entry_input(&object) {
        Ok(input) => input,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let via_device = match device_id {
        Some(device_id) => {
            let devices = state.devices.read().await;
            devices.get(&device_id).map(|device| device.name.trim().to_string()).filter(|name| !name.is_empty())
        }
        None => None,
    };
    let mut args = entry_cli_args(&room, &input, via_device.as_deref());
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    let mut attachment_file: Option<PathBuf> = None;
    if let Some(attachments) = &input.attachments {
        if scope.is_some() {
            return crate::json_reply(
                StatusCode::BAD_REQUEST,
                IntercomError::bad_request("attachments are not supported in federated rooms yet").body(),
            );
        }
        let path = state.temp_root.join(format!("room-attachments-{}.json", uuid::Uuid::new_v4().simple()));
        if let Err(error) = tokio::fs::create_dir_all(&state.temp_root).await {
            tracing::warn!(%error, "could not create attachments temp dir");
            return crate::json_reply(StatusCode::BAD_GATEWAY, IntercomError::failed_body("Could not write attachments."));
        }
        if let Err(error) = tokio::fs::write(&path, serde_json::to_vec(attachments).unwrap_or_default()).await {
            tracing::warn!(%error, "could not write attachments temp file");
            return crate::json_reply(StatusCode::BAD_GATEWAY, IntercomError::failed_body("Could not write attachments."));
        }
        args.push("--attachments-file".to_string());
        args.push(path.to_string_lossy().to_string());
        attachment_file = Some(path);
    }
    let result = run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await;
    if let Some(path) = attachment_file {
        let _ = tokio::fs::remove_file(&path).await;
    }
    match result {
        Ok(value) => {
            let room_name = value.get("room").and_then(Value::as_str).map(str::to_string).unwrap_or(room);
            let entry = value.get("entry").cloned().unwrap_or(Value::Null);
            let entry_id = value
                .get("entryId")
                .cloned()
                .or_else(|| entry.get("id").cloned())
                .unwrap_or(Value::Null);
            let seq = value.get("seq").cloned().unwrap_or(Value::Null);
            broadcast_rooms_update(&state);
            let payload = with_scope_fields(json!({
                "room": room_name, "seq": seq, "entry": entry, "entryId": entry_id
            }), &value);
            crate::json_reply(StatusCode::CREATED, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

pub async fn join_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    join_or_leave(state, room, query, body, "join").await
}

pub async fn join_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    join_or_leave(state, room, query, body, "join").await
}

pub async fn leave_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    join_or_leave(state, room, query, body, "leave").await
}

pub async fn leave_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    join_or_leave(state, room, query, body, "leave").await
}

async fn join_or_leave(state: crate::AppState, room: String, query: HashMap<String, String>, body: Bytes, op: &str) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let object = match parse_body_object(&body, true) {
        Ok(object) => object,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let body_host = match host_from_body(&object) {
        Ok(host) => host,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let requested_host = host_from_query(&query).map(str::to_string).or(body_host);
    let scope = match federated_scope(&state, &settings, requested_host.as_deref()).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let args = vec![op.to_string(), room.clone()];
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            let room_name = value.get("room").and_then(Value::as_str).map(str::to_string).unwrap_or(room);
            let mut payload = json!({ "room": room_name });
            if let Some(seq) = value.get("seq") {
                payload["seq"] = seq.clone();
            }
            let payload = with_scope_fields(payload, &value);
            broadcast_rooms_update(&state);
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

const ROOM_LEVELS: [&str; 5] = ["read", "comment", "propose", "decide", "admin"];

fn acl_response(value: Value, fallback_room: &str) -> (String, Value) {
    let room = value.get("room").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| fallback_room.to_string());
    let acl = value.get("acl").cloned().unwrap_or_else(|| json!([]));
    (room, acl)
}

pub async fn get_acl_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    get_acl(state, room, query).await
}

pub async fn get_acl_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    get_acl(state, room, query).await
}

async fn get_acl(state: crate::AppState, room: String, query: HashMap<String, String>) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let scope = match federated_scope(&state, &settings, host_from_query(&query)).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let args = vec!["acl".to_string(), room.clone()];
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            let (room_name, acl) = acl_response(value.clone(), &room);
            let payload = with_scope_fields(json!({ "room": room_name, "acl": acl }), &value);
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

pub async fn put_acl_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    put_acl(state, room, query, body).await
}

pub async fn put_acl_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    put_acl(state, room, query, body).await
}

async fn put_acl(state: crate::AppState, room: String, query: HashMap<String, String>, body: Bytes) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let object = match parse_body_object(&body, false) {
        Ok(object) => object,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let body_host = match host_from_body(&object) {
        Ok(host) => host,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let requested_host = host_from_query(&query).map(str::to_string).or(body_host);
    let scope = match federated_scope(&state, &settings, requested_host.as_deref()).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let action = match object.get("action") {
        Some(Value::String(action)) if matches!(action.as_str(), "grant" | "revoke") => action.as_str(),
        _ => {
            return crate::json_reply(
                StatusCode::BAD_REQUEST,
                IntercomError::bad_request("action must be \"grant\" or \"revoke\".").body(),
            );
        }
    };
    let participant = match object.get("participant") {
        Some(Value::String(participant)) if !participant.trim().is_empty() => participant.clone(),
        _ => {
            return crate::json_reply(
                StatusCode::BAD_REQUEST,
                IntercomError::bad_request("participant is required and must not be empty.").body(),
            );
        }
    };
    let args = if action == "grant" {
        let level = match object.get("level") {
            Some(Value::String(level)) if ROOM_LEVELS.contains(&level.as_str()) => level.clone(),
            _ => {
                return crate::json_reply(
                    StatusCode::BAD_REQUEST,
                    IntercomError::bad_request("level must be one of read, comment, propose, decide or admin.").body(),
                );
            }
        };
        vec![
            "grant".to_string(),
            room.clone(),
            "--participant".to_string(),
            participant,
            "--level".to_string(),
            level,
        ]
    } else {
        vec!["revoke".to_string(), room.clone(), "--participant".to_string(), participant]
    };
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            // Additive fields from gentle-intercom: `resolved` travels inside each ACL entry
            // (kept by acl_response), and `warning` is a top-level string on an unknown grant.
            let warning = value.get("warning").filter(|value| value.is_string()).cloned();
            let (room_name, acl) = if value.get("acl").is_some() {
                acl_response(value.clone(), &room)
            } else {
                // Defensive: a CLI that acknowledges without the ACL still gets the UI the
                // updated list it redraws from.
                let acl_args = vec!["acl".to_string(), room.clone()];
                match run_room_cli_scoped(&state.intercom_lock, &operator, &acl_args, host, origin).await {
                    Ok(acl_value) => acl_response(acl_value, &room),
                    Err(error) => return crate::json_reply(error.status, error.body()),
                }
            };
            broadcast_rooms_update(&state);
            let mut payload = with_scope_fields(json!({ "room": room_name, "acl": acl }), &value);
            if let Some(warning) = warning {
                payload["warning"] = warning;
            }
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

const LINK_LEVELS: [&str; 3] = ["comment", "propose", "decide"];

fn links_response(value: Value, fallback_room: &str) -> (String, Value) {
    let room = value.get("room").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| fallback_room.to_string());
    let links = value.get("links").cloned().unwrap_or_else(|| json!([]));
    (room, links)
}

fn optional_string_list(object: &Map<String, Value>, key: &str) -> Result<Option<Vec<String>>, IntercomError> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => {
            if items.is_empty() {
                return Err(IntercomError::bad_request(format!("{key} must not be empty when present.")));
            }
            let mut values = Vec::new();
            for item in items {
                match item {
                    Value::String(value) if !value.trim().is_empty() => values.push(value.trim().to_string()),
                    _ => return Err(IntercomError::bad_request(format!("{key} must be a list of non-empty strings."))),
                }
            }
            Ok(Some(values))
        }
        Some(_) => Err(IntercomError::bad_request(format!("{key} must be a list of strings."))),
    }
}

pub async fn get_links_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    get_links(state, room, query).await
}

pub async fn get_links_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    get_links(state, room, query).await
}

async fn get_links(state: crate::AppState, room: String, query: HashMap<String, String>) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let scope = match federated_scope(&state, &settings, host_from_query(&query)).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let args = vec!["links".to_string(), room.clone()];
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            let (room_name, links) = links_response(value.clone(), &room);
            let mut payload = with_scope_fields(json!({ "room": room_name, "links": links }), &value);
            if scope.is_none() {
                let outgoing_args = vec!["links".to_string(), room.clone(), "--outgoing".to_string()];
                if let Ok(outgoing_value) = run_room_cli(&state.intercom_lock, &operator, &outgoing_args).await {
                    let outgoing = outgoing_value.get("links").cloned().unwrap_or_else(|| json!([]));
                    payload["outgoing"] = outgoing;
                }
            }
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

pub async fn put_links_local(
    State(state): State<crate::AppState>,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    put_links(state, room, query, body).await
}

pub async fn put_links_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Path(room): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    put_links(state, room, query, body).await
}

async fn put_links(state: crate::AppState, room: String, query: HashMap<String, String>, body: Bytes) -> Response {
    if !valid_room_name(&room) {
        return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
    }
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let object = match parse_body_object(&body, false) {
        Ok(object) => object,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let body_host = match host_from_body(&object) {
        Ok(host) => host,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let requested_host = host_from_query(&query).map(str::to_string).or(body_host);
    let scope = match federated_scope(&state, &settings, requested_host.as_deref()).await {
        Ok(scope) => scope,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let action = match object.get("action") {
        Some(Value::String(action)) if matches!(action.as_str(), "link" | "unlink") => action.as_str(),
        _ => {
            return crate::json_reply(
                StatusCode::BAD_REQUEST,
                IntercomError::bad_request("action must be \"link\" or \"unlink\".").body(),
            );
        }
    };
    let from = match object.get("from") {
        Some(Value::String(from)) if !from.trim().is_empty() => from.clone(),
        _ => {
            return crate::json_reply(
                StatusCode::BAD_REQUEST,
                IntercomError::bad_request("from is required and must not be empty.").body(),
            );
        }
    };
    let kinds = match optional_string_list(&object, "kinds") {
        Ok(kinds) => kinds,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let topics = match optional_string_list(&object, "topics") {
        Ok(topics) => topics,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let mut args = vec![action.to_string(), room.clone(), "--source-room".to_string(), from];
    if action == "link" {
        let level = match object.get("level") {
            Some(Value::String(level)) if LINK_LEVELS.contains(&level.as_str()) => level.clone(),
            _ => {
                return crate::json_reply(
                    StatusCode::BAD_REQUEST,
                    IntercomError::bad_request("level must be one of comment, propose or decide.").body(),
                );
            }
        };
        args.push("--level".to_string());
        args.push(level);
        if let Some(kinds) = kinds {
            args.push("--kinds".to_string());
            args.push(kinds.join(","));
        }
        if let Some(topics) = topics {
            args.push("--topics".to_string());
            args.push(topics.join(","));
        }
    } else if object.get("level").is_some_and(|value| !value.is_null()) || kinds.is_some() || topics.is_some() {
        return crate::json_reply(
            StatusCode::BAD_REQUEST,
            IntercomError::bad_request("level, kinds and topics are only allowed for a link.").body(),
        );
    }
    let host = scope.as_ref().map(|(host, _)| host.as_str());
    let origin = scope.as_ref().map(|(_, origin)| origin.as_str());
    match run_room_cli_scoped(&state.intercom_lock, &operator, &args, host, origin).await {
        Ok(value) => {
            let (room_name, links) = if value.get("links").is_some() {
                links_response(value.clone(), &room)
            } else {
                let links_args = vec!["links".to_string(), room.clone()];
                match run_room_cli_scoped(&state.intercom_lock, &operator, &links_args, host, origin).await {
                    Ok(links_value) => links_response(links_value, &room),
                    Err(error) => return crate::json_reply(error.status, error.body()),
                }
            };
            broadcast_rooms_update(&state);
            let payload = with_scope_fields(json!({ "room": room_name, "links": links }), &value);
            crate::json_reply(StatusCode::OK, payload)
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

pub async fn outbox_local(
    State(state): State<crate::AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    outbox(state, query).await
}

pub async fn outbox_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    outbox(state, query).await
}

async fn outbox(state: crate::AppState, query: HashMap<String, String>) -> Response {
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let mut args = vec!["outbox".to_string()];
    if let Some(room) = query.get("room").map(String::as_str).filter(|room| !room.trim().is_empty()) {
        if !valid_room_name(room) {
            return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
        }
        args.push(room.to_string());
    }
    match run_room_cli(&state.intercom_lock, &operator, &args).await {
        Ok(value) => {
            let outbox = value.get("outbox").cloned().unwrap_or_else(|| json!([]));
            crate::json_reply(StatusCode::OK, json!({ "outbox": outbox }))
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

pub async fn flush_local(
    State(state): State<crate::AppState>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    flush(state, query, body).await
}

pub async fn flush_remote(
    State(state): State<crate::AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if let Err(response) = authenticate_device(&state, &headers).await {
        return response;
    }
    flush(state, query, body).await
}

async fn flush(state: crate::AppState, query: HashMap<String, String>, body: Bytes) -> Response {
    let settings = state.settings.read().await.clone();
    let operator = match resolve_operator(&settings, query.get("operator").map(String::as_str)) {
        Ok(operator) => operator,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let object = match parse_body_object(&body, true) {
        Ok(object) => object,
        Err(error) => return crate::json_reply(error.status, error.body()),
    };
    let body_room = match object.get("room") {
        None | Some(Value::Null) => None,
        Some(Value::String(room)) if !room.trim().is_empty() => Some(room.clone()),
        _ => return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("room must be a non-empty string.").body()),
    };
    let room = query.get("room").map(String::as_str).filter(|room| !room.trim().is_empty()).map(str::to_string).or(body_room);
    let mut args = vec!["flush".to_string()];
    if let Some(room) = room {
        if !valid_room_name(&room) {
            return crate::json_reply(StatusCode::BAD_REQUEST, IntercomError::bad_request("Invalid room name.").body());
        }
        args.push(room);
    }
    match run_room_cli(&state.intercom_lock, &operator, &args).await {
        Ok(value) => {
            let sent = value.get("sent").cloned().unwrap_or_else(|| json!(0));
            let kept = value.get("kept").cloned().unwrap_or_else(|| json!(0));
            let refused = value.get("refused").cloned().unwrap_or_else(|| json!(0));
            broadcast_rooms_update(&state);
            crate::json_reply(StatusCode::OK, json!({ "sent": sent, "kept": kept, "refused": refused }))
        }
        Err(error) => crate::json_reply(error.status, error.body()),
    }
}

/// One poll pass over every configured operator. Updates `last` only for operators whose
/// list succeeded; returns whether any operator's `(room -> lastSeq)` map changed. Emits a
/// content-free `rooms.update` signal when it changed. Exposed for tests.
pub async fn poll_once(state: &crate::AppState, last: &mut HashMap<String, HashMap<String, u64>>) -> bool {
    let settings = state.settings.read().await.clone();
    let mut changed = false;
    for operator in &settings.intercom_operators {
        let args = vec!["list".to_string()];
        match run_room_cli(&state.intercom_lock, operator, &args).await {
            Ok(value) => {
                let mut current = HashMap::new();
                if let Some(rooms) = value.get("rooms").and_then(Value::as_array) {
                    for room in rooms {
                        let Some(name) = room.get("room").and_then(Value::as_str) else { continue };
                        let last_seq = room.get("lastSeq").and_then(Value::as_u64).unwrap_or(0);
                        current.insert(name.to_string(), last_seq);
                    }
                }
                let changed_for_operator = match last.get(operator) {
                    Some(previous) => previous != &current,
                    None => true,
                };
                if changed_for_operator {
                    changed = true;
                }
                last.insert(operator.clone(), current);
            }
            Err(error) => {
                tracing::debug!(operator = %operator, outcome = error.outcome, message = %error.message, "intercom rooms poll failed");
            }
        }
    }
    let settings_now = state.settings.read().await.clone();
    let session = settings_now.intercom_federated_session.trim().to_string();
    let real_collision = state.sessions.read().await.contains_key(&session);
    if !real_collision && crate::intercom_federation::valid_session_id(&session) {
        for raw_gateway in &settings_now.intercom_gateways {
            let gateway = match crate::intercom_federation::parse_gateway(raw_gateway) {
                Ok(gateway) => gateway,
                Err(_) => continue,
            };
            let scope_key = format!("fed:{}", gateway.host);
            let list_args = vec!["list".to_string()];
            let mut current = HashMap::new();
            match run_room_cli_scoped(&state.intercom_lock, &settings_now.intercom_operator, &list_args, Some(&gateway.host), Some(&session)).await {
                Ok(value) => {
                    let rooms = value.get("rooms").and_then(Value::as_array).cloned().unwrap_or_default();
                    for room in rooms {
                        let Some(name) = room.get("room").and_then(Value::as_str) else { continue };
                        let cursor = last.get(&scope_key).and_then(|rooms| rooms.get(name)).copied().unwrap_or(0);
                        let read_args = vec![
                            "read".to_string(),
                            name.to_string(),
                            "--since".to_string(),
                            cursor.to_string(),
                            "--limit".to_string(),
                            "200".to_string(),
                        ];
                        match run_room_cli_scoped(&state.intercom_lock, &settings_now.intercom_operator, &read_args, Some(&gateway.host), Some(&session)).await {
                            Ok(read) => {
                                let next_seq = read.get("nextSeq").and_then(Value::as_u64).unwrap_or(cursor);
                                let has_entries = read.get("entries").and_then(Value::as_array).is_some_and(|entries| !entries.is_empty());
                                if has_entries || next_seq > cursor {
                                    changed = true;
                                }
                                current.insert(name.to_string(), next_seq);
                            }
                            Err(_) => {
                                current.insert(name.to_string(), cursor);
                            }
                        }
                    }
                    current.insert("__ok__".to_string(), 1);
                }
                Err(_) => {
                    current.insert("__ok__".to_string(), 0);
                }
            }
            if last.get(&scope_key) != Some(&current) {
                changed = true;
            }
            last.insert(scope_key, current);
        }
    }
    if changed {
        crate::broadcast(state, json!({ "type": "rooms.update" }));
    }
    changed
}

/// Background poller: every 8 s, only while at least one browser socket is connected and
/// the CLI/broker are available. A missing CLI or broker is not an error here; the next
/// tick checks again.
pub async fn poll_loop(state: crate::AppState) {
    let mut shutdown = state.shutdown_tx.subscribe();
    let mut last: HashMap<String, HashMap<String, u64>> = HashMap::new();
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = shutdown.recv() => break,
            _ = interval.tick() => {
                if state.browser_tx.receiver_count() == 0 || !available() {
                    continue;
                }
                poll_once(&state, &mut last).await;
            }
        }
    }
}

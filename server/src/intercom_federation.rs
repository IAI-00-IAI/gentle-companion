//! Federated Gentle Intercom rooms: companion's virtual federation session and inbox.
//!
//! A companion daemon with no Pi session can still be the remote member of a room hosted
//! elsewhere: `intercomFederatedSession` is announced as a shared, writable virtual session
//! to the peers named in `intercomGateways`, and prompts addressed to it are queued in a
//! bounded inbox that the room CLI drains through `POST /api/federation/inbox`.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use serde::Serialize;
use serde_json::{json, Value};

use crate::config::Settings;

pub const INBOX_MAX_MESSAGES: usize = 200;
pub const INBOX_TTL_MS: u64 = 10 * 60 * 1000;
pub const INBOX_MAX_WAIT_MS: u64 = 30_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Gateway {
    pub host: String,
    pub session: String,
    pub fp8: String,
}

#[derive(Clone, Debug)]
pub struct VirtualAccess {
    pub session: String,
    pub level: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxMessage {
    pub text: String,
    pub received_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_session: Option<String>,
    pub peer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

pub fn valid_session_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn parse_gateway(raw: &str) -> Result<Gateway, String> {
    let trimmed = raw.trim();
    let Some((session, fp8)) = trimmed.split_once("@fed:") else {
        return Err(format!("Gateway {raw:?} must be <gatewaySessionId>@fed:<fp8>."));
    };
    if !valid_session_id(session) {
        return Err(format!("Gateway {raw:?} has an invalid session id."));
    }
    if fp8.len() != 8 || !fp8.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("Gateway {raw:?} must end with 8 hex characters after @fed:."));
    }
    let fp8 = fp8.to_ascii_lowercase();
    Ok(Gateway { host: format!("{session}@fed:{fp8}"), session: session.to_string(), fp8 })
}

pub fn normalize_gateways(raw: &[String]) -> Result<Vec<String>, String> {
    let mut normalized = Vec::new();
    for entry in raw {
        let gateway = parse_gateway(entry)?;
        if normalized.contains(&gateway.host) {
            return Err(format!("Duplicate intercom gateway: {}", gateway.host));
        }
        normalized.push(gateway.host);
    }
    Ok(normalized)
}

pub fn configured_gateways(settings: &Settings) -> Result<Vec<Gateway>, String> {
    settings.intercom_gateways.iter().map(|entry| parse_gateway(entry)).collect()
}

pub fn gateway_for_host(settings: &Settings, host: &str) -> Result<Option<Gateway>, String> {
    let requested = parse_gateway(host)?;
    let gateways = configured_gateways(settings)?;
    Ok(gateways.into_iter().find(|gateway| gateway.host == requested.host))
}

/// Level at which this peer sees the virtual session, if it is a configured gateway.
/// Explicit per-session grants override the derived `write`; the peer's own level caps both.
pub fn virtual_access(settings: &Settings, registry: &[crate::peers::Peer], peer: &crate::peers::Peer) -> Result<Option<VirtualAccess>, String> {
    let session = settings.intercom_federated_session.trim();
    if !valid_session_id(session) {
        return Err("intercomFederatedSession must be 1-64 characters of letters, digits, '-' or '_'.".into());
    }
    let gateways = configured_gateways(settings)?;
    let mut matched = false;
    for gateway in gateways {
        if !peer.fingerprint.to_ascii_lowercase().starts_with(&gateway.fp8) {
            continue;
        }
        let matching: Vec<&crate::peers::Peer> = registry
            .iter()
            .filter(|candidate| candidate.fingerprint.to_ascii_lowercase().starts_with(&gateway.fp8))
            .collect();
        if matching.len() != 1 {
            return Err(format!("intercom gateway {} matches {} peers; expected exactly one.", gateway.host, matching.len()));
        }
        if matching[0].fingerprint == peer.fingerprint {
            matched = true;
            break;
        }
    }
    if !matched {
        return Ok(None);
    }
    let explicit = peer.meta.sessions.as_ref().and_then(|grants| grants.iter().find(|grant| grant.id == session)).map(|grant| grant.level.clone());
    let granted = explicit.unwrap_or_else(|| "write".to_string());
    let level = crate::effective_session_level(&peer.meta.level, Some(granted.as_str())).to_string();
    Ok(Some(VirtualAccess { session: session.to_string(), level }))
}

/// Normalizes a list of 8-hex peer fingerprint prefixes (unique, lowercase).
pub fn normalize_peer_prefixes(raw: &[String]) -> Result<Vec<String>, String> {
    let mut normalized = Vec::new();
    for entry in raw {
        let fp8 = entry.trim().to_ascii_lowercase();
        if fp8.len() != 8 || !fp8.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!("intercomGatewayPeers entry {entry:?} must be 8 hex characters."));
        }
        if normalized.contains(&fp8) {
            return Err(format!("Duplicate intercomGatewayPeers entry: {fp8}"));
        }
        normalized.push(fp8);
    }
    Ok(normalized)
}

/// Access for the gateway virtual session (F5): peers listed in `intercomGatewayPeers` with a
/// unique fingerprint match see it as `write`; mode `pi` disables it.
pub fn gateway_access(settings: &Settings, registry: &[crate::peers::Peer], peer: &crate::peers::Peer) -> Result<Option<VirtualAccess>, String> {
    if settings.intercom_gateway_mode.trim() == "pi" {
        return Ok(None);
    }
    let session = settings.intercom_gateway_session.trim();
    if !valid_session_id(session) {
        return Err("intercomGatewaySession must be 1-64 characters of letters, digits, '-' or '_'.".into());
    }
    let mut matched = false;
    for fp8 in &settings.intercom_gateway_peers {
        if !peer.fingerprint.to_ascii_lowercase().starts_with(fp8) {
            continue;
        }
        let matching: Vec<&crate::peers::Peer> = registry
            .iter()
            .filter(|candidate| candidate.fingerprint.to_ascii_lowercase().starts_with(fp8))
            .collect();
        if matching.len() != 1 {
            return Err(format!("intercomGatewayPeers entry {fp8} matches {} peers; expected exactly one.", matching.len()));
        }
        if matching[0].fingerprint == peer.fingerprint {
            matched = true;
            break;
        }
    }
    if !matched {
        return Ok(None);
    }
    let explicit = peer.meta.sessions.as_ref().and_then(|grants| grants.iter().find(|grant| grant.id == session)).map(|grant| grant.level.clone());
    let granted = explicit.unwrap_or_else(|| "write".to_string());
    let level = crate::effective_session_level(&peer.meta.level, Some(granted.as_str())).to_string();
    Ok(Some(VirtualAccess { session: session.to_string(), level }))
}

/// Status of the daemon gateway for /api/context and /api/settings: whether the daemon is
/// applying right now, why not, and who applies (`daemon`, `pi` or `none`).
pub fn gateway_status(settings: &Settings, session_collides: bool) -> Value {
    let mode = settings.intercom_gateway_mode.trim();
    let session = settings.intercom_gateway_session.trim();
    let (active, applied_by, error) = if mode == "pi" {
        (false, "pi", String::new())
    } else if !valid_session_id(session) {
        (false, "none", "intercomGatewaySession is not a valid session id.".to_string())
    } else if session_collides {
        (false, "none", "intercomGatewaySession collides with a live session.".to_string())
    } else if settings.intercom_gateway_peers.is_empty() {
        (false, "none", "intercomGatewayPeers is empty; no peer may send room envelopes.".to_string())
    } else {
        (true, "daemon", String::new())
    };
    json!({ "gatewayActive": active, "gatewayError": error, "gatewayAppliedBy": applied_by })
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|duration| duration.as_millis() as u64).unwrap_or(0)
}

fn prune_inbox(queue: &mut VecDeque<InboxMessage>, now: u64) {
    while let Some(front) = queue.front() {
        if now.saturating_sub(front.received_at) > INBOX_TTL_MS {
            queue.pop_front();
        } else {
            break;
        }
    }
}

pub async fn enqueue_inbox(state: &crate::AppState, session: &str, message: InboxMessage) {
    let now = message.received_at;
    let mut inbox = state.federation_inbox.lock().await;
    let queue = inbox.entry(session.to_string()).or_default();
    prune_inbox(queue, now);
    while queue.len() >= INBOX_MAX_MESSAGES {
        queue.pop_front();
    }
    queue.push_back(message);
    state.federation_inbox_notify.notify_waiters();
}

pub(crate) async fn drain_inbox(state: &crate::AppState, session: &str) -> Vec<InboxMessage> {
    let now = now_ms();
    let mut inbox = state.federation_inbox.lock().await;
    let Some(queue) = inbox.get_mut(session) else { return Vec::new() };
    prune_inbox(queue, now);
    queue.drain(..).collect()
}

async fn virtual_session_for_inbox(state: &crate::AppState, settings: &Settings, requested: &str) -> Result<String, (StatusCode, Value)> {
    let requester = settings.intercom_federated_session.trim();
    let gateway = settings.intercom_gateway_session.trim();
    let session = if requested == requester {
        requester
    } else if requested == gateway && settings.intercom_gateway_mode.trim() != "pi" {
        gateway
    } else {
        return Err((StatusCode::NOT_FOUND, json!({ "error": "no such federated session" })));
    };
    if !valid_session_id(session) {
        return Err((StatusCode::NOT_FOUND, json!({ "error": "no such federated session" })));
    }
    let collides = state.sessions.read().await.contains_key(session);
    if collides {
        return Err((StatusCode::CONFLICT, json!({ "error": "the virtual session collides with a live session" })));
    }
    Ok(session.to_string())
}

pub async fn inbox_endpoint(State(state): State<crate::AppState>, body: Bytes) -> Response {
    let object = match serde_json::from_slice::<Value>(&body) {
        Ok(Value::Object(object)) => object,
        _ => return crate::json_reply(StatusCode::BAD_REQUEST, json!({ "error": "body must be a JSON object" })),
    };
    let Some(session) = object.get("session").and_then(Value::as_str) else {
        return crate::json_reply(StatusCode::BAD_REQUEST, json!({ "error": "session is required" }));
    };
    let wait_ms = match object.get("waitMs") {
        None | Some(Value::Null) => 0,
        Some(Value::Number(number)) => match number.as_u64() {
            Some(value) => value.min(INBOX_MAX_WAIT_MS),
            None => return crate::json_reply(StatusCode::BAD_REQUEST, json!({ "error": "waitMs must be a non-negative number" })),
        },
        _ => return crate::json_reply(StatusCode::BAD_REQUEST, json!({ "error": "waitMs must be a non-negative number" })),
    };
    let settings = state.settings.read().await.clone();
    let session = match virtual_session_for_inbox(&state, &settings, session).await {
        Ok(session) => session,
        Err((status, body)) => return crate::json_reply(status, body),
    };
    let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
    loop {
        let notified = state.federation_inbox_notify.notified();
        let messages = drain_inbox(&state, &session).await;
        if !messages.is_empty() || wait_ms == 0 {
            return crate::json_reply(StatusCode::OK, json!({ "messages": messages }));
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return crate::json_reply(StatusCode::OK, json!({ "messages": [] }));
        }
        let remaining = deadline - now;
        tokio::select! {
            _ = notified => {}
            _ = tokio::time::sleep(remaining) => {}
        }
    }
}

/// Inbound prompt for the virtual session: store the raw body text (no origin prefix) so the
/// CLI can parse the `gentleIntercomRoom` envelope directly.
pub async fn enqueue_virtual_prompt(
    state: &crate::AppState,
    session: &str,
    text: String,
    from_session: Option<String>,
    peer: &crate::peers::Peer,
) {
    enqueue_inbox(
        state,
        session,
        InboxMessage {
            text,
            received_at: now_ms(),
            from_session,
            peer: peer.fingerprint.clone(),
            label: Some(peer.meta.label.clone()),
        },
    )
    .await;
}

/// A gateway response waiting to be re-sent after a failed federation delivery (F5d).
#[derive(Clone, Debug)]
pub struct PendingResponse {
    pub address: String,
    pub text: String,
    pub attempts: u32,
    pub created_at_ms: u64,
}

const PENDING_MAX_ATTEMPTS: u32 = 10;
const PENDING_TTL_MS: u64 = 10 * 60 * 1000;
const PENDING_MAX_ITEMS: usize = 100;

async fn queue_pending(state: &crate::AppState, address: &str, text: &str) {
    let mut pending = state.gateway_pending.lock().await;
    let now = now_ms();
    pending.retain(|item| now.saturating_sub(item.created_at_ms) < PENDING_TTL_MS && item.attempts < PENDING_MAX_ATTEMPTS);
    while pending.len() >= PENDING_MAX_ITEMS {
        pending.remove(0);
    }
    pending.push(PendingResponse {
        address: address.to_string(),
        text: text.to_string(),
        attempts: 0,
        created_at_ms: now,
    });
}

/// Retries the pending gateway responses; entries that succeed, expire or exhaust attempts
/// are removed. Returns how many are still pending.
pub async fn retry_pending_responses(state: &crate::AppState, gateway_session: &str) -> usize {
    let items: Vec<PendingResponse> = { state.gateway_pending.lock().await.clone() };
    let now = now_ms();
    let mut remaining = Vec::new();
    for mut item in items {
        if now.saturating_sub(item.created_at_ms) >= PENDING_TTL_MS || item.attempts >= PENDING_MAX_ATTEMPTS {
            continue;
        }
        match send_gateway_message(state, &item.address, gateway_session, &item.text).await {
            Ok(()) => {}
            Err(_) => {
                item.attempts += 1;
                if item.attempts < PENDING_MAX_ATTEMPTS {
                    remaining.push(item);
                }
            }
        }
    }
    let count = remaining.len();
    *state.gateway_pending.lock().await = remaining;
    count
}

/// Ensures a result/replicate envelope carries the `gentleIntercomRoom: 1` marker the CLI's
/// parser requires; the helper may return the envelope fields without it.
fn envelope_text(mut envelope: Value) -> String {
    if let Some(object) = envelope.as_object_mut() {
        if object.get("gentleIntercomRoom").and_then(Value::as_u64) != Some(1) {
            object.insert("gentleIntercomRoom".into(), json!(1));
        }
    }
    envelope.to_string()
}

/// Minimal envelope peek used by the gateway loop to decide whether a message is a room
/// request and, in `auto` mode, to know which room to check for a live Pi admin.
fn peek_envelope(text: &str) -> Option<(String, String, String)> {
    let trimmed = text.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let value: Value = serde_json::from_str(trimmed).ok()?;
    let object = value.as_object()?;
    if object.get("gentleIntercomRoom").and_then(Value::as_u64) != Some(1) {
        return None;
    }
    let kind = object.get("kind").and_then(Value::as_str)?.to_string();
    let room = object.get("room").and_then(Value::as_str)?.to_string();
    let request_id = object.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
    Some((kind, room, request_id))
}

/// True when a live Pi session (a connected ACL admin that is neither the gateway operator
/// nor the virtual gateway session) is present in the room. Used by `auto` mode to let the
/// Pi gateway own the room when it is alive.
async fn live_pi_gateway_admin(state: &crate::AppState, settings: &Settings, room: &str) -> bool {
    let operator = settings.intercom_gateway_operator.trim().to_string();
    let gateway_session = settings.intercom_gateway_session.trim().to_string();
    let args = vec!["acl".to_string(), room.to_string()];
    let Ok(value) = crate::intercom_rooms::run_room_cli(&state.intercom_lock, &operator, &args).await else {
        return false;
    };
    let Some(acl) = value.get("acl").and_then(Value::as_array) else { return false };
    acl.iter().any(|entry| {
        let status = entry.get("resolved").and_then(|resolved| resolved.get("status")).and_then(Value::as_str);
        let participant = entry.get("participant").and_then(Value::as_str).unwrap_or("");
        status == Some("connected") && participant != operator && participant != gateway_session
    })
}

/// Splits `<sessionId>@fed:<fp8>` into its two parts.
fn split_federated_address(address: &str) -> Option<(String, String)> {
    let (session, fp8) = address.split_once("@fed:")?;
    if !valid_session_id(session) || fp8.len() != 8 || !fp8.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some((session.to_string(), fp8.to_ascii_lowercase()))
}

/// Sends one federated prompt from the gateway session to a peer matched by fingerprint
/// prefix (must be unique among registered peers with an endpoint).
async fn send_gateway_message(
    state: &crate::AppState,
    address: &str,
    gateway_session: &str,
    text: &str,
) -> Result<(), String> {
    let Some((session, fp8)) = split_federated_address(address) else {
        return Err(format!("{address:?} is not a <session>@fed:<fp8> address"));
    };
    let registry = crate::peers::list_peers(&state.data_dir.join("peers")).map_err(|error| error.to_string())?;
    let matching: Vec<&crate::peers::Peer> = registry
        .iter()
        .filter(|peer| peer.fingerprint.to_ascii_lowercase().starts_with(&fp8))
        .collect();
    if matching.len() != 1 {
        return Err(format!("{fp8} matches {} peers; expected one", matching.len()));
    }
    let peer = matching[0];
    let Some(endpoint) = peer.meta.endpoint.clone() else {
        return Err(format!("peer {} has no endpoint", peer.fingerprint));
    };
    let Some(identity) = state.identity.clone() else {
        return Err("this daemon has no federation identity".into());
    };
    let expected = peer.fingerprint.clone();
    let text_owned = text.to_string();
    let session_owned = session.clone();
    let from_owned = gateway_session.to_string();
    let timeout = Duration::from_secs(10);
    let outcome = tokio::task::spawn_blocking(move || {
        crate::federation_client::sessions_prompt(
            &endpoint,
            &identity,
            &expected,
            &session_owned,
            &text_owned,
            None,
            Some(&from_owned),
            timeout,
        )
    })
    .await;
    match outcome {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(format!("{error:?}")),
        Err(_) => Err("federation send task did not finish".into()),
    }
}

/// Processes one gateway inbox message: applies the room envelope through the gentle-intercom
/// helper and sends the result and replicates back over federation.
async fn handle_gateway_message(state: &crate::AppState, settings: &Settings, message: &InboxMessage) {
    let operator = settings.intercom_gateway_operator.trim().to_string();
    let gateway_session = settings.intercom_gateway_session.trim().to_string();
    let fp8 = message.peer.chars().take(8).collect::<String>().to_ascii_lowercase();
    if !settings.intercom_gateway_peers.contains(&fp8) {
        tracing::warn!(peer = %message.peer, "gateway inbox message from a peer outside intercomGatewayPeers");
        return;
    }
    let Some(from_session) = message.from_session.clone() else {
        tracing::warn!(peer = %message.peer, "gateway inbox message without fromSession");
        return;
    };
    let remote_participant = format!("{from_session}@fed:{fp8}");
    let Some((kind, room, _request_id)) = peek_envelope(&message.text) else {
        tracing::warn!(peer = %message.peer, "gateway inbox message is not a room envelope; ignored");
        return;
    };
    if kind != "request" {
        return;
    }
    if settings.intercom_gateway_mode.trim() == "auto" && live_pi_gateway_admin(state, settings, &room).await {
        tracing::debug!(%room, "a live Pi gateway admin owns this room; daemon gateway skips");
        return;
    }
    let envelope_file = state.temp_root.join(format!("gateway-envelope-{}.json", uuid::Uuid::new_v4().simple()));
    if let Err(error) = tokio::fs::create_dir_all(&state.temp_root).await {
        tracing::warn!(%error, "could not create gateway temp dir");
        return;
    }
    if let Err(error) = tokio::fs::write(&envelope_file, &message.text).await {
        tracing::warn!(%error, "could not write gateway envelope");
        return;
    }
    let applied = crate::intercom_rooms::run_gateway_apply(&state.intercom_lock, &operator, &remote_participant, &envelope_file).await;
    let _ = tokio::fs::remove_file(&envelope_file).await;
    let value = match applied {
        Ok(value) => value,
        Err(error) => {
            tracing::warn!(code = error.code.as_deref().unwrap_or(""), message = %error.message, "gateway-apply failed");
            return;
        }
    };
    if let Some(result) = value.get("result") {
        let text = envelope_text(result.clone());
        if let Err(error) = send_gateway_message(state, &remote_participant, &gateway_session, &text).await {
            tracing::warn!(%error, "could not deliver gateway result; queued for retry");
            queue_pending(state, &remote_participant, &text).await;
        }
    }
    if let Some(replicates) = value.get("replicates").and_then(Value::as_array) {
        for replicate in replicates {
            let Some(participant) = replicate.get("participant").and_then(Value::as_str) else { continue };
            let Some(envelope) = replicate.get("envelope") else { continue };
            let text = envelope_text(envelope.clone());
            if let Err(error) = send_gateway_message(state, participant, &gateway_session, &text).await {
                tracing::warn!(%error, target = %participant, "could not deliver gateway replicate; queued for retry");
                queue_pending(state, participant, &text).await;
            }
        }
    }
}

/// Background gateway loop (F5): drains the gateway virtual session inbox and applies room
/// envelopes. Runs only when the mode is not `pi`, the gateway session does not collide with
/// a live session, and at least one peer is allowed to use it.
pub async fn gateway_loop(state: crate::AppState) {
    let mut shutdown = state.shutdown_tx.subscribe();
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = shutdown.recv() => break,
            _ = interval.tick() => {
                let settings = state.settings.read().await.clone();
                if settings.intercom_gateway_mode.trim() == "pi" || settings.intercom_gateway_peers.is_empty() {
                    continue;
                }
                let session = settings.intercom_gateway_session.trim().to_string();
                if !valid_session_id(&session) || state.sessions.read().await.contains_key(&session) {
                    continue;
                }
                let messages = drain_inbox(&state, &session).await;
                for message in messages {
                    handle_gateway_message(&state, &settings, &message).await;
                }
                if !state.gateway_pending.lock().await.is_empty() {
                    retry_pending_responses(&state, &session).await;
                }
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn envelope_text_adds_the_room_marker_when_the_helper_omits_it() {
        let parsed: Value = serde_json::from_str(&envelope_text(json!({"kind":"result","room":"r","requestId":"1","ok":true}))).unwrap();
        assert_eq!(parsed["gentleIntercomRoom"], 1);
        assert_eq!(parsed["kind"], "result");
        let already: Value = serde_json::from_str(&envelope_text(json!({"gentleIntercomRoom":1,"kind":"result"}))).unwrap();
        assert_eq!(already["gentleIntercomRoom"], 1);
    }

    #[test]
    fn gateway_parsing_normalizes_and_rejects_bad_shapes() {
        let gateway = parse_gateway("gw@fed:1234ABCD").expect("valid gateway");
        assert_eq!(gateway.host, "gw@fed:1234abcd");
        assert_eq!(gateway.session, "gw");
        assert_eq!(gateway.fp8, "1234abcd");
        for bad in ["gw", "gw@fed:1234abc", "gw@fed:zzzzzzzz", "bad id@fed:1234abcd", "@fed:1234abcd"] {
            assert!(parse_gateway(bad).is_err(), "{bad}");
        }
        assert_eq!(normalize_gateways(&["gw@fed:1234abcd".into()]).unwrap(), vec!["gw@fed:1234abcd"]);
        assert!(normalize_gateways(&["gw@fed:1234abcd".into(), "gw@fed:1234ABCD".into()]).is_err());
    }

    pub(crate) fn tests_peer(fingerprint: &str, level: &str) -> crate::peers::Peer {
        peer(fingerprint, level, None)
    }

    fn peer(fingerprint: &str, level: &str, grants: Option<Vec<serde_json::Value>>) -> crate::peers::Peer {
        let meta: crate::peers::PeerMeta = serde_json::from_value(json!({
            "label": "Host", "added_at": "2026-12-24T00:00:00Z", "level": level,
            "sessions": grants,
        })).expect("peer meta");
        crate::peers::Peer {
            fingerprint: fingerprint.to_string(),
            dir: std::path::PathBuf::new(),
            transport_key: "tk".into(),
            signing_key: "sk".into(),
            meta,
        }
    }

    #[test]
    fn virtual_access_is_derived_only_for_unique_configured_gateway_peers() {
        let mut settings = Settings::default();
        settings.intercom_gateways = vec!["gw@fed:1234abcd".into()];
        settings.intercom_federated_session = "companion".into();
        let host = peer("1234abcdffffffff", "write", None);
        let other = peer("99999999ffffffff", "write", None);
        let registry = vec![host.clone(), other.clone()];
        let access = virtual_access(&settings, &registry, &host).unwrap().expect("gateway access");
        assert_eq!(access.session, "companion");
        assert_eq!(access.level, "write");
        assert!(virtual_access(&settings, &registry, &other).unwrap().is_none());

        let read_host = peer("1234abcdffffffff", "write", Some(vec![json!({"id": "companion", "level": "read"})]));
        let access = virtual_access(&settings, &[read_host.clone()], &read_host).unwrap().expect("explicit grant");
        assert_eq!(access.level, "read");

        let ambiguous = vec![host.clone(), peer("1234abcd00000000", "write", None)];
        assert!(virtual_access(&settings, &ambiguous, &host).is_err());
    }

    #[test]
    fn inbox_is_bounded_and_expires_old_messages() {
        let mut queue = VecDeque::new();
        for index in 0..(INBOX_MAX_MESSAGES + 5) {
            queue.push_back(InboxMessage {
                text: format!("m{index}"),
                received_at: 1_000,
                from_session: None,
                peer: "peer".into(),
                label: None,
            });
        }
        while queue.len() > INBOX_MAX_MESSAGES {
            queue.pop_front();
        }
        assert_eq!(queue.len(), INBOX_MAX_MESSAGES);
        prune_inbox(&mut queue, 1_000 + INBOX_TTL_MS + 1);
        assert!(queue.is_empty());
    }
}

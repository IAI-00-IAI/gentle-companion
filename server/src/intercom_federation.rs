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

async fn drain_inbox(state: &crate::AppState, session: &str) -> Vec<InboxMessage> {
    let now = now_ms();
    let mut inbox = state.federation_inbox.lock().await;
    let Some(queue) = inbox.get_mut(session) else { return Vec::new() };
    prune_inbox(queue, now);
    queue.drain(..).collect()
}

async fn virtual_session_for_inbox(state: &crate::AppState, settings: &Settings, requested: &str) -> Result<String, (StatusCode, Value)> {
    let session = settings.intercom_federated_session.trim();
    if !valid_session_id(session) || requested != session {
        return Err((StatusCode::NOT_FOUND, json!({ "error": "no such federated session" })));
    }
    let collides = state.sessions.read().await.contains_key(session);
    if collides {
        return Err((StatusCode::CONFLICT, json!({ "error": "intercomFederatedSession collides with a live session" })));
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

#[cfg(test)]
mod tests {
    use super::*;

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

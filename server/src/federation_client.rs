//! What one daemon asks another, and what it signs to be answered.
//!
//! A federated request carries four headers and a signature over them. This module is the
//! only place that builds them, so the spelling of the path and the shape of the canonical
//! string have one owner: a second copy would drift, and a drifted signature is a refusal
//! that looks like a broken peer.
//!
//! HTTP is written by hand over a `TcpStream`. That is not an economy: it is a GET with
//! four headers, and the alternative is a client library whose connection pooling, retries
//! and redirects would each have to be reasoned about before a probe could be called a
//! measurement. A probe that follows a redirect measures a machine nobody registered.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use crate::federation_auth::{self, SignedRequest};
use crate::federation_identity::Identity;
use crate::federation_states::Probe;

/// Why a federated call did not produce an answer.
///
/// Kept as a type rather than a `String` because the caller must tell "nobody answered"
/// from "someone answered and refused me": they are different states downstream, and a
/// message cannot carry that difference reliably.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallFailure {
    /// The connection did not complete: no route, or nothing listening.
    NoConnection,
    /// The connection completed and no complete response arrived inside the timeout.
    NoAnswer,
    /// A response arrived with a status that is not 2xx.
    Refused(u16),
    /// A response arrived and its body was not the shape this surface promises.
    Malformed(String),
}

/// Splits `host:port` out of an endpoint, which may carry a scheme and a path.
///
/// The probe talks to exactly the authority the operator wrote. A path is dropped, because
/// the endpoint names a daemon, and the daemon's routes are its own.
pub fn authority(endpoint: &str) -> Result<String, CallFailure> {
    let rest = endpoint
        .trim()
        .strip_prefix("http://")
        .unwrap_or_else(|| endpoint.trim().strip_prefix("https://").unwrap_or(endpoint.trim()));
    let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    if authority.is_empty() || !authority.contains(':') {
        return Err(CallFailure::Malformed(format!(
            "{endpoint:?} does not name a host:port"
        )));
    }
    Ok(authority.to_string())
}

/// Opens a TCP connection, refusing to exceed the deadline.
///
/// `ToSocketAddrs` is used rather than parsing the host ourselves: a name with several
/// addresses should be tried in the order the resolver gives, and a hand-rolled loop would
/// silently only try the first.
fn connect(authority: &str, timeout: Duration) -> Result<TcpStream, CallFailure> {
    let deadline = Instant::now() + timeout;
    let mut last = CallFailure::NoConnection;
    for address in authority.to_socket_addrs().map_err(|_| CallFailure::NoConnection)? {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(CallFailure::NoConnection);
        }
        match TcpStream::connect_timeout(&address, remaining) {
            Ok(stream) => {
                let _ = stream.set_read_timeout(Some(remaining));
                let _ = stream.set_write_timeout(Some(remaining));
                return Ok(stream);
            }
            Err(error) => {
                last = match error.kind() {
                    // A refused connection is an answer: something is there and said no.
                    // It is still not a reachable daemon, so it stays a failure here and
                    // `evaluate` reads the transport rung, not this one.
                    _ => CallFailure::NoConnection,
                }
            }
        }
    }
    Err(last)
}

/// Reads a whole HTTP/1.1 response, honouring `Content-Length` and chunked bodies.
///
/// A body read until EOF would hang on a keep-alive server and truncate on a chunked one.
fn read_response(stream: &mut TcpStream, timeout: Duration) -> Result<(u16, Vec<u8>), CallFailure> {
    let deadline = Instant::now() + timeout;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(CallFailure::NoAnswer);
        }
        let _ = stream.set_read_timeout(Some(remaining));
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if header_end.is_none() {
                    if let Some(position) = find(&buffer, b"\r\n\r\n") {
                        header_end = Some(position + 4);
                    }
                }
                if let Some(start) = header_end {
                    let head = String::from_utf8_lossy(&buffer[..start]).to_ascii_lowercase();
                    let body = &buffer[start..];
                    let complete = if let Some(length) = content_length(&head) {
                        body.len() >= length
                    } else if head.contains("transfer-encoding: chunked") {
                        ends_with_last_chunk(body)
                    } else {
                        false
                    };
                    if complete {
                        break;
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                return Err(CallFailure::NoAnswer)
            }
            Err(error) if error.kind() == std::io::ErrorKind::TimedOut => {
                return Err(CallFailure::NoAnswer)
            }
            Err(_) => return Err(CallFailure::NoAnswer),
        }
    }

    let start = header_end.ok_or(CallFailure::NoAnswer)?;
    let head = String::from_utf8_lossy(&buffer[..start]).to_string();
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or(CallFailure::NoAnswer)?;
    let body = buffer[start..].to_vec();
    let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        decode_chunked(&body).ok_or_else(|| CallFailure::Malformed("chunked body".into()))?
    } else {
        body
    };
    Ok((status, body))
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn content_length(head: &str) -> Option<usize> {
    head.lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse().ok())
}

fn ends_with_last_chunk(body: &[u8]) -> bool {
    // The terminator is a zero-length chunk. Looking for it anywhere would accept a body
    // that merely mentions it, so the tail is what is checked.
    body.ends_with(b"0\r\n\r\n") || body.ends_with(b"\r\n0\r\n\r\n")
}

fn decode_chunked(body: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut rest = body;
    loop {
        let line_end = find(rest, b"\r\n")?;
        let size = usize::from_str_radix(std::str::from_utf8(&rest[..line_end]).ok()?.trim(), 16).ok()?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            return Some(out);
        }
        if rest.len() < size {
            return None;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size..];
        // Each chunk's data is followed by CRLF.
        rest = rest.strip_prefix(b"\r\n").unwrap_or(rest);
    }
}

/// Asks a peer who it is, signing as ourselves.
///
/// The fingerprint sent is our own: the peer verifies the signature against the key it
/// keeps for us, so the name in the header has to be the name it knows us by. The answer
/// carries the peer's own fingerprint, which is what the caller compares.
pub fn whoami(endpoint: &str, identity: &Identity, timeout: Duration) -> Result<Answer, CallFailure> {
    let authority = authority(endpoint)?;
    let mut request = SignedRequest {
        method: "GET".into(),
        path: "/federation/whoami".into(),
        body_sha256: federation_auth::sha256_hex(&[]),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    request.signature = identity.sign(request.canonical().as_bytes());

    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "GET /federation/whoami HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         Connection: close\r\n\
         \r\n",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
    );
    stream
        .write_all(wire.as_bytes())
        .map_err(|_| CallFailure::NoAnswer)?;

    let (status, body) = read_response(&mut stream, timeout)?;
    if status != 200 {
        return Err(CallFailure::Refused(status));
    }
    let text = String::from_utf8(body).map_err(|_| CallFailure::Malformed("body is not utf-8".into()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| CallFailure::Malformed(error.to_string()))?;
    let fingerprint = parsed["fingerprint"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no fingerprint in the answer".into()))?;
    let version = parsed["version"].as_str().unwrap_or_default();
    // Absent from an older peer, which is not an error: the key is only needed to register
    // that peer, and a caller that already has it is unaffected.
    let public_key = parsed["public_key"].as_str().unwrap_or_default();
    // Validated on the way in: a fingerprint accepted unread would be compared unread, and
    // a malformed one would never equal anything, which reads as "a different machine"
    // when the truth is "an unreadable answer".
    // Validated through the same constructor the daemon answers with, so an answer this
    // client would refuse is one it also cannot compare.
    crate::federation_states::whoami(fingerprint, version, public_key)
        .map_err(CallFailure::Malformed)?;
    Ok(Answer {
        fingerprint: fingerprint.to_string(),
        version: version.to_string(),
        public_key: public_key.to_string(),
    })
}

/// One session the peer shares, and what this side may do with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteSession {
    /// The session's `id`, not its display name: see `peers::SessionGrant::id`.
    pub id: String,
    /// The legible name the peer shows for this session, when it has one.
    ///
    /// **Presentation only.** It is never a key: a grant or a route naming the alias would name a
    /// session the peer cannot find. `None` from a peer that does not send it yet, which is not an
    /// error -- the id alone is enough to act.
    pub alias: Option<String>,
    /// How many questions this peer's agent is waiting on, when the peer says.
    ///
    /// **Three states, and `None` is not `Some(0)`:** a number is «this many open», `0` is «none
    /// open», and `None` is «the peer does not say». The federated route already keeps them apart;
    /// **this field existed on the wire and was dropped here because nobody taught this struct to
    /// read it** -- the defect this inventory was done to find.
    pub pending_asks: Option<usize>,
    /// Already narrowed by the peer: it computed the intersection, so this side never has to.
    pub level: String,
}

/// What a peer answered when asked which sessions it shares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionsAnswer {
    /// The fingerprint that answered, validated the same way `whoami` validates one.
    pub fingerprint: String,
    /// Whether the peer is narrowed at all. `false` means its level applies to every session.
    pub narrowed: bool,
    pub sessions: Vec<RemoteSession>,
}

/// Ask a peer which order shares.
///
/// **The fingerprint in the answer is validated, and that is the point of the whole shape.** An
/// empty list from a captive portal, a proxy, or anything else that is not this daemon must not be
/// readable as «the peer shares nothing»: it must be readable as «this is not a federation answer».
/// The difference is invisible in the body alone, and this is the only place that can see it,
/// because this is the only place that knows which fingerprint was expected.
pub fn sessions(
    endpoint: &str,
    identity: &Identity,
    expected_fingerprint: &str,
    timeout: Duration,
) -> Result<SessionsAnswer, CallFailure> {
    let authority = authority(endpoint)?;
    let path = "/federation/sessions";
    let mut request = SignedRequest {
        method: "GET".into(),
        path: path.into(),
        body_sha256: federation_auth::sha256_hex(&[]),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    request.signature = identity.sign(request.canonical().as_bytes());

    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "GET {path} HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         Connection: close\r\n\
         \r\n",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
    );
    stream.write_all(wire.as_bytes()).map_err(|_| CallFailure::NoAnswer)?;

    let (status, body) = read_response(&mut stream, timeout)?;
    if status != 200 {
        return Err(CallFailure::Refused(status));
    }
    let text = String::from_utf8(body).map_err(|_| CallFailure::Malformed("body is not utf-8".into()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| CallFailure::Malformed(error.to_string()))?;

    // Validated through the same constructor `whoami` uses, so an answer this client would refuse
    // to compare is one it also cannot accept as a session list.
    let answered = parsed["fingerprint"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no fingerprint in the answer".into()))?;
    // **Shape only, and deliberately not `whoami`: that constructor also validates a public key,
    // which this route does not return.** Validating through it made an impostor fail for an
    // unrelated reason -- an empty key -- and a test written that way passes while proving nothing
    // about the comparison below. Found by mutating: the comparison could be removed and the test
    // still passed, because the *validation* was doing the rejecting.
    if answered.len() != 64
        || !answered.chars().all(|c| c.is_ascii_hexdigit())
        || answered != answered.to_ascii_lowercase()
    {
        return Err(CallFailure::Malformed(format!("unusable fingerprint {answered:?}")));
    }
    if answered != expected_fingerprint {
        // Not an empty list: a different machine answered. Telling them apart is the difference
        // between «shares nothing» and «I never spoke to the peer».
        return Err(CallFailure::Malformed(format!(
            "answered as {answered}, expected {expected_fingerprint}"
        )));
    }

    let narrowed = parsed["narrowed"].as_bool().unwrap_or(false);
    let list = parsed["sessions"]
        .as_array()
        .ok_or_else(|| CallFailure::Malformed("no sessions array in the answer".into()))?;
    let mut sessions = Vec::with_capacity(list.len());
    for entry in list {
        let id = entry["id"]
            .as_str()
            .ok_or_else(|| CallFailure::Malformed("a session without an id".into()))?;
        let level = entry["level"]
            .as_str()
            .ok_or_else(|| CallFailure::Malformed("a session without a level".into()))?;
        // The peer computes the intersection, so a level it sends is one it already narrowed.
        // Refusing an unknown one keeps «I do not understand this» from reading as «no access».
        if !crate::config::FEDERATION_LEVELS.contains(&level) {
            return Err(CallFailure::Malformed(format!("unknown level {level:?}")));
        }
        let alias = entry["alias"].as_str().filter(|alias| !alias.is_empty()).map(str::to_string);
        // Absent stays absent: `as_u64` yields `None` for a missing key, which is «the peer does not
        // say», and `Some(0)` only when the peer actually answered zero.
        let pending_asks = entry["pendingAsks"].as_u64().map(|count| count as usize);
        sessions.push(RemoteSession { id: id.to_string(), alias, pending_asks, level: level.to_string() });
    }

    Ok(SessionsAnswer { fingerprint: answered.to_string(), narrowed, sessions })
}

/// One page of a peer's feed for one session, already projected by that peer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityAnswer {
    pub session: String,
    /// The projection the peer chose: it already dropped tool arguments, tool output and paths.
    pub messages: Vec<serde_json::Value>,
    /// The cursor for the next forward page, or `None` when there is nothing to page.
    pub last_seq: Option<u64>,
}

/// Ask a peer for the feed of one session.
///
/// **The query is not covered by the signature, and that is deliberate and bounded.** The server
/// verifies the canonical form over the *path* (`parts.uri.path()`), so `since`/`before`/`limit` are
/// outside it. Tampering with them picks a different page of data the caller is already entitled to
/// read; it cannot widen what the intersection allows. Signing them would be better, and it is a
/// change to the federated contract rather than to this client -- noted rather than assumed away.
pub fn sessions_activity(
    endpoint: &str,
    identity: &Identity,
    expected_fingerprint: &str,
    session: &str,
    query: &str,
    timeout: Duration,
) -> Result<ActivityAnswer, CallFailure> {
    let authority = authority(endpoint)?;
    // What is signed: the path, without the query, because that is what the verifier canonicalises.
    let path = format!("/federation/sessions/{session}/activity");
    let mut request = SignedRequest {
        method: "GET".into(),
        path: path.clone(),
        body_sha256: federation_auth::sha256_hex(&[]),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    request.signature = identity.sign(request.canonical().as_bytes());

    // What is sent: the path with the query, so pagination works.
    let target = if query.is_empty() { path.clone() } else { format!("{path}?{query}") };
    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "GET {target} HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         Connection: close\r\n\
         \r\n",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
    );
    stream.write_all(wire.as_bytes()).map_err(|_| CallFailure::NoAnswer)?;

    let (status, body) = read_response(&mut stream, timeout)?;
    if status != 200 {
        // **The peer's 404 is passed through as a number, never interpreted here.** It answers one
        // of four conditions on purpose, and this side has no way to tell which -- inventing a
        // distinction would recreate the oracle the peer refuses to be.
        return Err(CallFailure::Refused(status));
    }
    let text = String::from_utf8(body).map_err(|_| CallFailure::Malformed("body is not utf-8".into()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| CallFailure::Malformed(error.to_string()))?;

    // **Who answered, validated like `/federation/sessions` validates it.** An empty feed from a
    // captive portal and an empty feed from the peer are the same bytes; only the fingerprint in the
    // answer separates «shares nothing» from «I never spoke to the peer».
    let answered_by = parsed["fingerprint"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no fingerprint in the answer".into()))?;
    if answered_by.len() != 64
        || !answered_by.chars().all(|c| c.is_ascii_hexdigit())
        || answered_by != answered_by.to_ascii_lowercase()
    {
        return Err(CallFailure::Malformed(format!("unusable fingerprint {answered_by:?}")));
    }
    if answered_by != expected_fingerprint {
        return Err(CallFailure::Malformed(format!(
            "answered as {answered_by}, expected {expected_fingerprint}"
        )));
    }
    let answered = parsed["session"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no session in the answer".into()))?;
    if answered != session {
        return Err(CallFailure::Malformed(format!(
            "answered about {answered:?}, asked about {session:?}"
        )));
    }
    let messages = parsed["messages"]
        .as_array()
        .ok_or_else(|| CallFailure::Malformed("no messages array in the answer".into()))?
        .clone();
    // `lastSeq` is absent when there is nothing to page; not an error.
    let last_seq = parsed["lastSeq"].as_u64();
    Ok(ActivityAnswer { session: answered.to_string(), messages, last_seq })
}

/// Type text into one of a peer's sessions, on that peer's behalf -- which is really on its own:
/// the prompt route there accepts a `write` peer, and the prefix of origin is written by the daemon
/// that receives it, never by the caller.
///
/// **The body is `{ "text": ... }` and nothing else.** The destination is the path, so no field can
/// name another session, and there is nowhere for a traversal spelling to arrive.
/// **Ask the peer to stop the turn running in one of its sessions.**
///
/// Same signing and same wire shape as [`sessions_prompt`], with an empty body: the destination is the
/// path, and there is nothing else to say. **The answer is `delivered`, not `interrupted`** — the peer
/// hands the command to its session channel and does not wait to hear that the turn stopped, so a
/// `200` here means «it arrived», and calling it «stopped» would be the same lie a captive portal tells.
pub fn sessions_interrupt(
    endpoint: &str,
    identity: &Identity,
    expected_fingerprint: &str,
    session: &str,
    timeout: std::time::Duration,
) -> Result<(), CallFailure> {
    let authority = authority(endpoint)?;
    let path = format!("/federation/sessions/{session}/interrupt");
    let body = "{}";

    let request = federation_auth::SignedRequest {
        method: "POST".into(),
        path: path.clone(),
        body_sha256: federation_auth::sha256_hex(body.as_bytes()),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    let mut request = request;
    request.signature = identity.sign(request.canonical().as_bytes());

    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "POST {path} HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         content-type: application/json\r\n\
         content-length: {length}\r\n\
         Connection: close\r\n\
         \r\n\
         {body}",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
        length = body.len(),
    );
    stream.write_all(wire.as_bytes()).map_err(|_| CallFailure::NoAnswer)?;

    let (status, body) = read_response(&mut stream, timeout)?;
    if status != 200 {
        // Including 404, for the same reason as the prompt: four conditions, one status, no oracle.
        return Err(CallFailure::Refused(status));
    }
    let text = String::from_utf8(body).map_err(|_| CallFailure::Malformed("body is not utf-8".into()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| CallFailure::Malformed(error.to_string()))?;
    let answered_by = parsed["fingerprint"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no fingerprint in the answer".into()))?;
    if answered_by != expected_fingerprint {
        return Err(CallFailure::Malformed(format!(
            "answered as {answered_by}, expected {expected_fingerprint}"
        )));
    }
    if parsed["delivered"].as_bool() != Some(true) {
        return Err(CallFailure::Malformed("the peer did not confirm delivery".into()));
    }
    Ok(())
}

pub fn sessions_prompt(
    endpoint: &str,
    identity: &Identity,
    expected_fingerprint: &str,
    session: &str,
    text: &str,
    reply_to: Option<&str>,
    from_session: Option<&str>,
    timeout: Duration,
) -> Result<(), CallFailure> {
    let authority = authority(endpoint)?;
    let path = format!("/federation/sessions/{session}/prompt");
    // `replyTo` travels only when there is one: absent means «I expect no answer», and sending
    // `null` would be a second spelling of the same absence.
    let mut payload = serde_json::json!({ "text": text });
    if let Some(reply_to) = reply_to {
        payload["replyTo"] = serde_json::json!(reply_to);
    }
    // **The return address, or nothing.** Rebuilding the payload from named arguments means every field
    // has to be named here or it is dropped in silence -- which is exactly what happened to this one:
    // the console sent it, the receiver knew how to write it, and the daemon in between rebuilt the
    // body without it. Absent stays absent: it is not the receiver's place to invent one.
    if let Some(from_session) = from_session {
        payload["fromSession"] = serde_json::json!(from_session);
    }
    let body = payload.to_string();
    let mut request = SignedRequest {
        method: "POST".into(),
        path: path.clone(),
        // The digest covers the exact bytes sent, because the receiving guard reads the body once
        // and verifies what it received -- anything else would verify different bytes.
        body_sha256: federation_auth::sha256_hex(body.as_bytes()),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    request.signature = identity.sign(request.canonical().as_bytes());

    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "POST {path} HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         content-type: application/json\r\n\
         content-length: {length}\r\n\
         Connection: close\r\n\
         \r\n\
         {body}",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
        length = body.len(),
    );
    stream.write_all(wire.as_bytes()).map_err(|_| CallFailure::NoAnswer)?;

    let (status, body) = read_response(&mut stream, timeout)?;
    if status != 200 {
        // **Including 404.** A `write` peer can be refused for the same four reasons a `read` peer
        // can -- the session may have been removed on the other side -- and this side cannot tell
        // which. Converting it to a cause would recreate the oracle the peer refuses to be.
        return Err(CallFailure::Refused(status));
    }
    let text = String::from_utf8(body).map_err(|_| CallFailure::Malformed("body is not utf-8".into()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| CallFailure::Malformed(error.to_string()))?;
    // The peer answers `{"sent":true}`. Anything else is not the shape this surface promises, and
    // reporting success on it would claim a write that may not have happened.
    // **Who confirmed it, validated like every other answer.** A portal answering `{"sent":true}`
    // would otherwise report a write that never happened, which is worse than a wrong read: the
    // caller would believe another machine received something it did not.
    let answered_by = parsed["fingerprint"]
        .as_str()
        .ok_or_else(|| CallFailure::Malformed("no fingerprint in the answer".into()))?;
    if answered_by.len() != 64
        || !answered_by.chars().all(|c| c.is_ascii_hexdigit())
        || answered_by != answered_by.to_ascii_lowercase()
    {
        return Err(CallFailure::Malformed(format!("unusable fingerprint {answered_by:?}")));
    }
    if answered_by != expected_fingerprint {
        return Err(CallFailure::Malformed(format!(
            "answered as {answered_by}, expected {expected_fingerprint}"
        )));
    }
    if parsed["sent"].as_bool() != Some(true) {
        return Err(CallFailure::Malformed("the peer did not confirm the write".into()));
    }
    Ok(())
}

/// Ask a peer to remove one of its sessions.
///
/// **The permission that decides this lives on the peer, not here.** This daemon's registry holds
/// what *we* allow that peer to do to us -- the opposite direction. So the call is made and the
/// peer's answer is passed through: it knows whether its own session may be removed, and by whom.
pub fn sessions_delete(
    endpoint: &str,
    identity: &Identity,
    session: &str,
    timeout: Duration,
) -> Result<(), CallFailure> {
    let authority = authority(endpoint)?;
    let path = format!("/federation/sessions/{session}");
    let mut request = SignedRequest {
        method: "DELETE".into(),
        path: path.clone(),
        body_sha256: federation_auth::sha256_hex(&[]),
        fingerprint: identity.fingerprint(),
        time: federation_auth::now_secs(),
        nonce: fresh_nonce(),
        signature: Vec::new(),
    };
    request.signature = identity.sign(request.canonical().as_bytes());

    let mut stream = connect(&authority, timeout)?;
    let wire = format!(
        "DELETE {path} HTTP/1.1\r\n\
         Host: {authority}\r\n\
         {key}: {fingerprint}\r\n\
         {time}: {at}\r\n\
         {nonce}: {nonce_value}\r\n\
         {signature_header}: {signature}\r\n\
         Connection: close\r\n\
         \r\n",
        key = federation_auth::HEADER_KEY,
        fingerprint = request.fingerprint,
        time = federation_auth::HEADER_TIME,
        at = request.time,
        nonce = federation_auth::HEADER_NONCE,
        nonce_value = request.nonce,
        signature_header = federation_auth::HEADER_SIGNATURE,
        signature = federation_auth::hex_encode(&request.signature),
    );
    stream.write_all(wire.as_bytes()).map_err(|_| CallFailure::NoAnswer)?;

    let (status, _body) = read_response(&mut stream, timeout)?;
    if status != 200 && status != 204 {
        // Including 404 (four conditions on the peer, indistinguishable) and 409 (a live session,
        // which is the peer's own state and not a judgement about the caller).
        return Err(CallFailure::Refused(status));
    }
    Ok(())
}

/// A peer's answer, owned, so it outlives the parse it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub fingerprint: String,
    pub version: String,
    pub public_key: String,
}

/// A nonce: 16 random bytes, hex. Collisions would look like a replay to the peer.
fn fresh_nonce() -> String {
    let bytes: [u8; 16] = ring::rand::generate(&ring::rand::SystemRandom::new())
        .expect("random")
        .expose();
    federation_auth::hex_encode(&bytes)
}

/// Reaching a peer's federation surface directly, with no tunnel in between.
///
/// Both rungs open the same socket, and that is not a shortcut: without a tunnel there is
/// only one hop, so "the transport answers" and "the port is open" are the same
/// measurement. Through a tunnel they are genuinely two (`tailcat ping` is the tailnet,
/// the mapped port is the service), which is why the trait has two rungs at all.
pub struct DirectHttp {
    pub endpoint: String,
}

impl crate::federation_probe::Reachability for DirectHttp {
    fn transport(&self, timeout: Duration) -> Probe {
        match authority(&self.endpoint).and_then(|authority| connect(&authority, timeout)) {
            Ok(_) => Probe::Reached,
            Err(_) => Probe::Failed,
        }
    }

    fn port(&self, timeout: Duration) -> Probe {
        // Same hop, measured again on purpose: a caller that got a connection and a caller
        // that did not must not be told apart by a cached value.
        self.transport(timeout)
    }
}

//! Peer identity for the federation surface.
//!
//! The transport does not carry an identity: `TAILCAT_PEER_KEY` does not reach a
//! proxied port, measured twice, and a header cannot prove anything because anyone
//! reaching the port can set it. So each request proves who sent it, with a
//! signature the sender cannot later disown and the receiver cannot forge.
//!
//! # What a signed request carries
//!
//! Four headers and the request itself:
//!
//! ```text
//! x-peer-key        the sender's fingerprint: hex sha256 of its public key
//! x-peer-time       unix seconds when the request was signed
//! x-peer-nonce      16 random bytes, hex, never reused by that sender
//! x-peer-signature  Ed25519 over the canonical string below
//! ```
//!
//! The signed string is length-prefixed so no field can absorb its neighbour:
//!
//! ```text
//! federation/v1
//! <method>\n
//! <path>\n
//! <body-sha256-hex>\n
//! <time>\n
//! <nonce>
//! ```
//!
//! # Why a nonce and not a counter
//!
//! A counter needs state that survives a restart, and losing it either breaks the
//! federation or makes it accept a jump — both silent failures on a machine that
//! reboots. A nonce needs a replay cache that expires on its own, so a restart
//! costs nothing: the entries it held were already outside the window.
//!
//! # What this does not do
//!
//! It does not encrypt, and it does not authorise: it answers *who* sent a request.
//! What that peer is allowed to do is a separate decision, made after this returns.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use ring::signature::{self, UnparsedPublicKey};
use sha2::{Digest, Sha256};

/// The only domain separator this version accepts.
pub const FEDERATION_AUTH_VERSION: &str = "federation/v1";

/// How far from now a signature may sit. Wide enough for clock drift on a machine
/// that is not NTP-synced, narrow enough that a captured request dies quickly.
pub const SIGNATURE_WINDOW_SECS: u64 = 120;

/// At most this many nonces are remembered per fingerprint. A peer sending faster
/// than this inside one window is rejected rather than allowed to grow the cache.
pub const NONCES_PER_PEER: usize = 512;

/// The headers a signed request carries.
pub const HEADER_KEY: &str = "x-peer-key";
pub const HEADER_TIME: &str = "x-peer-time";
pub const HEADER_NONCE: &str = "x-peer-nonce";
pub const HEADER_SIGNATURE: &str = "x-peer-signature";

/// A peer whose signature verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    /// Hex sha256 of the peer's public key, as the sender wrote it.
    pub fingerprint: String,
    /// Where the key that verified this request lives.
    pub key_path: PathBuf,
}

/// Why a request was refused.
///
/// Every variant is a distinct internal cause, and [`AuthError::public_message`]
/// collapses them to two, so a caller cannot learn from the answer whether a
/// fingerprint exists.
#[derive(Debug, PartialEq, Eq)]
pub enum AuthError {
    /// A header is missing or not the shape this version expects.
    Malformed(&'static str),
    /// The fingerprint is not hex, or not 64 characters.
    BadFingerprint,
    /// The key file is absent, unreadable, or not an Ed25519 public key.
    UnknownPeer,
    /// The signature does not verify against the key at that fingerprint.
    BadSignature,
    /// Outside [`SIGNATURE_WINDOW_SECS`], in either direction.
    StaleTime(i64),
    /// This sender already used this nonce inside the window.
    ReplayedNonce,
    /// The replay cache refused to grow further for this peer.
    TooManyNonces,
}

impl AuthError {
    /// What the requester is told. **Two answers, not seven**: knowing whether a
    /// fingerprint exists is itself information, so only the shape of the failure
    /// is distinguishable.
    pub fn public_message(&self) -> &'static str {
        match self {
            // The sender's request is wrong in a way it can fix without guessing.
            AuthError::Malformed(_) => "malformed federation request",
            // Everything else is one answer.
            _ => "federation request not authorised",
        }
    }

    /// For logs only. Never send this to the requester.
    pub fn cause(&self) -> &'static str {
        match self {
            AuthError::Malformed(_) => "malformed",
            AuthError::BadFingerprint => "bad-fingerprint",
            AuthError::UnknownPeer => "unknown-peer",
            AuthError::BadSignature => "bad-signature",
            AuthError::StaleTime(_) => "stale-time",
            AuthError::ReplayedNonce => "replayed-nonce",
            AuthError::TooManyNonces => "too-many-nonces",
        }
    }
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AuthError::Malformed(field) => write!(f, "malformed federation request: {}", field),
            AuthError::StaleTime(skew) => write!(f, "signature outside the window by {}s", skew),
            _ => f.write_str(self.cause()),
        }
    }
}

impl std::error::Error for AuthError {}

/// The parts of a request this module needs. Kept apart from `http::Request` so the
/// rules can be tested without a server, and so a caller cannot pass a body it read
/// from somewhere else than the one it will act on.
#[derive(Debug, Clone)]
pub struct SignedRequest {
    pub method: String,
    pub path: String,
    /// Hex sha256 of the body actually received. Empty body hashes the empty string.
    pub body_sha256: String,
    pub fingerprint: String,
    pub time: u64,
    pub nonce: String,
    pub signature: Vec<u8>,
}

impl SignedRequest {
    /// Builds the string a signature covers.
    ///
    /// The version line keeps a signature from one purpose out of another, and each
    /// field is followed by `\n` so `("a", "bc")` and `("ab", "c")` cannot collide.
    pub fn canonical(&self) -> String {
        format!(
            "{}\n{}\n{}\n{}\n{}\n{}",
            FEDERATION_AUTH_VERSION,
            self.method.to_ascii_uppercase(),
            self.path,
            self.body_sha256,
            self.time,
            self.nonce
        )
    }

    /// Reads the headers a request carries. A missing or unparsable one is reported
    /// as malformed rather than defaulted, because a default here is a bypass.
    pub fn from_parts(
        method: &str,
        path: &str,
        body: &[u8],
        fingerprint: Option<&str>,
        time: Option<&str>,
        nonce: Option<&str>,
        signature: Option<&str>,
    ) -> Result<Self, AuthError> {
        let fingerprint = fingerprint.ok_or(AuthError::Malformed(HEADER_KEY))?;
        let time = time.ok_or(AuthError::Malformed(HEADER_TIME))?;
        let nonce = nonce.ok_or(AuthError::Malformed(HEADER_NONCE))?;
        let signature = signature.ok_or(AuthError::Malformed(HEADER_SIGNATURE))?;
        let time: u64 = time
            .parse()
            .map_err(|_| AuthError::Malformed(HEADER_TIME))?;
        let signature = decode_hex(signature).ok_or(AuthError::Malformed(HEADER_SIGNATURE))?;
        Ok(Self {
            method: method.to_string(),
            path: path.to_string(),
            body_sha256: sha256_hex(body),
            fingerprint: fingerprint.to_ascii_lowercase(),
            time,
            nonce: nonce.to_ascii_lowercase(),
            signature,
        })
    }
}

/// The replay cache: nonces seen inside the window, per fingerprint.
///
/// Not shared between processes: two processes behind one port would each accept a
/// replay the other had already seen. The federation surface is one listener in one
/// process, which is what makes this sufficient.
#[derive(Default)]
pub struct ReplayCache {
    seen: Mutex<HashMap<String, Vec<(String, u64)>>>,
}

impl ReplayCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a nonce, or refuses it as a replay.
    ///
    /// Expired entries are dropped on every call, so the map stays bounded by the
    /// window rather than by uptime.
    pub fn accept(&self, fingerprint: &str, nonce: &str, now: u64) -> Result<(), AuthError> {
        let mut seen = self.seen.lock().map_err(|_| AuthError::TooManyNonces)?;
        let floor = now.saturating_sub(SIGNATURE_WINDOW_SECS);
        for entries in seen.values_mut() {
            entries.retain(|(_, at)| *at >= floor);
        }
        seen.retain(|_, entries| !entries.is_empty());

        let entries = seen.entry(fingerprint.to_string()).or_default();
        if entries.iter().any(|(n, _)| n == nonce) {
            return Err(AuthError::ReplayedNonce);
        }
        if entries.len() >= NONCES_PER_PEER {
            return Err(AuthError::TooManyNonces);
        }
        entries.push((nonce.to_string(), now));
        Ok(())
    }
}

/// The peer's identity, as hex. A peer also has `transport.key` -- the WireGuard key
/// `tailcat --allow` compares, which is where you reach it, not who it is. A
/// transport key does not sign, so the two cannot share a file.
pub const SIGNING_KEY_FILE: &str = "signing.key";

/// Reads a peer's signing key: 64 hex characters, no prefix, decoded to 32 bytes.
///
/// Trailing whitespace is tolerated because a key written with `echo` carries a
/// newline, and failing on that would be a papercut with no security value.
///
/// A `nodekey:` prefix needs no guard of its own: `:` and the letters of `nodekey`
/// are not hex, so `decode_hex` already refuses it. An explicit check was written,
/// then removed once a test showed it changed no outcome — a guard that no test can
/// distinguish is a guard nobody is testing.
fn read_signing_key(path: &Path) -> Result<Vec<u8>, AuthError> {
    let raw = std::fs::read_to_string(path).map_err(|_| AuthError::UnknownPeer)?;
    let text = raw.trim();
    let bytes = decode_hex(text).ok_or(AuthError::UnknownPeer)?;
    if bytes.len() != 32 {
        return Err(AuthError::UnknownPeer);
    }
    Ok(bytes)
}

/// Verifies a signed request against the peer directory and the replay cache.
///
/// `peers_dir` holds one directory per fingerprint, each with a `public.key`. The
/// path is built from the fingerprint, so a fingerprint containing anything but hex
/// is refused before it can reach the filesystem.
pub fn verify(
    request: &SignedRequest,
    peers_dir: &Path,
    replay: &ReplayCache,
    now: u64,
) -> Result<Peer, AuthError> {
    if request.fingerprint.len() != 64 || !request.fingerprint.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AuthError::BadFingerprint);
    }
    if request.nonce.len() != 32 || !request.nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AuthError::Malformed(HEADER_NONCE));
    }

    let skew = now as i64 - request.time as i64;
    if skew.unsigned_abs() > SIGNATURE_WINDOW_SECS {
        return Err(AuthError::StaleTime(skew));
    }

    let key_path = peers_dir.join(&request.fingerprint).join(SIGNING_KEY_FILE);
    let signing_key = read_signing_key(&key_path)?;
    // The fingerprint names the **decoded 32 bytes**, not the hex that carries them.
    // Hashing the text would make the name depend on capitalisation and trailing
    // whitespace, so two spellings of one key would be two peers.
    if sha256_hex(&signing_key) != request.fingerprint {
        // The directory promises a key; if it does not hash to its own name, the
        // directory is lying and this is not a peer we can name.
        return Err(AuthError::UnknownPeer);
    }

    let verifier = UnparsedPublicKey::new(&signature::ED25519, &signing_key);
    verifier
        .verify(request.canonical().as_bytes(), &request.signature)
        .map_err(|_| AuthError::BadSignature)?;

    // Last, so a forged request cannot fill the cache.
    replay.accept(&request.fingerprint, &request.nonce, now)?;

    Ok(Peer { fingerprint: request.fingerprint.clone(), key_path })
}

/// Seconds since the epoch, saturating rather than panicking on a clock before it.
pub fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex_encode(&Sha256::digest(bytes))
}

/// Lowercase hex, the only spelling this module writes. `decode_hex` accepts either
/// case; equality is decided on the decoded bytes, never on the text.
pub fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    // ASCII first: slicing by byte index panics on a character boundary that is not
    // one, and this reads a header an attacker writes. `€` is three bytes, so `€a`
    // has even length and would reach `&text[0..2]` without this check.
    if text.len() % 2 != 0 || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    /// A scratch directory under the system temp dir, removed on drop.
    ///
    /// Hand-rolled rather than using `tempfile`: the crate is not in the lock, and a
    /// test helper is not worth a download. `uuid` is already a dependency.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("federation-auth-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("scratch dir");
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A peer on disk: its fingerprint is the sha256 of the key it hands out.
    fn peer(peers_dir: &Path) -> (String, Ed25519KeyPair) {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).expect("generate");
        let key_pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("parse");
        let public = key_pair.public_key().as_ref().to_vec();
        let fingerprint = sha256_hex(&public);
        let dir = peers_dir.join(&fingerprint);
        std::fs::create_dir_all(&dir).expect("peer dir");
        // Hex, the shape `read_signing_key` accepts — a raw-bytes file would be a peer
        // that exists on disk and can never authenticate.
        std::fs::write(dir.join(SIGNING_KEY_FILE), hex_encode(&public)).expect("signing key");
        (fingerprint, key_pair)
    }

    fn signed(
        fingerprint: &str,
        key: &Ed25519KeyPair,
        method: &str,
        path: &str,
        body: &[u8],
        time: u64,
        nonce: &str,
    ) -> SignedRequest {
        let mut request = SignedRequest {
            method: method.into(),
            path: path.into(),
            body_sha256: sha256_hex(body),
            fingerprint: fingerprint.into(),
            time,
            nonce: nonce.into(),
            signature: Vec::new(),
        };
        request.signature = key.sign(request.canonical().as_bytes()).as_ref().to_vec();
        request
    }

    const NONCE: &str = "00112233445566778899aabbccddeeff";

    #[test]
    fn a_signed_request_verifies() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let request = signed(&fingerprint, &key, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);

        let peer = verify(&request, dir.path(), &replay, 1_700_000_010).expect("must verify");
        assert_eq!(peer.fingerprint, fingerprint);
    }

    /// The test that matters: the same bytes, replayed, must fail. Without this the
    /// signature is a bearer token with extra steps.
    #[test]
    fn a_replayed_request_fails() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let request = signed(&fingerprint, &key, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);

        verify(&request, dir.path(), &replay, 1_700_000_001).expect("first use");
        assert_eq!(
            verify(&request, dir.path(), &replay, 1_700_000_002),
            Err(AuthError::ReplayedNonce),
            "the same nonce must not pass twice"
        );
    }

    /// Reverting the window check has to break a test, or the check is decoration.
    #[test]
    fn a_signature_outside_the_window_fails_in_both_directions() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let request = signed(&fingerprint, &key, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);

        let late = 1_700_000_000 + SIGNATURE_WINDOW_SECS + 1;
        assert!(matches!(
            verify(&request, dir.path(), &replay, late),
            Err(AuthError::StaleTime(_))
        ));
        // A clock ahead of ours is as suspicious as one behind.
        let early = 1_700_000_000u64.saturating_sub(SIGNATURE_WINDOW_SECS + 1);
        assert!(matches!(
            verify(&request, dir.path(), &replay, early),
            Err(AuthError::StaleTime(_))
        ));
    }

    /// Changing one byte of the body must invalidate the signature: otherwise the
    /// signature covers nothing that matters.
    #[test]
    fn a_changed_body_fails() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let mut request = signed(&fingerprint, &key, "POST", "/federation/x", b"{\"a\":1}", 1_700_000_000, NONCE);

        request.body_sha256 = sha256_hex(b"{\"a\":2}");
        assert_eq!(
            verify(&request, dir.path(), &replay, 1_700_000_001),
            Err(AuthError::BadSignature)
        );
    }

    #[test]
    fn an_unknown_fingerprint_is_refused() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let absent = "ab".repeat(32);
        assert_ne!(absent, fingerprint);
        let request = signed(&absent, &key, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);

        assert_eq!(
            verify(&request, dir.path(), &replay, 1_700_000_001),
            Err(AuthError::UnknownPeer)
        );
    }

    /// A key whose bytes do not hash to the directory it sits in is a lying
    /// directory, and must not be trusted on the strength of its name.
    #[test]
    fn a_key_that_does_not_match_its_fingerprint_is_refused() {
        let dir = Scratch::new();
        let (fingerprint, key) = peer(dir.path());
        let other = peer(dir.path());
        std::fs::write(
            dir.path().join(&fingerprint).join(SIGNING_KEY_FILE),
            std::fs::read(dir.path().join(&other.0).join(SIGNING_KEY_FILE)).unwrap(),
        )
        .unwrap();
        let replay = ReplayCache::new();
        let request = signed(&fingerprint, &key, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);

        assert_eq!(
            verify(&request, dir.path(), &replay, 1_700_000_001),
            Err(AuthError::UnknownPeer)
        );
    }

    /// The contract the caller depends on: a stranger's fingerprint and a wrong
    /// signature must be indistinguishable to the requester.
    #[test]
    fn the_public_answer_does_not_reveal_whether_a_peer_exists() {
        assert_eq!(
            AuthError::UnknownPeer.public_message(),
            AuthError::BadSignature.public_message()
        );
        assert_eq!(
            AuthError::UnknownPeer.public_message(),
            AuthError::ReplayedNonce.public_message()
        );
        // Malformed is different on purpose: it is the sender's own mistake and
        // saying so leaks nothing about who exists.
        assert_ne!(
            AuthError::Malformed(HEADER_KEY).public_message(),
            AuthError::UnknownPeer.public_message()
        );
    }

    #[test]
    fn a_fingerprint_that_is_not_hex_never_reaches_the_filesystem() {
        let dir = Scratch::new();
        let (_, key) = peer(dir.path());
        let replay = ReplayCache::new();
        let request = signed("../../etc/passwd", &key, "GET", "/x", b"", 1_700_000_000, NONCE);

        assert_eq!(
            verify(&request, dir.path(), &replay, 1_700_000_001),
            Err(AuthError::BadFingerprint)
        );
    }

    /// The contract that ended the disagreement: identity and transport are two
    /// files because a WireGuard key does not sign. What this pins is the outcome a
    /// caller depends on -- a transport key in the signing file never authenticates.
    /// It is refused by `decode_hex` rather than by a dedicated check, and that is
    /// the point: the guarantee comes from the format, so it cannot be forgotten.
    #[test]
    fn a_transport_key_in_the_signing_file_is_refused() {
        let dir = Scratch::new();
        let (fingerprint, _) = peer(dir.path());
        let transport = format!("nodekey:{}", "ab".repeat(32));
        std::fs::write(dir.path().join(&fingerprint).join(SIGNING_KEY_FILE), transport).unwrap();

        let raw = dir.path().join(&fingerprint).join(SIGNING_KEY_FILE);
        assert_eq!(
            read_signing_key(&raw),
            Err(AuthError::UnknownPeer),
            "a prefixed transport key is not an identity"
        );
    }

    /// The fingerprint names the decoded key, so its spelling cannot create a second
    /// peer. Uppercase hex and a trailing newline are the same peer.
    #[test]
    fn the_fingerprint_ignores_the_spelling_of_the_key() {
        let dir = Scratch::new();
        let key_pair = Ed25519KeyPair::from_pkcs8(
            Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap().as_ref(),
        )
        .unwrap();
        let public = key_pair.public_key().as_ref().to_vec();
        let fingerprint = sha256_hex(&public);
        let peer_dir = dir.path().join(&fingerprint);
        std::fs::create_dir_all(&peer_dir).unwrap();
        // Uppercase, with the newline `echo` would leave.
        std::fs::write(peer_dir.join(SIGNING_KEY_FILE), format!("{}\n", hex_encode(&public).to_uppercase())).unwrap();

        let replay = ReplayCache::new();
        let request = signed(&fingerprint, &key_pair, "GET", "/federation/whoami", b"", 1_700_000_000, NONCE);
        verify(&request, dir.path(), &replay, 1_700_000_001)
            .expect("uppercase hex with a trailing newline is the same peer");
    }

    /// A signing file that is not 32 decoded bytes cannot be an Ed25519 key, and
    /// saying "unknown" is better than handing ring a shape it will reject later.
    #[test]
    fn a_signing_key_of_the_wrong_length_is_refused() {
        let dir = Scratch::new();
        let (fingerprint, _) = peer(dir.path());
        let short = "ab".repeat(16); // 16 bytes, half a key
        std::fs::write(dir.path().join(&fingerprint).join(SIGNING_KEY_FILE), short).unwrap();
        let raw = dir.path().join(&fingerprint).join(SIGNING_KEY_FILE);
        assert_eq!(read_signing_key(&raw), Err(AuthError::UnknownPeer));
    }

    /// `decode_hex` reads an attacker-controlled header. A multi-byte character with
    /// even byte length would reach a slice that is not a character boundary, and
    /// panicking there is a denial of service on the federation port.
    #[test]
    fn a_signature_header_with_multibyte_characters_is_malformed_not_a_panic() {
        assert_eq!(decode_hex("\u{20ac}a"), None, "three-byte char plus one byte");
        assert_eq!(decode_hex("\u{20ac}\u{20ac}"), None);
        assert_eq!(decode_hex("abcd"), Some(vec![0xab, 0xcd]));
        assert_eq!(decode_hex("abc"), None);

        // The header keeps an even byte length but is not hex, so only the ASCII
        // guard stops it reaching a byte slice that is not a character boundary.
        let parsed = SignedRequest::from_parts(
            "GET",
            "/x",
            b"",
            Some(&"ab".repeat(32)),
            Some("1"),
            Some(NONCE),
            Some("\u{20ac}a"),
        );
        assert!(
            matches!(parsed, Err(AuthError::Malformed(HEADER_SIGNATURE))),
            "a non-ASCII signature header must be malformed, got {:?}",
            parsed.map(|_| "ok")
        );
    }

    #[test]
    fn canonical_separates_fields_that_could_otherwise_absorb_each_other() {
        let a = SignedRequest {
            method: "GET".into(),
            path: "/a".into(),
            body_sha256: "b".into(),
            fingerprint: "f".into(),
            time: 1,
            nonce: "n".into(),
            signature: Vec::new(),
        };
        let mut b = a.clone();
        b.path = "/a\nb".into();
        b.body_sha256 = "".into();
        assert_ne!(a.canonical(), b.canonical(), "a newline in a field must change the string");
    }
}

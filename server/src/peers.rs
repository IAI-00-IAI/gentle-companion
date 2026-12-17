//! Peer registry for the federation surface.
//!
//! A peer is a directory named by the fingerprint of its signing key:
//!
//! ```text
//! <data_dir>/peers/<sha256(signing.key bytes)>/
//!     transport.key   nodekey:<64 hex>   how I reach it: a wireguard key, an address
//!     signing.key     <64 hex>           who it is: an ed25519 key, an identity
//!     meta.json       { label, added_at, level, last_seen }
//! ```
//!
//! Two keys, not one, because they answer two different questions. A wireguard key
//! cannot sign, so asking one file to do both would produce a crypto error dressed
//! up as "invalid key".
//!
//! The fingerprint is computed from the **decoded bytes** of `signing.key`, never
//! from its hex text and never from `transport.key`. Hashing the text would make
//! `AB..` and `ab..` two different peers, so rewriting the file in capitals would
//! break federation with no error at all. Hashing transport would rename a peer
//! whenever its tunnel moved: an address changes with CGNAT, a name gets reclaimed.
//!
//! The directory name is the fingerprint, never the label. A label is a comment:
//! two machines may claim the same one and nothing would notice, because nothing
//! checks it.
//!
//! The list handed to `tailcat --allow` is derived from `transport.key` and never
//! written by hand. The parallel is exact: the nftables rules listed UIDs by hand
//! and the fourth agent was born unaudited.

use crate::config::FEDERATION_LEVELS;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Decode exactly 32 bytes from 64 hex characters, either case.
///
/// Decoding is what makes the fingerprint an identity rather than a spelling: the
/// same key written in capitals and in lowercase is the same 32 bytes and therefore
/// the same peer.
fn decode_signing_key(key: &str) -> Result<[u8; 32], String> {
    if key.len() != 64 {
        return Err(format!("a signing key is 64 hex characters, found {}", key.len()));
    }
    let mut bytes = [0u8; 32];
    for (index, pair) in key.as_bytes().chunks(2).enumerate() {
        let text = std::str::from_utf8(pair).map_err(|_| "a signing key is hex text".to_string())?;
        bytes[index] = u8::from_str_radix(text, 16)
            .map_err(|_| format!("a signing key is hex, found {text:?}"))?;
    }
    Ok(bytes)
}

/// The fingerprint of a peer: hex sha256 of the 32 decoded bytes of its signing key.
///
/// The same shape `main.rs` uses for tokens and `federation_auth.rs` documents for
/// `x-peer-key` ("hex sha256 of its public key"). Trimming first means a trailing
/// newline from an editor cannot change who a peer is.
pub fn fingerprint(signing_key: &str) -> Result<String, String> {
    let bytes = decode_signing_key(signing_key.trim())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

/// What a peer's `meta.json` holds. `last_seen` is optional because a peer that has
/// never connected is a peer, not an error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerMeta {
    pub label: String,
    pub added_at: String,
    pub level: String,
    #[serde(default)]
    pub last_seen: Option<String>,
    /// Where this peer's federation surface answers, when it is known.
    ///
    /// `transport.key` is a WireGuard node key: it says how to reach the peer's tunnel,
    /// not what URL to ask. Through a tunnel the answer is "whatever `tailcat` mapped on
    /// my side", which this file cannot know. So probing needs an address, and a peer
    /// without one is not unreachable -- it is unmeasured, which is a different thing and
    /// is reported as such.
    #[serde(default)]
    pub endpoint: Option<String>,
    /// Tailcat's tunnel address. This is distinct from `transport.key` and is secret.
    #[serde(default)]
    pub address: Option<String>,
    /// Which of **our** sessions this peer may see, and how far it may go with each.
    ///
    /// `None` means «not narrowed»: the peer's `level` applies to every session, which is the
    /// behaviour of every registry written before this field existed. It does **not** mean «no
    /// sessions» -- that is `Some(vec![])`, and the two answer opposite questions, one of which
    /// refuses work the operator expects to work.
    ///
    /// `#[serde(default)]` is correct here and **not** what saves an old registry: serde already
    /// treats `Option` as absent-when-missing, so removing this attribute leaves the real file
    /// parsing. Measured 2026-12-08 — the first version of the comment above claimed otherwise.
    /// What actually breaks old registries is changing the type away from `Option` without a
    /// default: `Vec<SessionGrant>` fails with `missing field 'sessions', line: 8`, and that is the
    /// mutation `a_meta_json_without_the_sessions_field_still_parses` was checked against.
    ///
    /// The attribute stays because it states the intent at the field and survives a future change
    /// of type; the test is what keeps the intent true.
    ///
    /// **A level here can only narrow, never widen** (S4): the effective permission for a session
    /// is the intersection with the peer's `level`, never the union. A peer with `write` and one
    /// session at `read` cannot write in that session.
    #[serde(default)]
    pub sessions: Option<Vec<SessionGrant>>,
}

/// One session, and how far one peer may go with it.
///
/// The name is the session's name **as this daemon knows it**, and the grant lives inside that
/// peer's own `meta.json` -- so the pair «this peer, this name» is already the composite key S3
/// needs. Two machines can each have a session called `work` and neither list can reach the
/// other's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionGrant {
    /// **The session's `id` — the key of this daemon's `sessions` map, which for Pi is a UUID.**
    ///
    /// Not its display name. `GET /api/sessions/{id}/activity` resolves and
    /// `GET /api/sessions/{name}/activity` answers 404, measured 2026-12-09: a grant carrying the
    /// legible label would name a session the daemon cannot find, so the narrowing would grant
    /// nothing while looking correct. The field was called `name` and that read as «the readable
    /// name» to everyone who touched it -- the same shape as `nodeKey`, which read as a key and was
    /// not one.
    pub id: String,
    /// `read` or `write`. Intersected with the peer's `level`, never widened by it.
    pub level: String,
}

/// A peer read from the registry.
///
/// `fingerprint` is the directory name, verified against `signing_key` — not a value
/// taken on trust. `transport_key` is what `--allow` receives; `signing_key` is what
/// names the directory and what a verifier checks signatures against.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub fingerprint: String,
    pub dir: PathBuf,
    pub transport_key: String,
    pub signing_key: String,
    pub meta: PeerMeta,
}

/// What a peer may do to **this** daemon.
///
/// The level lives in our registry, so it is what we allow them to do to us -- never what
/// they allow us. The opposite permission is in their registry and is not visible from here,
/// which is why an interface that showed one value for both directions would be lying about
/// half of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Look and ask: listing peers, reading activity, reading identity, measuring a peer.
    Read,
    /// Change this daemon's state at the peer's request.
    ///
    /// No product route requires it yet, so in a release build nothing constructs this variant:
    /// the list has no write entry until a write operation exists, and inventing one to keep the
    /// compiler quiet would be the theatre this whole task is against.
    #[allow(dead_code)]
    Write,
}

impl Access {
    /// The level a peer must hold for this access.
    ///
    /// Reported in a refusal beside the level actually stored, because the two together are
    /// the remedy: an operator who sees `read` and `write` knows which of the two to change.
    pub fn required_level(self) -> &'static str {
        match self {
            Access::Read => "read",
            Access::Write => "write",
        }
    }
}

/// Whether a level stored in our registry permits an access.
///
/// An explicit list of the pairs this daemon grants, and never "anything that is not GET".
/// A rule of thumb would open a read the day a read is added as a POST, and it would grant a
/// permission nobody wrote down; here a new route stays denied until someone adds the arm
/// that permits it, and the route list in `main.rs` will not compile without naming an access.
///
/// A level this daemon never stored -- hand-edited into `meta.json`, or written by a version
/// that knew others -- permits nothing at all. Read is granted by the levels in
/// [`FEDERATION_LEVELS`], not by the accident of not being `write`.
pub fn permits(level: &str, access: Access) -> bool {
    match (access, level) {
        (Access::Read, "read") | (Access::Read, "write") => true,
        (Access::Write, "write") => true,
        _ => false,
    }
}

/// A peer to register. There is deliberately no fingerprint field: the name of a peer
/// is derived from its signing key, so a caller cannot register a key under a name that
/// does not hash to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPeer {
    pub label: String,
    pub signing_key: String,
    pub transport_key: String,
    pub endpoint: Option<String>,
    pub address: Option<String>,
    pub level: String,
}

/// Why a peer could not be registered.
///
/// `Invalid` names the request field so the console can point at the one to fix, and
/// `AlreadyExists` names the fingerprint because that is the peer's identity: overwriting
/// a registered peer would be a silent trust change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AddError {
    Invalid { field: &'static str, reason: String },
    AlreadyExists { fingerprint: String },
    Write { message: String },
}

impl std::fmt::Display for AddError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid { field, reason } => write!(formatter, "{field}: {reason}"),
            Self::AlreadyExists { fingerprint } => {
                write!(formatter, "peer {fingerprint} is already registered")
            }
            Self::Write { message } => write!(formatter, "{message}"),
        }
    }
}

impl std::error::Error for AddError {}

fn invalid(field: &'static str, reason: impl Into<String>) -> AddError {
    AddError::Invalid { field, reason: reason.into() }
}

/// A signing key for a new peer: 64 lowercase hex characters that decode to 32 bytes.
///
/// Lowercase is enforced here, though the fingerprint itself would accept either case.
/// The registry reads a key in either case, so accepting capitals on write would store a
/// spelling that is not the one this daemon writes, and the console would show what the
/// caller typed rather than what the registry uses.
pub(crate) fn validate_new_signing_key(raw: &str) -> Result<String, AddError> {
    let key = raw.trim();
    if key.starts_with("nodekey:") {
        return Err(invalid(
            "signingKey",
            "a signing key has no nodekey: prefix; that is a transportKey and it belongs in transportKey",
        ));
    }
    if key.len() != 64 {
        return Err(invalid(
            "signingKey",
            format!("a signing key is 64 lowercase hex characters, found {}", key.len()),
        ));
    }
    if !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(invalid("signingKey", "a signing key is hex"));
    }
    if key.bytes().any(|byte| byte.is_ascii_uppercase()) {
        return Err(invalid(
            "signingKey",
            "a signing key is lowercase hex, found uppercase characters",
        ));
    }
    decode_signing_key(key).map_err(|reason| invalid("signingKey", reason))?;
    Ok(key.to_string())
}

/// A tailcat address is a non-empty `tcp` value with no path characters.
fn validate_new_address(raw: &str) -> Result<String, AddError> {
    let address = raw.trim();
    if !address.starts_with("tcp")
        || !address.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(invalid(
            "address",
            format!(
                r#"a tailcat address starts with "tcp" and holds only letters, digits, "-" and "_", found "{address}"; a nodekey is not an address"#
            ),
        ));
    }
    Ok(address.to_string())
}

/// A transport key for a new peer: `nodekey:` followed by 64 hex characters.
fn validate_new_transport_key(raw: &str) -> Result<String, AddError> {
    let key = raw.trim();
    let hex = key
        .strip_prefix("nodekey:")
        .ok_or_else(|| invalid("transportKey", "expected a transport key of the form nodekey:<64 hex>"))?;
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(invalid(
            "transportKey",
            format!("a transport key is nodekey: followed by 64 hex characters, found {}", hex.len()),
        ));
    }
    Ok(key.to_string())
}

fn write_peer_file(path: &Path, contents: &[u8]) -> Result<(), AddError> {
    use std::io::Write;

    let mut file = std::fs::File::create(path)
        .map_err(|error| AddError::Write { message: format!("cannot write {}: {error}", path.display()) })?;
    file.write_all(contents)
        .and_then(|()| file.sync_all())
        .map_err(|error| AddError::Write { message: format!("cannot write {}: {error}", path.display()) })
}

fn write_private_peer_file(path: &Path, contents: &[u8]) -> Result<(), AddError> {
    use std::io::Write;

    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    // Owner-only (0600) from creation on unix. Windows has no mode bits in `std`: the file
    // inherits the directory's ACL, and this daemon does not tighten it here -- federation is
    // still usable there, with the ACL the data directory already has.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|error| AddError::Write { message: format!("cannot write {}: {error}", path.display()) })?;
    file.write_all(contents)
        .and_then(|()| file.sync_all())
        .map_err(|error| AddError::Write { message: format!("cannot write {}: {error}", path.display()) })
}

fn write_peer_files(
    dir: &Path,
    signing_key: &str,
    transport_key: &str,
    meta: &PeerMeta,
) -> Result<(), AddError> {
    std::fs::create_dir(dir)
        .map_err(|error| AddError::Write { message: format!("cannot create {}: {error}", dir.display()) })?;
    write_peer_file(&dir.join("signing.key"), signing_key.as_bytes())?;
    write_peer_file(&dir.join("transport.key"), transport_key.as_bytes())?;
    let meta_json = serde_json::to_vec_pretty(meta)
        .map_err(|error| AddError::Write { message: format!("cannot serialise peer metadata: {error}") })?;
    write_private_peer_file(&dir.join("meta.json"), &meta_json)
}

/// Register a peer, writing its three files under the fingerprint of its signing key.
///
/// This is the single writer of a peer directory. The fingerprint is computed here and
/// never taken from the caller: a directory named by anything else is a key registered
/// under a name that lies about who it is, which `list_peers` refuses to load.
///
/// The files are written in a staging directory and renamed into place. A crash mid-write
/// then leaves either no peer or a complete one, never a half peer that would make the
/// whole registry unreadable. The staging name starts with `.`, and `list_peers` skips
/// those names, so a crash between create and rename is invisible to the registry too.
/// Everything about a new peer that can be refused **without writing anything**, in one place, so
/// a caller can ask "would this be accepted?" before spending something it cannot get back.
///
/// The device surface needs exactly that: it consumes a one-use authorization code, and a body the
/// registry would refuse must not burn the code a human read off a screen and typed on a phone.
/// `add_peer` calls this first and then writes, so there is still one validator and no second set
/// of rules that could drift.
pub fn check_new_peer(
    request: &NewPeer,
) -> Result<(String, String, String, Option<String>, String), AddError> {
    let label = request.label.trim();
    if label.is_empty() {
        return Err(invalid(
            "label",
            "a peer needs a label; a peer with no name is a peer nobody recognises",
        ));
    }
    let signing_key = validate_new_signing_key(&request.signing_key)?;
    let transport_key = validate_new_transport_key(&request.transport_key)?;
    let address = request
        .address
        .as_deref()
        .map(validate_new_address)
        .transpose()?;
    if !FEDERATION_LEVELS.contains(&request.level.as_str()) {
        return Err(invalid(
            "level",
            format!("must be \"read\" or \"write\", found {:?}", request.level),
        ));
    }
    let fingerprint = fingerprint(&signing_key).map_err(|reason| invalid("signingKey", reason))?;
    Ok((label.to_string(), signing_key, transport_key, address, fingerprint))
}

pub fn add_peer(peers_dir: &Path, request: &NewPeer) -> Result<Peer, AddError> {
    let (label, signing_key, transport_key, address, fingerprint) = check_new_peer(request)?;
    let target = peers_dir.join(&fingerprint);
    if target.exists() {
        return Err(AddError::AlreadyExists { fingerprint });
    }

    let endpoint = request
        .endpoint
        .as_deref()
        .map(str::trim)
        .filter(|endpoint| !endpoint.is_empty())
        .map(str::to_string);
    let meta = PeerMeta {
        label: label.to_string(),
        added_at: chrono::Utc::now().date_naive().to_string(),
        level: request.level.clone(),
        last_seen: None,
        endpoint,
        address,
        // **`None`: not narrowed.** A peer registered today gets its `level` applied to every
        // session, which is exactly what the daemon did before this field existed. Writing
        // `Some(vec![])` here would silently mean «no session at all», and every enlistment would
        // produce a peer that cannot see anything -- a change nobody asked for, made by a default.
        sessions: None,
    };

    std::fs::create_dir_all(peers_dir)
        .map_err(|error| AddError::Write { message: format!("cannot create {}: {error}", peers_dir.display()) })?;
    let staging = peers_dir.join(format!(
        ".tmp-{fingerprint}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    if let Err(error) = write_peer_files(&staging, &signing_key, &transport_key, &meta) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    if let Err(error) = std::fs::rename(&staging, &target) {
        let _ = std::fs::remove_dir_all(&staging);
        // A peer registered in the window between the existence check and the rename is
        // still a conflict, not an overwrite.
        if target.exists() {
            return Err(AddError::AlreadyExists { fingerprint });
        }
        return Err(AddError::Write {
            message: format!("cannot move the peer into {}: {error}", target.display()),
        });
    }

    Ok(Peer { fingerprint, dir: target, transport_key, signing_key, meta })
}

/// Why a rotated signing key was refused.
///
/// Separate causes rather than one string, because each is a different answer to the console: a
/// malformed key points at the field, a mismatch points at two fingerprints, and a failed write is
/// neither of those.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RotateError {
    Invalid { field: &'static str, reason: String },
    /// The supplied key does not hash to the fingerprint that answered.
    ///
    /// `identity-mismatch` says only that the reply did not match expectation: it does not carry
    /// the new key. So the caller supplies the key and this checks it against the fingerprint the
    /// report already carries. Accepting an uncorrelated key would replace one identity with
    /// another, which is worse than having no remedy at all.
    FingerprintMismatch { seen: String, supplied: String },
    /// The registry no longer holds the peer the rotation names.
    Absent { fingerprint: String },
    /// The registry could not be read.
    Registry(String),
    /// A directory could not be written, moved or removed.
    Write(String),
}

impl std::fmt::Display for RotateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid { field, reason } => write!(formatter, "{field}: {reason}"),
            Self::FingerprintMismatch { seen, supplied } => write!(
                formatter,
                "signingKey: this key's fingerprint is {supplied}, but the peer answered as {seen}; \
                 accepting it would replace one identity with another"
            ),
            Self::Absent { fingerprint } => {
                write!(formatter, "no peer with fingerprint {fingerprint} is registered")
            }
            Self::Registry(message) | Self::Write(message) => write!(formatter, "{message}"),
        }
    }
}

impl std::error::Error for RotateError {}

/// Accept a rotated signing key for a peer that is already registered.
///
/// A peer **is** its directory name, and that name is verified against the key rather than
/// supplied. So accepting a rotation is renaming the directory and rewriting the key, never
/// updating a field: the identity and the folder cannot disagree.
///
/// The order is the safety: [`add_peer`] stages the new directory, writes it and renames it into
/// place (a peer named by a key that does not hash to it cannot be written, because the name is
/// derived and not passed in), the result is read back through [`list_peers`] -- which is where the
/// name-against-key check lives -- and only then is the old directory removed. A rotation that
/// fails anywhere before that leaves the old peer working.
///
/// Everything the record says about the peer that is not its key is carried across: label, level,
/// endpoint, address and transport key. They are facts about the peer, and losing them is what
/// makes remove-and-re-add the bad remedy this replaces.
///
/// `seen_fingerprint` is the fingerprint that actually answered. It is the one value a caller
/// cannot supply, because it comes from the measurement that put the peer in `identity-mismatch`.
pub fn rotate_signing_key(
    peers_dir: &Path,
    fingerprint: &str,
    new_signing_key: &str,
    seen_fingerprint: &str,
) -> Result<Peer, RotateError> {
    let peer = get(peers_dir, fingerprint)
        .map_err(RotateError::Registry)?
        .ok_or_else(|| RotateError::Absent { fingerprint: fingerprint.to_string() })?;

    let supplied = self::fingerprint(new_signing_key)
        .map_err(|reason| RotateError::Invalid { field: "signingKey", reason })?;
    if supplied != seen_fingerprint {
        return Err(RotateError::FingerprintMismatch {
            seen: seen_fingerprint.to_string(),
            supplied,
        });
    }

    let request = NewPeer {
        label: peer.meta.label.clone(),
        signing_key: new_signing_key.to_string(),
        transport_key: peer.transport_key.clone(),
        endpoint: peer.meta.endpoint.clone(),
        address: peer.meta.address.clone(),
        level: peer.meta.level.clone(),
    };
    let written = add_peer(peers_dir, &request).map_err(|error| match error {
        AddError::Invalid { field, reason } => RotateError::Invalid { field, reason },
        AddError::AlreadyExists { fingerprint } => RotateError::Write(format!(
            "peer {fingerprint} from the request is already registered"
        )),
        AddError::Write { message } => RotateError::Write(message),
    })?;

    // Verified through the single reader before anything is removed. `list_peers` is what checks
    // that a directory is named by the fingerprint of the key it holds, so a read back is the
    // check, not a second copy of it.
    let verified = match get(peers_dir, &supplied) {
        Ok(Some(verified)) => verified,
        Ok(None) => {
            let _ = std::fs::remove_dir_all(&written.dir);
            return Err(RotateError::Write(format!(
                "the new directory {} did not read back as a peer, so the old one was left alone",
                written.dir.display()
            )));
        }
        Err(error) => {
            let _ = std::fs::remove_dir_all(&written.dir);
            return Err(RotateError::Registry(error));
        }
    };

    // The old directory goes last, and only now that the new one is a readable peer.
    if let Err(error) = std::fs::remove_dir_all(&peer.dir) {
        return Err(RotateError::Write(format!(
            "the new key is registered as {supplied}, but the old directory {} could not be \
             removed: {error}",
            peer.dir.display()
        )));
    }

    Ok(verified)
}

/// A transport key is `nodekey:` followed by 64 hex characters, the shape the
/// existing tailcat tests pass through `--allow`.
fn parse_transport_key(raw: &str, path: &Path) -> Result<String, String> {
    let key = raw.trim();
    let hex = key.strip_prefix("nodekey:").ok_or_else(|| {
        format!("{}: expected a transport key of the form nodekey:<64 hex>", path.display())
    })?;
    if hex.len() != 64 || !hex.chars().all(|character| character.is_ascii_hexdigit()) {
        return Err(format!(
            "{}: nodekey must be 64 hex characters, found {}",
            path.display(),
            hex.len()
        ));
    }
    Ok(key.to_string())
}

/// A signing key is exactly 64 hex characters, with no prefix.
///
/// A `nodekey:` prefix is refused with a message that says so. The hex decoder would
/// reject it anyway — the letters of `nodekey` are not hex — but the decoder can only
/// say "not hex", and the actual mistake is pasting the transport key into the
/// identity slot. Naming that mistake is what stops it happening twice.
fn parse_signing_key(raw: &str, path: &Path) -> Result<String, String> {
    let key = raw.trim();
    if key.starts_with("nodekey:") {
        return Err(format!(
            "{}: a signing key has no nodekey: prefix; that is a transport key and it \
             belongs in transport.key",
            path.display()
        ));
    }
    decode_signing_key(key).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(key.to_string())
}

/// Read every peer under `peers_dir`.
///
/// A directory that does not exist is zero peers, not an error: a host that has
/// never paired anyone has no reason to have created the directory, and reporting
/// that as a failure would make "federate with nobody" look broken.
///
/// Every other unreadable or inconsistent thing is an error that names its path.
/// Skipping a malformed peer would silently shrink who can connect while the rest
/// of the list looks healthy, which is the failure mode this registry exists to
/// prevent.
pub fn list_peers(peers_dir: &Path) -> Result<Vec<Peer>, String> {
    let entries = match std::fs::read_dir(peers_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("cannot read {}: {error}", peers_dir.display())),
    };

    let mut peers = Vec::new();
    for entry in entries {
        let entry = entry
            .map_err(|error| format!("cannot read an entry of {}: {error}", peers_dir.display()))?;
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().into_owned();
        // `add_peer` stages writes as `.tmp-<fingerprint>-...` before renaming them into
        // place. A staging directory left by a crash is not a peer and must not make the
        // registry unreadable; it is also never a name a fingerprint can have.
        if dir_name.starts_with('.') {
            continue;
        }

        let signing_path = dir.join("signing.key");
        let signing_raw = std::fs::read_to_string(&signing_path)
            .map_err(|error| format!("cannot read {}: {error}", signing_path.display()))?;
        let signing_key = parse_signing_key(&signing_raw, &signing_path)?;
        let expected = fingerprint(&signing_key)?;

        if expected != dir_name {
            return Err(format!(
                "{}: directory is named {dir_name} but this signing key's fingerprint is \
                 {expected}; a peer is identified by the key that signs, not by where \
                 someone put it",
                dir.display()
            ));
        }

        let transport_path = dir.join("transport.key");
        let transport_raw = std::fs::read_to_string(&transport_path)
            .map_err(|error| format!("cannot read {}: {error}", transport_path.display()))?;
        let transport_key = parse_transport_key(&transport_raw, &transport_path)?;

        let meta_path = dir.join("meta.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&meta_path)
                .map_err(|error| format!("cannot read {}: {error}", meta_path.display()))?
                .permissions()
                .mode();
            if mode & 0o077 != 0 {
                std::fs::set_permissions(&meta_path, std::fs::Permissions::from_mode(0o600))
                    .map_err(|error| format!("cannot set permissions on {}: {error}", meta_path.display()))?;
            }
        }
        let meta_raw = std::fs::read_to_string(&meta_path)
            .map_err(|error| format!("cannot read {}: {error}", meta_path.display()))?;
        let meta: PeerMeta = serde_json::from_str(&meta_raw)
            .map_err(|error| format!("cannot parse {}: {error}", meta_path.display()))?;

        peers.push(Peer { fingerprint: expected, dir, transport_key, signing_key, meta });
    }

    peers.sort_by(|left, right| left.fingerprint.cmp(&right.fingerprint));
    Ok(peers)
}

/// One peer, read through [`list_peers`].
///
/// Not a second reader of `meta.json`: the level this returns is the level the list and the
/// console show, so the access check cannot enforce a record the interface never displays.
/// A second reader is also a second set of rules, and the two would drift on exactly the
/// malformed input that matters.
///
/// A registry that cannot be read is an error, never "not found". Reporting a broken registry
/// as an unregistered peer would tell an operator to pair a peer that is already registered.
/// **Replace the per-session grants for one peer. `None` removes the narrowing entirely.**
///
/// The only writer of this field after enlistment. It follows `add_peer`'s shape -- staging
/// directory, write, verify, rename -- because `meta.json` is read by the guard on every federation
/// request, and a half-written file would make the peer unreachable instead of wrong: `list_peers`
/// fails, and an unreadable registry reads as «the peer vanished».
///
/// **A grant naming a session that does not exist is accepted.** It is a statement of intent, not a
/// mirror of the catalogue: the owner may narrow a peer on a session they are about to create, and
/// validating against today's names would forbid that. The intersection filters at read time, so a
/// stale grant grants nothing.
///
/// `read` and `write` only. An unknown level is refused rather than stored: a level nobody can
/// interpret would be filtered out by `permits` and silently mean `read`, which is a permission the
/// owner did not choose.
/// **Change a peer's level without removing it.**
///
/// The level could only be set at enlistment, so raising a peer meant deleting it and registering it
/// again — **and the re-registration lost the endpoint**, because an invitation does not carry one. That
/// loop is what an operator hit: to give a peer `write` they had to destroy the address that made it
/// reachable, and then fix the address by hand.
///
/// Same staging and rename as every other writer here: `meta.json` is read by the guard on every
/// federation request, so a half-written file would make the peer disappear instead of being wrong.
pub fn set_peer_level(peers_dir: &Path, fingerprint: &str, level: &str) -> Result<Peer, SetGrantsError> {
    if !FEDERATION_LEVELS.contains(&level) {
        return Err(SetGrantsError::Invalid {
            field: "level",
            reason: format!("must be one of {FEDERATION_LEVELS:?}, found {level:?}"),
        });
    }
    let peer = get(peers_dir, fingerprint)
        .map_err(SetGrantsError::Registry)?
        .ok_or_else(|| SetGrantsError::Absent { fingerprint: fingerprint.to_string() })?;

    let mut meta = peer.meta.clone();
    meta.level = level.to_string();

    let staging = peer.dir.join(format!(
        ".tmp-meta-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let meta_json = serde_json::to_vec_pretty(&meta)
        .map_err(|error| SetGrantsError::Write(format!("cannot serialise peer metadata: {error}")))?;
    if let Err(error) = write_private_peer_file(&staging, &meta_json) {
        let _ = std::fs::remove_file(&staging);
        return Err(SetGrantsError::Write(format!("{error}")));
    }
    if let Err(error) = std::fs::rename(&staging, peer.dir.join("meta.json")) {
        let _ = std::fs::remove_file(&staging);
        return Err(SetGrantsError::Write(format!(
            "cannot move the new metadata into {}: {error}",
            peer.dir.display()
        )));
    }
    Ok(Peer { meta, ..peer })
}

pub fn set_session_grants(
    peers_dir: &Path,
    fingerprint: &str,
    grants: Option<Vec<SessionGrant>>,
) -> Result<Peer, SetGrantsError> {
    let peer = get(peers_dir, fingerprint)
        .map_err(SetGrantsError::Registry)?
        .ok_or_else(|| SetGrantsError::Absent { fingerprint: fingerprint.to_string() })?;

    if let Some(grants) = &grants {
        for grant in grants {
            if !FEDERATION_LEVELS.contains(&grant.level.as_str()) {
                return Err(SetGrantsError::Invalid {
                    field: "level",
                    reason: format!(
                        "session {:?} has level {:?}; must be one of {FEDERATION_LEVELS:?}",
                        grant.id, grant.level
                    ),
                });
            }
            if grant.id.trim().is_empty() {
                return Err(SetGrantsError::Invalid {
                    field: "id",
                    reason: "a grant needs a session id; a grant that names nothing concedes nothing".into(),
                });
            }
        }
    }

    let mut meta = peer.meta.clone();
    meta.sessions = grants;

    // Staged next to the real file and renamed over it, so a reader sees either the old record or
    // the new one. `add_peer` does the same and for the same reason.
    let staging = peer.dir.join(format!(
        ".tmp-meta-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let meta_json = serde_json::to_vec_pretty(&meta)
        .map_err(|error| SetGrantsError::Write(format!("cannot serialise peer metadata: {error}")))?;
    if let Err(error) = write_private_peer_file(&staging, &meta_json) {
        let _ = std::fs::remove_file(&staging);
        return Err(SetGrantsError::Write(format!("{error}")));
    }
    if let Err(error) = std::fs::rename(&staging, peer.dir.join("meta.json")) {
        let _ = std::fs::remove_file(&staging);
        return Err(SetGrantsError::Write(format!(
            "cannot move the new metadata into {}: {error}",
            peer.dir.display()
        )));
    }

    Ok(Peer { meta, ..peer })
}

/// Why a grant update was refused. Each variant names what a person needs to act on.
#[derive(Debug)]
pub enum SetGrantsError {
    Invalid { field: &'static str, reason: String },
    Absent { fingerprint: String },
    Registry(String),
    Write(String),
}

impl std::fmt::Display for SetGrantsError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid { field, reason } => write!(formatter, "{field}: {reason}"),
            Self::Absent { fingerprint } => write!(formatter, "no peer with fingerprint {fingerprint}"),
            Self::Registry(error) => write!(formatter, "cannot read the registry: {error}"),
            Self::Write(error) => write!(formatter, "{error}"),
        }
    }
}

pub fn get(peers_dir: &Path, fingerprint: &str) -> Result<Option<Peer>, String> {
    Ok(list_peers(peers_dir)?
        .into_iter()
        .find(|peer| peer.fingerprint == fingerprint))
}

/// The value for `tailcat --allow`, derived from the registry's transport keys.
///
/// Empty means `none`, never the empty string: tailcat reads an empty client list
/// as "every client is allowed", so the safe spelling has to be the one that
/// survives someone forgetting to set it.
///
/// The separator is a comma: `cmd/tailcat/tailcat.go:103` declares `--allow` as a
/// "comma-separated list of public keys to allow access to the server, or 'none' to
/// allow no clients. If empty, all clients are allowed." That is read from the source
/// in `~/Trabajo/IAI/tailcat`, not from a help page: the binary is not installed on
/// this machine, and a separator guessed from documentation is a separator nobody
/// tested. It also confirms the entries are full public keys, not fingerprints.
pub fn allow_list(peers: &[Peer]) -> String {
    if peers.is_empty() {
        return "none".to_string();
    }
    peers
        .iter()
        .map(|peer| peer.transport_key.as_str())
        .collect::<Vec<_>>()
        .join(",")
}

/// The `--allow` value for a data directory: read the registry, derive the list.
///
/// **This is the single producer of that value.** A registry that cannot be read
/// closes the tunnel and says why; it never falls back to an empty string, which
/// tailcat reads as "every client allowed". A peer registry is a security boundary
/// whose failure mode must be "nobody" and not "everybody".
///
/// The caller hands this string to tailcat verbatim. `serve_args_with_allow` still
/// normalises an empty value to `none`, but that guard no longer sits on this path:
/// the value produced here is never empty. One producer, one guard for callers that
/// do not go through the registry — not two places deciding who may connect.
pub fn allow_for_data_dir(data_dir: &Path) -> String {
    match list_peers(&data_dir.join("peers")) {
        Ok(peers) => allow_list(&peers),
        Err(error) => {
            eprintln!(
                "federation: cannot read the peer registry ({error}); \
                 closing the tunnel rather than allowing everyone"
            );
            "none".to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("companion-peers-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn signing(fill: char) -> String {
        fill.to_string().repeat(64)
    }

    fn transport(fill: char) -> String {
        format!("nodekey:{}", fill.to_string().repeat(64))
    }

    fn print_of(signing_key: &str) -> String {
        fingerprint(signing_key).expect("a well-formed signing key")
    }

    fn write_peer(root: &Path, signing_key: &str, transport_key: &str, label: &str) -> PathBuf {
        let dir = root.join(print_of(signing_key));
        fs::create_dir_all(&dir).expect("peer dir");
        fs::write(dir.join("signing.key"), signing_key).expect("signing key");
        fs::write(dir.join("transport.key"), transport_key).expect("transport key");
        fs::write(
            dir.join("meta.json"),
            format!(r#"{{"label":"{label}","added_at":"2026-12-03","level":"read"}}"#),
        )
        .expect("meta");
        dir
    }

    /// A directory named by the label instead of the fingerprint must not load.
    /// Two machines can pick the same label; nothing would notice, and one would
    /// silently stand in for the other.
    #[test]
    fn a_peer_directory_named_by_label_is_refused() {
        let root = scratch("label");
        let sign = signing('a');
        let dir = root.join("ricardo-laptop");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("signing.key"), &sign).expect("signing");
        fs::write(dir.join("transport.key"), transport('b')).expect("transport");
        fs::write(dir.join("meta.json"), r#"{"label":"l","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("a label-named directory is not a peer identity");
        assert!(
            error.contains("ricardo-laptop") && error.contains(&print_of(&sign)),
            "the error must name both the wrong name and the right fingerprint, got: {error}"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// The fingerprint follows the signing key: changing the tunnel must not rename
    /// the peer, and changing the identity must.
    #[test]
    fn the_fingerprint_follows_the_signing_key_not_the_tunnel() {
        let root = scratch("tunnel");
        let sign = signing('a');
        let dir = write_peer(&root, &sign, &transport('b'), "laptop");

        fs::write(dir.join("transport.key"), transport('c')).expect("new transport");
        let peers = list_peers(&root).expect("a moved tunnel is the same peer");
        assert_eq!(peers[0].fingerprint, print_of(&sign), "identity does not follow the tunnel");
        assert!(peers[0].transport_key.contains(&"c".repeat(64)), "the new address must be read");

        let _ = fs::remove_dir_all(&root);
    }

    /// The same key in capitals and in lowercase is the same peer. Hashing the text
    /// would make them two, and rewriting the file in capitals would break
    /// federation with no error at all.
    #[test]
    fn the_same_key_in_capitals_is_the_same_peer() {
        let lower = signing('a');
        let upper = lower.to_uppercase();

        assert_eq!(
            print_of(&lower),
            print_of(&upper),
            "the fingerprint is the decoded bytes, not the spelling"
        );
    }

    /// `--allow` comes from transport keys: that is what the tunnel compares.
    #[test]
    fn the_allow_list_is_derived_from_transport_keys() {
        let root = scratch("derive");
        write_peer(&root, &signing('a'), &transport('b'), "laptop");
        write_peer(&root, &signing('c'), &transport('d'), "phone");

        let peers = list_peers(&root).expect("two valid peers");
        let allow = allow_list(&peers);

        assert_eq!(peers.len(), 2, "both peers must load");
        assert!(allow.contains(&transport('b')) && allow.contains(&transport('d')), "got: {allow}");
        assert!(!allow.contains(&signing('a')), "a signing key is not an address: {allow}");
        assert!(!allow.contains("none"), "a non-empty registry must never close the tunnel");

        let _ = fs::remove_dir_all(&root);
    }

    /// No directory is not an error, and it closes the tunnel rather than opening it.
    #[test]
    fn an_absent_directory_is_no_peers_and_allows_none() {
        let root =
            std::env::temp_dir().join(format!("companion-peers-absent-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        let peers = list_peers(&root).expect("an absent directory is zero peers, not a failure");

        assert!(peers.is_empty());
        assert_eq!(allow_list(&peers), "none", "no peers must mean no clients");
    }

    /// A peer without a signing key is not a peer: it names its path instead of
    /// quietly dropping out of the list. A peer the registry hides is a peer the
    /// verifier calls `unknown` while the tunnel looks perfectly configured.
    #[test]
    fn a_peer_without_a_signing_key_is_reported() {
        let root = scratch("nosign");
        let dir = root.join("someone");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("transport.key"), transport('b')).expect("transport");
        fs::write(dir.join("meta.json"), r#"{"label":"x","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("no signing key means no identity");
        assert!(error.contains("signing.key"), "the error must name the file, got: {error}");
        let _ = fs::remove_dir_all(&root);
    }

    /// A transport key in the signing slot is refused, and the message says why.
    /// Stripping the prefix instead would register a peer that cannot sign.
    #[test]
    fn a_transport_key_in_the_signing_slot_is_refused() {
        let root = scratch("wrongslot");
        let sign = transport('a');
        let dir = root.join(format!("{:x}", Sha256::digest(sign.as_bytes())));
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("signing.key"), &sign).expect("signing");
        fs::write(dir.join("transport.key"), transport('b')).expect("transport");
        fs::write(dir.join("meta.json"), r#"{"label":"x","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("a nodekey cannot be an identity");
        assert!(
            error.contains("signing.key") && error.contains("nodekey"),
            "the error must say which file and why, got: {error}"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// A key that does not parse must be reported with its path, never skipped.
    #[test]
    fn an_unparseable_key_is_reported_with_its_path() {
        let root = scratch("badkey");
        let dir = root.join("not-a-peer");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("signing.key"), "this-is-not-a-key").expect("signing");
        fs::write(dir.join("transport.key"), transport('b')).expect("transport");
        fs::write(dir.join("meta.json"), r#"{"label":"x","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("a malformed key is not a peer");
        assert!(error.contains("signing.key"), "the error must name the file, got: {error}");
        let _ = fs::remove_dir_all(&root);
    }

    /// A trailing newline from an editor must not change who a peer is.
    #[test]
    fn a_trailing_newline_does_not_change_the_fingerprint() {
        assert_eq!(print_of(&signing('a')), print_of(&format!("{}\n", signing('a'))));
    }

    /// The producer reads the registry under `data_dir/peers`.
    #[test]
    fn the_allow_value_comes_from_the_registry_in_the_data_dir() {
        let data = scratch("datadir");
        let peers_dir = data.join("peers");
        fs::create_dir_all(&peers_dir).expect("peers dir");
        write_peer(&peers_dir, &signing('a'), &transport('b'), "laptop");

        let allow = allow_for_data_dir(&data);

        assert!(allow.contains(&transport('b')), "the registered peer must be allowed: {allow}");
        let _ = fs::remove_dir_all(&data);
    }

    /// A registry that cannot be read closes the tunnel. It must never widen to an
    /// empty value, which tailcat reads as "every client allowed".
    #[test]
    fn an_unreadable_registry_closes_the_tunnel_instead_of_opening_it() {
        let data = scratch("broken");
        let peers_dir = data.join("peers");
        fs::create_dir_all(peers_dir.join("bad")).expect("dir");
        fs::write(peers_dir.join("bad").join("meta.json"), "not json").expect("meta");

        let allow = allow_for_data_dir(&data);

        assert_eq!(allow, "none", "an unreadable registry must not become everybody");
        assert_ne!(allow, "", "empty is the dangerous value: tailcat reads it as open");
        let _ = fs::remove_dir_all(&data);
    }

    /// `write` is the only level that permits a write. Every other level is a read.
    ///
    /// The refusal is the point of the whole task: a `read` peer that could write would
    /// make the level decoration, and the interface would show a permission it does not
    /// enforce.
    #[test]
    fn write_is_permitted_by_the_write_level_and_by_nothing_else() {
        for level in FEDERATION_LEVELS {
            assert!(permits(level, Access::Read), "{level} was granted read and must still read");
        }
        assert!(permits("write", Access::Write), "write is the level that permits a write");
        assert!(!permits("read", Access::Write), "a read peer asked to write must be refused");
    }

    /// A level this daemon never stored permits nothing, and that includes read.
    ///
    /// Read is granted by the levels in `FEDERATION_LEVELS`, not by the accident of being
    /// something other than `write`. `meta.json` is a file an operator can edit and a version
    /// that knew other levels can write, so "anything that is not write" would quietly grant
    /// a stranger the whole read surface.
    #[test]
    fn a_level_this_daemon_never_stored_permits_nothing() {
        for level in ["", "admin", "READ", "read ", "rw", "none"] {
            assert!(!FEDERATION_LEVELS.contains(&level), "{level:?} is a level this task must not store");
            assert!(!permits(level, Access::Read), "{level:?} must not read");
            assert!(!permits(level, Access::Write), "{level:?} must not write");
        }
    }

    /// `get` answers with the record `list_peers` reads, and never with a second reader's
    /// version of it: one parser, one set of rules, one level.
    #[test]
    fn get_reads_the_same_record_the_list_reads() {
        let root = scratch("get");
        let sign = signing('a');
        write_peer(&root, &sign, &transport('b'), "laptop");

        let listed = list_peers(&root).expect("one peer");
        let found = get(&root, &print_of(&sign)).expect("readable registry").expect("the peer");

        assert_eq!(found, listed[0], "get must answer with the listed record, not a re-read of it");
        assert_eq!(found.meta.level, "read");
        assert_eq!(get(&root, &"ab".repeat(32)).expect("readable registry"), None, "an absent peer is None, not an error");
        let _ = fs::remove_dir_all(&root);
    }

    /// A registry that cannot be read is an error, never "not found": reporting a broken
    /// registry as an unregistered peer would tell an operator to pair someone who is already
    /// registered, and hide the real fault behind that advice.
    #[test]
    fn get_reports_a_broken_registry_instead_of_a_missing_peer() {
        let root = scratch("get-broken");
        fs::create_dir_all(root.join("bad")).expect("dir");
        fs::write(root.join("bad").join("meta.json"), "not json").expect("meta");

        let error = get(&root, &"ab".repeat(32)).expect_err("a broken registry is not a missing peer");

        assert!(error.contains("bad"), "the error must name the entry it could not read, got: {error}");
        let _ = fs::remove_dir_all(&root);
    }
}

/// Where a peer was invited from, and when the invitation stops being usable.
///
/// Kept beside the peer rather than inside it: an invitation is a fact about how this entry came to
/// exist, and re-inviting does not change who the peer is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invite {
    pub label: String,
    pub signing_key: String,
    pub transport_key: String,
    pub address: Option<String>,
    pub endpoint: Option<String>,
    pub fingerprint: String,
    pub issued_at: String,
    pub expires_in_hours: u64,
}

/// Why an invitation cannot be used.
///
/// Each variant names the check that failed and carries what a person needs to act on it: the two
/// fingerprints that disagree, or how far past its date the document is. "Invalid invitation" would
/// send the operator to read the file and guess.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InviteError {
    /// The fingerprint inside does not hash to the key inside (S3).
    FingerprintMismatch { declared: String, computed: String },
    /// Past its date, with the age so the reader knows how stale (S4).
    Expired { age_hours: u64 },
    /// A key, address or label that the registry would refuse anyway.
    Malformed { field: &'static str, message: String },
    /// `issued_at` is not a timestamp this daemon can reason about.
    Unreadable { message: String },
}

impl InviteError {
    /// The field a caller should look at, for a form to mark.
    pub fn field(&self) -> &'static str {
        match self {
            InviteError::FingerprintMismatch { .. } => "fingerprint",
            InviteError::Expired { .. } => "issuedAt",
            InviteError::Malformed { field, .. } => field,
            InviteError::Unreadable { .. } => "issuedAt",
        }
    }
}

impl std::fmt::Display for InviteError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            InviteError::FingerprintMismatch { declared, computed } => write!(
                formatter,
                "fingerprint: the invitation declares {declared}, but its signing key hashes to {computed}; the file was altered or copied incompletely"
            ),
            InviteError::Expired { age_hours } => write!(
                formatter,
                "issuedAt: this invitation expired {age_hours} hours ago; ask for a fresh one rather than importing a document that has been sitting somewhere"
            ),
            InviteError::Malformed { field, message } => write!(formatter, "{field}: {message}"),
            InviteError::Unreadable { message } => write!(formatter, "issuedAt: {message}"),
        }
    }
}

/// How long an invitation stays usable unless it says otherwise.
///
/// A day: long enough to cross time zones and a weekend hand-off, short enough that a file found in
/// a chat log months later is refused. The document can say otherwise; this is the default.
pub const INVITE_LIFETIME_HOURS: u64 = 24;

/// Builds the invitation for this daemon.
///
/// It carries no private key, and nothing that could be mistaken for one: the signing key here is
/// the public half, and [`parse_invite`] refuses a document whose fingerprint does not hash to it.
///
/// `endpoint` is omitted when there is none. A tunnelled peer has an `address` and no direct HTTP
/// endpoint, and writing the field as `null` would suggest a missing value rather than no endpoint.
pub fn render_invite(
    label: &str,
    public_key: &str,
    transport_key: &str,
    address: Option<&str>,
    endpoint: Option<&str>,
    issued_at: &str,
) -> serde_json::Value {
    let fingerprint = fingerprint(public_key).unwrap_or_default();
    let mut document = serde_json::json!({
        "kind": "gentle-companion/invite",
        "version": 1,
        "label": label,
        "signingPublicKey": public_key,
        "transportKey": transport_key,
        "address": address,
        "issuedAt": issued_at,
        "expiresInHours": INVITE_LIFETIME_HOURS,
        "fingerprint": fingerprint,
    });
    if let Some(endpoint) = endpoint {
        document["endpoint"] = serde_json::Value::String(endpoint.to_string());
    }
    document
}

/// Reads an invitation, checking everything that can be checked before anything is written.
///
/// The order is deliberate: the fingerprint first, because a document that is not what it claims is
/// not worth expiring, and the date after, because an altered document should be reported as altered
/// rather than as stale. `now` is passed in so the check is testable without waiting a day.
pub fn parse_invite(document: &serde_json::Value, now: chrono::DateTime<chrono::Utc>) -> Result<Invite, InviteError> {
    let text = |field: &str| document.get(field).and_then(serde_json::Value::as_str).map(str::to_string);

    let signing_key = text("signingPublicKey").ok_or(InviteError::Malformed {
        field: "signingPublicKey",
        message: "an invitation must carry the peer's public signing key".into(),
    })?;
    let transport_key = text("transportKey").ok_or(InviteError::Malformed {
        field: "transportKey",
        message: "an invitation must carry the peer's transport key".into(),
    })?;
    let declared = text("fingerprint").ok_or(InviteError::Malformed {
        field: "fingerprint",
        message: "an invitation must declare its fingerprint, or nothing can be checked".into(),
    })?;
    let issued_at = text("issuedAt").ok_or(InviteError::Malformed {
        field: "issuedAt",
        message: "an invitation must say when it was issued, or it never expires".into(),
    })?;
    let label = text("label").unwrap_or_default();

    // S3: the fingerprint hashes to the key it claims. Before the date, because an altered document
    // should be reported as altered: telling its reader it is stale would hide that somebody edited it.
    let computed = fingerprint(&signing_key).map_err(|message| InviteError::Malformed {
        field: "signingPublicKey",
        message,
    })?;
    if !declared.eq_ignore_ascii_case(&computed) {
        return Err(InviteError::FingerprintMismatch { declared, computed });
    }

    // S4: not past its date, and if it is, how far past.
    let issued = chrono::DateTime::parse_from_rfc3339(&issued_at)
        .map_err(|error| InviteError::Unreadable { message: format!("cannot read {issued_at:?}: {error}") })?
        .with_timezone(&chrono::Utc);
    let lifetime = document
        .get("expiresInHours")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(INVITE_LIFETIME_HOURS);
    let age = now.signed_duration_since(issued);
    if age.num_hours() > lifetime as i64 {
        return Err(InviteError::Expired { age_hours: (age.num_hours() - lifetime as i64) as u64 });
    }

    // The keys are well formed, reusing the validators the registry already applies rather than a
    // second rule set that would drift from it.
    validate_new_signing_key(&signing_key).map_err(|error| InviteError::Malformed {
        field: "signingPublicKey",
        message: error.to_string(),
    })?;
    let transport = validate_new_transport_key(&transport_key).map_err(|error| InviteError::Malformed {
        field: "transportKey",
        message: error.to_string(),
    })?;
    let address = match text("address") {
        Some(address) => Some(validate_new_address(&address).map_err(|error| InviteError::Malformed {
            field: "address",
            message: error.to_string(),
        })?),
        None => None,
    };

    // An absent endpoint is valid: a tunnelled peer is reached by its `address`, and has no direct
    // HTTP endpoint to record.
    Ok(Invite {
        label,
        signing_key,
        transport_key: transport,
        address,
        endpoint: document.get("endpoint").and_then(serde_json::Value::as_str).map(str::to_string),
        fingerprint: computed,
        issued_at,
        expires_in_hours: lifetime,
    })
}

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

        let signing_path = dir.join("signing.key");
        let signing_raw = std::fs::read_to_string(&signing_path)
            .map_err(|error| format!("cannot read {}: {error}", signing_path.display()))?;
        let signing_key = parse_signing_key(&signing_raw, &signing_path)?;
        let expected = fingerprint(&signing_key)?;

        let dir_name = entry.file_name().to_string_lossy().into_owned();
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
        let meta_raw = std::fs::read_to_string(&meta_path)
            .map_err(|error| format!("cannot read {}: {error}", meta_path.display()))?;
        let meta: PeerMeta = serde_json::from_str(&meta_raw)
            .map_err(|error| format!("cannot parse {}: {error}", meta_path.display()))?;

        peers.push(Peer { fingerprint: expected, dir, transport_key, signing_key, meta });
    }

    peers.sort_by(|left, right| left.fingerprint.cmp(&right.fingerprint));
    Ok(peers)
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
}

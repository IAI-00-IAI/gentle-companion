//! Peer registry for the federation surface.
//!
//! A peer is a directory named by the fingerprint of its public key:
//!
//! ```text
//! <data_dir>/peers/<sha256(public.key)>/
//!     public.key     pasted, never generated here
//!     meta.json      { label, added_at, level, last_seen }
//! ```
//!
//! The directory name is the fingerprint, never the label. A label is a comment:
//! two machines may claim the same one and nothing would notice, because nothing
//! checks it. The fingerprint is checked, and it is what identifies who may talk.
//!
//! The list handed to `tailcat --allow` is derived from this directory and never
//! written by hand. The parallel is exact: the nftables rules listed UIDs by hand
//! and the fourth agent was born unaudited.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// The fingerprint of a pasted public key: hex sha256 of its trimmed bytes.
///
/// The same shape `main.rs` uses for tokens and `federation_auth.rs` documents for
/// `x-peer-key` ("hex sha256 of its public key"), so one key cannot carry two
/// fingerprints. Trimming means a trailing newline from an editor or a terminal
/// paste cannot change who a peer is.
pub fn fingerprint(public_key: &str) -> String {
    format!("{:x}", Sha256::digest(public_key.trim().as_bytes()))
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
}

/// A peer read from the registry. `fingerprint` is the directory name that was
/// verified against `public_key`, not a value taken on trust from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub fingerprint: String,
    pub dir: PathBuf,
    pub public_key: String,
    pub meta: PeerMeta,
}

/// A public key is `nodekey:` followed by 64 hex characters, the shape the existing
/// tailcat tests pass through `--allow`. A key in any other shape names its file:
/// a key that cannot be read is a peer that silently stopped being a peer.
fn parse_public_key(raw: &str, path: &Path) -> Result<String, String> {
    let key = raw.trim();
    let hex = key.strip_prefix("nodekey:").ok_or_else(|| {
        format!("{}: expected a public key of the form nodekey:<64 hex>", path.display())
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
        let entry =
            entry.map_err(|error| format!("cannot read an entry of {}: {error}", peers_dir.display()))?;
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }

        let key_path = dir.join("public.key");
        let raw = std::fs::read_to_string(&key_path)
            .map_err(|error| format!("cannot read {}: {error}", key_path.display()))?;
        let public_key = parse_public_key(&raw, &key_path)?;

        let expected = fingerprint(&public_key);
        let dir_name = entry.file_name().to_string_lossy().into_owned();
        if expected != dir_name {
            return Err(format!(
                "{}: directory is named {dir_name} but this key's fingerprint is {expected}; \
                 a peer is identified by its key, not by where someone put it",
                dir.display()
            ));
        }

        let meta_path = dir.join("meta.json");
        let meta_raw = std::fs::read_to_string(&meta_path)
            .map_err(|error| format!("cannot read {}: {error}", meta_path.display()))?;
        let meta: PeerMeta = serde_json::from_str(&meta_raw)
            .map_err(|error| format!("cannot parse {}: {error}", meta_path.display()))?;

        peers.push(Peer { fingerprint: expected, dir, public_key, meta });
    }

    peers.sort_by(|left, right| left.fingerprint.cmp(&right.fingerprint));
    Ok(peers)
}

/// The value for `tailcat --allow`, derived from the registry.
///
/// Empty means `none`, never the empty string: tailcat reads an empty client list
/// as "every client is allowed", so the safe spelling has to be the one that
/// survives someone forgetting to set it.
///
/// `[?]` The exact separator for more than one key is unverified: the only measured
/// call site passes a single key. This joins with a comma, the shape a STRING-valued
/// list flag usually accepts; the caller that wires this into `tailcat` decides.
pub fn allow_list(peers: &[Peer]) -> String {
    if peers.is_empty() {
        return "none".to_string();
    }
    peers
        .iter()
        .map(|peer| peer.public_key.as_str())
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("companion-peers-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn nodekey(fill: char) -> String {
        format!("nodekey:{}", fill.to_string().repeat(64))
    }

    fn write_peer(root: &Path, key: &str, label: &str) -> PathBuf {
        let dir = root.join(fingerprint(key));
        fs::create_dir_all(&dir).expect("peer dir");
        fs::write(dir.join("public.key"), key).expect("public key");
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
        let key = nodekey('a');
        let dir = root.join("ricardo-laptop");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("public.key"), &key).expect("key");
        fs::write(dir.join("meta.json"), r#"{"label":"ricardo-laptop","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("a label-named directory is not a peer identity");
        assert!(
            error.contains("ricardo-laptop") && error.contains(&fingerprint(&key)),
            "the error must name both the wrong name and the right fingerprint, got: {error}"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// The allow list comes from the registry: whatever is on disk is who may connect.
    #[test]
    fn the_allow_list_is_derived_from_the_registry() {
        let root = scratch("derive");
        let first = nodekey('a');
        let second = nodekey('b');
        write_peer(&root, &first, "laptop");
        write_peer(&root, &second, "phone");

        let peers = list_peers(&root).expect("two valid peers");
        let allow = allow_list(&peers);

        assert_eq!(peers.len(), 2, "both peers must load");
        assert!(allow.contains(&first) && allow.contains(&second), "got: {allow}");
        assert!(!allow.contains("none"), "a non-empty registry must never close the tunnel");

        let _ = fs::remove_dir_all(&root);
    }

    /// No directory is not an error, and it closes the tunnel rather than opening it.
    #[test]
    fn an_absent_directory_is_no_peers_and_allows_none() {
        let root = std::env::temp_dir().join(format!("companion-peers-absent-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        let peers = list_peers(&root).expect("an absent directory is zero peers, not a failure");

        assert!(peers.is_empty());
        assert_eq!(allow_list(&peers), "none", "no peers must mean no clients");
    }

    /// A key that does not parse must be reported with its path, never skipped.
    #[test]
    fn an_unparseable_key_is_reported_with_its_path() {
        let root = scratch("badkey");
        let dir = root.join("not-a-nodekey");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("public.key"), "this-is-not-a-key").expect("key");
        fs::write(dir.join("meta.json"), r#"{"label":"x","added_at":"x","level":"read"}"#)
            .expect("meta");

        let error = list_peers(&root).expect_err("a malformed key is not a peer");
        assert!(error.contains("public.key"), "the error must name the file, got: {error}");

        let _ = fs::remove_dir_all(&root);
    }

    /// A trailing newline from an editor must not change who a peer is.
    #[test]
    fn a_trailing_newline_does_not_change_the_fingerprint() {
        assert_eq!(fingerprint(&nodekey('a')), fingerprint(&format!("{}\n", nodekey('a'))));
    }
}

//! The daemon's own federation identity.
//!
//! This is the key that *signs*, and it is not the same thing as a peer's public key.
//! The registry at `peers/<fingerprint>/signing.key` holds the public half of
//! *someone else*: who I trust. My own private half lives here, alone, and never
//! leaves the process.
//!
//! ```text
//! <data_dir>/federation/identity.pkcs8   0600, binary, PKCS#8
//! <data_dir>/federation/public.key       64 hex, the public half
//! ```
//!
//! The private file is PKCS#8 and not 64 hex on purpose. `Ed25519KeyPair::from_pkcs8`
//! takes the DER container; a 64-hex private key would be rejected **at startup**, and
//! a startup failure is far harder to read than a signing failure. The public half is
//! 64 hex because that is the shape the peer registry already uses.
//!
//! It lives under `data_dir` and not under `peers/`: the registry is who I trust, and
//! my identity is not a peer, it is mine and there is one. A directory inside `peers/`
//! would make me a peer of myself.

use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use sha2::{Digest, Sha256};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// Directory under the daemon's data directory that holds this machine's identity.
pub const IDENTITY_DIR: &str = "federation";
/// The private half. Binary PKCS#8, never hex.
pub const PRIVATE_FILE: &str = "identity.pkcs8";
/// The public half, in the same 64-hex shape the peer registry uses.
pub const PUBLIC_FILE: &str = "public.key";

/// A loaded signing identity.
///
/// The private key is held by `ring` and is not reachable as bytes: `sign` is the only
/// way out. That is deliberate — nothing in this daemon needs to read it, so nothing
/// in this daemon can leak it.
pub struct Identity {
    key_pair: Ed25519KeyPair,
    public: Vec<u8>,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn paths(data_dir: &Path) -> (PathBuf, PathBuf) {
    let dir = data_dir.join(IDENTITY_DIR);
    (dir.join(PRIVATE_FILE), dir.join(PUBLIC_FILE))
}

impl Identity {
    /// Load this machine's identity, generating it on first use.
    ///
    /// Generation writes the private file with mode `0600` **at creation**, not after:
    /// writing first and tightening later leaves a window where the key is readable by
    /// anyone who asks in that instant.
    pub fn load_or_create(data_dir: &Path) -> Result<Self, String> {
        let (private_path, public_path) = paths(data_dir);

        if !private_path.exists() {
            let dir = data_dir.join(IDENTITY_DIR);
            fs::create_dir_all(&dir)
                .map_err(|error| format!("cannot create {}: {error}", dir.display()))?;

            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
                .map_err(|_| "cannot generate an ed25519 key pair".to_string())?;

            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            // Mode `0600` at creation on unix. Windows has no mode bits in `std`: the file
            // inherits the data directory's ACL, which is the only protection there.
            #[cfg(unix)]
            options.mode(0o600);
            let mut file = options
                .open(&private_path)
                .map_err(|error| format!("cannot create {}: {error}", private_path.display()))?;
            std::io::Write::write_all(&mut file, pkcs8.as_ref())
                .map_err(|error| format!("cannot write {}: {error}", private_path.display()))?;
        }

        let pkcs8 = fs::read(&private_path)
            .map_err(|error| format!("cannot read {}: {error}", private_path.display()))?;
        let key_pair = Ed25519KeyPair::from_pkcs8(&pkcs8)
            .map_err(|_| format!("{} is not a PKCS#8 ed25519 key", private_path.display()))?;

        let public = key_pair.public_key().as_ref().to_vec();
        let identity = Self { key_pair, public };

        // The public half is rewritten from the key that was actually loaded, so a
        // stale `public.key` cannot survive a replaced `identity.pkcs8` and quietly
        // advertise an identity this machine no longer holds.
        let want = identity.public_hex();
        let have = fs::read_to_string(&public_path).ok().map(|text| text.trim().to_string());
        if have.as_deref() != Some(want.as_str()) {
            let mut options = fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            options.mode(0o644);
            let mut file = options
                .open(&public_path)
                .map_err(|error| format!("cannot write {}: {error}", public_path.display()))?;
            std::io::Write::write_all(&mut file, format!("{want}\n").as_bytes())
                .map_err(|error| format!("cannot write {}: {error}", public_path.display()))?;
        }

        // `mode()` only applies at creation, so an existing file keeps whatever mode it
        // already had. The public key is shared on purpose - another node copies it into
        // its registry - but it announces who this machine is, so it must not be writable
        // by anyone else: a group-writable advertisement can be replaced with someone
        // else's key. `0644` is readable by all callers and writable only by the owner.
        #[cfg(unix)]
        fs::set_permissions(&public_path, std::fs::Permissions::from_mode(0o644))
            .map_err(|error| format!("cannot set permissions on {}: {error}", public_path.display()))?;

        Ok(identity)
    }

    /// Hex sha256 of the 32 public bytes: the same rule the peer registry uses, so one
    /// key cannot carry two fingerprints.
    pub fn fingerprint(&self) -> String {
        format!("{:x}", Sha256::digest(&self.public))
    }

    /// The public half as 64 hex characters, the shape `peers/<huella>/signing.key`
    /// expects on the other node.
    pub fn public_hex(&self) -> String {
        hex(&self.public)
    }

    /// Sign bytes with the private half. The only operation that touches it.
    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.key_pair.sign(message).as_ref().to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("companion-identity-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("scratch");
        dir
    }

    /// Two machines have two identities. This is the test that catches an endpoint
    /// answering with the caller's fingerprint: with one key it cannot be seen at all.
    #[test]
    fn two_identities_are_two_fingerprints() {
        let first = Identity::load_or_create(&scratch("a")).expect("first");
        let second = Identity::load_or_create(&scratch("b")).expect("second");

        assert_ne!(
            first.fingerprint(),
            second.fingerprint(),
            "two data directories, two machines, two fingerprints"
        );
        assert_ne!(first.public_hex(), second.public_hex());
    }

    /// Loading twice is the same identity, not a new one: the key is on disk.
    #[test]
    fn the_identity_persists_across_loads() {
        let dir = scratch("persist");

        let first = Identity::load_or_create(&dir).expect("first");
        let second = Identity::load_or_create(&dir).expect("second");

        assert_eq!(first.fingerprint(), second.fingerprint(), "reloading must not rotate the key");
        assert_eq!(first.public_hex(), second.public_hex());
    }

    /// The private file is created unreadable to anyone else, from the moment it exists.
    #[cfg(unix)]
    #[test]
    fn the_private_key_is_created_with_mode_0600() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("mode");
        Identity::load_or_create(&dir).expect("identity");

        let (private_path, _) = paths(&dir);
        let mode = fs::metadata(&private_path).expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "the private key must not be group or world readable");
    }

    /// The public half is shared but not writable by others: it announces who this
    /// machine is, and a group-writable advertisement can be replaced by someone else's
    /// key. The test runs under the process umask, which is how the defect was found:
    /// with umask 0002 a plain `fs::write` produced `-rw-rw-r--`.
    #[cfg(unix)]
    #[test]
    fn the_public_key_is_not_writable_by_anyone_but_its_owner() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("pubmode");
        Identity::load_or_create(&dir).expect("identity");

        let (_, public_path) = paths(&dir);
        let mode = fs::metadata(&public_path).expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode & 0o022, 0, "group and other must not be able to write it: {mode:o}");
        assert_eq!(mode & 0o400, 0o400, "the owner must be able to read it: {mode:o}");
    }

    /// A public file left group-writable by an earlier version is tightened on the next
    /// load, not left as it was found.
    #[cfg(unix)]
    #[test]
    fn an_existing_loose_public_file_is_tightened_on_load() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("tighten");
        Identity::load_or_create(&dir).expect("first");
        let (_, public_path) = paths(&dir);

        fs::set_permissions(&public_path, fs::Permissions::from_mode(0o664)).expect("loosen");
        Identity::load_or_create(&dir).expect("second");

        let mode = fs::metadata(&public_path).expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode & 0o022, 0, "a loose file from before must not stay writable: {mode:o}");
    }

    /// The advertised public hex is the key that actually signs, and its sha256 is the
    /// fingerprint: the two halves cannot drift apart.
    #[test]
    fn the_public_hex_is_the_sha256_preimage_of_the_fingerprint() {
        let identity = Identity::load_or_create(&scratch("public")).expect("identity");
        let public_hex = identity.public_hex();

        assert_eq!(public_hex.len(), 64, "64 hex characters, the registry's shape");
        let bytes: Vec<u8> = (0..32)
            .map(|index| u8::from_str_radix(&public_hex[index * 2..index * 2 + 2], 16).expect("hex"))
            .collect();
        assert_eq!(format!("{:x}", Sha256::digest(&bytes)), identity.fingerprint());
    }

    /// The signature is verifiable with the advertised public key, and a different
    /// identity's key does not verify it.
    #[test]
    fn a_signature_verifies_with_the_public_half_and_not_with_another_identity() {
        use ring::signature::{UnparsedPublicKey, ED25519};

        let signer = Identity::load_or_create(&scratch("signer")).expect("signer");
        let impostor = Identity::load_or_create(&scratch("impostor")).expect("impostor");
        let message = b"GET /federation/whoami";

        let signature = signer.sign(message);
        let public: Vec<u8> =
            (0..32).map(|i| u8::from_str_radix(&signer.public_hex()[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let impostor_public: Vec<u8> =
            (0..32).map(|i| u8::from_str_radix(&impostor.public_hex()[i * 2..i * 2 + 2], 16).unwrap()).collect();

        assert!(
            UnparsedPublicKey::new(&ED25519, &public).verify(message, &signature).is_ok(),
            "the signer's own public key must verify it"
        );
        assert!(
            UnparsedPublicKey::new(&ED25519, &impostor_public)
                .verify(message, &signature)
                .is_err(),
            "another identity must not verify it, or signatures prove nothing"
        );
    }

    /// A public file left over from a replaced private key is rewritten, not trusted.
    #[test]
    fn a_stale_public_file_is_replaced_from_the_loaded_private_key() {
        let dir = scratch("stale");
        Identity::load_or_create(&dir).expect("first");
        let (_, public_path) = paths(&dir);

        fs::write(&public_path, format!("{}\n", "0".repeat(64))).expect("stale public");

        let reloaded = Identity::load_or_create(&dir).expect("second");
        let written = fs::read_to_string(&public_path).expect("read").trim().to_string();

        assert_eq!(written, reloaded.public_hex(), "the public file must follow the private key");
        assert_ne!(written, "0".repeat(64), "a stale advertisement must not survive");
    }
}

//! What a peer's state is, and why measuring it is the only way to know.
//!
//! Three probes answer three different questions, cheapest first:
//!
//! ```text
//! transport   is the address reachable at all?        (tailcat ping)
//! port        does the tunnel let me into the port?   (TCP connect)
//! whoami      does their daemon know my key?          (whoami reply)
//! ```
//!
//! The reason this module exists is a measurement, not a preference: a client
//! outside the peer's `--allow` list fails with the same `Ping: context deadline
//! exceeded` as a peer that is switched off. Access denial and absence are
//! deliberately indistinguishable in most network protocols, so from outside they
//! look identical. Three probes are the only thing that separates them, and
//! separating them is the difference between telling an operator "wait" and
//! telling them "your key is not in their list".
//!
//! # What is not here, on purpose
//!
//! **No persistence.** A state is a measurement; writing it to disk makes it a
//! claim about last time read as a fact about now. The same defect as an index
//! that survives a parser change.
//!
//! **No clock.** Freshness belongs to the caller that stamped the probe result,
//! not to the classification.
//!
//! **No I/O.** The caller runs the probes and hands in what they returned. That
//! makes every rule here testable without a network, which matters because the
//! states that are hardest to reach are the ones that need testing most.
//!
//! Level is deliberately absent too: it is the peer owner's decision and lives in
//! the peer registry, not in an observation. `Ready` says the daemon accepted my
//! key, not what it will let me do.

#![allow(dead_code)] // Consumed by the probe wiring; the rules are what matter now.

use serde::Serialize;

/// The outcome of one probe.
///
/// `NotRun` is not a failure: it means the previous probe did not get far enough
/// to justify running this one. Collapsing it into `Failed` would report a cause
/// that was never measured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    NotRun,
    Reached,
    Failed,
}

/// What the three probes together say about a peer.
///
/// Ordered from least to most known. `Blocked` and `Offline` are the pair this
/// module exists for: they are the two the transport conflates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerState {
    /// Nothing has been measured yet, or a probe stopped before classifying.
    Unknown,
    /// The transport did not answer: the peer is down, or nothing routes to it.
    Offline,
    /// The peer is up and its tunnel refused me: my key is not in its allow list.
    Blocked,
    /// The tunnel let me in and the daemon did not recognise my key.
    Unpaired,
    /// Something answered and its fingerprint is not the peer that was registered.
    ///
    /// Not `Unpaired`: that one means "their daemon does not know me", and the fix is
    /// to pair. This one means "their daemon knows me and is not who I expected" — a
    /// machine that moved, regenerated its key, or answered on a reused address. The
    /// remedy is to investigate, not to pair, and pairing would be pairing with the
    /// wrong machine.
    IdentityMismatch,
    /// The daemon accepted my key. The level it grants comes from the registry.
    Ready,
}

impl PeerState {
    /// A stable wire/UI code. Strings do not drift when variants are reordered.
    pub fn code(self) -> &'static str {
        match self {
            PeerState::Unknown => "unknown",
            PeerState::Offline => "offline",
            PeerState::Blocked => "blocked",
            PeerState::Unpaired => "unpaired",
            PeerState::IdentityMismatch => "identity-mismatch",
            PeerState::Ready => "ready",
        }
    }

    /// The probe that decided this state, for an operator reading a report.
    pub fn decided_by(self) -> Option<&'static str> {
        match self {
            PeerState::Unknown => None,
            PeerState::Offline => Some("transport"),
            PeerState::Blocked => Some("port"),
            PeerState::Unpaired => Some("whoami"),
            PeerState::IdentityMismatch => Some("identity"),
            PeerState::Ready => Some("whoami"),
        }
    }

    /// What the operator should do next.
    ///
    /// This is the part that makes the distinction worth having. If `Offline` and
    /// `Blocked` shared a hint, separating them would be cosmetic: the operator
    /// would still be told the same wrong thing.
    pub fn hint(self) -> &'static str {
        match self {
            PeerState::Unknown => "probe the peer before trusting any status",
            PeerState::Offline => {
                "the peer did not answer: it may be switched off, or nothing routes to it"
            }
            PeerState::Blocked => {
                "the peer is up; your key is not in its --allow list, so it must add you"
            }
            PeerState::Unpaired => {
                "the tunnel is open; their daemon does not know your key, so it must add you"
            }
            PeerState::IdentityMismatch => {
                "something answered with a different fingerprint: investigate before trusting this tunnel"
            }
            PeerState::Ready => "paired",
        }
    }

    /// True when the peer answered at transport level, whatever it answered with.
    ///
    /// A `Blocked` peer is reachable. Treating it as missing is what makes an
    /// operator stop looking for the real cause.
    pub fn is_reachable(self) -> bool {
        matches!(
            self,
            PeerState::Blocked
                | PeerState::Unpaired
                | PeerState::IdentityMismatch
                | PeerState::Ready
        )
    }
}

/// Classify a peer from what the three probes returned.
///
/// The rule is the shallowest failure wins. A probe deeper than a failed one was
/// not meaningfully run: if the transport is down, a `whoami` result cannot have
/// come from that peer. Reporting the deeper value would turn contradictory input
/// into a confident answer, and the dangerous direction is claiming `Ready`.
///
/// `Unknown` is returned whenever the probes stop before a failure or a success
/// is established. It is a real answer — "not measured" — and not a placeholder
/// for a guess.
pub fn evaluate(transport: Probe, port: Probe, whoami: Probe, identity: Probe) -> PeerState {
    use Probe::{Failed, NotRun, Reached};

    /// A well-formed public key for the reply shape: lowercase hex, 64 characters.
    const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    // `identity` compares the fingerprint in the `whoami` reply against the one the
    // registry holds. It is the last rung because it can only be read once the reply
    // exists: a name that does not match cannot be compared to a name never received.
    match (transport, port, whoami, identity) {
        (NotRun, _, _, _) => PeerState::Unknown,
        (Failed, _, _, _) => PeerState::Offline,
        (Reached, NotRun, _, _) => PeerState::Unknown,
        (Reached, Failed, _, _) => PeerState::Blocked,
        (Reached, Reached, NotRun, _) => PeerState::Unknown,
        (Reached, Reached, Failed, _) => PeerState::Unpaired,
        (Reached, Reached, Reached, NotRun) => PeerState::Unknown,
        (Reached, Reached, Reached, Failed) => PeerState::IdentityMismatch,
        (Reached, Reached, Reached, Reached) => PeerState::Ready,
    }
}

/// The identity a peer can compare, which is what `/federation/whoami` has to answer.
///
/// It carries the fingerprint and never the label: in the peer registry a label is a
/// comment that nothing checks, so two machines may claim the same one. The
/// fingerprint is the thing that is verified, and it is therefore the only part of
/// this reply a peer may act on.
///
/// Version is included because a peer that speaks an older contract should say so
/// rather than fail obscurely, and `service` lets a caller reject a machine that
/// answers on the port but is not this daemon at all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Whoami<'a> {
    pub service: &'static str,
    pub version: &'a str,
    pub federation: bool,
    pub fingerprint: &'a str,
    /// The answering machine's Ed25519 public key, hex.
    ///
    /// It is the preimage the fingerprint hashes, so it carries no secret -- and it is what
    /// a peer needs to put this machine in its registry. Without it, registering a peer
    /// means reading a file on the other machine's disk, which is a thing a federation
    /// should never require: the answer travels over the wire, and so should the key.
    pub public_key: &'a str,
}

/// Build the reply a peer can compare against the identity it registered.
///
/// The fingerprint is validated here rather than trusted from the caller: a daemon
/// that answers with a malformed fingerprint tells its peer nothing it can check,
/// which is worse than not answering, because it looks like an answer.
///
/// Shape matches [`crate::peers::fingerprint`]: lowercase hex, no prefix. Lowercase
/// matters — a peer comparing `ABC…` against `abc…` would see a mismatch and
/// conclude it is talking to a stranger.
pub fn whoami<'a>(
    fingerprint: &'a str,
    version: &'a str,
    public_key: &'a str,
) -> Result<Whoami<'a>, String> {
    let public_key = public_key.trim();
    // Validated exactly like the fingerprint, and for the same reason: a peer that accepts
    // a malformed key cannot register it, and one that stores it unread would record an
    // identity nobody can verify against.
    if public_key.len() != 64 || !public_key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "a public key must be 64 hex characters, found {public_key:?}"
        ));
    }
    if public_key != public_key.to_ascii_lowercase() {
        return Err("a public key must be lowercase hex".into());
    }
    let fingerprint = fingerprint.trim();
    if fingerprint.len() != 64 || !fingerprint.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "fingerprint must be 64 hex characters, found {}",
            fingerprint.len()
        ));
    }
    if fingerprint.chars().any(|c| c.is_ascii_uppercase()) {
        return Err("fingerprint must be lowercase hex, or a peer comparing it sees a stranger".into());
    }
    let version = version.trim();
    if version.is_empty() {
        return Err("version must not be empty".into());
    }
    Ok(Whoami {
        service: "gentle-companion",
        version,
        federation: true,
        fingerprint,
        public_key,
    })
}

/// Whether a peer's reply names the identity this side registered.
///
/// This is the check that keeps a successful probe from being read as the right peer.
/// A machine that moved, regenerated its key, or simply answered on a reused address
/// passes the third probe and is not the peer you paired with. Reported as a plain
/// bool so the caller decides how loud to be; silently degrading it to "unpaired"
/// would hide that something answered with the wrong identity.
pub fn same_identity(expected_fingerprint: &str, reply: &Whoami<'_>) -> bool {
    expected_fingerprint.trim().eq_ignore_ascii_case(reply.fingerprint)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Probe::{Failed, NotRun, Reached};

    /// A well-formed public key for the reply shape: lowercase hex, 64 characters.
    const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// The distinction this module exists for. A client outside the peer's
    /// `--allow` fails with the same `deadline exceeded` as a peer that is off,
    /// so a single timeout probe cannot tell them apart. Here `Blocked` and
    /// `Offline` come from inputs that are identical at transport level and differ
    /// only one probe deeper.
    #[test]
    fn a_blocked_peer_is_not_an_offline_peer() {
        let off = evaluate(Failed, NotRun, NotRun, NotRun);
        let blocked = evaluate(Reached, Failed, NotRun, NotRun);

        assert_eq!(off, PeerState::Offline);
        assert_eq!(blocked, PeerState::Blocked);
        assert_ne!(
            off, blocked,
            "a refused key and a switched-off machine must not classify the same"
        );
        assert!(
            !off.is_reachable() && blocked.is_reachable(),
            "the blocked peer answered; treating it as missing is what sends an operator looking in the wrong place"
        );
    }

    /// Separating the states is only useful if the operator is told different
    /// things. If every failure shared one hint, the distinction would be a label.
    #[test]
    fn each_failure_tells_the_operator_something_different() {
        let failures = [PeerState::Offline, PeerState::Blocked, PeerState::Unpaired];
        for (index, left) in failures.iter().enumerate() {
            for right in &failures[index + 1..] {
                assert_ne!(
                    left.hint(),
                    right.hint(),
                    "{} and {} must not share an action",
                    left.code(),
                    right.code()
                );
            }
        }
    }

    /// The full ladder: each probe reached moves the classification one rung.
    #[test]
    fn the_ladder_is_walked_one_probe_at_a_time() {
        assert_eq!(evaluate(NotRun, NotRun, NotRun, NotRun), PeerState::Unknown);
        assert_eq!(evaluate(Reached, NotRun, NotRun, NotRun), PeerState::Unknown);
        assert_eq!(evaluate(Reached, Reached, NotRun, NotRun), PeerState::Unknown);
        assert_eq!(evaluate(Reached, Reached, Reached, NotRun), PeerState::Unknown);
        assert_eq!(evaluate(Reached, Reached, Reached, Failed), PeerState::IdentityMismatch);
        assert_eq!(evaluate(Reached, Reached, Reached, Reached), PeerState::Ready);
    }

    /// Never measured is not the same as measured and fine. `Unknown` must not be
    /// reported as `Ready`, and no default must drift towards it.
    #[test]
    fn an_unprobed_peer_is_never_ready() {
        for transport in [NotRun, Failed, Reached] {
            for port in [NotRun, Failed, Reached] {
                for whoami in [NotRun, Failed] {
                    let state = evaluate(transport, port, whoami, NotRun);
                    assert_ne!(
                        state, PeerState::Ready,
                        "no combination without a successful whoami may claim readiness"
                    );
                }
            }
        }
    }

    /// Contradictory input reports the shallowest failure, because that is the
    /// first thing to fix, and because the alternative — believing a deep probe
    /// whose transport failed — is the direction that lies.
    #[test]
    fn the_shallowest_failure_wins_contradictory_input() {
        assert_eq!(evaluate(Failed, Reached, Reached, NotRun), PeerState::Offline);
        assert_eq!(evaluate(Reached, Failed, Reached, NotRun), PeerState::Blocked);
    }

    /// `NotRun` deeper than a reached probe is "not measured yet", not a failure:
    /// the caller stopped, and naming a cause it never observed would be invention.
    #[test]
    fn a_stopped_probe_is_unknown_not_a_failure() {
        assert_eq!(evaluate(Reached, NotRun, Failed, NotRun), PeerState::Unknown);
    }

    /// Codes are what the UI and the wire carry, so they must stay stable and
    /// distinct even if the enum is reordered.
    #[test]
    fn codes_are_stable_and_distinct() {
        let all = [
            PeerState::Unknown,
            PeerState::Offline,
            PeerState::Blocked,
            PeerState::Unpaired,
            PeerState::IdentityMismatch,
            PeerState::Ready,
        ];
        let mut codes: Vec<&str> = all.iter().map(|state| state.code()).collect();
        let count = codes.len();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), count, "two states share a code");

        assert_eq!(PeerState::Blocked.code(), "blocked");
        assert_eq!(PeerState::Unpaired.code(), "unpaired");
    }

    /// The reply a peer can compare names the identity and nothing that is only a
    /// comment. A label may be claimed by two machines; a fingerprint may not.
    #[test]
    fn whoami_carries_the_fingerprint_and_no_label() {
        let fingerprint = "a".repeat(64);
        let reply = whoami(&fingerprint, "0.7.1", &KEY).expect("a well-formed reply");

        assert_eq!(reply.fingerprint, fingerprint);
        assert_eq!(reply.service, "gentle-companion");
        assert!(reply.federation);

        let body = serde_json::to_string(&reply).expect("serializes");
        assert!(body.contains(&fingerprint), "the fingerprint must travel: {body}");
        assert!(
            !body.contains("label"),
            "a label is a comment nothing checks, so it must not be part of identity: {body}"
        );
    }

    /// A malformed fingerprint is refused rather than served. An answer a peer cannot
    /// verify is worse than no answer, because it looks like one.
    #[test]
    fn a_malformed_fingerprint_is_refused() {
        assert!(whoami("", "0.7.1", &KEY).is_err(), "empty");
        assert!(whoami(&"a".repeat(63), "0.7.1", &KEY).is_err(), "too short");
        assert!(whoami(&"g".repeat(64), "0.7.1", &KEY).is_err(), "not hex");
        assert!(whoami(&"A".repeat(64), "0.7.1", &KEY).is_err(), "uppercase");
        assert!(whoami(&"a".repeat(64), "  ", &KEY).is_err(), "empty version");

        // The key is what a peer registers us by, so a malformed one is refused here rather
        // than stored by whoever receives it and never verifies.
        assert!(whoami(&"a".repeat(64), "0.7.1", "").is_err(), "empty key");
        assert!(whoami(&"a".repeat(64), "0.7.1", &"a".repeat(63)).is_err(), "short key");
        assert!(
            whoami(&"a".repeat(64), "0.7.1", &"A".repeat(64)).is_err(),
            "uppercase key: a peer comparing spellings would register a stranger"
        );
    }

    /// The case that a successful third probe does not cover: something answered, and
    /// it is not the peer that was registered. Treating this as a normal success is
    /// how a graph ends up trusting the wrong machine.
    #[test]
    fn an_answer_from_a_different_identity_is_not_the_peer() {
        let registered = "a".repeat(64);
        let stranger = "b".repeat(64);

        let expected = whoami(&registered, "0.7.1", &KEY).expect("reply");
        assert!(same_identity(&registered, &expected), "same key is the same peer");

        let impostor = whoami(&stranger, "0.7.1", &KEY).expect("reply");
        assert!(
            !same_identity(&registered, &impostor),
            "a reply from another identity must not pass as the registered peer"
        );
    }

    /// The sixth state, and why it is not a flavour of the fourth.
    ///
    /// `Unpaired` means their daemon does not know my key: pair, and it is fixed.
    /// This means their daemon answered and is not the peer I registered: pairing
    /// would pair me with the wrong machine. Reporting the first when the second is
    /// true sends an operator to do the one thing that makes it worse.
    #[test]
    fn an_identity_mismatch_is_not_an_unpaired_peer() {
        let unpaired = evaluate(Reached, Reached, Failed, NotRun);
        let mismatch = evaluate(Reached, Reached, Reached, Failed);

        assert_eq!(unpaired, PeerState::Unpaired);
        assert_eq!(mismatch, PeerState::IdentityMismatch);
        assert_ne!(unpaired, mismatch, "pairing and investigating are different fixes");
        assert!(mismatch.is_reachable(), "something answered, so it is not missing");
        assert_ne!(
            unpaired.hint(),
            mismatch.hint(),
            "one says pair, the other says investigate"
        );
    }

    /// A failed `whoami` is never an identity mismatch: there is no reply to compare.
    /// The rung only exists when a reply exists.
    #[test]
    fn a_mismatch_requires_a_successful_whoami() {
        for transport in [NotRun, Failed, Reached] {
            for port in [NotRun, Failed, Reached] {
                for whoami in [NotRun, Failed] {
                    assert_ne!(
                        evaluate(transport, port, whoami, Failed),
                        PeerState::IdentityMismatch,
                        "no reply means no identity to compare against"
                    );
                }
            }
        }
    }

    /// Every state names the probe that decided it, except `Unknown`, which by
    /// definition was decided by no probe.
    #[test]
    fn every_classified_state_names_its_probe() {
        assert_eq!(PeerState::Unknown.decided_by(), None);
        assert_eq!(PeerState::Offline.decided_by(), Some("transport"));
        assert_eq!(PeerState::Blocked.decided_by(), Some("port"));
        assert_eq!(PeerState::Unpaired.decided_by(), Some("whoami"));
        assert_eq!(PeerState::IdentityMismatch.decided_by(), Some("identity"));
        assert_eq!(PeerState::Ready.decided_by(), Some("whoami"));
    }
}

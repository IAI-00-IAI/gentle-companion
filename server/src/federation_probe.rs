//! The four probes behind `federation_states::evaluate`.
//!
//! One peer at a time, asked in the order the ladder is built on: if the transport
//! does not answer, nothing deeper was measured, and the deeper slots say `NotRun`
//! rather than `Failed`. That distinction is the whole point of `Probe`: collapsing
//! `NotRun` into `Failed` reports a cause that was never measured, which is a
//! confident wrong answer instead of an honest "not yet".
//!
//! This module measures and nothing else. It does not decide what a peer *is* --
//! `federation_states::evaluate` owns that mapping, and duplicating it here would be
//! a second place to keep in step with the first.

use crate::federation_states::Probe;
use std::time::Duration;

/// What one peer's four probes returned.
///
/// Field names are the rungs of the ladder, in the order they are attempted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Probes {
    pub transport: Probe,
    pub port: Probe,
    pub whoami: Probe,
    pub identity: Probe,
}

impl Probes {
    /// The state of a probe run that stopped at its first rung.
    ///
    /// Written once so that "stop here" cannot accidentally leak a `Reached` into a
    /// deeper slot: a later rung that was never attempted must never look measured.
    fn stopped_at(transport: Probe, port: Probe, whoami: Probe) -> Self {
        Self { transport, port, whoami, identity: Probe::NotRun }
    }
}

/// Something that can answer the two questions that need no signature.
///
/// Injected rather than hard-wired because the transport call is not settled: a
/// WireGuard node key names a peer, not an address, so "ping it" still has to be
/// defined by whoever wires this into the daemon. Keeping it behind a boundary means
/// the ladder below can be tested without inventing that answer here.
pub trait Reachability {
    /// Does the tunnel answer at all? Rung one.
    fn transport(&self, timeout: Duration) -> Probe;
    /// Does the tunnel let me through to the port behind it? Rung two.
    fn port(&self, timeout: Duration) -> Probe;
}

/// Every rung answers "no" or "not attempted" once the ladder has already stopped.
///
/// A peer that cannot be reached must not be described by the probes that would have
/// run after reaching it.
struct Unreachable {
    transport: Probe,
}

impl Reachability for Unreachable {
    fn transport(&self, _timeout: Duration) -> Probe {
        self.transport
    }
    fn port(&self, _timeout: Duration) -> Probe {
        Probe::NotRun
    }
}

/// Run the four probes for one peer, stopping at the first rung that does not answer.
///
/// The two signed rungs (`whoami`, `identity`) are separate: `whoami` asks whether
/// the daemon knows me, `identity` asks whether the daemon that answered is the peer
/// the registry names. They are different failures with different fixes -- pair, or
/// investigate a machine that moved -- and `evaluate` keeps them apart.
pub fn probe_peer<R, W, I>(
    reachability: &R,
    whoami: W,
    identity: I,
    timeout: Duration,
) -> Probes
where
    R: Reachability,
    W: FnOnce(Duration) -> Probe,
    I: FnOnce(Duration) -> Probe,
{
    let transport = reachability.transport(timeout);
    if transport != Probe::Reached {
        return Probes::stopped_at(transport, Probe::NotRun, Probe::NotRun);
    }

    let port = reachability.port(timeout);
    if port != Probe::Reached {
        return Probes::stopped_at(Probe::Reached, port, Probe::NotRun);
    }

    let whoami = whoami(timeout);
    if whoami != Probe::Reached {
        return Probes::stopped_at(Probe::Reached, Probe::Reached, whoami);
    }

    // The reply exists, so the last rung can be read: a name that does not match
    // cannot be compared to a name never received.
    let identity = identity(timeout);
    Probes { transport: Probe::Reached, port: Probe::Reached, whoami: Probe::Reached, identity }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// A ladder whose rungs report what the test decides, and which records whether
    /// a rung was reached at all. Without the record, a test cannot tell "ran and
    /// failed" from "never ran" -- which is the distinction being tested.
    struct Scripted {
        transport: Probe,
        port: Probe,
        port_asked: Cell<bool>,
    }

    impl Scripted {
        fn new(transport: Probe, port: Probe) -> Self {
            Self { transport, port, port_asked: Cell::new(false) }
        }
    }

    impl Reachability for Scripted {
        fn transport(&self, _timeout: Duration) -> Probe {
            self.transport
        }
        fn port(&self, _timeout: Duration) -> Probe {
            self.port_asked.set(true);
            self.port
        }
    }

    fn never(_timeout: Duration) -> Probe {
        panic!("a deeper rung was asked after the ladder had already stopped")
    }

    /// A transport that fails stops the ladder, and the deeper slots are `NotRun`.
    /// They must not be `Failed`: nothing deeper was measured, and saying otherwise
    /// invents a cause.
    #[test]
    fn a_failed_transport_leaves_the_deeper_rungs_not_run() {
        let reach = Scripted::new(Probe::Failed, Probe::Reached);

        let probes = probe_peer(&reach, never, never, Duration::from_secs(3));

        assert_eq!(probes.transport, Probe::Failed);
        assert_eq!(probes.port, Probe::NotRun, "the port was never measured");
        assert_eq!(probes.whoami, Probe::NotRun);
        assert_eq!(probes.identity, Probe::NotRun);
        assert!(!reach.port_asked.get(), "a stopped ladder must not touch the next rung");
    }

    /// A transport that is `NotRun` propagates as `NotRun`, not as a failure.
    #[test]
    fn an_unrun_transport_stays_not_run() {
        let reach = Scripted::new(Probe::NotRun, Probe::Reached);

        let probes = probe_peer(&reach, never, never, Duration::from_secs(3));

        assert_eq!(probes.transport, Probe::NotRun);
        assert_eq!(probes.port, Probe::NotRun);
        assert_eq!(probes.identity, Probe::NotRun);
    }

    /// A blocked port stops the ladder after the transport succeeded.
    #[test]
    fn a_failed_port_stops_after_a_reached_transport() {
        let reach = Scripted::new(Probe::Reached, Probe::Failed);

        let probes = probe_peer(&reach, never, never, Duration::from_secs(3));

        assert_eq!(probes.transport, Probe::Reached);
        assert_eq!(probes.port, Probe::Failed);
        assert_eq!(probes.whoami, Probe::NotRun, "the daemon was never asked");
        assert_eq!(probes.identity, Probe::NotRun);
    }

    /// A daemon that does not know me stops before the identity comparison: there is
    /// no reply to compare.
    #[test]
    fn a_refused_whoami_stops_before_the_identity_comparison() {
        let reach = Scripted::new(Probe::Reached, Probe::Reached);

        let probes =
            probe_peer(&reach, |_| Probe::Failed, never, Duration::from_secs(3));

        assert_eq!(probes.whoami, Probe::Failed);
        assert_eq!(probes.identity, Probe::NotRun, "no reply, nothing to compare");

        let probes = probe_peer(&reach, |_| Probe::Reached, |_| Probe::Failed, Duration::from_secs(3));

        assert_eq!(probes.identity, Probe::Failed);
        assert_eq!(probes.whoami, Probe::Reached);
    }

    /// The full ladder records every rung, and the identity verdict is independent of
    /// the whoami one: answering is not the same as answering as the right machine.
    #[test]
    fn a_full_ladder_keeps_answering_and_matching_separate() {
        let reach = Scripted::new(Probe::Reached, Probe::Reached);

        let answered_but_wrong =
            probe_peer(&reach, |_| Probe::Reached, |_| Probe::Failed, Duration::from_secs(3));
        assert_eq!(answered_but_wrong.whoami, Probe::Reached, "it did answer");
        assert_eq!(answered_but_wrong.identity, Probe::Failed, "but not as the registered peer");

        let ready = probe_peer(&reach, |_| Probe::Reached, |_| Probe::Reached, Duration::from_secs(3));
        assert_eq!(ready, Probes {
            transport: Probe::Reached,
            port: Probe::Reached,
            whoami: Probe::Reached,
            identity: Probe::Reached,
        });
    }

    /// Every stopped ladder carries the same shape: the length of the ladder that ran
    /// is visible in the probes, and nothing beyond it claims to have been measured.
    #[test]
    fn a_stopped_ladder_never_reports_a_deeper_reached() {
        for (transport, port) in [
            (Probe::NotRun, Probe::Reached),
            (Probe::Failed, Probe::Reached),
            (Probe::Reached, Probe::NotRun),
            (Probe::Reached, Probe::Failed),
        ] {
            let reach = Scripted::new(transport, port);
            let probes = probe_peer(&reach, never, never, Duration::from_secs(3));
            assert_eq!(probes.whoami, Probe::NotRun, "transport={transport:?} port={port:?}");
            assert_eq!(probes.identity, Probe::NotRun, "transport={transport:?} port={port:?}");
        }
    }
}

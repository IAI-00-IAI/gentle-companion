//! What to do with the listen addresses declared in the environment.
//!
//! Three outcomes, and the distinction between them is the point:
//!
//! - **accepted**: used as declared.
//! - **refused**: not used, replaced by the loopback default, and *said out loud*.
//! - **needing resolution**: a name, resolved before it is judged.
//!
//! Previously all three were silent, so `GENTLE_COMPANION_ADMIN_ADDR=localhost:44921` fell
//! back to `127.0.0.1:43721` and the only symptom was "already running" -- a message
//! naming a cause that was not the cause.
//!
//! A refusal never aborts the start. A daemon that will not boot because of one
//! environment variable is a daemon somebody boots without it and never learns why;
//! refusing the value and saying so leaves a running daemon on a safe address plus a
//! log line naming the value and the reason.
//!
//! The policy is about *addresses*, not trust: loopback is accepted because it is not
//! reachable from the network. Everything that would be is refused here.

use std::net::{IpAddr, SocketAddr, ToSocketAddrs};

/// Why a value was not used. Each variant exists to be printed, so the operator learns
/// which of several mistakes they made instead of a generic rejection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Not `host:port` at all. A stray space counts: the value as typed is not an
    /// address, and trimming it would silently invent a spelling nobody wrote.
    NotAnAddress,
    /// A port outside 1..=65535, or one that is not a number.
    PortOutOfRange,
    /// A hostname that does not resolve to anything.
    Unresolvable,
    /// Loopback, but IPv6 only. `::1` is not reachable from the network, so it is not a
    /// security refusal -- but the tunnel dials `127.0.0.1`, so binding IPv6 leaves a
    /// daemon that starts and does not answer. Refused, and named as this reason, so
    /// nobody hunts an occupancy problem that is not there.
    NotIpv4Loopback,
    /// Resolves, and at least one address is reachable from the network.
    NotLoopback,
}

impl Refusal {
    pub fn describe(&self) -> &'static str {
        match self {
            Self::NotAnAddress => "not a host:port address",
            Self::PortOutOfRange => "port must be 1-65535",
            Self::Unresolvable => "host does not resolve",
            Self::NotIpv4Loopback => {
                "loopback but IPv6-only; the tunnel dials 127.0.0.1, so bind an IPv4 loopback"
            }
            Self::NotLoopback => "not a loopback address; loopback is the only accepted kind",
        }
    }
}

/// What to do with a declared value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Use it. `resolved_to` records what a name resolved to, so the log shows the
    /// address that will actually be bound rather than the text that was typed.
    Accepted { addr: String, resolved_to: String },
    /// Do not use it; say why and fall back to the default.
    Refused { value: String, reason: Refusal },
}

/// Split `host:port`, accepting `[::1]:port`. An address without a port cannot name a
/// listener, and guessing one would be worse than refusing.
fn split(value: &str) -> Option<(&str, u16)> {
    let (host, port) = if let Some(rest) = value.strip_prefix('[') {
        let (inside, after) = rest.split_once(']')?;
        (inside, after.strip_prefix(':')?)
    } else {
        value.rsplit_once(':')?
    };
    let port: u16 = port.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((host, port))
}

fn judge_port(value: &str) -> Refusal {
    match value.rsplit_once(':') {
        Some((_, candidate)) if candidate.parse::<i64>().is_ok() => Refusal::PortOutOfRange,
        _ => Refusal::NotAnAddress,
    }
}

/// Judge one declared value.
///
/// A literal address needs no resolution. A name is resolved, and:
///
/// - if **every** address is loopback and at least one is IPv4, it is accepted and
///   bound as `127.0.0.1:<port>`;
/// - if **any** address is reachable from the network, it is refused as `NotLoopback`
///   -- a name that resolves to one loopback and one routable address must not be
///   accepted on the strength of whichever answer came first;
/// - if all answers are IPv6 loopback, it is refused as `NotIpv4Loopback`.
pub fn judge(declared: &str) -> Verdict {
    let refused = |reason| Verdict::Refused { value: declared.to_string(), reason };

    // Deliberately no trim: `" 127.0.0.1:1"` is not that address. Reporting it as a
    // stray space is more useful than accepting a spelling nobody typed. The check is
    // explicit because otherwise the padded host reaches name resolution and comes back
    // as "host does not resolve" -- a true statement about a different mistake.
    if declared.is_empty() || declared.trim().len() != declared.len() {
        return refused(Refusal::NotAnAddress);
    }

    let Some((host, port)) = split(declared) else {
        return refused(judge_port(declared));
    };

    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) if v4.is_loopback() => Verdict::Accepted {
                addr: format!("{ip}:{port}"),
                resolved_to: format!("{ip}:{port}"),
            },
            IpAddr::V6(v6) if v6.is_loopback() => refused(Refusal::NotIpv4Loopback),
            _ => refused(Refusal::NotLoopback),
        };
    }

    let resolved: Vec<SocketAddr> = match (host, port).to_socket_addrs() {
        Ok(addresses) => addresses.collect(),
        Err(_) => Vec::new(),
    };
    if resolved.is_empty() {
        return refused(Refusal::Unresolvable);
    }
    if resolved.iter().any(|address| !address.ip().is_loopback()) {
        return refused(Refusal::NotLoopback);
    }
    if !resolved.iter().any(|address| address.is_ipv4()) {
        return refused(Refusal::NotIpv4Loopback);
    }

    // Every answer is loopback and at least one is IPv4. Bind the IPv4 one explicitly
    // rather than leaving the family to the resolver: the bound address is stated, not
    // inferred from answer order.
    let chosen = resolved
        .iter()
        .find(|address| address.is_ipv4())
        .copied()
        .unwrap_or(resolved[0]);
    Verdict::Accepted { addr: format!("127.0.0.1:{port}"), resolved_to: chosen.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accepted(value: &str) -> String {
        match judge(value) {
            Verdict::Accepted { addr, .. } => addr,
            Verdict::Refused { value, reason } => {
                panic!("expected {value:?} to be accepted, refused: {}", reason.describe())
            }
        }
    }

    fn refused(value: &str) -> Refusal {
        match judge(value) {
            Verdict::Refused { reason, .. } => reason,
            Verdict::Accepted { addr, .. } => {
                panic!("expected {value:?} to be refused, accepted as {addr}")
            }
        }
    }

    #[test]
    fn a_loopback_literal_is_accepted() {
        assert_eq!(accepted("127.0.0.1:44921"), "127.0.0.1:44921");
    }

    /// `localhost` is the most natural spelling and resolves to loopback here. The
    /// resolved address is reported so the log shows what will actually be bound.
    #[test]
    fn a_name_that_resolves_to_loopback_is_accepted_and_reports_where_it_resolved() {
        match judge("localhost:44921") {
            Verdict::Accepted { addr, resolved_to } => {
                assert_eq!(addr, "127.0.0.1:44921", "the bound address must be IPv4 loopback");
                assert!(!resolved_to.is_empty(), "the log must show what it resolved to");
            }
            Verdict::Refused { reason, .. } => {
                panic!("localhost must resolve to an IPv4 loopback here: {}", reason.describe())
            }
        }
    }

    /// Anything reachable from the network is refused, and refused for that reason.
    #[test]
    fn a_routable_address_is_refused_as_routable() {
        assert_eq!(refused("0.0.0.0:44921"), Refusal::NotLoopback);
        assert_eq!(refused("192.168.2.11:44921"), Refusal::NotLoopback);
        assert_eq!(refused("[::]:44921"), Refusal::NotLoopback);
    }

    /// IPv6 loopback is safe but useless to a tunnel that dials `127.0.0.1`. It gets its
    /// own reason, so nobody hunts an occupancy problem that is not there.
    #[test]
    fn ipv6_loopback_is_refused_with_its_own_reason() {
        assert_eq!(refused("[::1]:44921"), Refusal::NotIpv4Loopback);
        assert_ne!(
            refused("[::1]:44921"),
            refused("0.0.0.0:44921"),
            "IPv6 loopback is not exposed to the network; it must not share the routable reason"
        );
    }

    /// A bad port is told apart from a bad shape, because the fix is different.
    #[test]
    fn a_port_out_of_range_is_not_confused_with_a_malformed_address() {
        assert_eq!(refused("127.0.0.1:99999"), Refusal::PortOutOfRange);
        assert_eq!(refused("127.0.0.1:0"), Refusal::PortOutOfRange);
        assert_eq!(refused("127.0.0.1:not-a-port"), Refusal::NotAnAddress);
        assert_eq!(refused("no-port-at-all"), Refusal::NotAnAddress);
        assert_eq!(refused(""), Refusal::NotAnAddress);
    }

    /// A stray space means the value as typed is not an address. Trimming it would
    /// invent a spelling nobody wrote, which is the same mistake as turning `::1` into
    /// `127.0.0.1`.
    #[test]
    fn a_stray_space_is_refused_rather_than_trimmed() {
        assert_eq!(refused(" 127.0.0.1:44921"), Refusal::NotAnAddress);
        assert_eq!(refused("127.0.0.1:44921 "), Refusal::NotAnAddress);
    }

    /// A name that does not resolve is refused as unresolvable, not as routable: the
    /// operator may have a typo, not a security mistake.
    #[test]
    fn an_unresolvable_name_is_refused_as_unresolvable() {
        assert_eq!(refused("this-name-does-not-exist.invalid:44921"), Refusal::Unresolvable);
    }

    /// Every refusal explains itself, because the reason is the only thing that makes
    /// the log line actionable.
    #[test]
    fn every_refusal_has_a_reason_to_print() {
        for value in
            ["", "abc", "127.0.0.1:99999", "0.0.0.0:1", "[::1]:1", "nope.invalid:1", " 1:1"]
        {
            match judge(value) {
                Verdict::Refused { reason, .. } => {
                    assert!(!reason.describe().is_empty(), "{value} must explain itself")
                }
                Verdict::Accepted { .. } => panic!("{value} must not be accepted"),
            }
        }
    }
}

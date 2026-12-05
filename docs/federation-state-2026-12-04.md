# Federation: state after implementation

**Date:** 2026-12-04 · **Branch:** `feat/federation-surface` · **HEAD:** `af6fc4a`
**Tests:** 253 Rust + 1 ignored (two real processes) · 496 TypeScript · 0 failures

This supersedes `federation-state-2026-12-02.md`, which described the plan before any of it
was written.

## What exists and works

Two Companion daemons on two ports, each with its own identity, can measure each other and
agree on what they see. Measured, not asserted:

```
A measures B: Ready  version Some("0.8.0")
B measures A: Ready
a stranger measures B: Unpaired
```

That output comes from `two_daemons_measure_each_other_over_a_socket`, which starts the
real binary twice. It is `#[ignore]`d because it spawns processes and binds ports:
`cargo test --manifest-path server/Cargo.toml two_daemons -- --ignored --nocapture`.

| module | what it owns | tests |
| --- | --- | --- |
| `federation_auth` | Ed25519 signatures, the replay cache, the fingerprint contract | 13 |
| `peers` | the registry on disk, what `tailcat --allow` receives | 11 |
| `federation_states` | six peer states, and the ladder that produces them | 13 |
| `federation_identity` | this daemon's own key, created `0600` on first start | 6 |
| `federation_probe` | the four probes, in ladder order | 6 |
| `federation_client` | signed HTTP to a peer, over a `TcpStream` | — |

## The surface

```
GET /federation/whoami   signed   -> identity: fingerprint, public key, version
GET /federation/peers    signed   -> one entry per registered peer, measured now
```

Both refuse an unsigned caller with `401` and name no field, because a caller that is not a
peer learns that it was refused, not what it got wrong.

The surface listens on `127.0.0.1:43724` and must never be published through the tunnel.
It is the port that hands out identity; the tunnel publishes `:43722`, the device surface.

## Decisions worth keeping

**Two keys per peer, and they are not the same file.** `transport.key` (`nodekey:<64 hex>`)
is a WireGuard key: it says how you reach the peer, not who it is. `signing.key` is Ed25519
and is the identity. A WireGuard key does not sign, so forcing one file would have produced
"invalid key" for a reason that was not true.

**The fingerprint is the sha256 of the 32 decoded bytes**, never of the hex text. Hashing
the text would make `AB…` and `ab…` two peers.

**`whoami` answers with the answering machine's key, not the caller's.** It did the
opposite at first, and no test saw it: with one identity in the tests, "my fingerprint" and
"your fingerprint" are the same value.

**`ReplayCache` lives in `AppState`, one per process.** A cache built per request accepts
every replay, because each nonce is new to it. This is the failure that leaves everything
working.

**`tailcat_port()` must not point at the federation surface.** It travels to the paired
device as `PairingResponse.tunnel_port`, so redirecting it breaks remote pairing with the
symptom "connects but does not load". The device port does two jobs — pairing and serving
sessions — and those two deserve different ports.

**`Blocked` and `Offline` need two channels.** `tailcat ping` is the tailnet; the served
port is the service. A client outside `--allow` fails with the same `deadline exceeded` as
a peer that is off, so one probe cannot tell them apart.

**Bootstrap is out of band.** `whoami` verifies the caller, so it cannot introduce a caller
the answering side has never heard of. An operator copies the key. A peer that answers an
unknown caller is a peer that trusts anyone.

## What is not done

**`OverTunnel`.** `DirectHttp` exists and is what the two-process test uses. Reaching a peer
through its tunnel needs `tailcat <tc-addr> <port>`, and that proxy must be waited for
before connecting: connecting immediately is the "connects but does not load" failure.
The `Reachability` trait is the extension point.

**Level enforcement.** `level` is read from the registry and reported beside the state, but
nothing enforces it. It is the owner's decision and it is deliberately not measured.

**Rotation.** A peer that regenerates its key becomes `IdentityMismatch` and has to be
re-registered. There is no in-band rotation, on purpose: rotation is a trust decision.

## How to verify without trusting this document

```bash
cargo test --manifest-path server/Cargo.toml                       # 253
cargo test --manifest-path server/Cargo.toml two_daemons -- --ignored   # the two processes
npm test                                                          # 496
```

Every claim above that could drift has a test that fails when the claim is reverted. Where
one did not, it was deleted rather than kept: a test that passes for the wrong reason is
worse than no test, because it is a check that cannot fail.

## Known landmines found on the way

**`PI_COMPANION_PORT` does not exist.** It is ignored in silence, the default is used, and
the exit message blames the admin port being taken. The real ones are
`PI_COMPANION_ADMIN_ADDR`, `PI_COMPANION_DEVICE_ADDR`, `PI_COMPANION_FEDERATION_ADDR`.

**A set-and-refused address used to be discarded without a word.** `localhost:43721` is the
most natural spelling and it was thrown away. Now it is resolved, `::1` is refused with its
own reason, and every refusal is announced.

**Two units wrote the same supervisor.** `src/background-service.ts` wrote
`pi-companion.service` while `tools/daemon-service.mjs` wrote `gentle-companion.service`,
and the tool's header claimed it mirrored the other exactly. On a machine with both, they
raced for the same ports and the loser stayed active serving nothing.

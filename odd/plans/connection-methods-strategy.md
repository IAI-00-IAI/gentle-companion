---
type: Plan
title: Connection methods strategy — pieces worth taking, without containers and without third parties
description: A product plan drawn from the six connection-method plans — what complements the tailcat tunnel, which pieces are worth having and where each comes from, the architecture options with their costs, what is deliberately left out, and the phases with a recommendation.
status: draft
tags: [plan, connection, tunnel, remote, strategy]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods strategy

> **Plan only.** Synthesis of the six plans in this directory
> ([`connection-methods.md`](connection-methods.md) — relay-tunnel, reverse proxy, Tailscale,
> Cloudflare/frp/ssh -R, LAN; [`connection-methods-relay.md`](connection-methods-relay.md);
> [`connection-methods-portal-tunnel.md`](connection-methods-portal-tunnel.md);
> [`connection-methods-node-tunnel.md`](connection-methods-node-tunnel.md);
> [`connection-methods-tunnel.md`](connection-methods-tunnel.md);
> [`connection-methods-relay1.md`](connection-methods-relay1.md) — does not apply).
>
> Two constraints from Ricardo lead the whole thing: **independence from third parties**
> (own relay/rendezvous; anything foreign only as a last resort and said out loud) and
> **no containers** (relay/rendezvous as a binary + config + systemd unit; the client as a
> child process of the daemon like tailcat today, or embedded).

## 1. What this complements, and what it does not

**Tailcat stays the default.** `Settings → Tunnel` (toggle, `tailcat_enabled`, address,
port) is the built-in second path; these plans are alternatives to add beside it, never a
replacement forced on anyone.

What they complement, the limits tailcat has today: experimental; its relay through
**DERP belongs to a third party** (Tailscale) — the exact dependency Ricardo wants to
reduce; the binary is the tunnel's own; no binary transfers over it; plain HTTP, so no PWA,
no notifications, and a reload off the network fails.

What they do **not** touch, ever: the console (loopback-only, `listen_policy.rs`), the
pairing/auth flow (invite + device token + origin allow-list), the device-surface guards.

## 2. The desirable pieces, extracted from the six plans

| Piece | Where it comes from | Ours to write | Cost |
| --- | --- | --- | --- |
| **P2P rendezvous + hole punching, QUIC/TLS 1.3 end-to-end, pinned host fingerprint** | `relay-tunnel` (Go) | integration/driver + docs; the rendezvous is part of the code | medium | 
| **HTTPS tunnel with TLS ended in OUR tunnel process** (the relay forwards ciphertext, sees only SNI/metadata) | `portal-tunnel` (Go, MIT) | relay held by us + expose pointed at 43722; the trust caveats (relay signing key) stated | medium |
| **Own relay server as a single binary** — no compose, no Postgres, no Caddy | `portal-tunnel` (`cmd/`, one stateless container with an identity volume; `relay` needs Postgres+app+relay+Caddy, rejected) | systemd unit + config + docs | small |
| **Fixed name for the QR** — a stable `https://<name>.<our-domain>`; a random one invalidates a scanned QR | `portal-tunnel --name`, `relay --subdomain`, `relay-tunnel` session code | pinned in config; the QR already follows `public_url` | trivial |
| **Extra origins as a Settings field** — all six plans ask for it; today only `PI_COMPANION_ALLOWED_ORIGINS` (env) is possible | our own gap | Settings field + validation + tests | small |
| **Accountless identity** — local secp256k1 key (`identity.json`, SIWE); no OAuth account | `portal-tunnel`; `relay`'s OAuth 2.0 device login disqualifies it for automation | nothing — adopt the shape | trivial |
| **Pairing/secret per use, not one key for all** — per-session code | `relay-tunnel` session code; rejects `node-tunnel`'s single 32-byte shared key | nothing | trivial |
| **Constants that never move**: console never exposed; only `127.0.0.1:43722` forwarded; Origin allow-list + device token every route; HTTPS for PWA/notifications | the constraints of all plans | — | — |

## 3. Architecture options

### Option A — **adopt `portal-tunnel`'s relay + expose as binaries (recommended first)**
- **What it is**: our own `portal` relay binary on a server we own (the repo's `cmd/` builds
  it; the compose file is one stateless container + identity volume — run the **binary**
  directly under systemd instead); the daemon spawns `portal expose 43722 --name <name>
  --relays https://relay.<our-domain> --discovery=false` as a child, the way it spawns
  `tailcat serve` today (`server/src/config.rs:58-66`, `server/src/main.rs:3676-3745`), and
  writes the resulting URL into `public_url` (the QR follows).
- **Own code**: a settings set (`portal_enabled`, `relay_url`, `portal_name`), the child
  process lifecycle (start/stop/restart/status), the URL into `public_url` and the origin
  allow-list, tests shaped like `tailcat_tests.rs`, Settings UI a third choice in Tunnel.
  No change to the device surface.
- **Tradeoffs**: little code; **the phone works** (real HTTPS, PWA, notifications, no agent
  on the phone); the relay does not see plaintext on the uncached path — TLS ends in our
  tunnel process; a self-hosted relay means the residual trust (cert signing key) is ours.
  Adopts a Go MIT codebase; if that is not wanted, see Option C.
- **Without containers**: yes — relay binary + config + systemd; the `portal` binary runs both
  relay and expose. **No database** in this design.

### Option B — **our own minimal rendezvous + P2P in Rust (relay-tunnel's idea, ours)**
- **What it is**: a small Rust service in the workspace acting as rendezvous (signalling +
  UDP reflexion + relay fallback) and a client path in the chain. Nothing Go.
- **Own code**: large — UDP hole punching, QUIC (quinn/rustls), multiplexing, reconnection,
  a session-code design, and the client must run where the browser is (desktop): **no
  phone**. The phone gap of relay-tunnel remains.
- **Tradeoffs**: complete control and no third-party code; the highest real cost and the
  least coverage (no phone); the hardest to get right (NAT, symmetric NAT, fallback relay).
- **Without containers**: naturally a binary; still no phone answer.

### Option C — **hybrid: our own minimal SNI relay + TLS inside the daemon**
- **What it is**: the smallest thing that gives the Option A model with no Go at all: a
  tiny Rust relay that routes by SNI and forwards ciphertext (what portal-tunnel's relay
  does on the uncached path), while the **daemon itself** terminates TLS with a real
  certificate for our hostname (ACME or provided files) on the device surface. Origin and
  token rules unchanged.
- **Own code**: high — certificate issuance/renewal in the daemon is the hard half (today
  the TLS surface is `pairing_https`/`tls_self_signed`, not ACME), plus the relay.
- **Tradeoffs**: maximum independence (every line ours), phone works with a real cert;
  much more code and risk than Option A; the TLS-in-daemon half is the piece no plan has
  yet designed.
- **Without containers**: yes.

**Recommendation**: **A first**, then B if a no-public-server P2P path is wanted for
desktops, then C only if "no Go code" becomes a hard rule. All three respect the constants
of §2.

## 4. What is NOT extracted, and why

- **SOCKS5 proxy / arbitrary dialing (`-D`, `-L`)**: turns the tunnel into a way into the
  whole LAN; our device surface is one port, not a network.
- **Remote exec (`--allow-exec`) and file transfer (`--file-root`, `get/put`)**: remote code
  execution and file access over the tunnel — nothing we want reachable from outside; the
  companion already has its own, token-guarded file surface.
- **Raw TCP/UDP transports (`--tcp`, `relay tcp`, `-u`)**: no tenant TLS; a raw port at the
  device surface bypasses HTTPS and the PWA; rejected in every plan.
- **Opt-in static cache**: the relay terminates TLS and keeps the files — the opposite of
  the rule that the relay never reads our traffic.
- **`relay1`**: shares the phone's internet to the PC — the opposite direction.
- **`node-tunnel`'s single shared key for all peers**: no per-peer identity or revocation;
  one shared key is less than the pairing token we already have.
- **OAuth device login** (InvalidJoker/relay): an account and a browser at setup time; the
  daemon cannot automate it.
- **One shared key for all peers / `TUNNEL_KEY`-style discovery** as the only gate.
- **Compose + Postgres stacks** (`relay`'s app/relay/caddy): containers and a database for
  a relay that only needs to forward bytes.
- **Public third-party relays in the normal path** (the community registries): only if
  chosen as an explicit last resort — see the open question below.

## 5. Phases

| Phase | What | Code? | Why here |
| --- | --- | --- | --- |
| **0** | Recipes for what works today, no third party: own reverse proxy (Caddy + Let's Encrypt) in front of `127.0.0.1:43722`; `ssh -R`; Tailscale private IP via `device_bind`; LAN direct. Plus the **Settings field for extra origins** — the one gap every plan named. | docs + small Settings field | User with a server gets HTTPS/PWA today with zero new binaries; removes the most repeated friction. |
| **1** | **Own relay, no third party**: the `portal` relay **binary** on our server (systemd, config, no container), and `portal expose 43722 --name <name> --relays https://relay.<ours> --discovery=false` run by the operator as a **documented sidecar** (no code). | none | The minimal independence step: the phone gets `https://<name>.<our-domain>` and the relay is ours. If no server is desired, this is the point to choose B instead. |
| **2** | **Daemon-managed**: the daemon spawns `portal expose` as a child like tailcat; settings (`portal_enabled`, `relay_url`, `portal_name`), status, URL into `public_url`, QR; Settings → Tunnel third option. | medium | Removes the terminal from the user's way, same shape as tailcat. |
| **3** | **P2P (Option B)** for the no-public-server case, and/or **Option C** (own Rust relay + TLS in the daemon) if adopting Go is unacceptable. | large | Only on demand — both are big. |

**Where to start:** **Phase 0 now** (docs + origins field) and **Phase 1 next** — a
`portal` relay binary on a server Ricardo chooses, run under systemd, with `expose` as a
documented command first. That is the smallest step that removes a third party from the
path *and* gives the phone a real HTTPS URL. Phase 2 is polish on top of a path already
proven by hand.

## Open questions for Ricardo (product decisions, not mine)

1. **Do we accept any third-party public relay, ever** — e.g. as an explicit last resort for
   disposable sessions — or is "own relay only" absolute?
2. **Where does the own relay live?** A server of Ricardo's (domain + IP + 443) is the
   premise of Phase 1; without one, the first real phase is Option B (P2P), which misses
   the phone.
3. **Is adopting a Go MIT codebase (`portal-tunnel`, pinned release) acceptable**, or must
   everything be Rust of ours (Option C, much larger)?
4. **Is the phone a first-class target for this round?** If yes, the relay family
   (portal-tunnel) is the only one that answers it; P2P alone (relay-tunnel) is desktop.
5. Should tailcat stay the **default** even after another path exists (toggle stays where
   it is, new path added beside it)?

## Sources

The six plans in `odd/plans/` and the architecture notes they cite
(`knowledge/architecture/{overview,http-surfaces,auth,process-model}.md`, `README.md`
Tailcat and HTTPS sections, `server/src/{config,main,listen_policy}.rs`).

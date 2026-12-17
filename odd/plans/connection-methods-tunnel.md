---
type: Plan
title: Connection methods — tunnel (SomajitDey/tunnel over piping-server)
description: A peer-to-peer TCP forwarder whose relay is an HTTP piping-server; no hostname, no HTTPS, no end-to-end encryption; what the phone would need and why it is not the companion's way in.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods — `tunnel` (SomajitDey/tunnel, piping-server relay)

> **Plan only.** Read from `/media/home1/Trabajo/IAI/tunnel/README.md`. Same constraints as
> [`connection-methods.md`](connection-methods.md). Verdict up front: **not a connection
> method for the companion's phone/PWA path** — a peer-to-peer TCP port forwarder is not a web
> host, and its relay is trusted as a MITM for anything not TLS inside.

## 1. What it is: who is server, who is client, what transport

- **A single bash script** (`tunnel`, SomajitDey) that forwards TCP (and naive UDP) ports
  between two peers **through a [piping-server](https://github.com/nwtgck/piping-server) relay**;
  dependencies: `socat`, `openssl`, `curl`, `age`, and standard GNU tools — Linux-shaped.
- **Server mode** on the host that has the service: `tunnel [-k <secret>] <local-port>` —
  for us, the machine with the daemon, exposing **`43722`**.
- **Client mode** on a machine that wants it: `tunnel -b <local-port> [-k <secret>]
  <peer-ID:peer-port>` — binds a **local TCP port on the client machine** and forwards it to
  the server's exposed port. Multiplexed, full duplex, auto-reconnect; `-I <IP>` takes the LAN
  when both peers are on it.
- **Transport.** Only **outgoing HTTPS** to the piping-server relay (default
  `https://ppng.io`, or a self-hosted instance via `TUNNEL_RELAY`; both peers must use the
  same relay). Each node has a bech32 peer ID (from an `age` key, `tunnel -i` prints it);
  peers meet at the relay by **peer ID + shared secret** (`-k` / `TUNNEL_KEY`, "primarily
  used for peer discovery at the relay stage"), and each connection opens a second rendezvous
  keyed by a random session key.
- **No public hostname, no HTTP routing, no URL.** The only thing the client exposes is a
  **local TCP port on the client's own machine**. "Custom domains" in the README only map a
  `_tunnel.<host>` TXT record to a peer ID for the client to resolve — not a public web
  address.

## 2. Can the phone reach the daemon through it?

**Not with a browser.** The piece that receives the forward is a `tunnel` client **process**
on some machine. A phone browser cannot run it, and a browser cannot use a TCP forward
unless it is a **proxy**: the README itself says, for web use, to set the browser's **SOCKS
proxy** to the local port — which requires a SOCKS server behind the tunnel on the far side
(`sslh` + a SOCKS proxy at the server). That is an app on the phone or a proxy setup, not a
URL a browser opens; and even with it the origin is `http://127.0.0.1:<local-port>`: **no
HTTPS, no PWA, no notifications**. The relay-tunnel phone gap returns, with less comfort.

## 3. TLS: what is encrypted and what is not

Its own words are unambiguous: "`tunnel` encrypts all traffic **between a peer and the
relay** with TLS, if the relay uses https. **There is no end-to-end encryption per se
between the peers themselves.** … `tunnel` trusts the piping-server relay as a
Man-In-The-Middle (MITM). Most applications that you would use `tunnel` with, such as SSH,
HTTPS and IPFS, secure the connection themselves."

Our device traffic over the tunnel is **plain HTTP** (headers, `Authorization: Bearer`, WS
`token.<token>`), so the relay — `ppng.io` or self-hosted — **can read it**. There is no
daemon-side TLS with a certificate the phone trusts to put inside (the daemon can serve TLS
only self-signed/paired, and a browser refuses self-signed for service workers). So the
piping-server operator is in the middle of the device credential.

## 4. Secrets and trust

- `TUNNEL_KEY` is a shared secret for discovery; the README notes the impersonation hole of
  earlier versions was fixed in v1.0.0 with `age` keys (peer IDs are public keys).
- Self-hostable relay: run `piping-server` on your own host and set `TUNNEL_RELAY`; public
  relays are also shared.
- Everything behind the relay is trusted to be MITM; SSH/HTTPS inside are self-securing —
  our plain-HTTP device surface is not.

## 5. Configuration, risks, phases

**Minimal without code (desktop/laptop only, not a phone):**

```sh
# PC with the daemon
tunnel -k "$SECRET" 43722                      # prints the PC's peer ID
# the browser's machine (another laptop)
tunnel -b 8000 -k "$SECRET" "<PC-peer-ID>:43722"
# then open http://127.0.0.1:8000 and add it to PI_COMPANION_ALLOWED_ORIGINS
```

Plain HTTP: no PWA, no notifications. Nothing in the daemon changes; a `public_url` cannot
be derived because there is no public hostname.

**No automation proposed** (child processes around a bash script with `age`/`socat` would be
a step backwards). No settings keys.

**Risks.** The relay as MITM for plaintext HTTP (device token readable); a shared secret
that grants discovery of the exposed port; a Linux-only script; per-machine client
processes; the phone cannot use it.

**Order versus the rest:** not adopted. Among the P2P family **relay-tunnel is the better
one** — QUIC/TLS 1.3 **end-to-end** with a pinned host fingerprint, so the rendezvous sees
only metadata; `tunnel` carries plaintext through its relay unless the application inside
is TLS. Among the HTTPS/mobile family **portal-tunnel** gives a real HTTPS URL with the TLS
ending in our process, and nothing about `tunnel` improves on it. If a raw TCP hop over an
HTTP relay is ever wanted for something other than the daemon, this script is a small way
to get it — not the way in for the companion.

## Sources read

- `/media/home1/Trabajo/IAI/tunnel/README.md` (modes, options, dependencies, custom domains,
  Security, Relay, Applications).
- `odd/plans/connection-methods.md` (the first plan, which covers relay-tunnel),
  `connection-methods-portal-tunnel.md`.
- `knowledge/architecture/{overview,http-surfaces,auth}.md`.

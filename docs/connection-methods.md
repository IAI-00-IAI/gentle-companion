---
type: Plan
title: More connection methods besides the tailcat tunnel
description: What reaches the daemon today and where each path really stops, which new paths are worth having, the constraints every one of them must respect, and a phased path that starts with documentation.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# More connection methods besides the tailcat tunnel

> **Plan only.** Nothing here is implemented by this document. Everything about today's
> behaviour was read from the tree; everything about relay-tunnel was read from
> `/media/home1/Trabajo/IAI/relay-tunnel/README.md`.

## 1. What exists today, and where each path really ends

| Path | How it works today | Real limit |
| --- | --- | --- |
| **LAN direct** | The client probes `/api/context` directly and, when it answers, keeps HTTP + WS straight to the daemon (the reachability ladder, `knowledge/architecture/overview.md`). The device surface binds `127.0.0.1:43722` by default; `device_bind`, `GENTLE_COMPANION_DEVICE_ADDR`, or an IP-literal `GENTLE_COMPANION_PUBLIC_URL` makes it bind a LAN address (`remote_bind_addr`, `server/src/main.rs:239-260`). | Same network only. Plain HTTP, so no service worker, no install, no push; a reload off the network fails (README, Tailcat limitations). |
| **Tailcat tunnel (toggle)** | `Settings → Tunnel` runs `tailcat serve --json <port>` as a child, reads the `tc…` address, exposes the **device** port through DERP. The address + port reach the phone in the claim response and in the QR `#tunnel=&port=` fragment (never sent to a server). The client falls back to it when the direct probe fails. | Experimental. No binary transfers over the tunnel; page reload off-network fails (plain HTTP); needs the tailcat binary; the tunnel address is a credential; the exposed port is only safe because the device surface still requires the token. |
| **Reverse proxy / public URL** | `GENTLE_COMPANION_PUBLIC_URL=https://…` + `GENTLE_COMPANION_ALLOWED_ORIGINS`. A proxy with a trusted certificate terminates TLS in front of the **device** surface. The client runs in a secure context: PWA install, service worker, notifications. | Needs a public hostname, a certificate and an always-on proxy that can reach the daemon's loopback device port. Nothing to code; documentation is thin. |
| **Admin console** | `127.0.0.1:43721`, loopback only, enforced at startup (`listen_addr`, `server/src/main.rs:57-88`; `server/src/listen_policy.rs`: "loopback is the only accepted kind"). | **Never exposed.** Not by any method below, not by any proxy. |

What "the server tells local from foreign" actually means today: it does **not** look at the
source address. It has two surfaces with different guards: the console is loopback-only
(no credential, strict origin), the device surface validates `Origin` plus a device bearer
token on every route (`knowledge/architecture/http-surfaces.md`, `auth.md`). A network is
never "trusted" as such.

## 2. New methods that are reasonable

### a. relay-tunnel as a sidecar
`relay-tunnel` (Go, QUIC, NAT hole punching with relay fallback) connects two machines
through a **rendezvous server** (WS `:7000` signalling + UDP `:7001` STUN-like reflection and
fallback relay). `expose` runs on the machine to reach and is deny-by-default
(`--allow-dial` / `--allow host:port`); `connect` runs on the client and gives `-L
[laddr:]lport:rhost:rport` (or `-D` SOCKS5). QUIC/TLS 1.3 end-to-end, the host's ephemeral
certificate fingerprint pinned through the signalling channel; the server sees ciphertext.

Applied to us:
- On the host: `relay-tunnel expose --server wss://<rendezvous>/signal --allow 127.0.0.1:43722`
  — **only the device port**, never `43721`.
- On the client machine: `relay-tunnel connect --server … --code CODE -L 127.0.0.1:9000:127.0.0.1:43722`
  then open `http://127.0.0.1:9000`.
- Costs: a rendezvous server both ends can reach (self-hosted — recommended — or somebody
  else's); UDP outbound (and the server's UDP port open); the session code is a secret that
  gates pairing; a client-side agent is needed, so **this is a desktop/laptop answer, not a
  phone-browser answer** (a phone would need a native/Termux relay-tunnel client).
- Origin: the browser opens `http://127.0.0.1:9000`, which is **not** in the device
  surface's allow-list (it lists loopback origins of the *remote* port, the public URL and
  `GENTLE_COMPANION_ALLOWED_ORIGINS`) → the operator must add
  `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:9000`. No code needed for that.
- Trust: a third-party Go binary is supply chain; the rendezvous server sees metadata (who,
  when, volume) even though not content; it can deny service.

### b. Reverse proxy público (already supported)
Nothing to build to make it work. What is missing is **recipes** (Caddy, nginx, Cloudflare
Tunnel) and one small gap: `GENTLE_COMPANION_ALLOWED_ORIGINS` is environment-only while
`public_url` is a Settings field — a settings field for extra origins would make the
combination reachable from the console. This is the only path that also gives HTTPS for
the PWA/notifications.

### c. Tailscale / private network
No code: install Tailscale on both ends, set `device_bind` (or the public URL) to the
tailnet IP, add that origin. The daemon already allows a non-loopback device bind. Worth a
recipe in the docs; costs the user a tailnet account/install.

### d. Cloudflare Tunnel / frp / ssh -R
All three are reverse proxies by another name: point them at `127.0.0.1:43722`, set
`GENTLE_COMPANION_PUBLIC_URL` to the resulting https hostname. Cloudflare Tunnel gives HTTPS
for free; `ssh -R` needs a server; frp needs a server. Recipes only.

### e. LAN direct (already works)
Already the first rung of the ladder. Nothing to add except documenting `device_bind` and
the plain-HTTP limit; mDNS discovery is a nice-to-have, not a gap.

### Recommendation, in order
1. **Documentation + the allowed-origins setting field** (reaches the most users with the
   least code): recipes for reverse proxy, Cloudflare Tunnel, `ssh -R`, Tailscale, and the
   relay-tunnel sidecar as an advanced path.
2. **relay-tunnel as a documented sidecar first** (no code: operator runs `expose` +
   `connect`, sets the origin) — the only method that works without a public IP **and**
   without depending on a single vendor's relay, and the only one that keeps the traffic
   peer-to-peer when it can.
3. Automating the sidecar behind a Settings toggle (like tailcat) only once it has been
   used manually enough to know its failure modes.
4. No trusted-Wi-Fi logic, no new auth bypass (see below).

## 3. Constraints every method must respect

These are the half of the plan that does not change with the method:

1. **The admin console is loopback-only and never exposed.** `listen_policy` refuses any
   other admin address at startup; any tunnel/proxy must forward `127.0.0.1:43722` (the
   device port) only. A method that cannot be limited to one port is not acceptable.
2. **The device surface keeps its two guards**: `require_device_origin` (allow-list =
   loopback origins of the actual remote address + `GENTLE_COMPANION_PUBLIC_URL` +
   `GENTLE_COMPANION_ALLOWED_ORIGINS`) and the device bearer token on every route (HTTP
   `Authorization: Bearer`, WS subprotocol `token.<token>`). A new hostname, port or static
   host adds an allowed origin — deliberately, by the operator.
3. **HTTPS is the only path to the PWA and notifications.** Service worker, install and push
   require a secure context: a real certificate for a real hostname (reverse proxy, Caddy,
   Cloudflare Tunnel, or `pairing_https` self-signed is not enough on a bare IP). A plain
   HTTP path stays usable for the live session but not for reload off-network.
4. **Pairing stays with the QR**: the invite token (64 hex) + code (8 hex, 32 bits, throttled
   at 10 failures / 600 s); the QR is `{public_url}/pair?invite=…` and, 
   coordinates exist, a `#tunnel=&port=` fragment that browsers never send to a server. Any
   new method delivers its coordinates the same way (claim response + fragment), never via
   a request.
5. **Secrets stay off the server and out of logs**: the tailcat address and the relay-tunnel
   session code are credentials — treat them like a pairing code; never in a published file,
   a log or a query string.
6. **No "trusted Wi-Fi" special case today, and none proposed.** There is no such concept in
   the tree (grep over `README.md`, `docs/`, `knowledge/` and `server/src/`: nothing). The
   device token is cheap and checked on every route; skipping it on a "known network" would
   turn every such network into a place where the token is not needed. If the product wants a
   trusted network later, it is a separate decision with its own plan, not a property of a
   connection method.

## 4. If relay-tunnel is adopted: what would have to be touched

- **Rendezvous server**: our own? The README says the server is required at session start
  and for the whole of a relayed session; a self-hosted one is one more binary + UDP 7001
  open + TLS on the signalling (`wss://`). Using somebody else's is availability and
  metadata exposure without a contract. Recommendation: the operator supplies the URL
  (`relay_server_url`), documented; optionally we document a systemd unit.
- **Settings model**: tailcat's is `tailcat_enabled: bool`, `tailcat_address: String`,
  `tailcat_port: u16` in `config.rs:58-66`, persisted in `state.json`, spawned/stopped in
  `main.rs:3676-3745` with a child process and a loopback mirror when the device bind is
  non-loopback. relay-tunnel would mirror that: `relay_tunnel_enabled`,
  `relay_server_url`, `relay_code` (secret), maybe `relay_local_port`. **Per session is not
  possible by nature**: the device surface is one daemon-wide listener; every Pi session
  behind it shares the port. "Per session" could only mean per daemon instance.
- **Daemon**: a child process like tailcat (`expose`), reading its printed code, storing it,
  restarting on settings change, clearing on disable, and a loopback target same as tailcat.
- **Client side**: `connect` runs where the browser is — for a desktop browser that is the
  laptop; the phone browser has no relay-tunnel client. So the UI cannot dial it from the
  phone unless we ship a native client or use a proxy.
- **UI**: a third choice in `Settings → Tunnel` (off / tailcat / relay-tunnel), showing the
  relay server, the session code with copy + QR, and status like tailcat's green/amber/red.
  Nothing in the console or device surface changes otherwise.
- **Tests**: config parsing and validation; a fake child process like the tailcat tests
  (`tailcat_tests.rs`) for spawn/restart/stop; nothing end-to-end in CI without a rendezvous
  server (would be a documented manual check).
- **Toggle**: yes, behind a Settings toggle like tailcat, default off — the whole feature is
  "another way out", not a default.

## 5. Phases

| Phase | What | Code? | Value |
| --- | --- | --- | --- |
| **0** | Recipes in README: reverse proxy (Caddy/nginx), Cloudflare Tunnel, `ssh -R`, Tailscale, LAN `device_bind`, and the relay-tunnel sidecar run by hand. Plus the allowed-origins Settings field. | docs only (the field is a small Settings addition) | Most users can already reach the daemon today; the docs make the supported ways usable. |
| **1** | relay-tunnel sidecar documented and probed (operator-installed, not spawned by the daemon): `expose` command, `connect` command, the one allowed origin, the session-code hygiene. | none | Works today without a public IP; the only new method that barely depends on a server we run. |
| **2** | Daemon-managed relay-tunnel toggle (child like tailcat, code in settings, status + QR in Settings → Tunnel). | medium | No terminal steps for the user. |
| **3** | Optional extras only if asked: native client for phones; auto-config recipes; mDNS. | large | — |

**Phase 1 minimum that gives value without touching code**: the relay-tunnel sidecar plus
one env var. On the host:

```
relay-tunnel expose --server wss://<rendezvous>/signal --allow 127.0.0.1:43722
```

on the client:

```
relay-tunnel connect --server wss://<rendezvous>/signal --code <CODE> -L 127.0.0.1:9000:127.0.0.1:43722
```

and `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:9000` on the daemon.

## Risks worth writing down

- **A second exposed surface is a second chance to expose the console.** Only the device
  port; the admin port is never forwarded.
- **Allowed origins grow with every path.** A public static host or a new localhost port is
  an origin the daemon will trust for WebSocket upgrades and mutations; the operator must
  add it on purpose.
- **Third-party binaries and servers** (relay-tunnel, tailcat, Cloudflare): supply chain and
  metadata. relay-tunnel's payload stays QUIC-encrypted through the relay; the rendezvous
  server still learns who meets whom.
- **The phone gap**: relay-tunnel as designed is a desktop client. A phone needs a proxy
  with HTTPS (the reverse-proxy path), not this one.
- **Two experimental tunnels at once** (tailcat + relay-tunnel) multiply failure modes; the
  settings should make it obvious which one is active, and the client's ladder only knows
  two rungs today.

## Sources read

- `/media/home1/Trabajo/IAI/relay-tunnel/README.md` (features, two ports, expose/connect,
  policy flags, how it works, resilience, security model, roadmap).
- `knowledge/architecture/overview.md` (two surfaces, reachability ladder),
  `http-surfaces.md` (origin rules), `auth.md` (credential lifecycle, invites, revocation),
  `process-model.md` (bind decision).
- `README.md`: "Tailcat tunnel" and "Serving the client over HTTPS", env-variable table.
- `server/src/main.rs` (`listen_addr`, `remote_bind_addr`, tailcat child around
  `:3676-3745`), `server/src/listen_policy.rs`, `server/src/config.rs` (settings fields).

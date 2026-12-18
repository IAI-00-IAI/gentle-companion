---
type: Plan
title: Connection methods strategy — pieces worth taking, Rust preferred, own relay
description: A product plan drawn from the six connection-method plans, with Ricardo's decisions recorded verbatim — no containers, own relay preferred, third-party acceptable as a last resort, one language preferred (Rust) — and the recommendation re-adjusted: what falls out, what would be written, and how big phase 1 really is in Rust.
status: draft
tags: [plan, connection, tunnel, remote, strategy]
generated: { by: agent:CODY, at: 2026-12-18 }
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
> Constraints from Ricardo lead the whole thing: **independence from third parties**
> (own relay; anything foreign only as a last resort and said out loud), **no containers**
> (binary + config + systemd unit; client as a child of the daemon like tailcat, or embedded)
> and, from 18 Dec, **one language preferred: Rust**.

## Decisions from Ricardo (18 Dec 2026, verbatim as relayed by ORQ)

1. **Third-party public relay**: **«sí es aceptable, aunque lo deseable es que sea propio»**.
2. **Domain**: **«deseable que no dependa de dominio, pero tampoco descartable el uso de
   dominio; lo ideal es que se pudieran aceptar ambos modos»**.
3. **Go MIT code**: **«PERO preferiría que todo el código fuera en el mismo lenguaje para que
   todo estuviera más unificado y menos diversificado»** — in practice: **Rust**.
4. **Tailcat**: **«sigue siendo la implementación que funciona y es operativa, por defecto o
   como principal si se configura como tal»**.
5. **Mobile as a first-class target**: **«SÍ, el móvil es objetivo»** (18 Dec 2026).
6. **Language is desirable, not limiting** (18 Dec 2026): **«No, tenemos que ser pragmáticos,
   si con portal-tunnel nos sirve lo tenemos que considerar, el lenguaje es deseable pero no
   limitante. Todavía estamos planificando.»**

### What the mobile decision orders

- **Only the HTTPS-with-trusted-certificate path serves the phone**: a real HTTPS URL the
  phone's browser opens — a domain with SNI routing (ACME or BYO certificate), or the
  domainless mode **only if a CA issues a certificate for an IP**. **P2P (Option B) does not
  serve the phone** — it is a desktop client.
- Therefore **the Rust Phase 1 (SNI relay + tunnel inside the daemon) is what the phone
  needs**, and the "with domain" mode stops being the convenient one: **it becomes the mode
  that is used**.
- The "no domain" mode is documented as a **degraded mode** (no PWA, no notifications) until
  a browser-trusted IP certificate exists.
- The **Go fallback (portal-tunnel's relay + expose) also gives the phone** — so the shortcut
  is not only "faster": **it is the only way to have the phone working in days**, while the
  Rust Phase 1 is written.

## 1. What this complements, and what it does not

**Tailcat stays the default** (decision 4). The plans here are alternatives beside it.

What they complement, the limits tailcat has today: experimental; its relay through DERP
belongs to a third party; the binary is the tunnel's own; no binary transfers over it;
plain HTTP, so no PWA, no notifications, and a reload off the network fails.

What they never touch: the console (loopback-only, `listen_policy.rs`), pairing/auth
(invite + device token + origin allow-list), the device-surface guards.

## 2. The desirable pieces, extracted from the six plans

| Piece | Where it comes from | Ours to write | Cost |
| --- | --- | --- | --- |
| **P2P rendezvous + hole punching, QUIC/TLS end-to-end, pinned fingerprint** | `relay-tunnel` (Go) | in Rust: a large piece (see §3) | large |
| **HTTPS tunnel with TLS ended in OUR process** (relay forwards ciphertext, sees SNI/metadata only) | `portal-tunnel` (Go, MIT) | in Rust: the SNI relay + the embedded expose (see §3/§5) | medium–large |
| **Own relay server as a single binary** — no compose, no Postgres, no Caddy | `portal-tunnel` (`cmd/`), single stateless process | `gentle-companion-relay` bin + systemd unit + config | medium |
| **Fixed name for the QR** — the random name invalidates a scanned QR | `portal-tunnel --name`, `relay --subdomain` | pinned in config; the QR already follows `public_url` | trivial |
| **Extra origins as a Settings field** — all six plans ask; today env-only | our own gap | Settings field + validation + tests | small |
| **Accountless identity** — local key, no OAuth account | `portal-tunnel` (secp256k1); `relay`'s OAuth disqualifies | nothing — adopt the shape (Rust already has `ring`/SHA-256) | trivial |
| **Per-use secret, not one key for all** — per-session/per-tunnel token | `relay-tunnel` code; rejects `node-tunnel`'s single shared 32-byte key | in the relay protocol | trivial |
| **Constants that never move**: console never exposed; only `127.0.0.1:43722` forwarded; Origin allow-list + device token every route; HTTPS for PWA/notifications | constraints of all plans | — | — |

## 3. Architecture options, with decision 3 in front

Decision 3 asked for one language; decision 6 corrected the criterion — **«si con
portal-tunnel nos sirve lo tenemos que considerar, el lenguaje es deseable pero no
limitante»**. So **two options stand on the first line** and the choice is a trade, not a
verdict:

- **Option A (portal-tunnel, Go)** — the **fast** one: ~2–4 days of Rust plus a Go binary;
  **the phone works in days**; cost: a Go codebase beside the Rust workspace.
- **Option C′ (Rust, everything in the workspace)** — the **language-preferred** one: the
  relay and the tunnel are ours, all in Rust; the phone in weeks.

Option B (P2P Rust) is desktop-only and does not serve the phone (decision 5).

### Option C′ — **Rust: own SNI relay + tunnel client embedded in the daemon (recommended)**
- **What it is**: the smallest Rust thing that gives the portal-tunnel model on our own
  terms, **reusing what the daemon already has**: the device surface can already serve
  **HTTPS with a supplied certificate** (`PI_COMPANION_TLS_CERT` / `PI_COMPANION_TLS_KEY`,
  `tls::TlsMode::Files`, `tls.rs:41-60`, `start_tls_listener` `main.rs:825-862`) — the TLS
  termination already exists; what is missing is the **relay that forwards ciphertext by
  SNI** and the **outbound tunnel that carries it to the daemon**.
- **Written in Rust**, in the same crate (`server/`, `pi-companion-server`):
  1. a second binary in the same crate — `[[bin]] gentle-companion-relay` — a tiny SNI
     router: reads the TLS ClientHello only, maps SNI (or `IP:port` in no-domain mode) to a
     tenant, and pipes bytes; no TLS library needed for passthrough on the relay side.
  2. the **tunnel client inside the daemon**: one outbound TLS connection to the relay
     (rustls — already compiled through `axum-server`), register `{name, token}`, accept
     streams from a small mux and pipe each to the local TLS listener.
  3. **settings**: `relay_enabled`, `relay_url`, `relay_name`, `relay_token`,
     `allowed_origins` (list) — the Settings field all plans asked for.
  4. a **certificate mode**: bring-your-own via the existing env pair (certbot renew hook /
     `tailscale cert`), **and** the both-modes question (below).
- **Tradeoffs**: all Rust, one workspace; the relay sees only SNI/metadata; the phone works
  (real HTTPS, PWA, notifications, no agent); no container. **The honest cost is weeks, not
  days** — see §5.
- **Without containers**: yes — relay binary + config + systemd; daemon starts the tunnel
  itself when enabled.

### Option A — portal-tunnel's relay + expose as Go binaries (fallback, cheap)
- What Phase 1 of the first draft proposed: relay binary + systemd, `portal expose 43722
  --name … --relays https://<own> --discovery=false` as a child (or a documented sidecar).
- **~2–4 days of Rust** (settings + child process + tests like `tailcat_tests`) + a Go
  binary; keeps the third-party Go codebase. Demoted by decision 3, still valid if speed
  matters more than one language.
- **With the mobile decision it is the only way to have the phone working in days**: it
  gives the same HTTPS-with-trusted-certificate path Option C′ will, before the Rust relay
  exists. Do not read "fallback" as "worse for the phone" — it is "faster for the phone,
  at the cost of a Go codebase".

### Option B — Rust P2P (relay-tunnel's idea, ours)
- Rendezvous + hole punching + QUIC/TLS end-to-end — **several thousand lines, ~3–6+ weeks**,
  and **desktop-only: it does not serve the phone**. With the mobile decision it is later
  still — only if a no-public-server P2P path is wanted for desktops.

### Both domain modes (decision 2) — how it shapes the design
- **With a domain**: browser opens `https://<name>.<our-domain>` → relay routes by **SNI**;
  certificate for `<our-domain>` (BYO via certbot/DNS or a wildcard) or in-daemon ACME
  later. This is the mode that gives a **browser-trusted** HTTPS → PWA and notifications.
  **With the mobile decision this is the mode that is used**, not the convenient one.
- **Without a domain**: browser opens `https://<IP>:<port>` → there is **no SNI to route by**
  (or an IP as SNI), so the relay routes by **port** (one `IP:port` per tenant) or as the
  default tenant. **The catch is the certificate, not the plumbing**: a browser only accepts
  a cert for a bare IP from a public CA that issues IP certificates (short-lived IP certs
  exist at some CAs); a **self-signed cert on an IP is refused by browsers**, and with it
  go the service worker and notifications. With the mobile decision this mode stays a
  **documented degraded mode (no PWA, no notifications)** until a browser-trusted IP
  certificate exists. It is honest as:
  - **IP + CA-issued IP certificate** if Ricardo's CA of choice issues them (to verify);
  - otherwise **IP + self-signed** works only for the live session / a browser that trusts
    it by hand — no PWA.
- The relay design supports both: **SNI routing** and **port routing** are two lookups on
  the same tenant table; the certificate choice is independent and lives in the daemon.

## 4. What is NOT extracted, and why

- **SOCKS5 / arbitrary dialing (`-D`, `-L`)**: turns a tunnel into a way into the whole LAN;
  our device surface is one port.
- **Remote exec, file transfer over the tunnel**: remote code execution and file access
  reachable from outside; the companion has its own token-guarded file surface already.
- **Raw TCP/UDP transports (`--tcp`, `relay tcp`, `-u`)**: no tenant TLS; bypasses HTTPS/PWA.
- **Opt-in static cache** (`portal expose --cache`): the relay terminates TLS and keeps the
  files — the relay reading our traffic, the opposite of the rule.
- **`relay1`**: shares the phone's internet to the PC — the opposite direction.
- **`node-tunnel`'s single shared key for all peers**: no per-peer identity or revocation.
- **OAuth device login** (InvalidJoker/relay): an account and a browser at setup, not
  automatable; and its relay reads plaintext.
- **One shared key (`TUNNEL_KEY`-style)** as the only gate.
- **Compose + Postgres stacks** (`relay`'s four services).
- **Third-party public relays in the normal path** — acceptable only as last resort
  (decision 1), said out loud in the UI/doc, never the default.

## 5. Phases — with the Rust cost said plainly

| Phase | What | Code | Size |
| --- | --- | --- | --- |
| **0** | Recipes for what works today, no third party: own reverse proxy; `ssh -R`; Tailscale private IP via `device_bind`; LAN direct. **The Settings field for extra origins** (every plan asked). | tiny Rust + UI (PINTO) | ~1 day |
| **1 (Rust)** | **Own relay, no third party, all Rust**: `gentle-companion-relay` (second bin in `server/`: SNI/port routing + tenant token + mux + systemd) **and** the tunnel client embedded in the daemon (outbound TLS to the relay, register name, pipe streams to the local HTTPS listener) **and** settings (`relay_enabled/url/name/token/allowed_origins`) **and** BYO certificate via the existing `PI_COMPANION_TLS_CERT/KEY`. | ~1,400–2,100 lines Rust + tests | **~2–4 focused weeks** |
| **2** | Certificate automation in the daemon (ACME, HTTP-01 or TLS-ALPN via the relay) and the domainless (IP + certificate) mode settled; Settings UI polish; status. | ~400–800 lines + careful crypto/ACME work | ~1–2 weeks |
| **3** | Rust P2P (Option B) if a no-public-server path is wanted; nothing else proposed. | several thousand lines | ~3–6+ weeks |

**The honest sentence**: with Go demoted, **Phase 1 is weeks, not days** — and **the phone
is the reason to consider the shortcut**. Phase 1 of the first draft (Option A) was ~2–4
days of Rust because the Go binary did the hard half; in Rust we write the hard half (SNI
router + mux + tunnel client + settings) ourselves. Cheaper still without code: run
**portal-tunnel's Go relay** as a documented sidecar today (decision 1 allows a third party;
decision 3 makes it a preference, not a veto) while the Rust replacement is written. **That
is the only way to have the phone working in days** — the Rust Phase 1 is the one that will
keep it in our language, but it gives the phone in weeks. Pragmatic ordering: recipes now,
Go sidecar if the phone cannot wait, Rust phase 1 next.

### Concrete Phase 1 (what gets written, where, for Ricardo to size it)

1. `server/Cargo.toml`: second `[[bin]] name = "gentle-companion-relay"`,
   `path = "src/relay_main.rs"`; add `tokio-rustls` (rustls is already in the tree through
   `axum-server`).
2. `server/src/relay.rs` (+ `relay_tests.rs`):
   - `peek_sni(&TcpStream) -> Option<String>`: read the TLS record + ClientHello, return the
     SNI name (never decrypt).
   - routing table `name → tenant { token, … }` plus the port-routing mode (IP mode).
   - mux frames (open/data/close/chunk) over the daemon's outbound connection; tenant
     authentication by token; limits/timeouts; systemd-ready single process.
   - `~700–1,000` lines + tests (SNI parser cases, routing, auth, mux round trip, two
     tenants isolation).
3. `server/src/tunnel.rs` (+ tests):
   - `TunnelClient`: on startup if `relay_enabled`, open one TLS connection to `relay_url`,
     register `{name, token}`, accept streams, pipe each to `127.0.0.1:<https_port>` (the
     daemon's TLS listener — `tls.rs`/`start_tls_listener`, already there).
   - reconnect/backoff like `tailcat.rs`'s child supervision; status for settings/UI.
   - `~400–600` lines + tests (loopback end-to-end: relay + daemon + TLS client reaching
     `/api/context`).
4. `server/src/config.rs` + `main.rs`: settings `relay_enabled`, `relay_url`, `relay_name`,
   `relay_token`, `allowed_origins`; wire all five (fields, validation, persist); start
   `TunnelClient` from `main.rs` (`~150` lines). `allowed_origins` joins the existing
   allow-list union next to `PI_COMPANION_ALLOWED_ORIGINS`.
5. Docs: systemd unit for `gentle-companion-relay`, config sample, certificate obtainment
   (`certbot` or `tailscale cert` → `PI_COMPANION_TLS_CERT/KEY`), and the both-modes note
   (domain vs IP). UI for the fields is PINTO's (`Settings → Tunnel`).
6. **Not in Phase 1**: ACME in the daemon, CA-issued IP certificates, P2P, UI polish beyond
   the fields.

## 6. Architecture diagrams

Mermaid, as the repo's README and architecture notes already use. Each diagram shows one
thing the prose alone does not: **which box exists, who terminates TLS, who can read the
bytes, and where the phone can enter**.

### Today — the paths that exist

```mermaid
flowchart LR
  B["Phone / browser<br/>Companion UI"]

  subgraph host["Machine with the daemon"]
    D["gentle-companion-server"]
    subgraph surf["Two surfaces · never mixed"]
      CON["Admin console<br/>127.0.0.1:43721<br/>loopback-only · Origin guard · no token"]
      DEV["Device surface<br/>127.0.0.1:43722<br/>Origin allow-list + device token<br/>HTTPS optional (TLS_CERT / TLS_KEY)"]
    end
    D --- CON
    D --- DEV
  end

  B -->|"1 · LAN direct: probe /api/context"| DEV
  B -->|"2 · tailcat: daemon spawns 'tailcat serve' → DERP"| TC["tailcat DERP relay<br/>third party (Tailscale)"]
  TC --> DEV
  B -->|"3 · reverse proxy: Caddy/nginx + cert<br/>(PI_COMPANION_PUBLIC_URL)"| RP["reverse proxy<br/>ours, HTTPS"]
  RP --> DEV
  CON -.->|"never forwarded by any path"| X["outside: nothing"]
```

**What the drawing says:** every path ends at the *device* surface; the console is a closed
box. Of the three paths only the reverse proxy gives a browser-trusted HTTPS URL (PWA,
notifications); tailcat's relay is a third party's.

### Option A — portal-tunnel's relay (Go binary) + `portal expose` as a child

```mermaid
flowchart LR
  B["Phone browser<br/>https://&lt;name&gt;.&lt;our-domain&gt;"]

  subgraph host["Machine with the daemon"]
    D["gentle-companion-server"]
    DEV["Device surface<br/>127.0.0.1:43722<br/>Origin + token"]
    EX["child process<br/>portal expose 43722<br/>--name &lt;name&gt; --relays https://&lt;ours&gt;<br/>--discovery=false"]
    D --- DEV
    D -->|"spawns like tailcat<br/>+ settings + URL into public_url"| EX
    EX -->|"plain HTTP, loopback"| DEV
  end

  subgraph srv["Our server · binary + systemd, no container"]
    REL["portal relay (Go)<br/>reads ClientHello SNI only<br/>forwards ciphertext"]
  end

  B -->|"HTTPS · TLS ends in OUR tunnel process<br/>(expose completes the handshake)"| REL
  REL -->|"reverse tunnel, raw bytes"| EX
  REL -.->|"sees SNI / metadata only,<br/>never the device token"| REL
```

**What the drawing says:** the relay routes ciphertext by SNI; **the TLS handshake completes
in the `expose` process on our machine**, which is where the certificate question lives —
the wildcard/certificate for `<name>.<our-domain>` comes from ACME on the relay's domain
(relay-signed handshake, never the session keys) or a certificate we bring. Behind the
handshake, plain loopback HTTP to the device surface; the phone trusts the real HTTPS URL.

### Option C′ — Rust: `gentle-companion-relay` + `TunnelClient` in the daemon

```mermaid
flowchart LR
  B["Phone browser"]

  subgraph host["Machine with the daemon"]
    D["gentle-companion-server"]
    TLS["HTTPS listener of the device surface<br/>PI_COMPANION_TLS_CERT / TLS_KEY<br/>(tls.rs · start_tls_listener — already exists)"]
    TC["TunnelClient (Rust, in the daemon)<br/>one outbound TLS connection<br/>register name+token · mux streams"]
    D --- TLS
    D --- TC
    TC -->|"pipes streams to 127.0.0.1:&lt;https_port&gt;"| TLS
  end

  subgraph srv["Our server · binary + systemd, no container"]
    REL["gentle-companion-relay<br/>(second bin, same crate)<br/>peek_sni · port routing · tenant token · mux"]
  end

  B -->|"domain mode: https://&lt;name&gt;.&lt;our-domain&gt;<br/>routed by SNI"| REL
  B -->|"no-domain mode: https://&lt;IP&gt;:&lt;port&gt;<br/>routed by port — degraded, no PWA<br/>until a browser-trusted IP cert exists"| REL
  REL -->|"raw TLS bytes over reverse tunnels"| TC
```

**What the drawing says:** the relay never holds a certificate and never sees HTTP — it
routes by SNI (or by port in the no-domain mode) and pipes bytes; **the daemon's existing
HTTPS listener** (`tls.rs`, `start_tls_listener`) terminates TLS with a certificate we
supply (`PI_COMPANION_TLS_CERT/KEY`, e.g. certbot or `tailscale cert`). Certificate
automation (ACME) is Phase 2, not drawn.

### Option B — Rust P2P (rendezvous + QUIC), and why the phone is not in it

```mermaid
flowchart LR
  PH["Phone browser"] -.->|"no path: the phone cannot run a client"| X["—"]

  subgraph host["Machine with the daemon"]
    D["gentle-companion-server"]
    DEV["Device surface (HTTPS listener)"]
    SRV["P2P server half (Rust)<br/>QUIC / TLS 1.3 end-to-end<br/>pinned host fingerprint"]
    D --- DEV
    SRV -->|"loopback"| DEV
  end

  subgraph lap["Desktop / laptop — the client must run here"]
    CLI["P2P client half<br/>local forward 127.0.0.1:9000"]
    LB["Desktop browser"]
    LB --> CLI
  end

  CLI -->|"QUIC direct, hole punched"| SRV
  RDV["Rendezvous (ours, Rust)<br/>signalling + UDP reflexion + fallback relay"]
  CLI -.->|"only to find the peer"| RDV
  SRV -.->|"only to find the peer"| RDV
```

**What the drawing says:** P2P is the confidential path **between two machines that can run
a client**; the rendezvous is used only to find each other. The phone browser is outside it:
no agent runs there. That is why decision 5 keeps the relay family in front.

### The comparative map — which box exists, whose it is, who reads the bytes, where the phone enters

| | **A · portal-tunnel (Go)** | **C′ · Rust relay + tunnel** | **B · Rust P2P** | **tailcat (today)** |
| --- | --- | --- | --- | --- |
| Boxes that must exist | relay binary (our server) + `expose` child | `gentle-companion-relay` (our server) + tunnel in daemon | P2P halves + rendezvous | `tailcat serve` child + DERP (third party) |
| Ours | settings + child + tests (~2–4 days Rust) | relay + tunnel + settings (~1,400–2,100 lines, weeks) | rendezvous + QUIC + mux (thousands of lines, weeks) | settings + child (already built) |
| Third-party code in the path | **Go (portal-tunnel, MIT)** — relay + expose | none | none | **tailcat binary + Tailscale DERP** |
| Who can read the bytes | relay: **ciphertext** only (TLS ends in our `expose`); relay holds signing key → active MITM possible | relay: **ciphertext** (SNI only); TLS ends in our daemon | nobody in the middle: **E2E**; rendezvous sees metadata | tailcat relay: ciphertext; DERP third party |
| Certificate | ACME on `<name>.<our-domain>` (relay domain) or BYO; TLS completes locally | ours: `PI_COMPANION_TLS_CERT/KEY`; ACME later | own pinned fingerprint (no CA) | tailcat address (not a browser CA URL) |
| Plain HTTP behind TLS | yes: expose → loopback 43722 | yes: TunnelClient → 127.0.0.1 TLS listener | yes: client → loopback 43722 | tailcat tunnel → loopback |
| **Phone browser** | **yes — HTTPS URL, no agent** | **yes — HTTPS URL, no agent** | **no** (desktop client only) | yes through tailcat, but plain HTTP: no PWA |
| Time to the phone | **days** | weeks | weeks, without the phone | available today |
| Front line | **the fast one** (pragmatism, decision 6) | **the language-preferred one** | later, desktop only | default (decision 4) |

## Open question still on the table

- The certificate for the **domainless** mode depends on a CA that issues IP certificates;
  to confirm with the CA of choice before promising PWA there. (The phone question is
  answered: **«SÍ, el móvil es objetivo»** — it keeps the relay family, Option C′ / A, in
  front, and Option B is desktop-only and later.)

## Sources

The six plans in `odd/plans/`, the architecture notes they cite
(`knowledge/architecture/{overview,http-surfaces,auth,process-model}.md`, `README.md`
Tailcat and HTTPS sections), `server/src/{config,main,listen_policy,tls,tailcat}.rs`.

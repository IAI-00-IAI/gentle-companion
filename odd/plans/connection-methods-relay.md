---
type: Plan
title: Connection methods — relay (InvalidJoker/relay) as a tunnel
description: What InvalidJoker/relay is and where its TLS ends, how it would fit the daemon's surfaces and origin rules, the configuration it would need, the risks (a third party in clear), and a phased path compared with the relay-tunnel plan.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods — `relay` (InvalidJoker/relay)

> **Plan only.** Read from `/media/home1/Trabajo/IAI/relay` (readme, techTodo, compose.yml,
> caddy/, crates) and from the same architecture sources as
> [`connection-methods.md`](connection-methods.md), whose constraints this plan keeps.

## 1. What `relay` is exactly

**A TCP/HTTP tunnel service with a public server and a hosted backend — not a P2P tunnel.**
Rust workspace: `crates/relay` (the relay server), `crates/cli` (`relay` client), `crates/app`
is not in this tree — the backend runs from a published image (`ghcr.io/invalidjoker/relay-app`)
and is composed in `compose.yml`.

- **Tunnels.** `relay http <local_port>` gives a public **HTTPS URL** on a subdomain of the
  relay domain (`PUBLIC_RELAY_DOMAIN`; `--subdomain myapp` picks a name if free, otherwise
  random); `relay tcp <local_port> [remote_port]` gives a raw TCP port on the relay host in
  `PUBLIC_PORT_RANGE_START..END` (10000–20000 in the sample), exposed at
  `PUBLIC_TCP_DOMAIN`. HTTP tunnels can add `--username/--password` — the relay enforces
  HTTP Basic auth **before** forwarding (`crates/relay/src/http_proxy.rs:206`).
- **Login.** `relay login` is an **OAuth 2.0 Device Code** flow against the backend; the
  credentials land in `~/.config/relay.toml`. `relay login https://your-server` points at a
  self-hosted one. There is no auth our daemon can verify on the tunnel: it is the relay's
  account system, not ours.
- **Ports the server uses.** The relay listens for tunnel clients on **TCP 2550**
  (`crates/common/src/constants.rs:4` `RELAY_PORT`), HTTP on `HTTP_BIND:HTTP_PORT` (the
  compose sets `127.0.0.1:8080`), and optionally HTTPS itself when `HTTP_PORT`/`HTTPS_PORT`
  are set and there is no Caddy ("the relay serves `80` and a self-signed `443` itself").
- **Where the TLS ends — the decisive fact.**
  - With the sample deployment **Caddy terminates TLS** (`caddy/Caddyfile`): a wildcard
    certificate for `*.RELAY_DOMAIN` via the Cloudflare DNS challenge, then
    `reverse_proxy 127.0.0.1:8080` — **plain HTTP to the relay**.
  - Without Caddy the relay terminates TLS itself.
  - Either way the TLS terminates **on the relay host and in the relay operator's hands**:
    the HTTP request is re-read, routed by its `Host` header
    (`crates/relay/src/http_proxy.rs:261`), given `X-Forwarded-*` headers, and sent **in
    clear** through the tunnel to the client.
  - **The tunnel between the CLI and the relay server is plain TCP** (`crates/cli/src/client.rs:38,92,104`
    — `TcpStream::connect` to `RELAY_PORT`), no TLS. On the offered HTTP URL the traffic
    between our machine and the relay host is therefore clear to the operator and to any
    observer on that path.
- **Self-hosting.** `compose.yml` runs Postgres + the app + the relay + Caddy; it needs a
  domain with wildcard DNS (or custom-domain on-demand TLS through `/api/internal/tls/ask`)
  and a DNS API token; the relay uses `network_mode: host` because a published port range
  would exhaust docker-proxy.

Applied to us: `relay http 43722` on the machine running the daemon gives
`https://<subdomain>.<relay-domain>` pointing at the **device** port through the relay. That
is the whole integration.

## 2. How it fits our architecture (without breaking the rules from the first plan)

| Rule from `connection-methods.md` | How relay respects it (or where it breaks) |
| --- | --- |
| Console loopback-only, **never** forwarded | Only `relay http 43722` — the device port. 43721 is never given to the CLI. |
| Only the device port exposed | Yes, by pointing the tunnel at 43722. `relay tcp` is **not** acceptable: it would expose the device port raw, with no TLS in front (unless the daemon itself served TLS with a trusted cert, which it does not). |
| Origin allow-list + device token on every route | Unchanged: the public URL origin `https://<subdomain>.<relay-domain>` must be the daemon's `PI_COMPANION_PUBLIC_URL` (or added through `PI_COMPANION_ALLOWED_ORIGINS`), and the device token remains checked on every route. The relay adds `X-Forwarded-*`, harmless. |
| HTTPS for PWA/notifications | **Yes — this is the good part.** The URL is https on a real hostname, so the client runs in a secure context: service worker, install, push, reload off-LAN (unlike relay-tunnel, whose phone gap was the desktop-only client). A phone browser speaks to it with no agent of ours. |
| Pairing with QR | The QR already encodes `{PI_COMPANION_PUBLIC_URL}/pair?invite=…`. With the relay URL as the public URL, **the QR works from a phone on any network**. Caveat: a random subdomain changes on restart; a fixed `--subdomain` is needed for a QR that outlives the tunnel. |
| Secrets off the server | **This is where relay breaks the rule.** The public URL is an address, not a secret — fine — but the operator sees the plaintext HTTP, **including `Authorization: Bearer <device token>` on every request** and the WebSocket `token.<token>` subprotocol header (`knowledge/architecture/auth.md`). The token is the whole device credential. |

**One honest sentence for the decision:** with `relay http` the device token is readable by
whoever runs the relay server and by anyone on the clear TCP 2550 path between our machine
and that server. A **self-hosted** relay is our own machine and the objection disappears;
a **third-party** relay is the operator's server in the middle with the keys to the session
that the token opens.

## 3. What the configuration would need

Today, on our side, nothing exists for relay:

- **Public URL** already exists as a Settings field (`public_url`, with
  `PI_COMPANION_PUBLIC_URL` overriding and locking it) and feeds `/api/context`, pairing
  invites, the QR and the origin allow-list. Setting it to `https://<subdomain>.<domain>` is
  enough for the origin rule.
- **Allowed origins**: still environment-only (`PI_COMPANION_ALLOWED_ORIGINS`). Same ask as
  in the previous plan: **a Settings field for extra origins**, because every HTTPS tunnel
  anyone puts in front of the daemon deserves to be configured from the console and not by
  editing the service environment (which the supervisor rewrites on every upgrade —
  `knowledge/architecture/process-model.md`).
- **Subdomain stable or random**: the relay CLI's `--subdomain NAME` is stable only if free;
  a random one **changes per start**, which invalidates a QR that was scanned earlier. The
  recipe must say: pick a fixed subdomain and pin it in the daemon's `public_url`; treat a
  changed subdomain as a new endpoint (pair again).
- **Does the URL travel in the QR?** Yes, automatically — the QR is built from `public_url`.
  No new field.
- **If it is ever automated (like tailcat)**: settings `relay_enabled`, `relay_server_url`
  (self-hosted vs the public one), `relay_subdomain`, and a child process like
  `tailcat serve` (`server/src/config.rs:58-66`, `server/src/main.rs:3676-3745`), storing
  the resulting URL into `public_url` and restarting cleanly. The `relay login` OAuth device
  flow would need a browser and a code, which is **not** something the daemon can drive —
  first-time setup stays a human step on the terminal. That alone says: automation is more
  awkward than tailcat's.

## 4. Risks

- **A third-party server in the middle sees everything in clear**: the TLS ends at Caddy or
  at the relay itself, then plain HTTP is routed by `Host` and sent over the plain TCP tunnel
  (port 2550) to the CLI. The device token, session names, prompts, activity feed, uploads,
  file downloads — all visible to the relay operator and to anyone on that path. **This does
  not satisfy our own security boundary** unless the relay is self-hosted.
- **OAuth 2.0 device flow to an external account system**: `relay login` stores a token in
  `~/.config/relay.toml`; another third-party credential and another account for the user to
  manage (and for whoever runs our machine to revoke separately).
- **Supply chain**: the CLI is a third-party binary installed from `install.sh`/a GitHub
  release, and the server images are pulled from `ghcr.io`. Same objection as tailcat,
  stronger because it also runs a backend service.
- **Self-hosting is real but not free**: Postgres + app + relay + Caddy + a domain with
  wildcard DNS (+ Cloudflare token for the sample) — more moving parts than a reverse proxy
  recipe, for something a plain Caddy path already gives.
- **Random URL breaks the QR**: a session code equivalent — the subdomain — must be pinned
  or the pairing link dies with the next start.
- **The HTTP tunnel replaces nothing**: `relay tcp` would bypass HTTPS and is rejected.

## 5. Phases — minimal without code first

**Minimal, no code (self-hosted or the public relay):**

```
# on the machine with the daemon (device port 43722, loopback)
relay login                                  # or: relay login https://your-relay.example.com
relay http 43722 --subdomain <name>          # prints https://<name>.<relay-domain>
```

and on the daemon (Settings → Public address, or the env when starting it):

```
PI_COMPANION_PUBLIC_URL=https://<name>.<relay-domain>
```

Restart the daemon so pairing invites and the QR carry the new URL; scan the QR from the
phone. (`PI_COMPANION_ALLOWED_ORIGINS` is not needed when the public URL is the origin.)

**Then, by phases:**

| Phase | What | Code? |
| --- | --- | --- |
| 0 | Recipes: self-hosted relay (compose) + public relay with its **cleartext warning**; the Settings field for extra origins. | docs + tiny settings field |
| 1 | Only if self-hosting becomes common: a documented unit to run `relay http 43722 --subdomain …` next to the daemon. | none |
| 2 | Automate behind a Settings toggle like tailcat — **weaker** than for tailcat: `relay login` is an interactive OAuth step the daemon cannot do; it would have to read the already-logged-in `~/.config/relay.toml`. | medium |
| 3 | None proposed. `relay tcp` stays out. | — |

**Order versus `relay-tunnel`:** **relay-tunnel first for the confidential path; relay — and
only self-hosted, or documented with the cleartext warning — for the mobile/HTTPS path.**
They answer different gaps: relay-tunnel gives a phone-less P2P link that no server can
read; relay gives an HTTPS hostname a phone browser can open with no client agent, at the
price of the operator seeing the traffic. If the only thing wanted is "the phone works
away from home without trusting anyone", the reverse-proxy recipe (own Caddy) and
**self-hosted** relay are the same act: one server, TLS, pointing at `127.0.0.1:43722`. A
**third-party** relay should only carry sessions the owner considers disposable.

## Sources read

- `/media/home1/Trabajo/IAI/relay`: `readme.md`, `techTodo.md`, `compose.yml`,
  `caddy/Caddyfile`, `caddy/Dockerfile`, `crates/common/src/constants.rs`,
  `crates/relay/src/{main,server,http_proxy}.rs`, `crates/cli/src/{main,auth,client}.rs`.
- `odd/plans/connection-methods.md` (the constraints this plan keeps).
- `knowledge/architecture/{overview,http-surfaces,auth,process-model}.md`; `README.md`
  (Tailcat tunnel, Serving the client over HTTPS, env-variable table).

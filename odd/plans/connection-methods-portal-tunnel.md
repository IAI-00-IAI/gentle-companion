---
type: Plan
title: Connection methods — portal-tunnel (gosuda/portal-tunnel) as a tunnel
description: What portal-tunnel is and where its TLS ends, how it fits the daemon's surfaces and origin rules, the configuration it would need, the risks, and a phased path compared with relay-tunnel and relay.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods — `portal-tunnel` (gosuda/portal-tunnel)

> **Plan only.** Read from `/media/home1/Trabajo/IAI/portal-tunnel` (README, docker-compose,
> config.toml, docs/src/routes/security-model). Same constraints as
> [`connection-methods.md`](connection-methods.md). Compared with
> [`connection-methods-relay.md`](connection-methods-relay.md), because it is the same
> category — a tunnel with a server in the middle — with one difference that matters.

## 1. What it is exactly, and where the TLS ends

**A relay tunnel service, self-hostable from the start**: `portal expose <port>` on the
machine to reach, a relay that publishes `https://<name>.<relay-domain>/` (or a random
`https://<words>.<relay-domain>/` without `--name`), Go binary, MIT, no account (a local
secp256k1 identity in `identity.json` signs a SIWE challenge). Public relays are discovered
through a registry or chosen with `--relays`; a self-hosted relay is **one container**:
`docker compose up` with `ghcr.io/gosuda/portal:2` (`docker-compose.yml`), port 443 and
optional embedded DNS on 53; TLS certificates through ACME with the usual DNS providers,
or its embedded authoritative DNS. That is materially lighter than `relay`'s
Postgres + app + relay + Caddy stack.

**Where the TLS ends — the difference with `relay`.** For the ordinary **uncached HTTPS
path**, the relay reads only the SNI from the ClientHello and forwards the **encrypted
bytes** over the reverse session; **TLS terminates inside the local tunnel process**
(`docs/security-model`: "Tenant TLS terminates on the SDK side … the relay only handles
routing metadata and ciphertext"; README "How End-to-End Encryption Works"). The relay
never holds the session keys.

What it still sees and what it could do (the doc is explicit):

- Relay visibility on the ordinary path: source IP/timing, lease identity/hostname incl.
  SNI, volume and duration — **not** HTTP headers, bodies or session keys.
- "Portal minimizes relay trust; it does not yet eliminate it": a **malicious relay holding
  the certificate signing key can still authenticate as the tenant endpoint and actively
  terminate TLS**; the optional `--ban-mitm` self-probe compares TLS keying material on
  sampled connections only.
- **Opt-in static cache is the exception**: `portal expose --serve … --cache` lets a relay
  keep the site's files and terminate browser TLS — headers and content then visible to the
  relay. We would never use `--cache` here.
- Friendly aliases (`--name myapp`) are **Keyless** routes; the canonical
  `<service>.<40-hex-address>.<relay-root>` URL is the tunnel-terminated Local TLS one.
- Raw TCP/UDP transports carry **no tenant TLS** (`portal expose … --tcp`): for us out of
  question (same as `relay tcp`).

So: `https://<name>.<relay-domain>/` pointed at the daemon's device port gives an HTTPS
hostname where **the relay does not read the device token** — unlike `relay`'s `relay http`,
where Caddy/relay terminates TLS and the operator reads every header.

## 2. How it fits our architecture

| Rule from `connection-methods.md` | How portal-tunnel respects it |
| --- | --- |
| Console loopback-only, never forwarded | `portal expose 43722` only — the device port; the admin port never leaves `127.0.0.1`. |
| Only the device port | Yes; `--tcp` is not acceptable (no tenant TLS). |
| Origin allow-list + device token on every route | Unchanged: the public URL `https://<name>.<relay-domain>` goes in `PI_COMPANION_PUBLIC_URL` (or `PI_COMPANION_ALLOWED_ORIGINS`), the device token stays checked on every route. |
| HTTPS for PWA/notifications | **Yes** — real HTTPS hostname → secure context, service worker, install, notifications, phone browser with no agent of ours (the gap relay-tunnel leaves open). |
| Pairing with QR | The QR already encodes `{PI_COMPANION_PUBLIC_URL}/pair?invite=…`. With `--name myapp` the URL is stable while the name is held (and claimed on each start); without a name it **changes on every run**, which invalidates a scanned QR — pin the name. |
| Secrets off the server | **Held on the uncached path**: the relay forwards ciphertext; the device token is inside tenant TLS. Residual: a malicious relay with the signing key can impersonate; a sampling self-probe is not a proof. |

## 3. What configuration it would need

- **`public_url`** already exists (Settings field, env override) and feeds pairing invites,
  the QR, `/api/context` and the origin allow-list — the public URL is the whole config on
  our side.
- **Extra origins**: same ask as the two previous plans — a **Settings field for extra
  origins** (today `PI_COMPANION_ALLOWED_ORIGINS` is env-only).
- **A stable name**: `--name <name>` on `portal expose 43722` — the short URL survives
  restarts while the name is free; the identity-bound URL needs the Ethereum address, too
  long for a QR a human reads. A random name per start breaks the QR.
- **If automated later (like tailcat)**: settings `portal_enabled`, `relay_url` (the relay
  to use; `--relays` + `--discovery=false` make it explicit), `portal_name`, and a child
  process like `tailcat serve` (`server/src/config.rs:58-66`, `server/src/main.rs:3676-3745`).
  Unlike `relay`, there is **no interactive login** — an identity file can be generated
  headlessly — so automation is more tractable than `relay`'s OAuth device flow. It is still
  a third-party binary; a self-hosted relay is a compose file the operator runs.
- **The relay itself** (if self-hosted): a domain + DNS + a certificate path (ACME DNS
  provider or the embedded DNS), port 443, and the operator budget the README names (egress,
  abuse complaints, IP/CA reputation, `APPROVAL_MODE=manual` for a first relay). That is real
  work, but it is one compose file instead of `relay`'s Postgres stack.

## 4. Risks

- **Relay trust is reduced, not removed**: a malicious relay holding the signing key can
  impersonate the tenant endpoint; the self-probe samples connections. Self-hosted = that
  trust is ours. A public relay from the community registry is somebody else's.
- **A public relay in the middle** sees who meets whom, when and how much — metadata, not
  content, on the uncached path.
- **Public relays are a shared resource**: rate limits, admission policy, quotas
  (`DEFAULT_IDENTITY_BPS`, `PREAUTH_*`); a relay can disappear.
- **One client binary more** (supply chain) — same objection as tailcat/relay, mitigated by
  pinning a release.
- **Random URL breaks the QR**: pin `--name`.
- **Self-hosting costs the operator's IP and domain** and its abuse exposure (their README
  says so plainly).
- **Both a self-hosted relay and a public relay at once** multiply failure modes; the
  client ladder would only know the two rungs it knows today.

## 5. Phases and order

**Minimal without code:**

```sh
# on the machine running the daemon (device surface on 127.0.0.1:43722)
portal expose 43722 --name <name> --relays https://<relay-domain> --discovery=false
# prints https://<name>.<relay-domain>/
```

then set `PI_COMPANION_PUBLIC_URL=https://<name>.<relay-domain>` (Settings → Public
address) and restart so pairing invites and the QR carry it. Self-hosting the relay first:

```sh
git clone https://github.com/gosuda/portal-tunnel && cd portal-tunnel
cp .env.example .env        # APPROVAL_MODE=manual, ADMIN_TOKEN, domain
docker compose up
```

| Phase | What | Code? |
| --- | --- | --- |
| 0 | Recipe: self-hosted relay (compose) and public relay; pin the name; the Settings field for extra origins. | docs + tiny settings field |
| 1 | Relays again as a documented advanced path with the trust notes (relay signing key, cache opt-out). | none |
| 2 | Automate behind a Settings toggle like tailcat — easier than `relay` if the name is pinned (no OAuth): child `portal expose`, settings for relay/name, URL into `public_url`. | medium |

**Order versus the others:**

- **vs `relay` (InvalidJoker/relay)**: **portal-tunnel is strictly better on the two axes
  that mattered** — a self-hosted relay is one compose file instead of four services, and
  the relay does **not** see plaintext (tenant TLS ends in the tunnel) whereas `relay`'s
  Caddy/relay terminates TLS and reads the device token. If only one of the two is adopted,
  **portal-tunnel**.
- **vs `relay-tunnel`**: they answer different gaps. `relay-tunnel` is **peer-to-peer**,
  needs a rendezvous but no edge server terminated in the data path, and is **desktop-only**
  (no phone browser). `portal-tunnel` is a server in the middle (self-hostable, ciphertext-
  only) and can give a **phone** an HTTPS URL with no client agent. Recommendation stands as
  in the other plan: **relay-tunnel first for the P2P/confidential path; portal-tunnel
  second for the mobile/PWA path**, where it replaces `relay` as the self-hostable choice.

## Sources read

- `/media/home1/Trabajo/IAI/portal-tunnel`: `README.md`, `docker-compose.yml`,
  `config.toml`, `docs/src/routes/security-model/+page.md` (Tenant TLS, Opt-in Static
  Cache, Keyless Signing, Relay Visibility).
- `odd/plans/connection-methods.md`, `connection-methods-relay.md`.
- `knowledge/architecture/{overview,http-surfaces,auth,process-model}.md`; `README.md`
  (Tailcat tunnel, Serving the client over HTTPS, env table).

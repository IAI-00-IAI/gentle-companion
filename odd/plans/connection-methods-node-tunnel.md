---
type: Plan
title: Connection methods — node-tunnel (mgrybyk/node-tunnel)
description: A self-hosted reverse TCP tunnel with one shared key and no TLS of its own; what it would take to give the companion HTTPS (a proxy in front), why that makes it a worse portal-tunnel, and the verdict.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods — `node-tunnel` (mgrybyk/node-tunnel)

> **Plan only.** Read from `/media/home1/Trabajo/IAI/node-tunnel` (README, docs/SECURITY,
> docs/DEPLOYMENT). Same constraints as [`connection-methods.md`](connection-methods.md);
> compared with [`connection-methods-portal-tunnel.md`](connection-methods-portal-tunnel.md).

## Verdict first

**As it ships, node-tunnel cannot carry the companion's device surface over HTTPS.** It is a
**raw TCP** reverse tunnel: no TLS of its own, no HTTP routing, no public hostname handed to
a browser. For the companion that leaves exactly two options, both named by its own docs:

- **`http://` on the client's local port** — no service worker, no install, no push, and the
  client must run on the machine holding the browser (not a phone browser).
- **An HTTPS proxy in front** — which moves the TLS back to somebody's edge, where the relay
  sees the plaintext (the `relay` problem, with more processes).

Both are worse than portal-tunnel, which ends TLS **inside our tunnel process** and is one
container. Detail below.

## 1. What it is exactly, and where the TLS ends

- Self-hosted **reverse TCP tunnel**, Node.js 24+ on all three hosts (relay, agent, client),
  MIT, "still a prototype" (README, SECURITY).
- **Roles.** `relay` on a public host (listens on one TCP port, sample `32121`); `agent` on
  the private host, connecting **outward** to the relay (`N_T_RELAY_HOST/PORT`) and exposing
  a route (`N_T_ROUTE_ID`, target host + `N_T_AGENT_DATA_PORTS`); `client` on the machine that
  wants the service, also connecting outward to the relay, and **binding a local port**
  (`N_T_CLIENT_PORTS=8000`) that forwards to the agent's target port. TCP only.
- **TLS: none built in.** `docs/SECURITY.md`: control messages use authenticated encryption
  with the shared key; **"Without TLS, tunnel payloads are plaintext"**; and with the
  recommended HAProxy setup **`Client ─TLS─> HAProxy ─TCP─> Relay`** and `Agent ─TLS─>
  HAProxy ─TCP─> Relay`, "**TLS ends at HAProxy. Traffic is not end-to-end encrypted between
  client and agent**". So the edge terminating TLS sees our HTTP — headers, device token,
  bodies — in clear. The relay itself is a TCP relay and carries the same plaintext bytes.
- **One shared 32-byte key for everything** (`N_T_CRYPT_KEY`): "no per-peer identity, key
  revocation, or online rotation"; route IDs identify destinations, **do not authorize**: "any
  peer with the shared key can access any configured route".
- **HAProxy is not an HTTPS reverse proxy for HTTP**: it terminates TLS on the peers' own
  protocol connections to the relay port and TCP-forwards to the relay. It does not turn the
  tunnel into a web host.

## 2. How it would fit our architecture

| Rule | node-tunnel |
| --- | --- |
| Console loopback-only, never forwarded | Possible: agent target `127.0.0.1:43722` only. Nothing in the tool stops you pointing it at 43721 — discipline, as always. |
| Only the device port | Yes, if configured to 43722. |
| Origin allow-list + device token | Would work **only for `http://<client-host>:<port>`** origins; the token still checked by us. |
| **HTTPS for PWA/notifications** | **Not provided.** The client binds a plain TCP port on some machine; a browser needs `https://` for the service worker. You would have to place Caddy/nginx in front of the client's local port — i.e. build the reverse-proxy recipe yourself, on top of node-tunnel. |
| Pairing with QR | No public URL exists to put in `public_url` unless the external proxy gives one; the QR cannot point at a localhost port on someone else's machine. |
| Secrets off the server | **No**: payloads are plaintext at the relay unless the application inside is TLS. Our device surface serves plain HTTP (TLS only with a certificate we do not have for a relay hostname) — so the token and everything else is readable by the relay/HAProxy operator. |

**The phone problem is the same as relay-tunnel's:** the client is a process on a machine, not
a browser. An Android client exists ("Dirka Mobile"), but a browser still cannot use a TCP
forward unless it is a proxy, and even a proxy app gives no HTTPS origin.

## 3. Configuration it would need

- **An HTTPS terminator we would have to add ourselves** (Caddy/nginx in front of the
  client port, or HAProxy repurposed as TLS termination of HTTP) and a hostname + certificate
  for it. At that point the setup is: VPS running relay + client + Caddy, PC running agent —
  a reverse proxy recipe with extra processes.
- A settings field for extra origins if the external proxy is not `public_url` — same ask as
  the other plans.
- If automated: three Node processes (relay, agent, client) versus portal-tunnel's one
  container; the agent would be the piece next to the daemon, something like a child process
  with `N_T_CRYPT_KEY`, `N_T_RELAY_HOST`, `N_T_ROUTE_ID`, and the target `127.0.0.1:43722`.
- Nothing in the daemon needs to change to be reachable through it — it is a TCP path.

## 4. Risks

- **The relay sees plaintext** (as in `relay`): device token, prompts, activity, files. Only
  self-hosting protects the operator from being a third party, not from being able to read.
- **One shared key** for every peer, no identity, no revocation, no rotation; any peer with
  the key reaches every route — the trust model is a shared secret, weaker than a per-device
  token or a per-session code.
- **Prototype**: its own docs call it that, with basic DoS protection only.
- **Two edges to run** (relay + HAProxy) and **three Node processes**; Node 24+ on all hosts.
- **Not Windows-friendly** as documented (GNU tools, bash, socat, openssl, age).
- **Copying the key** anywhere exposes every route at once.

## 5. Phases and order

**Minimal without code, on a desktop/laptop browser (not a phone):**

```sh
# on a public host
node relay relay.env          # N_T_RELAY_PORT=32121, same key
# on the PC with the daemon
node agent agent.env          # N_T_ROUTE_ID=companion, N_T_AGENT_DATA_HOST=127.0.0.1, N_T_AGENT_DATA_PORTS=43722
# on the browser's machine
node client client.env        # N_T_CLIENT_PORTS=8000 -> opens http://127.0.0.1:8000
```

then add `http://127.0.0.1:8000` to `PI_COMPANION_ALLOWED_ORIGINS`. Plain HTTP: no PWA, no
notifications, and a full TCP client per browser machine.

**For HTTPS/PWA:** add Caddy/nginx in front of the client's port and a hostname. Then the
recipe is "reverse proxy over a relay tunnel", and the honest comparison applies:

| | portal-tunnel | node-tunnel |
| --- | --- | --- |
| TLS ends | in our tunnel process | at an external proxy you add |
| Relay sees device token | no (ciphertext on the uncached path) | yes (plaintext) |
| Setup | one compose file | relay + agent + client + proxy, Node 24 on all |
| Identity | secp256k1 identity per tunnel | one shared 32-byte key for all |
| Browser on a phone | HTTPS URL, no agent | no |
| Maturity per its own docs | v2 with security model and cache rules | "still a prototype" |

**Order:** node-tunnel is **not adopted** for the companion device path. If a raw TCP forwarder
is wanted for other purposes (SSH, dev boxes), it is fine as a tool, not as the way in for
the daemon. Among the relay-in-the-middle family, **portal-tunnel remains the choice**, and
relay-tunnel remains first for the P2P/confidential path.

## Sources read

- `/media/home1/Trabajo/IAI/node-tunnel`: `README.md`, `docs/SECURITY.md`,
  `docs/DEPLOYMENT.md` (TLS with HAProxy), `docs/haproxy.cfg` referenced from it.
- `odd/plans/connection-methods.md`, `connection-methods-relay.md`,
  `connection-methods-portal-tunnel.md`.
- `knowledge/architecture/{overview,http-surfaces,auth}.md`; `README.md` (HTTPS section).

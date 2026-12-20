# Connection methods — an operator's guide

How to reach the companion's **device surface** from a browser, one block per method, with the
exact settings, commands and the result to expect. Every block ends with its limits and how to
undo it.

**Why these methods, and what every one of them must respect:** [connection-methods.md](connection-methods.md)
([es-ES](connection-methods_es-ES.md)). This guide is the how; that plan is the why.

**State of the code this guide describes** (main at `65f5e9f` and later):

- There are **three independent tunnel switches**: `tailcatEnabled`, `portalEnabled`,
  `sshEnabled`. **They can be enabled at the same time** — the single-choice selector
  (`tunnelMode`) is parked on branch `feat/tunnel-mode` and is **not** in this code. This
  guide documents what the code does today.
- The portal **supervision** (a relay that stops serving is detected, the dead URL stops
  being announced, the child is replaced with backoff) landed in `8e7e76f`; **the old
  unsupervised portal is gone**. This guide is for `65f5e9f` and later.

## What is being reached, and where the settings live

| Surface | Address | Note |
| --- | --- | --- |
| **Device surface** | `127.0.0.1:43722` (default; `deviceBind` or `GENTLE_COMPANION_DEVICE_ADDR`) | This is what **every** method in this guide reaches. Pairs devices, carries the API and the UI. Requires a device token on every route and an allowed `Origin`. |
| **Admin console** | `127.0.0.1:43721` | Loopback-only, **never** exposed by any method here. |
| **HTTPS device surface** (optional) | device port + 1 = `43723` (`GENTLE_COMPANION_TLS_PORT`) | Enabled by `GENTLE_COMPANION_TLS_CERT` / `GENTLE_COMPANION_TLS_KEY` (or the self-signed switch). See [daemon-tls.md](daemon-tls.md). |

Everything in this guide is configured from **Settings → Tunnel** and **Settings → Device**
(or the same names through `PUT /api/settings`). Useful reads while following a block:

```sh
curl -s http://127.0.0.1:43721/api/context | python3 -m json.tool   # version, build, remote flag
curl -s http://127.0.0.1:43721/api/settings | python3 -m json.tool  # statuses + discovered URLs
```

A settings patch is a partial JSON body; omitted fields are left alone:

```sh
curl -s -X PUT http://127.0.0.1:43721/api/settings \
  -H 'content-type: application/json' \
  -d '{"publicUrl":"http://192.168.2.11:43722"}'
```

After a **bind** change (`deviceBind`), restart the daemon: binding happens at startup and the
console logs `the device-surface bind address changed; restart the daemon`.

Field names used below, exactly as in `GET`/`PUT /api/settings`:
`publicUrl` · `deviceBind` · `allowedOrigins` · `tailcatEnabled` · `tailcatPort` ·
`tailcatAddress` · `portalEnabled` · `relayUrl` · `portalName` · `portalUrl` ·
`sshEnabled` · `sshHost` · `sshUser` · `sshPort` · `sshKeyPath` · `sshRemoteBind`.
Statuses returned by the same read: `tailcatStatus`, `portalStatus`, `sshStatus`,
`tailcatQrSvg`, `portalQrSvg`.

---

## 1 · LAN direct

**You need:** a phone/computer on the **same network** as the daemon. Nothing else.

1. Bind the device surface to a LAN address and tell the daemon the address to publish:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"deviceBind":"0.0.0.0:43722","publicUrl":"http://192.168.2.11:43722"}'
   ```
   (replace `192.168.2.11` with this machine's LAN address). Restart the daemon.
2. On the phone, open `http://192.168.2.11:43722`. The client probes `/api/context`; when it
   answers, it stays on the direct path.
3. Pair from **Settings → Devices** (or the QR — it encodes `publicUrl`).

**Expected:** `curl -s http://192.168.2.11:43722/api/context` answers `200` with JSON
(`"remote": true`); the UI loads at that address; pairing succeeds.

**Limits:** same network only. Plain HTTP: no service worker, no install, no notifications.
The device token is still required on every route.

**Undo:** clear `deviceBind` and `publicUrl` (or set the old value), restart the daemon:
```sh
curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
  -d '{"deviceBind":"","publicUrl":""}'
```

---

## 2 · Tailcat tunnel

**You need:** the `tailcat` binary (bundled on Linux and Windows; macOS: `brew install
tailcat`), found in `PATH`, the working directory or `bin/`.

1. Enable it: **Settings → Tunnel → Tailcat** (or
   `PUT /api/settings {"tailcatEnabled":true}`). `tailcatPort` left at `0` forwards to the
   device port.
2. The daemon starts `tailcat serve --json --key <data dir>/tailcat/default.private.json
   --allow <peers> <port>` and stores the address in `tailcatAddress` (`tc…`).
3. **Settings → Tunnel** shows the address with a copy button and a QR (`tailcatQrSvg`
   encodes the pairing URL with `#tunnel=<addr>&port=<port>` in the fragment — the fragment
   never reaches a server). Scan it from the phone away from the LAN.

**Expected:** `GET /api/settings` shows
`"tailcatStatus": {"enabled": true, "running": true, "address": "tc…", "port": 43722, "error": ""}`;
the phone loads and pairs.

**Limits:** experimental; plain HTTP over the tunnel (no PWA, a reload off the network fails);
no binary transfers over the tunnel; the address is a credential; the relay is a third party
(Tailscale DERP).

**Undo:** **Settings → Tunnel → Tailcat off** (`{"tailcatEnabled":false}`) — stops the child
and clears `tailcatAddress`.

---

## 3 · Private network (Tailscale / WireGuard)

**You need:** the same private network on the daemon machine and on the phone (Tailscale,
WireGuard, or any VPN with routable addresses). No tunnel, no public server.

1. Note the daemon machine's private-network address, e.g. `100.64.0.5`.
2. Publish it:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"deviceBind":"100.64.0.5:43722","publicUrl":"http://100.64.0.5:43722"}'
   ```
   Restart the daemon.
3. On the phone (on the same private network) open `http://100.64.0.5:43722` and pair.

**Expected:** `curl -s http://100.64.0.5:43722/api/context` → `200` JSON; the UI loads and
pairs.

**Limits:** only devices on that private network reach it — which is the point (nothing is
published). Still plain HTTP: for the PWA and notifications add HTTPS (see
[daemon-tls.md](daemon-tls.md), or serve it through a proxy from block 8).

**Undo:** clear `deviceBind` / `publicUrl` and restart.

---

## 4 · Portal tunnel — your own relay

**You need:** a public host (a VPS) with a domain (say `relay.example.com`) whose certificate
the relay obtains through ACME (e.g. a Cloudflare DNS token), port 443 free, and `go` to build
two binaries.

1. Build the binaries (client `portal` on the daemon machine, `portal-relay` on the VPS):
   ```sh
   git clone https://github.com/gosuda/portal-tunnel
   cd portal-tunnel
   go build -trimpath -ldflags "-s -w" -o portal-relay ./cmd/relay-server
   go build -trimpath -ldflags "-s -w" -o portal       ./cmd/portal-tunnel
   sudo install -m 0755 portal-relay /usr/local/bin/   # on the VPS
   sudo install -m 0755 portal       /usr/local/bin/   # on the daemon machine
   ```
2. VPS environment, `/etc/portal-relay.env`:
   ```dotenv
   PORTAL_URL=https://relay.example.com
   SNI_PORT=443
   IDENTITY_PATH=/var/lib/portal-relay
   APPROVAL_MODE=manual
   # ACME through your DNS provider (Cloudflare example)
   ACME_DNS_PROVIDER=cloudflare
   CLOUDFLARE_TOKEN=<token with Zone:Read and DNS:Edit>
   ```
3. VPS systemd unit, `/etc/systemd/system/portal-relay.service`:
   ```ini
   [Unit]
   Description=Portal relay
   After=network-online.target
   Wants=network-online.target

   [Service]
   ExecStart=/usr/local/bin/portal-relay
   EnvironmentFile=/etc/portal-relay.env
   StateDirectory=portal-relay
   User=portal
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```
   `systemctl enable --now portal-relay`; the DNS record for `relay.example.com` points at
   the VPS, and `journalctl -u portal-relay -n 30` shows it started. With
   `APPROVAL_MODE=manual` approve the new lease in the relay's `/admin` (using
   `ADMIN_TOKEN`), or start with `auto` for the first try.
4. On the daemon machine, **Settings → Tunnel → Portal**:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"portalEnabled":true,"relayUrl":"https://relay.example.com","portalName":"companion"}'
   ```
   (`portalName` is a single DNS label, ≤63 characters; a fixed name is what keeps the QR's
   address across restarts.)
5. The daemon runs `portal expose 127.0.0.1:43722 --relays https://relay.example.com
   --discovery=false --name companion --identity-path <data dir>/portal/identity.json
   --log-format json`. When it reports `relay_status state=ready`, the URL becomes
   `portalUrl` and **Public address** (`publicUrl`): e.g. `https://companion.relay.example.com/`.
   **Settings → Tunnel** shows the URL, its copy button and the pairing QR (`portalQrSvg`).
6. Check it and open it on the phone:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.relay.example.com/api/context   # 200
   ```

**Expected:** `GET /api/settings` shows
`"portalStatus": {"enabled": true, "running": true, "url": "https://companion.relay.example.com/", "relayUrl": "https://relay.example.com", "name": "companion", "error": ""}`,
`portalUrl` and `publicUrl` set to that URL, and a non-null `portalQrSvg`. The URL answers
`200`; the phone opens it with a real certificate (PWA, notifications).

**Where the TLS ends:** in the `portal expose` process on your machine — the relay reads only
the SNI and forwards ciphertext, so it does not see the device token. The relay's certificate
signing key stays part of the trust boundary (a hostile relay could impersonate).

**Limits:** the relay must stay reachable; `--discovery=false` is always passed, so exactly
this relay is used. A name already taken on the relay falls back to the canonical URL. If the
relay stops serving (`connecting`, `failed`, approval, deselection), the tunnel is marked
down, `portalUrl`/`publicUrl` stop advertising the dead URL, and after 60 s the child is
replaced with backoff (5 s → 60 s); `portalStatus`/`portal.update` carry the state.

**Undo:** **Settings → Tunnel → Portal off** (`{"portalEnabled":false}`): stops the child,
clears `portalUrl` and the Public address *if the portal set it*; stop the relay with
`systemctl disable --now portal-relay` if you no longer want it.

---

## 5 · Portal tunnel — a public relay (third party)

Same as block 4, with one of the relays from the project registry
(`registry.json` in the portal-tunnel repository). **Measured on 2026-12-18, one at a time,
7 s per tunnel, `curl /api/context` on the announced URL:**

| Relay | Result at creation |
| --- | --- |
| `https://gosunuts.xyz/` | 200 |
| `https://portal.thumbgo.kr/` | 200 |
| `https://portal.rabbitson87.dev/` | 200 |
| `https://portal.dawnfullstack.com/` | 200 |
| `https://portal.damn.it.com/` | 200 (a new tunnel) |
| `https://portal.dps0340.win/` | 200 |
| `https://s-h.day/` | no `ready` line |
| `https://kakashit.org` | no `ready` line |

**6 of 8 serve at creation.** And one of them (`portal.damn.it.com`) answered `200` and then
stopped answering TLS (`unexpected eof`) minutes later while the child was still alive — the
case the portal supervision was written for. **A `ready` line does not guarantee it keeps
flowing.**

1. Settings → Tunnel → Portal on, with a concrete relay URL from the table in `relayUrl`, a
   `portalName`, and no `--discovery` (the daemon always passes `--discovery=false`):
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"portalEnabled":true,"relayUrl":"https://portal.rabbitson87.dev/","portalName":"companion"}'
   ```
2. Wait for `portalStatus.running: true` and its `url`; check with curl as in block 4.

**Limits:** the relay is a **third party** — it sees who connects, when and how much
(metadata); it does not read the content (TLS ends in your `portal expose`). Acceptable as a
last resort, for disposable sessions. The list above changes: measure before relying on one.

**Undo:** as block 4.

---

## 6 · SSH — the simple mode (`ssh -L`)

**You need:** SSH access to the machine running the daemon (the same PC, or any machine with
`ssh` to it). **Nothing to configure in the daemon except one allowed origin.**

1. Forward the device port over SSH:
   ```sh
   ssh -N -L 8443:127.0.0.1:43722 user@the-companion-machine
   ```
   (use `-L` without `-N` if you also want a shell).
2. Add the origin the browser will show — the device surface refuses unknown origins:
   **Settings → Extra origins** (`allowedOrigins`), or
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"allowedOrigins":["http://127.0.0.1:8443"]}'
   ```
3. Open `http://127.0.0.1:8443` and pair. If you pair **from another device** through the same
   forward, also set `publicUrl` to `http://127.0.0.1:8443` so the QR points there.

**Expected (measured):** `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8443/api/context`
→ `200` with the origin listed; **`403`** when `http://127.0.0.1:8443` is not in
`allowedOrigins`. Once added: `200`.

**Limits:** plain HTTP — no service worker, no install, no notifications. For HTTPS, forward
to the daemon's TLS listener instead (`ssh -N -L 8443:127.0.0.1:43723 …` with
`GENTLE_COMPANION_TLS_CERT/KEY` configured and a certificate matching the name you open) and open
`https://…`; a self-signed/local certificate triggers the browser warning and does not give
the service worker without trusting it.

**Undo:** Ctrl-C the ssh session; remove the origin from `allowedOrigins`.

---

## 7 · SSH — the daemon's reverse tunnel (`ssh -R`)

**You need:** a host you own with `sshd` (a VPS) and key-based login from the daemon machine
(`BatchMode=yes` — no password prompt). **This is the outward variant; blocks 6 and 3 need no
VPS.**

1. Key and login (on the daemon machine):
   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/companion_tunnel
   ssh-copy-id -i ~/.ssh/companion_tunnel.pub deploy@vps.example.com
   ssh -i ~/.ssh/companion_tunnel -o BatchMode=yes deploy@vps.example.com true   # must exit 0
   ```
2. **TLS ends in the daemon (preferred):** give it a real certificate for the hostname that
   will point at the VPS (`GENTLE_COMPANION_TLS_CERT` / `GENTLE_COMPANION_TLS_KEY`, e.g. from a
   Let's Encrypt DNS-01 certificate) and restart the daemon. The HTTPS listener is on the
   device port + 1 (`43723`, or `GENTLE_COMPANION_TLS_PORT`); the daemon's `-R` then forwards
   there, so `sshd` only moves ciphertext.
3. On the VPS: `GatewayPorts yes` in `sshd_config`, reload sshd, and the remote port free
   (`443`).
4. **Settings → Tunnel → SSH**:
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' -d '{
     "sshEnabled": true,
     "sshHost": "vps.example.com",
     "sshUser": "deploy",
     "sshPort": 22,
     "sshKeyPath": "/home/me/.ssh/companion_tunnel",
     "sshRemoteBind": "0.0.0.0:443",
     "publicUrl": "https://companion.example.com"
   }'
   ```
   `publicUrl` is yours to set: the daemon discovers no URL here. The DNS name of
   `publicUrl` points at the VPS.
5. Check the state and the URL:
   ```sh
   curl -s http://127.0.0.1:43721/api/settings | python3 -m json.tool   # sshStatus.running: true
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.example.com/api/context   # 200
   ```

**Expected:** `"sshStatus": {"enabled": true, "running": true, "host": "vps.example.com", "error": ""}`;
the URL answers `200` with a trusted certificate; the phone opens it (PWA, notifications).

**Measured locally (no VPS):** with TLS configured on the daemon, the `-R` target is the
HTTPS listener (`43723`), and the URL to open is the **remote bind** you chose — e.g.
`ssh -R 127.0.0.1:43740:127.0.0.1:43723 …` publishes it on `localhost:43740`, and `curl -k
https://127.0.0.1:43740/api/context` answers `200` (`-k` because of the local certificate).
The internal `43723` is the target, not the address you curl.

**Limits:** without TLS configured on the daemon the `-R` forwards to the plain device port —
then put a reverse proxy with the certificate on the VPS and bind the remote side to loopback
(`sshRemoteBind: "127.0.0.1:43723"`); there TLS ends at the proxy. `BatchMode=yes` needs a
key or agent; `StrictHostKeyChecking=accept-new` pins the host key on first contact (pre-seed
with `ssh-keyscan <host> >> ~/.ssh/known_hosts`). Reconnects with backoff (5 s → 60 s); an
early exit leaves the last stderr line in `sshStatus.error` (e.g. `Permission denied
(publickey)`).

**Undo:** **Settings → Tunnel → SSH off** (`{"sshEnabled":false}`) stops the child and the
supervisor; the rest of the configuration stays.

---

## 8 · Cloudflare Tunnel / your own reverse proxy

**You need:** a hostname you control and a proxy that terminates TLS and reaches the daemon's
loopback device port — `cloudflared`, nginx, or Caddy.

1. `cloudflared` (example):
   ```sh
   cloudflared tunnel login
   cloudflared tunnel create companion
   cloudflared tunnel route dns companion companion.example.com
   ```
   Configuration (`~/.cloudflared/config.yml`):
   ```yaml
   tunnel: companion
   ingress:
     - hostname: companion.example.com
       service: http://127.0.0.1:43722
     - service: http_status:404
   ```
   `cloudflared tunnel run companion` (or install it as a service).
   With nginx/Caddy the equivalent is `proxy_pass http://127.0.0.1:43722;` behind a
   certificate for the hostname.
2. Tell the daemon its public origin — **Settings → Public address** (`publicUrl`); the
   hostname is admitted by the Origin allow-list through `publicUrl` (use `allowedOrigins` for
   extra hostnames):
   ```sh
   curl -s -X PUT http://127.0.0.1:43721/api/settings -H 'content-type: application/json' \
     -d '{"publicUrl":"https://companion.example.com"}'
   ```
3. Verify:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://companion.example.com/api/context   # 200
   ```

**Expected:** the URL answers `200`; the browser loads the UI over HTTPS (PWA, notifications)
and pairs with the QR built from `publicUrl`.

**Limits:** **your proxy terminates TLS** — its operator (you, on your VPS; or Cloudflare)
sees the requests in clear, including the device token. That is the difference from blocks 4
and 7, where TLS ends in our process. The daemon must be reachable on `127.0.0.1:43722` from
the proxy (same machine, or the port forwarded there, block 6/7).

**Undo:** stop the proxy/tunnel; clear `publicUrl` (and the hostname from `allowedOrigins` if
you added it there).

---

## Measured examples (the real runs behind this guide)

- **Portal, public relay (0.9.15, 2026-12-18):** relay `portal.damn.it.com`, name
  `gentletestpc` → `portalUrl https://gentletestpc.portal.damn.it.com:443`; `curl` → `200
  text/html`; `/api/context` → `200`. Minutes later the same URL gave `TLS unexpected eof`
  while the `portal expose` child was still alive (before the supervision existed); toggling
  the portal off and on gave a new URL on `portal.rabbitson87.dev` → `200` again. The sweep
  table of block 5 is the same run.
- **`ssh -L` (block 6):** the device surface answered `200` through the forward with
  `http://127.0.0.1:8443` in `allowedOrigins`, and `403` without it; adding the origin made
  it `200`.
- **`ssh -R` with TLS in the daemon (block 7):** the `-R` targeted the HTTPS listener
  (`43723`) through the remote bind `127.0.0.1:43740`; `curl -k
  https://127.0.0.1:43740/api/context` → `200`.

Nothing else in this guide is claimed as measured: the blocks describe the shipped
behaviour, and where a step depends on your infrastructure (DNS, certificates, an SSH key)
the step says so.

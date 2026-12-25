---
type: Subsystem
title: Client UI
description: Routes, the LiveConnection state machine, the direct-first transport policy, and the data path from daemon to screen.
tags: [subsystem, ui, svelte, connection]
status: stable
generated: { by: agent:gentle-shell/4.8.0-main.95179bd6db8e, at: 2026-11-17T11:23:06Z }
sources:
  - id: connection-ts
    resource: ui/src/lib/connection.ts
    title: LiveConnection state machine
  - id: companion-ts
    resource: ui/src/lib/companion.svelte.ts
    title: Companion singleton, direct-first policy
  - id: layout
    resource: ui/src/routes/+layout.svelte
    title: Shell, guards, boot
---

# Client UI

A SvelteKit SPA with `ssr=false`, `prerender=false`, `trailingSlash='never'`, built to
`server/web-dist` with a `200.html` fallback (`ui/src/routes/+layout.ts:1–3`). No server
rendering anywhere: the client is a static bundle that talks to an API.

## Routes

| Route | Shows |
| --- | --- |
| `/` | Overview: stats, running sessions, recent automations (polled every 30 s) |
| `/sessions` | Filterable session list |
| `/sessions/[id]` | The main screen: activity feed, asks, composer, files, diffs |
| `/automations`, `/automations/[id]`, `/automations/[id]/runs/[runId]` | Editor, history, live run (polled every 3 s while running) |
| `/devices` | Pairing QR and code, disconnect, revoke |
| `/pair` | QR scan (jsQR) or manual code |
| `/settings` | Settings, device permissions, tunnel configuration |
| `/help`, `/privacy`, `/terms` | Static copy |
| `+error.svelte` | `pageError()` mapping |

## The shell

`+layout.svelte` decides three things before any page renders:

- **`bare` mode** (`:37`): `companion.remote && !companion.paired` renders only
  `ConnectionNotice` and the page — no sidebar, no tabbar. An unpaired device has nothing
  to navigate to, so showing navigation would be a lie.
- **Guards** (`:128–132`): bare redirects to `/pair` (allowing `/privacy` and `/terms`); a
  remote device on `/devices` is sent home, because a phone cannot manage devices.
- **Banners**: insecure context (`:285`), disconnected (`:292`), notifications (`:300`),
  new build available (`:308`).

`onMount` (`:154–183`) runs the boot sequence: theme, device permissions, connectivity
watch, tunnel pairing fragment consumption, `companion.boot()`, service worker
registration gated on `window.isSecureContext`.

## Section headers, logos and mobile

- The six chosen section logos (Sessions, Devices, Automations, Rooms, Federation, Settings) are
  inline SVG (`ui/src/lib/SectionArt.svelte`, names in `section-art.ts`) rendered by
  `PageHero.svelte` with theme tokens; Automations shows it in all three of its routes and
  Overview's panel; `automation-clay.svg` is retired.
- Primary-button hover and the prompt textarea border follow the theme (`--accent-hover`
  derived from the accent when the catalogue lacks it; a neutral `color-mix` border).
- Mobile: the settings button toggles back to the previous route, the Sessions search does not
  overlap the magnifier, the Rooms header wraps into two lines with its four actions in one
  row, Automations grows with the page, Federation keeps its copy in its row with icon-only
  actions, the bottom tab bar is icon-only, and the connection indicator is the dot alone in
  the top bar (text kept for screen readers).

## LiveConnection

`ui/src/lib/connection.ts:26`. States: `connecting | online | offline | disconnected |
revoked` (`:2`).

```mermaid
stateDiagram-v2
  [*] --> connecting: connect()
  connecting --> online: onopen
  connecting --> offline: create() throws
  online --> offline: socket closed (other)
  online --> disconnected: close 4001
  online --> revoked: close 4003
  offline --> connecting: backoff retry
  disconnected --> connecting: user retry only
  revoked --> [*]
```

| Behaviour | Where | Detail |
| --- | --- | --- |
| Handshake watchdog | `:130` | 15 s to open |
| Liveness watchdog | `:139–143` | 45 s of silence fails the socket |
| Backoff | `:177–182` | 1000 ms doubling, capped at 15 s |
| 4001 | `:145–158` | Paused, `disconnected`, **no auto-retry** |
| 4003 | `:145–158` | `revoke()` + `hooks.revoked()` |
| `retire()` | `:110–115` | Nulls the socket before closing so late callbacks cannot touch a new one |

The identity check (`this.socket !== socket`) appears throughout. Without it, a late
`onclose` from a socket that was already replaced would tear down the live one — the classic
reconnect bug.

`resume()` (`:76`) handles a phone waking with a socket that looks OPEN but is dead;
`reconnect()` (`:68`) is the only path that clears `paused`.

## Direct-first transport

This is the central decision of the client. `companion.svelte.ts:152–188`.

```mermaid
graph TD
  A["boot()"] --> B{"tunnel configured<br/>and directUsable is null?"}
  B -->|no| F["effectiveTransport()"]
  B -->|yes| C["probeDirect()<br/>3 s fetch /api/context"]
  C -->|ok| D["directUsable = true<br/>+ warmRuntimeCache()"]
  C -->|fail| E["directUsable = false"]
  D --> F
  E --> F
  F --> G{"directUsable === true?"}
  G -->|yes| H["same-origin fetch/WS<br/>no tunnel"]
  G -->|no| I["tunnel transport"]
```

| Situation | Transport | Reason |
| --- | --- | --- |
| No tunnel configured | Plain fetch | Nothing to fall back to |
| First boot (`null`) | Tunnel | The only known-good path before probing |
| Probe passed | Direct LAN | Cheaper, lower latency, no relay |
| Probe failed | Tunnel | The LAN is not reachable |

The probe is cached until a request actually fails. `unavailable()` (`:229–238`) resets it,
and so does a successful tunnel boot after a failed probe (`:186–188`) — so the next boot
re-probes instead of being stuck on the tunnel forever.

`warmRuntimeCache()` on a successful LAN probe is the subtle one: the WASM runtime is
fetched while the LAN is up, so when the phone leaves the network the tunnel can still
boot. Without it, the first off-LAN load would need the runtime it can no longer fetch.

## Data path

| What | Path |
| --- | --- |
| Session list | `refreshSessions()` → `workspaceRequest('/api/sessions')` → `sortSessions`; live via `session.register`/`session.update`/`session.removed`/`resync` |
| Activity | `loadActivity(id)` → `GET …/activity` → `replayActivity`; live `bridge.event` → `handleBridge` → seq-dedupe → `reduceBridgeMessage`, capped at 300 entries |
| Ask | Snapshot `asks` → `AskSheet` → `companion.answer`/`dismissAsk` → `live.send` → optimistic removal |
| Prompt/steer | Composer → `companion.prompt` → `send {type:'prompt'|'steer'}` |
| Upload | `companion.upload` → `POST …/files` (FormData, 60 s) — **fails over the tunnel** |

The upload limitation is structural: the tunnel transport refuses `FormData` and `Blob`
bodies (`tailcat-transport.ts:74–76`), so uploads work only on the LAN. Documented debt,
not a bug.

## PWA

The manifest is `standalone`, theme `#060407`, six icons including a maskable one. The
service worker (`ui/static/service-worker.js`) precaches only the shell, manifest and
icons; everything under `/api/` and `/ws/`, all non-GET, and all cross-origin requests are
**online-only**. Navigations are network-first with a cache fallback on ≥500 or fetch
failure — which is what stops a gateway error page from replacing the app.

Hashed assets get special treatment. `/_app/immutable/*` is **network-first** with the cache
as the offline fallback (`service-worker.js:41`), not cache-first: hashed names are unique
per build, so a cached copy is either current or stale forever. Cache-first pinned the app
to whatever build was cached first — the freshly revalidated shell loaded, then every asset
404'd because the daemon no longer served those hashed names. Incognito worked because it
has no service worker, which is the signature of exactly this bug. The worker version
(`pi-companion-shell-v7`, line 4) and network-first are what fix it. See
[Assets](../subsystems/assets.md).

Registration is gated on `window.isSecureContext`, which is exactly why the
[TLS surface](../subsystems/tls.md) exists.

## i18n

One message catalog, locales `en` and `es` (`ui/src/lib/i18n.svelte.ts:9–1784`). The
interpolator accepts **both** `{{count}}` and `{count}` (`:1819–1833`) because the catalog
uses both styles — 30 entries used single braces, and a single-style interpolator would
leak them verbatim.

Language comes from localStorage `gentle-companion:lang`, defaulting to `en`. There is no
`navigator.language` detection: the stored value is the only input.

## Related

- [Tunnel fallback](../flows/tunnel-fallback.md) — the policy as a sequence
- [Tunnel shims](../subsystems/tunnel-shims.md) — what the tunnel transport calls
- [Protocol](../subsystems/protocol.md) — the messages this consumes
- [Rooms](rooms.md) — the /rooms page and its daemon endpoints

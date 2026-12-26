# Changelog

All notable changes to Gentle Companion are documented in this file. One entry per released version, newest first; dates come from the release tag when one exists. The README's [Changes](README.md#changes) section summarises the newest line and keeps the short notes for older releases; this file holds the full history.

## [0.9.25] - 2026-12-26

**preferred route in the client and the host daemon as a federated room gateway**. The connection-light popover (About) gains a **Preferred route** block: **Automatic** by default plus one option per active route with its detail (URL or addr:port), **in use** and **no response** chips, an amber notice when it falls back to another route, and an allowed-origin hint when an origin is refused. The preference is per device in `localStorage` (`gentle-companion-preferred-route`), ordered Direct → TLS → Tailcat → Portal → SSH, and `auto` keeps direct-first; probes wait 3 s on direct and 30 s on a tunnel. The daemon exposes `routes` in `GET /api/context` (local always; remote only with Bearer, `[]` without a token), `sshStatus.url`/`portalStatus.url` on the remote surface only with Bearer, `GET /api/health` (`ok`/`version`/`build`) on both surfaces, exact-allowlist CORS for the device surface with an `OPTIONS` preflight (204; 403 without CORS headers for a foreign origin), and the shell's CSP allows routes on another origin (`connect-src 'self' https: http: https://tailcat.dev https://*.ipn.dev ws: wss:`). The TLS option shows a note when the browser must trust a self-signed certificate, with a **Download certificate** link to `<origin>/cert.pem`. **F5 — host daemon gateway without a Pi session**: Settings → Rooms gains a **Gateway** block with mode `auto|pi|daemon` (default `auto`: a live Pi gateway wins when one announces the room, otherwise the daemon; the operator can pin either), the gateway operator (`intercomGatewayOperator`, default `companion`), the gateway session (`intercomGatewaySession`, default `companion-gateway`, distinct from the federated session), the allowed peers (`intercomGatewayPeers`, unique fp8) and a status light (`gatewayActive`, `gatewayError`, `gatewayAppliedBy`: applying / paused by a Pi gateway / error verbatim). The daemon acts as gateway (virtual session, inbox, a worker applying envelopes with `onBehalfOf` through `gentle-intercom room gateway-apply`, replication to `@fed:` participants and a queue for undelivered replies); a live Pi gateway keeps working as before, and in `auto` the daemon yields when a connected Pi admin is there. The vendored binaries are documented and checkable (`vendor-manifest.sha256`, the two vendor READMEs, `npm run check:vendors`). Internal: the daemon handles SIGTERM/SIGINT (orderly shutdown; tailcat/portal/ssh/voice children stop with it, so no orphan tailcat is left after `systemctl stop`), `knowledge:check` is at 0, and the Rust suite is stabilised (environment lock between tests).

## [0.9.24] - 2026-12-25

**section logos, outgoing room links and room attachments**. The six chosen logos (Sessions, Devices, Automations, Rooms, Federation, Settings) are inline SVG in the section headers with theme tokens — Automations in all three of its places and Overview's panel too; `automation-clay.svg` is retired. Federation's header aligns like the others; the Sessions summary counts federated sessions too ("Showing N of M local and X of Y federated sessions"); primary-button hover and the prompt textarea border follow the theme (`--accent-hover` derived from the accent when the catalogue lacks it, a neutral `color-mix` border instead of the fixed rose). The Rooms **Links** dialog separates **Incoming** and **Outgoing** (outgoing with **Unlink** that unlinks on the destination room); the composer puts type/reply-to/topic/supersedes/base on the Send line, with the voice microphone and an **attach** button (local rooms only) — text attachments, at most 5, 64 KiB each and 200 KiB total, sha256, shown as chips and a collapsible card in the entry; federated rooms refuse attachments (400) and errors come verbatim, with the caps validated in the UI and the daemon. The room feed scrolls inside the panel with the composer pinned at the bottom, a floating **Jump to latest** over the feed, a one-row panel header (Rooms + room + members + actions) and rounded bottom edges; Rooms and Automations panels fill the space the page has. Mobile: the settings button toggles back to the previous route, Sessions search no longer overlaps the magnifier, the Rooms header wraps into two lines with its four actions in one row, Automations grows with the page, Federation keeps its copy in its row and icon-only actions, the bottom tab bar is icon-only, and the connection indicator is the dot alone in the top bar (text kept for screen readers).

## [0.9.23] - 2026-12-24

**federated rooms and gateway settings**. Settings → Rooms adds `intercomFederatedSession` (default `companion`, 1-64 of letters, digits, `-` or `_`, no collision with a live Pi session) and `intercomGateways` (`<gatewaySessionId>@fed:<fp8>`, lowercased, no duplicates). The Rooms page lists federated rooms grouped by gateway (`GET /api/rooms?include=federated`, chip **federated**), keeps an offline gateway's error verbatim without hiding local rooms, and remembers per operator the rooms seen through it, listed under the error with an **offline** chip even when the gateway answers `ok: false, rooms: []`. An open federated room keeps its `host` (title chip, every call), a cached answer becomes **Offline copy (cache)**, the composer posts toward the host (author `<operator>@fed:<fp8>`), the federated ACL and links are editable by the federated operator, a `queued` 202 shows **Queued for `<host>`…** without entering the log, and **Queue** / **Resend now** drive the outbox (`flush` → `{sent, kept, refused}`; offline entries stay `kept` and become `sent` when the gateway returns). Errors: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504. F1-F4 need a live Pi gateway session that is a room admin on the host; the Companion daemon needs no Pi on its machine (a gateway daemon without Pi, F5, is not available). When the intercom broker socket is missing the daemon starts the broker with `gentle-intercom ensure-broker` (`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`); `intercom.available` is true whenever the CLI resolves, a node with no Pi sessions shows an empty list instead of 503, and the absence message now reads "The gentle-intercom CLI was not found on this computer…". The connection light (sidebar, topbar, About) and the peer lights use fixed traffic-light colours (`#22c55e`, `#eab308`, `#ef4444`, `#94a3b8`) and no longer follow the theme palette.

## [0.9.22] - 2026-12-24

**rooms**. The console gains a **Rooms** page (`/rooms`, in the navigation on console and paired devices, not admin-only): the rooms list collapses from the title with an unread badge, and each room is one panel with a three-area header and a log of cards by entry type — message, proposal, decision — with topic, reply-to, base, supersedes (struck through), `vía #room`, load older / jump to recent, and a toast when a decision is recorded. The composer picks type, topic, reply-to, supersedes and base; **New room** creates it on first join (operator as admin) and **Participants** manages the ACL (`read | comment | propose | decide | admin`; only admins change it, the last admin is protected by `room_last_admin`). The operator is configurable in **Settings → Rooms** (`intercomOperators` / `intercomOperator`, default `companion`). The daemon drives gentle-intercom through `gentle-intercom room … --name <operator> --json` (contract in gentle-intercom's `docs/rooms-cli-contract.md`) and exposes `/api/rooms*`; access is the per-room ACL per operator, with `rooms.update` over the WebSocket plus an 8-second poller. Entries are signed `operator · console` or `operator · vía <device>` (`RoomEntry.via`; device requests pass `--via-device`, the body cannot fake `via`). The composer offers **voice input** when the Parakeet/sherpa-onnx model is installed: browser WebAudio recording (up to 60 s, Esc cancels) uploaded as 16 kHz PCM to `POST /api/voice/transcribe`, the transcript inserted in the draft without sending, and a persistent helper keeps the model loaded (~7 s first, ~2 s then vs ~19 s before). Federated rooms are not listed yet. Local room links (admin-only, including listing) and the voice helper idle shutdown (`voiceHelperIdleSeconds`, off by default) complete the batch.

## [0.9.21] - 2026-12-23

**handoff to a TUI**. A managed session can hand itself back to a real terminal: `POST /api/sessions/{id}/handoff` (local console only; a paired device gets 403) stops the RPC process cleanly, releases `session.managed` and its lock, and returns `{sessionId, outcome: "handed_off", command: "gentle-shell --session <path>", cwd, name?}` (refusals `409 not_managed`, `409 process_alive`, `404 not_found`, `404 no_session_file`, `502 terminate_failed`, `400 bad_request`). The session-detail menu offers **Open in TUI** when the session is managed and the console is local: it confirms, shows the command and cwd with a copy button, and once that TUI closes the session is `ended` and can be resumed again. Device capabilities are now live: a device reads its `sessionsCreate` and `allowHeadlessSessions` from `/api/context` at boot and the daemon sends it a targeted `resync` when they change, so **Reactivate / Terminate / New session** enable or disable without reload; the reason a device cannot open or resume sessions is a full-width notice under the Sessions header.

## [0.9.20] - 2026-12-22

**session lifecycle**. Sessions report one of six statuses — `active`, `idle`, `sharing_off`, `reconnecting`, `disconnected_live`, `ended` — and only `ended` blocks or archives; a lost WebSocket for more than 30 seconds while Pi is alive is `disconnected_live`, not a finished session. A dormant `sharing_off` session can be **reactivated** from the console (`POST /api/sessions/{id}/reactivate`: RPC headless session with `GENTLE_COMPANION_SHARE=1`, pid guard + lockfile, `maxManagedSessions`), a managed one **terminated** (`POST /api/sessions/{id}/terminate`), and managed sessions resume after a daemon restart (`session.managed` in the snapshot; `allowHeadlessSessions` default off, `dialogTimeoutSeconds` default 600, 0 disables). A client can create a **new session** with `POST /api/sessions {cwd, name?, model?, prompt?}` behind `sessionRoots` (empty = disabled), `maxManagedSessions` (4) and the per-device `sessionsCreate` capability. **Per-session device access** (`GET/PUT /api/sessions/{id}/devices`: `all` or selected devices; empty = console only) covers device routes, WebSockets and bridge tokens (404 if denied; `session.removed` on revoke; resync when granted). The **design canvas** renders embedded in the bridge preview instead of another tab (no `frame-ancestors` in the bridge CSP, the sandbox stays; the shim survives `replaceState`), extension command notices reach the feed as a **Command** entry (`command.notice`), the daemon and bridge negotiate a `settings` feature so old bridges keep working and an unknown message never breaks the socket, `/reload` no longer marks a session `ended`, the Spanish UI is neutral (`tú`, no voseo), and `npm run check:readme` compares the READMEs' version claims with `package.json` before tagging.

## [0.9.19] - 2026-12-21

the companion home is now `gentle-companion` (it moved from `pi-companion` on first start, announced), and the environment variables are renamed to `GENTLE_COMPANION_*` — the old `PI_COMPANION_*` name is still read with a warning. The systemd unit, macOS LaunchAgent and Windows task carry the new name too. The per-user background service is an explicit choice (`GENTLE_COMPANION_SERVICE=1`), removed with `/companion uninstall [--purge]`; quota requests are off unless `GENTLE_COMPANION_QUOTAS=1`; an automation that runs commands requires the confirmation token (`GENTLE_COMPANION_AUTOMATION_TOKEN`, sent as `X-Companion-Automation-Token`). The Linux ARM64 daemon is built and released as well — five targets — and the extension resolves its asset name. Settings → Tunnel gains two more ways out: the **portal tunnel** (own relay, TLS ending on our side) and the **inverse SSH tunnel** (`ssh -R`), with the operator guide in `docs/connection-methods-guide.md` and the plan behind it in `docs/connection-methods.md`. CI runs on every push and pull request. Also: the question sheet floats and speaks Spanish, the model chip opens a searchable picker, the palette can be customised, and the TLS listener retries and says why it is not running.

## [0.9.13] - 2026-12-17

the 0.9 line since 0.9.0. A running turn can be stopped with Esc or from the control beside the trio — a peer shared at `write` can stop it too, and the log names who did. **Background work** reads Gentle Shell's desktop snapshot and keeps stopped items in tabs. The **federated** session row shows the peer's traffic light and when another machine waits on your answer, the federated feed pages back, and replies carry the sender's session as a return address. The remote console can type the **authorization code** the server asks for, and only a refused credential unpairs a device. **Density** is a compact mode for the whole console. Lost Pi sockets enter a reconnect grace window instead of stopping, the daemon prefers the release binary over a debug build, a federated prompt is capped at 32 KiB and its field is named when refused, and the pending-ask list marks a stale list as stale. The crate also builds on Windows.

## [0.9.6] - 2026-12-17

the session header, beside the title, lets you pick a live session's **model**, its **thinking effort** and its **permission mode** — normal, auto, YOLO or super-YOLO.

## [0.9.0] - 2026-12-13

**federation between Companion servers.** Two daemons pair with an invitation, and each side decides what the other may do — per peer, and per session. A session shared at `write` appears and is operated like one of your own; at `read` it is visible and nothing else. See [Federation](#federation).

## [0.8.0] - 2026-11-28

a collapsible sidebar toggled by the title, a plum/rose palette with an opaque icon set, bridge previews opened in one click in the browser, and a message held while the agent answers — recalled with Alt+Left.

## [0.7.0] - 2026-11-23

optional HTTPS, so the client can be installed as an app, and a public static host to serve it. A complete i18n surface, and the accounting dashboard.

## [0.6.1] - 2026-11-18

Aligned the documentation bundle with what the code does at release 0.6.1, after two change rounds the documentation did not follow: the [TLS](knowledge/subsystems/tls.md) page was rewritten (certificate-name enumeration for the leaf-CA fix, the Windows address probe, the wildcard rule, the `/cert.pem` surface on both routers), [Tailcat](knowledge/subsystems/tailcat.md) gained its persistent identity (`--key` bound to `<data dir>/tailcat/default.private.json`, generated with `tailcat genkey` on first use), [State](knowledge/architecture/state.md) records `tlsSelfSigned` and `pairingHttps` as persisted settings, [Pairing](knowledge/flows/pairing.md) documents QR targeting HTTPS, [Assets](knowledge/subsystems/assets.md) and [UI](knowledge/subsystems/ui.md) document hashed assets served network-first (cache v7), [Automation](knowledge/subsystems/automation.md) documents the `gentle-shell` action type, and [Deployment](README.md) the static-host route (`tools/publish-client.mjs`, `.nojekyll`, `BASE_PATH`, `GENTLE_COMPANION_ALLOWED_ORIGINS`). Recorded, not solved: a revoked device does not re-render its page without a reload.

## [0.6.0] - 2026-11-17

the **tailcat client** is now first-class — the daemon serves the full Companion UI itself, a phone pairs by QR (or a copyable link) and the client prefers the direct LAN path, falling back to the tailcat tunnel (tailcat's WASM client) when the daemon is not reachable that way. The daemon also serves its device surface on a loopback mirror while the tunnel is enabled, because `tailcat serve` always forwards to loopback. The static page in [`bridge/`](bridge/README.md) remains as a manual test harness. See [bridge/README.md](bridge/README.md).

## [0.4.3] - 2026-11-13

the companion became a bridge to the computer running Gentle Shell. Links and inline `code` the agent writes can open **localhost servers** (`http://localhost:3000`) in a sandboxed frame relayed by the daemon, and **files** the agent mentions (paths, `file://` links) can be fetched, previewed or downloaded on the device. Every open or fetch asks first; files are limited to the session's working directory and its Companion temp folders; files that look like credentials are skipped (best effort). Turn the whole bridge off in **Settings → Bridge**. See [Companion bridge](#companion-bridge).

## [0.3.16] - 2026-11-12

Gentle Shell 1.4.0 compatibility hardening keeps sessions active through startup and automatic retries, safely queues remote prompts during busy runs, and prevents cancelled or truncated automation responses from being reported as successful. Regression coverage now includes overlapping relayed dialogs. Development checks use Gentle Shell 1.4.0. Revamped automation details distinguish manual runs from active/paused schedules and explain failure handling. Agent links and shared reports offer opt-in sandboxed previews without a host-browser controller or URL proxy.

## [0.3.13] - 2026-10-14

Changes is scoped to session-recorded edits and applied Pi Jar subagent files, with compact mobile review controls. The session menu contains background work with elapsed timers and a scrollable Tasks popup for Pi Jar and compatible extensions. Claymorphism error pages provide safe recovery actions and explain failed page downloads.

## [0.3.12] - 2026-10-14

Browse Changes one file at a time with a file picker and previous/next controls; the complete file inventory remains visible even when previews are limited. Automations support IANA timezone selection, daylight-saving changes, and the next scheduled run. Pair devices from the terminal with `npm run --silent pair`. Settings accumulates weekly observed tokens and estimated cost across retained sessions while keeping account-limit snapshots separate.

## [0.3.11] - 2026-10-11

Changes includes worktree selection, branch and file counts, and new-file previews. Provider usage snapshots survive closed and archived sessions and daemon restarts, with accurate quota labels. Clay background-work badges open shell/subagent lists, and automation phases open scrollable flowcharts with failure and retry paths.

## [0.3.10] - 2026-10-11

Shell output uses one collapsed full-output section without a duplicate preview, with larger expand/collapse controls. Sessions show compact counts of reported running background shells and active subagents.

## [0.3.9] - 2026-10-11

Model-written session titles are saved in the session file (keyed by a hash of the prompt, not the prompt itself), so resuming or reloading a session shows the same title without asking the model again.

## [0.3.8] - 2026-10-11

The session feed is easier to scan: shell calls show a one-line, human summary ("Check git status, Run tests +1 more") instead of the raw script, while output stays intact. Agent thinking renders as Markdown with a live animated state and "Thought for Ns" once done. Unnamed sessions get a short title that summarises the first prompt, inferred by the session's own model while shared, with an instant local fallback.

## [0.3.2] - 2026-10-09

responsive automation and run-history tables, rounded status chips, matching clay-icon headers, and a single-column automation workspace with full-width mobile controls. **Edit automation** scrolls to and focuses the inline editor. Pull to refresh Overview, Sessions, Automations, or Settings—with a gesture; unsaved settings stay intact. Camera-policy guidance now explains HTTPS proxy configuration. Existing rich results, staged job editing, optional retries, and answers-only automation sessions are retained. See [automations](docs/automations.md) / [es-ES](docs/automations_es-ES.md).

## Documentation history

The knowledge bundle (`knowledge/`) keeps a record of documentation rounds that is not tied to a
single release.

### 2026-11-18 — 0.6.1 alignment: TLS, persistent tunnel, revoked pairing, hashed assets

Aligned the bundle with what the code does at release 0.6.1 (`package.json`, `server/Cargo.toml`),
after two change rounds the documentation did not follow. Every claim verified against the source
at HEAD (commit `082a54f`), with counts from the suites: cargo test 171 passing,
`npm run test:extension` 428 passing, `npm run ui:check` clean.

- **New: [TLS](knowledge/subsystems/tls.md) rewritten.** The certificate-name enumeration that the
  leaf-CA fix implies (CA:TRUE + keyCertSign for Firefox on Android, which rejects a leaf installed
  as a CA and fails every same-origin fetch — needs *Use Android CA store*), the Windows address
  probe (std::net UDP connect, no getifaddrs), the wildcard rule, and the `/cert.pem` surface on
  both routers.
- **New: [Tailcat](knowledge/subsystems/tailcat.md) persistent identity.** `serve_args` binds
  `--key` to `<data dir>/tailcat/default.private.json`, generated with `tailcat genkey` on first
  use because tailcat refuses to create it. Without it the tunnel address is ephemeral and a paired
  phone dials an address that no longer exists.
- **Updated: [State](knowledge/architecture/state.md).** `tlsSelfSigned` and `pairingHttps` are now
  persisted settings, same pattern as `deviceBind`: the supervisor rewrites `daemon.json` from Pi's
  own environment, erasing any `GENTLE_COMPANION_*` set only there (the HTTPS port went dark twice
  this way).
- **Updated: [Pairing](knowledge/flows/pairing.md).** The QR can target HTTPS when `pairingHttps`
  and the TLS port are both up (`pairing_base`); the HTTPS twin of an allowed origin is accepted.
- **Updated: [Assets](knowledge/subsystems/assets.md) / [UI](knowledge/subsystems/ui.md).** The
  service worker serves hashed assets network-first (cache v7, offline fallback), after cache-first
  pinned the client to a stale build whose hashed assets the daemon no longer served.
- **Updated: [Automation](knowledge/subsystems/automation.md).** The action type is `gentle-shell`
  (aliases `pi` still accepted); the spawned program is `gentle-shell` so the session is visible to
  the Companion UI.
- **Updated: [Deployment](README.md).** The static-host route — `tools/publish-client.mjs`,
  `.nojekyll`, `BASE_PATH`, and the `GENTLE_COMPANION_ALLOWED_ORIGINS` requirement.
- **Recorded, not solved:** a revoked device does not re-render its page without a reload
  (verified on a phone: inputs 0 before, 2 after); the rule in `pairing-state.ts` is right, the
  rendering is stale.

### 2026-11-17 — Bundle created

Initial architecture bundle: 21 concepts across architecture, subsystems, flows and operations,
each with a Spanish counterpart. Derived from a full read of `server/src`, `src/`, `ui/src` and
`bridge/`, verified against the test suites (cargo 154, extension 402, ui:check clean).

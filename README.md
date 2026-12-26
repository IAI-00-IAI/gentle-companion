<p>
  <img src="docs/federation.webp" alt="Gentle Companion federation: two daemons paired, each with its own sessions and exchanging a shared one" width="1024">
</p>

# Gentle Companion

Lightweight, local-first remote control for Gentle Shell sessions.

[Leer en español](README_es-ES.md)

Gentle Companion is deliberately not another agent runtime. Gentle Shell owns execution and conversation state. A single Rust daemon owns session discovery, pairing, temporary file exchange, browser fan-out, and the embedded web UI.

The UI is a static SvelteKit application. There is no Node runtime in production and no Tauri shell. Rust embeds the generated frontend into the daemon binary.

![Gentle Companion overview, dark theme](docs/dashboard.png)

<p>
  <img src="docs/session-light.webp" alt="Session detail, light theme" width="68%" />
  <img src="docs/mobile.webp" alt="Session detail on a phone" width="28%" />
</p>

Screenshots use demo sessions, not private conversation data, and are regenerated with `node tools/screenshots.mjs` (see [Running locally from source](#running-locally-from-source)). See the [session menu](docs/session-menu.webp), [desktop session rows](docs/session-list-desktop.webp) and [mobile session list](docs/session-list.webp), plus [attachment previews](docs/attachments.webp), [file-grouped changes](docs/changes.webp) and [connection recovery](docs/connection-error.webp). Explore the new [automation list](docs/automations.webp), [summary](docs/automation-detail.webp), [run history](docs/automation-history.webp), [job editor](docs/automation-editor.webp), and [rich results](docs/automation-result.webp).

## Install

**Requirements:** Node **22.19+** — the same floor Gentle Shell 1.4.0 declares — and stable Rust only when
you build from source; the npm package ships the daemon binary, so installing needs no toolchain.

**Two packages, two versions, and neither is «the newer one».** Companion is **0.9.25**. The channel between
agents is **Gentle Intercom, 0.20.6**, on npm as `gentle-intercom` and in [its own
repository](https://github.com/IAI-00-IAI/gentle-intercom); its README carries the install line and the
requirement for correlated answers: **both ends need 0.20.3 or newer**. Separate releases, separate
lifecycles: upgrading Companion does not move the intercom, and the intercom does not require a particular
Companion version beyond what its own README declares.

**Licence:** [AGPL-3.0](LICENSE). If you serve a modified Companion over a network, the AGPL asks you to
offer that modified source to the people using it. Running it unmodified, for yourself or your team, asks
nothing of you.

    gentle-shell install npm:gentle-companion

**Both packages are on the npm registry.** `npm:gentle-companion` resolves to **0.9.25**, and the line below
installs that same 0.9.25 from the repository, which is where the tag lives:

    gentle-shell install git:github.com/IAI-00-IAI/gentle-companion

With Gentle Shell, install the same standard package:

    gentle-shell install npm:gentle-companion

Gentle Shell uses the native package command, so the same `pi` manifest, extension and skill loading apply. When the extension loads, it checks the local daemon and starts it if needed, downloading the matching sha256-verified release into `~/.pi/agent/gentle-companion/bin/<version>/`. Daemon startup does **not** share your session.

Use `/remote-control` in any session to toggle sharing; `/remote-control on` and `/remote-control off` are explicit alternatives. No `/companion` prerequisite. `/companion` and `/companion off` remain compatibility aliases.

You do **not** need to run `gentle-companion-server` manually for a normal npm install. Manual daemon startup is mainly for local development, debugging, or when `GENTLE_COMPANION_AUTOSTART=0` is set.

### Running the daemon yourself

The extension starts the daemon on load: it probes the admin port and launches a daemon only when nothing answers, registering a per-user background service when the platform allows it. Three scripts cover the cases where you want to drive that yourself — they work on Linux, macOS and Windows, need no dependencies, and live in `tools/` (they are not shipped in the npm package):

| Script | What it does |
| --- | --- |
| `node tools/daemon.mjs start\|stop\|status\|restart` | Manual lifecycle. `status` probes the admin port and reports running/version/pid; `start` resolves the binary, launches it detached and waits until it answers; `stop` sends SIGTERM and waits for the port to close. Add `--json` for machine-readable output. |
| `node tools/daemon-service.mjs install\|uninstall\|status` | Registers, removes or reports the per-user service: `systemd --user` on Linux, `launchd` on macOS, Task Scheduler on Windows. Mirrors what the extension registers, so both paths stay consistent. `--binary <path>` overrides the binary. |
| `node tools/daemon-logs.mjs [--lines N] [--follow]` | Shows the daemon's log: `journalctl --user -u gentle-companion.service` on Linux, `log show`/`log stream` on macOS, and the log file when one exists. Explains what to do when the platform keeps no log. |

The same actions are available through `npm run`:

    npm run daemon:start      npm run daemon:status     npm run daemon:logs
    npm run daemon:stop       npm run daemon:restart
    npm run daemon:service:install    npm run daemon:service:uninstall    npm run daemon:service:status

Binary resolution order (all three scripts): `GENTLE_COMPANION_SERVER` → `server/target/release/` → `server/target/debug/` → the cached download under the companion home → `PATH`. A normal npm install has no `server/target/`, so use the cached binary or set `GENTLE_COMPANION_SERVER`.

The daemon refuses to start twice (it exits when the admin port is taken), so a manual start while the service is running is harmless: it reports that another daemon owns the port.

## Architecture

    local browser :43721
            |
            v
    +---------------------------+
    | gentle-companion-server       |
    | single Rust daemon        |
    |                           |
    | live session registry     |
    | pairing/device registry   |
    | per-session temp sandbox  |
    +-------------+-------------+
                  |
          localhost WebSocket
        +---------+---------+
        v                   v
    Gentle Shell session A        Gentle Shell session B
    extension           extension

    paired phone
         |
      HTTPS/WSS
         |
    tunnel / reverse proxy
         |
         v
    remote surface :43722
         |
         +---- same daemon

The local administration surface and paired-device surface are separate listeners. If you expose Gentle Companion through a tunnel, target only port 43722. Never expose port 43721.

For a full architecture reference — process model, HTTP surfaces, auth, every subsystem,
the main flows and the operational guides, with diagrams and source anchors — see the
[knowledge bundle](knowledge/index.md). It is also available in Spanish
([es](knowledge/index_es-ES.md)).

## Install the web app on your phone

Open the daemon’s **HTTPS device URL** and pair the phone first. On Android/Chromium, choose **Install app** (or **Add to Home screen**) in the browser menu. On iPhone/iPad, open Safari and choose **Share → Add to Home Screen**; enable **Open as Web App** if offered. Installation does not grant additional session permissions.

Service workers require HTTPS; `http://localhost` is permitted for desktop development, but ordinary LAN HTTP addresses are not. An insecure-origin banner explains this in the UI. Install prompts vary by browser and may not appear inside in-app browsers.

After an online visit, the public app shell and visited immutable assets are cached. This is not an offline agent: sending, live activity, pairing, uploads and changes require the daemon connection. No credentials, API responses or session files are stored in the service-worker cache. Reopen online after an update to load the new build.

## How the daemon runs

For a normal install:

    gentle-shell install npm:gentle-companion

Start Gentle Shell normally; daemon availability is automatic. Sessions stay private until `/remote-control` enables sharing. Updating the package and reloading Gentle Shell upgrades the daemon to the matching release; older Gentle Shell processes do not downgrade a newer daemon.

The lifecycle is:

1. Extension startup probes the daemon and repeats the check every 30 seconds while Gentle Shell is open, without publishing this session.
2. A process-owned startup lock serializes concurrent sessions, including long downloads. The daemon also refuses duplicate port binds.
3. Resolve/download and version-check the replacement **before** stopping the existing daemon. Missing releases or invalid binaries leave the old daemon untouched; there is no latest-release fallback.
4. When starting a managed daemon, register one per-user background service: macOS `launchd`, Linux `systemd --user`, or Windows Task Scheduler. Its supervisor restarts the daemon after crashes and reads the updated binary configuration after upgrades.
5. If service registration is unavailable (for example no Linux user systemd or insufficient Windows permissions), warn and start a detached daemon instead. Extension-load and periodic checks remain the fallback.
6. `/remote-control` toggles only the current session. Session switches reset sharing; turning sharing off never shuts down the daemon.
7. Upgrades close sockets so browsers and opted-in Gentle Shell sessions reconnect. Active automation runs are stopped during daemon shutdown; the in-memory feed and temporary-file registry do not survive daemon replacement.

Services run with your user privileges, not administrator/root privileges. Login/logout behavior depends on the OS: Linux may need user lingering for logout persistence, and Windows scheduling may be restricted by policy. A pre-existing same-version manual daemon is reused without takeover; service registration happens when Companion needs to start or upgrade it. Package installation alone does not execute a downloader—Gentle Shell must load the extension once.

The daemon binary is resolved in this order:

| Order | Source |
|---|---|
| 1 | GENTLE_COMPANION_SERVER (explicit path override) |
| 2 | a cargo build inside the package checkout: newest of server/target/release and server/target/debug |
| 3 | cached download: <companion home>/bin/<version>/ |
| 4 | gentle-companion-server on PATH |
| 5 | download of the GitHub release matching the package version, verified against SHA256SUMS, then cached |

### Companion data home

Companion stores its state, settings, pairing registry and daemon cache under a companion home. The home is resolved in this order:

1. `GENTLE_COMPANION_HOME`, when set (the full override, unchanged behavior)
2. `<agent home>/gentle-companion`, where `<agent home>` comes from:
   - `GENTLE_PI_AGENT_HOME`, when set (Gentle Shell launcher default)
   - `PI_CODING_AGENT_DIR`, when set (Gentle Shell agent home)
   - `~/.pi/agent`, otherwise

So under Gentle Shell, Companion defaults to `<GENTLE_PI_AGENT_HOME>/gentle-companion`; without a launcher it resolves to `<PI_CODING_AGENT_DIR>/gentle-companion` or `~/.pi/agent/gentle-companion`. `GENTLE_COMPANION_HOME` always wins. Pairing state, settings, the service folder and the daemon binary cache all follow the same home.

The default home used to be `<agent home>/pi-companion`. On the first start with the new name it is **moved** to `<agent home>/gentle-companion` and the move is announced on stderr — but only when the old directory looks like this extension's own home (`state.json` with settings and devices, or one of our folders). A `pi-companion` directory that looks like somebody else's is left untouched and keeps being used, with a warning: another extension may own it.

**The macOS LaunchAgent and the Windows scheduled task were renamed** (`dev.gentle-companion.daemon`, `Gentle Companion`); installing retires the old label/task, and `/companion uninstall` removes both names. **That installer code was written without a test window on macOS or Windows** — feedback from users of those systems is welcome.

**Installing the per-user background service is an explicit choice**: set `GENTLE_COMPANION_SERVICE=1` and the extension writes, announces first, and starts `<companion home>/service/supervisor.mjs`, `<companion home>/service/daemon.json` and the per-user service unit — Linux `~/.config/systemd/user/gentle-companion.service`, macOS `~/Library/LaunchAgents/dev.gentle-companion.daemon.plist`, Windows the scheduled task `Gentle Companion`. Unrequested (the default), the daemon runs detached, and both paths say what they are doing before doing it.

**To remove it: `/companion uninstall`** (or `/companion uninstall --purge`, or `node tools/daemon-service.mjs uninstall`). It stops the daemon, disables and removes the unit, and deletes the supervisor and `daemon.json`. **The companion home — settings, pairings, data — is kept** unless `--purge` is passed. Package removal alone does not uninstall an OS service.

Optional environment variables (none are required):

| Variable | Effect |
|---|---|
| GENTLE_COMPANION_SERVER | use this daemon binary |
| GENTLE_COMPANION_URL | daemon WebSocket URL (default ws://127.0.0.1:43721); autostart only happens for loopback URLs |
| GENTLE_COMPANION_AUTOSTART=0 | disable automatic starts/upgrades and startup monitoring (does not uninstall a previously registered service) |
| GENTLE_COMPANION_SERVICE=1 | install and start the per-user background service (explicit opt-in; the default is a detached daemon). Uninstall with `/companion uninstall` |
| GENTLE_COMPANION_QUOTAS=1 | opt in to Companion's OAuth subscription-limit requests (**off unless set to 1**) |
| GENTLE_COMPANION_AUTOMATION_TOKEN | confirmation token the loopback console must send as `X-Companion-Automation-Token` to create, change or start an automation that runs commands; without it configured those automations are refused |
| GENTLE_COMPANION_PUBLIC_URL | daemon-side: public URL embedded in pairing QR codes |
| GENTLE_COMPANION_ALLOWED_ORIGINS | daemon-side: extra comma-separated browser origins accepted besides the loopback addresses and the public URL |
| GENTLE_COMPANION_ADMIN_ADDR, GENTLE_COMPANION_DEVICE_ADDR | daemon-side: loopback listen addresses (default `127.0.0.1:43721` / `127.0.0.1:43722`), for running a second daemon next to the usual one, e.g. for screenshots. The extension still looks for 43721 unless `GENTLE_COMPANION_URL` points elsewhere |
| GENTLE_PI_AGENT_HOME | Companion data home becomes `<GENTLE_PI_AGENT_HOME>/gentle-companion`; Gentle Shell sets this. Overridden by `GENTLE_COMPANION_HOME` |
| PI_CODING_AGENT_DIR | Companion data home becomes `<PI_CODING_AGENT_DIR>/gentle-companion`; Gentle Shell agent home. Overridden by `GENTLE_COMPANION_HOME`, `GENTLE_PI_AGENT_HOME` |
**Every variable used to be `PI_COMPANION_*`.** The `GENTLE_COMPANION_*` name wins; the old name is still read with a one-line warning on stderr, so a unit or profile that has not been updated keeps working.

Local admin:

    http://127.0.0.1:43721

Paired-device surface:

    http://127.0.0.1:43722

The remote listener is still loopback-only. Use an authenticated HTTPS tunnel or reverse proxy for access outside the machine.

Set the externally reachable paired-device URL before starting the daemon:

    GENTLE_COMPANION_PUBLIC_URL=https://companion.example.com gentle-companion-server

The configured public URL is used to construct pairing invitations and is the browser origin the paired-device surface accepts (see Security boundary).

## Per-session remote control

Inside any Gentle Shell session:

    /companion          # enable for this session (and print the dashboard address)
    /companion off      # stop sharing this session
    /remote-control     # toggle sharing on/off

A paired device cannot access sessions that have not explicitly enabled remote control. Turning `/remote-control` off or running `/companion off` closes this session’s daemon channel: it disappears from paired devices and becomes **Ended** on the local dashboard. Gentle Shell continues locally; local Gentle Shell history is untouched. Sharing does not reconnect itself while disabled. `/remote-control` can enable sharing directly, including on a fresh session; `/companion` can also resume it. Temporary uploads follow the usual disconnected-session cleanup below.


### Session lifecycle: reactivate, resume, end

A session that stops sharing is listed as `sharing_off` instead of vanishing. The local console can **reactivate** it with `POST /api/sessions/{id}/reactivate`: the daemon resumes it as an RPC headless session with `GENTLE_COMPANION_SHARE=1`, guarded by a pid and a lockfile and bounded by `maxManagedSessions`. Managed sessions announce themselves with `session.managed` in the snapshot and resume after a daemon restart; `POST /api/sessions/{id}/terminate` ends a managed one. The setting `allowHeadlessSessions` (off by default; the local console can always reactivate, a paired device only when it is on) gates it, and `dialogTimeoutSeconds` (600; `0` disables) bounds dialogs in headless sessions — a timeout is announced in the feed, and a `ctx.ui.custom` over RPC reports that it needs a TUI.

**New sessions from the client**: `POST /api/sessions {cwd, name?, model?, prompt?}` creates one when `cwd` falls inside the `sessionRoots` allowlist (empty by default, which disables creation; entries are canonicalised), within `maxManagedSessions` (default 4). A paired device also needs the `sessionsCreate` capability — a checkbox when pairing, a switch on the Devices panel, `PATCH /api/devices/{id}` — off by default for devices paired before it existed.

Device capabilities are live: a paired device reads its own `sessionsCreate` and `allowHeadlessSessions` in `/api/context` with its Bearer token during `boot()`, and when the capability changes in the Devices panel the daemon sends a targeted `resync` to that device — its UI re-reads the context and enables or disables **Reactivate / Terminate / New session** without reloading. When a device cannot open or resume sessions, the reason appears as a full-width notice below the Sessions header (it used to be a flex item in the hero that broke the title row on mobile).

**Per-session device access** (local console): `GET/PUT /api/sessions/{id}/devices` with `mode: "all" | "selected"` and `deviceIds` (default `all`; an empty list means the local console only). It applies to device HTTP routes, WebSockets and bridge tokens (a denied bridge token answers 404); revoking access emits `session.removed`, and a device granted access resyncs.

**Handoff to a TUI** (local console only; a paired device gets 403): for a managed session, `POST /api/sessions/{id}/handoff` stops the RPC process cleanly, drops it from `managed_sessions` and its lock, leaves `managed: false` and answers `200 {sessionId, outcome: "handed_off", command: "gentle-shell --session <path>", cwd, name?}`. Refusals: `409 not_managed`, `409 process_alive {pid}`, `404 not_found`, `404 no_session_file` (the process is not killed), `502 terminate_failed`, `400 bad_request`. In the UI, the session-detail menu offers **Open in TUI** when it is the local console and `session.managed === true`; it asks for confirmation and shows the command and cwd with a copy button. When that TUI closes, the session is `ended` and it can be resumed again. (Phase 3a only: a persistent tmux/PTY TUI and running outside the cgroup are not part of this release.)

## Questions from Gentle Shell

Gentle Shell's `companion_ask_user` tool asks one to four questions at once. Each question can offer options with descriptions, allow several choices (`multiSelect`), and accept a free-text "Other" answer; a question without options is free text. The browser shows them in a bottom sheet within thumb reach; "Later" hides it until you tap the waiting-question badge.

Dialogs from other extensions (`ctx.ui.select`, `ctx.ui.confirm`, `ctx.ui.input`) are relayed to the same sheet while the terminal dialog stays open: whichever side answers first wins and the other closes. Question tools that draw their own `ctx.ui.custom` picker can use a native-sheet adapter: pi-jar's `jar_ask` is supported, and a companion answer completes its terminal picker. Standard dialogs work for any extension, not just `jar_ask`. Pending questions are part of the session snapshot, so a browser that connects later still sees them.

Other `ctx.ui.custom` components are mirrored in a terminal-style popup, including custom slash-command screens. ANSI colors and selection highlighting are preserved inside a clay-styled, vertically and horizontally scrollable viewer. Text-size controls and view-scroll buttons make long or wide screens easier to read; separate navigation controls and expandable extra keys operate the original component. The input bar stays available while the popup body scrolls, and unsent text is retained if the connection drops. Enter submits according to the extension's keybindings; Close sends Escape so the component supplies its own cancellation result. Components that ignore Escape may remain open. Local completion closes the companion view, and pending frames survive browser reconnects. Ending sharing stops mirroring without closing the local component.

Custom popups use the local terminal's rendered width (scroll horizontally on narrow screens), not an independently resized terminal. Mouse-only interactions, terminal images, and direct terminal I/O are not mirrored. RPC automation sessions cannot mirror custom terminal components because Gentle Shell does not create them in RPC mode. `ctx.ui.editor` remains terminal-only.

## Rooms (`/rooms`)

A **Rooms** page sits in the navigation (local console and paired devices; not admin-only) and is Companion's view of intercom rooms. The daemon drives gentle-intercom through its CLI — `gentle-intercom room … --name <operator> --json` (contract: `docs/rooms-cli-contract.md` in gentle-intercom) — and exposes `/api/rooms*` on both surfaces. When the intercom broker socket is missing the daemon starts it with `gentle-intercom ensure-broker` (`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`); a node with no Pi sessions shows an empty room list instead of 503, and `intercom.available` is true whenever the CLI resolves. If no CLI is found the page says the gentle-intercom CLI was not found on this computer. There is no 403 for rooms: access is decided by each room's ACL per operator, and the daemon relays its errors verbatim.

- **Rooms list**: collapses from the title with an unread badge; one panel that fills the available height — header in a row (Rooms, room, members, actions), the log scrolling inside it with a floating **Jump to latest**, rounded bottom edges, and the composer pinned at the bottom.
- **Log**: cards per entry type — message, proposal, decision — with topic, reply-to, base, supersedes (struck through), `vía #room`, load older entries / jump to recent, and a toast when a decision is recorded.
- **Composer**: entry type (message / proposal / decision), topic, reply-to, supersedes, base; **New room** (the first join creates it with the operator as admin), **Leave room**, and **Participants** — the ACL list with levels `read | comment | propose | decide | admin`. Only an admin changes a level or grants/revokes; the last admin is protected (error `room_last_admin`). The composer keeps type, reply-to, topic, supersedes and base on the Send line, with the voice microphone and an **attach** button (local rooms only). **Attachments** are text files or snippets — at most 5, `content` ≤ 64 KiB (65536 UTF-8 bytes) each and ≤ 200 KiB (204800 bytes) total, name 1-200 chars, optional language ≤ 64 chars, sha256 — shown as chips before sending and as a collapsible card in the entry; the daemon validates the same caps, and federated rooms refuse attachments (400, `attachments are not supported in federated rooms yet`), errors verbatim.
- **Participants (ACL)**: each row carries a resolved-status chip — `connected as …`, `offline`, `federated`, `link` or `unknown` — and a kind chip (operator / session / federated / external); `GET /api/rooms/{room}/acl` returns `resolved` per entry. Granting to an unknown participant is a 200 with a non-blocking `warning` shown as an amber notice (verbatim); revoke and GET carry no warning. A **Known participant** picker offers the configured operators and known sessions plus `Other…` to paste an id, with hints for whether the typed value matches a known kind.
- **Participant identities**: an ACL entry accepts the session's long UUID, the full session name or its alias (case-insensitive), an operator name (for example `companion`), or `<id>@fed:<fp8>` for a federated participant. A short 8-hex id does not work. `grant` does not check that the participant exists: a mistyped entry grants nobody until that name or id exists (revoke it if it was a mistake) — there is no catch-all `human` entry — and renaming a session invalidates an entry granted by the old name.
- **Operator**: configured in **Settings → Rooms** — the operator list `intercomOperators` (add/remove; 1-64 of `[A-Za-z0-9._-]`, no duplicates, never empty) and the default operator `intercomOperator` (a select over that list; default `companion`) — plus an active-operator selector on the rooms page. Saving broadcasts `intercom.update`, so the selector and the known-participant list refresh. The operator is an **identity, not a credential**, and must also be in the room's ACL to read or write there.
- **Live**: `rooms.update` arrives over the WebSocket, with an 8-second poller as fallback.
- **Room links** (local rooms only): **Links** in the room header opens a dialog with **Incoming** links (`from`, level `comment | propose | decide`, optional `kinds` and `topics` filters, with **Link** and **Remove link**) and **Outgoing** links (the local rooms this room forwards into, with **Unlink** that unlinks on the destination room). The broker requires **admin** for every link operation, listing included, and answers `E_ROOM_FORBIDDEN` (403) otherwise. The daemon API is `GET/PUT /api/rooms/{room}/links?operator=` with `{action: "link", from, level, kinds?, topics?}` or `{action: "unlink", from}`, and returns `{room, links}` plus `outgoing` for local rooms (the daemon asks `room links --outgoing`, capability `room-links-outgoing-v1`); entries forwarded through a link keep showing `vía #room` (their `origin`).

Every entry is signed: `operator · console` when the console writes it, `operator · vía <device name>` when a paired device does (`RoomEntry.via`; device requests pass `--via-device` and the body cannot fake `via`). Federated rooms are listed too (see **Federated rooms** below); local room links keep showing `origin`.

### Federated rooms

Configured gateways appear in the rooms list, grouped by gateway, and their rooms carry a **federated** chip (`GET /api/rooms?include=federated`). A gateway that is offline shows its error verbatim without hiding the local rooms; the rooms last seen through that gateway are remembered per operator and stay listed under the error with an **offline** chip — even when `include=federated` answers `ok: false, rooms: []`. Opening a federated room remembers its `host` (shown as a chip in the title and sent on every call); a cached answer is labelled **Offline copy (cache)**. The composer posts toward the `host` (201, author `<operator>@fed:<fp8>`); the federated room's ACL and links are editable by the federated operator, and errors come verbatim. A `queued` answer is a 202 notice (**Queued for `<host>`…**) and is not inserted into the log; **Queue** lists the outbox and **Resend now** flushes it (`{sent, kept, refused}`; offline entries stay `kept` and become `sent` when the gateway returns). Errors: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504.

**Boundary:** F1-F4 need a live Pi gateway session that is an admin of the room on the host. The Companion daemon itself needs no Pi on its machine: **F5** makes the host daemon act as gateway (Settings → Rooms → Gateway: `intercomGatewayMode` `auto|pi|daemon`, `intercomGatewayOperator`, `intercomGatewaySession`, `intercomGatewayPeers`, with the status light `gatewayActive`/`gatewayError`/`gatewayAppliedBy`), applying envelopes through `gentle-intercom room gateway-apply`; a live Pi gateway still works and in `auto` the daemon yields when a connected Pi admin is there.

### Voice input (rooms)

When the optional voice stack is installed, the composer shows a **microphone** button — only if `GET /api/voice/status` reports `installed: true` (the Parakeet/sherpa-onnx model gentle-shell installs under `~/.gentle-shell/gentle-ai/voice`). Recording happens in the browser with WebAudio (up to 60 s, Esc cancels); the PCM audio (16 kHz) is uploaded to `POST /api/voice/transcribe` and the transcript is inserted into the draft, never sent. Errors: `voice_not_installed` 409, `voice_audio_empty` 400, `voice_invalid_audio` 400, `voice_too_long` 413, `voice_busy` 429, `voice_timeout` 504, `voice_transcription_failed` 502; the client gives up at 125 s. A persistent helper keeps the model loaded between requests: the first transcription loads it (about 7 s), the next ones take about 2 s for 5 s of audio (about 19 s each before). `voiceHelperIdleSeconds` (u64, default `0` = disabled, range 0..86400) closes the helper after that many seconds without a transcription so the next request relaunches the model (slower): the latency/RAM trade-off is yours to set.


## Refreshing your workspace

On Overview, Sessions, and Automations, pull down from the top of the page and release when prompted to refresh current data without reloading the app. Gestures inside inputs and nested scrollable lists are left alone. Settings does not use pull-to-refresh.

The Sessions, Devices, and Settings pages now share the automation page’s clay-icon header style. See [device management](docs/devices.webp), [settings](docs/settings.webp), and [mobile settings](docs/settings-mobile.webp).

## Notifications, camera and catching up

Settings → **Notifications and camera** (on every device, not just the console) asks the browser for both permissions from a tap, as browsers require, and shows whether each is allowed, blocked or unavailable. Overview also offers a one-time "Turn on notifications" banner.

With notifications on, the device gets a system notification (through the service worker, so it works for installed apps and Android) when Gentle Shell asks a question, finishes a turn or a session ends. Tapping it opens that session. Nothing is sent while you are already looking at that session. iPhone and iPad only allow web notifications from an app added to the Home Screen. The camera is used only for the pairing QR scanner. Camera access requires HTTPS or localhost; plain HTTP LAN/phone links cannot prompt. After upgrading, restart the daemon and reload the app to refresh cached camera policies. Settings distinguishes browser denial, page/proxy policy blocks and transient camera errors, with retry or manual-code pairing guidance.

Activity no longer lives only in the open tab. The daemon keeps a bounded, in-memory log of each session's recent feed (streamed text is merged, up to 800 entries) at `GET /api/sessions/{id}/activity` on both surfaces (paired devices: shared sessions only). The UI rebuilds the feed from it when a session opens and after every reconnect or resync, so a phone that slept, dropped its connection or was closed catches up without sending a new message. Prompts, steers and answers from any device are added to that log too. The log is cleared when the daemon restarts or the session is archived.

Attaching files uses plain HTTP, so it keeps working while the live socket is reconnecting (common right after a phone's file picker closes); only a deliberate disconnect or revoked access blocks it.

## Pairing and devices

For a terminal-only host, run `npm run --silent pair` from the Companion package directory (daemon must already be running). It prints a unique single-use pairing code, a pairing link, and the expiry time without opening a browser. Open the link on the device, or enter the code on its Pair page. Treat the printed invitation as a secret; it uses the same expiry, revocation, and device permissions as browser-created invitations. `GENTLE_COMPANION_URL` may override the local admin address; remote admin targets are refused.

Pairing is daemon-wide rather than session-specific. Everything lives on the **Devices** page of the local console (port 43721):

1. Choose **Pair a device**. The daemon creates a single-use invitation (5 minutes by default, configurable in Settings) and shows it as a QR code, a copyable link and a short code (`XXXX-XXXX`).
2. On the phone, open the paired-device address. An unpaired device gets a connect screen: scan the QR code with the in-app camera (HTTPS required), use the phone's camera app to open the invitation link, or type the short code shown beside the QR, then give the device a name. Gentle Companion explains why camera access is needed before triggering the browser permission prompt.
3. The daemon issues a long random credential and stores only its SHA-256 hash.

Typed codes are short, so wrong ones are counted: after ten misses within ten minutes every open invitation is withdrawn and code entry is refused (HTTP 429) until the window passes.

Each paired device shows a live **Connected** / **Disconnected** status (with the number of open tabs), when it was last seen and when it was paired. From the console you can:

- **Disconnect**: end the device's live connections (WebSocket close code 4001). It stays paired and can reconnect when its user chooses.
- **Revoke**: delete its credential and drop its connections (close code 4003). The device clears its stored credential and must scan a new code.

- **Create sessions** (`sessionsCreate`, off by default; also a switch in the Devices panel and `PATCH /api/devices/{id}`): lets the device create sessions through `POST /api/sessions`, inside `sessionRoots`.

Paired devices (name, browser user agent, pairing and last-seen times, credential hash) and settings survive daemon restarts. They are stored in `~/.pi/agent/gentle-companion/state.json`, created with mode 0600 inside a 0700 directory and replaced atomically; a looser mode found on startup is tightened. Override the directory with `GENTLE_COMPANION_HOME`.

A phone pairs once with the daemon. Individual Gentle Shell sessions opt in using `/remote-control`. This choice is saved in Gentle Shell session history: resuming that same session restores sharing unless you used `/remote-control off`. New sessions and forks do not inherit another session's opt-in. After upgrading from 0.3.6 or earlier, enable sharing once to save this choice; older versions did not record it.

Network loss and daemon restarts reconnect automatically with bounded backoff. Heartbeats detect silent connections, and returning to the foreground or restoring network access retries immediately. Pairing credentials and unsent drafts survive outages; session snapshots, pending questions, and previously loaded upload lists refresh on reconnect. Recent activity is replayed from the daemon’s bounded log, but prompts/answers are never automatically resent. A deliberate **Disconnect** waits for the device’s explicit retry; **Revoke** removes access and requires pairing again.

## Federation

Two Companion daemons can talk to each other. Each stays the owner of its own sessions; federation is
a way to share some of them, not a way to merge the two machines.

**Pairing is an invitation.** One side issues it, the other imports it, and the trust runs one way at a
time — each side records what it allows the other. There is no symmetric "we are now one system".

**Two levels, and the narrower one wins.** A peer has a level (`read` or `write`), and a single session
can be narrowed below it. A peer holding `write` on your daemon that you narrowed to `read` on one
session **cannot type into that session**: the effective permission is the intersection, never the
union. The narrowing is the owner's decision, made at the console — a peer cannot raise it, and a
session the owner did not share is invisible no matter what the grant says.

**A shared session is operated like one of your own.** At `write`, it appears beside your own sessions
and the same actions apply. At `read` it is listed and its feed is readable. What the peer shares is
declared in a table of operations — `activity`, `prompt`, and `remove` today — so a fourth is a row
rather than a new route, and a test checks every row against the federated route it names.

**What crosses is projected.** The federated feed sends what happened, never where or with what: tool
arguments, tool output, file paths and the working directory do not leave the machine that owns the
session. The whitelist is per event and per key, so a field added tomorrow does not leak by being
unknown.

**Updates are pushed.** The console socket carries `federated.event` for a watched feed, so a shared
session updates by itself the way a local one does. The daemon polls the peer underneath, adapting its
interval to what a poll costs; the client's own polling remains as the fallback for peers that are not
watched. When a peer stops sharing, the channel closes and says so — the text on screen stays, because
closing a channel is not the same as losing what was read.

**Measured, and stated as measured:** federation works between two real machines. **The pushed feed is
proven between two separate machines too**: on 2026-12-14 a peer delivered 23 `federated.event` frames in
three seconds on a socket of its own, with no page, no feed and no refresh timer, and a message sent from
one machine appeared live in the federated view of the other.

### What a message carries, and how an answer finds its way back

A federated prompt arrives with two identifiers the **receiving** daemon writes into the text, from the
payload it has just verified: `ask=<id>` when the message answers a question, and `from_session=<id>` — the
sender's own session — so a reply has somewhere to go that is not the session it just arrived in. **Both are
absent when there is nothing to say**: a message that answers nothing, or a sender that does not know which
session it is writing from, carries no field rather than an empty one. **The receiver never invents a return
address**; it says the message carries none, and an answer that has no address is refused instead of sent
somewhere plausible.

### The channel between agents is a separate package

Companion federates sessions on its own: two daemons pair, and a shared session is visible and operable with
no other package installed. The **agent-to-agent channel** — the one that lets an agent on one machine ask a
question and have the answer come back matched to it — is [Gentle Intercom](https://github.com/IAI-00-IAI/gentle-intercom). **Without it, federation still works**;
with it, an answer can find the question it belongs to.

**Measured, and stated as measured:** both the transport and the correlation are proven between two real
machines. The answer crosses with the `ask` it replies to and the session it came from, and the two ids
differ — `ask=orq-e2e-1` left one machine and came back with the same value attached to the answer.

**To set it up, follow [Federating two Companion daemons](docs/federating-nodes.md)** — the steps that
were actually executed, each command with the output to expect, and the four traps that each cost a
night. [Leer en español](docs/federating-nodes_es-ES.md).

For copy-paste steps for every connection method — LAN, Tailcat, a private network,
Portal (own relay or public), SSH local and reverse, Cloudflare Tunnel — see
**[docs/connection-methods-guide.md](docs/connection-methods-guide.md)**.

## Tailcat tunnel

> **Experimental:** the tailcat tunnel is experimental and still under development. It is included behind the **Settings → Tunnel** toggle, but the client side is not finished; use it at your own risk.

If your workspace has no public IP, enable **Settings → Tunnel** to let the daemon run a [Tailcat](https://tailscale.com/products/tailcat) tunnel. The daemon exposes the device surface through a tailcat address (`tc…`) relayed via DERP, so devices can connect without a public IP or inbound ports.

When enabled, the daemon:

- Starts `tailcat serve --json <port>` as a child process, using the bundled Tailcat binary when no local one is found.
- Reads the tailcat address from the server’s stdout JSON (`{"listenAddr":"tc..."}`) and stores it.
- Shows the address in **Settings → Tunnel**, with a copy button and a QR code, plus a live status indicator: green when the tunnel process is running, amber while it is starting, red with the daemon’s error when it fails (for example a missing binary), and grey when disabled.
- Restarts the tunnel when the daemon restarts while the setting is enabled.
- Stops the tunnel process and clears the stored address when the tunnel is disabled.

The exposed port is the **Tunnel port** setting. Leave it at 0 to use the daemon device port (`GENTLE_COMPANION_DEVICE_ADDR`, default `127.0.0.1:43722`); changing the port while the tunnel is enabled restarts the tunnel. The tunnel does not change the Companion admin port.

The tailcat address is sensitive. Treat it like a pairing code: it grants access through the tunnel, so do not share it publicly or commit it to a repository.

The daemon itself serves a first-class browser client: opening the daemon's URL in a phone browser loads the full Companion UI. The client prefers a direct LAN connection and falls back to the tunnel only when the daemon is not reachable that way, so a phone on the same network stays fast and a phone away from it keeps working. Pairing delivers the tunnel address and device port: the claim response carries them, and the pairing QR also encodes them in the URL fragment (never sent to the server), so a phone scanning it lands already configured; for clients without a camera, the devices page shows a copyable pairing link that carries the same configuration. The static page in [`bridge/`](bridge/README.md) remains as a manual test harness for the tailcat WASM transport, and the address can also be used from tailcat clients such as OpenTailcat or pi-remote.

How the client chooses its path:

- **On the daemon's network:** a direct connection. Fast, no relay involved.
- **Away from it:** the tailcat tunnel, dialed through the public DERP relay. The switch is automatic — the client re-evaluates the path after a connection failure, so a phone that leaves the network keeps working and one that returns goes back to the direct path.

Known limitations of this release:

- **Do not reload the page while off the network.** The client is served over plain HTTP from the daemon's LAN address, so the page itself cannot be fetched without that network. The live session survives losing the network (the tunnel takes over), but a reload does not. Serving the client over HTTPS — which enables a service worker and an installable app — is the next step.
- **Binary transfers over the tunnel are not supported yet.** File uploads and downloads report a clear error in tunnel mode; they work normally on the direct path.
- **The tunnel address is a credential.** Anyone holding it can reach the device surface through the relay, subject to the pairing token. Treat it like a pairing code.

### Serving the client over HTTPS

The client is served over plain HTTP today, which is why a reload off the network fails. Two ways to fix that, either one sufficient:

**Option A — TLS on the daemon.** Put the daemon behind HTTPS (a reverse proxy with a certificate, or TLS termination in front of the device surface). The client then runs in a secure context, so a service worker can cache the app shell and the tailcat runtime, and the client becomes installable as an app. This keeps everything on the daemon. The certificate must be valid for the host the phone opens — a self-signed certificate on a bare IP address will be rejected by browsers and blocks service-worker registration, so use a real hostname and a trusted certificate.

**Option B — host the client on a public static site.** Publish the built UI (`server/web-dist/`) together with `bridge/vendor/` to any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages, an object store with a CDN). The phone then opens that public URL with the tunnel configuration in the fragment, e.g. `https://example.com/companion/#tunnel=tc…&port=43722`, and never needs the daemon's network to load the app. Requirements:

- The daemon must accept that origin. Add it to `GENTLE_COMPANION_ALLOWED_ORIGINS` (comma-separated), or the WebSocket and the API will answer `403 Origin not allowed`.
- The tunnel must be running and its address reachable from the phone, since every request travels through it.
- The published build must be refreshed when the daemon's UI changes; the two are versioned separately.
- The page's own assets are public — never place tokens or addresses in the published files, only in the URL fragment, which browsers do not send to servers.

Option B needs no server-side change and no certificate management, at the cost of hosting the client separately from the daemon.

The daemon looks for `tailcat` in this order: the system PATH, a local binary named `tailcat` in the current directory or `bin/`, and then the bundled binary for the current platform. Bundled Tailcat binaries ship for **Linux** (`server/vendor/tailcat/tailcat-amd64`, `tailcat-arm64`, `tailcat-armv7`) and **Windows** (`tailcat-win-amd64.exe`, `tailcat-win-arm64.exe`); on macOS the daemon uses the system `tailcat` from PATH. The bundled binaries are tailcat **v0.7.0** from the upstream release; their origin, version and SHA-256 are documented in [`server/vendor/tailcat/README.md`](server/vendor/tailcat/README.md) and, for the browser WASM client, [`bridge/vendor/README.md`](bridge/vendor/README.md); the hashes are pinned in [`vendor-manifest.sha256`](vendor-manifest.sha256) and checked by `npm run check:vendors`.

If no binary is found, the daemon shows a per-platform install hint and does not crash:

- **macOS**: `brew install tailcat` (recommended), or `go install github.com/tailscale/tailcat/cmd/tailcat@latest`, `nix profile install nixpkgs#tailcat`, `nix run github:tailscale/tailcat`, or `pixi global install tailcat`.
- **Linux/Windows**: install a release from [https://github.com/tailscale/tailcat/releases](https://github.com/tailscale/tailcat/releases) and put it on PATH to use a different version than the bundled one.

The tunnel uses [Tailcat](https://tailscale.com/products/tailcat), which is licensed under the **BSD 3-Clause License** (see [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)). The vendored copies, their origin and checksums are documented in [server/vendor/tailcat/README.md](server/vendor/tailcat/README.md) and [bridge/vendor/README.md](bridge/vendor/README.md).

## Portal tunnel (own relay)

The portal tunnel publishes the **device surface** over an HTTPS URL from a [Portal](https://github.com/gosuda/portal-tunnel) relay you run as a binary (no container), so a phone browser on any network can open the Companion UI with a real certificate — service worker, install and notifications work.

Enable it from **Settings → Tunnel** with:

- **Relay URL** — the Portal relay to use, e.g. `https://relay.example.com`. Required to enable; empty keeps the portal off.
- **Portal name** — a DNS label such as `companion`. The relay grants `https://<name>.<relay-domain>/` when the name is free; a fixed name keeps the QR's address across restarts. Empty asks for a random one.
- **Extra origins** (Settings) — a list accepted beside `GENTLE_COMPANION_ALLOWED_ORIGINS` for origins the device surface should admit, e.g. an HTTPS tunnel of your own.

When enabled the daemon starts `portal expose 127.0.0.1:<device port> --relays <relayUrl> --discovery=false --name <name> --identity-path <data dir>/portal/identity.json --log-format json` as a child process, the same shape as tailcat. When the child logs `event=relay_status state=ready` on stdout, the reported URL (`alias_url` when the name was granted, else `public_url`) is written to the **Public address** setting — the pairing QR and invites carry it and the device surface accepts its origin. Turning the portal off stops the child and clears that Public address when the portal was the one that set it.

The daemon keeps reading the child's `relay_status` records for its whole life: when the relay stops serving (`connecting`, `failed`, an approval request or a deselection), the tunnel is marked down, the **Public address stops advertising the dead URL**, and after a 60-second grace the child is replaced with backoff (5 s → 60 s) so a fresh lease — possibly on a new URL — is attempted. `GET /api/settings` carries `portalStatus { enabled, running, url, relayUrl, name, error }`, with `url` present only while the tunnel is actually serving.

The relay never sees the traffic in clear: it reads the TLS SNI only and forwards ciphertext; the `portal` child completes the TLS handshake locally and then talks plain HTTP to the device surface on loopback. Only `127.0.0.1:<device port>` (43722 by default) is ever exposed; the admin console (43721) is never passed to it.

### Run the relay (binary + systemd, no container)

For a domain `relay.example.com` whose certificate comes from Let's Encrypt (the relay's ACME support; DNS-API credentials such as a Cloudflare token when the certificate uses Cloudflare DNS), or behind a reverse proxy you operate:

```sh
git clone https://github.com/gosuda/portal-tunnel
cd portal-tunnel
go build -trimpath -ldflags "-s -w" -o portal-relay ./cmd/relay-server
go build -trimpath -ldflags "-s -w" -o portal ./cmd/portal-tunnel
```

Copy both binaries to `/usr/local/bin` — the relay belongs on the server, `portal` on the machine that runs the daemon. The relay's environment (`/etc/portal-relay.env`):

```dotenv
PORTAL_URL=https://relay.example.com
SNI_PORT=443
IDENTITY_PATH=/var/lib/portal-relay
APPROVAL_MODE=manual
# DNS provider for ACME certificates (Cloudflare example):
# ACME_DNS_PROVIDER=cloudflare
# CLOUDFLARE_TOKEN=<token with Zone:Read and DNS:Edit>
```

A systemd unit (`/etc/systemd/system/portal-relay.service`):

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

```sh
systemctl enable --now portal-relay
```

Then enable the portal in **Settings → Tunnel** with the relay URL and the name.

## SSH (private reach, and the outward reverse tunnel)

**SSH is the answer when the machine already has SSH or a private network — you do not need a public server for that.** Two levels, from simplest to most involved:

### 1. Local forward — nothing to configure in the daemon

From the machine you want to use (a laptop, or the same PC):

```sh
ssh -L 8443:127.0.0.1:43722 user@the-companion-machine
```

then open `http://127.0.0.1:8443`. The device surface answers **only if its origin is accepted**, so add that origin in **Settings → Extra origins** (or `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:8443`). Plain HTTP means no service worker, no install and no notifications; for HTTPS put a real certificate in front — or use the daemon's own TLS listener as the forward target (`ssh -L 8443:127.0.0.1:43723 …` with `GENTLE_COMPANION_TLS_CERT/KEY` configured on the daemon) and open `https://`.

### 2. You already have a private network (Tailscale, WireGuard, LAN)

No tunnel is needed at all: set `deviceBind` (Settings → Device bind) to that interface's address and **Settings → Public address** to the URL you reach it at, for example `http://100.64.0.5:43722`. The device surface accepts that origin; Tailscale/WireGuard keep the traffic private. This is the same recipe the [connection-methods plan](docs/connection-methods.md) describes as Tailscale/private network.

### 3. Outward: the reverse SSH tunnel (`ssh -R`) from Settings → Tunnel

For the case where the companion machine should be reached **through a public host you own** (a VPS with `sshd`), the daemon can keep an inverse SSH tunnel as a child process. **This mode is the outward variant; it is not required to use SSH.** Fields in **Settings → Tunnel**:

- **SSH enabled** (`sshEnabled`) — start the child.
- **SSH host** (`sshHost`) — the VPS.
- **SSH user** (`sshUser`)
- **SSH port** (`sshPort`, 0 = 22)
- **SSH key path** (`sshKeyPath`, optional — empty uses ssh's defaults / `ssh-agent`)
- **SSH remote bind** (`sshRemoteBind`, e.g. `0.0.0.0:443`)
- **Public address** (`publicUrl`) — set by you, e.g. `https://companion.example.com`; ssh prints no URL, so this is the address the QR and the origin allow-list use.

The daemon runs:

```sh
ssh -N -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 \
    [-p <sshPort>] [-i <sshKeyPath>] -R <sshRemoteBind>:127.0.0.1:<target> <sshUser>@<sshHost>
```

**Where the TLS ends:** in the daemon's own HTTPS listener when `GENTLE_COMPANION_TLS_CERT/KEY` (or the self-signed switch) is configured — the target is then the HTTPS port (device port + 1, or `GENTLE_COMPANION_TLS_PORT`) and the VPS's `sshd` only forwards TCP bytes, seeing ciphertext. That needs `GatewayPorts yes` in the VPS `sshd_config` and the remote port free (`0.0.0.0:443`). If 443 on the VPS is already taken, bind loopback instead (`127.0.0.1:43723`) and put nginx/Caddy with the certificate in front of it on the VPS — there TLS ends at that proxy, and the target is the plain device port.

**Keys and host checking**: `BatchMode=yes` means no password prompt — a key or agent is required. `StrictHostKeyChecking=accept-new` pins the host key on first contact and refuses a changed one in the standard known-hosts file; pre-seed it with `ssh-keyscan <host> >> ~/.ssh/known_hosts` if you prefer.

**Behaviour**: the child counts as connected once it is still alive after a short settle; if it exits first, the last stderr line is the error shown in **Settings → Tunnel** (`Permission denied (publickey)`, `remote port forwarding failed`…). While enabled, a supervisor restarts it with backoff (5 s → 60 s). The **SSH tunnel** status is broadcast live as a `ssh.update` event, the same shape as tailcat/portal. The loopback mirror is started while the SSH tunnel is enabled just like the other two. Note that `tunnelMode` (branch `feat/tunnel-mode`) is parked; until it is resumed SSH is one more boolean beside `tailcatEnabled`/`portalEnabled`.

## Session metadata and usage

Shared session title, model, effort and working directory refresh on Gentle Shell events and once per second while sharing, including while idle. Session detail shows context-window usage and estimated session cost. Native Gentle Shell context and recorded usage costs take precedence; independent extension reports fill unavailable fields. Missing usage is shown as unavailable, not zero.

**Settings → Usage** is available on the console and paired devices. It displays the latest snapshot per provider: weekly usage, 5-hour usage when reported, reset times, source and snapshot age. Quota snapshots are not added across sessions or accounts. Those limits are extension-reported, not billing totals or locally inferred quotas. Companion additionally accumulates observed token consumption and estimated cost by provider across retained sessions for the current week (Monday 00:00 UTC). The daemon persists per-session counters and adds only new consumption, avoiding duplicate counts on reconnect or restart; live updates refresh Settings without reloading. The initial saved report includes the session’s known totals, and retention is bounded to 500 sessions, so these estimates are not a complete account-wide bill. Quota freshness and consumption timestamps remain independent. When no quota adapter is installed, 5-hour and weekly quotas still show as unavailable rather than fabricated percentages.

Extensions can publish a provider-neutral event without importing Companion:

```ts
pi.events.emit("companion:telemetry", {
  source: "my-usage-extension", // distinguish independent producers
  // sessionId: ctx.sessionManager.getSessionId(), // optional session guard
  context: { tokens: 24000, window: 200000, percent: 12 },
  cost: { amount: 0.25, currency: "USD" },
  providers: [{
    provider: "openai-codex", updatedAt: new Date().toISOString(),
    weekly: { usedPercent: 35, resetsAt: "2026-10-12T00:00:00Z" },
    fiveHour: { usedPercent: 20 } // omit windows the provider doesn't supply
  }]
});
```

Publish complete snapshots per provider; session context and cost may be supplied independently by different extensions. Companion also accepts `usage:update`, `session:usage` and `provider:usage` with this shape. On opt-in and every 30 seconds it emits `companion:telemetry:request` with the Gentle Shell `sessionId` and `companionSessionId`, allowing adapters to respond with their cached snapshots. It never reads provider credentials or calls quota APIs itself. Extensions with private, non-exported quota data need an adapter to publish this contract.

As a legacy fallback, `ctx.ui.setStatus` reports with explicit `ctx 12%` / `context 12%` and `cost: $0.25` (or cost/usage/footer keys containing `$0.25`) are recognized. Quota status lines must identify `provider=…` and label `7d`/`weekly` and `5h`/`5-hour` percentages (`used`, `left`, or `remaining`). Unlabelled percentages mean used. Status rendering is preserved. Invalid reports are ignored; extension context/cost expires after five minutes without a fresh reading. Context estimates are also invalidated on model changes, compaction and tree navigation; quota snapshots retain their original timestamps and visibly age.

## Settings

The **Settings → General** page provides appearance and device permissions on every device; daemon configuration is local-console-only:

| Setting | Default | Notes |
|---|---|---|
| Theme | System | Light, dark or follow the OS. Stored per browser. |
| Public address | empty | The tunnel / reverse-proxy URL embedded in pairing codes. `GENTLE_COMPANION_PUBLIC_URL` overrides it and locks the field. |
| Pairing code lifetime | 5 minutes | 1 to 60. |
| Largest file | 25 MB | 1 to 100 MB per upload. |
| Allowed file types | any | Optional MIME allowlist such as `image/*, application/pdf`. Uploads outside it get HTTP 415. |
| Bridge | on | Lets devices open agent-mentioned localhost servers and fetch agent-mentioned files after a prompt. Off also ends open bridge links. |
| `intercomOperators` / `intercomOperator` | companion | Settings → Rooms: the operator identities the console can use and which one is active. |
| `intercomFederatedSession` | companion | Settings → Rooms: the id Companion announces to configured gateways as a shared, writable virtual session. 1-64 of letters, digits, `-` or `_`; it cannot collide with a live Pi session (409 `federated_session_conflict` on save). |
| `intercomGateways` | empty | Settings → Rooms: gateway addresses, one `<gatewaySessionId>@fed:<fp8>` per entry, lowercased, no duplicates. Federated rooms are listed and operated through these gateways. |
| `intercomGatewayMode` | auto | Settings → Rooms → Gateway: `auto` (a live Pi gateway wins when it announces the room, otherwise the daemon), `pi` or `daemon`. |
| `intercomGatewayOperator` | companion | Settings → Rooms → Gateway: the operator identity the daemon gateway acts as. |
| `intercomGatewaySession` | companion-gateway | Settings → Rooms → Gateway: the daemon's gateway session id (1-64 of letters, digits, `-` or `_`; must differ from `intercomFederatedSession`). |
| `intercomGatewayPeers` | empty | Settings → Rooms → Gateway: allowed peer prefixes (8 hex characters each, no duplicates); the gateway virtual session is shared with them. |
| `allowHeadlessSessions` | off | Lets a paired device reactivate or resume a session as an RPC headless process. The local console always can. |
| `dialogTimeoutSeconds` | 600 | Timer for dialogs in headless sessions; `0` disables it. |
| `maxManagedSessions` | 4 | Cap on daemon-managed (resumed or created) sessions. |
| `sessionRoots` | empty | Allowlist of roots where `POST /api/sessions` may create a session; empty means creation is disabled. |
| `voiceHelperIdleSeconds` | 0 | Idle timeout for the persistent voice helper (u64, 0..86400); `0` keeps it alive forever, `> 0` closes it after that many seconds without a transcription and the next one reloads the model (slower). |

It also shows the daemon version, both addresses, and where settings and session files are stored.

## Temporary files

Each session has an isolated temporary directory beneath the operating system temp directory:

    <temp>/pi-companion/<session-id>/

On Unix the daemon attempts to set the Gentle Companion and session directories to mode 0700.

The browser can upload a file using the composer’s attachment button, or from **Shared files** in the session menu. Composer attachments show previews, file names, sizes and upload status; validation and upload failures appear beside the file. Image thumbnails are limited to safe raster image types. Removing a preview removes that attachment from the draft; deleting a shared upload remains an explicit action. The current daemon upload policy is checked before selection is uploaded, and the daemon remains authoritative. Current constraints:

- 25 MiB maximum per upload by default (Settings); a rejected or interrupted upload leaves no partial file
- optional MIME allowlist: the type guessed from the file name and any specific declared Content-Type must both be allowed
- session ids in paths are limited to `[A-Za-z0-9_-]`, so they can never name a directory outside the sandbox
- filename is reduced to its final path component
- generated opaque file id prefixes the on-disk name
- the daemon never accepts a client-provided destination path
- file deletion accepts only the opaque file id
- deletion verifies the stored path is still inside that session sandbox
- sandbox content is removed 30 seconds after a disconnected session fails to reconnect

The Gentle Shell extension exposes:

    companion_temp_files

which returns the sandbox file paths available to the agent, and:

    companion_delete_temp_file

which destroys one temporary file by opaque id.

This means the agent can consume uploaded artifacts using its normal file capabilities while Gentle Companion retains ownership of upload placement and cleanup.

### Preview agent links and shared files

Select a link in an agent reply or formatted automation output to open Companion's preview dialog. Public HTTPS links first show the destination; choose **Load website preview** to contact that site from your current browser. Websites that block embedding require **Open in new tab**. Plain `http://` sites, IP-address URLs and other non-localhost addresses are not proxied; use **Open in new tab**. Localhost servers and local files use the [Companion bridge](#companion-bridge).

In **Shared files**, choose **Preview** for a registered upload. Files up to 2 MiB can display as safe raster images, escaped text or a static HTML snapshot. HTML scripts, navigation and external assets are disabled; JavaScript-dependent pages need the original file outside Companion. Unsupported or larger files remain downloadable.

To share a generated local report, the agent must first upload the chosen file through the existing local-admin upload API (`POST /api/sessions/{session_id}/files?source=agent`, multipart field `file`). The agent can then link its unique shared filename, returned sandbox path or session download URL. Companion resolves these references to an existing opaque file id. A path that is not an upload can only be fetched through the confirmed [bridge](#companion-bridge). Previewing does not launch, stream or control the host browser. See [Security model](SECURITY.md#web-ui-hardening) for isolation and privacy limits.

### Companion bridge

The device can act on what the agent mentions, without any tunnel changes. Links in a reply, and inline `code` that unmistakably names a file or a localhost server (underlined when actionable), open a prompt first. Nothing is fetched or relayed until you confirm.

| The agent mentions | You confirm | What happens |
|---|---|---|
| `http://localhost:3000` (also `127.0.0.1`, `[::1]`, `0.0.0.0`) | **Open server** | The daemon mints an unguessable link that lives on a five-minute lease (an open preview renews it every minute) and relays `/bridge/<token>/...` to that loopback server. It opens in a sandboxed frame; closing the preview ends the link (**Open in new tab** only works while it is open). |
| `/work/app/out/report.html`, `~/notes.md`, `docs/guide.md`, `file:///...` | **Fetch and preview** or **Fetch and download** | The daemon copies the file into the session's shared files (as an **Agent** upload). The usual preview and download controls take over. Fetching again refreshes the copy. |

Limits, all enforced by the daemon, not the UI:

- Servers: `http://` on loopback only, the exact address (port included) must appear in the session's agent output, and Companion's own ports (43721/43722 or their overrides) are never bridged. Closing the preview, turning the bridge off, unsharing the session, archiving it, revoking the device or Pi stopping ends links for good, including responses already streaming; they are never revived. While Pi is disconnected nothing is bridged. If a close cannot reach the daemon (offline), it is retried and the link still lapses with its lease.
- Each preview gets its own link, so two previews of one server never share it (16 per device per session). Relays are capped at 32 at once; streamed responses at 100 MiB, five minutes and 60 idle seconds; pages that are rewritten must arrive within 30 seconds (10 idle) or fail with 504.
- Files: the path (symlinks resolved) must be inside the session's working directory, that session's own Companion temp folder, or `<temp>/pi-companion/.shared`. Other sessions' folders are never reachable. It must appear in the session's agent output as a whole path (`report.html.bak` does not vouch for `report.html`), be a regular file within the upload limit and MIME allowlist, and must not look like credentials (`.env*`, `.git`, `.ssh`, `.aws`, `*.pem`, `secrets.json`, `.git-credentials`, Companion's own state, and similar). Filename rules are a best-effort safety net, not a guarantee; the confirmation prompt is the real control. A session that reports no usable working directory cannot fetch files. What you typed into a prompt cannot vouch for a path or server. Paths with spaces work when written plainly or percent-encoded.
- Proxied pages run in an opaque origin: no cookies are relayed and WebSockets are not proxied. Root-relative URLs and absolute URLs to the bridged port (`http://localhost:3000/app.js` in `src`/`href`/`url()`/`@import`) are rewritten in HTML, CSS and JS; `fetch`/`Request`, XHR, `EventSource` and `sendBeacon` are redirected at runtime. This is best effort (`srcset` and URLs built in script are not covered). WebSockets (including HMR sockets) and Web Workers are not supported: the sandboxed frame has an opaque origin, so hot-reload dev servers may render but not live-update.

- A **design canvas** renders embedded in the bridge preview: the bridge CSP no longer sets `frame-ancestors` (the sandbox remains) and the bridge shim survives `replaceState` on the opaque origin, so a canvas opens inside the frame instead of another tab.
- Automation sessions cannot use the bridge.

See [Security model](SECURITY.md#companion-bridge).

### Camera access through Cloudflare or another HTTPS proxy

Camera scanning works through an HTTPS tunnel; Companion serves `Permissions-Policy: camera=(self)`. A proxy response-header rule that replaces it with `camera=()` blocks the camera before the browser can ask permission. JavaScript cannot override that restriction.

For a Cloudflare **Modify Response Header** rule scoped to your Companion hostname (for example, `http.host eq "companion.readynaz.com"`), set `Permissions-Policy` to:

```text
geolocation=(), camera=(self), microphone=(), payment=(), usb=(), accelerometer=(), gyroscope=(), magnetometer=()
```

Exclude the Companion hostname from any broader rule that still sets `camera=()`, and check Workers or other proxies for duplicate overrides. Keep Cloudflare Access authentication enabled and tunnel only the paired-device listener. Open Companion directly, not inside an iframe. After signing in, verify the final page response in browser DevTools → Network: its camera directive must be `camera=(self)`. The Access login redirect is not the app response. Reload the app (and restart an older daemon after upgrading), then allow Camera in browser site permissions. Manual pairing-code entry remains available.

## Workspace and tunnel connection errors

If a tunnel closes, the workspace stops, or your device loses its network, Companion shows an actionable **Workspace connection interrupted** notice with **Retry now** and reconnect instructions. On initial connection failure, it shows **Workspace unavailable**, not a misleading empty session list or “session not found.” Gateway errors (including HTTP 502/503/504 and tunnel-provider errors) are translated into readable messages rather than raw HTML or JSON parse errors. A browser cannot always distinguish a closed tunnel from a daemon, DNS or network failure, so these messages describe possible causes rather than claiming certainty.

- Ordinary API requests and live-connection handshakes time out after 10 seconds; uploads allow 60 seconds.
- Reconnection uses bounded backoff and retries when the device returns online. **Retry now** is available immediately.
- Previously loaded activity may be stale. Failed sends keep your draft; messages and uploads are never automatically resent.
- Network/tunnel errors preserve pairing. Explicit computer disconnects still require manual reconnect; revoked credentials still require pairing again.
- Restart the tunnel, keep the workspace running, and run `/companion` in Gentle Shell if the daemon is not running. If the tunnel URL changed, open the new HTTPS device URL; a different hostname/origin may require pairing again in that browser.

A previously cached PWA shell can also explain gateway failures on reload. If the app has never loaded successfully on that device and no shell is cached, the browser/tunnel provider owns the initial error page; Companion cannot display its own UI until its assets are reachable.

## Session identity

Companion uses Gentle Shell's persistent session ID, so restarting, resuming, or re-enabling sharing replaces the same dashboard entry instead of creating a duplicate. Unnamed sessions use the first text-bearing user prompt in the current branch as their title (whitespace-normalized and capped at 120 characters), with the project folder as a fallback before a prompt exists. `/name` overrides that title and updates the dashboard live; clearing the name restores the prompt-derived title.

Every registered Gentle Shell session publishes a compact display model to the daemon:

- session name
- short title
- status: `active`, `idle`, `sharing_off`, `reconnecting`, `disconnected_live` or `ended`
- main model
- thinking effort
- working directory and process id
- remote-control state

Every status has a face of its own in the UI, and live sessions are never hidden: `sharing_off` is a session that exists but is not sharing now, `reconnecting` is a live socket retrying, and **`disconnected_live`** is a session whose WebSocket was lost for more than 30 seconds while its Pi process is still alive — it is not finished. Only **`ended`** (a real shutdown or a dead process) disables the controls and cleans the sandbox; ended sessions stay in the daemon registry so the dashboard keeps context, and **Archive session** hides one from the Sessions page. `/reload` re-registers the session instead of ending it, and the daemon and bridge negotiate features (`register` announces `features: ["settings"]`; older bridges simply get no `settings` message, and an unknown message never breaks the socket).

## UI

A single-page SvelteKit app, embedded in the daemon binary:

| Page | Who sees it | What it is for |
|---|---|---|
| Overview | everyone | Dot-field hero, live counts, sessions that need your answer, a labeled live-session table, and a spaced onboarding/help panel with Claymorphism actions |
| Sessions | everyone | Searchable, filterable full-width session rows (Working / Waiting / Ended); the whole row opens the session, the status badge sits top-right, and ended sessions offer a safe Archive action. Paired devices only see shared sessions |
| Session detail | everyone | Activity-first transcript with Markdown, highlighted code, Mermaid diagrams, collapsible tool output/thinking and question sheets. Compact header and navigation leave more space for the shell. The expanding composer includes Auto/Plan selection, attachment previews and a full-width labeled Send/Steer action; Plan uses the existing `/plan` command, not an agent permission setting. The top-right session menu opens Shared files, Changes and Archive session. The session header shows a status dot; clicking its title reveals status and session metadata. Changes offers worktree selection, staged/unstaged counts, a filename filter, and a file picker with previous/next navigation. Files without previews remain listed; selecting a file resets patch scrolling |
| Rooms | everyone | Intercom rooms: the list with unread badge, the log of messages/proposals/decisions, the composer and participants (ACL), voice input in the composer |
| Devices | local console only | Pairing, connection status, disconnect and revoke |
| Settings | everyone | Theme, notification and camera permissions; on the console also daemon settings with a save bar that appears only for unsaved edits |
| Help, Privacy, Terms | everyone | Setup stepper, commands, tools, troubleshooting; data handling; terms of use. Help is opened from the Overview |


Extension command notifications reach the feed as a **Command** entry (`command.notice`), so a URL printed by a command such as `/gentle:design` is clickable. The Spanish interface uses neutral Spanish (`tú`, never voseo).

The Live indicator in the header and sidebar opens the connection sheet (status, version and, on this computer, the console and device addresses and data folders). The connection-light popover (About) holds the **Preferred route** block: **Automatic** by default plus one option per active route with its detail (URL or addr:port), **in use** / **no response** chips, an amber notice when it falls back to another route, and an allowed-origin hint when an origin is refused. The preference is per device in `localStorage` (`gentle-companion-preferred-route`), ordered Direct → TLS → Tailcat → Portal → SSH; `auto` keeps direct-first, probes wait 3 s on direct and 30 s on a tunnel. The daemon reports `routes` in `GET /api/context` (remote only with Bearer), `sshStatus.url`/`portalStatus.url` on the remote surface only with Bearer, and `GET /api/health` (`ok`/`version`/`build`) on both surfaces; the device surface answers CORS by exact allowlist with an `OPTIONS` preflight (204; 403 without CORS headers for a foreign origin), and the shell's CSP allows routes on another origin (`connect-src 'self' https: http: https://tailcat.dev https://*.ipn.dev ws: wss:`). If the preferred route is TLS (`https://…:43723`) and the browser does not trust its certificate, the route does not answer, and the browser cannot tell a rejected certificate from a down origin. The TLS option shows a note when the page does not come from that origin and a **Download certificate** link to `<origin>/cert.pem` so it can be installed, and the fallback notice mentions it as a possible cause without asserting that it is; once the certificate is accepted in the browser, the TLS route works.

Changes shows dirty files with successful file-operation records in that session, including Pi Jar subagent files explicitly applied to the parent checkout—not every dirty file in the repository. Worktree selection, filtering and attribution warnings are under Options so the patch has room on mobile. Shell-only edits or delegates without an applied-file report may be missing, and a shared file’s patch can contain other sessions’ hunks. Reload the Gentle Shell extension to enable this scope in an existing session.

The session’s three-dot menu opens **Background work** (shells and subagents with live elapsed time) and **Tasks** (a scrollable checklist with statuses and subtasks). Elapsed time uses the source start timestamp when available, otherwise the first active report; it freezes while disconnected. Older extensions without timestamps show “Time unavailable.”

Pi Jar tasks are restored from complete task events on the active session branch, including lists larger than its tool-result preview. Other task extensions can publish complete snapshots without importing Companion:

```ts
pi.events.emit('companion:tasks', {
  sessionId: ctx.sessionManager.getSessionId(), // guards against late reports from another session
  items: [
    { id: 'review', title: 'Review changes', status: 'in_progress', activeForm: 'Reviewing changes' },
    { id: 'tests', title: 'Run tests', status: 'pending' }
  ]
});
```

Statuses are `pending`, `in_progress` or `completed`. Use at most 50 items, short alphanumeric/hyphen IDs, and one subtask level with parents listed first. Optional `details` supplies context; `{ items: [] }` clears the list. Snapshots are saved on the active branch; malformed snapshots and mismatched session IDs are ignored. Arbitrary todo-tool output is not interpreted as a complete task list.

Git problems in the Changes panel (for example a folder that is not a git repository) show as a toast, never in the transcript.

Design notes:

- light and dark themes with a system default, applied before first paint so there is no flash
- claymorphism: solid surfaces with an outer drop shadow plus inset highlight and shade (no blur or glass); small icons are Lucide line icons on raised clay wells, feature art is 3D clay renders from [3dicons](https://3dicons.co) (CC0)
- warm rose on plum or paper, matching gentle-shell; system fonts only, so nothing loads from the network. highlight.js and Mermaid load only when a reply contains code or a diagram
- the window never scrolls. The sidebar, page content, activity feed, file list, diff, chips and tabs each scroll inside their own container, and the composer and mobile tab bar stay put
- the shell gently breathes while the displayed session is working, with a slower [thinking animation](docs/thinking.webp) and a soft progress sweep on the mobile header; it stops when idle or disconnected and respects reduced-motion preferences
- the activity feed follows new output and stops following when you scroll up ("Jump to latest" brings you back)
- installable PWA: scoped manifest with explicit 192×192 and 512×512 PNG icons plus a maskable icon, standalone display mode, Apple home-screen metadata, and a service worker that caches only the public shell and static assets; API/session traffic and uploads are never cached
- section logos: the six chosen logos (Sessions, Devices, Automations, Rooms, Federation, Settings) are inline SVG in the section headers, using theme tokens so they follow the palette — Automations in all three of its places and in Overview's panel; `automation-clay.svg` is retired. Primary-button hover and the prompt textarea border follow the theme too (`--accent-hover` derived from the accent when the catalogue lacks it; neutral `color-mix` border instead of fixed rose)
- mobile: bottom tab bar (icon-only), safe-area insets, 44px touch targets, 16px inputs (no iOS zoom), Enter inserts a newline on touch keyboards; the settings button toggles back to the previous route, the Sessions search no longer overlaps the magnifier, the Rooms header wraps into two lines with its four actions in one row, Automations grows with the page, Federation keeps its copy in its row with icon-only actions, and the connection indicator is the dot alone in the top bar (text hidden for screen readers)
- accessibility: skip link, visible focus rings, labeled controls and table metadata, accessible session menus, live regions for the feed and questions, reduced-motion support
- the connection light (the dot in the sidebar, topbar and About) and the peer lights are fixed traffic-light colours — `#22c55e` green, `#eab308` amber, `#ef4444` red, `#94a3b8` grey — not theme tokens; they do not change with the palette
- the dot field is Raksara's component, loaded when the browser is idle, paused when hidden, and static under reduced motion. It opens on the Gentle Companion mark, then morphs through a computer, a phone and a terminal
- dropping a file anywhere outside the Shared files drop zone is ignored. Without this, the browser tries to open the file itself (Firefox reports this as "may not load or link to file:///")

### Caching and updates

The UI is built with `adapter-static` in SPA mode (`200.html` fallback) and embedded with `rust-embed`:

- `/_app/immutable/**` is content-hashed and served with `Cache-Control: public, max-age=31536000, immutable`
- the shell, `version.json` and icons are served with `no-cache` and a strong ETag, so a reload costs a 304 until something changes
- unknown file-like paths return 404 instead of the HTML shell, so a stale tab never parses HTML as JavaScript
- the app polls `version.json` every minute; when a new build is detected it shows a reload banner and the next navigation loads the new version
- HTML responses carry a same-origin Content-Security-Policy and `X-Frame-Options: DENY`

Generated `server/web-dist` files are not committed. CI builds them once and every native build embeds the same bundle.

## Browser controls

The initial slice supports:

- multiple live Gentle Shell sessions
- prompt
- steer
- abort
- /plan
- git diff
- streamed lifecycle/tool/message events
- companion ask-user requests
- temporary file upload/list/delete
- paired-device management
- per-session remote-control opt-in

There is deliberately no arbitrary shell, arbitrary tool invocation, or arbitrary filesystem API.

## Running locally from source

Use this only when developing Gentle Companion itself. A published install does not require these steps.

Requirements: Node 22.19+ (matching Gentle Shell 1.4.0) and stable Rust.

Clone the repository, then:

    npm install
    npm run serve

`npm run serve` builds the embedded Svelte UI and starts the Rust daemon in the foreground. It prints:

      Gentle Companion v0.9.25

      Console          http://127.0.0.1:43721
      Paired devices   http://127.0.0.1:43722
      Pairing links    http://127.0.0.1:43722  (default, this computer only; set one in Settings)
      Data             ~/.pi/agent/gentle-companion  (0 paired)

If a daemon is already running (for example one a Gentle Shell session started automatically), `npm run serve` prints its console address and exits instead of starting a second copy. Stop the running one first (`pkill -f gentle-companion-server`) if you want your fresh build to take over. Set `RUST_LOG` (for example `RUST_LOG=debug`) for more detailed logs.

Type checks cover the extension (`tsc`) and the UI (`svelte-check`, warnings fail):

    npm run check

Tests cover the question relay, deferred per-session startup and remote-off/re-enable behavior (including an executable extension/bridge harness), attachment validation and path references, changed-file grouping/filtering, workspace error classification and actual connection-store recovery, install icon dimensions and service-worker cache isolation (`node --test`), plus the daemon's wire protocol, safe session archiving, pairing expiry and code throttling, origin policy, bridge and device reconnects, path traversal, upload limits, MIME allowlist, state-file permissions and multi-session isolation (`cargo test`):

    npm test

Optional browser regressions run with `npm run test:previews`. Like the screenshot generator, this requires Playwright with Chromium (or `PLAYWRIGHT` pointing to its module and `CHROME` to a browser executable). The script uses isolated state and mock external pages to check mobile/desktop automation layouts, malicious HTML isolation, website consent, paired-device credentials/revocation, stale link requests and focus restoration. It does not use real conversations or contact the preview websites.

UI modules import shared code through the `#lib/*` subpath import declared in `ui/package.json` (SvelteKit 3 replaced `$lib`). Subpath imports do not guess extensions, so always write the full file name: `#lib/format.ts`, `#lib/companion.svelte.ts`, `#lib/Icon.svelte`. `ui/tsconfig.json` extends SvelteKit's generated `$app/tsconfig`.

Then, in another shell, start Gentle Shell with the extension from this checkout:

    gentle-shell -e ./src/index.ts

After you run `/companion`, the extension detects the development daemon already listening on port 43721 and does not launch another daemon.

For hot-reloading UI work, keep the daemon running and use:

    npm run ui:dev

which proxies /api and /ws to the daemon on 43721.

If you start Gentle Shell from the checkout without running `npm run serve`, running `/companion` can still auto-start a local daemon build if one exists under `server/target/debug` or `server/target/release`. For predictable UI work, prefer `npm run serve` in one terminal and `gentle-shell -e ./src/index.ts` in another.

To regenerate the README screenshots from demo sessions (your running daemon is left alone; the demo daemon uses ports 43731/43732 and a throwaway data folder):

    npm run ui:build && cargo build --release --manifest-path server/Cargo.toml
    node tools/screenshots.mjs

The generator also refreshes automation list/detail/history/editor/results, automated session, and [slash-command suggestions](docs/slash-commands.webp) screenshots. Type `/` in a shared session to search its available extension commands, skills, and prompt templates; use ↑/↓ and Tab/Enter to choose, then send when ready. Built-in terminal-only commands and ordinary tool names are not included. Automated answers-only sessions never expose this picker.

It needs Playwright and `cwebp`. Set `PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs` if Playwright isn't installed in this repo, and `CHROME=/path/to/chrome` to use an existing browser.

To test the same behavior as a published install, stop any development daemon first and install the package normally:

    gentle-shell install npm:gentle-companion

Then start Gentle Shell. Extension startup ensures the released daemon is available; use `/remote-control` only for sessions you want to share.

## Releases

The package carries the required `pi-package` keyword, which makes the published npm package eligible for discovery in the Pi package gallery (https://pi.dev/packages). The manifest also includes focused discovery keywords such as `pi-extension`, `pi-coding-agent`, `remote-control`, and `session-dashboard`. Host-provided packages (@earendil-works/pi-coding-agent, typebox) are peer dependencies, as Gentle Shell requires.

CI runs on every push and pull request (on Node 25), and can also be started manually with workflow_dispatch. The release workflow runs only for a `vX.Y.Z` tag, and `Publish client` is manual.


`npm run check:readme` (`tools/check-readme-version.mjs`) compares the version claims in README.md and README_es-ES.md with `package.json`; it is a local, informative pre-tag check, not a CI job.

Before publishing, the workflow requires X.Y.Z to match both package.json and server/Cargo.toml. It then runs TypeScript and Rust checks, builds native daemon archives for Linux x86_64 and arm64, macOS arm64, macOS x86_64, and Windows x86_64, generates SHA-256 checksums, and creates a GitHub Release.

Only after the GitHub Release exists, the same tag publishes gentle-companion to npm with provenance through npm Trusted Publishing (GitHub OIDC). No long-lived NPM_TOKEN is required. The trusted publisher should point to GitHub owner IAI-00-IAI, repository gentle-companion, workflow release.yml. Git installs need no npm credential.

On extension load, Companion downloads `gentle-companion-server-<os>-<arch>` for its own package version (`releases/download/v<version>/`) if needed, verifies `SHA256SUMS` and the binary version, and caches it under `~/.pi/agent/gentle-companion/bin/<version>/`. Upgrades prepare the replacement before gracefully stopping the older daemon. Git installs ahead of the newest release must provide a matching local build; missing releases never trigger a downgrade or shutdown.

## Security boundary

The design follows a few non-negotiable rules:

- local admin and remote device surfaces use different ports
- both listeners bind to loopback
- only the remote listener should ever sit behind a tunnel
- pairing invitations are single-use and expire after five minutes; wrong short codes are throttled
- paired-device secrets are stored only as SHA-256 hashes, in a 0600 state file
- strict Origin checks: the paired-device surface accepts WebSocket upgrades and POST/DELETE only from its own loopback address, the public URL or `GENTLE_COMPANION_ALLOWED_ORIGINS`, and refuses any foreign Origin; the console accepts only its own loopback origin, so a web page cannot drive Gentle Shell through it
- remote devices only see sessions with remoteEnabled=true
- uploads are placed only in daemon-created session sandboxes, within the size limit and optional MIME allowlist
- file deletion is id-based and boundary checked
- there is no generic shell endpoint
- Gentle Shell remains the authority that performs agent actions

## Next hardening milestones

1. Add per-device session permissions in addition to session opt-in.
2. Bound browser event queues by both item count and bytes, dropping low-priority deltas first.
3. Add upload count/quota limits per session.
4. Package signed/notarized daemon binaries and service installation for macOS/Linux/Windows.

## Changes

Full history, one entry per released version: [CHANGELOG.md](CHANGELOG.md).

**New in 0.9.25:** **preferred route in the client and the host daemon as a federated room gateway**. The connection-light popover (About) gains a **Preferred route** block: **Automatic** by default plus one option per active route with its detail (URL or addr:port), **in use** and **no response** chips, an amber notice when it falls back to another route, and an allowed-origin hint when an origin is refused. The preference is per device in `localStorage` (`gentle-companion-preferred-route`), ordered Direct → TLS → Tailcat → Portal → SSH, and `auto` keeps direct-first; probes wait 3 s on direct and 30 s on a tunnel. The daemon exposes `routes` in `GET /api/context` (local always; remote only with Bearer, `[]` without a token), `sshStatus.url`/`portalStatus.url` on the remote surface only with Bearer, `GET /api/health` (`ok`/`version`/`build`) on both surfaces, exact-allowlist CORS for the device surface with an `OPTIONS` preflight (204; 403 without CORS headers for a foreign origin), and the shell's CSP allows routes on another origin (`connect-src 'self' https: http: https://tailcat.dev https://*.ipn.dev ws: wss:`). The TLS option shows a note when the browser must trust a self-signed certificate, with a **Download certificate** link to `<origin>/cert.pem`. **F5 — host daemon gateway without a Pi session**: Settings → Rooms gains a **Gateway** block with mode `auto|pi|daemon` (default `auto`: a live Pi gateway wins when one announces the room, otherwise the daemon; the operator can pin either), the gateway operator (`intercomGatewayOperator`, default `companion`), the gateway session (`intercomGatewaySession`, default `companion-gateway`, distinct from the federated session), the allowed peers (`intercomGatewayPeers`, unique fp8) and a status light (`gatewayActive`, `gatewayError`, `gatewayAppliedBy`: applying / paused by a Pi gateway / error verbatim). The daemon acts as gateway (virtual session, inbox, a worker applying envelopes with `onBehalfOf` through `gentle-intercom room gateway-apply`, replication to `@fed:` participants and a queue for undelivered replies); a live Pi gateway keeps working as before, and in `auto` the daemon yields when a connected Pi admin is there. The vendored binaries are documented and checkable (`vendor-manifest.sha256`, the two vendor READMEs, `npm run check:vendors`). Internal: the daemon handles SIGTERM/SIGINT (orderly shutdown; tailcat/portal/ssh/voice children stop with it, so no orphan tailcat is left after `systemctl stop`), `knowledge:check` is at 0, and the Rust suite is stabilised (environment lock between tests).

**In 0.9.24:** **section logos, outgoing room links and room attachments**. The six chosen logos (Sessions, Devices, Automations, Rooms, Federation, Settings) are inline SVG in the section headers with theme tokens — Automations in all three of its places and Overview's panel too; `automation-clay.svg` is retired. Federation's header aligns like the others; the Sessions summary counts federated sessions too ("Showing N of M local and X of Y federated sessions"); primary-button hover and the prompt textarea border follow the theme (`--accent-hover` derived from the accent when the catalogue lacks it, a neutral `color-mix` border instead of the fixed rose). The Rooms **Links** dialog separates **Incoming** and **Outgoing** (outgoing with **Unlink** that unlinks on the destination room); the composer puts type/reply-to/topic/supersedes/base on the Send line, with the voice microphone and an **attach** button (local rooms only) — text attachments, at most 5, 64 KiB each and 200 KiB total, sha256, shown as chips and a collapsible card in the entry; federated rooms refuse attachments (400) and errors come verbatim, with the caps validated in the UI and the daemon. The room feed scrolls inside the panel with the composer pinned at the bottom, a floating **Jump to latest** over the feed, a one-row panel header (Rooms + room + members + actions) and rounded bottom edges; Rooms and Automations panels fill the space the page has. Mobile: the settings button toggles back to the previous route, Sessions search no longer overlaps the magnifier, the Rooms header wraps into two lines with its four actions in one row, Automations grows with the page, Federation keeps its copy in its row and icon-only actions, the bottom tab bar is icon-only, and the connection indicator is the dot alone in the top bar (text kept for screen readers).

**In 0.9.23:** **federated rooms and gateway settings**. Settings → Rooms adds `intercomFederatedSession` (default `companion`, 1-64 of letters, digits, `-` or `_`, no collision with a live Pi session) and `intercomGateways` (`<gatewaySessionId>@fed:<fp8>`, lowercased, no duplicates). The Rooms page lists federated rooms grouped by gateway (`GET /api/rooms?include=federated`, chip **federated**), keeps an offline gateway's error verbatim without hiding local rooms, and remembers per operator the rooms seen through it, listed under the error with an **offline** chip even when the gateway answers `ok: false, rooms: []`. An open federated room keeps its `host` (title chip, every call), a cached answer becomes **Offline copy (cache)**, the composer posts toward the host (author `<operator>@fed:<fp8>`), the federated ACL and links are editable by the federated operator, a `queued` 202 shows **Queued for `<host>`…** without entering the log, and **Queue** / **Resend now** drive the outbox (`flush` → `{sent, kept, refused}`; offline entries stay `kept` and become `sent` when the gateway returns). Errors: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504. F1-F4 need a live Pi gateway session that is a room admin on the host; the Companion daemon needs no Pi on its machine (a gateway daemon without Pi, F5, is not available). When the intercom broker socket is missing the daemon starts the broker with `gentle-intercom ensure-broker` (`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`); `intercom.available` is true whenever the CLI resolves, a node with no Pi sessions shows an empty list instead of 503, and the absence message now reads "The gentle-intercom CLI was not found on this computer…". The connection light (sidebar, topbar, About) and the peer lights use fixed traffic-light colours (`#22c55e`, `#eab308`, `#ef4444`, `#94a3b8`) and no longer follow the theme palette.

**In 0.9.22:** **rooms**. The console gains a **Rooms** page (`/rooms`, in the navigation on console and paired devices, not admin-only): the rooms list collapses from the title with an unread badge, and each room is one panel with a three-area header and a log of cards by entry type — message, proposal, decision — with topic, reply-to, base, supersedes (struck through), `vía #room`, load older / jump to recent, and a toast when a decision is recorded. The composer picks type, topic, reply-to, supersedes and base; **New room** creates it on first join (operator as admin) and **Participants** manages the ACL (`read | comment | propose | decide | admin`; only admins change it, the last admin is protected by `room_last_admin`). The operator is configurable in **Settings → Rooms** (`intercomOperators` / `intercomOperator`, default `companion`). The daemon drives gentle-intercom through `gentle-intercom room … --name <operator> --json` (contract in gentle-intercom's `docs/rooms-cli-contract.md`) and exposes `/api/rooms*`; access is the per-room ACL per operator, with `rooms.update` over the WebSocket plus an 8-second poller. Entries are signed `operator · console` or `operator · vía <device>` (`RoomEntry.via`; device requests pass `--via-device`, the body cannot fake `via`). The composer offers **voice input** when the Parakeet/sherpa-onnx model is installed: browser WebAudio recording (up to 60 s, Esc cancels) uploaded as 16 kHz PCM to `POST /api/voice/transcribe`, the transcript inserted in the draft without sending, and a persistent helper keeps the model loaded (~7 s first, ~2 s then vs ~19 s before). Federated rooms are not listed yet. Local room links (admin-only, including listing) and the voice helper idle shutdown (`voiceHelperIdleSeconds`, off by default) complete the batch.

**In 0.9.21:** **handoff to a TUI**. A managed session can hand itself back to a real terminal: `POST /api/sessions/{id}/handoff` (local console only; a paired device gets 403) stops the RPC process cleanly, releases `session.managed` and its lock, and returns `{sessionId, outcome: "handed_off", command: "gentle-shell --session <path>", cwd, name?}` (refusals `409 not_managed`, `409 process_alive`, `404 not_found`, `404 no_session_file`, `502 terminate_failed`, `400 bad_request`). The session-detail menu offers **Open in TUI** when the session is managed and the console is local: it confirms, shows the command and cwd with a copy button, and once that TUI closes the session is `ended` and can be resumed again. Device capabilities are now live: a device reads its `sessionsCreate` and `allowHeadlessSessions` from `/api/context` at boot and the daemon sends it a targeted `resync` when they change, so **Reactivate / Terminate / New session** enable or disable without reload; the reason a device cannot open or resume sessions is a full-width notice under the Sessions header.

**In 0.9.20:** **session lifecycle**. Sessions report one of six statuses — `active`, `idle`, `sharing_off`, `reconnecting`, `disconnected_live`, `ended` — and only `ended` blocks or archives; a lost WebSocket for more than 30 seconds while Pi is alive is `disconnected_live`, not a finished session. A dormant `sharing_off` session can be **reactivated** from the console (`POST /api/sessions/{id}/reactivate`: RPC headless session with `GENTLE_COMPANION_SHARE=1`, pid guard + lockfile, `maxManagedSessions`), a managed one **terminated** (`POST /api/sessions/{id}/terminate`), and managed sessions resume after a daemon restart (`session.managed` in the snapshot; `allowHeadlessSessions` default off, `dialogTimeoutSeconds` default 600, 0 disables). A client can create a **new session** with `POST /api/sessions {cwd, name?, model?, prompt?}` behind `sessionRoots` (empty = disabled), `maxManagedSessions` (4) and the per-device `sessionsCreate` capability. **Per-session device access** (`GET/PUT /api/sessions/{id}/devices`: `all` or selected devices; empty = console only) covers device routes, WebSockets and bridge tokens (404 if denied; `session.removed` on revoke; resync when granted). The **design canvas** renders embedded in the bridge preview instead of another tab (no `frame-ancestors` in the bridge CSP, the sandbox stays; the shim survives `replaceState`), extension command notices reach the feed as a **Command** entry (`command.notice`), the daemon and bridge negotiate a `settings` feature so old bridges keep working and an unknown message never breaks the socket, `/reload` no longer marks a session `ended`, the Spanish UI is neutral (`tú`, no voseo), and `npm run check:readme` compares the READMEs' version claims with `package.json` before tagging.

**In 0.9.19:** the companion home is now `gentle-companion` (it moved from `pi-companion` on first start, announced), and the environment variables are renamed to `GENTLE_COMPANION_*` — the old `PI_COMPANION_*` name is still read with a warning. The systemd unit, macOS LaunchAgent and Windows task carry the new name too. The per-user background service is an explicit choice (`GENTLE_COMPANION_SERVICE=1`), removed with `/companion uninstall [--purge]`; quota requests are off unless `GENTLE_COMPANION_QUOTAS=1`; an automation that runs commands requires the confirmation token (`GENTLE_COMPANION_AUTOMATION_TOKEN`, sent as `X-Companion-Automation-Token`). The Linux ARM64 daemon is built and released as well — five targets — and the extension resolves its asset name. Settings → Tunnel gains two more ways out: the **portal tunnel** (own relay, TLS ending on our side) and the **inverse SSH tunnel** (`ssh -R`), with the operator guide in `docs/connection-methods-guide.md` and the plan behind it in `docs/connection-methods.md`. CI runs on every push and pull request. Also: the question sheet floats and speaks Spanish, the model chip opens a searchable picker, the palette can be customised, and the TLS listener retries and says why it is not running.

**In 0.9.13:** the 0.9 line since 0.9.0. A running turn can be stopped with Esc or from the control beside the trio — a peer shared at `write` can stop it too, and the log names who did. **Background work** reads Gentle Shell's desktop snapshot and keeps stopped items in tabs. The **federated** session row shows the peer's traffic light and when another machine waits on your answer, the federated feed pages back, and replies carry the sender's session as a return address. The remote console can type the **authorization code** the server asks for, and only a refused credential unpairs a device. **Density** is a compact mode for the whole console. Lost Pi sockets enter a reconnect grace window instead of stopping, the daemon prefers the release binary over a debug build, a federated prompt is capped at 32 KiB and its field is named when refused, and the pending-ask list marks a stale list as stale. The crate also builds on Windows.

**In 0.9.6:** the session header, beside the title, lets you pick a live session's **model**, its **thinking effort** and its **permission mode** — normal, auto, YOLO or super-YOLO.

**In 0.9.0:** **federation between Companion servers.** Two daemons pair with an invitation, and each side decides what the other may do — per peer, and per session. A session shared at `write` appears and is operated like one of your own; at `read` it is visible and nothing else. See [Federation](#federation).

**In 0.8.0:** a collapsible sidebar toggled by the title, a plum/rose palette with an opaque icon set, bridge previews opened in one click in the browser, and a message held while the agent answers — recalled with Alt+Left.

**In 0.7.0:** optional HTTPS, so the client can be installed as an app, and a public static host to serve it. A complete i18n surface, and the accounting dashboard.

**In 0.6.0:** the **tailcat client** is now first-class — the daemon serves the full Companion UI itself, a phone pairs by QR (or a copyable link) and the client prefers the direct LAN path, falling back to the tailcat tunnel (tailcat's WASM client) when the daemon is not reachable that way. The daemon also serves its device surface on a loopback mirror while the tunnel is enabled, because `tailcat serve` always forwards to loopback. The static page in [`bridge/`](bridge/README.md) remains as a manual test harness. See [bridge/README.md](bridge/README.md).

**In 0.4.3:** the companion became a bridge to the computer running Gentle Shell. Links and inline `code` the agent writes can open **localhost servers** (`http://localhost:3000`) in a sandboxed frame relayed by the daemon, and **files** the agent mentions (paths, `file://` links) can be fetched, previewed or downloaded on the device. Every open or fetch asks first; files are limited to the session's working directory and its Companion temp folders; files that look like credentials are skipped (best effort). Turn the whole bridge off in **Settings → Bridge**. See [Companion bridge](#companion-bridge).

**0.3.16:** Gentle Shell 1.4.0 compatibility hardening keeps sessions active through startup and automatic retries, safely queues remote prompts during busy runs, and prevents cancelled or truncated automation responses from being reported as successful. Regression coverage now includes overlapping relayed dialogs. Development checks use Gentle Shell 1.4.0. Revamped automation details distinguish manual runs from active/paused schedules and explain failure handling. Agent links and shared reports offer opt-in sandboxed previews without a host-browser controller or URL proxy.

**0.3.13:** Changes is scoped to session-recorded edits and applied Pi Jar subagent files, with compact mobile review controls. The session menu contains background work with elapsed timers and a scrollable Tasks popup for Pi Jar and compatible extensions. Claymorphism error pages provide safe recovery actions and explain failed page downloads.

**0.3.12:** Browse Changes one file at a time with a file picker and previous/next controls; the complete file inventory remains visible even when previews are limited. Automations support IANA timezone selection, daylight-saving changes, and the next scheduled run. Pair devices from the terminal with `npm run --silent pair`. Settings accumulates weekly observed tokens and estimated cost across retained sessions while keeping account-limit snapshots separate.

**0.3.11:** Changes includes worktree selection, branch and file counts, and new-file previews. Provider usage snapshots survive closed and archived sessions and daemon restarts, with accurate quota labels. Clay background-work badges open shell/subagent lists, and automation phases open scrollable flowcharts with failure and retry paths.

**0.3.10:** Shell output uses one collapsed full-output section without a duplicate preview, with larger expand/collapse controls. Sessions show compact counts of reported running background shells and active subagents.

**0.3.9:** Model-written session titles are saved in the session file (keyed by a hash of the prompt, not the prompt itself), so resuming or reloading a session shows the same title without asking the model again.

**0.3.8:** The session feed is easier to scan: shell calls show a one-line, human summary ("Check git status, Run tests +1 more") instead of the raw script, while output stays intact. Agent thinking renders as Markdown with a live animated state and "Thought for Ns" once done. Unnamed sessions get a short title that summarises the first prompt, inferred by the session's own model while shared, with an instant local fallback.

When a session is shared, Companion fetches OpenAI Codex and Anthropic subscription usage via Gentle Shell's existing OAuth resolver, independently per provider with five-minute caching and failure backoff. Credentials are never sent to the browser or stored by the daemon. API-key accounts and unsupported providers have no built-in subscription lookup; extensions can still publish the neutral telemetry contract. Provider rate-limit, quota and authentication failures are shown in the activity feed with safe remediation guidance rather than raw provider payloads.

Filename search is case-insensitive. New browser uploads are marked **You**; local agent uploads can declare **Agent** by posting to `/api/sessions/{session_id}/files?source=agent`. This query is honored only on the local admin endpoint; remote uploads always remain user uploads. Older files without provenance show **Unknown**. Source badges describe upload provenance, not file-content authorship.

**0.3.2:** responsive automation and run-history tables, rounded status chips, matching clay-icon headers, and a single-column automation workspace with full-width mobile controls. **Edit automation** scrolls to and focuses the inline editor. Pull to refresh Overview, Sessions, Automations, or Settings—with a gesture; unsaved settings stay intact. Camera-policy guidance now explains HTTPS proxy configuration. Existing rich results, staged job editing, optional retries, and answers-only automation sessions are retained. See [automations](docs/automations.md) / [es-ES](docs/automations_es-ES.md).

> Fork of [pi-companion](https://github.com/ygrip/pi-companion), adapted for Gentle Shell. This repository lives at [IAI-00-IAI/gentle-companion](https://github.com/IAI-00-IAI/gentle-companion).

## License

This fork is distributed under the GNU Affero General Public License, version 3.0, as specified in [LICENSE](LICENSE). Code inherited from the original [pi-companion](https://github.com/ygrip/pi-companion) project is provided under its MIT license; original files keep their MIT notices, and the preserved original license text is available in [LICENSE-MIT](LICENSE-MIT).

The optional tunnel feature uses [Tailcat](https://tailscale.com/products/tailcat), which is licensed under the **BSD 3-Clause License**; the full text is available in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

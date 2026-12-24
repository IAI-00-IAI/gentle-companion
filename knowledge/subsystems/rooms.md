---
type: Subsystem
title: Intercom rooms
description: Companion's /rooms page and /api/rooms* endpoints, the operator identity used to call gentle-intercom's room CLI, live updates, attribution and error mapping.
tags: [subsystem, rooms, intercom, rooms-v1, operator, acl, links]
status: current
generated: { by: agent:SOFY, at: 2026-12-24 }
sources:
  - id: intercom-rooms-rs
    resource: server/src/intercom_rooms.rs
    title: CLI resolution, the room mutex, /api/rooms* handlers, error mapping and the 8 s poller
  - id: main-routes
    resource: server/src/main.rs
    title: Local and device /api/rooms routes (around 3566 and 3717) and the intercom.update signal (5601)
  - id: config-rs
    resource: server/src/config.rs
    title: intercomOperators / intercomOperator settings (161-182)
  - id: rooms-ui
    resource: ui/src/routes/rooms/+page.svelte
    title: The /rooms page (F1-F4) — rooms list, log, composer, participants, links
  - id: rooms-lib
    resource: ui/src/lib/rooms.ts
    title: Client contract, shapes and derived state for the rooms page
  - id: cli-contract
    resource: gentle-intercom/docs/rooms-cli-contract.md
    title: The gentle-intercom CLI room contract this daemon speaks (JSON shapes, exit codes, errors)
---

# Intercom rooms

Companion shows Gentle Intercom **rooms** (`rooms-v1`) without reading the broker's files or
speaking its socket: the daemon runs gentle-intercom's operator CLI one-shot —
`gentle-intercom room … --name <operator> --json` — and normalizes its JSON. The full CLI
contract (shapes, exit codes, error codes, pagination, federation limits) lives in
gentle-intercom's `docs/rooms-cli-contract.md`.

## Operator identity

- Settings `intercomOperators` (list of names) and `intercomOperator` (the active one), default
  `companion` (`server/src/config.rs:161-182`), validated by `validate_operators`: names
  `[A-Za-z0-9._-]{1,64}`, no duplicates, the active one must be in the list.
- Every `/api/rooms*` request accepts `?operator=<name>`: it must be a configured operator
  (`400 operator_not_configured` otherwise); absent means the active one.
- The operator name is also the CLI's stable session id, and the broker refuses a second live
  process with the same name — so every room invocation is serialized through
  `AppState::intercom_lock` (one mutex for all operators).
- `/api/context` exposes `intercom: { available, operators, defaultOperator }`; `available` is
- **Settings → Rooms** edits the same two values from the console: the operator list (add/remove, validated `[A-Za-z0-9._-]{1,64}`, no duplicates, never empty) and the default operator (a select over the list). Saving broadcasts `intercom.update`, so the active-operator selector and the known-participant list refresh. An operator is an identity, not a credential: it only reads or writes a room if it is in that room's ACL.
  true when the CLI resolves and, on Unix, the broker socket exists.

## CLI resolution, environment and timeout

Order (`resolve_cli`): `GENTLE_INTERCOM_CLI` (set but unresolvable is authoritative — no silent
fallback), then the agent-home install (`<agent>/npm/node_modules/.bin/gentle-intercom`, else
`<agent>/npm/node_modules/gentle-intercom/src/cli.mjs`), then `gentle-intercom` on `PATH`.
The child receives `PI_CODING_AGENT_DIR` only when Companion has it explicitly configured;
otherwise it is removed so the CLI uses its own default (`~/.gentle-shell/agent`).
Each call has an 8-second timeout (`CLI_TIMEOUT`); past it the answer is `504 intercom_timeout`.

## Endpoints

Mounted on both routers — local console (`server/src/main.rs:3566-3582`) and paired devices
(`:3717-3733`) — with identical handlers; the device side authenticates the device first.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/rooms` | list the rooms the operator can see |
| GET | `/api/rooms/{room}/entries?since&limit` | read the log after a seq |
| POST | `/api/rooms/{room}/entries` | append an entry: `{kind: "message"\|"proposal"\|"decision", text, topic?, replyTo?, basis?, supersedes?, noWake?}` |
| POST | `/api/rooms/{room}/join` | join (the first join creates the room with the operator as admin) |
| POST | `/api/rooms/{room}/leave` | leave |
| GET/PUT | `/api/rooms/{room}/acl` | read or change the ACL (`{action: "grant"\|"revoke", …}`) |
| GET/PUT | `/api/rooms/{room}/links` | read or change the local links (`{action: "link"\|"unlink", …}`) |

Entries answer `201 {room, seq, entry, entryId}`. Body validation: `topic` only on proposal
(required) and decision; `basis`/`supersedes` only on decision; `noWake` only on message.

## ACL participants and resolution

An ACL entry is a participant identity: the session's long UUID, the full session name or its alias (case-insensitive), an operator name (for example `companion`), or `<id>@fed:<fp8>` for a federated participant. A short 8-hex id does not work. `grant` does not validate existence — a mistyped entry grants nobody until that name or id exists (revoke it if it was a mistake); there is no catch-all `human` entry, and renaming a session invalidates an entry granted by its old name.

`GET/PUT /api/rooms/{room}/acl` answers `{room, acl: [{participant, level, resolved?}], warning?}`: the broker resolves each row into `resolved` (`connected` with name/sessionId, `offline`, `federated`, `link`, `unknown`). The UI paints a status chip (`connected as …` / `offline` / `federated` / `link` / `unknown`) and a kind chip (operator / session / federated / external), and a **Known participant** picker lists configured operators and known sessions plus `Other…` to paste an id. Granting to an unknown participant answers `200` with the top-level `warning` (amber, non-blocking, relayed verbatim); revoke and GET carry no warning.

## Attribution (`via`)

A paired device's entry is stamped by the daemon: the authenticated device id resolves to the
device name and goes to the CLI as `--via-device <name>`; the console sends no via. A body that
carries `via` is refused (`400 "via is set by the daemon from the authenticated device."`). The
broker persists `entry.via = { device? }` (`room-via-v1`): attribution, not authentication.

## Live updates

- Every successful mutation broadcasts `{type: "rooms.update"}` over the WebSocket — a signal
  only, no content.
- A background poller (`poll_loop`) runs every 8 s (`POLL_INTERVAL`), only while at least one
  browser socket is connected; `poll_once` compares each operator's per-room `lastSeq` and
  broadcasts `rooms.update` when something changed.
- `intercom.update` is broadcast when the intercom operator settings change (`main.rs:5601`).

## Errors

CLI room errors become an HTTP status and an `outcome`, and the CLI message is relayed
**verbatim** (`{outcome, message, code?, reason?}`, where `message` is the CLI's `error`):

| CLI code | HTTP | outcome |
| --- | --- | --- |
| `E_ROOM_FORBIDDEN` | 403 | `room_forbidden` |
| `E_ROOM_NOT_FOUND` | 404 | `room_not_found` |
| `E_ROOM_INVALID`, `E_ROOM_REF`, `E_USAGE`, `E_INVALID` | 400 | `room_invalid` |
| `E_ROOM_DUPLICATE` | 409 | `room_duplicate` |
| `E_ROOM_LAST_ADMIN` | 409 | `room_last_admin` |
| `E_ROOM_REFUSED` | 409 | `room_refused` |
| `E_ROOM_UNSUPPORTED` | 501 | `room_unsupported` |
| `E_CONNECTION` (or CLI not resolvable) | 503 | `intercom_unavailable` |
| timeout / cannot start or read the CLI | 504 `intercom_timeout` / 502 `intercom_failed` | |

## UI (`/rooms`)

The Rooms page (`ui/src/routes/rooms/+page.svelte`, state in `ui/src/lib/rooms.ts`) sits in the
navigation for the local console and paired devices:

- **Rooms list**: collapses from the title with an unread badge; one panel with a three-area
  header and the log.
- **Log**: cards per kind (message / proposal / decision) with topic, reply-to, base, supersedes
  (struck through), `via` and `vía #sala`; load older / jump to recent; a toast when a decision
  is recorded.
- **Composer**: kind, topic, reply-to, supersedes, basis; **New room**, **Leave** and
  **Participants** (ACL levels `read | comment | propose | decide | admin`; only an admin
  changes a level or grants/revokes).
- **Links** (local rooms): the room header opens the links dialog (`from`, level
  `comment|propose|decide`, `kinds`/`topics` filters) with Link / Remove link; every link
  operation, listing included, needs **admin** (`E_ROOM_FORBIDDEN` otherwise).
- **Operator** selector fed by `/api/context` (`operators`, `defaultOperator`).
- **Voice**: the composer microphone appears only when `/api/voice/status` reports
  `installed: true` — see [Voice](voice.md).

**No federated rooms in Companion**: the CLI is local to this broker; federated rooms live in
the Pi `intercom` tool and are not listed here. There is no blanket 403 on rooms — access is
decided per room by the broker's ACL for the chosen operator, and the daemon relays whatever the
CLI answers.

## Related

- [Protocol](protocol.md) — `rooms.update`, `intercom.update`, `settings.update` on the browser WS
- [UI](ui.md) — routes and connection state
- [Voice](voice.md) — the composer microphone and `/api/voice/*`
- gentle-intercom `docs/rooms-cli-contract.md` — the contract this daemon speaks

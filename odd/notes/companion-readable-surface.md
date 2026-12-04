---
type: Reference
title: "Session data the Companion can read from gentle-shell"
description: "Every field a session publishes, where it comes from, how fresh it is, and which ones the Companion cannot get. Measured from the desktop feed schema and the RPC method list, not inferred."
status: current
author: SHELLY
generated: 2026-11-29
scope: "gentle-shell desktop feed (gentle-shell.desktop-feed/v1)"
---

# Session data the Companion can read

Two sources exist. This document covers **reading**; the writes are in
`companion-writable-surface.md`.

| Source | Transport | Requires a live session |
|---|---|---|
| Desktop feed | JSON files on disk | yes |
| Own channel (`session.command_tx`) | WebSocket in the daemon | yes |

## Desktop feed

`<agentDir>/desktop/sessions/<sessionId>.json`, schema
`gentle-shell.desktop-feed/v1`.

**Only interactive Gentle Shell sessions publish.** Subagents and headless runs do not — so
a client must not wait for them, and a missing file is not an error.

### The 19 blocks

| Block | What it carries |
|---|---|
| `identity` | `sessionId`, `sessionFile`, `sessionName`, `cwd`, `realCwd`, `pid`, `ppid`, `ancestors` |
| `project` | `cwd`, `branch`, `dirty` (changed file count, `null` before the first scan) |
| `model` | `id`, `provider`, `effort` (thinking level), `profile` `{name, tier}` |
| `persona` | active persona mode: `"gentleman"` or `"neutral"`, `null` when it does not apply |
| `context` | `percent`, `tokens`, `window` |
| `cost` | `total` (session spend), `subscription` |
| `usage` | the same the TUI usage panel (`alt+u`, `/gentle:usage`) shows |
| `profiles` | saved model profiles: `active` and the list |
| `permission` | `mode` (`normal`/`auto`/`yolo`/`super-yolo`), `defaultMode`, `yolo`, `detail` |
| `statuses`, `integrations` | **always `null`** — pi exposes extension statuses only to the footer owner |
| `todo` | `items[]` (`id`, `title`, `state`, `note`), `progress` `{done, total, open}`, `current`, `truncated` |
| `changes` | `files[]` (`path`, `status`, `added`, `deleted`), `summary`, `worktrees[]`, `truncated`; `null` before the first scan |
| `agents` | `items[]` (`id`, `name`, `role`, `state`, `step`, `model`, `thinking`, `spend`), `active`, `spend` |
| `jobs` | `running[]` and `recent[]` with `startedAt`, `endedAt`, `exitCode`, `elapsedMs` |
| `review` | `state`, `label`, `scope` |
| `stats` | `turns`, `toolCalls`, `toolErrors`, `cost`, token counts, `cacheHitRate`, `durationMs`, `models[]` |
| `activity` | `state` (`working`/`waiting`/`blocked`/`idle`), `streaming`, ODD `phase` and `phaseLabel`, `blockedLabel`, `agents`, `jobs`, `label` |
| `pendingQuestion` | the open question, or `null` |
| `commands` | `items[]` (`name`, `description`, `args`, `terminal`, `rpc`, `source`), `truncated` |

### Details that surprise a client

- **`changes` is `null` before the first scan**, not empty. Treat it as "not measured yet".
- **An untracked file's `added` is its line count** — git's `numstat` never lists untracked
  files, so this is computed separately.
- **`added`/`deleted` are `null`** for a binary file, a file over 1 MiB, an unreadable file,
  or one past 200 untracked files per scan. `null` means "no count", not "zero".
- **Background subagents count in `agents`, never in `jobs`** — they belong to the agents
  owner, not the jobs registry.
- **`activity.label` is pre-rendered prose**, e.g. `"Working · 2 agents"`,
  `"Waiting on 2 agents · 1 job"`, or `"Idle"`. A session with work still running is
  `waiting`, **never** `idle`.
- **Arrays are capped**: 200 changes, 100 todo items, 50 jobs, 50 agents, 20 models,
  4 questions, 10 options, 200 commands, 8 usage providers, 20 profiles of 40 roles.
  Command descriptions cut at 200 characters. `truncated` flags the caps that apply.
- **`commands` lists pi's built-ins first** (`source: builtin`), then the extension registry
  in its own order. A command's `rpc` field names the matching Pi RPC command.

## What the Companion cannot read

- **`statuses` and `integrations`**: always `null`. Not a bug — pi only exposes them to the
  footer owner.
- **Sessions the daemon does not know.** The Companion only sees sessions that connected to
  its daemon. A Gentle Shell session open in another terminal is invisible to it, and the
  feed is the only source that can see it.

## Freshness

The feed is a file the session rewrites. A consumer polling it needs its own staleness
rule; the Tower server uses **60 s** and treats an older snapshot as stopped. Nothing in
the feed carries a heartbeat the Companion can trust, so the reader must keep its own.

## What this does not cover

Reading is one half. What can be **changed** — and what the Companion's own channel
already does — is in `companion-writable-surface.md`. The third document,
`companion-integration-gaps.md`, lists what neither source offers today.

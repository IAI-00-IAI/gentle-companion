---
type: Reference
title: "What the Companion can change in gentle-shell, and with which brake"
description: "Three write paths exist and only one is wired today. Each method listed with its source and the guard that governs it, so a decision to expose one is a decision with the brake visible."
status: current
author: SHELLY
generated: 2026-11-29
scope: "gentle-shell desktop RPC · companion command channel · desktop action inbox"
---

# What the Companion can change

Reading is in `companion-readable-surface.md`. This document is the write half.

**The distinction that matters:** what a source *can* do is not what the Companion *does*
today. The last column of each table says which is which.

## 1. The Companion's own channel — the only one wired

`server/src/main.rs:1857` → `forward_browser_command`, reachable from the browser over
`/ws/browser`. The client side is `ui/src/lib/companion.svelte.ts:552` (`send`).

| Command | What it does | Wired |
|---|---|---|
| `prompt` | sends text as `deliverAs: "followUp"` — **queued until the current turn ends** | yes |
| `steer` | sends text as `deliverAs: "steer"` — interrupts the running turn | yes |
| `git_diff` | asks for the session's diff (`staged`, `worktree`, `requestId`) | yes |
| `ask_answer` | answers a pending question | yes |
| `ask_cancel` | cancels a pending question | yes |
| `abort` | aborts the current run | handled in the bridge |

**Its guards, in both ends:**

- **`readOnly` sessions** accept only `ask_answer` and `ask_cancel`. Enforced in the client
  (`companion.svelte.ts:552`) **and** in the daemon (`main.rs:1864`).
- **Automation sessions** are read-only for the same reason (`main.rs:1221`).
- **`remoteEnabled`** gates whether a remote device can send at all.

**`readOnly` is not settable for a normal session.** It is written only by the daemon, for
automations (`server/src/automation.rs:800`). Zero occurrences in the extension. So a
service that shares its session **cannot be made read-only today**.

## 2. Desktop RPC — 32 methods, none wired in the Companion

Schema `gentle-shell.desktop-rpc/v1`, activated with `GENTLE_SHELL_INTERACTIVE_HOST=1 pi
--mode rpc`. It travels as a prompt (`/gentle:desktop {json}`) and answers through
`extension_ui_request` with `widgetKey: "gentle-desktop-rpc"`.

**The 10 that mutate state:**

| Method | Effect |
|---|---|
| `set_config` | writes session configuration |
| `set_permission_mode` | `normal` / `auto` / `yolo` / `super-yolo` |
| `set_review_mode` | turns review on or off |
| `set_background_subagents` | background subagent behaviour |
| `switch_session` | moves the session |
| `apply_profile` | applies a saved model profile |
| `clear_profile_binding` | drops the profile binding |
| `cancel_job` | cancels a background job |
| `cancel_subagent` | cancels a subagent |
| `reload_credentials` | re-reads provider credentials |

The other 22 read. Notable ones the Companion does **not** have today:
`get_design_canvas`, `get_subagent_thread`, `get_change_diff`, `get_job_output`,
`get_subscription_usage`, `get_auth_status`, `list_agent_definitions`,
`get_update_status`.

**Events it emits:** `session_snapshot`, `config_changed`, `permission_mode_changed`,
`rate_limit`, `design_canvas`, `jobs_update`, `profile_applied`, `agents_update`,
`review_mode_changed`, `profile_binding_changed`.

**Guard:** it is a channel *inside* Pi. Using it from the Companion means the Companion
would have to drive a prompt into the session, i.e. **it would use path 1 to reach path 2**.
That is possible and it is also how a loop starts.

## 3. Desktop action inbox — files, for hosts that cannot hold a socket

`<agentDir>/desktop/inbox/<session>/`, schema `gentle-shell.desktop-action/v1`, answers in
`outbox/`. It exists so a host that is not the Pi session can still act.

**Nothing in the Companion uses it.** It is the fallback for a host that cannot reach the
daemon, which is not the Companion's situation.

## The decision this document exists to frame

| Path | Reach | Wired | Brake available |
|---|---|---|---|
| Own channel | 5 commands | yes | `readOnly`, but not settable for services |
| Desktop RPC | 32 methods, 10 mutating | no | none from this side |
| Action inbox | file protocol | no | none from this side |

**The Companion should extend the first.** It already has the session, the permissions and
the activity log. A second transport would duplicate what works and would have to
re-implement `readOnly` — and it would then be able to prove less than the path it
replaces.

What the first cannot do, and the other two can, is the subject of
`companion-integration-gaps.md`.

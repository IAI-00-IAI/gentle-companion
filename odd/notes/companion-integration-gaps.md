---
type: Reference
title: "Integration gaps: what neither the feed nor the channel can give the Companion"
description: "The holes left after reading and writing are mapped. Each one is either a source the Companion cannot reach today, or a capability no source offers. Separated so a decision to close one is not confused with a decision to build."
status: current
author: SHELLY
generated: 2026-11-29
scope: "gentle-companion × gentle-shell"
---

# Integration gaps

The other two documents say what exists. This one says what does not, and separates two
different kinds of absence, because they cost different things.

**A. The data exists; the Companion cannot reach it.**
**B. No source offers it at all.**

## A — reachable in principle, out of reach today

### A1. Sessions the daemon does not know

**The hole with the clearest value.** The Companion lists sessions from its own daemon
state. A Gentle Shell session open in another terminal, or started before the daemon, is
invisible.

**What would close it:** read the desktop feed directly
(`<agentDir>/desktop/sessions/*.json`). It already carries `identity`, `cwd`, `pid` and the
full state, and it is written for exactly this purpose.

**Why it matters more than the rest:** every other gap is about a session the Companion
already sees. This one is about the sessions it does not see at all, which is the case
where a user says "my session is not showing up".

**Constraint:** only interactive sessions publish. Subagents and headless runs never will,
so the list would be "all interactive Gentle Shell sessions", not "all sessions".

**Freshness is the reader's job.** The feed carries no heartbeat; Tower uses 60 s. The
Companion would need its own rule, and a stale file must read as stale, not as current.

### A2. The 22 read methods of Desktop RPC

`get_design_canvas`, `get_subagent_thread`, `get_change_diff`, `get_job_output`,
`get_subscription_usage`, `get_auth_status`, `list_agent_definitions`, `get_update_status`
and the rest.

**Some are already covered** by the feed (`changes`, `agents`, `jobs`, `usage`). **Others
are not**: `get_subagent_thread` returns a subagent's conversation, which the feed does not
carry at any depth.

**Cost of reaching them:** the Companion would have to drive a prompt through its own
channel to make the RPC answer. **That is a loop**, and it needs a deliberate decision, not
a shortcut.

### A3. `readOnly` for a non-automation session

**Not a missing source: a missing state.** `readOnly` is written only by the daemon for
automations (`automation.rs:800`). A service session cannot be made read-only, so a sandbox
that shares its session **cannot promise "view without acting"**.

**The brake already exists** in both ends (`companion.svelte.ts:552`, `main.rs:1221`,
`main.rs:1864`). What is missing is a way to set it for a normal session.

**Minimal shape, if it is ever decided:**

```
customType: "companion:readonly"
data: { enabled: boolean, sessionId: string }
```

restored beside `companion:sharing` with the same `sessionId` guard, feeding the same
`readOnly` field the two ends already honour. **Proposed, not existing.**

## B — no source offers it

### B1. No HTTP API for a session

There is no endpoint to send a prompt. `gentle-shell tower` serves
`/api/sessions` (JSON), `/api/events` (SSE), `/api/action` and `/api/artifact`, and proxies
memory — but `/api/action` takes Tower's own actions, not conversation.

**This is not a gap to close by adding HTTP.** The Companion already speaks to sessions
over its own WebSocket with permissions resolved. Adding HTTP would be a second path that
has to re-prove what the first already proves.

### B2. No push notification for a session the daemon does not know

The feed is files. A session the Companion has not seen cannot push anything to it. Closing
A1 means polling, and polling means a latency the Companion's own sessions do not have.

**Worth saying plainly:** the known sessions feel instant because they are connected. The
ones from the feed would feel like a refresh.

### B3. `statuses` and `integrations` are unreachable by design

Always `null` in the feed. pi exposes extension statuses only to the footer owner. Not a
gap to close from here.

## The risk that belongs with these

**The catalogue is a dependency on someone else's file.** The Companion generates its
theme CSS from `gentle-shell/themes/`. If a theme is removed upstream the build **fails**
loudly — that is handled. If a theme is **renamed or recoloured**, the build passes and the
Companion changes colour with nobody having asked.

**That second case is the one to watch**, because a green build would say nothing.

## What this document is not

It is not a plan. It records what does not exist so that choosing to build one of these is
a decision with its cost visible, and so that nobody re-discovers the same holes next month.

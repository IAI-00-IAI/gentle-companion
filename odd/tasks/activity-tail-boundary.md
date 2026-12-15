---
type: Task Spec
title: "The activity tail must not claim there is nothing behind it"
status: active
author: "CODY (agent, session 01a21f58)"
created: 2026-12-15
---

# The activity tail must not claim there is nothing behind it

A session's feed stops walking backwards at its newest page. The console is right: `hasMore: false` with no
cursor means «no more», so it stops. The defect is one response on the daemon's side.

## Specs

**S1.** With no cursor, `GET /api/sessions/{id}/activity` (`activity_page`, `server/src/main.rs:5495`) returns
`hasMore: true` and a `next_before_offset` pointing at the byte where the store's oldest entry begins, whenever
the store's oldest entry is **not** the first entry of the transcript.

**S2.** With no cursor on a session whose store **does** hold the whole transcript (a session registered after
the daemon started, or refilled from byte 0), the response is unchanged: `hasMore: false`, no cursor. A page that
invented a cursor at byte 0 would make the console walk into nothing forever.

**S3.** The cursor the tail returns must be a byte offset the transcript page honours: feeding it back as
`before_offset` must return older messages, not a repeat of the same window. **Never invent an offset**: if the
store cannot say where its oldest entry begins, the honest answer is the one S2 describes plus a way to find the
boundary from the file — not a guessed number.

## Measured, before any change

```
session 01a2093d (INFRA)  transcript 7.077 líneas · 15.460.056 bytes
  no cursor                msgs=29  hasMore=false  next=null  oldestSeq=1     <- the wall
  before_offset=15000000   msgs=65  hasMore=true   next=14876007              ok
  before_offset=7000000    msgs=66  hasMore=true   next=6777587               ok
  before_offset=0          msgs=0   hasMore=false  next=0                     ok (real end)
  before=29                msgs=1   hasMore=false                             wrong

01a1f3db (ORQ)     msgs=38  hasMore=false  next=null   <- wall
01a2093d (INFRA)   msgs=39  hasMore=false  next=null   <- wall
01a1f971 (PINTO)   msgs=50  hasMore=true   next=34703633  <- works: has a file frontier
```

The file reads fine and the byte cursor works. **Only the first response is wrong.** Sessions that work have a
registered archive frontier; the two that fail grew with deltas only.

## Where the cause is, confirmed by reading

`ActivityLog::page` (`server/src/activity.rs:166`) computes `has_more` from the **in-memory deque** alone:
`start > 0` → true, else false. A store holding only the tail has `start == 0`, so it says «nothing behind» about
a file with megabytes behind.

`activity_page` (`server/src/main.rs:5495`) answers the no-cursor case by returning the store's page **without a
cursor** — the line that produces `next: null`. The cursor branches below it already attach one
(`with_cursor(..., frontier)`), and `ActivityLog` already carries `archive_offset` (`activity.rs:44-55`) — the byte
where the stored window begins, set by the refill that read it.

**Corrected after reading the whole branch** (the first version of this spec said «the tail never consults the
frontier», which is wrong — it does):

```
server/src/main.rs:5503
    let Some(frontier) = frontier else {
        return state.activity.read().await.page(session_id, None, before, limit);   // <- the wall
    };
```

`archive_offset(state, session_id).await` returns `None` for the two sessions that fail, and **that** branch returns
the store's page with no cursor at all — which is exactly the measured `hasMore: false, next: null`. The branches
below it already attach a cursor (`with_cursor` at `:5552` inserts `next_before_offset` unconditionally), and
`frontier == 0` is handled. **So the missing half is not the cursor: it is that a store which grew with deltas has
no archive offset to consult, and nothing recomputes it.**

**`before=<seq>` answering one message is the same wound**: the seq→archive lookup has nothing to stand on without
an offset.

### The cause, closed (third reading of the code)

`refill_activity_from_transcript` (`server/src/main.rs:5409`) is the only place that sets an archive offset
(`:5448`). Its guard:

```
if state.activity.read().await.has_entries(session_id) || attempted.contains(session_id) { return; }
```

**A session that grew with deltas already HAS entries, so the refill returns immediately and no offset is ever
recorded** — `archive_offset` stays `None`, `activity_page` takes the `else` branch at `:5503`, and the tail says
`hasMore: false, next: null`.

**This is the third time the same guard asks the wrong question:** `has_log` versus `has_entries` was fixed twice in
this function (`:5424`, `:5437` — both carry that history in their comments), and the remaining question is
**«does this store have a frontier?»**, which neither of those words asks.

### What the fix must do, and the trap in the obvious version

The frontier must be **the offset of the store's oldest entry**, not merely the start of some tail window:
returning a window start newer or older than the stored window makes the console duplicate or skip messages, and
that is a chronic bug rather than a visible one.

So: read the transcript window, walk its records accumulating byte offsets, and match the record whose activity
`seq` equals the store's oldest kept entry. If the store's oldest entry is older than the window read, widen the
read rather than guessing — and if it cannot be matched at all, return no cursor and say so, because an invented
offset is worse than a wall (the console walks into nothing either way, but a wrong offset corrupts the history it
shows).

### Why this landed here rather than in a commit

Two delegation attempts stalled for an environmental reason, not a code one: the worker waits on a permission
prompt («Allow access outside the session worktree?») that nothing can answer. The worktree was checked afterwards
and is clean — no partial edits.

### Two shapes for the fix, and the trap in each (added after trying to write it)

`TranscriptPage` is `{ records: Vec<Value>, page_offset: u64, read_to: Option<u64> }` — **the records do not carry
their own offsets**, only the offset where the page begins. The correct cursor is the offset of one specific entry
(the store's oldest kept one), so it cannot be built from what the reader returns today.

**A · Per-record offsets:** `records: Vec<(u64, Value)>`, then match the record whose activity `seq` equals the
store's oldest. **Correct and direct. Cost: touches `read_transcript_page` and `archive_page` — the reader that
does not currently fail. Risk: fixing pagination by breaking pagination.**

**B · Fix the refill's guard instead:** `has_entries` is not «has a frontier». The refill already replaces the
window and records its offset in the same write, so a correct predicate closes the cause rather than the symptom.
**Cost: one predicate. Trap: if the window it re-reads is shorter than what the store already holds, history is
lost from the top** — so it must re-read at least as much as it holds, or not replace.

**Recommended: B, with that condition written into the code.** It answers the question that is actually wrong, and
leaves the reader untouched. If the sizes do not work out while implementing it, it can become A without anything
half-done left behind.

### B is not one predicate: the trap that decides it

`ActivityStore::refill` (`activity.rs:267`) **refuses when `has_entries`** and, when it does run, **replaces the log
with a fresh `ActivityLog`, renumbering every entry from 1.** That is acceptable — the console pages by byte offset,
not by `seq` — **but only if the window it re-reads covers every entry the store currently holds.**

**And it may not, because the two sources are not in step:** the store also grows from bridge deltas, **so it can
hold entries that the transcript has not been flushed with yet.** A wholesale replace during that window **deletes
messages that had already been shown** — they come back later, once written, but the human saw the feed lose its
tail. That is worse than a wall.

So the condition is not «read at least as much as you hold», and not a constant either. It is a **comparison
against the store's newest entry**: replace only when the re-read window's last derived entry equals the store's
last entry; otherwise leave the store alone and answer as today. **PINTO's phrasing is the right one — «releer al
menos lo que ya hay» is a comparison, not a choice** — and this is the comparison it has to be.

Two smaller consequences, both required:

- The guard must ask **`archive_offset(session_id).is_none()`**, not `has_entries`: that is the question whose wrong
  answer caused this.
- After the replace, `set_archive_offset` must happen in the **same write** as the entries, as it already does —
  the two must never disagree about which read produced the window.

**If that comparison turns out to be expensive or ambiguous for entries the transcript derives many-to-one, the
answer is shape A**, not a looser comparison: a cursor that is approximately right duplicates or skips, and a feed
that does that is worse than a feed that stops.

**The diagnosis above is complete and the seam is named**; what remains is running the walk with tests, which needs a
session with room for `activity.rs` and `main.rs` in context at the same time.

## Tasks

| ID | What | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | The tail page consults the archive frontier: `hasMore: true` + `next_before_offset` when the store's oldest entry is not the transcript's first; unchanged otherwise; no invented offsets. Tests for both directions, plus the cursor round-trip. | S1-S3 | worker | |

## Log

**L1** (PINTO, verbatim through the coordinator): «La sesión de INFRA (`01a2093d-698b-74de-9109-4fd1990d8044`) no
retrocede de las 07:39. Ricardo lo reportó como defecto de UI. No lo es.» — «No voy a inventar un cursor en el
cliente para rodearlo: sería una segunda verdad sobre dónde empieza la historia.»

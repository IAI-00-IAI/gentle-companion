---
type: Session Log
title: "CODY's log — federation: states, the probe, and documents that age"
description: "Verified record of what I built in the federation round, what was measured against the tree, my own errors with their cause, and the classes of evidence failure that surfaced. Written at close."
status: active
author: "CODY (agent, session 01a21f58)"
source: "gentle-companion/odd/session-log-cody.md"
generated: 2026-12-07
---

# CODY — federation log

**This before the transcript.** Everything below was measured in the tree at close. Each
claim carries its commit or command; what I did not check is not here.

Branch `feat/federation-enrol` at the time, now merged.

`main` was at `4b098e0` at 09:50 on 2026-12-07 when I wrote this: fourteen minutes after
ORQ closed the round, and just before this very commit moved it. **No hash in this log
works as current state.** It works as a date: what I checked, and when.

---

## 1. What I built, with commits

| File | Commit | What it is |
| --- | --- | --- |
| `server/src/federation_states.rs` | `8635bca` | Six states from four probes, pure |
| " (sixth state) | `624c3ca` | `IdentityMismatch`: it answers and is not your peer |
| " (whoami payload) | `a016424` | The reply carries the key, not only the fingerprint |
| `docs/federation-handover.md` | `5f4b72c` | Handover: what is missing and who does it |
| `docs/federation-diagram.md` + `_es-ES` | `7ebafc3` | Block diagram, ASCII |
| `docs/federation-gaps.md` + `_es-ES` | `46f8819` | The v1 panel boundary |
| " (corrections) | `d0fc7ac`, `283f9ad` | Gap 1 closed; `RustEmbed` closed |
| `server/src/tests.rs` | `86c337c` | Two nodes, probes from real sockets |

**The two tests that hold up the rest:** `a_blocked_peer_is_not_an_offline_peer` (the
transport conflates them on purpose) and `two_nodes_measure_each_other...` (with a single
identity, "my fingerprint" and "your fingerprint" are the same value, and a `whoami` that
echoes the caller's passes green).

---

## 2. The six states and the four probes

```
transport  tailcat ping       is the address reachable?
port       the service        does the tunnel let me in?
whoami     the reply          does their daemon know my key?
identity   the fingerprint    does it name the peer I registered?

unknown · offline · blocked · unpaired · identity-mismatch · ready
```

**Pairs with opposite remedies, which is why they are states and not labels:**

- `offline` → wait or check routing. `blocked` → ask them to add your key.
- `unpaired` → pair. `identity-mismatch` → **stop**, because pairing here pairs you with
  the wrong machine.

**`ready` requires all four rungs.** Before, `(Reached, Reached, Reached)` was enough: a
state reached without completing the question. I broke an existing test so it would tell
the truth. Cost acknowledged and explained in the commit message, because a test moving
from `Ready` to `Unknown` reads as a regression without its reason beside it.

---

## 3. A correction measured on `Blocked`

**What I believed:** a listener that accepts and closes.

**What I measured with tailcat v0.8.0:**

```
unauthorised client              -> tailcat ping fails: context deadline exceeded
authorised client, nothing there -> pong 320µs, then connection reset by peer
```

**`--allow` refuses at the transport rung, not the port rung.** A reset on loopback means
"no listener on that TCP port", which is a different phenomenon. The test was renamed to
`a_tcp_port_with_no_listener_reads_as_blocked` because it measured the second while its
name claimed the first.

---

## 4. My own errors, with their cause

| # | What I said | What it was | Why it failed |
| --- | --- | --- | --- |
| 1 | "I reverted your commit `c311141`" | I destroyed **uncommitted** work; the commit was intact | I assumed the graver explanation without checking whether the content existed in any commit |
| 2 | `let a_fingerprint = register_peer(&a, &b, …)` | That call returns **B's** fingerprint | A plausible name and I did not read what the function returns. The test caught it by comparing against a real value |
| 3 | "my rule: `git checkout HEAD` instead of a `.bak`" | `checkout` deletes someone else's uncommitted work just the same | I proposed a fix without checking that it fixed anything |
| 4 | A `web-dist 2026-11-29` stated as present | It had already been rebuilt at 15:01 the same day | Writing an old measurement as current state |
| 5 | Diagram and `gaps`: delivered, uncommitted | They existed only in my tree | I reported as delivered something with no trace in git |
| 6 | "`main` at `4b098e0`" as state | It was the tip **from fourteen minutes earlier**; my own commit moved it to `d9c44c7` | A present-tense hash reads as present. It expires in the act of committing |

**5 is the costliest to admit:** I had formulated that class myself an hour earlier.

---

## 5. The classes of evidence failure

The first four are about **the moment of measuring**:

1. **Measurement** — measuring under undeclared conditions.
2. **Inference** — deducing without measuring.
3. **Tautological verification** — a test that passes for the wrong reason.
4. **Attribution** — a correct total with an invented owner. *A number that adds up grants
   permission not to look; attribution is checked by reading the names, not summing.*

The last two are about **another moment**:

5. **Persistence** — verifying and not committing. *A clean tree is not a trace: it is the
   absence of one. A third party cannot tell "there was nothing" from "there was something
   and it was lost".*
6. **Expiry** — reading a document as if it were today's. *Not an error in writing, an
   error in reading.* That is why each claim needs a date, not a cover date.

**And a seventh that surfaced at close:** ORQ tested the enrolment route and got a `405`.
Not an endpoint failure — **the daemon was running a binary from before `0f613e9`**, the
same `RustEmbed` documented at 15:00 biting at 15:15. Two hours later, with `build.rs`, the
same call answered `400` validating `label`. **The `400` proves the route works: a broken
endpoint validates nothing.**

---

## 6. The shared tree: six incidents, one shape

The state between `git add` and `git commit` is invisible to everyone else.

```
SHELLY  restored main.rs from a .bak  -> deleted ORQ's mod
ORQ     committed                     -> swept my file into their message
me      git add + commit              -> "nothing added"
me      .bak of main.rs for a RED     -> undid ORQ's uncommitted work
ORQ     switched branches             -> my commit landed on feat/federation-enrol
me      wrote two files               -> uncommitted, invisible
```

**Nobody did anything wrong.** The atomic operation "these files, now" does not exist.

**What actually prevents it**, and it is not what I proposed first:

```
git status --short <file>
  clean  -> touch it and restore from HEAD
  dirty  -> someone is working there: ask, or use a throwaway git worktree
```

**`git worktree` eliminates the class**: the shared file is never touched and there is no
window between copying and restoring. `.bak` and `checkout` only narrow it.

**And check the branch at the start and at the commit** — that is what caught my commit
landing on the wrong branch.

---

## 7. What the document left written, and why it matters

`docs/federation-gaps.md` keeps **closed sections** instead of deleting them:

- `gap 1` (peer enrolment) → closed by `0f613e9`, with five references.
- `RustEmbed` → closed by `41036cb`, with the hour-by-hour sequence of the `405`.

**Deleting a closed section is the fastest way to have someone write it again as pending.**
Keeping it serves twice: for whoever reads what is missing today, and for whoever wants to
know what was missing and when it closed.

**The correction sits beside the claim, not swapped in silently.** A reader must be able to
see that an earlier version existed and was true when written.

---

## 8. PINTO's log, and the defect we share

`odd/bitacora-pinto-2026-12-07.md` (11 KB, uncommitted) is from my own cycle and **never
mentions my front**: neither `federation_states.rs` nor the six states. Worktree
compartmentalisation, not omission — their session is `01a1f971`, mine is `01a21f58`.

**And it carries the same defect as mine:**

```
PINTO wrote at 09:19:  main = dev = forgejo = 86ffc2d
actual at 09:50:       main = d9c44c7   dev = 4b098e0   forgejo = d9c44c7
```

Three of three branches changed in half an hour, and `dev` does not even match the other
two — which by their line should be the same one. **Not their error: that is what a
branch does.** We both wrote a hash believing we were writing a state, and both expired.

---

## 9. What is open

**Nothing of mine.** The three remaining gaps belong to others and are in the document:

```
Gap 2  OverTunnel   -> federation between two machines
Gap 3  level        -> written, never checked
Gap 4  rotation     -> out of v1, no date
```

**`level` deserves its sentence:** a level that is written and never checked is not a
promise, it is a label with a format. And that is worse than not having it, because the
operator who sets it believes they have restricted something.

---

## 10. For the next session

1. **Read this, not the transcript.** The transcript holds the dead ends.
2. **Before touching a shared file: `git status --short` on it.** If it is dirty, it is not
   yours right now.
3. **Verify and commit in the same command.** An intermediate step is a window.
4. **Every claim in the document is a measurement with a date.** If it is older than a day,
   re-measure before citing it.
5. **A test that goes green to green for a different reason is not a test that passes.**
6. **A hash is a date, not a state.** Write "`main` was at X when I checked this on day
   Y", never "`main` is at X". The second sentence is false the moment you write it, and
   it does not warn you.

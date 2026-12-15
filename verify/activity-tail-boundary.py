#!/usr/bin/env python3
"""Does the feed's first backwards request give it anywhere to walk?

    python3 verify/activity-tail-boundary.py <console-url> <session-id> [--limit N]

Why this exists: a session whose transcript was already long when the daemon started answers its
tail page with `hasMore: false` and `next_before_offset: null`, so the console stops there -- and it
stops CORRECTLY, because it has no cursor, and inventing one would be a second truth about where the
history begins. Measured on INFRA's session: 7.077 entries and 15 MB on disk, the console reaching
the last few dozen and nothing behind them.

Diagnosed by CODY in `odd/tasks/activity-tail-boundary.md`: `refill_activity_from_transcript` returns
early when the store already has entries, so the archive offset is never recorded and `activity_page`
answers without a cursor. This script is the reproduction, so the next change to that guard can be
checked instead of believed.

The probe is a LADDER and not a single offset, and that is the whole lesson of writing it: the first
version asked `before_offset=1` on the theory that one byte in is the start of the file. It answers
`msgs=0` even on a session whose paging works -- the first bytes are the session header, not a page --
so the script printed PASS on the broken session. A probe whose negative case cannot be told apart
from its positive one is worse than none.

`--walk` follows the cursors from the tail to the end of the history and reports how much it
reached. `--walk --reference <offset>` walks a second time from a known byte offset and compares the
oldest record each reaches: if the tail walk stops at a NEWER record, something was dropped from the
top -- the trap a wholesale window replacement produces, and the one no single page can show. That is the acceptance criterion for the fix, and specifically for the trap in option B --
«re-read the window, but at least as much as the store already holds»: re-reading less would silently
drop history from the TOP, which no single page can show. Before the fix the walk stops at the tail
page (~15 entries); after it, it must reach the beginning, and the oldest timestamp it reaches must
not be newer than it was before.

How to test the fix, and the step that decides whether the test means anything
--------------------------------------------------------------------------------
`refill_activity_from_transcript` runs on EVERY activity request, so after a restart with an empty
store the first read takes the empty-store path -- which works on both the old and the fixed binary.
A test that reads before a delta has landed passes twice and proves nothing.

  1  deploy the fixed binary
  2  restart the daemon
  3  make that session emit at least one message   <- the delta enters the store WITHOUT a frontier
  4  only then read its activity

Step 3 before step 4, always. And note what the repair does not need: the first GET after a restart
leaves the session fixed either way -- empty store plus unread deltas refills normally, and a store
with deltas and no frontier reconciles. Both end with a frontier. What only this procedure
distinguishes is WHICH branch ran, which is the difference between «it works» and «it was fixed».

"""

import json
import sys
import urllib.error
import urllib.request

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
LIMIT = "50"
for index, arg in enumerate(sys.argv[1:]):
    if arg == "--limit" and index + 1 < len(sys.argv[1:]):
        LIMIT = sys.argv[1:][index + 1]

WALK = "--walk" in sys.argv[1:]
REFERENCE = None
if "--reference" in sys.argv[1:]:
    index = sys.argv[1:].index("--reference")
    if index + 1 < len(sys.argv[1:]):
        REFERENCE = int(sys.argv[1:][index + 1])
if len(ARGS) < 2:
    print("usage: verify/activity-tail-boundary.py <console-url> <session-id> [--limit N]")
    sys.exit(2)

BASE, SESSION = ARGS[0].rstrip("/"), ARGS[1]

# Bytes into the transcript, from small to large. Any answer with messages proves the archive is
# readable; the ladder exists because the size of the file is not something this script may assume.
LADDER = (1000, 100_000, 1_000_000, 5_000_000, 10_000_000, 50_000_000, 200_000_000)


def page(query: str) -> dict:
    url = f"{BASE}/api/sessions/{SESSION}/activity?{query}"
    try:
        with urllib.request.urlopen(url) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as failure:
        return {"error": f"HTTP {failure.code}", "messages": []}
    except OSError as failure:
        return {"error": str(failure), "messages": []}


def count(reply: dict) -> int:
    return len(reply.get("messages") or [])


tail = page(f"limit={LIMIT}")
if "error" in tail:
    print(f"FAIL: the daemon did not answer ({tail['error']})")
    sys.exit(1)

print(f"  tail page            msgs={count(tail):3}  hasMore={tail.get('hasMore')}  "
      f"next={tail.get('next_before_offset')}  oldestSeq={tail.get('oldestSeq')}")

reachable = []
for offset in LADDER:
    reply = page(f"before_offset={offset}&limit={LIMIT}")
    if "error" in reply:
        continue
    if count(reply) > 0:
        reachable.append(offset)
        print(f"  before_offset={offset:<10} msgs={count(reply):3}  hasMore={reply.get('hasMore')}  "
              f"next={reply.get('next_before_offset')}")

if not reachable:
    print("  the ladder found nothing older", end="")

def walk(start: dict) -> tuple[int, int, str]:
    """Follow the cursors from one page to the end, and report pages, entries and oldest stamp.

    The oldest stamp is the number that matters. A replacement in the refill that covers less than
    the store holds drops history from the TOP of what the reader can reach, and no single page
    shows it -- only a walk compared against a reference walk does.
    """
    cursor = start.get("next_before_offset")
    total = count(start)
    pages = 1
    oldest = ""
    while isinstance(cursor, int) and cursor > 0 and pages < 400:
        reply = page(f"before_offset={cursor}&limit={LIMIT}")
        if "error" in reply or count(reply) == 0:
            break
        total += count(reply)
        pages += 1
        stamps = [m.get("at") for m in reply.get("messages") or [] if isinstance(m, dict) and m.get("at")]
        if stamps:
            oldest = min(stamps)
        cursor = reply.get("next_before_offset")
    return pages, total, oldest


if WALK:
    pages, total, oldest_at = walk(tail)
    print(f"  walk from tail       pages={pages:3}  entries={total:5}  oldest_at={oldest_at}")

    if REFERENCE is not None:
        reference_page = page(f"before_offset={REFERENCE}&limit={LIMIT}")
        ref_pages, ref_total, ref_oldest = walk(reference_page)
        print(f"  walk from {REFERENCE:<9} pages={ref_pages:3}  entries={ref_total:5}  oldest_at={ref_oldest}")
        # The comparison, and the reason for it: the reference walk starts further back, so it can
        # see history the tail walk may have lost. A tail walk that stops at a NEWER stamp has
        # dropped something from the top -- the trap a wholesale window replacement can produce.
        if oldest_at == "" or ref_oldest == "":
            # Saying «nothing was lost» here would be a conclusion nobody measured: one of the two
            # walks reached no dated record, so there is nothing to compare. Said plainly instead.
            print("  the comparison cannot run: the tail walk reached no dated record")
        elif oldest_at > ref_oldest:
            print("\nFAIL: the tail walk stops at a newer record than the reference walk, so history")
            print("      was dropped from the top: the refill replaced a window that did not cover")
            print("      everything the store already held.")
            sys.exit(1)
        else:
            print("  the tail walk loses nothing the reference walk can see")

walkable = tail.get("hasMore") is True and isinstance(tail.get("next_before_offset"), int)

if walkable:
    print("\n\nPASS: the tail page hands the console a cursor, so older pages are reachable.")
    sys.exit(0)

if not reachable:
    print(" and the archive answers nothing either.")
    print("\nPASS: the tail page says «nothing older» and the archive agrees, so nothing is hidden.")
    sys.exit(0)

print("\n\nFAIL: the tail page says «nothing older» (`hasMore: false`, no cursor) while the archive")
print(f"      still answers at {reachable[0]:,} bytes. History the console cannot reach, and no")
print("      client-side change can fix it: the walk needs a cursor the daemon did not give.")
print("      The guard in `refill_activity_from_transcript` returns before the archive offset is")
print("      recorded -- odd/tasks/activity-tail-boundary.md.")
sys.exit(1)

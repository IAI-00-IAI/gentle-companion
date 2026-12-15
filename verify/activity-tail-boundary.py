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

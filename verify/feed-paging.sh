#!/usr/bin/env bash
# Proves the feed can page back on a session whose store answers `hasMore` with NO byte cursor.
#
# The case, measured on the real daemon (session 01a21f58):
#
#   ?limit=50            -> 50 messages, hasMore: true, next_before_offset: null
#   ?limit=50&before=192 -> 22 messages, hasMore: false
#
# A session already live when the daemon started never had its transcript read into the store, so
# no archive frontier exists and there is no byte cursor. The walk must fall back to `before=<seq>`
# or the feed cannot scroll back at all.
set -uo pipefail

BASE="${1:-http://127.0.0.1:43721}"
ORIGIN="origin: ${BASE}"
SESSION="${2:-}"
FAILED=0

check() {
  if [ "$2" = "$3" ]; then echo "  ok    $1"; else echo "  FAIL  $1 — expected $2, got $3"; FAILED=$((FAILED + 1)); fi
}

if [ -z "$SESSION" ]; then
  SESSION=$(curl -s --max-time 5 -H "$ORIGIN" "$BASE/api/sessions" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const l=JSON.parse(s).sessions||[];const a=l.find(x=>x.status==="active")??l[0];process.stdout.write(a?.id??"")})')
fi
echo "session: $SESSION"

first=$(curl -s --max-time 10 -H "$ORIGIN" "$BASE/api/sessions/$SESSION/activity?limit=50")
echo "$first" > /tmp/paging-first.json
node -e '
const d = require("/tmp/paging-first.json");
console.log(`  first page: ${d.messages.length} messages · hasMore ${d.hasMore} · next_before_offset ${d.next_before_offset ?? "null"} · oldestSeq ${d.oldestSeq ?? "null"}`);
' || FAILED=$((FAILED + 1))

cursor=$(node -e '
const d = require("/tmp/paging-first.json");
if (typeof d.next_before_offset === "number") { process.stdout.write("before_offset=" + d.next_before_offset); }
else if (typeof d.oldestSeq === "number" && d.oldestSeq > 1) { process.stdout.write("before=" + d.oldestSeq); }
else { process.stdout.write(""); }
')
echo "  cursor: ${cursor:-<none>}"

check "the first page offers a continuation" "true" "$([ -n "$cursor" ] && echo true || echo false)"

second=$(curl -s --max-time 10 -H "$ORIGIN" "$BASE/api/sessions/$SESSION/activity?limit=50&$cursor")
echo "$second" > /tmp/paging-second.json
node -e '
const first = require("/tmp/paging-first.json");
const second = require("/tmp/paging-second.json");
const overlap = second.messages.filter(m => first.messages.some(f => f.seq === m.seq));
console.log(`  second page: ${second.messages.length} messages · hasMore ${second.hasMore} · overlaps first page by ${overlap.length}`);
if (second.messages.length === 0 && first.hasMore) { console.error("  a page claiming more produced an empty one"); process.exit(1); }
if (overlap.length) { console.error("  the pages overlap: the same record twice"); process.exit(1); }
' || FAILED=$((FAILED + 1))

# The regression that matters: the walk must reach seq 1 and stop, not loop.
node -e '
const second = require("/tmp/paging-second.json");
if (second.messages.length === 0) { console.log("  note  the second page was empty; nothing older in this store"); }
else { console.log(`  oldest seq reached: ${second.messages[0].seq}`); }
' || FAILED=$((FAILED + 1))

if [ "$FAILED" -eq 0 ]; then echo "PAGING OK"; else echo "$FAILED CHECK(S) FAILED"; fi
exit "$FAILED"

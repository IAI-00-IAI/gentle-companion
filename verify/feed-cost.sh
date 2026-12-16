#!/usr/bin/env bash
# Measures the feed: DOM nodes per entry and frame time with the feed full.
#
#   verify/feed-cost.sh [entries]
#
# Headless Chrome over CDP against the built bundle, served with fixtures like feed-keys.sh.
# The number of entries defaults to the feed's cap (300, MAX_ENTRIES in ui/src/lib/activity.ts);
# pass another count to compare.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENTRIES="${1:-300}"
STATE=$(mktemp -d /tmp/feedcost.XXXXXX)
PIDFILE="$STATE/server.pid"
CHROME_PID=""
FAILED=0

cleanup() {
  [ -f "$PIDFILE" ] && { kill "$(cat "$PIDFILE")" 2>/dev/null; wait "$(cat "$PIDFILE")" 2>/dev/null; }
  [ -n "$CHROME_PID" ] && { kill "$CHROME_PID" 2>/dev/null; sleep 0.3; }
  rm -rf "$STATE" 2>/dev/null || true
}
trap cleanup EXIT

node "$ROOT/verify/fixture-server.mjs" "$ROOT/server/web-dist" 48952 "$ENTRIES" >"$STATE/server.log" 2>&1 &
echo $! >"$PIDFILE"
for _ in $(seq 1 80); do
  curl -sf --max-time 1 http://127.0.0.1:48952/api/sessions >/dev/null 2>&1 && break
  sleep 0.25
done
echo "serving $ROOT/server/web-dist on 48952 with $ENTRIES entries"

CHROME=$(command -v chromium chromium-browser google-chrome 2>/dev/null | head -1)
if [ -z "$CHROME" ]; then
  echo "no chromium: cannot measure the feed in a browser"
  exit 2
fi

"$CHROME" --headless=new --remote-debugging-port=48940 --no-sandbox \
  --disable-gpu --user-data-dir="$STATE/chrome" about:blank >"$STATE/chrome.log" 2>&1 &
CHROME_PID=$!
for _ in $(seq 1 80); do
  curl -sf --max-time 1 http://127.0.0.1:48940/json/version >/dev/null 2>&1 && break
  sleep 0.25
done

CDP=http://127.0.0.1:48940 node "$ROOT/verify/feed-cost.mjs" "http://127.0.0.1:48952" || FAILED=$((FAILED + 1))

if [ "$FAILED" -eq 0 ]; then echo "FEED COST MEASURED"; else echo "FEED COST FAILED"; fi
exit "$FAILED"

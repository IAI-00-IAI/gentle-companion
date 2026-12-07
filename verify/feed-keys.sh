#!/usr/bin/env bash
# Proves Page Up / Page Down move the feed with the focus in the composer.
#
# Headless Chrome over CDP, because the bug is about focus and the wheel: no unit test can show
# that a keypress reaches the feed instead of the textarea. Nothing here is setsid: the trap kills
# the daemon and the browser, and the exe is checked for `(deleted)` before any measurement.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE=$(mktemp -d /tmp/feedkeys.XXXXXX)
PIDFILE="$STATE/server.pid"
CHROME_PID=""
FAILED=0

cleanup() {
  [ -f "$PIDFILE" ] && { kill "$(cat "$PIDFILE")" 2>/dev/null; wait "$(cat "$PIDFILE")" 2>/dev/null; }
  [ -n "$CHROME_PID" ] && kill "$CHROME_PID" 2>/dev/null
  rm -rf "$STATE"
}
trap cleanup EXIT

# The built bundle is what ships, so it is what gets driven. A fresh daemon has no sessions --
# they are registered by a live Pi over the bridge -- so the fixtures come from a static server
# that answers the same shapes the page asks for.
node "$ROOT/verify/fixture-server.mjs" "$ROOT/server/web-dist" 48951 >"$STATE/server.log" 2>&1 &
echo $! >"$PIDFILE"
for _ in $(seq 1 80); do
  curl -sf --max-time 1 http://127.0.0.1:48951/api/sessions >/dev/null 2>&1 && break
  sleep 0.25
done
echo "serving $ROOT/server/web-dist on 48951"

CHROME=$(command -v chromium chromium-browser google-chrome 2>/dev/null | head -1)
if [ -z "$CHROME" ]; then
  echo "no chromium: cannot prove the keyboard in a browser"
  exit 2
fi

"$CHROME" --headless=new --remote-debugging-port=48939 --no-sandbox \
  --disable-gpu --user-data-dir="$STATE/chrome" about:blank >"$STATE/chrome.log" 2>&1 &
CHROME_PID=$!
for _ in $(seq 1 80); do
  curl -sf --max-time 1 http://127.0.0.1:48939/json/version >/dev/null 2>&1 && break
  sleep 0.25
done

node "$ROOT/verify/feed-keys-cdp.mjs" "http://127.0.0.1:48951" || FAILED=$((FAILED + 1))
# Keep the browser and server up briefly when asked, so the geometry can be inspected by hand.
if [ "${KEEP_OPEN:-0}" = "1" ]; then
  echo "KEEP_OPEN=1: serving on 48951, cdp on 48939; ctrl-c to stop"
  read -r _ || true
fi

if [ "$FAILED" -eq 0 ]; then echo "FEED KEYS OK"; else echo "FEED KEYS FAILED"; fi
exit "$FAILED"

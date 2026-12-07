#!/usr/bin/env bash
# End-to-end proof of the invitation contract against a real daemon.
#
# Every refusal here is provoked, never simulated: the daemon itself issues the invitation,
# the daemon itself refuses the bad ones, and each case checks that the message names the
# right reason. That is the difference ORQ asked for (spec S5): a fixture written to mirror
# the implementation proves only that the implementation can read itself.
#
# No setsid: `trap` kills the child on exit, and the pid file is checked before every
# measurement, because a daemon whose exe was replaced keeps answering with the old code.
set -uo pipefail

BIN="$(dirname "$0")/../server/target/release/gentle-companion-server"
BIN=$(readlink -f "$BIN")
HOME_DIR=$(mktemp -d /tmp/invite-e2e.XXXXXX)
PIDFILE="$HOME_DIR/pid"
FAILED=0

cleanup() {
  if [ -f "$PIDFILE" ]; then
    local pid
    pid=$(cat "$PIDFILE")
    kill "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  fi
  rm -rf "$HOME_DIR"
}
trap cleanup EXIT

export PI_COMPANION_HOME="$HOME_DIR"
export PI_COMPANION_ADMIN_ADDR=127.0.0.1:48921
export PI_COMPANION_DEVICE_ADDR=127.0.0.1:48922
export PI_COMPANION_FEDERATION_ADDR=127.0.0.1:48924

# The tunnel key, shaped as `tailcat` writes it -- the INPUT the daemon reads, not a document
# built to match what the code expects. Without it the daemon refuses to issue at all, which is
# the other 503 and a real state worth seeing.
mkdir -p "$HOME_DIR/tailcat"
cat >"$HOME_DIR/tailcat/default.private.json" <<'TUNNEL'
{"Private":"privkey:0000000000000000000000000000000000000000000000000000000000000001","Public":{"ServerPublic":"nodekey:53d80d8178568be853d80d8178568be853d80d8178568be853d80d8178568be8"}}
TUNNEL

"$BIN" >"$HOME_DIR/log" 2>&1 &
echo $! >"$PIDFILE"

for _ in $(seq 1 60); do
  if curl -sf --max-time 1 -H 'origin: http://127.0.0.1:48921' \
       http://127.0.0.1:48921/api/federation/identity >/dev/null 2>&1; then break; fi
  sleep 0.25
done

echo "exe: $(readlink /proc/$(cat "$PIDFILE")/exe)"
EXE=$(readlink /proc/$(cat "$PIDFILE")/exe 2>/dev/null)
case "$EXE" in
  *deleted*)
    echo "REFUSING: the daemon is running a deleted executable"
    exit 1
    ;;
esac

ORIGIN='origin: http://127.0.0.1:48921'
API=http://127.0.0.1:48921/api/federation/invite

check() { # name expected actual
  if [ "$2" = "$3" ]; then
    echo "  ok    $1"
  else
    echo "  FAIL  $1 — expected $2, got $3"
    FAILED=$((FAILED + 1))
  fi
}

echo
echo "== the daemon issues =="
code=$(curl -s --max-time 5 -H "$ORIGIN" "$API" -o "$HOME_DIR/invite.json" -w '%{http_code}')
check "GET invite is 200" 200 "$code"
node -e '
const d=require("'"$HOME_DIR"'/invite.json");
const problems=[];
for (const k of ["kind","version","label","signingPublicKey","transportKey","issuedAt","expiresInHours","fingerprint"]) {
  if (!(k in d)) problems.push("missing "+k);
}
if (d.kind!=="gentle-companion/invite") problems.push("kind is "+d.kind);
if (d.version!==1) problems.push("version is "+d.version);
if (d.expiresInHours!==24) problems.push("lifetime is "+d.expiresInHours);
if (/privkey:/i.test(JSON.stringify(d))) problems.push("the invitation carries a private key");
if (problems.length) { console.error(problems.join("; ")); process.exit(1); }
console.log("  ok    the document has the nine fields render_invite writes");
' || FAILED=$((FAILED + 1))

echo
echo "== accepting the invitation registers the peer =="
node -e 'const d=require("'"$HOME_DIR"'/invite.json");process.stdout.write(JSON.stringify({invitation:d,label:"e2e-peer"}))' > "$HOME_DIR/import.json"
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/import.json" "$API" -o "$HOME_DIR/peer.json" -w '%{http_code}')
check "POST invite is 201" 201 "$code"
node -e '
const p=require("'"$HOME_DIR"'/peer.json");
if (p.label!=="e2e-peer") { console.error("label is "+p.label); process.exit(1); }
console.log("  ok    the label this side chose is the one stored");
' || FAILED=$((FAILED + 1))

echo
echo "== the same invitation again is a conflict, with the fingerprint =="
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/import.json" "$API" -o "$HOME_DIR/dup.json" -w '%{http_code}')
check "second import is 409" 409 "$code"
node -e '
const b=require("'"$HOME_DIR"'/dup.json");
const fp=require("'"$HOME_DIR"'/invite.json").fingerprint;
if (!/already registered/.test(b.error||"")) { console.error("sentence: "+b.error); process.exit(1); }
if (!(b.error||"").includes(fp)) { console.error("the sentence does not name the fingerprint"); process.exit(1); }
console.log("  ok    the 409 sentence names the fingerprint that already exists");
' || FAILED=$((FAILED + 1))
count=$(curl -s --max-time 5 -H "$ORIGIN" http://127.0.0.1:48921/api/federation/peers | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).peers.length))')
check "the registry still holds one peer, so the refusal left no litter" 1 "$count"

echo
echo "== an expired document is refused, and says by how much =="
node -e '
const d=require("'"$HOME_DIR"'/invite.json");
d.issuedAt=new Date(Date.now()-26*3600000).toISOString();
process.stdout.write(JSON.stringify({invitation:d}))
' > "$HOME_DIR/expired.json"
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/expired.json" "$API" -o "$HOME_DIR/exp.json" -w '%{http_code}')
check "expired is 400" 400 "$code"
node -e '
const b=require("'"$HOME_DIR"'/exp.json");
if (!/expired/i.test(b.error||"")) { console.error("sentence: "+b.error); process.exit(1); }
if (b.field!=="issuedAt") { console.error("field: "+b.field); process.exit(1); }
console.log("  ok    names issuedAt and says it expired");
' || FAILED=$((FAILED + 1))

echo
echo "== a fingerprint that does not hash to its key is refused, naming both =="
node -e '
const d=require("'"$HOME_DIR"'/invite.json");
d.fingerprint="0000000000000000000000000000000000000000000000000000000000000000";
process.stdout.write(JSON.stringify({invitation:d}))
' > "$HOME_DIR/mismatch.json"
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/mismatch.json" "$API" -o "$HOME_DIR/mm.json" -w '%{http_code}')
check "fingerprint mismatch is 400" 400 "$code"
node -e '
const b=require("'"$HOME_DIR"'/mm.json");
const declared="0000000000000000000000000000000000000000000000000000000000000000";
const real=require("'"$HOME_DIR"'/invite.json").fingerprint;
if (b.field!=="fingerprint") { console.error("field: "+b.field); process.exit(1); }
if (!(b.error||"").includes(declared)) { console.error("does not name the declared one"); process.exit(1); }
if (!(b.error||"").includes(real)) { console.error("does not name the computed one: "+b.error); process.exit(1); }
console.log("  ok    the sentence carries both fingerprints, declared and computed");
' || FAILED=$((FAILED + 1))

echo
echo "== a document missing its key is refused, naming the field =="
node -e '
const d=require("'"$HOME_DIR"'/invite.json");
delete d.signingPublicKey;
process.stdout.write(JSON.stringify({invitation:d}))
' > "$HOME_DIR/malformed.json"
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/malformed.json" "$API" -o "$HOME_DIR/mf.json" -w '%{http_code}')
check "malformed is 400" 400 "$code"
check "it names signingPublicKey" signingPublicKey \
  "$(node -e 'console.log(require("'"$HOME_DIR"'/mf.json").field)')"

echo
echo "== text that is not a document at all =="
# The UI parses before sending, so this one is the console's own refusal. What the daemon does
# with it is checked anyway: sending raw text as `invitation` is the defect the parser prevents.
printf '{"invitation":"hola Ricardo"}' > "$HOME_DIR/prose.json"
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data @"$HOME_DIR/prose.json" "$API" -o "$HOME_DIR/pr.json" -w '%{http_code}')
check "raw text is refused" 400 "$code"
node -e '
const b=require("'"$HOME_DIR"'/pr.json");
// This is exactly the misleading message the console-side parser exists to avoid: it blames
// `signingPublicKey`, a field the reader never saw, because the daemon decoded nothing.
console.log("  note  the daemon answers: "+(b.error||"").slice(0,60)+"… (field: "+b.field+")");
' || FAILED=$((FAILED + 1))

echo
echo "== a code is issued for one operation, and says which =="
# This is the half the console performs. Redemption lives on the device surface behind a device
# token, and is covered by the server's own tests; asserting it here would mean forging a device
# session to re-test the daemon, not to test this screen.
issue_code() {
  curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
    --data "{\"operation\":\"$1\"}" http://127.0.0.1:48921/api/federation/authorize
}

for op in invite accept remove; do
  CODE_JSON=$(issue_code "$op")
  CODE=$(printf '%s' "$CODE_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(String(j.code??""))})')
  check "'$op' issues a code" "true" "$([ -n "$CODE" ] && echo true || echo false)"
  check "'$op' code is XXXX-XXXX" "true" "$(printf '%s' "$CODE" | grep -Eq '^[A-Z0-9]{4}-[A-Z0-9]{4}$' && echo true || echo false)"
  check "'$op' names its operation" "$op" \
    "$(printf '%s' "$CODE_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).operation)))')"
  check "'$op' carries an expiry in seconds" "true" \
    "$(printf '%s' "$CODE_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const n=Number(j.expiresAt);process.stdout.write(String(n>1e9 && n<4e9))})')"
done

# Two codes must not be the same code: the counter is per issuance, not per operation.
A=$(issue_code invite | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).code))')
B=$(issue_code invite | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).code))')
check "two invitations get two codes" "true" "$([ "$A" != "$B" ] && echo true || echo false)"

echo
echo "== an operation the daemon does not know is refused at issue time =="
code=$(curl -s --max-time 5 -H "$ORIGIN" -H 'content-type: application/json' -X POST \
  --data '{"operation":"promote"}' http://127.0.0.1:48921/api/federation/authorize -o "$HOME_DIR/badop.json" -w '%{http_code}')
check "an unknown operation is 400" 400 "$code"
# The 400 body is plain text here, not JSON: this route answers with the sentence alone.
if grep -q "invite, accept, remove" "$HOME_DIR/badop.json"; then
  echo "  ok    and it lists the three that exist"
else
  echo "  FAIL  the sentence does not name the three: $(cat "$HOME_DIR/badop.json")"
  FAILED=$((FAILED + 1))
fi

echo
if [ "$FAILED" -eq 0 ]; then echo "ALL CHECKS PASSED"; else echo "$FAILED CHECK(S) FAILED"; fi
exit "$FAILED"

#!/usr/bin/env python3
"""The `endpoint` contract of POST /api/federation/invite, in four cases.

    python3 verify/import-endpoint-contract.py <admin-url> <data-home>

Written because the defect it pins was found by measuring, not by reading: `endpoint: ""` in the
body meant «there is none» and overwrote a good address the invitation carried. The distinction the
route has to keep is the one this repo keeps getting wrong —

    field ABSENT   «I am not saying»   -> use the document's
    field ""       «there is none»     -> must ALSO fall back, because on a create there is
                                          nothing to erase: the peer is being made

An invitation cannot be fetched from a daemon without a tunnel key (it answers «an invitation needs
this daemon's transport key»), so the document is built here. Its `fingerprint` is the sha256 of the
signing key, which is what `parse_invite` verifies; the script checks that against a known pair
before trusting anything it measures.
"""

import hashlib
import json
import os
import subprocess
import sys
import datetime

ADMIN = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:43801"
HOME = sys.argv[2] if len(sys.argv) > 2 else "/tmp/pinto-contract"

# Known pair, so a wrong assumption about the fingerprint shows up here and not as four failures.
KNOWN_KEY = "ab" * 32
KNOWN_FP = "9a2db2e23f1504cd056606553ac049c5e718e8f9ce9233876df1a7a1821af885"
if hashlib.sha256(bytes.fromhex(KNOWN_KEY)).hexdigest() != KNOWN_FP:
    sys.exit("the fingerprint is not sha256 of the key: fix this before believing any result")


def document(key_hex, endpoint):
    return {
        "kind": "gentle-companion/invite",
        "version": 1,
        "label": "Emisor",
        "signingPublicKey": key_hex,
        "transportKey": "nodekey:" + "cd" * 32,
        "address": "tcp" + "A" * 43,
        "endpoint": endpoint,
        "issuedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "expiresInHours": 1,
        "fingerprint": hashlib.sha256(bytes.fromhex(key_hex)).hexdigest(),
    }


def post(body):
    out = subprocess.run(
        ["curl", "-s", "-w", "\n%{http_code}", "-X", "POST", ADMIN + "/api/federation/invite",
         "-H", "content-type: application/json", "-d", json.dumps(body)],
        capture_output=True, text=True).stdout.rsplit("\n", 1)
    return out[1], out[0]


def stored(fingerprint):
    path = os.path.join(HOME, "peers", fingerprint, "meta.json")
    if not os.path.exists(path):
        return "NOT REGISTERED"
    return repr(json.load(open(path))["endpoint"])


GOOD = "http://10.0.0.1:43724"
OTHER = "http://10.0.0.9:43724"

cases = [
    ("doc carries one, body absent  -> the document's", "1", document("11" * 32, GOOD), {}, GOOD),
    ("doc carries none, body absent -> none (the ricardoHP case)", "2", document("22" * 32, None), {}, None),
    ("doc carries one, body another -> the body wins", "3", document("33" * 32, GOOD), {"endpoint": OTHER}, OTHER),
    ("doc carries one, body empty   -> the document's, NOT erased", "4", document("44" * 32, GOOD), {"endpoint": ""}, GOOD),
]

failures = 0
for label, tag, doc, extra, expected in cases:
    body = {"invitation": doc, **extra}
    code, response = post(body)
    got = stored(doc["fingerprint"])
    ok = code == "201" and got == repr(expected)
    print(f"  {'ok  ' if ok else 'FAIL'}  {label}")
    print(f"        http {code} · stored {got} · expected {repr(expected)}")
    if not ok:
        failures += 1
        if code != "201":
            print(f"        response: {response[:200]}")

print()
print("PASS: the four cases hold" if failures == 0 else f"FAIL: {failures} case(s)")
sys.exit(0 if failures == 0 else 1)

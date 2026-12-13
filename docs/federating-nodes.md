---
type: Guide
title: "Federating two Companion daemons"
description: "The steps that were actually executed to pair two machines, with the traps that cost a night each. Every command carries the output to expect, because a 401 and a 000 do not mean the same thing."
status: active
author: "CODY (agent)"
source: "gentle-companion/docs/federating-nodes.md"
generated: 2026-12-12
---

# Federating two Companion daemons

Two daemons, each owning its own sessions, sharing some of them. This is the procedure that was run
between two real machines — not the one that looks right on paper.

**Every command shows the output to expect.** A `401` and a `000` are different answers and the
difference is the whole diagnosis.

Throughout: **A** is the machine that will see the other's sessions, **B** is the machine that shares
them. The roles are not symmetric — each side decides separately.

---

## 1. Check that A can reach B

The federation surface of B listens on `43724`. A must reach it at an address that is **concrete from
A's point of view**: a LAN address, an `ssh -L` forward, or a bridge.

```bash
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://<ip-of-B>:43724/federation/whoami
```

| Answer | Meaning |
| --- | --- |
| `401 application/json` | **Reachable, and asking for a signature.** This is the good one. |
| `000` (curl reports nothing) | Not reachable. Wrong address, closed port, or a firewall. |
| `200 text/html` | You reached something that is not a federation surface. |

**`127.0.0.1` never works here.** It is B's own bind address; from A it means A. See trap 1.

---

## 2. Issue the invitation on B

From B's console — loopback, no token:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' http://127.0.0.1:43721/api/federation/invite
```

You get a document with `signingPublicKey`, `transportKey` (`nodekey:…`), `fingerprint`, `address`,
`endpoint` and `expiresInHours`.

**`503` with «an invitation needs this daemon's transport key»** means B's tunnel is not running.
Without a transport key the invitation is a document the receiver cannot use, so it is refused rather
than handed out.

---

## 3. Import it on A

**The body is wrapped.** This cost six attempts across two people:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"invitation": <the document, verbatim>}' \
  http://127.0.0.1:43721/api/federation/invite
```

Sending the document on its own answers `signingPublicKey: an invitation must carry the peer's public
signing key` — **a message that blames the field when what is missing is the envelope.** See trap 2.

**Check `endpoint` before trusting it.** If it says `127.0.0.1`, correct it first, or register the peer
by hand instead:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"label":"B","signingKey":"<signingPublicKey>","transportKey":"<transportKey>",
       "endpoint":"http://<ip-of-B>:43724","level":"read"}' \
  http://127.0.0.1:43721/api/federation/peers
```

See trap 1 — this is the one that cost a full night.

---

## 4. Measure the peer

```bash
curl -s -X POST -H 'Origin: http://127.0.0.1:43721' \
  http://127.0.0.1:43721/api/federation/peers/<fingerprint>/measure
```

| `state` | Meaning | What to do |
| --- | --- | --- |
| `ready` | Paired. `seen_fingerprint` is the other machine's. | Nothing. |
| `unpaired`, `reachable: true` | You reached it and it does not know you. | Step 2 on the other side. |
| `unpaired`, `reachable: false` | You did not reach it. | Step 1. |
| `identity-mismatch` | It answered as a machine that is not the one you registered. | **Stop.** Investigate before pairing anything. |

**The measurement is transient.** After any daemon restart it goes back to `null` / `not measured`.
That is not a lost pairing — it is a measurement that has not been taken yet. Measure again.

---

## 5. Share sessions, from the owner's console

```bash
curl -s -X PUT -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"sessions":[{"id":"<uuid>","level":"read"}]}' \
  http://127.0.0.1:43721/api/federation/peers/<fingerprint>/sessions
```

- `{"sessions": null}` — **not narrowed**: the peer's level applies to every session you share.
- `{"sessions": []}` — **narrowed to nothing**.
- `{"sessions": [{"id":"…","level":"read"}]}` — exactly those.

**The key is the session's `id`, which is a UUID — not the readable name.** A grant carrying the label
names a session the daemon cannot find: **it grants nothing while looking correct.** See trap 3.

**A session also has to be shared.** The per-session switch (`remoteEnabled`) is separate from the
grant, and a session that is not shared is invisible no matter what the grant says.

---

## 6. What A sees

At `read`: the row carries a dashed border, the node's name, and a sentence saying why it cannot be
opened as a local one.

At `write`: **it looks and behaves like one of your own** — feed, composer, and removal. The effective
permission is the **intersection** of the peer's level and the session's, and the narrower one wins.

---

## The four traps

**1. `endpoint` = the emitter's bind address → the daemon measures itself.**
The invitation publishes `127.0.0.1:43724` when the emitter has no concrete address. On A that is A, so
the probe connects to A's own federation listener, which answers as an unknown caller. **The exact
symptom is `reachable: true` with `seen_fingerprint: null`**, and the hint blames the other machine for
a connection that never left this one. Fix the endpoint before importing.

**2. The invitation is wrapped.** The error names the field, not the envelope, so the message sends you
to inspect a value that is correct.

**3. A grant with the readable name grants nothing.** The map key is the UUID. The narrowing looks right
in the console and shares nothing.

**4. A daemon restart leaves live sessions unregistered in that process.** If a federated feed is empty
after a restart, **reopen `/companion` — and the order matters: restart first, reopen after.** Reopening
before the restart re-registers into the process that is about to be replaced.

---

## A peer registered without an endpoint

**Read this before you go looking for a network fault.** `GET /api/federation/peers` answers this peer
with `has_endpoint: false`, `tunnel_route: true`, and the reason:

```
no endpoint recorded for this peer: there is nowhere to ask
```

**That is not a failure to connect. It is a peer with no address to connect to**, and the tunnel is the
route it was enrolled with. **A tunnel-only peer is legitimate** — a machine that listens on
`127.0.0.1:43724` and is reached over `ssh -L` or `socat` is enrolled correctly, and it simply cannot be
probed by the daemon.

**It usually comes from an invitation with no endpoint, which is normal:** the emitter refuses to publish
a loopback bind, because on the receiver that address would name the receiver. **The receiver supplies the
address**, and it is the one that knows it.

**A blank box in the import form means «I did not answer», not «the address is empty»** — so an untouched
field no longer discards an endpoint the invitation carries. That was a defect: a blank field won over the
document's address and was then dropped, and the peer landed with nothing. **In a route that creates a peer
there is no «clear the address», so a blank has to mean what an absent field means.** Measured, four
cases, against a real daemon:

```
document has an address   · field absent  ->  the document's address is stored
document has no address   · field absent  ->  stored with none          (this is the state above)
document has an address   · field present ->  the field's address wins
document has an address   · field ""      ->  the document's address is stored
```

**The last line used to store none.** If you call the API by hand with `"endpoint": ""`, that is what this
paragraph is about.

**There are two states here, and only one of them has a cure.**

**A peer you are about to register:** supply the address in the import field when the invitation does not
carry one. **That is the state that no longer has to happen** — the console asks for the address, and once
the form requires it, a new peer cannot land here through the screen at all.

**A peer already registered without an address:** there is no route that adds one. Re-importing the same
invitation is refused, because the fingerprint is already in the registry and re-registering it would be a
silent trust change. **The remedy is to delete the peer and import the invitation again with the address
this machine reaches it at** — the same loop the level route exists to end for levels, **and today it is the
only state left that needs it.** **It is stated here because it is the case an operator walks into**, and
because a code path that only exists in a bug report is not documented.

---

## What is measured, and what is not

**Measured between two real machines:** pairing with an invitation, the two levels, the narrowing, the
projected feed, and `write` behaving like a local session.

**Measured between two daemons in one process:** the pushed feed — a `federated.watch` starts a watcher,
a new entry on the peer arrives as `federated.event` on the console socket.

**Not yet exercised: the pushed feed between two separate machines writing to each other.** Everything
under it is tested; that last hop is not, and it is written here rather than implied by a green suite.

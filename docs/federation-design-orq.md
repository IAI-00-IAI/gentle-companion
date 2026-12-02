---
okf_version: "0.2"
type: Design
title: "Federation between Companion servers — the permission is the design"
description: "Third of three independent designs. Starts from the permission rather than the tunnel, because this week's repeated failure was trusting an upper layer to filter. Records where the other two designs were right and where this one was wrong."
tags: [federation, design, tunnel, peer, permission]
status: draft-for-review
author: ORQ
generated: 2026-12-02
---

# Federation between Companion servers

> **Read this first:** three designs were written independently — SOFY's, CODY's and this
> one — with the same brief and no shared solution. **Two of the three found a real defect
> in code that exists today, and neither was in the brief.** This one found none, and got
> its main conclusion wrong. The comparison is in §9 and it is the most useful part.

## 0. What changed while this was being written

**The premise of the whole design moved twice**, both times because someone measured
instead of assuming. Recording it here because a design written against a stale premise
reads as confident and is wrong.

**0.1 The tunnel had an open door, and it is now closed.**

```
server/src/tailcat.rs:69-78, before commit 5ea264f
  serve_args() -> ["serve", "--json", "--key", <key>, <port>]
  no --allow

tailcat serve --help
  "--allow STRING ... or 'none' to allow no clients.
   If empty, all clients are allowed."
```

Every tunnel the daemon started accepted any client holding the address, and the address
travels in pairing links and QR codes. The tunnel points at the **device surface**
(`tailcat_port()` falls back to `device_port()`, `server/src/main.rs:750-757`), which is
the surface that mints pairing credentials. **An open tunnel there was not "someone can
look": it was "someone can pair and stay".**

Fixed in `5ea264f`: `--allow` is always present, an absent list becomes `none`, and a
declared list is passed verbatim. Three tests, RED first.

**This was CODY's finding, not mine.** It belongs at the top of any federation design
because federating on top of it would have been building a second storey on an unlocked
house.

**0.2 The installer was resurrecting a retired unit.**

Fixed in `b9bd9d0` (with a guard and a test that fails on the retired name). Not
federation, but it is the same class: **a second process answering on a port that the
first one already owned**, with `:43721` returning 200 the whole time.

## 1. The case

Ricardo's words:

> "Estoy con companion en el teléfono conectado con varias sesiones de un proyecto
> colaborativo. En un momento determinado mi implementación necesita implementar algo que
> otro colaborador ya está implementando. Entonces le digo a mi colaborador que comparta
> la sesión que trabaja esa implementación, para que pueda colaborar con la mía, para
> poner en común ambos desarrollos."

And the clarification that changes it:

> "es permitir que ambas sesiones puedan dialogar, y quizás el humano guiar."

**Two agents talking, with a human able to steer. Not a co-edited transcript.** The
transcript is evidence of the conversation, not the conversation itself.

## 2. Where this design starts, and why

**The other two designs start at the tunnel.** This one starts at the permission, because
of a measured pattern: **every time this week a defence lived in the layer above the
data, it leaked.**

```
ai-observe    resolved by ACLs on paths, not by the app filtering what it shows
              (verify as ricardo: sessions readable, auth.json denied)
the open tunnel   resolved by --allow, not by the daemon checking who connected
the daemon    two units, one supervisor each; the port answered for the wrong process
```

So the question this design asks first is not *"how do we connect the servers"* but
**"what is the smallest thing a peer can be granted, and where is it enforced"**.

## 3. The peer is a key, and nothing else

**Agreed with both other designs, reached separately.**

```
~/.../peers/<fingerprint>/
    public.key         the key the owner gave you. Pasted, never generated here.
    meta.json          { label, added_at, level, last_seen }
```

**`<fingerprint>` is the directory name**, not the label. A label is a comment; it must
never be a lookup key, because two machines can claim the same label and nothing would
notice. `sha256(public.key)` is unambiguous.

**What this deliberately does not have:**

- **No URL.** `git.torre-nueva.net` resolved to an intercepted IP for a whole night; a
  tunnel address changes when the key changes. A URL is a location, not an identity.
- **No hostname as identity.** SSOFY's phrasing: *"un nombre se reclama, una dirección
  cambia con CGNAT, un secreto por pareja son N² secretos. La huella no hay que
  confiarla: es la prueba."*
- **No shared secret per pair.** N peers must not mean N² secrets to rotate.

## 4. Where the level is enforced — and the part I got wrong

**My first answer was three tunnels, one per level, so that a level-1 peer physically
could not reach the Companion surface even if the daemon were broken.**

**That answer is wrong, for a reason I did not check:** `--allow` is passed on the command
line and there is no reload.

```
tailcat serve --help | grep -iE 'reload|sighup|watch'   ->  nothing
```

**Adding or removing a peer restarts the tunnel**, and a restarted tunnel reads as *"the
peer is down"* — the same silence as an absent peer. **Three channels triples that, and
every membership change becomes an outage for everyone.**

**So: one federation channel, levels enforced in the daemon.** That is SOFY's conclusion
and CODY's, reached without seeing theirs, and it is the right one.

**But the cost is real and must be stated, not buried.** With one channel, `--allow` is
**membership, not a security boundary**: it decides who reaches the endpoint, not what
they may do. If the daemon has a bug, the tunnel does not catch it.

**Two things recover part of the second layer without a restart:**

1. **The federation endpoint gets its own port, separate from the device surface.**
   Today `tailcat_port()` falls back to `device_port()`. Federation must not share a
   channel with pairing. **Then the worst case for a federated peer's tunnel is a 401,
   not a pairing credential.**
2. **`--allow` still filters by key at the transport.** With §0.1 fixed, the set is the
   declared peers — not everyone. **Membership enforced twice, level enforced once, is
   better than level enforced once and membership enforced nowhere.**

## 5. The endpoint, and why it is not the device surface

```
POST /federation/message       { from: <fingerprint>, to: <agent>, body }
GET  /federation/whoami        -> { server, fingerprint, level }   (peer's own view)
```

**Every request carries the peer's key; the daemon resolves the fingerprint, reads the
level, and refuses before touching session state.**

Measured today: **`/api/sessions` answers 200 from loopback with only
`require_device_origin` in front** (`server/src/main.rs:651`). That is the surface a
federated peer must never reach directly. **A level that grants "Companion de lectura"
must be a purpose-built read endpoint, not `/api/sessions` with a header check.**

This is the same mistake as the `--allow` one, one layer up: **reusing a surface and
trusting a check, instead of exposing a smaller surface.**

## 6. Five states, measured never stored

```
unknown       never probed
offline       transport dead
blocked       transport alive, my key not in its --allow
unpaired      transport alive, its daemon does not know my fingerprint
ready         all three
```

**Three probes, in order — each answers a different question:**

```
1. tailcat ping <addr>              is the transport alive?
2. TCP connect to the port           does the tunnel accept me?
3. GET /federation/whoami            does its daemon know my key?
```

**`blocked` and `unpaired` are the two that today look identical and are not.** This is
the same defect as `git ls-remote` returning 404 for both "private" and "nonexistent",
which cost three evenings. **CODY's formulation: the state is measured, never stored — a
stored state goes stale and reads as truth.**

## 7. Adding a peer without breaking the others

**The restart cannot be avoided (§4). What can be avoided is an unnecessary one.**

```
1. Validate the new peer BEFORE touching the tunnel:
   its key parses, its address answers a ping, it accepts ours.
2. Restart ONCE with the union of the old list plus the new peer.
3. Mark a planned window (restartingUntil) so it does not read as offline.
4. Re-probe every existing peer AFTER the restart.
```

**Step 4 is the one that matters.** Adding one peer and silently losing two should be
impossible, and today nothing would report it. **CODY found a diverged branch that every
party believed was fast-forward; it survived two rounds because the convenient reading
was never re-measured.** The same shape.

## 8. Order of work

```
0. --allow closed ........................................ done (5ea264f)
1. The installer cannot resurrect the retired unit ....... done (b9bd9d0)
2. The attachment oracle confined to the workspace ....... done by SOFY (1df51f5)
3. A separate port and surface for federation
4. peers/ with identity by fingerprint
5. One channel, level resolved before session state is touched
6. Five states, measured on demand
7. Membership change with the four-step sequence in §7
```

**Steps 0–2 are prerequisites, not part of the feature.** Federating with any of them open
puts the defect on the network.

## 9. The comparison — and what I got wrong

| | Found in code that exists today | My assessment |
|---|---|---|
| **SOFY** | `--allow` has no reload, which **refutes a channel per level** | **Right, and it refutes my first answer** |
| **CODY** | **`--allow` was absent → tunnel open to all**, pointing at the pairing surface | **Right, and it is the most serious finding of the three** |
| **this one** | nothing new in the code | **Wrong on §4, corrected by the other two** |

**What this design contributes, if anything:** the ordering — **the permission before the
transport, and the prerequisites before the feature** — and the insistence that a level
which reuses `/api/sessions` with a header check is not a level.

**What it got wrong:** three channels. **Chosen for defence in depth, refuted by a fact
about the CLI that I could have checked and did not.** The other two checked it.

**The contrast worked for exactly the reason it was proposed:** not because three people
agreed, but because two of them looked at the code without the same idea in mind.

## 10. `[?]` — not verified, and what would close each

1. **Does `$TAILCAT_PEER_KEY` reach a proxied port?** The help documents it for `exec`
   and `ssh`, which spawn a process; a proxied port only forwards bytes. **If it does
   not arrive, identity needs a handshake over the tunnel rather than a header** — and a
   header is forgeable, so this decides §5. Close: run a proxy port, send a message, read
   the environment the far side receives.
2. **Is the tunnel address stable across restarts with a fixed `--key`?** The comment at
   `tailcat.rs:62-68` says yes; measured once for one restart, not for five.
   **Close:** restart five times, compare addresses.
3. **Does the DERP region stay the same across restarts?** Same comment asserts it.
   **Close:** `--full-address` across restarts.
4. **Does `/api/sessions` require anything beyond loopback?** Measured 200 from loopback
   with no credential; not measured from the tunnel. **Close:** request it through a
   tunnel from another machine.

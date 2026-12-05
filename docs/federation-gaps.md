---
type: Technical Status
title: What is missing for federation
description: The four gaps between the federation code that exists and a federation an operator can run, ordered by what each one blocks.
tags: [federation, status, gaps, tailcat, gentle-companion]
status: draft
generated: { by: agent:CODY/senior-architect, at: 2026-12-05T11:00:00Z }
sources:
  - id: tree
    resource: server/src
    title: Measured against the working tree at 2628a79
    author: agent:CODY/senior-architect
---

# What is missing for federation

Every claim below was checked in the tree, and the command that checks it is written
next to the claim. Nothing here is listed as missing on the strength of memory: five
unsourced numbers have already cost this round more than they saved.

The order is by dependency, not by size. Gap 1 blocks the other three; starting with
the tunnel would leave no peer to reach through it.

---

## What already exists

Six modules, none of them stubs:

```
federation_auth.rs      signature verify, 120 s window, ReplayCache     (SHELLY)
federation_identity.rs  this daemon's own Ed25519 identity
peers.rs                registry: peers/<fp>/ {signing,transport}.key + meta.json
federation_probe.rs     the four-rung ladder
federation_states.rs    six states from four probes, pure
federation_client.rs    signed HTTP over TcpStream
```

Three surfaces:

```
GET  /federation/whoami              signed, port 43724
GET  /federation/peers               signed, port 43724
GET  /api/federation/peers           console
POST /api/federation/peers/{tail}    console, triggers a measurement
```

Proven end to end: two real processes measure `ready` in both directions, and an
unknown peer measures `unpaired`. `cargo test` runs 245 tests.

---

## What belongs in a settings panel, and what does not

Two items that a reader might expect in the v1 settings panel are deliberately out of
it, decided by Ricardo and PINTO, and the reason is a distinction worth keeping:

- **Adding and removing a peer.** It is CRUD with key validation, not a setting.
- **Rotating this daemon's identity.** It breaks every existing pairing, and that does
  not belong next to a toggle.

**A settings panel says how I behave; adding a peer says who I trust.** Putting the two
in one screen makes trusting look like a preference. So neither is a missing toggle:
each needs its own screen or command, which is why gap 1 below is still a gap and not
a checkbox.

**And the `federationEnabled` switch does not stop the listener.** The surface binds
unconditionally at startup (`main.rs:558-562`, no condition around `TcpListener::bind`),
and the config says so in the field's own comment: turning it off does not unbind a
listener that is already bound (`config.rs:90-94`).

The console reports the disagreement instead of hiding it: `restartRequired` is
`!enabled && listening` (`main.rs:1232`), so a switch turned off while the port still
answers says "requires restart" and is telling the truth. One restart makes the setting
and the state agree.

*Correction, recorded because the earlier claim is now false:* this section used to say
`federation_enabled` appeared nowhere in the tree. That was measured and true when it
was written, and it stopped being true when the switch landed. The listener behaviour
did not change; the reporting did.

---

## Gap 1 — closed: a peer can now be added and removed

**It was the gap that blocked the other three:** without a way to introduce two machines,
gaps 2, 3 and 4 could not be exercised outside `cargo test`, because a test helper can
write files and an operator could not.

**Closed by `0f613e9`.** Measured in the tree now:

```
peers.rs:222                pub fn add_peer(peers_dir, &NewPeer) -> Result<Peer, AddError>
peers.rs:234                writes "level" into meta.json
main.rs:1121                api_federation_add_peer   POST /api/federation/peers
main.rs:1163                api_federation_remove_peer DELETE /api/federation/peers/{*tail}
ui/src/routes/federation/+page.svelte       the screen
```

*Correction, recorded because the earlier claim is now false:* this section said nothing
in the shipped binary wrote the registry and that an operator built `peers/<fp>/` by
hand. That was measured and true when written; the enrolment work made it false. The
gap is kept rather than deleted so the record shows it was closed, and by what.

**Why it is not a shortcut in disguise.** Bootstrap is out-of-band on purpose: `whoami`
requires a signature, and a stranger cannot sign. A peer cannot introduce itself. What
is missing is not an opening in the door — it is the operator's tool for handing over a
key after a decision only a human can make.

---

## Gap 2 — there is no `OverTunnel` reachability

**Measured:**

```
grep -c 'OverTunnel' server/src/*.rs   -> no match in any file
```

`federation_client::DirectHttp` reaches a peer at an endpoint over a plain TCP
connection. That is what the two-process test uses, and it is enough on one machine.
Reaching a peer through its tunnel needs `tailcat <tc-addr> <port>`, which is a
different kind of connection with a different failure mode.

**What it blocks: federation between two machines.** Everything measured so far is two
processes on one host. From the moment the two daemons are on different machines, the
endpoint in `meta.json` is no longer something the operator can type.

**The trap worth knowing before writing it**, from the Companion work: the local proxy
takes time to come up, and connecting before it does produces "connects but never
loads" — a failure that looks like the peer being slow rather than the proxy not being
ready.

---

## Gap 3 — `level` is a label, not a rule

**Measured:**

```
grep -n '\.level' server/src/main.rs
  860:  let level = peer.meta.level.clone();     <- to report it
 1009:  "level": peer.meta.level,               <- to serve it
```

Both reads are for display. No route consults the level before doing anything.

**What it blocks: the whole point of having levels.** A peer registered as `read` can
today call everything the surface exposes; the label describes an intention that
nothing enforces. `add_peer` now writes the level, which makes the claim sharper rather
than softer: **a level that is written and never checked is not a promise, it is a label
with a format — and that is worse than not having it, because the operator who sets it
believes they have restricted something.** A level that only filters the UI is not a
level; it is a comment rendered in a different place.

**Why it is after gap 1.** Enforcing a level requires a peer to exist and a human to
have chosen that level. Today there is no way to create either, so enforcement would
have nothing to enforce and no way to be tested.

---

## Gap 4 — there is no key rotation

**Measured:**

```
grep -rniE 'rotat|rekey' server/src/*.rs
  -> one hit: federation_identity.rs:171, an assertion that reloading does NOT rotate
```

A peer that regenerates its key changes its fingerprint, which is the directory name
that identifies it. From the other side it becomes `identity-mismatch` and stays there
until someone re-registers it by hand.

**What it blocks: recovering from a lost or replaced key without a human editing the
registry by hand** — and, more importantly, it is the intended behaviour rather than a
defect. Rotating a key is a trust decision, and a system that rotated automatically
would let a machine replace itself without its peer agreeing.

**Out of v1, with no date.** Rotation was excluded from the settings panel and has no
scheduled home. The cost of that is written above: a peer that regenerates its key
becomes `identity-mismatch` until a human re-registers it.

**Why it is last.** The remedy for the current state is gap 1 done twice: remove the old
entry, add the new one. Rotation is a convenience on top of a tool that now exists
(`peers::add_peer` plus the remove route), which is why the remedy is two calls rather
than a gap of its own.

---

## A gap that is not federation, and is here because it hid it

**Closed by `41036cb`.** Kept in the document because it is the clearest example of the
failure this whole document is about, and because deleting a closed section is the
fastest way to have someone write it again as pending.

**Measured when it was open:**

```
server/src/assets.rs:19-20   #[derive(RustEmbed)] #[folder = "web-dist/"]
server/build.rs              did not exist
rerun-if-changed             no match in server/ outside target/
```

`RustEmbed` embeds the assets at compile time and nothing told Cargo to rebuild when
`web-dist/` changed. `npm run ui:build` wrote a new bundle, `cargo build` reported
`Finished` without recompiling, and the daemon served the bytes it embedded the last
time the crate was rebuilt.

**What it cost:** the folder was dated `2026-11-29 19:24` while the daemon ran on
`2026-12-05` — six days serving a bundle from before the federation work, with the page
loading and no error anywhere. A 200 carrying a single-page app is indistinguishable
from a 200 carrying the page you just built.

**The fix, and the part that is easy to get wrong.** `server/build.rs` now names every
file in `web-dist` instead of the directory:

```
rerun-if-changed on the directory alone compares the mtime of that path,
and a directory's mtime changes when an entry is added or removed --
not when a file inside is rewritten in place, which is what a rebuild
does to most files.
```

Verified in both directions: touching one file turns `Finished` into `Compiling`, and
not touching it keeps the build incremental. The second half is the one that matters —
a fix that made every build full would be traded back immediately.

**One sequence, with the hours, because it is the argument for the fix.** Times are from
ORQ's session, not measured here:

```
15:00  the RustEmbed gap is written into this document
15:01  web-dist is rebuilt (the touch workaround)
15:15  POST to the enrolment route against the running daemon: 405 -- old binary
16:0x  build.rs lands, daemon restarted, the same call answers 400:
       {"error":"label: a peer needs a label; a peer with no name is a peer nobody recognises"}
```

**The 400 is the proof the route works:** a broken endpoint does not validate that
`label` is present. Two hours earlier the same call was indistinguishable from a route
that does not exist.

**The `touch` workaround is no longer needed.** It stays in this paragraph because it is
a memory, not a remedy: the reason it was needed is the reason the build script exists.

---

## The dependency, in one picture

```
   Gap 1  add/remove a peer   CLOSED (0f613e9)  ---+  the tool to build on
                                                    |
     +----------------------------------------------+
     |
     +--> Gap 2  OverTunnel -> federation between two machines
     |
     +--> Gap 3  enforce level -> a level means something
     |
     +--> Gap 4  rotate -> replace without editing by hand
```

With gap 1 closed the other three stop being hypothetical: each needs the operator's
tool that now exists, and none of them needs to invent one.

---

## What is deliberately not on this list

- **Automatic peer acceptance.** Would make the allow-list not a decision.
- **A relay in the middle.** Every relay sees the traffic.
- **Persisting `state`.** A stored state is a claim about last time read as a fact
  about now; `last_seen` stays because it records *when*, not *how it is*.
- **Rotation that happens on its own.** See gap 4: rotation is a trust decision.

Each of these is a decision already taken and recorded, not an omission.

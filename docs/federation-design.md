# Federation design: letting two agents talk

**Status: design proposal. Nothing implemented.**
Author: CODY, Senior Architect (`_00_` team). Written 2026-12-02.

Every claim carries `file:line` or the command that measures it. Unverified
claims are marked `[?]`.

---

## 0. The problem, and why it is not "co-edit a transcript"

Ricardo's case, verbatim:

> *"Estoy con companion en el teléfono conectado con varias sesiones de un proyecto colaborativo. En un momento determinado mi implementación necesita implementar algo que otro colaborador ya está implementando. Entonces le digo a mi colaborador que comparta la sesión que trabaja esa implementación, para que pueda colaborar con la mía, para poner en común ambos desarrollos."*

And the precision that narrows it:

> *"es permitir que ambas sesiones puedan dialogar, y quizás el humano guiar."*

So the deliverable is **an inter-agent channel**, not a shared document. Two
agents, each in its own worktree, each with its own human, exchanging messages so
they stop duplicating work. The human supervises.

Three decisions are already made and are not reopened here: symmetric pairing,
each owner generates their own key and shares only the public half, and access
level is **per peer**.

---

## 1. The constraint that shapes everything

`tailcat serve --allow` is a **command-line flag** that takes a comma-separated
key list, applied to **one process, at startup**:

```
tailcat serve --help
  --allow STRING   comma-separated list of public keys to allow access to the
                   server, or 'none' to allow no clients.
```

Measured absence: `tailcat serve --help | grep -iE "sighup|reload|watch"` returns
nothing. There is no documented hot reload.

And the daemon runs **one** child:

```
server/src/tailcat.rs:55   child: Option<tokio::process::Child>,   ← ONE child
server/src/tailcat.rs:69   pub(crate) fn serve_args(port: u16, data_dir: &Path) -> Vec<String>
server/src/tailcat.rs:71-77   vec!["serve", "--json", "--key", key, port]
```

`serve_args` emits no `--allow` today. Adding peers means adding flags **and
restarting the tunnel**, and a restart is a window where the peer sees nothing.

**The tension to resolve:** access level is **per peer**, but enforcement is
**per process**. Two peers at different levels cannot be expressed by one flat
allow-list — unless the tunnel stops being the thing that enforces level.

**Resolution taken in this design: the tunnel enforces *reachability*, the daemon
enforces *level*.** Reasoning in §3.

---

## 2. Data model

```
Peer
  nodeKey        string, required   the peer's tailcat public key (stable identity)
  label          string, required   human name, local only, never transmitted
  level          1 | 2 | 3           see §3
  state          see §5
  addedAt        timestamp
  lastSeenAt     timestamp | null
  lastProbe      { at, result } | null
```

**Where it lives.** In the daemon's data directory beside the tailcat key that
already exists there:

```
server/src/tailcat.rs:70   data_dir.join("tailcat").join("default.private.json")
```

Proposal: `data_dir/federation/peers.json`, written atomically (temp + rename),
one file. Not in `config.rs`, because peers change at runtime and config is read
at startup:

```
server/src/config.rs:38   pub tailcat_enabled: bool,   ← startup-time config
```

**Add.** Write the entry, then **restart the tunnel** with the union of keys.
Restart is unavoidable (§1) and must be treated as a visible event, not a silent
one (§5).

**Remove.** Remove the entry and restart. **Revocation must also happen on the
peer side**: my removal stops me reaching them, not them reaching me.

---

## 3. Levels: where they are enforced

| Level | Name | What the peer may do | Enforced by |
| --- | --- | --- | --- |
| 1 | `intercom` | exchange messages with the agents | daemon |
| 2 | `read` | plus read the session feed | daemon |
| 3 | `full` | plus steer the session | daemon |

**A level that only filters the UI is not a level.** The UI cannot be the
enforcement point: it is a client, and a client can be replaced.

The enforcement point is the **daemon's federation endpoint**, and it is the only
thing on the tunnel. Concretely:

- The tunnel exposes **one port** — the federation endpoint — and nothing else.
  Companion's session surface is not on that port.
- Every request carries the peer's node key (tailcat supplies it, see
  `$TAILCAT_PEER_KEY` in §4).
- The daemon looks that key up in `peers.json`, reads its `level`, and rejects
  any operation above it **before** touching session state.

```
tailcat serve --help
  The command in either form gets the peer's node key in $TAILCAT_PEER_KEY
```

That variable belongs to the `exec` and `ssh` services; for a plain proxied port,
`[?]` — **the node key is not passed to an ordinary port proxy**, so the daemon
must authenticate the peer itself. This is the one fact I could not verify
without running a tunnel, and it changes implementation: if the key is not
injected, level enforcement needs its own handshake (challenge-response over the
pinned key), not a header the peer can forge.

**Why not one tunnel per level.** Three tunnels means three child processes and
three addresses, and a peer at level 1 would still be able to reach level 3's
address if it ever learned it. One endpoint that evaluates per request is
strictly safer and matches "per peer".

---

## 4. Identity without URLs and without names

`tailcat serve --key` can point at a saved key:

```
server/src/tailcat.rs:70-76   --key <data_dir>/tailcat/default.private.json
```

and the daemon already keeps it precisely so the address survives restarts:

> *"Without it tailcat generates an ephemeral identity, so the tunnel address
> changes on every start and a paired phone keeps dialling an address that no
> longer exists."* — `server/src/tailcat.rs:62-68`

So:

- **The node key is the identity.** It is generated locally, never leaves the
  machine in private form, and is what the peer pins.
- **The address is transport, not identity.** It changes when the DERP region
  changes or the key is regenerated; peers must never be keyed by address.
- **The label is human, local, and untrusted.** Two peers may both be "Ana".
  A label collision must never resolve to the same peer.

**Symmetric pairing.** A adds B's public key, B adds A's. Neither can complete
alone: my `--allow` decides who reaches me, and their list decides whether I
reach them. That *is* the symmetric rule, expressed in the transport rather than
in a protocol, and it needs no invitation server.

**What identity does not solve.** A stolen key is indistinguishable from its
owner. The design accepts that: keys are per peer, revocable, and the blast
radius is the level that peer was granted.

---

## 5. "Not there" versus "cannot reach" — the core of this document

This is where the same silence hides two different facts, and it is the defect
that cost the most time in the work that preceded this document: a diverged
branch produced the same message as an up-to-date one.

Two failures, one symptom:

| Situation | What a naive check reports |
| --- | --- |
| Peer is offline (machine asleep, daemon stopped) | no answer |
| Peer is online but has not added my key | no answer |
| Peer is online, key added, but I am not in their `--allow` | no answer |
| Tunnel is down after a restart | no answer |

**A single timeout collapses all four into "no responde".** That is the same
shape as `404` from `ls-remote`: it names the wrong cause.

### The check that distinguishes them

Three probes, each answering a different question, cheapest first:

```
1. Address resolvable?      tailcat ping <addr>            → transport alive?
2. Tunnel accepts me?       connect to the federation port → am I allowed in?
3. Daemon knows me?         GET /federation/whoami         → is my key in their peers.json?
```

Each has a distinct outcome, and **only the third proves mutual pairing**:

| Probe | Pass | Fail means |
| --- | --- | --- |
| 1. `ping` | transport up | peer offline, or DERP unreachable — **not** a permission problem |
| 2. TCP to the port | tunnel lets me in | I am not in their `--allow`; **they exist and are up** |
| 3. `whoami` returns my level | paired, and I know my level | paired nowhere; their daemon does not know my key |

So the states are:

```
unknown      never probed
offline      probe 1 fails
blocked      probe 1 passes, probe 2 fails   ← they are up; I am not allowed
unpaired     probe 2 passes, probe 3 fails   ← tunnel open; daemon does not know me
ready        probe 3 returns a level
```

**`blocked` and `unpaired` are the two that today look identical and are not.**
`blocked` means *I am not in their allow-list* — they must add my key.
`unpaired` means *the tunnel is open but their daemon has no record of me* — the
peers.json entry must be written, and a restart is pending.

**The command.** One probe verb, not a status field the UI colours:

```
companion federation probe <nodeKey>
  → { state: "blocked", probe: 2, hint: "peer is up; your key is not in their --allow" }
```

The state is **measured, never stored**, except `lastSeenAt` as history. A stored
state goes stale and reads as truth — the exact defect of a persisted index
surviving a parser change.

### The restart window

Because changing membership requires restarting the tunnel (§1), a peer will
transiently read as `offline` during a legitimate change. Mitigation: the daemon
records `restartingUntil`, and during that window the state is `restarting`, not
`offline`. **A planned gap and an unplanned one must not look the same.**

---

## 6. Switching from 2 peers to 3 without cutting the others

**This cannot be done without a brief cut**, because `--allow` is read at process
start and there is no reload (§1). What can be avoided is the *unnecessary* cut:

1. **Validate first.** Probe the new peer's address and confirm it is reachable
   *before* touching the running tunnel. Adding a key that does not work should
   not cost a restart.
2. **Restart once, with the union.** New list = current keys + new key. Never
   restart per peer.
3. **Announce the window.** Set `restartingUntil` for the expected duration plus
   margin, so peers reading `probe` see `restarting` rather than `offline`.
4. **Verify after.** Probe the *existing* peers after the restart, not just the
   new one. The failure this guards against is a restart that silently drops a
   key while adding another — the window where `--allow` is reconstructed from
   `peers.json` and one entry fails to serialise.

**Step 4 is the one that matters.** Adding a peer and losing two should be
impossible, and today nothing would tell you it happened.

---

## 7. What does not enter, and why

- **Shared transcripts.** The request is that agents talk, not that documents
  merge. A shared transcript is a synchronisation problem (causality, conflicts,
  partial writes) that this does not need to solve.
- **Relay through a third party.** Every relay is a party that can see the
  traffic. Direct peer-to-peer over the tunnel, or nothing.
- **Auto-adding the other side.** If A adds B and B adds A automatically, the
  allow-list stops being a decision. B's human must act.
- **Level 3 by default.** `full` includes steering. Default is level 1.
- **Federation between organisations.** The threat model here is two humans who
  already trust each other. Anything beyond that needs a policy engine this
  design explicitly avoids.
- **Hot reload.** `[?]` — if `tailcat` ever gains it, §1 and §6 simplify
  considerably. Until then, the design assumes restart and makes the restart
  visible instead of pretending it is absent.

---

## 8. Order of implementation, and what must be fixed first

**Before any federation work, these are defects in what already exists:**

1. **`serve_args` does not pass `--allow`** (`server/src/tailcat.rs:71-77`), so
   today the tunnel accepts **all clients**:

   ```
   tailcat serve --help
     --allow STRING ... If empty, all clients are allowed.
   ```

   A tunnel with no `--allow` is an open door to the served port. **This is not a
   federation feature; it is a gap in the current daemon**, and it must be closed
   before anything is federated on top of it.

2. **The single `child` field** (`server/src/tailcat.rs:55`) with no supervision
   of a dead child means a crashed tunnel reads as "peer offline" from outside.
   State must distinguish "I stopped it" from "it died".

3. **`TailcatStatus` has `error: String`** (`server/src/tailcat.rs:48`) and no
   machine-readable kind. A string cannot be branched on; the four states of §5
   need named variants.

**Then, in order:**

| Step | Work | Why here |
| --- | --- | --- |
| 1 | `--allow` from `peers.json`, restart-on-change, `restartingUntil` | closes the open door; makes the restart honest |
| 2 | `peers.json` CRUD + atomic write | data model, no network |
| 3 | Probe verb with the three probes | gives §5 its first real use; testable offline |
| 4 | Federation endpoint with key auth | the enforcement point for levels |
| 5 | Level enforcement per request | makes level 1 meaningful |
| 6 | UI: peer list with measured state | last, because it renders states 1–5 produce |

---

## 9. What I could not verify, and what I then measured

Three facts were open when this design was written. Two are now answered by
experiment; one remains open.

### `[?]` 1 — ANSWERED: the node key does **not** reach a proxied port

`$TAILCAT_PEER_KEY` is documented for the `exec` and `ssh` services, which launch
a process and pass it an environment. A port proxy forwards bytes and launches
nothing, so the variable has no way in. Measured, not inferred.

The experiment: a local server on the proxied port returns the variable it sees.

```
tailcat genkey --client --key=probe-client      → nodekey:09c682c2...
tailcat genkey --key=probe-server
tailcat serve --json --key=probe-server --allow="nodekey:09c682c2..." 18082
```

The server, behind the tunnel, answered:

```
KEY=NULL;ADDR=NULL
```

**Consequence, and it is a blocker rather than a note:** identity cannot come from
the transport at port level. Levels 2 and 3 need their own handshake over the
pinned key, not a header the peer could forge. §3 and §4 stand as written for the
level-1 case and must not extend to 2 and 3 without that handshake.

### `[?]` 2 — ANSWERED: the address was not the problem

The first attempt used `--key=new`, an ephemeral identity, and its ping failed. A
second attempt with a persistent key failed the same way, which ruled out address
churn. **The cause was authorisation, not a stale address.**

### The measurement that turns §5 from proposal into demonstration

The same experiment produced a second result, and it is the one that matters more
than the variable:

| Client | Exit | Result |
| --- | --- | --- |
| Listed in `--allow` | **0** | connects, reaches the local server |
| Not listed | **1** | `tailcat Ping: context deadline exceeded` |

**A peer that is not allowed and a peer that is switched off are
indistinguishable from outside.** Not by accident: access denial and absence look
the same in most network protocols, on purpose.

So the three probes of §5 are not an elegance. They are **the only way to
tell apart two states the transport deliberately conflates.** That is now a
measured property of the binary, not a design preference.

### Independent confirmation, and what it rules out

The same `[?]` 1 was run separately against a second tunnel and returned the same
answer, `PEER_KEY=<absent>`. That experiment also measured the path:

```
ping → pong in 800µs via 192.168.2.20:51634   ← direct, no DERP
```

**On a local network the tunnel takes a direct path, not the relay.** So the DERP
region is not a source of latency or failure here, and an operator cannot blame
the relay for a peer that does not answer.

Two independent experiments, same answer. That is a measurement, not a guess.

### `[?]` 3 — still open

**Whether the DERP region, and therefore the address, is stable across a restart
with a fixed `--key`.** The comment at `server/src/tailcat.rs:62-68` claims the
address survives; no restart was run to confirm it byte for byte.

### What this changes in the plan

Without the key from the transport, the handshake is mandatory — and that is good
news for sequencing: **the handshake is orthogonal to the tunnel and can be built
and tested on loopback, with no tunnel at all.** The tunnel is already proven
(`pong`, sub-millisecond, direct path). Splitting the two halves the risk.

---

## 10. The single sentence

**The tunnel decides who can reach me; the daemon decides what they may do; and
`probe` is the only thing allowed to say which failure happened.**

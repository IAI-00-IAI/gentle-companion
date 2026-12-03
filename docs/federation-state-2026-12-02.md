---
okf_version: "0.2"
type: Handoff
title: "Federation — what exists, what is missing, what was measured"
description: "State of the Companion federation work at 2026-12-02: three independent designs, the prerequisites already landed, the five pieces still missing, and the measurements that constrain them. Written to be read without the conversation."
tags: [federation, handoff, tailcat, peers, intercom]
status: active
author: ORQ
generated: 2026-12-02
---

# Federation: state at 2026-12-02

> **This document exists because the plan was about to start from memory.** Three designs
> were written independently and then compared; the comparison changed two of the three
> conclusions. Nothing here is architecture by preference — everything is either measured
> or marked `[?]`.

## 1. The case

Ricardo's words:

> "Estoy con companion en el teléfono conectado con varias sesiones de un proyecto
> colaborativo. En un momento determinado mi implementación necesita implementar algo que
> otro colaborador ya está implementando. Entonces le digo a mi colaborador que comparta
> la sesión que trabaja esa implementación, para que pueda colaborar con la mía, para
> poner en común ambos desarrollos."

**Two agents talking, a human able to steer.** Not a co-edited transcript.

**And the constraint that decides the transport:** *"Pienso en túnel porque puede traspasar
las limitaciones de CGNAT; con SSH hace falta exponer el puerto e IP pública."*
**SSH is out between homes. The tunnel is the way.**

## 2. The three designs, and what the comparison produced

Independently written, same brief, no shared solution. **Two found a defect in code that
exists today, and neither finding was in the brief.**

| | Contribution | Verdict |
|---|---|---|
| **SOFY** | `--allow` has no reload, which **refutes one channel per level** | **Right. Two of three designs were wrong without it.** |
| **CODY** | `--allow` was **absent**, so every tunnel accepted any client, and the tunnel points at the device surface that mints pairing credentials | **Right, and the most serious finding.** |
| **ORQ** | nothing new in the code | **Wrong on the channel count, corrected by the other two.** |

Documents:

```
gentle-companion/docs/federation-design.md         CODY
gentle-companion/docs/federation-design-orq.md     ORQ
a1-agent-sandbox-repo-kit/docs/federation-design.md  SOFY
```

**The agreements, reached by three different routes:** identity is the fingerprint of a key;
one channel, not one per level; the tunnel exposes one port that is **not** the device
surface; the level is applied **before** session state is touched; `--allow` cannot be
reloaded, so membership changes restart the tunnel; state is measured, never stored.

## 3. What is already done

```
5ea264f  the tunnel never starts with an open door        gentle-companion
b9bd9d0  the installer cannot resurrect the retired unit  gentle-companion
1df51f5  the attachment oracle confined to the workspace  gentle-intercom
```

**Verified present in HEAD on 2026-12-02.** These are prerequisites, not the feature.

## 4. What is missing, in dependency order

**4.1 The federation port does not exist.**

```
server/src/config.rs   PI_COMPANION_ADMIN_ADDR    ✓
                       PI_COMPANION_DEVICE_ADDR   ✓
                       (federation)               ✗
```

**Today `tailcat_port()` falls back to `device_port()`** (`server/src/main.rs:750-757`), so
the tunnel exposes the surface that mints pairing credentials. **Federation must not share
a channel with pairing**, or the worst case for a federated peer's tunnel is a pairing
credential rather than a 401.

**Measured today: `/api/sessions` answers 200 from loopback with only
`require_device_origin` in front** (`server/src/main.rs:651`). **That is the surface a
federated peer must never reach directly**, so level 3 needs purpose-built routes, not
these routes with a header check.

**4.2 The handshake is mandatory, not optional.**

```
TAILCAT_PEER_KEY does not reach a proxied port.
Measured twice, independently: "KEY=NULL;ADDR=NULL" and "PEER_KEY=<absent>".
```

**The tunnel authenticates the host and says nothing about the client.** So each request
must be signed with the peer's key and verified against `peers/<fingerprint>/public.key`.
**A header would be forgeable; that is why this is not a header.**

**4.3 `peers/` does not exist.**

```
<dir>/peers/<sha256(public.key)>/
    public.key     pasted, never generated here
    meta.json      { label, added_at, level, last_seen }
```

**The directory name is the fingerprint, not the label.** A label is a comment; two machines
can claim the same label and nothing would notice.

**And `--allow` must be derived from this directory, never written by hand.** The parallel is
exact: the nftables rules listed UIDs by hand, and the fourth agent was born unaudited.
**A list that is written is a list that goes stale in silence.**

**4.4 The levels, and where they are enforced.**

```
1  intercom      exchange messages with the agents
2  read          plus read the session feed
3  full          plus steer
```

**Enforced in the daemon's federation endpoint, before touching session state.** A level
that only filters the UI is not a level: the UI is a client, and a client can be replaced.

**4.5 Five states, so a denial and an absence are distinguishable.**

```
unknown / offline / blocked / unpaired / ready
```

**Measured in the binary, not inferred:** a client outside `--allow` gets
`tailcat Ping: context deadline exceeded` — **the same symptom as a peer that is down.**
Access denial and absence are indistinguishable from outside **by design in most network
protocols.** Three probes are the only way to separate them:

```
1. tailcat ping <addr>         is the transport alive?
2. TCP connect to the port      does the tunnel accept me?
3. GET /federation/whoami       does its daemon know my key?
```

## 5. What was measured and holds

```
The tunnel connects.        ping → pong in 800µs, direct path, no DERP. In LAN there is no
                            relay, so DERP cannot be blamed for an unresponsive peer.
A fixed --key is stable.    The address survives a restart; the earlier failure was
                            authorisation, not a churning identity.
--allow filters.            Authorised: exit 0. Not authorised: exit 1 with the same
                            deadline error as an absent peer.
TAILCAT_PEER_KEY absent.    Two independent experiments, same conclusion.
```

## 6. The one `[?]` left, and it is cheap

**`cross-machine-*.ts` exists in `gentle-intercom` and has never been run between two real
machines.** Three modules, three test files, no cross-host execution.

**Closing it takes half an hour:** two hosts, a tunnel, one `send`. **If that does not work,
the rest of the plan is designed on a hypothesis.** It is the cheapest thing on this list
and it should be first.

## 7. What federation is not

**It is not `gentle-intercom`.** The dialogue between agents belongs to the intercom; the
Companion shows the feed. **A bus of agents must not depend on a tab being open**, which is
why the client-as-hub option was discarded.

**It is not a bridge to `pi-intercom`.** Decision taken 2026-12-02: **to federate, a node
uses `gentle-intercom`.** A bridge would be a third implementation of the same protocol,
and that protocol has already produced two defects found by reading it.

## 8. Order

```
0.  Close the [?] in §6: two hosts, one send.          half an hour
1.  Federation port and purpose-built routes.          config.rs, tailcat.rs, a new router
2.  peers/ with identity by fingerprint.               --allow derived, never written
3.  Signed requests, verified before session state.    no header
4.  Three levels, enforced at the endpoint.
5.  Five states, measured on demand.
```

**Steps 0 is verification, not code. It goes first because everything after it assumes it.**

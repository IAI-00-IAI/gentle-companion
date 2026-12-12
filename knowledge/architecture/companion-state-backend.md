---
type: RFC
title: Companion state backend — shared persistence across instances
description: Proposal to let the Companion daemon use PostgreSQL instead of per-machine JSON, so one database can serve several instances. Design questions, three options with diagrams, and what breaks.
tags: [architecture, rfc, persistence, postgresql, ha]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:00:00Z }
sources:
  - id: config-rs
    resource: server/src/config.rs
    title: Persisted struct, load(), save(), state_file()
  - id: main-rs
    resource: server/src/main.rs
    title: AppState::new, config::load at startup
  - id: cargo
    resource: server/Cargo.toml
    title: Dependency list — no database driver present
related:
  - knowledge/operations/inventario-volumenes-ricardopc.md
  - knowledge/operations/lecciones-verificacion.md
---

# Companion state backend — shared persistence across instances

**Status**: draft, not implemented. Nothing in this document changes the running system.
**Author**: INFRA
**Requested by**: Ricardo, 2026-11-29 — *"estaría bien que companion tuviera la
posibilidad (opción configurable) de usar postgresql para la base de datos (un servidor
de postgresql podría dar servicio a varios companion)"*.

---

## 1. The problem this would solve

Today each Companion instance keeps its own state on its own disk. Two machines means two
independent Companions that happen to share a hostname.

```mermaid
flowchart TB
    subgraph Internet
        CF[Cloudflare edge]
    end

    subgraph "ricardoHP (192.168.2.20)"
        T1[cloudflared tunnel A]
        D1[gentle-companion-server]
        S1[(state.json 3.4K<br/>automations.json 88K<br/>usage.json 24K)]
        T1 --> D1 --> S1
    end

    subgraph "ricardoPC (192.168.2.11)"
        T2[cloudflared tunnel B]
        D2[gentle-companion-server]
        S2[(state.json 3.4K<br/>automations.json 88K<br/>usage.json 24K)]
        T2 --> D2 --> S2
    end

    CF --> T1
    CF --> T2

    S1 -.->|"no relation"| S2

    style S1 fill:#ffe6e6
    style S2 fill:#ffe6e6
```

**The failure this creates**: a phone pairs with the HP. Cloudflare routes the next
request to the PC. The PC has never seen that device, answers "no sessions", and the user
sees an empty app with no error. This is the same class of silent failure documented in
`lecciones-verificacion.md` cases 1 and 7: the answer is truthful and about the wrong
thing.

**Today's mitigation**: `companion.torre-nueva.net` is routed to one instance only. That
removes the inconsistency by removing the redundancy — losing availability to avoid
confusion.

---

## 2. What the daemon actually stores

Nothing about the current design is a database. It is three JSON files written
atomically.

```
server/src/config.rs:162    pub struct Persisted {
                                pub settings: Settings,
                                pub devices: Vec<StoredDevice>,
                            }
server/src/config.rs:212    pub async fn load(dir) -> Persisted
server/src/config.rs:226    pub async fn save(dir, state) -> Result
```

Measured on disk (HP, 2026-11-29):

| File | Size | Holds | Written by |
|---|---|---|---|
| `state.json` | 3.4 KB | settings, paired devices | every settings/device change |
| `automations.json` | 88 KB | automation definitions and history | automation engine |
| `usage.json` | 24 KB | usage counters | periodic |

**Total: 115 KB.** There is no schema, no migration, no index and no query. Any proposal
to move this to a database is not a scaling exercise; it is about **sharing**.

### The tolerance that must not be lost

```rust
// config.rs:217
serde_json::from_slice(&bytes).unwrap_or_else(|error| {
    tracing::warn!("ignoring unreadable state file: {error}");
    Persisted::default()
})
```

**A corrupt or missing state file does not stop the daemon.** It starts empty and warns.
This is deliberate and valuable: the daemon serves sessions, and a bad settings file must
not take the service down.

> **Any database backend must reproduce this.** A `SELECT` that fails must not abort
> startup. The most likely way to get this wrong is to open a connection in `main()` and
> `?` on it — which turns a Postgres outage into an outage of Companion itself.

---

## 3. The design questions, before any code

These are decisions, not implementation details. Each one changes the shape of the work.

### Q1 — Are two instances active, or is one a standby?

| Model | What it means | Cost |
|---|---|---|
| **Active/active** | Both serve; both write to the same tables | Needs instance identity, conflict rules, and split-brain handling |
| **Active/standby** | One serves; the other takes over when the first dies | Needs leadership election or manual promotion; no conflict rules |
| **One only** | Keep a single instance; the tunnel provides the failover path | No change; the current arrangement |

**This is the question that decides everything else.** Active/active with 115 KB of shared
JSON is a distributed-systems problem. Active/standby is a lock and a timeout.

### Q2 — What is shared, and what is per-instance?

Not everything should be common. A guess at the split:

| Data | Shared? | Why |
|---|---|---|
| `devices` (pairings) | **Yes** | A phone must work whichever instance answers |
| `settings` | **Probably not** | Each machine has its own ports, origins, publicUrl |
| `automations` | **No** | They execute commands on a specific machine |
| `usage` | Yes, or merge on read | Counters are additive |

**`automations` is the dangerous one**: two instances sharing automation rows would run
the same command twice on two machines.

### Q3 — If Postgres is down, does Companion stop?

Today: no. Any design that says yes trades a rare partial outage for a common total one.

### Q4 — Is this configuration, or is it a feature?

Ricardo's wording was *"opción configurable"*. A connection string in `app.ini` is
configuration only if the code already has two backends. It does not:

```
server/Cargo.toml — no postgres, no sqlx, no diesel, no rusqlite
```

**There is no database driver in the dependency tree at all.** So this is: a new
dependency, a new module, a migration path from JSON, and a fallback. Calling it
configuration understates it by an order of magnitude.

---

## 4. Three options, with what each costs

### Option A — Shared state directory over NFS

No code change.

```mermaid
flowchart LR
    subgraph "ricardoPC"
        NFS[(exported: ~/.pi/agent/pi-companion)]
    end

    subgraph "ricardoHP"
        D1[daemon]
    end
    subgraph "ricardoPC"
        D2[daemon]
    end

    D1 -->|mount| NFS
    D2 -->|mount| NFS

    style NFS fill:#fff3cd
```

**Works only if one daemon runs at a time.** Two writers over NFS on a file rewritten as a
whole will lose data — not corrupt it slowly, lose it: the last `write()` wins and the
other's changes vanish. There is no locking in `save()`.

| | |
|---|---|
| **Cost** | One mount, one line in fstab per machine |
| **Gives** | Shared state, no development |
| **Does not give** | Two active instances, or automatic failover |
| **Risk** | **Silent data loss with two writers.** Not acceptable as-is; acceptable if the standby is stopped |

### Option B — Postgres as an option, active/standby

The realistic version of the request.

```mermaid
flowchart TB
    subgraph "ricardoPC"
        PG[(PostgreSQL<br/>192.168.2.11:5432<br/>already running for Engram)]
    end

    subgraph "ricardoHP"
        D1[daemon]
        L1{{leader lock}}
        D1 --- L1
    end
    subgraph "ricardoPC"
        D2[daemon]
        L2{{leader lock}}
        D2 --- L2
    end

    D1 -->|read/write| PG
    D2 -->|read only + wait| PG
    L1 -.->|holds| PG
    L2 -.->|blocked| PG

    style PG fill:#d4edda
    style L2 fill:#ffe6e6
```

**How it works**: both daemons connect. One acquires an advisory lock
(`pg_try_advisory_lock`) and serves. The other polls the lock; when it becomes free, it
takes over. No conflict rules, because only one writes.

| | |
|---|---|
| **Cost** | Driver dependency, a `store` module with two implementations, a lock, a JSON→Postgres migration, tests for both backends |
| **Gives** | Shared state, real failover, no split brain |
| **Does not give** | Two instances serving at once (and does not need to) |
| **Risk** | The lock must be released on crash — Postgres advisory locks do this on disconnect, which is the property that makes this safe |

### Option C — Postgres, active/active

```mermaid
flowchart TB
    subgraph "ricardoPC"
        PG[(PostgreSQL)]
    end

    subgraph "ricardoHP"
        D1[daemon]
        A1[automation runner]
    end
    subgraph "ricardoPC"
        D2[daemon]
        A2[automation runner]
    end

    D1 -->|"row-level locks,<br/>instance_id column"| PG
    D2 -->|"row-level locks,<br/>instance_id column"| PG
    A1 -->|"must not overlap"| PG
    A2 -->|"must not overlap"| PG

    style PG fill:#f8d7da
```

**What it needs**: an `instance_id` column, `SELECT ... FOR UPDATE` on every mutating
path, a rule for which instance runs each automation, and a decision for what happens when
both see the same device pair itself simultaneously.

**What it buys over B**: horizontal capacity for a workload that serves one household. And
it reopens the split-brain question the whole incident in `lecciones-verificacion.md` case
1 was about: two things answering, both healthy, one of them wrong.

| | |
|---|---|
| **Cost** | B, plus locking discipline on every write, plus conflict rules, plus far more test surface |
| **Gives** | Unmeasured benefit at this scale |
| **Recommended** | **No.** Nobody has asked for throughput; they asked for availability |

---

## 5. Recommendation

**Option B, and only when the migration to ricardoPC happens.**

Reasons, in order of weight:

1. **It answers the actual problem** — a phone that pairs with one machine and reaches the
   other — without inventing conflict rules.
2. **Advisory locks give correct crash behaviour for free.** The lock disappears when the
   session dies, so a dead primary releases leadership without a watchdog.
3. **Postgres is already running on ricardoPC** for Engram. No new service.
4. **Option A is not a cheaper version of B; it is a different risk.** Same disk, no lock,
   silent loss with two writers.
5. **Option C solves a problem nobody has.**

And one thing to keep regardless of choice: **the daemon must start and serve when the
store is unavailable**, exactly as it does today with an unreadable `state.json`. If that
tolerance is lost, the change makes availability worse, not better.

---

## 6. What "configurable" should mean in the code

If this is built, the shape matters more than the choice of database:

```
[store]
; json (default, unchanged behaviour) or postgres
BACKEND = json
; ignored unless BACKEND = postgres
DSN = postgres://user@192.168.2.11:5432/companion
; none | standby | active   (Option B uses standby/active)
ROLE = none
```

- **`json` stays the default**, so no existing install changes behaviour on upgrade.
- **A failed Postgres connection at startup does not abort**; it logs and falls back or
  serves in degraded mode. The current tolerance is the precedent.
- **The migration is one-way and explicit**: a command that reads the three JSON files and
  writes the rows, never run automatically on boot.

---

## 7. What I would want measured before building it

This document is a proposal, not a plan of record. Before implementation:

1. **Does the pairing flow assume local state?** `authorize_device` and the WebSocket
   token path read `state.devices` on every request. That is the hot path and the one that
   must be correct under two instances.
2. **How large does `automations.json` grow?** 88 KB today. If it is unbounded, it is the
   wrong thing to load into memory on every start regardless of backend.
3. **What is the actual failover requirement?** "If the HP is out of the network, the
   tunnel stays up" is what Ricardo asked for — which the current arrangement already
   gives, since both tunnels are live. **The database is only needed if both must serve
   Companion, not if one must take over.**

That last point may make the whole proposal unnecessary. It is worth settling before
writing code.

---

## 8. Summary

| Option | Shared state | Failover | Code | Silent loss | Verdict |
|---|---|---|---|---|---|
| A — NFS | yes | no | none | **yes, with two writers** | no |
| **B — Postgres standby** | yes | yes | moderate | no | **proposed** |
| C — Postgres active/active | yes | yes | large | possible | no |
| Today — one instance | no | via tunnel | none | no | works, at the cost of one hostname |

**Status: draft.** Nothing here is approved, and nothing has been changed.

---

## En español

Propuesta para que Companion pueda usar PostgreSQL en lugar de JSON por máquina, de forma
que una base de datos dé servicio a varias instancias.

**El problema**: hoy cada instancia guarda su estado en su disco. Un móvil emparejado con
el HP que caiga en el PC ve «no hay sesiones», sin error. Por eso hoy `companion.` se
enruta a una sola instancia: se pierde disponibilidad para no perder coherencia.

**Lo que hay hoy**: tres ficheros JSON (115 KB en total), sin esquema ni migraciones. Y una
tolerancia deliberada: un `state.json` ilegible no impide arrancar. **Cualquier backend de
base de datos debe reproducirla**, o cambia una avería parcial rara por una total frecuente.

**Cuatro preguntas de diseño**: ¿dos instancias activas o una en espera? ¿qué se comparte
(emparejamientos sí, automatizaciones no)? ¿se para Companion si Postgres cae? ¿esto es
configuración o funcionalidad? La última importa: **no hay ningún driver de base de datos
en el árbol de dependencias**, así que es dependencia nueva, módulo nuevo, migración y
respaldo.

**Tres opciones**: directorio compartido por NFS (sin código, pero con dos escritores
pierde datos en silencio), PostgreSQL con una instancia activa y otra en espera mediante
`pg_try_advisory_lock` (**la propuesta**), o activo/activo (resuelve un problema que nadie
tiene y reabre el de dos cosas respondiendo a la vez).

**Y una comprobación previa que puede volver innecesario todo esto**: Ricardo pidió que el
túnel del HP siga vivo si el equipo sale de la red. Eso **ya ocurre** con dos túneles
activos. La base compartida solo hace falta si **ambas** deben servir Companion, no si una
debe relevar a la otra.

**Estado: borrador.** No hay nada aprobado ni modificado.

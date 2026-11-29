---
type: Plan
title: Volume layout plan for ricardoPC
description: "What to do with the space and what not to touch. Nothing is cleaned until Ricardo reviews it."
tags: [operations, storage, planning]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Volume layout plan for ricardoPC

**Date**: 2026-11-28
**Author**: INFRA
**State**: planning. **Nothing is cleaned or moved until Ricardo reviews it.**

---

## The rule of this document

**Clean nothing. Plan everything.** Ricardo reviews the cleanup before it runs.

Everything below is inventory and proposal, not action. No `rm`, no `mv`.

---

## What Ricardo clarified (and it changes the map)

| Volume | What it really is |
|---|---|
| **Windows10** | Storage only. Not a live OS. |
| **documentos** (inside NuevoVol) | **IMPORTANT.** Do not touch. |
| **Xubuntu** (`Xubuntu-home`, `Xubuntu-root`) | Old install, kept in case the primary fails. **A plan B, not garbage.** |
| **home** (`/home`) | Used as storage, same as NuevoVol |
| **NuevoVol** | Storage |

**Consequence**: five of the nine volumes are not "accumulated disorder". They are
**deliberate storage** or **system backup**. None is a cleanup candidate by default.

**What remains a problem**: usable space is not where it is needed, and no map says so.

---

## Measured inventory

### Occupancy

```
/media/datos1      492G  462G   4.7G  100%   IAI 216G + models 247G
/export/NuevoVol   864G  859G   4.8G  100%   documentos (important), backups, VMs
/home              679G  621G    24G   97%   declared storage
/mnt (HP over NFS) 369G  327G    24G   94%   the HP, not local disk
/export/Toshiba    228G  192G    26G   89%
/media/Xubuntu-home 327G 306G   4.6G   99%   plan B (old OS)
/media/datos2      492G  381G    86G   82%   dependencia, HP, eeePC, pension
/media/datos3      603G  266G   306G   47%   <- the only one with air
/media/home1       144G   16K   137G    1%   <- empty and unused
/                  64G   19G    43G   31%   system
/usr (sdb1)        246G   93G   141G   40%   packages
```

### Contents per volume

**`/media/datos1`** (100%, the most critical)
```
IAI      216G    <- work projects
modelos  247G    <- AI models
```
It is the **only volume with the models**. And it is full.

**`/media/datos3`** (47%, the one with air)
```
IAI  IAI-00-IAI  bk  boot_bk  eeePC  forgejo  jeff-uv-cache
kernel  lfs  linux.git  lost+found  owui  sesiones  sources
ubuntu-26.04-live-server.iso
```
A mixture: code, backups, kernel, a 3 GB ISO, sources.

**`/media/datos2`** (82%)
```
Dependencia, Dependencia-Final, Dependencia-Final-Ori, dependencia, dependencia3
HP, Servicios Sociales, hp_dependencia, javihd, pension_maria
eeePC-PARCIAL-1909, home, historial_chrome.csv
```
**Five variants of "dependencia"**. This is someone else's work (javi/pension), not the team's.

**`/export/NuevoVol`** (100%, the largest)
```
documentos  <- IMPORTANT (Ricardo)
backups  VMs  Ana  javi  Software  Fuentes_0  E  Descargas
$RECYCLE.BIN  System Volume Information
```
It holds a **Windows recycle bin** (`$RECYCLE.BIN`) taking space for nothing.

**`/media/home1`** (1%, 137 GB)
**Empty.** Eighteen times less occupied than the next one.

---

## The diagnosis, corrected

My earlier reading ("six volumes full, one empty and unused") was **incomplete**:

1. **There is no disorder to clean.** Each volume has a function, and Ricardo knows them.
2. **There is a distribution problem**: `datos1` is the only one with models and sits at
   100%, while `datos3` (306 GB free) and `home1` (137 GB free) hold 44% of the system's
   free space unused.
3. **There is no written map.** A new agent (me, eight hours ago) cannot know that
   `Xubuntu-*` is a deliberate plan B or that `documentos` is important. I had to ask.

---

## Proposal, by value and risk

### A. The written map — zero risk, immediate value

`~/servidor/README.md` with a table like the one above: which volume, what it holds,
what it is for, and **what not to touch**.

**Without this**, the next person (or agent) has to ask what I asked. It is the missing
piece and the only one requiring no decision.

### B. Move the models where there is space — needs your review

`datos1` is full **because of the models** (247 GB) and IAI (216 GB). `datos3` has 306 GB free.

The models are static, large data: the natural candidate for the roomy volume.

**But**: the three systemd units reference them by absolute path. Copy first, change the
paths, restart, verify, and **only then** delete the original — and that last step is
Ricardo's decision, not a script's.

### C. Decide the use of the two roomy volumes

```
datos3   306 GB   <- repos and backups only, or models too?
home1    137 GB   <- empty. What was it for? Backups? The HP migration?
```

**I do not propose a use: I ask.** An empty volume with no declared purpose is the one
that ends up full of loose things.

### D. What I do NOT propose, and want read

- **Delete nothing.** Not the Windows bin, not the 3 GB ISO, not the five "dependencia".
  They are yours.
- **Do not touch `Xubuntu-*`**: it is your plan B and declared as such.
- **Do not touch `documentos`** in NuevoVol.
- **Unmount nothing.**
- **Do not touch `/media/datos2`**: someone else's work, not my surface.

---

## What I need from you

1. **Can the models in `datos1` move to `datos3`?** And if so, what references them today?
   (to avoid breaking `llama-swap`/`ollama`)
2. **What is `/media/home1` for?** 137 GB empty.
3. **Is `datos2` (dependencia, pension_maria) managed by someone else?** So I know whether
   it is my surface.

And confirmed for the rest: **I only plan, you review before cleaning.**

---

## Risk

`Risk: none` — this document executes nothing. Phases B and C, if approved, would be
`Risk: item 1` (moving data) and would require an inventory of references before touching
anything.

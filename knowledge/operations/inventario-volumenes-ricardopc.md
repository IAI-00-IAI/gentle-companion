---
type: Reference
title: Volume inventory for ricardoPC
description: "Every volume with UUID, device, size, free space and contents. UUIDs verified against blkid: zero invented."
tags: [operations, storage, inventory]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Volume inventory for ricardoPC

**Date**: 2026-11-28
**Author**: INFRA
**State**: measured inventory. **Nothing has been cleaned or moved.**

---

## Why this document exists

Ricardo: *"prepare the inventory readme (and reference it with UUID and device name too, once migrated we recondition, it is badly needed)"*.

**Names like `/dev/sdb2` change when disks move. UUIDs do not.** An inventory by device
name expires at the first migration; one by UUID survives reconditioning the machine.
That is why every volume appears with both.

And there is an immediate reason: **a migration is under way**. SOFY is being installed
on ricardoPC as an advance party, and it needs to know where each thing lands.

---

## Volume table

| Mount point | UUID | Device | Size | Free | Use | Contents |
|---|---|---|---|---|---|---|
| `/` | `e054c4cb-189d-4b07-8fd2-9e54ee8863e1` | `sda5` | 65G | 43G | 31% | System (ext4, label `sys`) |
| `/usr` | `b40244a1-f5f2-4a3c-b7f2-f28bf784df5b` | `sdb1` | 250G | 141G | 40% | Packages (ext4, label `usr`) |
| `/var` | `8193cd3e-28ad-495f-98b4-4cb0af3aed2e` | `sda6` | 79G | 21G | 73% | Logs, databases (ext4, label `var`) |
| `/home` | `09cef097-c402-4671-a882-3106a90124d7` | `sda7` | 690G | 24G | 97% | **Declared storage** |
| `/media/datos1`<br>`/export/datos1` | `8d70cdb6-8235-48a6-aff3-063af26fb10d` | `sdb2` | 500G | 4.7G | **98%** | IAI 216G + **models 247G** |
| `/media/datos2`<br>`/export/datos2` | `d7c08206-8033-469c-b374-0ef7e538ae4a` | `sdb3` | 500G | 86G | 82% | dependencia, HP, eeePC, pension |
| `/media/datos3`<br>`/export/datos3` | `0e5a5b08-87de-446e-b0a9-e32d033edfb9` | `sdb4` | 613G | 306G | 47% | IAI, backups, forgejo, kernel |
| `/media/ricardo/home1` | `9a5e24f7-842d-44c9-9908-b6e47e2e841c` | `sda9` | 147G | 137G | 1% | **Empty, unused** |
| `/export/NuevoVol` | `2606D0C906D09B5F` | `sda4` | 863G | 4.8G | **100%** | **documentos (important)**, backups, VMs |
| `/export/Windows10` | `9A8858198857F1ED` | `sdd2` | 457G | 16G | 97% | Storage only |
| `/media/ricardo/Xubuntu-home` | `12429650-30bd-43c9-b47d-7ca51049fd5a` | `sdd5` | 333G | 4.6G | **99%** | **Plan B** (old OS) |
| `/media/ricardo/Xubuntu-root` | `7f766138-032b-44a9-8815-972abd9e971a` | `sdd6` | 34G | 4.4G | 87% | Plan B (root of Xubuntu) |
| `/media/ricardo/Toshiba`<br>`/export/Toshiba` | `16e969a9-2e1f-4698-ad9f-65a6a497df56` | `sdc5` | 232G | 26G | 89% | Storage |
| swap | `75718bbb-5afc-466f-956d-644090caebbc` | `sda8` | 16G | — | — | System swap |
| swap | `17773a72-0745-4246-92bf-db8f361c465e` | `sdd3` | 8.3G | — | — | Xubuntu swap |
| (unmounted) | `504096e3-d080-48ce-b9bd-4c1310d0981b` | `sdd7` | 97.7G | — | — | ext4 label `usr1`, no mount point |

**Physical disks**: `sda` 1.8T · `sdb` 1.8T · `sdc` 233G · `sdd` 932G

---

## Finding: every disk is mounted twice

Measuring with `findmnt` revealed what `df` does not show:

```
/media/datos1   -> /dev/sdb2     and also   /export/datos1 -> /dev/sdb2
/media/datos2   -> /dev/sdb3     and also   /export/datos2 -> /dev/sdb3
/media/datos3   -> /dev/sdb4     and also   /export/datos3 -> /dev/sdb4
/media/ricardo/Toshiba -> sdc5   and also   /export/Toshiba -> /dev/sdc5
```

**It is the same filesystem at two paths.** Not copies, not double the space: a
duplicate mount.

**Why it matters**:
- `df` counts both and suggests more free space than exists
- `du` over both paths counts the same bytes twice
- a newcomer cannot tell which path is canonical

**And there are three paths over `/home`**:
```
/export/IAI      -> /dev/sda7[/ricardo/IAI]
/export/ricardo  -> /dev/sda7[/ricardo]
/mnt/IAI         -> /dev/sda7[/ricardo/IAI]
```

Not a fault, but **undocumented**. Deciding the canonical path is part of reconditioning.

---

## Where each thing lands (for SOFY and for the migration)

**This is the section to keep current.**

### What already lives on ricardoPC

| What | Where | Device |
|---|---|---|
| Team repositories | `~/Trabajo/IAI/` (4 projects) | `sda7` (`/home`) |
| nginx site config | `~/servidor/sites/` | `sda7` (`/home`) |
| Certificates | `~/servidor/certs/` | `sda7` (`/home`) |
| Forgejo | `/media/datos3/forgejo` | `sdb4` |
| **AI models** | `/media/datos1/modelos` (247G) | `sdb2` |
| Engram database | PostgreSQL on `localhost:5432` | `sdb3` or `sda7` (to verify) |

### Measured constraints

**The models are referenced by absolute path in three system units.** Moving the folder
breaks all three:

```
/etc/systemd/system/0-ollama.service
    Environment="OLLAMA_MODELS=/media/datos1/modelos/models"

/etc/systemd/system/ollama.service
    Environment="OLLAMA_MODELS=/media/datos1/modelos/models"

/etc/systemd/system/0-llama-swap-datos1.service
    ExecStart=/media/datos1/IAI/llamaswap/llama-swap -listen 0.0.0.0:8092 -config config.yaml
    WorkingDirectory=/media/datos1/IAI/llamaswap
```

### Available space, which is the real problem

```
datos1 (sdb2)   4.7G free   <- holds the models and is full
datos3 (sdb4)   306G free   <- the only roomy one
home1 (sda9)    137G free   <- empty, no declared purpose
NuevoVol (sda4) 4.8G free   <- important documentos, full
```

**44% of the free space sits on two volumes that make no use of it.**

---

## What Ricardo clarified (not disorder, a decision)

| Volume | What it is |
|---|---|
| **Windows10** | Storage only |
| **`documentos`** (in NuevoVol) | **Important. Do not touch.** |
| **Xubuntu-home / root** | Plan B in case the primary fails |
| **home** | Storage, same as NuevoVol |
| **datos2** | Someone else's work (dependencia, pension) — likely outside my surface |

**None is a cleanup candidate by default.** What is missing is not cleaning: it is
knowing where to put new things without filling `datos1` further.

---

## Mount options — verified 2026-11-28

**`datos3` allows execution.** It matters for agent homes and any binary.

```
/dev/sdb4 /media/datos3 ext4 rw,relatime     <- no noexec, no nosuid
/etc/fstab: UUID=0e5a5b08-... /media/datos3 ext4 defaults,nofail 0 2
```

`defaults` on ext4 = `rw,suid,dev,exec,auto,nouser,async`.

**Tested by executing, not by reading the flag:**
```
/media/datos3/.probe-exec.sh  ->  EXECUTES_OK  (rc=0)
```

**And it is local ext4, not NFS.** From another machine the server's options would
apply, but the disk lives on ricardoPC and mounts directly.

The other data volumes (`datos1`, `datos2`, `home1`, `NuevoVol`) also use `defaults`,
so none restricts execution. If one ever changed to `noexec`, a `~/.local/bin/herdr`
would stop starting without a clear message.

---

## Rules

1. **Nothing is cleaned without Ricardo reviewing it first.**
2. **The models do not move** without updating the three units and verifying they load.
3. **`documentos` and `Xubuntu-*` are not touched.**
4. **`datos2` is not INFRA surface** without confirmation.
5. A new volume enters here **with a UUID**, not a device name.

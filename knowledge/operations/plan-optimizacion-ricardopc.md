---
type: Plan
title: Optimisation and layout plan for ricardoPC
description: "Wider picture: nginx leftovers, service naming, directory layout. Nothing executed."
tags: [operations, planning]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Optimisation and layout plan for ricardoPC

**Date**: 2026-11-28
**Author**: INFRA
**State**: proposal, nothing executed

> **Overlap note**: this document covers the wider picture (storage, nginx, services,
> directory layout). The volume detail lives in `plan-volumenes-ricardopc.md` and the
> measured facts in `inventario-volumenes-ricardopc.md`. If they ever disagree, the
> inventory wins: it is measured, not proposed.

---

## Measured inventory (read-only, over SSH)

### Storage — the main problem

```
/media/datos1      492G  462G used    4.7G free  100%   <- FULL
/export/NuevoVol   864G  859G used    4.8G free  100%   <- FULL
/home              679G  621G used     24G free   97%   <- almost
/mnt (HP via NFS)  369G  327G used     24G free   94%
/export/Toshiba    228G  192G used     26G free   89%
/media/Xubuntu-home 327G 306G used    4.6G free   99%   <- FULL
/media/datos2      492G  381G used     86G free   82%
/media/datos3      603G  266G used    306G free   47%   <- the only one with air
/media/home1       144G   16K used    137G free    1%   <- empty
/                  64G   19G used      43G free   31%
/usr (sdb1)        246G   93G used    141G free   40%
```

**Six volumes above 89%.** Five of them above 94%. One large file on any of them breaks
something.

**`/media/home1` is empty with 137 GB** and nothing uses it.

### Software

```
node     v25.9.0        rustc  1.93.1
npm      11.21.1        git    2.53.0
python3  3.12.3         go     installed (version flag incompatible)
OS       Ubuntu 26.04   kernel 7.2.10
```

A complete, current toolchain. **No shortage of tools.**

### Services

**System**: nginx, cloudflared, forgejo, libvirtd, nfsdcld, lightdm, acpid, fwupd, fsidd,
`0-ollama`, `0-llama-swap-datos1`.

**User**: `engram-test`, `pi-companion`, `mpris-proxy`.

Two services with the `0-` prefix (`0-ollama`, `0-llama-swap-datos1`) use manual ordering
nomenclature. It works, but does not say what they do or what they depend on.

### Projects

```
ricardoPC:  4 in ~/Trabajo/IAI  (gentle-companion, aesthetic, gentle-shell, mistral-gateway)
HP:       106 in ~/Trabajo/IAI
```

**The difference is not a fault**: ricardoPC is the server, not the development machine.
But it should be explicit, and today it is not.

---

## Diagnosis: four structural problems

### 1. Storage grew without a map

Nine volumes mounted with no evident logic: `datos1`, `datos2`, `datos3`, `home1`,
`NuevoVol`, `Toshiba`, `Xubuntu-home`, `Xubuntu-root`, `export/Windows10`.

The names do not say what is inside or who uses it. `datos1` full and `datos3` with
306 GB free is the symptom: **space is not where it is needed**.

### 2. nginx mixes the server config with leftovers from another era

```
sites-enabled:  comfyui.torre-nueva.org, ricardopc.conf, engram-ricardopc.conf
sites-available: 17 files, among them cryptpad, openwebui (3 variants),
                 qdrant, searxng (2), mpinar, perlite, default (2), local
```

**17 files in `sites-available`, 3 active.** The other 14 belong to installations that no
longer run. Harmless while not enabled, but they confuse whoever looks.

And `torre-nueva.org` (the one with `default_server` redirecting to HTTPS without a
certificate) was disabled yesterday. It is still in `sites-available`.

### 3. Services without convention

- `0-ollama` and `0-llama-swap-datos1`: numeric prefix, no useful `Description`
- `engram-test`: the name says "test" but it is the real server
- A mix of `systemctl` (system) and `systemctl --user`: `forgejo` is system,
  `pi-companion` is user

### 4. No declared place for each thing

```
/home/ricardo/servidor/     site config (created yesterday by me)
/home/ricardo/Trabajo/IAI/  code
/media/datos*/              models, data, backups, no visible criterion
```

A new agent would not know where to put anything, or what it may delete.

---

## Proposal, by phases

### Phase 0 — the map before moving anything

Without this, any cleanup is guesswork.

- [ ] **Inventory the nine volumes**: what is in each, from when, who uses it.
- [ ] **Identify duplicates**: `datos1` full and `datos3` empty suggests something was
      copied and not deleted.
- [ ] **Write `~/servidor/README.md`** with the map: which volume for what.

**Proposed criterion for the volumes:**

| Volume | For |
|---|---|
| `/media/datos3` (306G free) | **Active data**: models, databases, repos |
| `/media/home1` (137G free) | **Backups** or the HP migration |
| `/media/datos1` (full) | Cold archive, or empty it |
| `/export/NuevoVol` (full) | Review what it is before touching |
| `/media/Xubuntu-*` | Old system: can it be unmounted and archived? |

### Phase 1 — free space where it blocks

- [ ] Empty `/media/datos1` by moving to `datos3` what is still in use.
- [ ] Review `/export/NuevoVol` (859 GB, 100%): if it is archive, decide whether it stays.
- [ ] `/home` at 97%: the `.cache` directories are usually several recoverable GB.

**Delete nothing without Phase 0.** An `rm` on a volume full of Ricardo's data is
irreversible.

### Phase 2 — order nginx

- [ ] Move the 14 inactive vhosts to `sites-available/_archivo/`. Do not delete them:
      they are a reference of configurations that worked.
- [ ] Add a `README.md` in `sites-available/` saying which is active and why.
- [ ] Rename `ricardopc.conf` to something that says what it serves
      (`portal-primary.conf`), or leave the `00-` prefix so the order is explicit.

### Phase 3 — service convention

- [ ] Rename `engram-test` -> `engram-cloud` (the name lies: it is production).
- [ ] Add a useful `Description=` to the `0-*` units.
- [ ] Document in `~/servidor/README.md` what runs in system and what in user, and why.

### Phase 4 — one place per thing

```
~/servidor/
  sites/          site configuration (exists)
  certs/          certificates (exists)
  docs/           infrastructure documentation (exists)
  scripts/        operation scripts (sync-portal.sh lives loose at the root)
  README.md       <- missing: the map
```

- [ ] Move `sync-portal.sh` and `sync-portal.log` to `~/servidor/scripts/`.
- [ ] Write the `README.md` with the complete map.

---

## What I do NOT propose

- **Delete volumes** or reformat. Space is freed by moving, not destroying.
- **Touch `/export/Windows10`** (443 GB): another machine, not my surface.
- **Uninstall services** I do not understand. `0-ollama` and `0-llama-swap` may be the
  local model someone uses.
- **Migrate the HP projects yet**: that is Phase 4 of `plan-ricardopc.md` and needs
  Ricardo's decision.

---

## What I need before starting

1. **Authorisation to inventory** the nine volumes (read-only, `du` and `find`).
   It is the only thing blocking Phase 0, and without it everything else is guesswork.
2. **Confirm which volumes are Ricardo's and which belong to another system**
   (`Xubuntu-*` looks like an old OS; `Windows10` is Windows).
3. **Decide whether `/media/home1` (137 GB empty) is for backups or for the migration.**

---

## Risk

`Risk: item 1` — Phase 1 moves and could delete irreversible data. Mitigated by prior
inventory and no `rm` until the map exists.

`Risk: item 5` — Phases 2 and 3 touch nginx and systemd on the machine serving the
portal. Every change goes with `nginx -t` and later verification.

---

## Deferred features (not infrastructure, tracked here so they are not lost)

These are product changes inside the daemon, not server work. Recorded because they
were requested and neither agent should implement them without a decision.

### Companion with a configurable PostgreSQL backend

**Requested** by Ricardo, 2026-11-29. **Status**: RFC written, not implemented, no rush.

`knowledge/architecture/companion-state-backend.md` — three options with diagrams, four
open design questions, and the measurement that reframes it: the daemon stores 115 KB of
JSON and has no database driver at all, so this is a feature, not a configuration flag.

**Open question that may make it unnecessary**: the database is only needed if both
instances must *serve* Companion. If one only needs to *take over*, the current two-tunnel
arrangement already gives that.

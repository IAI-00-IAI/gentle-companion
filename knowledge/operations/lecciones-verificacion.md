# Verification lessons — failures we have already paid for

**Date**: 2026-11-28
**Author**: INFRA
**State**: living document. Add a case when it costs real time; do not add speculation.

---

## Why this file

Every entry here is a verification that **looked correct and was not**. The common
thread is not carelessness: it is asking a question that cannot distinguish the possible
answers.

Each entry states the failure, the bad check, and the check that would have caught it.

---

## 1. A `200` tells you the service is healthy. It never tells you which instance.

**Incident** (2026-11-28, ricardoHP): two systemd units, `pi-companion.service` (old)
and `gentle-companion.service` (new), both `enabled`, both using the same supervisor.

```
pi-companion.service      held the ports :43721/22/23   <- the OLD one serving
gentle-companion.service  could not bind, exited, retried every 3 s, forever
```

**The bad check**: `curl :43721` returned 200, so the service was reported healthy.
It was — the wrong one. The new unit was the dead one and the old one was answering,
with older code, without errors, until something did not match.

**The fix**: count processes, not responses.

```bash
pgrep -c -f "supervisor.mjs"     # must be exactly 1
readlink /proc/PID/exe           # must not end in "(deleted)"
```

**The rule**: the port cannot know a second candidate exists. Any check that only asks
the port is blind to duplicates.

---

## 2. A bilingual pair can exist, list as complete, and hold one language.

**Incident** (2026-11-28): six documents named `name.md` + `name_es-ES.md`. Every `ls`
showed a complete pair. The unsuffixed files were **in Spanish**, and the "Spanish" twin
differed in 53 lines, almost all a typo corrected in one copy.

It was not a translation. It was the same text twice with a correction.

**The bad check**: `ls` for the `_es-ES` suffix, and a line count that matched.

**The fix**: open both and compare, or count the diff. A pair that differs by a handful
of lines is one document, not two.

```bash
diff name.md name_es-ES.md | wc -l   # 261-335 for a real pair; <60 is suspicious
head -1 name.md                      # must be in the other language
```

**The rule**: existence of a translation is not evidence of translation.

---

## 3. A command that succeeds has not necessarily done anything.

**Incident** (2026-11-27): a config file was "installed" three times. Two failures:

1. A file from 14:26 was copied when the guard was from 15:17.
   **`nginx -t` was green over the wrong content.**
2. The `cp` never ran (interactive sudo) and "OK" was read as success.
   **The destination stayed at 13,580 bytes.**

**What caught it**: the `mtime`, not the command. `13,580 != 16,036` told the truth when
"executed OK" said otherwise.

**The fix**: after a copy, compare the destination against the source.

```bash
sha256sum src dst      # must match
stat -c '%y %s' dst    # mtime and size, when a hash is overkill
```

**The rule**: verify the effect, not the exit code.

---

## 4. Public reachability cannot be checked by name from inside the LAN.

**Incident** (2026-11-28): two agents verified the same URL and disagreed.

```
from ricardoHP:  https://torre-nueva.net/gentle-graph/  -> 502
from ricardoPC:  https://torre-nueva.net/gentle-graph/  -> 200
```

Both were right. `/etc/hosts` maps the name to the local machine, and **the two machines
map it to different machines**. Neither was measuring the public site.

**The fix**: force the public IP.

```bash
curl --resolve "torre-nueva.net:443:188.114.97.5" https://torre-nueva.net/
```

And when one hostname must be distinguished from its twin, request something only one of
them has (a path, a header), or read the access log on the machine that claims to serve.

**The rule**: from a LAN machine, the domain name is not the public site.

---

## 5. `cf-cache-status: DYNAMIC` refutes caching, and that is useful.

**Incident**: a 404 was attributed to Cloudflare cache. The header said otherwise.

```
HTTP/2 404
cf-cache-status: DYNAMIC    <- went to the origin, which returned 404
```

**The rule**: before blaming cache, read the header. `DYNAMIC` means the origin answered;
`HIT` means nobody did.

---

## 6. A guard that does not travel with the service it protects is not a guard.

**Incident** (2026-11-28): Engram moved from ricardoHP to ricardoPC. The `Cf-Ray` guard
stayed on the old config. Verified there was no exposure — but by **absence of a route**,
not by the guard.

```
HP:        guard present, service public
ricardoPC: no guard, service NOT in the tunnel's ingress -> unreachable from outside
```

**The rule**: protection by omission (no route) survives a move; protection by a rule
that lives in a file does not, unless the file moves with it.

---

## 7. One path can be two mounts of the same disk, and `df` will not say so.

**Incident** (2026-11-28): space figures were inconsistent for hours.

```
/media/datos1   -> /dev/sdb2
/export/datos1  -> /dev/sdb2     <- the same filesystem, second path
```

**The bad check**: `df -h`, which lists both and suggests more free space than exists.
And `du` over both paths counts the same bytes twice.

**The fix**: `findmnt` shows the source device for each mount, so duplicates are visible.

```bash
findmnt -o TARGET,SOURCE,FSTYPE
```

**The rule**: before trusting a space figure, check whether the paths are the same disk.

---

## 8. A wrong UUID does not fail loudly. It fails at boot.

**Practice** (2026-11-28, volume inventory): the 14 UUIDs in the inventory were compared
against `blkid`, not copied from a partial listing.

```
UUIDs in the document:  14
UUIDs on disk:          19
UUIDs in the document that do not exist:  0
```

**The rule**: an identifier that only matters when something breaks must be verified when
nothing is broken.

---
type: Reference
title: Verification lessons — failures we have already paid for
description: "Twelve checks that looked correct and were not, each with the check that would have caught it."
tags: [operations, verification, process]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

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

---

## 9. Testing one instance and generalising is the error. Testing the one that motivated the rule is the same error with better press.

**Incident** (2026-11-29): a rule was written telling nine agents to use
`~/.config/forgejo/tokens/`. Measured afterwards: `tokens/KOS` returns 404 and the old
`kos.token` returns 200.

The rule was not tested against the nine. It was tested against the case that motivated
it — and **the case that motivates a rule always works**, or there would be no rule. What
needs testing is the others.

**The bad check**: verifying the path with the one instance you had in hand.

**The fix**: count the instances, then test each.

```bash
ls ~/.config/forgejo/tokens/ | wc -l    # how many exist?
# versus
ls ~/.config/forgejo/*.token | wc -l    # how many the rule replaced?
```

**The rule**: a written norm is not an applied norm. Measure every instance the norm
covers, not the one that suggested it.

---

## 10. An index is not the content.

**Incident** (2026-11-29): it was reported that ricardoHP's nginx did not serve
`git.torre-nueva.net`, based on `ls sites-enabled/` showing no `git.conf`.

The vhost exists — inside `ricardohp.conf`, which serves six names.

**The bad check**: listing file names and concluding what they contain.

**The fix**: search inside the files.

```bash
grep -l "server_name git.torre-nueva.net" /etc/nginx/sites-enabled/*.conf
```

**The rule**: a file name is a label, not evidence. Config that serves many names lives
in one file, and the file name says nothing about which names.

---

## 11. "My tunnel is connected" and "my name arrives through it" are two questions, and only one is in the log.

**Incident** (2026-11-29): `journalctl -u cloudflared` showed four registered connections.
That proves cloudflared reaches Cloudflare. It does **not** prove Cloudflare routes
`torre-nueva.net` to that tunnel — that mapping lives in the panel.

**The bad check**: reading `Registered tunnel connection` and concluding the public site
works.

**The fix**: measure from outside the network, or read the Cloudflare panel. From inside,
the DNS may point at an intercepted address and every local test measures that instead.

**The rule**: the log tells you about your end. The other end is a separate measurement.

---

## 12. An IP that answers the same certificate for every name is not the service you think.

**Incident** (2026-11-29): verifying public endpoints with `--resolve` against
`188.114.97.5` returned `CN=core1.netops.test` — a lab certificate — for `torre-nueva.net`,
`git.torre-nueva.net`, `example.com` and `cloudflare.com` alike.

**The bad check**: assuming an IP in Cloudflare's range is Cloudflare.

**The fix**: ask the IP for a name it cannot own, and compare.

```bash
openssl s_client -connect 188.114.97.5:443 -servername cloudflare.com </dev/null \
  | openssl x509 -noout -subject      # a lab cert here means the IP is intercepted
```

**The rule**: an endpoint that answers identically for unrelated names is not routing.
It is answering by default, and every measurement through it is about the default.

---

## Twelve are not enough, and this is the proof

**2026-11-29, evening.** Case 3 of this document was written in the morning: *a command
that succeeds has not necessarily done anything.* That afternoon, the same person edited
`/etc/hosts` with `sudo su -c 'cat >> ... <<EOF'`. The heredoc did not expand under `su`;
the command returned success and wrote nothing. It was caught only because `getent`
still returned the wrong address.

Then the retry, done properly, **ran twice** and left the block duplicated — 19 identical
lines with the same comment, both copies dated the same day.

**Writing the lesson did not immunise against the lesson.** Knowing a trap is not the
same as avoiding it: the trap is not caught by memory, it is caught by a check that runs
every time.

**What would have caught both**: count the effect.

```bash
grep -c "git.torre-nueva.net" /etc/hosts    # must be 1
getent hosts git.torre-nueva.net            # must show the intended address
```

**The rule**: for every lesson above, there is a one-line check. Run the check; do not
recall the lesson.

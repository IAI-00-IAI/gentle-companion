---
type: Session Log
title: "INFRA session log: server, migration and gateway, 28-30 Nov 2026"
description: "Record of what was done, measured and left open across three days on ricardoHP, ricardoPC and the Mistral gateway."
tags: [infra, session-log, gateway, nginx, cloudflare]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-30T08:40:00Z }
---

# INFRA session log — 28 to 30 November 2026

Three days, three fronts: the web server and its migration, agent network security, and
the Mistral gateway with its intermittent failure.

The Spanish version of this log is the primary document: `bitacora-infra-2026-11-28-a-30_es-ES.md`.
It was written in Spanish because that is where the work was discussed, and rewriting it
in English would produce a translation nobody reads. This file exists so the bilingual
pair is real, and it carries the same headings so the two can be compared section by
section.


> **REVERTED on 30 Nov at 23:00.** The four gateway commits (`903981c`, `460c08e`,
> `ae27ac6`, `acd7e4e`) were reverted at Ricardo's request after part of one session's
> message appeared in another session's response. `gateway.py` is identical to its
> previous state; `capture.py` no longer exists.
>
> **It is not confirmed which commit caused it.** None of the four touches shared state
> and all run inside a single request. The buffering from `acd7e4e` is the first suspect
> because it is the only one that changes how a response is assembled, but that is a
> hypothesis, not a measurement. If the symptom returns with a clean gateway, the cause
> is somewhere else.
>
> **What still holds in this document**: the diagnosis (closing tags with no arguments,
> `U+FF5C`, the journal showing `forwarded=0B`), the measurements, and the 443 closure.
> **What no longer holds**: that the gateway has retry or normalisation.

---

## 1. The server: ricardoPC as primary

nginx was installed and stopped on ricardoPC. It now serves the public portal, with the
Cloudflare tunnel pointing at it.

```
torre-nueva.net              portal + /conta /design /gentle-graph
www.torre-nueva.net          placeholder
torre-nueva.com / .org       all three domains to the same portal
git.torre-nueva.net          Forgejo, proxy to ricardoPC:3000
companion.torre-nueva.net    proxy to the HP (192.168.2.20:80)
dev.torre-nueva.net          LAN ONLY, department workspace
engram.torre-nueva.net       Engram Cloud
default_server               444, closes connections with no valid name
```

### Four failures that cost time

**1. `/kos/` was public.** 31 files with `/home/ricardo` paths, private conversations and
unpushed repository state. KOS caught it. Closed with `410 Gone`, not a 404: a 404 invites
further searching, a 410 says it was withdrawn.

**2. `https://` landed on the Engram vhost.** Port 443 had only two server blocks and
`git.` was in neither, so nginx handed it to Engram — which proxies to a dead backend. The
user saw a 502 that looked like Engram.

**3. The certificate did not cover the new names.** Four SANs. Regenerated with eleven,
and `https://` started working for all of them.

**4. `/etc/hosts` carried the same name twice.** `torre-nueva.net` on lines 3 and 4 with
different IPs: the first won, and reordering the file would have changed which machine
served the domain. Rewritten with one name per line.

### One fact that explains every space figure

**Every disk is mounted twice:**

```
/media/datos1  -> /dev/sdb2
/export/datos1 -> /dev/sdb2      the same filesystem
```

`df` counts both and suggests more free space than exists. `du` counts the same bytes
twice. That is what made the figures inconsistent for hours.

And the real distribution: six volumes above 89 %, one with 137 GB free and unused. **Not
a shortage of space: space in the wrong place.**

---

## 2. Agent security

### Port 443 was open to the agents

```
nftables: meta skuid {992,993,994,999} tcp dport 443 accept   no destination filter
nginx:    LISTEN 0.0.0.0:443
```

An agent reached nginx through `127.0.0.1:443` **and** `192.168.2.20:443`. No route
returned data without authentication, so it was surface, not a hole — but it had to close
before the sandbox GUI with destructive actions sat behind nginx.

**The rule, improved by ORQ:**

```
meta skuid {992,993,994,999} oifname "lo" tcp dport 443 drop
```

`oifname lo` rather than a list of addresses: **a `daddr` list expires silently when a new
address appears.** The interface describes the path.

Verified with `setpriv --reuid=994`, the agent's real uid:

```
agent -> 127.0.0.1:443      000
agent -> 192.168.2.20:443   000
user  -> portal             200
agent -> api.mistral.ai     404   still reaches the internet
```

### And a decision about Companion

**It stays asymmetric on purpose.** Mirroring the frontend does not help because each
daemon keeps its own state: a phone paired with one would see "no sessions" on the other,
with no error. One site is better than two inconsistent ones.

---

## 3. The gateway and the delimiter failure

### The diagnosis, in layers

The first reading was "truncated". It was not.

**Layer 1 — the journal already ruled it out.** 20 `stream cut` entries, **all
`forwarded=0B` with `Broken pipe`**: the client hung up, no content was cut. And zero
`stream cut mid-event`.

**Layer 2 — the delimiters arrived with a fullwidth bar.** `U+FF5C` where `U+007C`
belongs. Three versions of the regex were needed:

```
my first:      <|DSML| parameter>   ok    </|DSML| parameter>   missed
my second:     lookaround on letters, missed the </ form
ORQ's:         DSML as discriminator, all four forms ok
```

**`DSML` beats a lookaround**: legitimate CJK carries a fullwidth bar but never the word
`DSML`.

**Layer 3 — and this closed it: the capture of the raw `.sse`.**

```
107 characters:
'Los scripts están...

<|DSML| parameter>
</|DSML| invoke>
</|DSML| calls>'
finish_reason: stop      tool_calls: 0
```

**Three closing tags, no function name and no arguments.** The model emitted an empty
call. **There was nothing to parse**, so no layer could repair it.

### The fix: retry, not a parser

With the cause confirmed, the gateway retries instead of interpreting. It works because
the failure is intermittent.

**Measured in production: 17 occurrences, 0 give-ups, 17 recovered.**

When the 4 attempts run out, `finish_reason` becomes **`error`** instead of `stop`: the
client learns the turn is broken instead of believing the model answered that.

**Cost accepted**: the gateway buffers the stream before sending. The client no longer
sees tokens appear — the only way to be able to retry, because a retry after
`send_response` would write a second status line.

### The four commits

```
460c08e  delimiter normalisation
ae27ac6  DSML discriminator (ORQ's form)
903981c  opt-in capture of the request/response pair
acd7e4e  retry + finish_reason error
```

---

## 4. What stayed open

| Front | State |
|---|---|
| **Report to Mistral** | Evidence complete, needs writing and sending |
| **Buffering vs streaming** | PINTO's call: tokens or retry, not both |
| **SHELLY and the render** | The `.jsonl` already holds the fullwidth bar in 84 messages; the visible cut still points at whoever paints |
| **Companion with PostgreSQL** | RFC written (`b919bce`), not implemented, no rush |
| **HP migration** | Plan written, blocked on authorisation and on `/media/home1` |

---

## 5. What I learned, and it is not technical

**A `200` says the service is healthy. It never says which one.** Two `enabled` units with
the same supervisor: the port answered from the old one, with older code, without errors.

**`journalctl -u` on a user unit returns `-- No entries --`, which looks like "clean" and
means "you asked in the other scope".** That emptiness led to concluding the gateway was
ruled out. It was, for a different reason.

**Both `U+FF5C` sweeps were wrong at the same time** — one pattern too narrow, one too
loose, with the same file in front of us. **`repr()` settled it, and `repr()` interprets
nothing.**

**And the most expensive one: writing the lesson does not immunise.** "A command that
succeeds has not necessarily done anything" was written that morning; that afternoon a
`sudo su -c` with a heredoc wrote nothing, returned success, and the `/etc/hosts` block
duplicated on the retry.

**The only defence that worked throughout: measure again with a different instrument.**

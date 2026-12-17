---
type: Plan
title: Connection methods — relay1 (Mahdi-mortazavi/relay) does not apply
description: This is not a tunnel or a connection method for the companion — it shares an Android phone's internet to a Windows PC, the opposite direction — with the evidence and the one theoretical corner that is not worth it.
status: draft
tags: [plan, connection, tunnel, remote]
generated: { by: agent:CODY, at: 2026-12-17 }
---

# Connection methods — `relay1` (Mahdi-mortazavi/relay)

> **Verdict: does not apply.** This is not a connection method for the companion. Nothing
> below is a plan to implement; it is the answer with its evidence, and the one theoretical
> corner that is not worth a line of code.

## What it is (read from its own docs)

`/media/home1/Trabajo/IAI/relay1`: **"Share your Android phone's internet — mobile data,
Wi-Fi or its VPN — with your Windows PC. Every app on the PC, TCP and UDP, through one
encrypted WireGuard tunnel … No root · No account · No server · Nothing leaves your two
devices"** (`README.md`). Its `docs/architecture.md` says it plainly: Android is the
WireGuard **endpoint** (server, `wireguard-go` + gVisor), Windows is the **client** whose
WinTun adapter has **"whole system routed through it"**, tunnel subnet `10.13.37.0/24`
(phone `.1`, PC `.2`), and while sharing the phone re-decides where the **PC's** traffic
leaves. The two devices must already reach each other — same Wi-Fi, the phone's hotspot,
or USB.

## Why it is not a connection method for us

**The direction is backwards.** The companion's problem is: *the phone's browser must
reach the daemon on the PC*, over an address and a scheme a browser can open — HTTPS for
the PWA, the service worker and the notifications. `relay1` shares the **phone's internet
with the PC**: it is the **PC's** traffic that goes out through the phone. It publishes no
URL, no listener, no certificate, no hostname for a phone to open: the phone is a
gateway, not a place that serves the PC's daemon. It is the opposite of `relay-tunnel`
(P2P toward the daemon) and of `portal-tunnel`/`relay` (a URL toward the daemon).

**And the platform and the topology rule it out even as a LAN substitute.** It exists only
for Android → Windows; the daemon runs on Linux/macOS/Windows indifferently, and the
browser in question is on the phone. It also adds nothing where a path already exists: the
two devices must be on the same Wi-Fi, hotspot or USB cable for the WireGuard tunnel to be
carried at all — exactly the situation where the daemon's LAN direct path already works
(README "LAN direct", `connection-methods.md` §1). What it solves — "the PC has no internet
without the phone" — is a need the companion does not have: the daemon's problem is
reachability from outside, not internet *for* the PC.

## The one theoretical corner, and why it is not worth it

The WireGuard subnet does give the phone an address for the PC (`10.13.37.2`), so in theory
one could bind the device surface to that address (`device_bind`), add
`http://10.13.37.2:43722` to `PI_COMPANION_ALLOWED_ORIGINS` and let the phone's browser open
the console while both apps are sharing. That is still **plain HTTP** (no PWA, no
notifications), **only Android + Windows**, **only with the two devices next to each other**
— and therefore a worse LAN, not a remote path. It does not answer the question this
series of plans exists for.

## Sources read

- `/media/home1/Trabajo/IAI/relay1`: `README.md`, `docs/architecture.md` (Overview,
  Transport/Route, Windows).
- `odd/plans/connection-methods.md` (the reachability ladder and the constraints).

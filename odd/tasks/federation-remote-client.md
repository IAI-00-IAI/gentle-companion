# The remote client sees the federation

A paired phone cannot see the peers this computer is federated with, and cannot invite or accept
one. Three separate layers stop it, and only one of them is a decision anyone made this week.

## Specs

**S1.** Ricardo's request, verbatim:

> «un cliente remoto debería poder ver (e interactuar) con los nodos y/o sesiones federadas… con
> autentificación validada por ambos servidores»

**S2.** Reading the federation from a paired device is **allowed**: identity and peer list, as JSON,
on the device surface. This reverses the rule at `ui/src/routes/+layout.svelte:28` and the guard at
`:129`, which hid the surface because «a phone must not be able to enumerate the federation»
(spec S14). **The old justification is written down as superseded, not deleted** — a rule that
disappears without its reason invites the next reader to re-derive it wrongly.

**S3.** ~~Writing to the federation from a paired device is **not allowed**~~ — **SUPERSEDED by S8
and S10 (2026-12-07).** The reasoning below is kept because it was correct about the danger and
wrong about the remedy: it concluded «forbid the write» where the answer was «gate the write on a
person». What survives from it: the level is still «what WE allow them», so a remote client
editing the level is a client editing its own permission, and that operation stays admin-only
with a code like the rest.

~~A lost appliance must not be able to change who this daemon trusts.~~ **Still true, and now
achieved by S10** — the code is read off the computer by a human, so the appliance alone cannot
change anything.

**S4.** The test asserts the **content type**, never the status. The device surface ends in
`.fallback(get(assets::serve))` (`main.rs:2062`), so an unhandled `/api/federation/*` answers
**HTTP 200 with `text/html`** — the SPA shell. A status assertion passes on exactly the broken
state, which is how the morning of 2026-12-07 was spent: the phone asked for identity, got a web
page with a 200 on it, and nothing said it had failed.

**S5.** The rule in `main.rs:1968` is **narrowed, not broken**: the federation surface keeps its own
listener (`:43724`) carrying Ed25519 signatures for other servers. The device surface (`:43722`) is
a paired appliance with `require_device_origin` and a device token. Mounting a **read-only** copy of
two API routes there does not expose the federation to a foreign server; it exposes it to a client
that is already paired. The comment gains this distinction, because as written it reads as
"never", and "never" is no longer true.

**S6.** `GET /api/federation/invite` answers `503` with no `tailcat` tunnel because there is no
transport key. That is a real precondition, not a bug, and it is surfaced as such rather than
masked behind a generic message.

**S7.** ~~Invitations are accepted **on the server that receives them**, not on the phone. The
handshake both servers validate is the peer-to-peer signed path; the phone is a viewer.~~
**SUPERSEDED by S8 (2026-12-07): the phone executes.** What survives, and is what «validada por
ambos servidores» was always about: the peer-to-peer handshake is still validated by **both
servers** with Ed25519 — the phone triggers it and carries a code, but the trust decision between
two daemons never becomes the phone's.

**S8.** Ricardo reversed S3, verbatim:

> «Me gusta la opción de "Ver + invitar + aceptar + dar de baja" pero como dices, por seguridad,
> debería estar acompañada de una autorización de admin (p.ej. entrada manual de código, similar a
> la del registro)»

So the remote client **executes** all four, and each one requires an admin authorization by
typed code. It is not read-only, and it is not free write: it is **authorized write**.

**S9.** The authorization code is the one `pairing` already implements, reused rather than
reinvented: `start_pairing` mints a code and an invite, `take_invite` consumes it **once**
(`remove`), the code is normalized so `ab12-cd34`, `AB12 CD34` and `ab12cd34` are the same
attempt, a `5`-minute TTL bounds it, and `CODE_FAILURE_LIMIT = 10` misses inside
`CODE_FAILURE_WINDOW_SECS = 600` withdraws **every** open invitation. Reusing it also reuses
those four properties, which is exactly why it is the right mechanism: a new one would have to
earn them again.

**S10.** **The authorization lives in a person, not in the appliance.** A lost phone cannot rewrite
who this daemon trusts because the code is read off the computer by a human and typed on the
phone. That is the property to defend, and it is stronger than «do not let the phone write»: it
makes the phone's write harmless.

**S11.** Each write operation mints and consumes **its own** invitation: `invite`, `accept`,
`remove`. One code does not authorize a second operation, because a code that authorizes a class
of operations is a session, and a session on a lost phone is the problem again.

**S12.** **Where the deciding surface is.** The code is minted on the console (`:43721`, no
credentials, a person at the machine) and consumed by the paired device (`:43722`, device token).
The device surface must **not** mint codes: a phone that can mint its own authorization code has
authorized itself.

**S13.** The authorization is checked **before** the operation runs and after the device token,
so a refusal costs nothing: no peer is written, no tunnel is opened, no partial state.

## Tasks

- [x] **T1** — RED test: device reads `/api/federation/identity` and `/api/federation/peers` and
      must receive `application/json`. Assert content type, not status (S4). Commit with the fix.
- [x] **T2** — RED test: device may not `POST /api/federation/peers` nor `DELETE .../{fp}` (S3).
- [x] **T3** — Mount the two read routes on `remote_router`, behind `require_device_origin` and the
      device token, as a narrowed copy of the admin handlers (S2, S5).
- [x] **T4** — Narrow the comment at `main.rs:1968` and record what the rule protected and what it
      does not (S5).
- [x] **T5** — Nav entry and route guard: `/federation` visible to a paired client, with the S14
      justification marked superseded and the new reason written beside it (S2).
- [ ] **T6** — Invite view shows the `503`-without-tunnel precondition for what it is (S6).
- [ ] **T7** — `odd/tasks/federation-remote-client.md` reconciled with what shipped.
- [x] **T8** — `POST /api/federation/authorize` on the **console**: mint a code for one operation
      (`invite` | `accept` | `remove`), reusing `start_pairing`'s shape (S8, S9, S12).
- [x] **T9** — RED: a device write with **no** code is refused, and the refusal is the code's, not
      an origin or token error (S10, S13).
- [x] **T10** — RED: a code minted for `remove` does not authorize `invite` (S11).
- [x] **T11** — RED: a consumed code cannot be replayed, and 10 wrong codes withdraw every open
      invitation (S9).
- [x] **T12** — The three device write routes, each behind token + code, running the **same
      handler** the console runs so the two surfaces cannot drift (S8).
- [x] **T13** — The device surface must not expose the minting route: a test, not a comment (S12).

## Log

**L1** — Ricardo, to ORQ, handing the Companion implementation to CODY:

> «Ricardo me lo pidió explícitamente: en la sesión anterior me cargué de implementación y se me
> llenó el contexto con tareas mezcladas.»

**L2** — ORQ's brief, 2026-12-07 10:52, and the three numbers, verified against the tree before
acting: `43722` device, `43721` admin, `43724` federation. All three confirmed at
`server/src/main.rs:91,94,106` and `server/src/config.rs:17`. Base `eca8e2a`.

**L3** — **Correction to ORQ's brief, measured.** ORQ said mounting `/api/federation/*` would expose
`POST /peers` and `DELETE /peers/{fp}`, and that the level would let a remote client raise its own
permission. The write routes are in `local_router` (`main.rs:1992-2032`), not in
`FEDERATION_ROUTES` (`main.rs:952`). And `FEDERATION_ROUTES` holds **two routes, both
`Access::Read`**; its only `Access::Write` entry is `#[cfg(test)]`. So the exposure ORQ feared was
already absent from the list, and the decision is narrower than the brief assumed: there is no
write access to copy, and the level is not routable from either surface by a device.

**L4** — RED observed before the fix, 2026-12-07:

```
/api/federation/identity on the device surface answered text/html; charset=utf-8, not JSON.
The asset fallback serves the SPA shell with a 200, so a status-only assertion passes on this
exact failure. Body begins: <!doctype html>
```

`a_paired_device_cannot_enlist_or_remove_a_peer` passed on the same run, which is S3 already true
by accident: the route was never mounted. That test guards against it being mounted later with a
write method.

**L5** — ORQ asked, before the routes were written, which guard covers them: origin, or origin
plus device token. **Measured, and the answer was worse than the question.**
`api_federation_identity` and `api_federation_peers` take only `State` and never call
`authorize_device`, because the console that calls them has no credentials. And
`require_device_origin` does not supply the check: its own doc says a request **without** an
`Origin` header "stays allowed", which is every non-browser client, and it consults
`device_origins` rather than the bind address. Mounting the handlers unchanged would have
published this machine's peer list to anything that reached the port. Hence
`require_device_token`, and hence T1 being a content-type assertion: a `200` would have hidden
it.

**L6** — Mutation check on L5's test, 2026-12-07: guards removed, and the test reported
`/api/federation/identity answered 200 OK with no device credential; the origin guard is not a
credential`. Restored, it passes. So the test fails for the reason it claims, not because the
route was absent.

**L7** — Suite at `eca8e2a` + these changes: **335 passed, 0 failed, 2 ignored.** `git diff
--stat`: 57 lines added to `main.rs`, 113 to `tests.rs`, **0 removed**. No line of `local_router`,
`federation_router`, `FEDERATION_ROUTES` or PINTO's UI moved.

**L8** — Write side stays unbuilt on purpose: ORQ does not authorize it without Ricardo's answer
on whether a lost appliance may execute an enlistment. That is product and security posture, not
mine to decide.

**L9** — **Ricardo reversed S3 and S7, verbatim:**

> «Me gusta la opción de "Ver + invitar + aceptar + dar de baja" pero como dices, por seguridad,
> debería estar acompañada de una autorización de admin (p.ej. entrada manual de código, similar a
> la del registro)»

The client executes all four; each write carries a typed admin code. Not read-only, not free
write: **authorized write**. S3 and S7 are struck through with the superseding spec named, never
deleted, because both were right about the danger and wrong about the remedy.

**L10** — Design decision: **reuse `pairing`'s code, do not invent a mechanism.** `take_invite`
already gives one-use consumption (`remove`), code normalization (`ab12-cd34` = `AB12 CD34` =
`ab12cd34`), a TTL from `pairing_ttl_minutes` (default 5), and `CODE_FAILURE_LIMIT = 10` misses
inside `CODE_FAILURE_WINDOW_SECS = 600` withdrawing every open invitation
(`main.rs:217-218`). Reusing it reuses those four properties; a new mechanism would have to earn
them again. The one thing added is `operation: Option<FederationAuth>` on `PairingInvite`, which is
`None` at both existing construction sites, so neither pairing path changed.

**L11** — **A tautological test, caught by mutation, second time in one session.** The first
version of `a_code_for_one_operation_does_not_authorize_another` sent `{"key": ...}` where the
handler needs `signingKey`/`transportKey`/`level`, all `#[serde(default)]`. The enlistment was
refused as `Invalid` → 400, so the test passed while proving nothing about the code. Rewritten
with `new_peer_body`, the mutation finally turned it red. **And the mutation itself first reported
green because a `str.replace` silently did not match** — so the mutation check had to be written
to assert its own application (`assert target in s`, then `grep -c MUTATION`) before its result
meant anything. A mutation that did not apply looks exactly like a test that works.

**L12** — Suite after the write side: **338 passed, 0 failed, 2 ignored.** `svelte-check`: **0
errors, 0 warnings.** `package.json` / `package-lock.json` untouched.

**L13** — **Not run: `ui` vitest.** `ui/node_modules` does not exist in this worktree, and
`npx vitest` fetched a foreign copy that failed in `vite-plugin-sveltekit-setup`. Installing
dependencies is not mine to do unasked, so the UI suite is **unverified** here and reported as
such rather than assumed green from `svelte-check`.

**L14** — The independent verification ORQ ran confirmed the three findings by mutation of its own:
the token guard is real and both sites are covered separately; the minting route is console-only
(the device answers `405`, and mounting it fails the test with its own message); the `925cca5`
merge is clean and the field survives. And the two tautological tests now fail for the right
reason — removing the operation check fails with `201 Created`, an enlistment that went through,
not the `400` that fooled the first version.

**L15** — Three corrections, each with its own RED first.

**B1 — `accept` was defined and never consumed.** `FederationAuth::Accept` existed at the enum and
appeared at zero call sites, and the device surface mounted two writes where the spec asks three.
A defined-but-unused variant is worse than a missing one: it reads as implemented. Now
`device_import_invite` wraps `api_federation_import`, so the no-tunnel precondition a caller sees
is the console's own `503`, not a `500` invented here.

**A1 — the code was consumed before the body was validated.** A typo in `level` spent the person's
authorization and answered `400`; the human who read that code off the screen had to walk back to
the computer for a mistake that wrote nothing. The fix is order, and it needed one extraction:
`add_peer`'s validation lived inside the writing function, so `check_new_peer` was pulled out and
both callers now use it. Still one validator, no second rule set to drift.

**A3 — the device chooses no level, and it is Ricardo's decision:** «el nivel lo fija el servidor
con su `federationDefaultLevel`, y el device no puede subírselo». `new_peer.level = None` here and
`unwrap_or(default_level)` in `api_federation_add_peer` does the rest. The console is untouched,
because the level is the operator's decision on their own machine — and the test asserts **both**
halves, since closing it too far is the other way to be wrong.

**L16** — RED observed for all three before the fix: `"level":"write"` on a device enlistment, `401`
with a burned code, `405` for the unmounted route. Then each mutation, each asserting its own
application first (`assert target in s`, then `grep -c MUTATION`):
- drop `new_peer.level = None` → A3 fails with `"level":"write"`.
- consume the code before validating (the original order) → A1 fails with `401`, the burned code.
- unmount `/api/federation/invite` → B1 fails with `405`.

**L17** — Suite: **341 passed, 0 failed, 2 ignored.** Three files, 264 lines added, 6 removed.
Not rebased, not merged, not pushed.

**L18** — **A privilege escalation, found while measuring A2 and worse than A2.** `take_authorization`
matched on `operation == Some(needed)`; `take_invite` matched on the eight characters alone. Both
read the same `pairings` map, so a code the console minted to authorize an enlistment was a valid
pairing code:

```
POST /api/federation/authorize {"operation":"invite"}  -> code
POST /api/pairing/claim       {"code": <that code>}    -> {"deviceId":"...","token":"636b39cb..."}
```

**Measured before fixing.** The weaker credential bought the stronger one — a device token opens
sessions, files and the federation — and it consumed the human's authorization on the way out.

**L19** — **The `Option<operation>` is a type that lies, and the reason is worth its own
paragraph.** `None` does not mean "no operation"; **`None` means pairing.** A reader who sees
`Option` and reads "optional" derives that a pairing invite authorizes whatever asks for it, which
is exactly the hole L18 measured. Written here so the next reader does not have to find it:
**the field is not optional, it is two variants spelled as an absence.** Two maps would say this in
the type; one map with a filter says it in a comment, and comments do not fail tests.

**L20** — **The invariant has two directions and only one had a test.** ORQ asked me to check
rather than assume, and it was missing:

```
federation code -> pairing   : NO   (a_federation_code_cannot_pair_a_device)
pairing code    -> federation: NO   (a_pairing_code_cannot_authorize_a_federation_write)  <- added
```

**A property with one direction is a filter, not a property.** Each is mutated: dropping the
`operation.is_none()` filter in `take_invite` pairs a device (`{"token": ...}`), and dropping
`operation == Some(needed)` in `take_authorization` enlists a peer (`201 Created {"label":
"smuggled"}`). Both directions now fail for their own reason.

**L21** — **A test is not finished until its mutation fails.** Three of my own tests passed today
for the wrong reason and **all three were found by mutation, none by reading**: a body the registry
refused as `Invalid` (proving nothing about the code), a mutation whose `replace` never applied
(proving nothing about anything), and an A2 test that claimed by invitation token instead of by
code, so it passed with the counters still shared. ORQ's `assert!(reply.contains(&fingerprint))` is
the fourth of the same family, also found by someone else.

> **A new test does not count as finished until its mutation fails. If it cannot be mutated, its
> subject cannot be known.**

The reason this belongs here and not in a retrospective: the failure mode is invisible. A test that
passes for the wrong reason is green, and green is what everyone reads.

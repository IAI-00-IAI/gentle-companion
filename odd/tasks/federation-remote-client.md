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

**S3.** Writing to the federation from a paired device is **not allowed**: enlisting a peer,
removing it, `accept-key`, and the level. A lost appliance must not be able to change who this
daemon trusts, and the level is «what WE allow them», so a remote client editing it is a client
editing its own permission.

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

**S7.** Invitations are accepted **on the server that receives them**, not on the phone. The
handshake both servers validate is the peer-to-peer signed path; the phone is a viewer. Ricardo's
«validada por ambos servidores» is satisfied by the servers, and the device only triggers it.

## Tasks

- [x] **T1** — RED test: device reads `/api/federation/identity` and `/api/federation/peers` and
      must receive `application/json`. Assert content type, not status (S4). Commit with the fix.
- [x] **T2** — RED test: device may not `POST /api/federation/peers` nor `DELETE .../{fp}` (S3).
- [x] **T3** — Mount the two read routes on `remote_router`, behind `require_device_origin` and the
      device token, as a narrowed copy of the admin handlers (S2, S5).
- [x] **T4** — Narrow the comment at `main.rs:1968` and record what the rule protected and what it
      does not (S5).
- [ ] **T5** — Nav entry and route guard: `/federation` visible to a paired client, with the S14
      justification marked superseded and the new reason written beside it (S2).
- [ ] **T6** — The invite view shows the `503`-without-tunnel precondition for what it is (S6).
- [ ] **T7** — `odd/tasks/federation-remote-client.md` reconciled with what shipped.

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

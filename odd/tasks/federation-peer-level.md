# Make the peer level mean something

`meta.level` is stored, validated and displayed, and nothing consults it. An operator who sets a
peer to `read` has restricted nothing, and the interface shows a permission that does not exist.

## Specs

**S1.** The level lives in OUR registry for a peer. It is therefore **what we allow them to do to us**, never what they allow us. The inverse permission lives in their registry and is not visible from here.

**S2.** It is enforced on the signed path, where the fingerprint is verified. **Never on the tunnel:** `--allow` says "this key may open the pipe", not "this key may write". Enforcing there would be theatre with the appearance of security.

**S3.** The check is an explicit list, not "everything that is not GET". A new POST must be denied until someone decides otherwise; a rule of thumb opens or closes a read the day a read is added as a POST.

Read, for any level: listing peers, reading activity, reading identity, measuring a peer.
Write, for `write` only: anything that changes this daemon's state at the peer's request.

**S4.** A refusal is a 403 that names the level, and it is recorded as "refused by level", never as an authentication failure. Confusing the two makes the interface show the wrong remedy: pairing instead of raising the level.

**S5.** Today no write operation exists on the federation surface, so the check must be in place and provably reachable, not merely planned: a test must show a `read` peer refused on the first write route the day one exists, and until then the refusal path is exercised by a test-only route or by a unit test of the guard itself.

**S6.** The interface label says whose permission it is -- "can write here" -- and does not suggest symmetry it cannot show.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S4 | inline | — |
| T2 | S5 | inline | — |

## Log

L1 (user): lista explícita por operación. Un POST nuevo nace denegado y alguien decide.

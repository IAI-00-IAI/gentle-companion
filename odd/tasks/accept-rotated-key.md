# Accept a rotated signing key

A peer that regenerates its signing key becomes `identity-mismatch`: something answered and it is not
who we registered. Today the only remedy is to remove the peer and register it again, which loses
its label, level and address.

This accepts the new key from the console, safely.

## Specs

**S1. The fingerprint is the directory name, verified against the key.** `peers.rs` says a peer is a
directory named by the fingerprint of its signing key, and the name is verified against the key, not
supplied. So accepting a rotation is **renaming the directory and rewriting the key**, not updating a
field.

**S2. Nothing is destroyed before its replacement is verified.** The old directory is removed only
after the new one is staged, written and its key checked. A rotation that fails half way must leave
the old peer working — the staging and rename `add_peer` already uses, reused and not reinvented.

**S3. The new key must hash to the fingerprint that answered.** `identity-mismatch` says only that
the reply did not match expectation; **it does not carry the new key.** The report already carries
`seen_fingerprint`, so the caller supplies the key and this checks its hash against that value.
**If it does not match, refuse and say which fingerprints differ** — accepting an uncorrelated key
replaces one identity with another, which is worse than no button.

**S4. Only from a peer in `identity-mismatch`.** Not a general "replace the key" control: a control
available on any peer is one used by mistake the day somebody rotates on purpose.

**S5. The confirmation names both fingerprints**, expected and answered, as the row already does.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S4 | inline | — |
| T2 | S5 | PINTO | — |

## Log

L1 (user): un botón para aceptar la huella nueva, desde la fila en identity-mismatch.
L2 (PINTO): el endpoint es del que escribió el staging; la pantalla, suya.

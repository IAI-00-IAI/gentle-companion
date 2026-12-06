# An invitation to federate

Registering a peer today means copying four values between two machines by hand: the public signing
key, the transport key, the tunnel address and the endpoint. This is the operator's tool for that,
and it stays out of band on purpose.

## Specs

**S1. An invitation is a text the operator can send over a channel they already trust.** Not a
protocol exchange: `whoami` verifies the caller, so it cannot introduce a caller the other side has
never heard of. Trust has to start somewhere, and it starts with a person sending a file.

**S2. The invitation carries what the receiver needs, and never a private key.** The signing public
key, the transport key, the tunnel address, the endpoint, a label, and when it was issued. The
private half is generated where the daemon runs and never leaves it.

**S3. The fingerprint travels inside and is checked on import.** It is the sha256 of the public key.
If it does not hash to the key, the file was altered or belongs to something else, and importing it
would register a peer under a name its key does not support — the lie the registry already refuses
to load. Checked before anything is written.

**S4. An invitation expires.** `issuedAt` plus a lifetime, refused after it with a message naming
how old it is. A month-old invitation is one somebody found in a chat log.

**S5. Importing is an act, not an effect.** The file fills a form; a person confirms. Nothing is
registered by opening it. The button is the decision, and it is the same rule as every other
change of trust in this daemon.

**S6. What an invitation cannot promise is visible.** It says nothing about whether the peer will
accept us: that is their registry, and it is not visible from here. The interface must not suggest
symmetry the file cannot carry.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S4 | inline | — |
| T2 | S5, S6 | PINTO | — |

## Log

L1 (user): un mecanismo que permita enviar una invitación o solicitud de alta.
L2 (user): sigue siendo fuera de banda; lo que cambia es que deja de ser copiar cuatro valores.

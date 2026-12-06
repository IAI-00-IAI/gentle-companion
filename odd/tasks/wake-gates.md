# Wake gates: who may interrupt a session, and who says so

An intercom message is injected into the prompt today, always:
`pi.sendUserMessage("New intercom message above.", { deliverAs: "steer" })`. Injecting and
receiving are the same event, so a peer with no write permission can still interrupt any session.

This separates the two: a message is always recorded and displayed, and injection is a decision
with three gates.

## Specs

**S1.** Three gates, ANDed, each defaulting to denial:

| gate | owner | protects |
| --- | --- | --- |
| **origin** | the sender, about itself | its own agent waking others unasked |
| **destination** | the receiver, by the peer's level | a `read` peer interrupting us |
| **session** | the receiver, by session | a session that does not accept being cut |

`wake = origin && destination && session`. The first `false` decides; nothing compensates.

**S2.** The origin gate is a statement, not a proof. The receiver cannot verify the sender's policy,
so the envelope carries `wake_requested` and the receiver treats it as a claim, then applies its own
two gates. A compromised peer setting `wake_requested: true` only reaches its other two gates.

**S3.** The session gate is a boolean, `interruptible`, not a `read`/`write` level. The level already
says what a peer may do; this says whether that session accepts being cut. Two levels would restate
the peer's question and invent "which wins".

**S4.** A message that is not injected is still recorded and still shown, with its sender, session,
timestamp and id. "Not injected" is not "lost".

**S5.** Every gate that denies is named. For any peer and any session, the state of all three gates
is visible without reading a log: `wake=no (destination: peer level is read)`.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S2, S5 | inline | — |
| T2 | S3, S4 | inline | — |

## Log

L1 (user): wake = origin && destination && session, y el que restringe se nombra.
L2 (user): el nivel de sesión es un booleano, `interruptible`.

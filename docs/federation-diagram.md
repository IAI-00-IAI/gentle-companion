# Federation: block diagram and flow

Plain ASCII, readable in a terminal at 100 columns. Every box names the module that
implements it, so the diagram and the code can be checked against each other.

---

## 1. Two daemons, one tunnel

```
        NODE A (data_dir A)                        NODE B (data_dir B)
 +-------------------------------+        +-------------------------------+
 | identity (Ed25519)            |        | identity (Ed25519)            |
 |   federation_identity.rs      |        |   federation_identity.rs      |
 |   fingerprint = sha256(pub)   |        |   fingerprint = sha256(pub)   |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
                 | signs every request                    | signs every request
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | peers/ registry               |        | peers/ registry               |
 |   peers.rs                    |        |   peers.rs                    |
 |   peers/<fp>/signing.key      |        |   peers/<fp>/signing.key      |
 |   peers/<fp>/transport.key    |        |   peers/<fp>/transport.key    |
 |   peers/<fp>/meta.json        |        |   peers/<fp>/meta.json        |
 |     {label, level, endpoint}  |        |     {label, level, endpoint}  |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
      transport.key list                      transport.key list
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | tailcat tunnel                |        | tailcat tunnel                |
 |   server/src/tailcat.rs       |<======>|   server/src/tailcat.rs       |
 |   --key=<persisted>           |  WIRE  |   --key=<persisted>           |
 |   --allow=<from registry>     | GUARD  |   --allow=<from registry>     |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | federation surface (axum)     |        | federation surface (axum)     |
 |   main.rs: federation_router  |        |   main.rs: federation_router  |
 |   GET /federation/whoami      |        |   GET /federation/whoami      |
 |   GET /federation/peers       |        |   GET /federation/peers       |
 +-------------------------------+        +-------------------------------+
```

The tunnel is a guard, not a courier: `--allow` decides **who may reach the surface**.
Levels are decided later, by the surface, per request.

---

## 2. Inside one request

```
   peer B                                              node A
 +--------+                                    +--------------------------+
 | signs  |  GET /federation/peers             | 1. verified_federation_  |
 | canon  |  x-peer-key:      <fp of B>   ---> |    caller (main.rs)      |
 | ical   |  x-peer-time:     <unix>            |                          |
 | form   |  x-peer-nonce:    <16 bytes hex>    |    read x-peer-key       |
 +--------+  x-peer-signature: <ed25519>        |    peers/<fp>/signing.key|
                                               |    verify signature over |
                                               |      method|path|body|fp| |
                                               |      time|nonce          |
                                               |    time window: 120 s    |
                                               |    ReplayCache.accept:   |
                                               |      same nonce once     |
                                               +------------+-------------+
                                                            | ok
                                                            v
                                               +--------------------------+
                                               | 2. handler               |
                                               |    whoami  -> own fp     |
                                               |    peers   -> measure    |
                                               +------------+-------------+
```

Failure here is a refusal, never a state: a caller that cannot sign is not a peer whose
condition is being reported.

---

## 3. The measurement: four rungs, one answer

`GET /federation/peers` asks, for each registered peer, `measure_peer` (main.rs):

```
   registry entry (fingerprint, endpoint, level)
          |
          v
   +-----------------------------------------------+
   | federation_probe::probe_peer                  |
   |   rung 1  transport(...)  Reachability        |
   |   rung 2  port(...)       Reachability        |
   |   rung 3  whoami reply arrives?               |
   |   rung 4  reply fingerprint == registry fp?   |
   +-----------------------+-----------------------+
                           |
              the answer is fetched ONCE
              and read by rungs 3 and 4
                           |
                           v
   +-----------------------------------------------+
   | federation_states::evaluate(t, p, w, i)       |
   |   pure: no clock, no disk, no I/O             |
   +-----------------------+-----------------------+
                           |
        +------------------+------------------+------------------+
        |                  |                  |                  |
        v                  v                  v                  v
   transport          transport ok       port ok            whoami ok
   failed             port failed        whoami failed      identity failed
        |                  |                  |                  |
        v                  v                  v                  v
   +---------+        +---------+        +----------+      +-----------------+
   | offline |        | blocked |        | unpaired |      | identity-       |
   +---------+        +---------+        +----------+      | mismatch        |
        |                  |                  |            +-----------------+
        |                  |                  |                  |
        | wait /         | ask them to      | pair: they       | STOP: investigate
        | check route    | add your key to  | need your key    | it is not your peer
        |                | their --allow    |                  |
        +------------------+------------------+------------------+
                           |
                    all four reached
                           v
                     +-----------+
                     |   ready   |
                     +-----------+
```

Two pairs carry the weight:

- **`offline` vs `blocked`** — the transport conflates them: a refused key and a
  switched-off machine both time out. Only the second rung separates them.
- **`unpaired` vs `identity-mismatch`** — opposite remedies. `unpaired` means pair;
  `identity-mismatch` means do not pair, because something is answering that is not the
  peer you registered.

`ready` requires all four. A reply whose fingerprint was never compared is `unknown`,
not `ready`.

---

## 4. Modules and where each decision lives

```
 federation_identity.rs   who am I            key on disk, fingerprint = sha256(pub)
 federation_auth.rs       may I be heard       signature, 120 s window, ReplayCache
 peers.rs                 who do I trust       peers/<fp>/ {signing,transport}.key, meta
 tailcat.rs               can I be reached     tunnel, --allow derived from transport.keys
 federation_probe.rs      what did I observe   the four rungs, in order
 federation_states.rs     what does that mean  six states, pure function
 federation_client.rs     how do I ask         HTTP over TcpStream, signs the canonical
 main.rs                  who serves it         routers, verify, measure_peer, JSON shape
```

`level` is the owner's decision and lives in `meta.json`. `state` is a measurement and
lives nowhere: it is taken when asked and discarded. A stored state is a claim about
last time, read as a fact about now.

---

## 5. What is wired and what is not

```
 [x] identity, signature verify, replay cache          federation_auth.rs   (SHELLY)
 [x] registry with two keys per peer                   peers.rs             (SOFY)
 [x] states, four rungs, whoami payload                federation_states.rs (CODY)
 [x] probe ladder + direct reachability                federation_probe.rs
 [x] /federation/whoami and /federation/peers          main.rs
 [x] two-node test, probes from real sockets           tests.rs             (CODY)
 [ ] transport rung from `tailcat ping`                tunnel not wired
 [ ] peers/ feeding --allow on change (needs restart)  tunnel not wired
 [ ] tailcat_port -> federation surface                descoped; has security value
```

The first six are measured: 245 tests, two consecutive runs. The last three are the
tunnel, and until they exist a peer can be measured only where an endpoint is known —
which is what `meta.json.endpoint` provides.

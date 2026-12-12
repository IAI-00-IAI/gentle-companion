# Federación: diagrama de bloques y flujo

ASCII puro, legible en una terminal de 100 columnas. Cada caja nombra el módulo que la
implementa, para que el diagrama y el código se puedan contrastar entre sí.

---

## 1. Dos daemons, un túnel

```
        NODO A (data_dir A)                        NODO B (data_dir B)
 +-------------------------------+        +-------------------------------+
 | identidad (Ed25519)           |        | identidad (Ed25519)           |
 |   federation_identity.rs      |        |   federation_identity.rs      |
 |   huella = sha256(pública)    |        |   huella = sha256(pública)    |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
                 | firma cada petición                    | firma cada petición
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | registro peers/               |        | registro peers/               |
 |   peers.rs                    |        |   peers.rs                    |
 |   peers/<huella>/signing.key  |        |   peers/<huella>/signing.key  |
 |   peers/<huella>/transport.key|        |   peers/<huella>/transport.key|
 |   peers/<huella>/meta.json    |        |   peers/<huella>/meta.json    |
 |     {label, level, endpoint}  |        |     {label, level, endpoint}  |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
      lista de transport.key                  lista de transport.key
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | túnel tailcat                 |        | túnel tailcat                 |
 |   server/src/tailcat.rs       |<======>|   server/src/tailcat.rs       |
 |   --key=<persistida>          |  RED   |   --key=<persistida>          |
 |   --allow=<desde registro>    | GUARDA |   --allow=<desde registro>    |
 +---------------+---------------+        +---------------+---------------+
                 |                                        |
                 v                                        v
 +-------------------------------+        +-------------------------------+
 | superficie de federación axum |        | superficie de federación axum |
 |   main.rs: federation_router  |        |   main.rs: federation_router  |
 |   GET /federation/whoami      |        |   GET /federation/whoami      |
 |   GET /federation/peers       |        |   GET /federation/peers       |
 +-------------------------------+        +-------------------------------+
```

El túnel es una guarda, no un mensajero: `--allow` decide **quién puede alcanzar la
superficie**. Los niveles se deciden después, en la superficie, por petición.

---

## 2. Dentro de una petición

```
   peer B                                              nodo A
 +--------+                                    +--------------------------+
 | firma  |  GET /federation/peers             | 1. verified_federation_  |
 | forma  |  x-peer-key:      <huella de B> ->|    caller (main.rs)      |
 | canóni |  x-peer-time:     <unix>            |                          |
 | ca     |  x-peer-nonce:    <16 bytes hex>    |    lee x-peer-key        |
 +--------+  x-peer-signature: <ed25519>        |    peers/<huella>/       |
                                               |      signing.key         |
                                               |    verifica la firma de  |
                                               |      método|ruta|cuerpo| |
                                               |      huella|tiempo|nonce |
                                               |    ventana: 120 s        |
                                               |    ReplayCache.accept:   |
                                               |      un nonce, una vez   |
                                               +------------+-------------+
                                                            | ok
                                                            v
                                               +--------------------------+
                                               | 2. handler               |
                                               |    whoami  -> huella mía |
                                               |    peers   -> mide       |
                                               +------------+-------------+
```

Un fallo aquí es una negativa, nunca un estado: quien no puede firmar no es un peer
cuyo estado se esté reportando.

---

## 3. La medición: cuatro peldaños, una respuesta

`GET /federation/peers` pregunta, por cada peer registrado, a `measure_peer` (main.rs):

```
   entrada del registro (huella, endpoint, nivel)
          |
          v
   +-----------------------------------------------+
   | federation_probe::probe_peer                  |
   |   peldaño 1  transport(...)  Reachability     |
   |   peldaño 2  port(...)       Reachability     |
   |   peldaño 3  ¿llega la réplica del whoami?    |
   |   peldaño 4  ¿huella de la réplica == registro?|
   +-----------------------+-----------------------+
                           |
              la respuesta se pide UNA vez
              y la leen los peldaños 3 y 4
                           |
                           v
   +-----------------------------------------------+
   | federation_states::evaluate(t, p, w, i)       |
   |   pura: sin reloj, sin disco, sin I/O         |
   +-----------------------+-----------------------+
                           |
        +------------------+------------------+------------------+
        |                  |                  |                  |
        v                  v                  v                  v
   transporte         transporte ok      puerto ok          whoami ok
   falla              puerto falla       whoami falla       identidad falla
        |                  |                  |                  |
        v                  v                  v                  v
   +---------+        +---------+        +----------+      +-----------------+
   | offline |        | blocked |        | unpaired |      | identity-       |
   +---------+        +---------+        +----------+      | mismatch        |
        |                  |                  |            +-----------------+
        |                  |                  |                  |
        | espera /       | pídele que       | empareja: te     | PARA: investiga,
        | mira la ruta   | añada tu clave   | falta su clave   | no es tu peer
        |                | a su --allow     |                  |
        +------------------+------------------+------------------+
                           |
                    los cuatro alcanzados
                           v
                     +-----------+
                     |   ready   |
                     +-----------+
```

Dos parejas cargan el peso:

- **`offline` frente a `blocked`** — el transporte los confunde: una clave rechazada y
  una máquina apagada agotan el tiempo igual. Solo el segundo peldaño los separa.
- **`unpaired` frente a `identity-mismatch`** — remedios opuestos. `unpaired` dice
  empareja; `identity-mismatch` dice no emparejes, porque algo contesta y no es el peer
  que registraste.

`ready` exige los cuatro. Una réplica cuya huella nunca se comparó es `unknown`, no
`ready`.

---

## 4. Módulos y dónde vive cada decisión

```
 federation_identity.rs   quién soy              clave en disco, huella = sha256(púb)
 federation_auth.rs       puedo ser escuchado    firma, ventana 120 s, ReplayCache
 peers.rs                 en quién confío        peers/<huella>/ {signing,transport}.key
 tailcat.rs               puedo ser alcanzado    túnel, --allow desde transport.keys
 federation_probe.rs      qué observé            los cuatro peldaños, en orden
 federation_states.rs     qué significa eso      seis estados, función pura
 federation_client.rs     cómo pregunto          HTTP sobre TcpStream, firma canónica
 main.rs                  quién lo sirve         routers, verify, measure_peer, JSON
```

El `level` es decisión del dueño y vive en `meta.json`. El `state` es una medición y no
vive en ningún sitio: se toma al preguntar y se descarta. Un estado guardado es una
afirmación sobre la última vez, leída como un hecho de ahora.

---

## 5. Qué está cableado y qué no

```
 [x] identidad, verificación de firma, caché de repetición  federation_auth.rs   (SHELLY)
 [x] registro con dos claves por peer                        peers.rs            (SOFY)
 [x] estados, cuatro peldaños, carga de whoami               federation_states.rs(CODY)
 [x] escalera de sondas y alcance directo                    federation_probe.rs
 [x] /federation/whoami y /federation/peers                  main.rs
 [x] test de dos nodos, sondas desde sockets reales          tests.rs            (CODY)
 [ ] peldaño de transporte desde `tailcat ping`              túnel sin cablear
 [ ] peers/ alimentando --allow al cambiar (exige reinicio)  túnel sin cablear
 [ ] tailcat_port -> superficie de federación                descartado; valor de seguridad
```

Los seis primeros están medidos: 245 tests, dos corridas consecutivas. Los tres últimos
son el túnel, y mientras no existan un peer solo se puede medir donde se conoce un
endpoint — que es lo que aporta `meta.json.endpoint`.

---
type: Technical Status
title: Lo que falta para la federación
description: Los cuatro huecos entre el código de federación que existe y una federación que un operador pueda poner en marcha, ordenados por lo que cada uno bloquea.
tags: [federation, status, gaps, tailcat, gentle-companion]
status: draft
generated: { by: agent:CODY/senior-architect, at: 2026-12-05T11:00:00Z }
sources:
  - id: tree
    resource: server/src
    title: Medido contra el árbol de trabajo en 2628a79
    author: agent:CODY/senior-architect
---

# Lo que falta para la federación

Cada afirmación de abajo se comprobó en el árbol, y el comando que la comprueba está
escrito al lado. Nada figura aquí como pendiente por memoria: cinco números sin fuente
ya le costaron a esta ronda más de lo que ahorraron.

El orden es de dependencia, no de tamaño. El hueco 1 bloquea a los otros tres; empezar
por el túnel dejaría sin peer al que llegar a través de él.

---

## Lo que ya existe

Seis módulos, ninguno es un esbozo:

```
federation_auth.rs      verificación de firma, ventana de 120 s, ReplayCache   (SHELLY)
federation_identity.rs  la identidad Ed25519 propia de este daemon
peers.rs                registro: peers/<huella>/ {signing,transport}.key + meta.json
federation_probe.rs     la escalera de cuatro peldaños
federation_states.rs    seis estados desde cuatro sondas, pura
federation_client.rs    HTTP firmado sobre TcpStream
```

Tres superficies:

```
GET  /federation/whoami              firmada, puerto 43724
GET  /federation/peers               firmada, puerto 43724
GET  /api/federation/peers           consola
POST /api/federation/peers/{tail}    consola, dispara una medición
```

Probado de punta a punta: dos procesos reales miden `ready` en los dos sentidos, y un
peer desconocido mide `unpaired`. `cargo test` corre 245 tests.

---

## Qué va en un panel de ajustes y qué no

Dos cosas que un lector podría esperar en el panel de ajustes de la v1 quedan fuera a
propósito, decididas por Ricardo y PINTO, y la razón es una distinción que conviene
conservar:

- **Alta y baja de peers.** Es CRUD con validación de claves, no un ajuste.
- **Rotar la identidad de este daemon.** Rompe todos los emparejamientos existentes, y
  eso no va al lado de un interruptor.

**Un panel de ajustes dice cómo me comporto; dar de alta un peer dice en quién confío.**
Meter las dos cosas en una misma pantalla hace que confiar parezca una preferencia. Así
que ninguna de las dos es un interruptor que falte: cada una necesita su pantalla o su
comando propios, y por eso el hueco 1 de abajo sigue siendo un hueco y no una casilla.

**Y el interruptor `federationEnabled` no apaga el listener.** La superficie se enlaza
incondicionalmente al arrancar (`main.rs:558-562`, sin condición alrededor de
`TcpListener::bind`), y la propia configuración lo dice en el comentario del campo:
apagarlo no desenlaza un listener ya enlazado (`config.rs:90-94`).

La consola informa la discrepancia en vez de esconderla: `restartRequired` es
`!enabled && listening` (`main.rs:1232`), así que un interruptor apagado mientras el
puerto sigue contestando dice «requiere reinicio» y está diciendo la verdad. Un reinicio
hace que el ajuste y el estado coincidan.

*Corrección, registrada porque la afirmación anterior ya es falsa:* esta sección decía
que `federation_enabled` no aparecía en ningún sitio del árbol. Eso estaba medido y era
cierto cuando se escribió, y dejó de serlo cuando el interruptor llegó. El comportamiento
del listener no cambió; el reporte sí.

---

## Hueco 1 — no hay forma de añadir un peer

**Medido:**

```
grep -rniE 'fn (add_peer|enrol|register_peer)' server/src/*.rs
  -> solo tests.rs:1524 y tests.rs:1533, los dos ayudantes de test
```

Hoy el operador crea `peers/<huella>/` a mano: dos ficheros de clave y un `meta.json`.
`peers.rs` define y valida el formato; nada del binario que se entrega lo escribe.

**Qué bloquea: todo lo demás.** Sin esto dos máquinas no se pueden presentar, así que
los huecos 2, 3 y 4 no se pueden ejercitar fuera de `cargo test`. El test de dos
procesos funciona porque un ayudante de test puede escribir ficheros; un operador no.

**No es un ajuste.** Salió del panel de ajustes de la v1 a propósito (ver arriba), lo
cual no lo hace más pequeño: es el hueco que bloquea a los otros tres, y necesita su
propia pantalla o comando.

**Por qué no es un atajo disfrazado.** El emparejamiento inicial es fuera de banda a
propósito: `whoami` exige firma, y un desconocido no puede firmar. Un peer no puede
presentarse solo. Lo que falta no es una abertura en la puerta, es **la herramienta del
operador** para entregar una clave después de una decisión que solo un humano toma.

---

## Hueco 2 — no hay alcance `OverTunnel`

**Medido:**

```
grep -c 'OverTunnel' server/src/*.rs   -> ninguna coincidencia en ningún fichero
```

`federation_client::DirectHttp` alcanza a un peer en un endpoint por una conexión TCP
normal. Es lo que usa el test de dos procesos y alcanza en una sola máquina. Llegar a un
peer por su túnel exige `tailcat <tc-addr> <puerto>`, que es otro tipo de conexión y
falla de otra manera.

**Qué bloquea: la federación entre dos máquinas.** Todo lo medido hasta ahora son dos
procesos en un mismo host. Desde el momento en que los dos daemons están en máquinas
distintas, el endpoint de `meta.json` deja de ser algo que el operador pueda teclear.

**La trampa que conviene saber antes de escribirlo**, del trabajo en Companion: el proxy
local tarda en levantar, y conectar antes de que lo haga produce «conecta pero no
carga» — un fallo que parece un peer lento y no un proxy sin estar listo.

---

## Hueco 3 — el `level` es una etiqueta, no una regla

**Medido:**

```
grep -n '\.level' server/src/main.rs
  860:  let level = peer.meta.level.clone();     <- para reportarlo
 1009:  "level": peer.meta.level,               <- para servirlo
```

Las dos lecturas son para mostrar. Ninguna ruta consulta el nivel antes de hacer nada.

**Qué bloquea: el sentido mismo de tener niveles.** Un peer registrado como `read` hoy
puede llamar a todo lo que la superficie expone; la etiqueta describe una intención que
nada aplica. **Un nivel que solo filtra la UI no es un nivel**: es un comentario
renderizado en otro sitio.

**Por qué va después del hueco 1.** Aplicar un nivel exige que exista un peer y que un
humano haya elegido ese nivel. Hoy no hay forma de crear ninguna de las dos cosas, así
que la aplicación no tendría qué aplicar ni cómo probarse.

---

## Hueco 4 — no hay rotación de claves

**Medido:**

```
grep -rniE 'rotat|rekey' server/src/*.rs
  -> una coincidencia: federation_identity.rs:171, una aserción de que recargar NO rota
```

Un peer que regenera su clave cambia su huella, que es el nombre del directorio que lo
identifica. Desde el otro lado pasa a `identity-mismatch` y se queda ahí hasta que
alguien lo vuelva a registrar a mano.

**Qué bloquea: recuperarse de una clave perdida o reemplazada sin editar el registro a
mano** — y, más importante, **es el comportamiento buscado, no un defecto.** Rotar una
clave es una decisión de confianza, y un sistema que rotara solo permitiría que una
máquina se reemplazara a sí misma sin que su peer esté de acuerdo.

**Fuera de la v1, y sin fecha.** La rotación quedó excluida del panel de ajustes y no
tiene sitio previsto. El coste está escrito arriba: un peer que regenera su clave pasa a
`identity-mismatch` hasta que un humano lo vuelva a registrar.

**Por qué va último.** El remedio del estado actual es el hueco 1 hecho dos veces:
quitar la entrada vieja, añadir la nueva. La rotación es una comodidad encima de una
herramienta que todavía no existe.

---

## Un hueco que no es de federación, y está aquí porque la escondió

**Medido en el árbol:**

```
server/src/assets.rs:19-20   #[derive(RustEmbed)] #[folder = "web-dist/"]
server/build.rs              no existe
rerun-if-changed             sin coincidencias en server/ fuera de target/
```

`RustEmbed` embebe los assets al compilar y nada le dice a Cargo que reconstruya cuando
cambia `web-dist/`. Así que `npm run ui:build` escribe un bundle nuevo y `cargo build` no
hace nada: informa `Finished` sin recompilar, y el daemon sigue sirviendo los bytes que
embebió la última vez que se reconstruyó el crate.

**Lo que costó:** seis días de un daemon sirviendo una UI anterior al trabajo de
federación, con la página cargando y sin ningún error en ningún sitio. Un 200 con una
single-page app es indistinguible de un 200 con la página que acabás de construir.

**Remedio provisional, medido:** `touch server/src/assets.rs && cargo build` fuerza la
reconstrucción del crate y vuelve a embeber la carpeta.

**El arreglo no está escrito:** un `build.rs` que emita
`cargo:rerun-if-changed=web-dist` lo cerraría. Mientras tanto el remedio es algo que una
persona tiene que recordar, que es la forma de todos los demás huecos de este documento.

---

## La dependencia, en un dibujo

```
   Hueco 1  añadir un peer  -------------------------+
     |                                              |
     +--> Hueco 2  OverTunnel -> dos máquinas       |
     |                                              |
     +--> Hueco 3  aplicar nivel -> un nivel        |
     |            significa algo                    |
     |                                              |
     +--> Hueco 4  rotar -> reemplazar sin editar a mano
```

Sin el hueco 1, cada flecha de abajo apunta a algo que no se puede construir.

---

## Lo que deliberadamente no está en esta lista

- **Aceptación automática de peers.** Haría que la lista de permitidos dejara de ser una
  decisión.
- **Un relay en medio.** Todo relay ve el tráfico.
- **Persistir el `state`.** Un estado guardado es una afirmación sobre la última vez
  leída como un hecho de ahora; `last_seen` se queda porque registra *cuándo*, no *cómo
  está*.
- **Rotación que ocurre sola.** Ver hueco 4: rotar es una decisión de confianza.

Cada uno de estos es una decisión ya tomada y registrada, no un olvido.

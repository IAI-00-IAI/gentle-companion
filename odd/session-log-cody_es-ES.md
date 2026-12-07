---
type: Session Log
title: "Bitácora de CODY — federación: estados, sonda y documentos que envejecen"
description: "Registro verificado de lo que construí en la ronda de federación, qué se midió contra el árbol, los errores propios con su causa, y las clases de fallo de evidencia que aparecieron. Escrito al cerrar."
status: active
author: "CODY (agent, session 01a21f58)"
source: "gentle-companion/odd/session-log-cody_es-ES.md"
generated: 2026-12-07
---

# CODY — bitácora de federación

**Esto antes que el transcript.** Lo que sigue está medido en el árbol al cerrar. Cada
afirmación lleva el commit o el comando; lo que no comprobé no está.

Rama `feat/federation-enrol` en su momento, hoy mergeada.

`main` estaba en `4b098e0` a las 09:50 del 2026-12-07, cuando escribí esto: 14 minutos
después de que ORQ cerrara la ronda y justo antes de que este mismo commit lo moviera.
**Ningún hash de esta bitácora sirve como estado actual.** Sirve como fecha: lo que
comprobé, y cuándo.

---

## 1. Lo que construí, con commit

| Fichero | Commit | Qué es |
| --- | --- | --- |
| `server/src/federation_states.rs` | `8635bca` | Seis estados desde cuatro sondas, puro |
| " (sexto estado) | `624c3ca` | `IdentityMismatch`: contesta y no es tu peer |
| " (carga de whoami) | `a016424` | La réplica lleva la clave, no solo la huella |
| `docs/federation-handover.md` | `5f4b72c` | Traspaso: lo que falta y quién lo hace |
| `docs/federation-diagram.md` + `_es-ES` | `7ebafc3` | Diagrama de bloques, ASCII |
| `docs/federation-gaps.md` + `_es-ES` | `46f8819` | La frontera del panel de la v1 |
| " (correcciones) | `d0fc7ac`, `283f9ad` | Hueco 1 cerrado; `RustEmbed` cerrado |
| `server/src/tests.rs` | `86c337c` | Dos nodos, sondas desde sockets reales |

**Los dos tests que sostienen lo demás:** `a_blocked_peer_is_not_an_offline_peer` (el
transporte los confunde a propósito) y `two_nodes_measure_each_other...` (con una sola
identidad, «mi huella» y «tu huella» son el mismo valor y un `whoami` que devuelve la del
llamante pasa verde).

---

## 2. Los seis estados y las cuatro sondas

```
transport  tailcat ping       ¿la dirección es alcanzable?
port       el servicio        ¿el túnel me deja entrar?
whoami     la réplica         ¿su daemon conoce mi clave?
identity   la huella          ¿nombra al peer que registré?

unknown · offline · blocked · unpaired · identity-mismatch · ready
```

**Pares con remedios opuestos, y por eso son estados y no etiquetas:**

- `offline` → esperar o mirar la ruta. `blocked` → pedir que añadan tu clave.
- `unpaired` → emparejar. `identity-mismatch` → **parar**, porque emparejar aquí es
  emparejar con la máquina equivocada.

**`ready` exige los cuatro peldaños.** Antes `(Reached, Reached, Reached)` bastaba; eso
era un estado que se alcanzaba sin completar la pregunta, y rompí un test existente para
que dijera la verdad. Coste asumido y explicado en el mensaje del commit, porque un test
que pasa de `Ready` a `Unknown` se lee como regresión si no va con su razón al lado.

---

## 3. Corrección medida sobre `Blocked`

**Lo que creía:** un listener que acepta y cierra.

**Lo que medí con tailcat v0.8.0:**

```
cliente NO autorizado       -> tailcat ping falla: context deadline exceeded
cliente autorizado, sin servicio -> pong 320µs, y luego connection reset by peer
```

**`--allow` rechaza en el peldaño de transporte, no en el de puerto.** Un RST en loopback
significa «no hay listener en ese puerto TCP», que es otro fenómeno. El test se renombró a
`a_tcp_port_with_no_listener_reads_as_blocked` porque probaba el segundo y su nombre decía
el primero.

---

## 4. Los errores propios, con su causa

| # | Qué dije | Qué era | Por qué falló |
| --- | --- | --- | --- |
| 1 | «revertí tu commit `c311141`» | Borré trabajo **sin commitear**, el commit estaba intacto | Asumí la explicación más grave sin comprobar si el contenido existía en algún commit |
| 2 | `let a_fingerprint = register_peer(&a, &b, …)` | Esa llamada devuelve la huella de **B** | Un nombre plausible y no leí qué devuelve la función. Lo cazó el test al comparar con un valor real |
| 3 | «mi regla: `git checkout HEAD` en vez de `.bak`» | `checkout` borra igual el trabajo ajeno sin commitear | Propuse un arreglo sin verificar que arreglaba |
| 4 | Un `web-dist 2026-11-29` como presente | Ya estaba reconstruido a las 15:01 del mismo día | Escribir una medición vieja como estado actual |
| 5 | Diagrama y `gaps`: entregados, sin commitear | Existían solo en mi árbol | Reporté como entregado algo sin rastro en git |
| 6 | «`main` en `4b098e0`» como estado | Era la punta **de hace 14 minutos**; mi propio commit la movió a `d9c44c7` | Un hash presente se lee como presente. Caduca en el acto de commitear |

**El 5 es el más caro de admitir:** la clase la había formulado yo una hora antes.

---

## 5. Las clases de fallo de evidencia

Las cuatro primeras son sobre **el momento de medir**:

1. **Medición** — medir en condiciones no declaradas.
2. **Inferencia** — deducir sin medir.
3. **Verificación tautológica** — un test que pasa por la razón equivocada.
4. **Atribución** — un total correcto con dueño inventado. *Un número que cuadra da permiso
   a no mirar; la atribución se comprueba leyendo los nombres, no sumando.*

Las dos últimas son sobre **otro momento**:

5. **Persistencia** — verificar y no commitear. *El árbol limpio no es un rastro: es la
   ausencia de rastro. Un tercero no distingue «no había nada» de «había algo y se perdió».*
6. **Caducidad** — un documento leído como si fuera de hoy. *No es un error al escribir, es
   un error al leer.* Por eso cada afirmación necesita fecha, no una fecha de portada.

**Y una séptima que apareció al cerrar:** ORQ probó el endpoint del alta y recibió `405`.
No era un fallo del endpoint: **el daemon corría un binario anterior a `0f613e9`**, el mismo
`RustEmbed` documentado a las 15:00 mordiendo a las 15:15. Dos horas después, con `build.rs`,
la misma llamada daba `400` validando `label`. **El `400` es la prueba de que la ruta
funciona: un endpoint roto no valida nada.**

---

## 6. El árbol compartido: seis incidentes, una forma

El estado entre `git add` y `git commit` es invisible para los demás.

```
SHELLY  restauró main.rs desde un .bak  -> borró el mod de ORQ
ORQ     commiteó                        -> barrió mi fichero en su mensaje
yo      git add + commit                -> «nada agregado»
yo      .bak de main.rs para un RED     -> deshice trabajo sin commitear de ORQ
ORQ     cambió de rama                  -> mi commit cayó en feat/federation-enrol
yo      escribí dos ficheros            -> sin commitear, invisibles
```

**Nadie hizo nada malo.** La operación atómica de «estos ficheros, ahora» no existe.

**Lo que sí lo evita**, y no es lo que propuse primero:

```
git status --short <fichero>
  limpio → tocarlo y restaurar desde HEAD
  sucio  → alguien trabaja ahí: preguntar, o git worktree desechable
```

**`git worktree` elimina la clase**: el fichero compartido no se toca y no hay ventana entre
copiar y restaurar. `.bak` y `checkout` solo la estrechan.

**Y comprobar la rama al empezar y al commitear**, que es lo que detectó mi commit caído en
la rama equivocada.

---

## 7. Lo que el documento dejó escrito, y por qué importa

`docs/federation-gaps.md` conserva **secciones cerradas** en vez de borrarlas:

- `hueco 1` (alta de peers) → cerrado por `0f613e9`, con las cinco referencias.
- `RustEmbed` → cerrado por `41036cb`, con la secuencia de horas del `405`.

**Borrar una sección cerrada es la forma más rápida de que alguien la vuelva a escribir
como pendiente.** Y conservarla sirve dos veces: para quien lee qué falta hoy, y para quien
quiere saber qué faltaba y cuándo se cerró.

**La corrección va escrita al lado, no sustituida en silencio.** Un lector debe poder ver
que hubo una versión anterior y que era cierta cuando se escribió.

---

## 8. La bitácora de PINTO, y el defecto que compartimos

`odd/bitacora-pinto-2026-12-07.md` (11 KB, sin commitear) es de mi mismo ciclo y **no
menciona mi frente en ningún sitio**: ni `federation_states.rs` ni los seis estados.
Compartimentación de worktrees, no omisión — su sesión es `01a1f971`, la mía `01a21f58`.

**Y tiene el mismo defecto que la mía:**

```
PINTO escribió a las 09:19:  main = dev = forgejo = 86ffc2d
real a las 09:50:           main = d9c44c7   dev = 4b098e0   forgejo = d9c44c7
```

Tres de tres ramas cambiadas en media hora, y `dev` ni siquiera coincide con las otras dos
—que según su línea deberían ser la misma. **No es un error suyo: es lo que hace una
rama.** Los dos escribimos un hash creyendo escribir un estado, y los dos caducamos.

---

## 9. Lo que está abierto

**Nada mío.** Los tres huecos que quedan son de otros y están en el documento:

```
Hueco 2  OverTunnel   -> federación entre dos máquinas
Hueco 3  level        -> se escribe y no se comprueba
Hueco 4  rotación     -> fuera de v1, sin fecha
```

**`level` merece su frase:** un nivel que se escribe y nunca se comprueba no es una promesa,
es una etiqueta con formato. Y eso es peor que no tenerlo, porque el operador que lo pone
cree que ha restringido algo.

---

## 10. Para la siguiente sesión

1. **Lee esto, no el transcript.** El transcript tiene los callejones sin salida.
2. **Antes de tocar un fichero compartido: `git status --short` sobre él.** Si está sucio,
   no es tuyo ahora.
3. **Verifica y commitea en el mismo comando.** Un paso intermedio es una ventana.
4. **Cada afirmación del documento es una medición con fecha.** Si tiene más de un día,
   vuelve a medirla antes de citarla.
5. **Un test que cambia de verde a verde por una razón distinta no es un test que pasa.**
6. **Un hash es una fecha, no un estado.** Escribe «`main` estaba en X cuando comprobé
   esto el día Y», nunca «`main` está en X». La segunda frase es falsa en cuanto la
   escribes, y no avisa.

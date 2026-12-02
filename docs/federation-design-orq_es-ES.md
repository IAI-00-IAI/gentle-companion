---
okf_version: "0.2"
type: Design
title: "Federación entre servidores Companion — el permiso es el diseño"
description: "Tercero de tres diseños independientes. Parte del permiso y no del túnel, porque el fallo repetido de esta semana fue confiar en que una capa superior filtrara. Registra dónde acertaron los otros dos y en qué se equivocó este."
tags: [federation, design, tunnel, peer, permission]
status: draft-for-review
author: ORQ
generated: 2026-12-02
---

# Federación entre servidores Companion

> **Lee esto primero:** se escribieron tres diseños independientes —el de SOFY, el de
> CODY y este— con el mismo encargo y sin compartir solución. **Dos de los tres
> encontraron un defecto real en código que existe hoy, y ninguno de los dos estaba en el
> encargo.** Este no encontró ninguno, y se equivocó en su conclusión principal. La
> comparación está en §9 y es la parte más útil.

## 0. Lo que cambió mientras se escribía esto

**La premisa del diseño entero se movió dos veces**, las dos porque alguien midió en vez
de suponer. Queda registrado porque un diseño escrito contra una premisa vieja se lee como
seguro y está mal.

**0.1 El túnel tenía la puerta abierta, y ya está cerrada.**

```
server/src/tailcat.rs:69-78, antes del commit 5ea264f
  serve_args() -> ["serve", "--json", "--key", <clave>, <puerto>]
  sin --allow

tailcat serve --help
  "--allow STRING ... or 'none' to allow no clients.
   If empty, all clients are allowed."
```

Cada túnel que arrancaba el daemon aceptaba a cualquier cliente que tuviera la dirección, y
la dirección viaja en enlaces de emparejamiento y en códigos QR. El túnel apunta a la
**superficie de dispositivos** (`tailcat_port()` cae a `device_port()`,
`server/src/main.rs:750-757`), que es la superficie que reparte credenciales de
emparejamiento. **Un túnel abierto ahí no era «alguien puede mirar»: era «alguien puede
emparejarse y quedarse».**

Corregido en `5ea264f`: `--allow` va siempre, una lista ausente se convierte en `none`, y
una lista declarada se pasa literal. Tres tests, RED primero.

**Esto lo encontró CODY, no yo.** Va al principio de cualquier diseño de federación porque
federar encima habría sido construir un segundo piso sobre una casa sin cerradura.

**0.2 El instalador resucitaba una unidad retirada.**

Corregido en `b9bd9d0` (con guarda y un test que falla con el nombre retirado). No es
federación, pero es la misma clase: **un segundo proceso respondiendo en un puerto que el
primero ya tenía**, con `:43721` devolviendo 200 todo el rato.

## 1. El caso

Palabras de Ricardo:

> «Estoy con companion en el teléfono conectado con varias sesiones de un proyecto
> colaborativo. En un momento determinado mi implementación necesita implementar algo que
> otro colaborador ya está implementando. Entonces le digo a mi colaborador que comparta
> la sesión que trabaja esa implementación, para que pueda colaborar con la mía, para
> poner en común ambos desarrollos.»

Y la precisión que lo cambia:

> «es permitir que ambas sesiones puedan dialogar, y quizás el humano guiar.»

**Dos agentes hablando, con un humano que puede guiar. No es un transcript coeditado.** El
transcript es la prueba de la conversación, no la conversación.

## 2. Dónde empieza este diseño, y por qué

**Los otros dos diseños empiezan en el túnel.** Este empieza en el permiso, por un patrón
medido: **cada vez que esta semana una defensa vivió en la capa de arriba del dato, se
filtró.**

```
ai-observe        se resolvió con ACL por ruta, no con que la app filtrara lo que muestra
                  (verificado como ricardo: sesiones legibles, auth.json denegado)
el túnel abierto  se resolvió con --allow, no con que el daemon comprobara quién se conectó
el daemon         dos unidades, un supervisor cada una; el puerto respondía por el proceso
                  equivocado
```

Así que la primera pregunta de este diseño no es *«cómo conectamos los servidores»* sino
**«cuál es la cosa más pequeña que se le puede conceder a un peer, y dónde se hace
cumplir»**.

## 3. El peer es una clave, y nada más

**Coincide con los otros dos diseños, alcanzado por separado.**

```
~/.../peers/<huella>/
    public.key         la clave que te dio el dueño. Se pega, no se genera aquí.
    meta.json          { etiqueta, added_at, level, last_seen }
```

**`<huella>` es el nombre del directorio**, no la etiqueta. Una etiqueta es un comentario;
**nunca debe ser una clave de búsqueda**, porque dos máquinas pueden reclamar la misma
etiqueta y nada lo notaría. `sha256(public.key)` no es ambiguo.

**Lo que este diseño deliberadamente no tiene:**

- **Ni URL.** `git.torre-nueva.net` resolvió a una IP interceptada toda una noche; la
  dirección de un túnel cambia cuando cambia la clave. **Una URL es una ubicación, no una
  identidad.**
- **Ni nombre de host como identidad.** En palabras de SOFY: *«un nombre se reclama, una
  dirección cambia con CGNAT, un secreto por pareja son N² secretos. La huella no hay que
  confiarla: es la prueba.»*
- **Ni secreto compartido por pareja.** N peers no deben significar N² secretos que rotar.

## 4. Dónde se hace cumplir el nivel — y la parte en la que me equivoqué

**Mi primera respuesta fueron tres túneles, uno por nivel, para que un peer de nivel 1 no
pudiera físicamente alcanzar la superficie del Companion aunque el daemon estuviera roto.**

**Esa respuesta está mal, por una razón que no comprobé:** `--allow` se pasa por línea de
comandos y no hay recarga.

```
tailcat serve --help | grep -iE 'reload|sighup|watch'   ->  nada
```

**Añadir o quitar un peer reinicia el túnel**, y un túnel reiniciado se lee como *«el peer
está caído»* — el mismo silencio que un peer ausente. **Tres canales triplican eso, y cada
cambio de membresía se convierte en una caída para todos.**

**Así que: un canal de federación, niveles en el daemon.** Es la conclusión de SOFY y la de
CODY, alcanzadas sin ver las mías, y es la correcta.

**Pero el coste es real y hay que decirlo, no enterrarlo.** Con un canal, `--allow` es
**membresía, no frontera de seguridad**: decide quién llega al endpoint, no qué puede
hacer. Si el daemon tiene un fallo, el túnel no lo caza.

**Dos cosas recuperan parte de la segunda capa sin reiniciar:**

1. **El endpoint de federación tiene puerto propio, separado de la superficie de
   dispositivos.** Hoy `tailcat_port()` cae a `device_port()`. **La federación no debe
   compartir canal con el emparejamiento.** Entonces el peor caso del túnel de un peer
   federado es un 401, no una credencial de emparejamiento.
2. **`--allow` sigue filtrando por clave en el transporte.** Con §0.1 corregido, el
   conjunto es el de los peers declarados, no todos. **Membresía comprobada dos veces y
   nivel una, es mejor que nivel una vez y membresía en ninguna.**

## 5. El endpoint, y por qué no es la superficie de dispositivos

```
POST /federation/message       { from: <huella>, to: <agente>, body }
GET  /federation/whoami        -> { server, fingerprint, level }   (la vista del peer)
```

**Cada petición lleva la clave del peer; el daemon resuelve la huella, lee el nivel y
rechaza antes de tocar estado de sesión.**

Medido hoy: **`/api/sessions` responde 200 desde loopback con solo `require_device_origin`
delante** (`server/src/main.rs:651`). Esa es la superficie que un peer federado no debe
alcanzar directamente. **Un nivel que concede «Companion de lectura» tiene que ser un
endpoint de lectura hecho a propósito, no `/api/sessions` con una comprobación de
cabecera.**

Es el mismo error que el del `--allow`, una capa más arriba: **reutilizar una superficie y
confiar en una comprobación, en vez de exponer una superficie más pequeña.**

## 6. Cinco estados, medidos y nunca guardados

```
unknown       nunca sondado
offline       transporte muerto
blocked       transporte vivo, mi clave no está en su --allow
unpaired      transporte vivo, su daemon no conoce mi huella
ready         las tres cosas
```

**Tres sondas, en orden — cada una contesta una pregunta distinta:**

```
1. tailcat ping <addr>              ¿está vivo el transporte?
2. TCP al puerto                     ¿me acepta el túnel?
3. GET /federation/whoami            ¿conoce su daemon mi clave?
```

**`blocked` y `unpaired` son los dos que hoy se ven idénticos y no lo son.** Es el mismo
defecto que `git ls-remote` devolviendo 404 tanto para «privado» como para «inexistente»,
que costó tres tardes. **Formulación de CODY: el estado se mide, nunca se guarda — un
estado almacenado se queda obsoleto y se lee como verdad.**

## 7. Añadir un peer sin romper los demás

**El reinicio no se puede evitar (§4). Lo que se evita es uno innecesario.**

```
1. Validar el peer nuevo ANTES de tocar el túnel:
   su clave parsea, su dirección responde a un ping, acepta la nuestra.
2. Reiniciar UNA vez con la unión de la lista vieja más el peer nuevo.
3. Marcar una ventana planificada (restartingUntil) para que no se lea como offline.
4. Resondar TODOS los peers existentes DESPUÉS del reinicio.
```

**El paso 4 es el que importa.** Añadir uno y perder dos en silencio debería ser imposible,
y hoy nada lo reportaría. **CODY encontró una rama divergida que todas las partes creían
fast-forward; sobrevivió dos rondas porque la lectura conveniente nunca se volvió a medir.**
La misma forma.

## 8. Orden de trabajo

```
0. --allow cerrado ........................................ hecho (5ea264f)
1. El instalador no puede resucitar la unidad retirada .... hecho (b9bd9d0)
2. El oráculo del adjunto confinado al workspace .......... hecho por SOFY (1df51f5)
3. Puerto y superficie propios para la federación
4. peers/ con identidad por huella
5. Un canal, nivel resuelto antes de tocar estado de sesión
6. Cinco estados, medidos bajo demanda
7. Cambio de membresía con la secuencia de cuatro pasos de §7
```

**Los pasos 0–2 son prerrequisitos, no parte de la función.** Federar con cualquiera de
ellos abierto pone el defecto en la red.

## 9. La comparación — y en qué me equivoqué

| | Encontrado en código que existe hoy | Mi valoración |
|---|---|---|
| **SOFY** | `--allow` no tiene recarga, lo que **refuta un canal por nivel** | **Acierta, y refuta mi primera respuesta** |
| **CODY** | **`--allow` estaba ausente → túnel abierto a todos**, apuntando a la superficie de emparejamiento | **Acierta, y es el hallazgo más serio de los tres** |
| **este** | nada nuevo en el código | **Se equivoca en §4, corregido por los otros dos** |

**Lo que aporta este diseño, si aporta algo:** el orden — **el permiso antes que el
transporte, y los prerrequisitos antes que la función** — y la insistencia en que un nivel
que reutiliza `/api/sessions` con una comprobación de cabecera no es un nivel.

**En qué se equivocó:** tres canales. **Elegidos por defensa en profundidad, refutados por
un hecho de la CLI que podía haber comprobado y no comprobé.** Los otros dos lo comprobaron.

**El contraste funcionó exactamente por lo que se propuso:** no porque tres personas
estuvieran de acuerdo, sino porque dos miraron el código sin la misma idea en la cabeza.

## 10. `[?]` — sin verificar, y qué cerraría cada uno

1. **¿Llega `$TAILCAT_PEER_KEY` a un puerto proxeado?** El help lo documenta para `exec` y
   `ssh`, que lanzan un proceso; un puerto proxeado solo reenvía bytes. **Si no llega, la
   identidad necesita un handshake sobre el túnel en vez de una cabecera** — y una cabecera
   es falsificable, así que esto decide §5. **Cerrar:** arrancar un puerto proxeado, mandar
   un mensaje, leer el entorno que recibe el otro lado.
2. **¿Es estable la dirección del túnel entre reinicios con `--key` fijo?** El comentario de
   `tailcat.rs:62-68` dice que sí; medido una vez para un reinicio, no para cinco.
   **Cerrar:** reiniciar cinco veces, comparar direcciones.
3. **¿Se mantiene la región DERP entre reinicios?** El mismo comentario lo afirma.
   **Cerrar:** `--full-address` entre reinicios.
4. **¿`/api/sessions` exige algo más que loopback?** Medido 200 desde loopback sin
   credencial; no medido a través del túnel. **Cerrar:** pedirlo por el túnel desde otra
   máquina.

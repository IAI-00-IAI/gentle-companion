# Federación — plan

**Estado: `main` = `dev` = `forgejo` = `694b3ec`.** 373 Rust · 673 TS · `ui:check` limpio.
Verificado en dos máquinas reales: ricardoPC y ricardoHP, ambos en ese SHA, UI comprobada por hash de lo
servido contra el disco.

**Este documento dice qué hay, qué se decidió y qué falta, en ese orden.** Las decisiones son de Ricardo
y están citadas; lo que no está citado es descripción de lo construido.

---

## 1. Qué hay hoy, y se puede tocar

### Identidad y registro

Un peer son **dos claves en dos ficheros**, porque responden a preguntas distintas: `transport.key`
(`nodekey:<64 hex>`) dice **por dónde se llega** y no firma nada; `signing.key` dice **quién es** y es
Ed25519. **La huella es el sha256 de los 32 bytes decodificados**, nunca del texto — si no, `AB…` y
`ab…` serían dos peers. El directorio del peer se llama como su huella y se verifica al cargar: un
registro cuyo nombre no cuadra con su clave se rechaza entero.

`meta.json` guarda `label`, `added_at`, `level`, `endpoint`, `address` y `sessions`.

### Emparejamiento

- **Invitación**: `GET`/`POST /api/federation/invite`. Lleva huella, clave de firma, `nodekey:`, y
  caducidad. **No publica la dirección de `bind`** — la omite si no hay una concreta, porque un `bind`
  en un documento que viaja dice «alcánzame» sobre un sitio que sólo existe en el emisor.
- **Aceptar una clave rotada**: `accept-key`, con las dos huellas en el mensaje.
- **Alta y baja** desde la consola, con `409` y la huella cuando el peer ya existe.
- **Sondear necesita un `endpoint` concreto.** Con el campo omitido el peer queda `not measured`, que es
  honesto y no se distingue de un fallo si no se sabe.

### Niveles

`Access { Read, Write }`, **por peer y por sesión** (el grant vive en el `meta.json` de ese peer, así que
el par «este peer, este nombre» ya es la clave). **La intersección se calcula en la ruta, nunca en el
cliente**: si el cliente tuviera que intersectar, uno modificado mostraría `write` donde hay `read`.

### Rutas

```
federadas (firma Ed25519 del daemon, puerto 43724, loopback)
  /federation/whoami                          Read
  /federation/peers                           Read
  /federation/sessions                        Read    nombres, nivel efectivo y alias
  /federation/sessions/{id}/activity          Read    feed proyectado
  /federation/sessions/{id}/prompt            Write   escribe texto
  /federation/write-probe                     Write   sólo en build de test

consola (origen de consola, loopback 43721)
  /api/federation/identity · peers · invite · accept-key · authorize
  /api/federation/sessions                    agregado: tres estados por peer
  /api/federation/peers/{fp}/sessions/{id}/activity    proxy del feed
  /api/federation/peers/{fp}/sessions/{id}/prompt      proxy de la escritura
  PUT /api/federation/peers/{fp}/sessions              el dueño acota
```

**El navegador no puede firmar.** La clave Ed25519 vive en el servidor; por eso el feed y el prompt
necesitan un proxy de consola y no pueden llamarse desde la UI directamente.

### Lo que la pantalla hace

- **Las sesiones compartidas aparecen en `/sessions`**, no en un bloque aparte.
- **Una con `read`**: borde discontinuo, la palabra «compartida», el nodo de origen y una frase que dice
  que todavía no se puede abrir.
- **Una con `write`**: **se ve igual que una propia y opera igual** — abre el feed y tiene compositor.
- **El nivel decide la presentación, no el peer**: dos filas del mismo peer pueden caer en lados distintos.
- **Tres estados por peer en el agregado**, y sólo se pintan filas de los `answered`: uno que no respondió
  no dice nada sobre sus sesiones, y listarlo convertiría «nunca lo alcancé» en «no comparte nada».

---

## 2. Lo que se decidió

Citado de Ricardo. **Estas no se rediscuten; se implementan.**

**S1** — *«el peer va a ver las sesiones que están autorizadas y tratarlas como "propias" (si está
autorizado)»*.

**S2** — *«interactuar es poder ver y/o escribir (si permisos de lectura/escritura)»*.

**S3** — *«deberían caver las 2»*: granularidad por peer y por sesión.

**S4** — **gana lo más restrictivo.** Un peer con `write` y una sesión acotada a `read` recibe `read`.

**S5** — **también dispositivos emparejados**, no sólo peers: unos con acceso total y otros limitado, y
lo mismo por sesión. Al compartir una sesión va con el nivel de quien la comparte; quien la acepta sólo
puede bajarlo, nunca subirlo.

**S6** — *«las que sean del servidor propio, las que sean de otro peer federado, como federadas»*. **El
origen decide la etiqueta.**

**S8** — *«la sesión ya pasa a considerarse como "propia", lo único es que los mensajes y comunicaciones
deben ir identificados con el prefijo del que lo hace»*. **El prefijo lo escribe el servidor que recibe**,
no el que envía: un cliente que pudiera ponerlo lo falsificaría.

**S9** — **las compartidas van al bloque de sesiones**, marcadas, con el nodo en el nombre, **y
operables**.

**S10** — **el `id` es la clave; el alias es presentación.** O viaja el del dueño, o la pantalla permite
poner uno local. Un alias que miente en una fila que ejecuta en otra máquina es la dirección peligrosa.

**S11** — *«una sesión compartida con permisos de escritura debería verse igual que una propia, y con la
misma operatividad»*.


---

## 2b. Por qué lo decidido no está materializado

**Las once decisiones están tomadas y el código cubre una parte de cada una.** Eso no es un olvido
puntual: son cuatro causas, y la primera explica sola la mayor parte.

### 1. Se decidió un criterio y se implementaron verbos

**S1, S9 y S11 dicen «como una propia» / «como si estuvieran en el mismo servidor».** Eso es un criterio,
no un inventario. **Se tradujo a dos rutas —feed y prompt— escritas a mano, una por verbo.** Cada vez que
falta algo se añade otra ruta, y la sensación de «falta algo» no desaparece porque el criterio pide una
lista cerrada y lo que hay es una lista abierta.

**Nadie escribió la tabla de equivalencias**: qué hace una sesión propia, y qué tiene que existir para que
una federada haga lo mismo. **Sin esa tabla, cada sesión nueva se resuelve pidiendo otra cosa.**

### 2. Una decisión entró en ninguna unidad: S5

**S5 pide niveles en dispositivos emparejados, no sólo en peers.** **Nunca se asignó.** El trabajo se
organizó por rutas federadas, y los dispositivos son otra superficie — `bridge.rs` y el router del
device — que nadie tocó. **No fue una decisión de descartarla: simplemente no estaba en ninguna lista.**

### 3. El orden lo marcaron los defectos, no las decisiones

**Cada unidad de esta semana la abrió un fallo:** el `endpoint` que publicaba el `bind`, el `name` por
`id`, el CSP que bloqueaba los relays, el `fetch` que se llamaba `state`, la huella que faltaba en la
confirmación de escritura. **Se arregló lo que rompía.**

**Lo que faltaba por decisión —S5, intercom, y las operaciones que hacen que una federada sea «como una
propia»— no rompía nada, así que no generó unidad.** Es la explicación de por qué hay semanas de
decisiones y una feature que se siente a medias.

### 4. Y la mía: no comparé decisiones contra código

**Las decisiones se guardaron en Engram el mismo día que se tomaron. Ninguna vez se comparó «decisión»
contra «ruta existente», ni al cerrar una unidad ni al empezar la siguiente.**

**Si esa comparación se hubiera hecho a diario, S5 habría aparecido como «decidida y no implementada» hace
días**, en vez de descubrirse al escribir este plan. **Guardar la decisión no es seguirla; seguirla es
tenerla al lado del código que debería cumplirla.**

**Remedio, y es de proceso**: **las decisiones que se toman entran en este documento con su estado —
`hecha`, `parcial`, `no empezada` — y el estado se actualiza al cerrar cada unidad.** **Una decisión sin
estado es una intención.**

---

## 3. Lo que falta, en orden

### A. El bridge — la unidad grande

**Hoy hay dos rutas hechas a mano, el feed y el prompt, y son el mismo patrón repetido.** Lo que falta es
**la general**:

```
la consola llama    /api/federation/peers/{fp}/sessions/{id}/<operación>
el bridge comprueba el nivel efectivo de ESA sesión contra lo que la operación exige
el bridge firma     con la identidad propia
y devuelve          lo que el peer conteste, sin reinterpretarlo
```

**Las dos rutas existentes no se tiran: se convierten en la tabla de qué exige cada operación.**

**Primera tabla propuesta**: feed y prompt (ya existen) más **intercom**. El resto — interrumpir,
archivar, ficheros, bridge de preview — cuando la general esté probada. **Interrumpir no es leer**: es un
permiso propio, ya acordado antes de esta ronda.

### B. Intercom entre sesiones federadas

**La sesión del peer tiene que aparecer en el broker como una más**, para que un agente de este lado le
hable como le habla a las locales. **El prefijo de origen es lo que dice quién es quién.**

**Decisión abierta**: ¿`write` basta para conversar, o merece permiso propio? **Conversar no es escribir:
una conversación tiene respuestas, y el destino actúa sobre lo que recibe.**

### C. S5 — niveles en dispositivos emparejados

**Hoy los niveles son de federación.** **Un dispositivo emparejado tiene acceso total o ninguno.** **S5
pide lo mismo por dispositivo y por sesión, con la misma regla: quien acepta sólo puede bajar.**

### D. Lo que no bloquea

- **Sondeo por túnel**: hoy `federation_client` sólo sabe `DirectHttp`. Con puente o `ssh -L` la
  federación funciona; el sondeo por túnel es comodidad de despliegue, no requisito.
- **`/bridge/derpmap.json`**: el cliente lo busca como paso 2 y el daemon no lo sirve. **Un paso que
  nunca se ejecuta**, la misma forma que el CSP del tailcat hasta ayer.
- **La query no está cubierta por la firma** (`since`, `before`, `limit`). Manipularla elige otra página
  que el llamante ya podía leer y no amplía la intersección. **Límite conocido con su razón escrita.**

---

## 4. Lo que hay que decidir antes de lanzar

1. **Qué operaciones entran en la primera tabla del bridge.** Mi propuesta: feed, prompt, intercom.
2. **Si `write` basta para conversar** (B), o es un permiso aparte.
3. **Cuánto de S5 entra ahora**: sólo federación, o también dispositivos en la misma unidad.
4. **Los cuatro `.apartado-*` de `target/debug`** en ricardoPC: respaldos de binarios que la extensión
   fue eligiendo. **Cuatro veces en un día, ninguna decisión de una persona.** Mientras siga pasando, cada
   despliegue necesita reponer la copia del release en los dos caminos.

---

## 5. Cómo se comprueba

**Que la federación funciona no lo dice un test: lo dice un par de máquinas.**

```
GET /api/federation/sessions   en la consola del HP
  -> {"fetch":"answered","label":"ricardoPC","narrowed":true,
      "sessions":[{"alias":"…","id":"01a1f3db-…","level":"write"}, …]}
```

**Con dos `write` y una `read` del mismo peer, la pantalla tiene que mostrar dos filas como propias (con
compositor) y una marcada (sin compositor).** **Si el `level` del JSON es correcto y la pintura no
coincide, el defecto está entre el dato y la pantalla.** **Ese es el corte: el JSON dice si el origen es
correcto; la pantalla dice si se pinta bien.**

**Y el resto de la verificación es la de siempre:** **el `md5` del proceso contra el del build en la misma
ruta —no entre rutas—, el `exe` del PID sin `(deleted)`, y el hash de la UI servida contra la del disco
con el chunk `nodes/7`, que cambia en cada versión.**

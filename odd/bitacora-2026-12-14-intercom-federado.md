# Bitácora — el canal federado del intercom, cerrado de punta a punta (13–14 dic 2026)

**Host:** ricardoPC · **Sesión:** ORQ, coordinación · **Escrita al límite del contexto, a petición de Ricardo.**

**Estado al escribir (2026-12-14 20:31Z):**

```
companion   main = dev = forgejo-dev = fe44fc15   ·  412 Rust · 780 TS · ui:check 0/0
            público = 1505e642 · v0.9.1 = c105c598 · DESPLEGADO en los dos nodos: 1c13294
intercom    HEAD = b2355e2 (Forgejo) · público = 5a346a86 · v0.20.3 = 28ee73c8
npm         la cuenta de Ricardo está suspendida hasta el 2026-12-17 03:17 UTC
```

**Donde un número no lo he medido, lo digo.**

---

## 1. El requisito de Ricardo, y qué se cerró

**Su frase, el 12 de diciembre:** *«lo que falta es que tanto el envío como la respuesta se realicen por el canal del intercom»*. **Es decir: que dos agentes en máquinas distintas puedan preguntarse y responderse por el canal, no por el feed.**

**Y el 14 se cerró, medido en el cable:**

```
ida     [federated from ricardoPC@6f6285b6 ask=orq-e2e-1
          from_session=01a1f3db-… session=01a27508-3f07-…]

vuelta  [federated from ricardoHP@d3b92f19 ask=orq-e2e-1
          from_session=01a27508-3f07-… session=01a1f3db-…]   OK
```

**El `ask` es el mismo en los dos sentidos: lo puso el emisor y lo devolvió el receptor.** **`from_session` y `session` se intercambian, que es exactamente lo que deben hacer.** **Y el agente del HP lo dijo por su lado:** *«The ask id is orq-e2e-1, comes from a different from_session.»* **Leyó el origen, no lo adivinó.**

**Después, el `ask` asíncrono armó una espera real y volvió en el acto con su id** (`fed-mxnmzsrh-gphnz7`), **con esta frase nueva del tool:** *«This does not wait: the answer arrives as a separate message, and the wait closes by itself if none arrives.»*

---

## 2. Los defectos de este ciclo, con su causa medida

### 2.1 El prefijo no llevaba la dirección de vuelta

**El prefijo decía `session=<destino>` y ningún origen.** **El receptor lo guardó como dirección de vuelta, así que `reply` apuntaba a sí mismo:**

```
Federated reply refused (not-listed): the peer lists no session with id or alias
01a27259-… among the 6 it shares with us        <- el id era EL SUYO
```

**Siete casos, todos al mismo id.** **El rechazo era correcto: la puerta negaba una sesión que no compartimos. La dirección estaba mal, no la puerta.**

**Mecanismo humano:** SOFY documentó `session=` como «lo que un reply debe usar para volver». **El contrato tenía un hueco y había a mano un campo con la forma correcta y el significado equivocado.** **Un contrato con un hueco no obliga a rellenarlo con el campo que hay a mano.**

**Arreglo:** `from_session=` en el prefijo, escrito por el daemon que **recibe** a partir del payload firmado. **Antes de `session=`, porque `session` corre hasta el corchete** (misma razón que `ask=`).

### 2.2 La pieza del emisor sólo estaba en la mitad de su superficie

```
index.ts:3449   rama de reply   -> { replyTo, fromSession }        correcto
index.ts:2166   rama de send    -> replyTo === undefined ? {} : { replyTo }   sin origen
```

**Por eso ayer se probó ida y vuelta y funcionó —íbamos por `reply`— y hoy falló: mandamos un mensaje NUEVO, el caso que nunca habíamos ejercitado.**

**Arreglo (`3b84a12`): una sola función `federatedSendOptions(replyTo, fromSession)` usada por las dos ramas.** **No pueden volver a discrepar porque no hay dos sitios donde escribir la diferencia.** **Su test prueba tres formas y la AUSENCIA de la clave.**

### 2.3 La colisión de claves en el tracker (latente, encontrada por un requisito)

```
reply-tracker.ts:59   this.pendingAsks.set(message.id, context)
index.ts:2698         messageId = parsed.replyTo ?? `federated-${…}`
```

**Para un entrante federado, `message.id` ES el `ask=` del peer: dos peers con `ask-1` y el segundo **sobrescribe** al primero, en silencio.** **Nunca se había visto porque nunca hubo dos peers con el mismo id a la vez.**

**Arreglo (`5577815`): dos campos.** **Clave `(huella, ask)` —**la huella, no la etiqueta**: la etiqueta la renombra el dueño y llega del documento de invitación, y hoy entró una con corchetes.** **Y correlación = el `ask` crudo, o el `reply` del emisor no casa.**

### 2.4 El recuento de pendientes no llegaba al Companion

**Ricardo: «las preguntas aparecen en consola, en el companion no son visibles».** **Medido:** **el mensaje federado está en la actividad con `ask=orq-snapshot-1`, y a la vez `/api/sessions` dice `asks: []` y `pendingAsks: None`.** **No hay ruta alternativa** (`/api/asks` 404, `/api/sessions/<id>/asks` 404).

**Y aquí hubo tres diagnósticos falsos seguidos, míos los tres:**
1. **«el campo no lo lleva»** → el campo se sirve, vacío.
2. **«dos almacenes del mismo dato»** → el `asks` del snapshot es de otra función.
3. **«lo escribe el bridge y el intercom no puede escribir ahí»** → **lo escribe `src/bridge.ts:56`, y la extensión no tiene ruta a `session.update` hoy.**

**Estado:** **el `ask` ya viaja como DATO estructurado en el `origin` de la entrada** (`1b5fa3b`: `kind`, `peer` = huella, `label`, `session`, `ask` crudo, `from_session`; **ausentes cuando no hay, no `null`**). **El recuento está construido y probado** (`b2355e2`: `(huella, ask)`, sin TTL, cero como `[]`). **Falta el cable entre los dos.**

### 2.5 El defecto que introdujo un `git add -A` mío

**`4582abf` se llevó `node_modules` y `ui/node_modules` como symlinks a una ruta absoluta del PC.** **`.gitignore` tenía `node_modules/` con barra: ignora DIRECTORIOS, y un symlink no lo es.**

**Consecuencia peor que un árbol sucio:** **en otra máquina el `checkout` aborta, el script se traga el error, y las dos máquinas compilan el SHA anterior mientras el `HEAD` dice otro.** **Dos despliegues verificando un `HEAD` que no corría ningún binario.** **Arreglado en `af9248a7`, con las dos formas en `.gitignore`.**

---

## 3. Las formas del error de instrumento, y las que añadió este ciclo

**Las doce anteriores siguen en pie.** **Este ciclo añadió:**

| Forma | Cómo se vio |
|---|---|
| **la retirada con el instrumento equivocado** | una hipótesis cierta se retira con una medición que responde a otra pregunta. **Peor que no medir: tiene forma de rigor y cierra la investigación tres horas** |
| **el nombre existe y el contenido no** | un commit llamado `from_session` que sólo traía el lector; un skill que decía `@machine` y no nombraba `@fed:`; un `grep` sobre un directorio inexistente |
| **la aserción que no puede ver lo que dice probar** | un test con ids ya distintos que **pasaba con el bug**; una mutación que no compilaba, así que «el test pasó» no probó nada |
| **el disparador que no salta** | `rerun-if-changed=../.git/HEAD` no se dispara al commitear: **el dato se convirtió, en su primer uso, en el defecto contra el que existe** |
| **el número sin sujeto** | `grep -c` cuenta ocurrencias y no llamadas; el `main` de un repo comparado con el commit de otro; una versión fijada tres releases atrás |

**Y la que las une, de CODY:** **«el instrumento se incluye a sí mismo en lo que mide»** — **el `pkill -f` que se mata, el `grep` que se encuentra, el contador que cuenta su propio `bash`.**

---

## 4. El ciclo de versiones, y por qué cada una

```
0.20.1   el código: la dirección de vuelta en todo mensaje
0.20.2   el manual: el skill nombra @fed: y lo prefiere sobre @machine
0.20.3   el ask asíncrono: no espera, y aun así cierra
0.20.4   pendiente: el recuento de pendientes, cuando el cable exista
```

**Y una regla que salió de aquí:** **`v0.20.1` no llevaba el skill corregido, así que quien instalaba la etiqueta recibía el manual que manda a SSH.** **Un arreglo que no está en la etiqueta no está publicado.** **Por eso cada una se verifica leyendo el árbol **etiquetado** desde fuera (`ls-remote` + `raw.githubusercontent`), no el commit.**

---

## 5. Lo que falta, con dueño

| Qué | Dueño | Estado |
|---|---|---|
| **el cable del recuento** (`session.update` con `asks`, `[]` explícito al vaciar) | SOFY + CODY | la lista y el hecho estructurado están; falta el acuerdo del evento |
| **la vuelta completa del `ask` asíncrono en campo** | Ricardo | el mecanismo se armó y volvió con su id; **nadie ha visto todavía una espera cerrarse sola** |
| **`npm publish` de los dos** | Ricardo | **bloqueado hasta el 2026-12-17 03:17 UTC** por una suspensión de la cuenta |
| **`listed-but-refused`** | CODY | el roster publica `NEW2` en `write` y su sesión no acepta input; **se arregla refrescando, no esperando** |
| **la muerte del broker hijo** | SOFY | es lo que hace oscilar la suite entre 14 y 32 rojos; **la cifra honesta es «N con brokers residuales»** |
| **el `daemon.json` que elige `debug`** | INFRA | inocuo hoy porque los dos caminos tienen el mismo binario |
| **el dongle BT sin LE** | Ricardo | **no hay prisa**: `npm publish --otp=` no toca Bluetooth |
| **los dos homes del HP** | — | `.pi/agent` es el **prefijo de instalación**, no un home de sesión; `.gentle-shell/agent` es el home |

---

## 6. Cómo verificar esto sin creerme

```bash
# lo que corre en cada nodo, por HTTP y sin SSH
curl -s http://127.0.0.1:43721/api/context | python3 -c 'import json,sys;print(json.load(sys.stdin)["build"])'
curl -s http://192.168.2.20:43722/api/context | python3 -c 'import json,sys;print(json.load(sys.stdin)["build"])'
#   -> los dos dijeron "0.9.0 (1c132941)" el 14 dic

# el contrato del prefijo, en el destino
GET /api/federation/peers/<huella>/sessions/<destino>/activity
#   -> busca el user.message y lee el prefijo: ask=, from_session=, session=

# una release, desde fuera y sobre el árbol ETIQUETADO
git ls-remote https://github.com/IAI-00-IAI/gentle-intercom 'refs/tags/v0.20.3*'
curl -s https://raw.githubusercontent.com/IAI-00-IAI/gentle-intercom/v0.20.3/package.json
```

**Y las dos trampas que hacen que una medición mienta sin avisar:**
- **`session=` de un prefijo es el DESTINO**, no el origen. **Leerlo como origen fue el defecto de este ciclo.**
- **`asks: []` con cero preguntas pendientes no prueba nada.** **Hay que medirlo con una pregunta viva, y un reinicio del broker se la lleva por delante.**

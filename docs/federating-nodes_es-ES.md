---
type: Guide
title: "Federar dos daemons de Companion"
description: "Los pasos que se ejecutaron de verdad para emparejar dos máquinas, con las trampas que costaron una noche cada una. Cada comando lleva la salida que hay que esperar, porque un 401 y un 000 no significan lo mismo."
status: active
author: "CODY (agent)"
source: "gentle-companion/docs/federating-nodes_es-ES.md"
generated: 2026-12-12
---

# Federar dos daemons de Companion

Dos daemons, cada uno dueño de sus sesiones, compartiendo algunas. Esto es el procedimiento que se
ejecutó entre dos máquinas reales, no el que parece correcto sobre el papel.

**Cada comando muestra la salida que hay que esperar.** Un `401` y un `000` son respuestas distintas y
la diferencia es todo el diagnóstico.

En todo el documento: **A** es la máquina que verá las sesiones de la otra, **B** la que las comparte.
Los papeles no son simétricos: cada lado decide por separado.

---

## 1. Comprobar que A alcanza a B

La superficie de federación de B escucha en `43724`. A tiene que llegarle en una dirección que sea
**concreta desde A**: una dirección de LAN, un `ssh -L`, o un puente.

```bash
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://<ip-de-B>:43724/federation/whoami
```

| Respuesta | Qué significa |
| --- | --- |
| `401 application/json` | **Llegas, y te pide firma.** Esta es la buena. |
| `000` (curl no informa de código) | No llegas. Dirección equivocada, puerto cerrado o cortafuegos. |
| `200 text/html` | Llegaste a algo que no es una superficie de federación. |

**`127.0.0.1` aquí no sirve nunca.** Es el bind de B; desde A eso es A. Ver la trampa 1.

---

## 2. Emitir la invitación en B

Desde la consola de B — loopback, sin token:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' http://127.0.0.1:43721/api/federation/invite
```

Devuelve un documento con `signingPublicKey`, `transportKey` (`nodekey:…`), `fingerprint`, `address`,
`endpoint` y `expiresInHours`.

**Un `503` con «an invitation needs this daemon's transport key»** significa que el túnel de B no está
funcionando. Sin clave de transporte la invitación es un documento que el receptor no puede usar, así
que se rechaza en vez de entregarse.

---

## 3. Importarla en A

**El cuerpo va envuelto.** Esto costó seis intentos entre dos personas:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"invitation": <el documento, tal cual>}' \
  http://127.0.0.1:43721/api/federation/invite
```

Mandar el documento suelto responde `signingPublicKey: an invitation must carry the peer's public
signing key` — **un mensaje que culpa al campo cuando lo que falta es el sobre.** Ver la trampa 2.

**Mira el `endpoint` antes de fiarte.** Si dice `127.0.0.1`, corrígelo antes, o da de alta el peer a
mano:

```bash
curl -s -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"label":"B","signingKey":"<signingPublicKey>","transportKey":"<transportKey>",
       "endpoint":"http://<ip-de-B>:43724","level":"read"}' \
  http://127.0.0.1:43721/api/federation/peers
```

Ver la trampa 1: es la que costó una noche entera.

---

## 4. Sondear el peer

```bash
curl -s -X POST -H 'Origin: http://127.0.0.1:43721' \
  http://127.0.0.1:43721/api/federation/peers/<fingerprint>/measure
```

| `state` | Qué significa | Qué hacer |
| --- | --- | --- |
| `ready` | Emparejado. `seen_fingerprint` es el de la otra máquina. | Nada. |
| `unpaired`, `reachable: true` | Llegas y no te conocen. | El paso 2 en el otro lado. |
| `unpaired`, `reachable: false` | No llegas. | El paso 1. |
| `identity-mismatch` | Contestó una máquina que no es la que registraste. | **Para.** Investiga antes de emparejar nada. |

**La medición es transitoria.** Tras cualquier reinicio del daemon vuelve a `null` / `not measured`. No
es un emparejamiento perdido: es una medición que todavía no se ha tomado. Vuelve a sondear.

---

## 5. Compartir sesiones, desde la consola del dueño

```bash
curl -s -X PUT -H 'Origin: http://127.0.0.1:43721' -H 'content-type: application/json' \
  -d '{"sessions":[{"id":"<uuid>","level":"read"}]}' \
  http://127.0.0.1:43721/api/federation/peers/<fingerprint>/sessions
```

- `{"sessions": null}` — **sin acotar**: el nivel del peer vale para todas las sesiones que compartas.
- `{"sessions": []}` — **acotado a ninguna**.
- `{"sessions": [{"id":"…","level":"read"}]}` — exactamente esas.

**La clave es el `id` de la sesión, que es un uuid, no el nombre legible.** Un grant con la etiqueta
nombra una sesión que el daemon no encuentra: **no concede nada y se ve correcto.** Ver la trampa 3.

**Y la sesión tiene que estar compartida.** El interruptor por sesión (`remoteEnabled`) es distinto del
grant, y una sesión que no se comparte es invisible diga lo que diga el grant.

---

## 6. Lo que ve A

Con `read`: la fila lleva borde discontinuo, el nombre del nodo y una frase que dice por qué no se puede
abrir como una propia.

Con `write`: **se ve y se opera igual que una propia** — feed, compositor y borrar. El permiso efectivo
es la **intersección** del nivel del peer y el de la sesión, y gana el más restrictivo.

---

## Las cuatro trampas

**1. `endpoint` = la dirección de bind del emisor → el daemon se sondea a sí mismo.**
La invitación publica `127.0.0.1:43724` cuando el emisor no tiene una dirección concreta. En A eso es A,
así que el sondeo conecta con el propio listener de federación de A, que contesta como un llamante
desconocido. **El síntoma exacto es `reachable: true` con `seen_fingerprint: null`**, y el mensaje culpa
a la otra máquina de una conexión que no salió de ésta. Corrige el endpoint antes de importar.

**2. La invitación va envuelta.** El error nombra el campo, no el sobre, así que manda a inspeccionar un
valor que está bien.

**3. Un grant con el nombre legible no concede nada.** La clave del mapa es el uuid. El acotado se ve
correcto en la consola y no comparte nada.

**4. Reiniciar el daemon deja las sesiones vivas sin registrar en ese proceso.** Si un feed federado
aparece vacío tras un reinicio, **reabre `/companion` — y el orden importa: primero el reinicio, después
reabrir.** Reabrir antes registra en el proceso que está a punto de ser reemplazado.

---

## Un peer registrado sin dirección

**Lee esto antes de salir a buscar una avería de red.** `GET /api/federation/peers` contesta por este peer
con `has_endpoint: false`, `tunnel_route: true`, y la razón:

```
no endpoint recorded for this peer: there is nowhere to ask
```

**Eso no es un fallo al conectar. Es un peer sin dirección a la que conectar**, y el túnel es la ruta con
la que se le dio de alta. **Un peer de sólo túnel es legítimo** — una máquina que escucha en
`127.0.0.1:43724` y se alcanza por `ssh -L` o `socat` está dada de alta correctamente, y simplemente no se
la puede sondear desde el daemon.

**Normalmente viene de una invitación sin endpoint, y eso es lo normal:** el emisor se niega a publicar un
bind loopback, porque en el receptor esa dirección nombraría al receptor. **La dirección la pone el
receptor**, que es el que sabe por dónde se alcanza al otro.

**Un campo en blanco en el formulario de importación significa «no contesté», no «la dirección está
vacía»** — así que un campo sin tocar ya no descarta un endpoint que la invitación traiga. Eso era un
defecto: un campo en blanco ganaba a la dirección del documento y luego se tiraba, y el peer quedaba sin
nada. **En una ruta que crea un peer no existe «borrar la dirección», así que un blanco tiene que
significar lo mismo que un campo ausente.** Medido, cuatro casos, contra un daemon real:

```
el documento trae dirección  · campo ausente  ->  se guarda la del documento
el documento no trae         · campo ausente  ->  se guarda sin ninguna     (es el estado de arriba)
el documento trae dirección  · campo presente ->  gana la del campo
el documento trae dirección  · campo ""       ->  se guarda la del documento
```

**La última línea guardaba ninguna.** Si llamas a la API a mano con `"endpoint": ""`, es de esto de lo que
habla este párrafo.

**Aquí hay dos estados, y sólo uno tiene cura.**

**Un peer que estás a punto de registrar:** pon la dirección en el campo de importación cuando la
invitación no la traiga. **Ese es el estado que ya no tiene por qué ocurrir** — la consola pide la
dirección, y en cuanto el formulario la exija, un peer nuevo no puede caer aquí desde la pantalla.

**Un peer ya registrado sin dirección:** no hay ruta que le añada una. Reimportar la misma invitación se
rechaza, porque la huella ya está en el registro y volver a darla de alta sería un cambio de confianza
silencioso. **El remedio es borrar el peer e importar la invitación otra vez con la dirección por la que
esta máquina lo alcanza** — el mismo bucle que la ruta del nivel existe para terminar con los niveles, **y
hoy es el único estado que lo necesita.** **Está escrito aquí porque es el caso con el que se tropieza un
operador**, y porque un camino que sólo existe en un informe de fallo no está documentado.

---

## Lo que está medido, y lo que no

**Medido entre dos máquinas reales:** el emparejamiento con invitación, los dos niveles, el acotado, el
feed proyectado, y `write` comportándose como una sesión local.

**Medido entre dos daemons en un proceso:** el feed empujado — un `federated.watch` arranca un vigilante
y una entrada nueva en el peer llega como `federated.event` por el socket de la consola.

**Sin ejercitar todavía: el feed empujado entre dos máquinas distintas escribiéndose.** Todo lo que hay
debajo está probado; ese último salto no, y queda escrito aquí en vez de insinuado por una suite verde.

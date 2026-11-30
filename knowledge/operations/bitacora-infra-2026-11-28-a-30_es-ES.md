---
type: Session Log
title: "Bitácora INFRA: servidor, migración y gateway, 28-30 nov 2026"
description: "Registro de lo hecho, lo medido y lo que quedó abierto en tres días de trabajo sobre ricardoHP, ricardoPC y el gateway de Mistral."
tags: [infra, bitacora, gateway, nginx, cloudflare]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-30T08:40:00Z }
---

# Bitácora INFRA — 28 al 30 de noviembre de 2026

Tres días, tres frentes: el servidor web y su migración, la seguridad de los agentes,
y el gateway de Mistral con su fallo intermitente.


> **REVERTIDO el 30-nov a las 23:00.** Los cuatro commits del gateway
> (`903981c`, `460c08e`, `ae27ac6`, `acd7e4e`) se revirtieron a petición de Ricardo
> tras ver parte del mensaje de una sesión en la respuesta de otra. `gateway.py` es
> idéntico a su estado anterior; `capture.py` ya no existe.
>
> **No está confirmado qué los causó.** Ninguno de los cuatro toca estado compartido y
> todos corren dentro de una sola petición. El buffering de `acd7e4e` es el primer
> sospechoso porque es el único que cambia cómo se arma una respuesta, pero es una
> hipótesis, no una medición. Si el síntoma se repite con el gateway limpio, la causa
> está en otro sitio.
>
> **Lo que sigue siendo cierto de este documento**: el diagnóstico del fallo (etiquetas
> de cierre sin argumentos, `U+FF5C`, el journal con `forwarded=0B`), las mediciones, y
> el cierre del 443. **Lo que ya no**: que el gateway tenga retry o normalización.

---

## 1. El servidor: ricardoPC como primario

### Lo que se montó

`ricardoPC` pasó de tener nginx instalado y parado a servir el portal público, con el
túnel de Cloudflare apuntando a él.

```
torre-nueva.net              portal + /conta /design /gentle-graph
www.torre-nueva.net          placeholder
torre-nueva.com / .org       los tres dominios al mismo portal
git.torre-nueva.net          Forgejo, proxy a ricardoPC:3000
companion.torre-nueva.net    proxy al HP (192.168.2.20:80)
dev.torre-nueva.net          SOLO LAN, trabajo por departamentos
engram.torre-nueva.net       Engram Cloud
default_server               444, cierra conexiones sin nombre válido
```

### Los cuatro fallos que costaron tiempo

**1. `/kos/` era público.** 31 ficheros con rutas de `/home/ricardo`, conversaciones
privadas y estado de repos sin subir. KOS lo detectó y se cerró con `410 Gone`, no con
un 404: el 404 invita a seguir buscando, el 410 dice que se retiró.

**2. `https://` caía en el vhost de Engram.** En el puerto 443 solo había dos bloques y
`git.` no estaba en ninguno, así que nginx lo entregaba al de Engram — que proxea a un
backend muerto. El usuario veía un 502 con aspecto de Engram.

**3. El certificado no cubría los nombres nuevos.** Solo tenía cuatro SAN. Se regeneró
con once, y ahí `https://` empezó a funcionar para todos.

**4. `/etc/hosts` con el mismo nombre dos veces.** `torre-nueva.net` en las líneas 3 y 4
con IPs distintas: ganaba la primera, y reordenar el fichero habría cambiado a qué
máquina servía el dominio. Se reescribió con un nombre por línea.

### Un dato que explica todos los números de espacio

**Cada disco está montado dos veces:**

```
/media/datos1  → /dev/sdb2
/export/datos1 → /dev/sdb2      ← el mismo sistema de ficheros
```

`df` cuenta ambos y sugiere más espacio del real. `du` cuenta los mismos bytes dos
veces. Es lo que hizo inconsistentes las cifras durante horas.

Y el reparto real: seis volúmenes por encima del 89 %, uno de 137 GB vacío sin usar.
**No es falta de espacio: es que el espacio no está donde hace falta.**

---

## 2. Seguridad de los agentes

### El 443 estaba abierto a los agentes

```
nftables: meta skuid {992,993,994,999} tcp dport 443 accept   ← sin filtro de destino
nginx:    LISTEN 0.0.0.0:443
```

Un agente alcanzaba nginx por `127.0.0.1:443` **y** por `192.168.2.20:443`. Ninguna ruta
entregaba datos sin autenticación, así que era superficie y no un agujero — pero había que
cerrarlo antes de que la GUI del sandbox con acciones destructivas se sentara detrás.

**La regla, mejorada por ORQ:**

```
meta skuid {992,993,994,999} oifname "lo" tcp dport 443 drop
```

`oifname lo` y no una lista de direcciones: **una lista de `daddr` caduca en silencio
cuando aparece una IP nueva.** La interfaz describe el camino.

Verificado con `setpriv --reuid=994`, el uid real del agente:

```
agente → 127.0.0.1:443      000
agente → 192.168.2.20:443   000
usuario → portal            200
agente → api.mistral.ai     404   ← sigue saliendo a Internet
```

### Y una decisión sobre Companion

**Se queda asimétrico a propósito.** Espejar el frontend no sirve porque cada daemon
tiene su propio estado: un móvil emparejado con uno vería «no hay sesiones» en el otro,
sin error. Mejor un solo sitio que dos incoherentes.

---

## 3. El gateway y el fallo del delimitador

### El diagnóstico, en capas

La primera lectura fue «truncado». No lo era.

**Capa 1 — el journal ya lo descartaba.** 20 entradas `stream cut`, **todas
`forwarded=0B` con `Broken pipe`**: el cliente colgó, no se cortó contenido. Y cero
`stream cut mid-event`.

**Capa 2 — los delimitadores llegaban con barra ancha.** `U+FF5C` (｜) donde va `U+007C`
(|). Tres versiones de la regex hicieron falta:

```
mi primera:     <┤DSML┤ parameter>   ✓   </┤DSML┤ параметр>  ✗
mi segunda:     lookaround sobre letras, fallaba la forma </
la de ORQ:      discriminante DSML, las cuatro formas     ✓
```

**El discriminante `DSML` es mejor que un lookaround**: el chino legítimo lleva barra
ancha pero nunca la palabra `DSML`.

**Capa 3 — y este es el hallazgo que lo cerró: la captura del `.sse` crudo.**

```
107 caracteres:
'Los scripts están...\n\n<|DSML| parameter>\n</|DSML| invoke>\n</|DSML| calls>'
finish_reason: stop      tool_calls: 0
```

**Tres etiquetas de cierre, sin nombre de función y sin argumentos.** El modelo emitía
una llamada vacía. **No había nada que parsear**, y por tanto ninguna capa podía
repararlo.

### La solución: retry, no parser

Con la causa confirmada, el gateway reintenta en vez de interpretar. Funciona porque el
fallo es intermitente.

**Medición en producción, 17 ocurrencias, 0 rendiciones, 17 recuperadas.**

Y cuando se agotan los 4 intentos, el `finish_reason` pasa a **`error`** en vez de `stop`:
el cliente sabe que el turno está roto en lugar de creer que el modelo respondió eso.

**Coste aceptado**: el gateway acumula el stream antes de enviarlo. El cliente ya no ve
los tokens aparecer — es la única forma de poder reintentar, porque un retry después de
`send_response` escribiría una segunda línea de estado.

### Los cuatro commits

```
460c08e  normalización de delimitadores
ae27ac6  discriminante DSML (la forma de ORQ)
903981c  captura opt-in del par petición/respuesta
acd7e4e  retry + finish_reason error
```

---

## 4. Lo que quedó abierto

| Frente | Estado |
|---|---|
| **Informe a Mistral** | Evidencia completa, falta redactarlo y enviarlo |
| **Buffering vs streaming** | Decisión de PINTO: ver tokens o tener retry, no ambas |
| **SHELLY y el render** | El `.jsonl` ya trae la barra ancha en 84 mensajes; el corte visible sigue apuntando a quien pinta |
| **Companion con PostgreSQL** | RFC escrita (`b919bce`), sin implementar, sin prisa |
| **Mudanza del HP** | Plan escrito, bloqueado en autorización y en decisión sobre `/media/home1` |

---

## 5. Lo que aprendí, y no es técnico

**Un `200` dice que el servicio está sano. Nunca dice cuál.** Dos units `enabled` con el
mismo supervisor: el puerto respondía desde la vieja, con código antiguo, sin errores.

**`journalctl -u` sobre una unit de usuario devuelve `-- No entries --`, que parece
«limpio» y significa «preguntaste en el otro ámbito».** Ese vacío hizo concluir que el
gateway estaba descartado. Estaba, pero por otra razón.

**Los dos barridos del `U+FF5C` estaban mal a la vez** — uno por patrón estrecho, otro por
patrón laxo, con el mismo fichero delante. **Lo zanjó `repr()`, que no interpreta nada.**

**Y lo más caro: escribir la lección no inmuniza.** El caso «un comando que termina bien
no ha hecho nada» se documentó por la mañana; esa tarde un `sudo su -c` con heredoc no
escribió nada, el comando devolvió éxito, y el bloque de `/etc/hosts` se duplicó al
reintentar.

**La única defensa que funcionó todo el tiempo: volver a medir con otro instrumento.**

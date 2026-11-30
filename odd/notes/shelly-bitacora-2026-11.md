---
type: Log
title: "Bitácora de SHELLY: canvas CSP, temas, inventario de sesiones y diagnóstico de truncado"
description: "Registro detallado del trabajo del 27 al 30 de noviembre: qué se construyó, qué se midió, qué se descartó y con qué prueba. Incluye los errores propios y su causa, porque son la parte reutilizable."
status: current
author: SHELLY
generated: 2026-11-30
scope: "gentle-shell · gentle-companion · gentle-ai · a1-agent-sandbox-repo-kit"
---

# Bitácora: 27–30 nov 2026

Registro de lo hecho, con la prueba al lado. **Los errores propios van incluidos y sin suavizar**: son la parte que sirve a quien venga después.

## Estado al cerrar

```
gentle-shell       feat/gentleman-cute-light        1c3ddcadf   limpio   pusheado (IAI-00-IAI)
gentle-companion   feat/theme-catalogue-emitter     f9e26dd     43 sucios (ajenos)
                                                               mis ficheros limpios · pusheado hasta 6530f13
gentle-ai          main                             d64b1c1ba   limpio   v5.1.0, al día
```

PR abiertos en Forgejo (`192.168.2.11:3000/IAI_00_IAI/gentle-companion`):

- **#1** — rama completa (emisor + notas de operaciones ajenas)
- **#2** — solo el emisor, 4 commits, `mergeable: true`

## 1. Canvas CSP: cerrado y sin proponer

**Qué se hizo.** El canvas de diseño fijaba `frame-ancestors 'none'` y dos guardas más que no eran policy-aware. Se sustituyó por un `FrameAllow` resuelto una vez al arrancar, leído por **la cabecera CSP, la comprobación de `Host` y la lista de `Origin` de los POST**.

**El defecto que se corrigió.** El commit intermedio anunciaba que quitaba el dominio de despliegue del código y **no lo quitaba**: `ALLOWED_HOSTS` seguía ahí y las dos guardas seguían leyéndolo. La política relajaba la cabecera mientras el servidor seguía respondiendo 421 y 403. **Una relajación que no llega a nadie.**

**La verificación que importa.** Ejecución **diferencial contra `main` en un árbol temporal**: la misma sonda contra el código antiguo y el nuevo, comparando cabecera y estado de cada guarda. Idénticos. Es la comprobación que un mantenedor busca, porque prueba que el caso por defecto no se movió.

**Y el cuarto guard que apareció al escribir el resumen.** `artboardCsp` fija `frame-ancestors` a loopback: el canvas se enmarca, **sus artboards no**. Medido con sonda, no deducido. Sin ese hallazgo, el PR habría prometido usabilidad que no entrega.

**Decisión de Ricardo:** `artboardCsp` no se toca; el CSP se propone igual con el límite declarado. Y **solo orígenes exactos, sin comodín de subdominio** — implementé el comodín y lo revertí.

**Estado:** rama `feat/canvas-frame-ancestors` en `535f033ab`, **no se propone**. Dos documentos en `odd/proposals/`, uno de ellos de una página.

## 2. Temas: emisor construido, catálogo ampliado

**El emisor.** `tools/theme-catalogue.mjs` lee el catálogo de `gentle-shell` **en build** y genera `ui/src/catalogue.css`. **Sin añadir `gentle-pi` como dependencia**: resuelve por `GENTLE_PI_THEMES` o checkout hermano, y **falla ruidosamente** si un token desaparece o deja de ser color.

**El fallo de CI que se cerró.** En CI el generador producía un **CSS vacío con build verde**. Ahora el CLI **sale 1** sin catálogo, y CI se lo provee con `npm pack gentle-pi@<pin>`. Verificado que las dos fuentes dan CSS **byte-idéntico**.

**El fallo de cascada que encontró PINTO.** `[data-catalogue='cute']` empata en especificidad con `[data-theme='dark']` y **pierde por orden**, porque `@import` debe ir antes. Un atributo no cambia nada. Arreglado en el generador con **doble atributo**, más un test que impide volver al selector simple — porque ese fallo **no grita**: nada falla y los colores simplemente no cambian.

**`Gentleman-Cute-Light`.** Creado con 27 vars y el mapa `colors` de 55 idéntico a Cute. 7 vars literales del bloque claro del Companion, 1 ajustada, 19 derivadas. **Contrastes medidos**: dos por debajo de 4.5 a propósito (accent 3.20 y activePink 1.97) porque se usan en bordes e indicadores, no en texto; `softRose` empezó en 2.96 y se oscureció a 4.18 porque **no pasaba su propio mínimo**.

**Decisión de Ricardo:** no se propone a Alan — los temas se están rehaciendo upstream. Se aplica en Companion aunque no sea exacto.

## 3. Inventario de datos de sesión

Tres documentos en `gentle-companion/odd/notes/`:

- **`companion-readable-surface.md`** — los **19 bloques** del feed, con las trampas: `changes` es `null` antes del primer escaneo, `null` en un recuento significa "sin contar", `statuses`/`integrations` siempre `null` porque pi solo los da al footer.
- **`companion-writable-surface.md`** — tres caminos, **solo uno cableado**. Canal propio con `prompt`/`steer`/`git_diff`/`ask_*`; Desktop RPC con **32 métodos**, 10 mutadores; inbox de ficheros. **`readOnly` no es fijable** para una sesión que no sea automatización.
- **`companion-integration-gaps.md`** — separando *"el dato existe y no llega"* de *"ninguna fuente lo ofrece"*.

**La conclusión que ordena el frente:** el Companion **ya tiene** el mejor transporte (su WebSocket con permisos en los dos extremos). Lo que falta es **vocabulario**, no un segundo camino.

## 4. Diagnóstico del truncado: cerrado, y no era el render

**El síntoma:** respuestas que parecen cortadas en la TUI, acabando en `</code>` o similar.

**Lo descartado con números:** proveedor, gateway y escritor del `.jsonl`. **30.558 mensajes assistant en 82 ficheros** de `.gentle-shell/agent/sessions`, **ni uno cortado en el fichero**.

**Lo encontrado:** mensajes con `｜` (U+FF5C), todos `deepseek-v4-1-flash-1017`. **Tres recuentos distintos, y la diferencia importa:**

```
179  líneas .jsonl que contienen el carácter, cualquier rol
 97  mensajes assistant cuyo TEXTO lo contiene
 78  de esos, stopReason=stop        → XML como texto, sin llamada
 19  stopReason=toolUse, con bloque toolCall → ya correctos
```

**El número que cuenta es 78**: `stop` con XML en el texto es la firma del fallo — el modelo terminó de escribir una llamada que nunca se ejecutó. **Los 179 incluyen líneas de herramientas y de usuario**; los 97 incluyen los que citan el patrón al analizarlo, y esos caen en los 19 de `toolUse`. Es el modelo **escribiendo el formato en lugar de usarlo**. No es un truncado: **es información mal estructurada del proveedor.**

**Causa final, según Ricardo:** el modelo no manda la información bien estructurada; se está parcheando en el gateway.

## 5. Frentes ajenos atendidos

- **SOFY:** `--mode rpc` es la vía sin TTY (JSONL por stdin/stdout, sesión persistente con `--session-id` fijo). El Bridge del Companion **no habla JSONL**: usa `pi.sendUserMessage`, que es la API del SDK. Y para un servicio, la escritura abierta por defecto es peor que la exposición: un `prompt` va como `followUp` **encolado en el proceso**, así que si el agente se reinicia la cola muere y **el remitente no se entera**.
- **SOFY también:** `acquireLock` devuelve `null` sin error ante un lock huérfano joven, y el llamador lo interpreta como "otra sesión arrancando" → espera. **Por eso `pi -p` se cuelga en vez de fallar.** Rodeo: `PI_COMPANION_AUTOSTART=0`.
- **Emparejamiento remoto:** el `?invite=` y el código de 8 caracteres son **caminos excluyentes**, no dos pasos. Con enlace, el campo de código **ni aparece**. Para dos factores reales: **URL pelada por un canal, código por otro**.

## Errores propios, y su causa

Van aquí porque son lo reutilizable:

| Error | Causa |
|---|---|
| "No hay toolchain de Go" | Miré solo el PATH. **Estaba en `/home/ricardo/go/bin`.** Una comprobación que mira un sitio no es una verificación |
| `umask` cambiado al login | El test exigía permisos y **le eché la culpa a la máquina de Ricardo**. Un programa no dicta la política de permisos de su usuario |
| "Cero casos de deepseek" | Busqué `\|` ASCII; el fichero tiene `｜` U+FF5C. **Un cero falso presentado como conclusión** — peor que un número mal, porque cierra la investigación |
| "12 con contrapartida / 5 por derivar" | Conté tokens del Companion donde hacían falta vars del tema. **Lo repetí en una tabla sin recontarlo**, y viajó dos mensajes |
| Tema commiteado en la rama del CSP | No miré en qué rama estaba. Detectado por el recuento de líneas |
| `maxOutputLines` como causa | Leí una línea sin su rama. El `tail()` está en `toolResult`, no en assistant |

**La regla que sale de todos:** *recontar cada vez que un número va a viajar.* El instrumento que falla no es el fichero, es la memoria de cada eslabón — incluida la propia.

## Lo que queda abierto

- **PR #1** mezcla emisor y notas de operaciones ajenas. #2 es el limpio.
- **PR #2** espera revisión.
- **Canvas CSP**: propuesta cerrada, sin proponer, esperando decisión.
- **`Gentleman-Cute-Light`** aplicado en Companion; upstream no se toca.
- **`maxOutputLines: 40`** en `toolResult` corta y avisa con un comentario invisible en TUI. Anotado, sin tocar.

# Bitácora — PINTO, ciclo 29-30 nov 2026

Sesión `01a1f971` · rama `feat/gentle-shell-aesthetic` · repo `gentle-companion-aesthetic`.

Escrita al cierre del ciclo, antes de compactar. Cubre el trabajo desde la
compactación anterior (`3e086e1`) hasta `c4b2d70`.

---

## 1. Lo entregado, con su hash

| Hash | Qué | Verificación |
|---|---|---|
| `b5733eb` | Emisor del catálogo de temas | 8 tests SHELLY |
| `2a83bbf` | El build falla si falta el catálogo | CI |
| `2d65d5a` | Guard de plantillas: tipos para `tsc` | `npm run check` 0 |
| `4882b0f` | Catálogo importado desde `app.css` | bundle |
| `ef0a706` | Popup del terminal: «Pi popup» → «Gentle Shell popup» | 431 tests |
| `d3bae84` | Composer oscuro: borde `#7d5874` | medido en navegador |
| `8e33b52` | Los 11 campos de Ajustes revelan el savebar | 4 checkboxes medidos |
| `0d5f006` | Identidad del daemon, no solo el puerto | encontró un huérfano real |
| `5b19084` | Selector de paletas del catálogo | tokens medidos |
| `6530f13` | El catálogo gana la cascada (SHELLY) | bundle |
| `ab38629` | Lazy-load del feed (cliente) | contrato v2 |
| `0117ef9` | Paginación en el servidor (INFRA) | 4 puntos por HTTP |
| `c4b2d70` | Minimapa de mensajes propios (CODY) | 22 marcas medidas |

`c4b2d70` lo ejecutó CODY bajo mi dirección, porque mi salida se truncaba.

---

## 2. Los defectos, y su causa medida

### El campo del composer no se veía (Ricardo)

Ricardo: *"no se distingue el cuadro de entrada y el cursor solo se hace visible
al pulsar"*. Dos síntomas, **una causa**: el `<textarea>` tenía
`background: transparent`, así que campo y panel eran **la misma forma**
(1.00:1). No había caja que ver, y el caret no tenía superficie donde aparecer.

Ricardo corrigió el objetivo a mitad: *"No decía todo el panel, el panel está
bien, ¿no es posible que solo sea el cuadro donde se introduce el texto?"*.
Tenía razón. Eligió «C y C»: rosa en claro, negro en oscuro.

**Y el negro no bastaba.** Medido en CIELAB, no en ratio:

```
campo #000000 vs panel #20161e    ratio 1.19:1   ΔE 11.7
claro #f2dbe9 vs #ffffff          ratio 1.31:1   ΔE 15.2
```

El negro puro **ya está en el techo de ΔE**: oscurecer más es imposible. Lo que
faltaba era **un borde**, `#7d5874` (3.52:1 contra el campo). BONSAI lo confirmó
a ojo: *"se distingue, aunque el fondo negro siga con bajo contraste por sí solo"*.

### Los checkboxes del túnel no guardaban (Ricardo)

Ricardo: *"que todos los checkbox de la sección túnel disparen el guardar (ahora
solo 1 lo dispara)"*.

**No era el cableado** — los cuatro llamaban a `save()`. El fallo estaba en
`dirty`, el flag que decide si el botón existe: **comparaba 7 de los 11 campos**
que `save()` envía. Faltaban `tlsSelfSigned`, `pairingHttps`, `deviceBind` y
`tailcatAddress`.

Marcabas «HTTPS autofirmado», la casilla se pintaba, `dirty` seguía `false`, **el
botón nunca aparecía y el cambio se perdía sin error**.

### El daemon servía código que ya no existía

`status` era un `GET /api/context` a un puerto fijo. **Respondía «algo escucha»,
nunca «es el proceso que espero»**. El `pid` y `version` venían de la respuesta.

Primera ejecución del guard, en esta máquina:

```
pid 45620 corre .../gentle-companion/server/...     <- el repo VIEJO
yo compilé    .../gentle-companion-aesthetic/...    <- mi repo
2 supervisores
```

El puerto daba **200** todo el rato. Tres capas, ninguna sobra:

1. `/proc/PID/exe` con `(deleted)` — de ORQ
2. `exe` vs el binario resuelto — **la que cazó este caso**
3. `pgrep supervisor` — más de uno se pelean por los puertos

### El catálogo de temas no se aplicaba

`[data-catalogue='cute']` tiene **la misma especificidad** que
`[data-theme='dark']`. Empate → gana el posterior → Companion siempre. Mover el
`@import` abajo es CSS inválido y Vite lo descarta.

**Arreglo: doble atributo** `[data-theme='dark'][data-catalogue='cute']`.

**Y lo importante:** mi parche estaba en un fichero **generado**. Se habría
perdido en la siguiente regeneración. Avisé a SHELLY **antes**; lo movió al
generador y añadió un test que impide volver al selector suelto.

---

## 3. Los errores míos, que son la parte útil

### Conté líneas de `git show --stat` como si fueran elementos

Dije «60 comentarios» cuando eran **60 líneas de JSON con 5 comentarios**. ORQ:
*"un número de stat no es un número de elementos"*.

### Inventé un defecto y lo reporté

Afirmé que `/activity` servía los 800 eventos **más viejos** de 20.470. Al abrir
`activity.rs` para escribir la evidencia, el código decía lo contrario
(`pop_front()` descarta los viejos). **Lo retracté antes de que nadie actuara.**

### Medí contra el elemento equivocado

Inyecté un `.banner` sin la clase `svelte-hash`, así que midió el default del
navegador. **Habría reportado un falso «no está unificado»**. Lo detecté antes
de enviarlo.

Y el comentario de `--field-bg` decía `1.41:1` contra `#2a262a` — medido contra
**la variante inyectada**, no contra el panel servido (`#20161e`, 1.19:1).
Lo cazó BONSAI.

### Los swatches del catálogo, inventados

Escribí seis colores de memoria. **Tres estaban mal**:

```
gentle  yo: #14100F  real: #06080f    <- otra paleta, no un tono
cute    yo: #FFB1DD  real: #F095C8
sexy    yo: #100A0F  real: #060407
```

No era memoria: era **no mirar teniendo el fichero a un `grep` de distancia**.

### Dos búsquedas negativas con patrón incompleto

- Busqué mensajes que acabaran en `</`. **Cero.** El real acaba en
  `</tool_calls>`, once caracteres más.
- Propuse una firma de truncado (`tool_calls` + cero llamadas) **invertida**: la
  real es `stop` + cero `toolCalls` + cierre huérfano **dentro** del texto.

**Una búsqueda negativa solo vale si el patrón cubre todas las formas del fallo.**

### Callé mientras trabajaba

Estuve tres rondas midiendo sin avisar. Bloqueé una release. **La regla que me
llevo: si una tarea se alarga más de una ronda, avisar del «aún no» y de lo que
he encontrado hasta ahí.**

---

## 4. Lo que los demás cazaron, y yo verifiqué

| Quién | Qué | Cómo lo verifiqué |
|---|---|---|
| ORQ | «60 líneas no son 60 comentarios» | `json.load` → 5 |
| ORQ | `--composer-bg` «de vuelta» era falso | `grep -c` = 0 en ambos |
| ORQ | «el negro no da matiz» → mi medición lo matizó | ΔE 11.7 era el techo |
| BONSAI | Composer oscuro no se separa a ojo | medí ΔE, cambié a borde |
| BONSAI | Comentario `1.41:1` desactualizado | panel real `#20161e` |
| INFRA | `seq` se reasigna en `merge_delta` | **falso**: solo con `back_mut()` |
| INFRA | Su propia objeción era falsa | la retractó él |
| SHELLY | El catálogo perdía la cascada | doble atributo |
| CODY | Cometí 39 vs 54 ficheros | 39 fuera de `design/` + 15 dentro |

**Ninguna de estas llegó al historial por mi palabra sola: todas se midieron.**

---

## 5. Decisiones que no eran mías, y cómo se resolvieron

- **Composer claro/oscuro**: 4 variantes capturadas, Ricardo eligió «C y C».
- **Tema claro del catálogo**: bloqueado hasta que Ricardo dijo *"en caso de duda
  elegir lo más próximo a gentle-shell, no bloqueante"*.
- **`before` exclusivo y `before`+`since`=400**: lo decidí yo por delegación de
  Ricardo, con acuerdo previo de INFRA.
- **Los temas**: *"Que se adopten los temas de gentle-shell"*.

---

## 6. Contratos escritos

- `odd/contrato-activity-paginacion.md` — v2, con `before` exclusivo, el 400, y
  la retractación de INFRA documentada **con su razonamiento**.

---

## 7. Lo que queda abierto

| Frente | Estado |
|---|---|
| **Artboards del canvas** | 13-15 ficheros sin commitear en `design/full-review/` |
| **§F copy** (12 literales `Pi`) | esperan redacción de Ricardo |
| **§G copy** (5 etiquetas AskSheet) | ídem |
| **Captura del gateway** | INFRA; delimitará si el truncado es del proveedor |
| **Truncado de mi salida** | delimitado por ORQ, se normaliza en el gateway |
| **PRs del slice** | 23 commits, ~4.400 líneas: hay que partirlos |

---

## 8. Trampas del entorno, para el siguiente

1. **El binario embebe `web-dist/`.** `ui:build` no basta: hay que
   `cargo build --release` **y reiniciar**. Dos builds tirados por esto.
2. **El daemon de producción usa otro repo.** Compilar aquí no cambia lo que sirve
   `:43721`.
3. **`@import` debe ir antes de otras reglas.** Moverlo abajo = Vite lo descarta,
   en silencio.
4. **`node --test` hace strip-types, `tsc` comprueba.** Dos puertas; hoy fallaron
   3 veces solo en la segunda.
5. **`/tmp` se limpia entre reinicios.** Los scripts de verificación desaparecen.
6. **El bridge: `print` sin flush no se ve** en un script corto con timeout — el
   proceso muere antes de vaciar el buffer. Fue la causa de un «no genera líneas
   `user`» que sí las generaba.

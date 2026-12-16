# Bitácora — PINTO, ciclo 13–15 dic 2026

Sesión `01a1f971` · worktree `gentle-companion-peers` · ramas `feat/*`, `fix/*`, `test/*`.

**Segunda bitácora del frente federado.** La del 12 dic (`bitacora-pinto-2026-12-12.md`) se queda
como está: es la foto de aquel ciclo. Ésta empieza donde aquélla acabó, en `a63a7c1`, y llega a
`v0.9.3` (`f76a573`).

**416 Rust · 816 TS · `ui:check` 0/0 · `main = f76a573` · desplegado: `0.9.1`.**

---

## 1. Lo entregado, con su hash

| Hash | Qué | Verificación |
|---|---|---|
| `6443eb3` | Una sonda que distingue el canal del sondeo | 3 veredictos, probada primero en el FAIL |
| `8dd0628` | `watched` sigue al watcher, y la invitación medida en pantalla | 2 arneses, dos direcciones |
| `e9fbe29` | El contrato del `endpoint` en cuatro casos, antes y después | `exit=1` con el binario viejo |
| `8acfff5` | La dirección es obligatoria sólo cuando el documento no la trae | 2 modos, 4 mutaciones |
| `cad344f` | La fila dice «Dirección registrada», y el arnés lee la pantalla | 2 mutaciones |
| `93a8e54` | Detener un turno con un control junto al trío | 4 mutaciones |
| `40f6733` | Un peer puede detener, y el control dice sólo lo que sabe | 3 mutaciones |
| `e7d4b41` | El feed federado pagina hacia atrás, y las teclas de página llegan | 3 mutaciones |
| `30c1937`+`97b9bd7` | Semáforo del peer, cuatro estados | 2 mutaciones |
| `853c94d` | El ID junto al nombre en las dos listas | 1 mutación |
| `97d084d`+`24fb606`+`6e049bf` | «Otra máquina te espera», en la fila y en su sitio | 3 mutaciones |
| `8dc241b`+`0334773`+`c512d89` | El `pi:fc` deja de ser texto; luego deja de borrarse el cursor | 4 mutaciones |
| `eb6481f`…`2b056a1` | Reproductor y criterio del límite de la cola | 2 sesiones, FAIL y PASS |
| `4c21088` | Por qué el contador de asks no deduplica | — |

**Y de otros, que cambiaron el diagnóstico:** `01c83ec` (el `endpoint: ""` que borraba el del
documento), `713032e` (la ruta federada del aborto), `9224f1a` (la frontera del store),
`2a3d71d` (una etiqueta no puede forjar un origen).

---

## 2. Los defectos, con causa medida

### «La sesión de INFRA no retrocede de las 07:39»

**No era la consola.** **El fichero tiene 7.077 entradas y 15,46 MB; el daemon servía 29 y decía que
no había más.**

```
sin cursor (la cola)      msgs=29  hasMore=False  next=None      ← la pared
before_offset=7000000     msgs=66  hasMore=True   next=6777587   ✓
```

**El archivo se leía bien.** **Lo roto era la primera respuesta.** **La guardia del refill preguntaba
`has_entries`, que no es «tiene frontera» — la tercera vez en la misma función.**

### «El feed federado no reacciona a AvPag/RePag y se traba»

**Tres causas, una forma: el feed se rendía habiendo algo arriba.**

- **La rueda actúa sobre lo que hay bajo el puntero; las teclas actúan sobre el foco, y el foco abre
  en el compositor.** No había quien las escuchara.
- **`olderCursor` leía `lines[0].seq`**, y la primera línea suele ser un registro de frontera **sin
  `seq`**: `undefined > 1` es falso → «no hay nada más».
- **Al anteponer una página no se anclaba el scroll**, así que el contenido nuevo empujaba lo que
  estabas leyendo.

### «La insignia de preguntas federadas no aparece»

**El dato estaba en las cuatro capas y la insignia no se pintaba.** **Hicieron falta tres arreglos:**

```
home      contaba sólo preguntas locales  ->  la fila iba a una tabla sin insignia
tarjeta   la insignia vivía dentro de {#if waiting || stopped}  ->  el pie no se pintaba
productor un filtro de la clave pendiente (SOFY)
```

### «El cursor del popup no aparece»

**Dos fallos seguidos en la misma celda, y los dos míos.** **Primero el par APC se filtraba como
texto (`pi:fc`), porque el borrador de escapes se comía su introductor y dejaba el payload.** **Lo
borré entero, y me llevé el cursor.** **Ahora se traduce a la celda invertida que el parser ya sabía
dibujar.**

### «No se puede cortar un envío»

**El contrato existía y nadie lo había mirado:** `src/bridge.ts` ya atendía `abort` con el aborto
propio de la sesión. **Faltaba el control, no el protocolo.**

---

## 3. Los errores míos, que son la parte útil

### El par APC borrado entero

**Arreglé el texto y quité el cursor.** **Un parche que resuelve lo que se ve y destruye lo que
señalaba.** **Lo cazó Ricardo en pantalla, no un test.**

### La partición de la home, y el `{#if}` de encima

**Puse la insignia en la tarjeta y no miré qué la enviaba a la tabla.** **Y luego, ya en la tarjeta,
no miré el `{#if}` que envolvía el pie.** **Dos veces el mismo error de alcance: leí mi condición y no
la del ancestro.**

### `--walk` afirmando «no pierde nada» sin poder comparar

**En la sesión rota, una de las dos caminatas no alcanzaba ningún registro con fecha, así que no
había nada que comparar** — y el script imprimía la conclusión buena. **Ahora dice que no puede
comparar.**

### El `--reference` con un sondeo que daba falso PASS

**La primera versión sondeaba `before_offset=1`** creyendo que un byte dentro es el principio del
fichero. **Contesta `msgs=0` incluso donde la paginación funciona** — los primeros bytes son la
cabecera. **Imprimía PASS sobre la sesión rota.** **Ahora es una escalera: no supone el tamaño, lo
prueba.**

### Commiteé con un test en rojo

**Corrí la suite, vi `788 pass · 1 fail`, y seguí** porque el `grep` anterior había salido bien.
**La regla no es «corre los tests», es «lee el total».**

### Conté los commits de una rama como lo que la rama aporta

**`fix/federated-session-ids` decía «4 commits» porque estaba montada sobre otras dos.** **Cherry-pick
de los cuatro habría duplicado dos arreglos.** **Su aporte era uno.**

### Busqué el chunk en `nodes/*.js`

**Estaba en `/_app/immutable/chunks/`.** **Un cero con el patrón estrecho se lee igual que una
ausencia**, y estuve a punto de reportar como ausente algo que existía.

---

## 4. Lo que cazaron otros, y yo verifiqué

| Quién | Qué | Cómo lo comprobé |
|---|---|---|
| CODY | los sellos hacían que la comparación nunca casara | su test falló con `hasMore: true` y `next` nulo |
| CODY | la protección no tenía test; «reemplazar siempre» pasaba la suite | corpus con ese test y sin él |
| ORQ | la insignia vivía dentro de un `{#if}` que no se pintaba | `SessionCard.svelte:51`, leído |
| ORQ | el `Esc` de la consola **sí** pasa por el socket | `stopTurn()` → `companion.send` |
| ORQ | el paso 3 de mi guion estaba implícito | `refill` corre en cada petición |
| INFRA | los builds que no eran los que decían ser | construí `1f971996` y comparé el bundle |
| SOFY | el filtro de la clave pendiente | lo midió él; la insignia apareció después |

---

## 5. Decisiones que no eran mías

- **Un peer con `write` puede detener un turno, y queda rastro con su huella** (Ricardo). **El daemon
  no puede saber si el turno se paró, así que el acuse es `delivered`, nunca «detenido».**
- **`Esc` se queda en la consola** (Ricardo, corregido con el código delante): **es un atajo, no una
  segunda red**. **La parada que sobrevive con el bridge caído es el `Esc` del terminal.** **Escrito
  en el sitio donde estaba la tecla.**
- **La forma B para la frontera, con comparación de identidad** (CODY): **reemplazar sólo cuando la
  última entrada derivada de la ventana sea la misma que la última del store.** **Un tamaño elegido
  habría borrado historia ajena en silencio.**
- **No deduplicar el contador de asks** (ORQ): **el productor guarda en un `Map` con clave
  `peer:ask`.** **Deduplicar ahora escondería el día que empezara a repetir.**

---

## 6. Lo que queda abierto, con dueño

| Qué | Dueño | Estado |
|---|---|---|
| **Desplegar `v0.9.3`** | INFRA con ventana | **`main` lo tiene; los nodos sirven `0.9.1`** |
| **Tus cuatro reportes en pantalla** | el despliegue | AvPag, semáforo, ID, cursor |
| **La prueba viva de la frontera** | quien despliegue | **con el paso 3: un mensaje ANTES de leer** |
| **El contraste a 1.73:1 y las seis de `axe`** | Ricardo | pasada de accesibilidad propia |
| **`sessions` del peer report vale `null` siempre** | CODY | borrarlo, no llenarlo |
| **Los cuatro saltos de `pendingAsks`** | alguien en el HP | dos de cuatro probados |

---

## 7. Lo que me llevo

**Doce reglas de instrumento, cada una con el fallo que la produjo** (memoria `1072`). **Las tres que
más me costaron este ciclo:**

**Un test que compara dos ausencias no puede fallar.** **El arreglo fue cambiar el objeto del check,
no afinar el check.**

**El orden de una prueba decide si prueba algo.** **`refill` corre en cada petición, así que tras un
reinicio la primera lectura toma el camino que funciona en los dos binarios.** **Un delta tiene que
entrar antes de leer.** **«Activo» es un estado, no un evento.**

**Y la del cierre:** **un dato puede estar presente en todas las capas y aun así no verse.**
**Producto, puente, snapshot y DOM medían «sí», y la fila no se pintaba.** **La pregunta no es qué
capa falla: es cuántas capas hay entre el dato y el píxel.**

**Y una que es de método y no de instrumento:** **mis tests estructurales comprueban que el código
existe, no que el árbol lo deje ver.** **Los tres defectos de la insignia los encontró alguien
mirando la pantalla.** **Eso no invalida los tests —los de la partición y del pie ahora muerden— pero
sí dice dónde acaba su alcance: hasta el `{#if}` que no miran.**

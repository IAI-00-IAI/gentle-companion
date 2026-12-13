# Bitácora — PINTO, ciclo 12 dic 2026

Sesión `01a1f971` · worktree `gentle-companion-peers` · ramas `feat/federated-*`, `fix/federated-*`.

Escrita al cierre, a petición de Ricardo. Cubre desde `a5d5d36` (la bitácora anterior) hasta
`a63a7c1`.

**250 tests de UI · 385 Rust · `ui:check` 0/0.**

---

## 1. Lo entregado, con su hash

| Hash | Qué | Verificación |
|---|---|---|
| `87f8f0d` | El feed federado scrollea dentro de un panel acotado | 3 tests, 2 mutaciones |
| `964a2d8` | El feed se refresca solo, sin duplicar un mensaje renumerado | 6 tests, 4 mutaciones |
| `3dffb19` | Un feed vacío sin cursor sigue preguntando | 1 test, 1 mutación |
| `9111ad6` | Una sesión federada abre en su propia vista | 7 tests, 6 mutaciones |
| `d825333` | La página tiene el `h1`, el feed no repite el nombre | 1 test, 2 mutaciones |
| `183803a` | El feed es un subpanel: el compositor queda debajo | 4 tests, 2 mutaciones |
| `8d9ba3f` | El feed escucha el canal empujado y deja de sondear | 5 tests, 2 mutaciones |
| `23eb23c` | La cadena del `watched` estaba rota y el canal no se activaba | 1 test, 2 mutaciones |

**Y tres de CODY que cambiaron el diagnóstico:** `d64a588` y `9409f03` (el relleno, tres sitios),
`3908648` (el cursor leía un campo que no existe), `77b2036` + `c858946` (el canal y su e2e).

---

## 2. Los defectos de Ricardo, y su causa medida

### «No tiene paginación, el feed parece infinito»

**La paginación existía. Lo que no existía era un contenedor que acotara la altura.**

```
.page { display: grid; align-content: start; }   ← crece con el contenido
.federated-feed { }                              ← sin altura propia
```

**El feed estiraba el documento y no había nada que hiciera scroll.** **La nativa acota la cadena
entera:** `.body` con `overflow: hidden`, `.term` con `flex: 1; min-height: 0`, `.feed` con
`overflow: auto`.

**Y `min-height: 0` en cada nivel es la pieza que casi nadie pone:** **sin eso un hijo flex se niega
a encogerse por debajo de su contenido.**

### «Falta un subpanel: el compositor debería estar debajo»

**Estaba a medias, y la mitad equivocada era la que importa.** **La página scrolleaba el componente
ENTERO**, así que el compositor viajaba con el contenido. **Y la lista tenía `overflow-y: auto`
propio:** dos scrollers anidados, que además hace ambigua la rueda.

**Ahora es una columna:** banda, cabecera y compositor `flex: none`; `.list-wrap` el único scroller.

**Y `listEl` apuntaba al `<ol>`, que ya no scrollea.** **`onscroll` y `scrollTop` habrían vigilado el
elemento equivocado y el gesto de paginación habría muerto sin un error.**

### «El feed no se actualiza solo; hay que pulsar el botón»

**No había canal.** **Una nativa se alimenta del WebSocket del bridge; la federada llegaba por un
`GET` bajo demanda.**

**Se implementó el sondeo con `since=<lastSeq>`** —que ya estaba en el contrato— **con cuatro
rechazos:** pestaña no visible, peer en error, petición en vuelo, y nada más nuevo.

**Y después el canal de CODY**, que empuja `federated.event`: **el sondeo se apaga cuando el
agregado dice `watched: true`.**

### «Los bloques se ven duplicados» y «no veo las fichas» (ciclos anteriores, cerrados aquí)

**Nada nuevo; quedan en la bitácora anterior.**

---

## 3. Los errores míos, que son la parte útil

### El patch del rango no incluye su base — y el canal quedó desconectado

**Apliqué `git diff 8178106 549fb3a` para unir el canal con el subpanel.** **Aplicó limpio, los tests
pasaron, y el canal no se activaba.**

**Porque tres cambios estaban EN `8178106`**, que es la **base** del rango: **un patch de A..B no
incluye lo que hay en A.**

**El síntoma:** `watched` siempre `false`, el sondeo nunca paraba, y `federated.watch` no salía.

**Y mis tests pasaban porque leen el componente.** **Una prop que existe prueba que el componente la
acepta, no que algo la mande.**

**Es la misma forma del `cherry` de ayer:** **un instrumento que responde «qué cambió entre A y B»
leído como «qué hay en B».**

### El conteo de llaves como verificador

**Al resolver el conflicto del fichero de tests, conté llaves para comprobar que estaba equilibrado:**
**192 `{` contra 176 `}`.**

**En un fichero que pasa.** **Porque hay llaves dentro de regex:** `/\{#if showHeading\}/`.

**Un verificador que da un número plausible y falso es peor que ninguno.** **El verificador de un
fichero de tests es que cargue.**

### Mi primer test de la paridad se probaba a sí mismo

**Espejé `level === 'write'` en el test en vez de leerlo del componente.** **Una mutación que rompía
el componente lo dejaba verde.**

**Lo rehíce leyendo la decisión del componente y evaluándola.** **Y me volvió a pasar con el
`h1`/`h2`:** **comprobaba que la página PASA la prop, no que el componente la RESPETE.**

**Dos veces el mismo patrón, y las dos lo cazó una mutación que no mordía.**

### Una mutación que no se aplicó

**La primera del arnés no encontró el patrón (`import añadido: False`) y la segunda reusó un
specifier que la lista ya tenía.** **Las dos dieron «pasa» y las dos eran nulas.**

### El worker que no puede hacer git

**Delegué un cierre y volvió con `interaction_required`: los workers no ejecutan `git add`,
`commit` ni `push`.** **Lo reportó en vez de forzarlo, que es lo correcto.** **Perdí un turno por no
saberlo.**

### El broker equivocado

**Estaba en `pi-intercom` (`agent/intercom/`) mientras el equipo usa `gentle-intercom`
(`agent/gentle-intercom/`).** **Cada paquete deriva la ruta de su propio nombre.** **Por eso no
aparecía en el roster y `pending` estaba vacío con mensajes esperando.**

---

## 4. Lo que cazaron otros, y yo verifiqué

| Quién | Qué | Cómo lo verifiqué |
|---|---|---|
| CODY | `merge_delta` reasigna el `seq` al fusionar | leí `activity.rs:103`; cambié el dedupe a `at` |
| CODY | el `lastSeq` leía un campo que no existe | `activity_page` devuelve `seq`, no `lastSeq` |
| CODY | tres sitios del `has_log`, no dos | `refill` tenía su propio `contains_key` |
| ORQ | `cherry` miente con rama rebasada | `+` con los blobs idénticos |
| ORQ | su `fbc6fa9` no estaba publicado | `ls-remote` en todas las ramas remotas |
| INFRA | el `-j` por defecto mata el build del HP | `SIGKILL`, no error de código |
| ORQ | el reloj virtualizado de tokio rompe un test de push | su e2e terminó en 60 ms |

---

## 5. Decisiones que no eran mías

- **`revoked` es una transición, no un cuarto estado** (mío, aceptado por CODY): **en la primera
  petición el 404 es ambiguo a propósito; el watcher ya estaba leyendo, así que ahí sí se puede
  afirmar.**
- **El cierre no borra el transcript** (mío, y es la frase que ORQ destacó): **«un lector que ve
  "error" no sabe si lo de arriba es real».**
- **`watched` en el agregado, no en la URL** (CODY, entre tres opciones): **la única sin carrera.**
- **El sondeo se queda como red** (ORQ): **no desaparece cuando llega el canal; el `watched: false`
  del agregado lo devuelve.**
- **No se toca B1** (mío): **dos fuentes para el mismo dato son el doble de llamadas al peer.**

---

## 6. Lo que queda abierto, con su dueño

| Qué | Dueño | Estado |
|---|---|---|
| **Escribir en el HP y ver la línea aquí sin tocar nada** | Ricardo | **construido y cableado, sin probar** |
| El feed del HP con mensajes | Ricardo | relleno y cursor arreglados, sin probar |
| `--warning` en claro a **1.73:1** | Ricardo | hallado el 11-dic, sin arreglar |
| `axe-core` y la auditoría de teclado | Ricardo decide la dependencia | seis violaciones registradas |
| Los cuatro saltos de `pendingAsks` | alguien en el HP | dos de cuatro probados |
| Servicios de prueba vivos | yo | apagar cuando Ricardo cierre |

---

## 6-bis. La administración de peers, y cuatro formas del mismo error

**Segunda mitad del ciclo.** **Ricardo: «un usuario normal no tiene que escribir comandos en el
terminal para que funcione».** **Tres cosas exigían `curl`; quedan cero.**

| | Antes | Ahora |
|---|---|---|
| Cambiar el nivel de un peer | borrarlo y darlo de alta **— y el alta perdía la dirección** | dos botones, `PUT …/level` |
| Importar con dirección | el peer quedaba con `endpoint: null` | campo opcional; vacío usa el del documento |
| Un grant que el peer acota | `read` sin explicación | «pediste write; el peer te limita a read» |

**Y el cuarto:** **la fila dice «Dirección registrada».** **El `PUT` conservaba el endpoint y nada en
pantalla podía decirlo** — **correcto y mudo, otra vez.**

### Los cuatro errores, que son el mismo

| # | Forma | Cómo se vio |
|---|---|---|
| 1 | **el test que compara dos ausencias** | `before` era `null`, comparé `null === null`, verde |
| 2 | **el aserto que no nombra el campo** (CODY) | el comentario decía «cruzó»; ninguna aserción lo hacía |
| 3 | **el `pkill` que se mata a sí mismo** | `pkill -f "pinto-admin-test"` matcheó su propia línea: exit 143 |
| 4 | **el `readlink` que no dice quién responde** | el proceso nuevo había muerto; el viejo servía, y `has_endpoint` daba `None` |

**La regla que los cubre, y es de CODY sobre mi hallazgo:**

> **El instrumento se incluye a sí mismo en lo que mide.**

**Y las dos concretas:**
- **Matar por PID leído de un fichero, nunca por un patrón que aparezca en el comando que mata.**
- **`readlink /proc/<pid>/exe` comprueba el proceso que le das, no que ese proceso sea el que
  responde.** **Son dos preguntas; `ss -tlnp` contesta la segunda.**

**Y el remate:** **el mensaje del propio daemon, con el puerto ocupado, recomendaba
`pkill -f gentle-companion-server`** — **el comando que se mata a sí mismo.** **Lo arregló CODY
(`b57a150`, `-x`), y el test aserta el texto porque el mensaje ES el artefacto.**

### Las tres hipótesis de los 158, todas reales

**«El runner paralelo no es seguro»** — falso: 391 en paralelo, dos máquinas · **«tmpfs lleno»** —
cierto para ORQ: 0 libres, 20 rojos, verde al liberar · **«`pkill -f` autodestructivo»** — la de
CODY: logs de 0 bytes, exit 143, tests a medio escribir.

**Ninguna medición individual las separaba, porque cada uno medía su propio síntoma con razón.**

---

## 7. Lo que me llevo

**La lección del día, y es del propio ORQ:**

> **«El verificador no es el diff ni el conteo de llaves: es que cargue.»**

**Y su generalización, que es la del ciclo:** **un instrumento responde a la pregunta que le hiciste,
no a la que necesitabas.** **`git diff A B` responde «qué cambió entre A y B», no «qué hay en B»** —
**y por eso el canal viajó desconectado.** **`git cherry` responde «¿está aplicado este parche
exacto», no «¿está contenido este contenido».** **Contar llaves responde «cuántas llaves hay», no
«¿está equilibrado este fichero?», porque hay llaves dentro de regex.**

**Y la segunda, que es la que más me costó aceptar:** **un test que lee el componente prueba que el
componente lo acepta, no que algo lo mande.** **La prop `watched` existía, el test la veía, y nadie
la llenaba.**

**El test que sí sirve recorre la cadena:** **el lector lee el campo, la decisión se niega a sondear,
la página lo pasa.** **Tres eslabones, y muerde por los dos extremos.**

**Y la tercera, que es de hoy y no de ayer:** **un despliegue que lleva una función apagada es peor
que no llevarla.** **Ricardo habría escrito en el HP, no habría visto nada, y habríamos buscado en el
peer, en el túnel y en el `level`** — **los tres sitios correctos, con el defecto en un eslabón que
nadie miraba.**

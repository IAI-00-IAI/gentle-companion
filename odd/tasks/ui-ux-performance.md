# UI/UX y performance — planificación contra lo implementado

Valoración de `01-Mejoras_de_UI-UX_y_DevEx.txt`, `02-Plan_de_Performance.txt` y
`Directrices_de_Diseño_Gentle-Companion.txt` (`/media/home1/Trabajo/IAI/companion-helpers/`)
contra el árbol en `d757fc5` (`v0.9.3`).

**Documento de planificación, no de ejecución.** Las tareas miden y deciden; la implementación
entra cuando haya resultados reales. Los tres documentos son del 7 dic 2026, anteriores al ciclo
federado.

## Specs

- **S1** — Mide antes de decidir. La primera fase es de medición (nodos DOM y frame time con 300
  entradas, si el daemon comprime los assets, peso y desglose del bundle, contraste pendiente y
  las seis de `axe`). Sin esas cifras no se decide ninguna optimización.
- **S2** — Cada afirmación de esta valoración lleva `path:line` del árbol actual, o el patrón de
  búsqueda con el que se concluyó «ausente». Un cero con patrón estrecho se lee igual que una
  ausencia; el patrón va escrito.
- **S3** — Nada de este documento ordena implementación: las tareas miden, deciden o escriben el
  arnés. Una tarea de implementación necesita el resultado de su medición delante.
- **S4** — Las decisiones de producto quedan abiertas y son de Ricardo: inspector derecho (hoy
  pestañas), densidad compact/comfortable, `?surface=gpui` y quién dibuja el chrome, aliasar o
  renombrar los tokens, virtualizar.
- **S5** — Lo que ya existe no se reescribe para cumplir la letra: el sistema de 97 tokens de
  `ui/src/app.css` se satisface con alias `--gc-*`, no renombrando 97 declaraciones y sus usos.
- **S6** — Toda medición usa un arnés reutilizable (script en `verify/` o uno existente) y deja el
  número reproducible; un número de chat no cuenta.
- **S7** — Cualquier cambio que toque el render del feed preserva los tres contratos que costaron
  tres commits y tres mutaciones: paginación `before_offset`, scroll anclado al anteponer, teclas
  AvPag/RePag.
- **S8** — Los documentos van por detrás en un área: el indicador de conexión y la federación ya
  existen (ciclo 13–15 dic). No se planifica lo que ya está.
- **S9** — Queda fuera de este plan lo que ya tiene trabajo abierto: contraste 1.73:1 y las seis
  de `axe` (`odd/tasks/accessibility.md`). Se enlaza, no se duplica.
- **S10** — El orden es por valor/esfuerzo con el porqué escrito; lo que se descarta se justifica.
- **S11** — Densidad proporcional en todos los modos de renderizado: un factor `--dens` sobre los
  espaciados de la consola (`padding`, `margin`, `gap` en px en `ui/src/**`), aplicado con
  `calc(Npx * var(--dens))`; compacto por defecto (`0.82`) y conmutable a cómodo (`1`).
- **S12** — Fuera del factor: `min-width` y las áreas táctiles de 44px (`@media (pointer: coarse)`),
  `%`, `auto`, `0`, `border-radius`, `height`, `width`, `font-size` de texto general y cualquier valor
  dentro de `calc()`/`var()`/`clamp()`. **Enmienda (16 dic, Ricardo: «¿no le cambias los tamaños a
  los botones…?»):** los controles SÍ entran: `min-height` de `.btn`/`.btn-sm`/`.btn-bento`/`.chip`/
  `.segmented button`/`.input`/`.textarea` con `--dens`, y su `font-size` con un segundo factor más
  suave `--dens-fs: 0.92` (0.82 dejaría 0.9rem en 11px); `.btn-icon` es cuadrado con la misma escala.
- **S13** — El ajuste se persiste en `localStorage` (`pi-companion-density`) y el script de primer
  pintado de `ui/src/app.html` lo aplica antes de pintar, igual que el tema; el control vive en
  Ajustes, con claves i18n en `en` y `es`.
- **S14** — `npm run check` y `npm run test:extension` en verde; `verify/feed-keys.sh` sigue pasando.

## Valoración

### Ya implementado (no rehacer)

| Punto | Evidencia |
|---|---|
| Shell con sidebar colapsable, topbar, content y tabbar móvil | `ui/src/routes/+layout.svelte:249,251,324,338,383` |
| Proxy Vite HTTP+WS al daemon, `npm run ui:dev` | `ui/vite.config.ts` (`/api`, `/ws` con `ws: true`) |
| Zero-FOUC: tema aplicado antes del primer pintado | `ui/src/app.html:13-25` |
| `prefers-reduced-motion` | `ui/src/app.css:974` y 4+ hojas |
| `dvh`, `safe-area-inset`, objetivos 44px | 27 / 12 / 66 coincidencias en `ui/src` |
| 97 tokens CSS propios | `ui/src/app.css` (`--bg`, `--accent`, …) |
| Toasts | `ui/src/lib/toast.svelte.ts` |
| Composer: autosize, `/` con navegación, Ctrl/Cmd+Enter, cola de un prompt | `sessions/[id]/+page.svelte:175,419,621,168-171,179,528` |
| Parada local y federada | `93a8e54`, `40f6733` |
| Feed paginado + cap de 300 con fusión por id | `ui/src/lib/activity.ts:28`, `companion.svelte.ts:422,492` |
| «Ir al final» | `ui/src/lib/FederatedFeed.svelte:91,640` |
| Lazy loading de `highlight.js`, `mermaid`, `DotField` | `ui/src/lib/markdown.ts:38,43`, `+page.svelte:99` |
| `Cache-Control: immutable` en `/_app/immutable/` | `server/src/assets.rs:35,90` |
| Service worker versionado (v8) | `ui/static/service-worker.js` |
| CI: `check`, `test:extension`, `ui:build`, `cargo test` | `.github/workflows/ci.yml:19-50` |
| A11y: A1–A9 y `axe-core` en `node --test` | `odd/tasks/accessibility.md` |
| Sesiones federadas, semáforo y canal WS | ciclo 13–15 dic — va por delante de los documentos |

### Ausente o parcial (verificado con patrón)

| Punto | Patrón | Resultado |
|---|---|---|
| Container queries | `@container\|container-type\|container-name` | **0** en `ui/src`, `ui/static`; hay 55 `@media` |
| `?surface=gpui` | `surface=gpui\|gpui` | **0** |
| `--gc-*` | `--gc-[a-z-]+` | **0** (los tokens se llaman distinto) |
| Densidad compact/comfortable | `compact\|comfortable` | 14 coincidencias ajenas; no hay modo |
| `VITE_MOCK` / fixtures | `VITE_MOCK\|fixture` | **0** en `ui/src` y `ui/vite.config.ts` |
| Virtualización | `VirtualList\|virtuali\|IntersectionObserver\|windowin` | 1 (el observer de animación de `DotField`) |
| Agrupación de pasos | `grouped\|collapse\|accordion\|<details` | sólo `<details>` por entrada (`sessions/[id]/+page.svelte:861,907`); no agrupa llamadas consecutivas |
| Batching por frame del streaming | `requestAnimationFrame` | 7, todas en pairing y `DotField` |
| Throttle de progreso | `throttle\|debounce\|coalesc` | 5, ninguna es un throttle de eventos de progreso |
| Brotli precomprimido | `precompress: false` en `ui/vite.config.ts`; gzip sólo para el binario Go (`server/src/assets.rs:179`) | **parcial / a medir** |
| Peso de bundle en CI | `size\|bundle\|stat` en `ci.yml` | **0** |
| Hex/rgb sueltos | `#[0-9a-f]{3,8}\|rgba?\|hsla?` | 93 en `app.css`, 39 en `catalogue.css`, ~39 en `.svelte` (settings 20, TerminalPopup 7, home 4, devices 2, invite 2, resto 4) |

**No verificado** (no se afirma): valores de `--font`/`--mono`, uso de `backdrop-filter`, limpieza
real de listeners (42 hits de `onDestroy|clearInterval` no dice si faltan).

### Medidas (Fase 0, arrancada)

| Medida | Valor | Cómo |
|---|---|---|
| Bundle | **7,7 MB en 143 ficheros** (`du`: 8,1M) | `find server/web-dist -type f -printf '%s'` |
| Chunk más grande | **1,4 MB** (`D9NmoVyP.js`, 428 KB gz) — es **mermaid**, ya separado por import dinámico | `grep mermaid` en el chunk |
| Imágenes | **1,27 MB** `gentle-logo` + **1,15 MB** `gentle-logo-hero` (2,4 MB en dos PNG) | `find -printf` |
| Compresión de assets | **no comprime**: `Accept-Encoding: gzip, br` sobre un chunk servido → sin `Content-Encoding`, `content-length` 1398 igual con o sin gzip | `curl -D -` contra `127.0.0.1:43721` |
| `Cache-Control: immutable` | **confirmado en vivo** en `/_app/immutable/` | `curl -D -` |
| gzip en el servidor | sólo el runtime Go embebido (`server/src/assets.rs:179`); `precompress: false` en `ui/vite.config.ts` | lectura |
| Daemon local sirve otro build | los chunks del `web-dist` no existen en el daemon que responde (`BaNbYf_w.js` vs `BQadxuIn.js`) | `curl /` → chunk names |
| Feed a 300 entradas | **300 entradas, 2.107 nodos en el feed, 7,0 nodos/entrada**, 2.786 nodos en toda la página | `verify/feed-cost.sh 300` |
| Frame time del feed | **0 frames perdidos** (>25 ms) en reposo y desplazando; avg 16,3 / 16,6 ms, p95 16,7 ms | `verify/feed-cost.mjs` |

El arnés `verify/feed-cost.sh [n]` (fixture `verify/fixture-server.mjs`) reproduce la medida. Faltan las
entradas pesadas (salidas de herramienta con código resaltado) — el fixture actual son mensajes de
texto plano.

## Tasks (planificación)

- T1 — S1,S6 — **Fase 0 de medición**: nodos DOM y frame time con 300 entradas; si el daemon
  comprime los assets; peso y desglose de `server/web-dist`; contraste 1.73:1 y las seis de `axe`.
  Hechos: bundle y compresión (ver «Medidas»). [en curso]
- T2 — S1,S6 — Arnés de medición: **`verify/feed-cost.mjs` + `feed-cost.sh`** (nodos DOM,
  nodos/entrada, frame time en reposo y desplazando, con el fixture server). [hecho]
- T3 — S4 — Inspector derecho (hoy pestañas activity/files/changes). **Descartado por ahora**
  (Ricardo: «puede esperar, no es un cambio que operativamente o visualmente sea significativo»). [descartado]
- T4 — S4 — `?surface=gpui` y quién dibuja el chrome (acuerdo con gentle-shell-gpui). **Abierta:**
  Ricardo propone dos superficies (una sola y otra en gpui) o una vía de integración; decide
  después de ver opciones. [pendiente de decisión]
- T5 — S4,S11–S14 — Densidad proporcional en todos los modos de renderizado, rama `feat/density-compact`.
  **Decidido: sí.** Ricardo: «se desaprovecha mucho el espacio, especialmente en vista mobile, por
  lo que hay que optimizarla» y «no solo para mobile, para todos los modos de renderizado
  (proporcional)». [en curso]
- T6 — S4 — **Alias `--gc-*`** decidido (Ricardo: «como dices un alias sería suficiente, útil si va
  integrado en gpui»); limpiar los ~39 hex de componentes más adelante. [decidido, sin ejecutar]
- T7 — S1,S7 — Medir el coste de virtualizar. **Hecho para el feed de texto**: 7,0 nodos/entrada
  y 0 frames perdidos a 300 entradas — no hay nada que virtualizar en esa forma. **Falta** medir
  con entradas pesadas (código resaltado, tablas) antes de cerrar. [en curso]
- T8 — S1 — Medir si los eventos de progreso inundan (throttle) y si el streaming re-renderiza por
  paquete (batching rAF). [pendiente]
- T9 — S6 — Fase 3 DevEx: `VITE_MOCK` con fixtures, lint/formatter y presupuesto de bundle en CI.
  Espera a T2 para el número de bundle. [pendiente]
- T10 — S7 — Agrupación de pasos consecutivos: medir cuántos nodos ahorra antes de tocar el feed. [pendiente]
- T11 — S9 — Enlazar `accessibility.md` para contraste y axe; no duplicar. [pendiente]
- T12 — S3 — Implementaciones: bloqueadas hasta T1–T2 (y T3–T6 para lo que dependa de decisión). [pendiente]

## Log

- L1 (Ricardo, verbatim): «PINTO, puedes analizar los ficheros: 01-Mejoras_de_UI-UX_y_DevEx.txt
  02-Plan_de_Performance.txt Directrices_de_Diseño_Gentle-Companion.txt que están en
  /media/home1/Trabajo/IAI/companion-helpers/ y hacer una valoración respecto a lo que companion
  tiene ya implementado (solo análisis y plan)»
- L2 (Ricardo, verbatim): «:ACK: Si, escribelo como documento de tareas, pero como tareas de
  planificación, no de ejecución, ya cuando tengamos resultados reales decidimos. Una vez lo tengas
  arrancalo.»
- L3 — Base: `d757fc5` (`v0.9.3`) en el worktree `gentle-companion-peers`, árbol limpio salvo
  `design/federated-sessions/` untracked. Los tres documentos son del 7 dic 2026.
- L4 — Ausentes concluidos con el patrón escrito en la tabla (S2). Un cero con patrón estrecho se
  lee igual que una ausencia.
- L5 — `ui/vite.config.ts`: `precompress: false`, proxy `/api` y `/ws` con `ws: true`, adapter
  `@sveltejs/adapter-static` sirviendo a `server/web-dist`. `server/src/assets.rs:90` ya pone
  `public, max-age=31536000, immutable` a `/_app/immutable/`.
- L6 — Fase 0 arrancada con medidas directas: bundle 7,7 MB / 143 ficheros; mermaid 1,4 MB como
  chunk ya lazy; dos PNG de logo que suman 2,4 MB; assets servidos sin compresión (medido en vivo
  contra el daemon de 127.0.0.1:43721, `content-length` 1398 con y sin `Accept-Encoding`), mientras
  que el runtime Go sí va gzipeado (`server/src/assets.rs:179`); `immutable` confirmado en vivo. El
  arnés de nodos/frame time queda para T2.
- L7 — El daemon local sirve un build anterior al `web-dist` del árbol (los chunks de este no
  existen ahí). Es coherente con «los nodos sirven 0.9.1»; no se tomó como medida de versión.
- L8 (Ricardo, verbatim): «el inspector creo que puede esperar, no es un cambio que operativamente
  o visualmente sea significativo» · «densidad, si, tal y como está ahora se desaprovecha mucho el
  espacio, especialmente en vista "mobile", por lo que hay que optimizarla» · «gpui, la idea es
  que companion tambien pueda integrarse con gentle-shell-gpui por lo cuál o inplementamos una via
  para que quede integrado o planteamos una versión específica de companion para que vaya
  integrada con gpui. o quizás podemos plantear dos superficies, una si companion corre sola y
  otra si companion corre en gpui. ¿?» · «sistema de tokens, tampoco me parece significativo,
  como dces un alias sería suficiente, útil si va integrado en gpui para facilitar la
  interacción/reconfiguración» · «virtualización, no me queda claro como nos afecta, una buena
  parte ya lo trabajamos con la paginación, ¿en que otra operativa sería implementable?»
- L9 — Medido el feed con el arnés nuevo: 300 entradas → 2.107 nodos dentro del feed (7,0 por
  entrada), 2.786 nodos en la página, y 0 frames perdidos (>25 ms) tanto en reposo como
  desplazando, a 16,3/16,6 ms de media. Con el cap de 300 entradas, virtualizar no tiene objetivo
  en el feed de texto; queda saber cuánto pesa una entrada de herramienta con código resaltado.

- L10 — T5 implementado en `feat/density-compact` (commit `b821015`, rama publicada en `dev` y
  `forgejo`; `main` sin tocar): 945 declaraciones de espaciado en 43 ficheros pasan a
  `calc(Npx * var(--dens))`, `--dens` 0.82 por defecto y 1 en cómodo, control en Ajustes con
  `pi-companion-density` y script de primer pintado en `app.html`. Medido en navegador: padding
  12px → 9,84px y margin 8px → 6,56px en compacto a 375 y a 1280. Checks: `npm run check` 0/0,
  `test:extension` 816/816, `ui:build`, `verify/feed-keys.sh`. Queda la prueba en pantalla de
  Ricardo antes de mergear a `main`.

- L11 — Segunda vuelta de densidad (commit siguiente): Ricardo no veía diferencia porque el primer
  pase sólo movía `padding`/`margin`/`gap`. Ahora los controles también encogen: `--dens-fs` 0.92,
  `.btn` min-height 36→29,5px y font-size 13,5→12,42px en compacto (cómodo idéntico al de antes),
  `.btn-sm` 24,6px/11,3px, `.chip` 23,0px/11,0px, `.btn-icon` 36→29,5px cuadrado. El bloque
  `@media (pointer: coarse)` sigue en 44/38px (objetivo táctil no es densidad). Checks: check 0/0,
  test:extension 816/816, ui:build; medido en CDP a 375x812 con 300 entradas renderizadas.

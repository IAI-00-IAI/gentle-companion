# Federación en la consola — peers y su estado

Pantalla nueva de la consola que responde una pregunta: ¿puedo hablar con este peer, y si no, qué hago?
Diseño aprobado: `design/federation-peers/04-escalera-con-resumen.html`. Rama `feat/federation-peers-ui` desde `0f8e841`.

## Specs

- **S1** — La pantalla responde «¿puedo hablar con este peer, y si no, qué hago?». No es un panel de administración: no muestra configuración de federación ni claves.
- **S2** — Cinco grupos en el resumen, con cifra, clicables y que filtran: `todos` (los seis estados), `con acción` (`blocked` + `unpaired` + `identity-mismatch`), `listos` (`ready`), `sin respuesta` (`offline`), `sin medir` (`unknown`). **Un grupo en cero se muestra con su cifra, nunca se oculta** («un `0` dice que se comprobó y no hay; un filtro ausente dice que el concepto no existe»).
- **S3** — Bajo la cifra de `con acción` va el desglose que pide ORQ: `blocked`/`unpaired` son «esperan a su dueño» y `identity-mismatch` «necesita que investigues». El filtro agrupa, no colapsa.
- **S4** — Filtrar y que no quede nada tiene su propio estado: nombra el filtro activo, deja los otros contadores a la vista como prueba de que cargó, declara la frescura y ofrece la salida («Ver todos los peers»).
- **S5** — Sin semáforo de color: el estado se comunica con palabra + código mono + forma del icono. El color sólo distingue nivel `write` de `read`.
- **S6** — `identity-mismatch` muestra **las dos huellas completas** (`fingerprint` y `seen_fingerprint`) en mono, la que respondió marcada, sin truncar.
- **S7** — Ningún `ready` sin su nivel (`read` | `write`); cuando no se midió, el nivel es `—`, no un valor inventado.
- **S8** — `hint` y `reason` del backend se muestran **verbatim, en inglés, sin traducir ni parafrasear**. Son dato técnico, no etiqueta: traducirlos los separa de su origen y divergen.
- **S9** — No se inventa un séptimo estado: un `state` desconocido renderiza su `code` crudo y dice que esta UI no lo conoce.
- **S10** — `state: null` significa **nunca medido** y se muestra como tal, con el `reason` del backend verbatim cuando venga.
- **S11** — Las etiquetas de la pantalla pasan por `t()` con claves `federation.*` en los dos catálogos (`en` y `es`). Lo que NO pasa por `t()` es S8.
- **S12** — Datos: `GET /api/federation/peers` devuelve el registro con el último estado conocido **sin medir** (no sale a la red), y `POST /api/federation/peers/{fp}/measure` mide un peer y guarda el resultado. Backend de ORQ.
- **S13** — La frescura sale de `measured_at` del backend. Sin ese dato no se escribe «medido hace 4 min»: el artboard lo usa y por eso el backend tiene que darlo.
- **S14** — La entrada de navegación lleva `admin: true`, como `devices`, y la pantalla no se sirve en el router remoto: un teléfono emparejado no enumera la federación.
- **S15** — Estilos y tokens del proyecto (`ui/src/app.css` + clases globales), no del HTML del artboard.

## Tasks

- T1 — S11,S14 — Entrada de nav + ruta `ui/src/routes/federation/+page.svelte` + claves i18n en `en` y `es`. [commit 1]
- T2 — S2,S3,S5,S13 — Resumen de cinco cifras con desglose de `con acción`, alimentado por `GET /api/federation/peers`. [commit 2]
- T3 — S6,S7,S8,S9,S10 — Tarjetas de `con acción`: palabra + código, huellas completas, `hint`/`reason` verbatim, nivel o `—`. [commit 2]
- T4 — S4 — Estado del filtro vacío con contadores a la vista y salida. [commit 2]
- T5 — S2,S3 — Lógica de agrupación como función pura en `ui/src/lib/`, con tests de `node --test` primero (RED), cubriendo: el grupo en cero, `state: null` como sin medir, y un estado desconocido. [commit con T2]
- T6 — S12 — Acción «Medir ahora» contra `POST …/{fp}/measure`, con el refresco posterior del registro. [commit 3]
- T7 — Escalera de cuatro pasos (ruta · túnel · te conoce · identidad) por peer. **Segunda entrega**, después de que T1-T6 se puedan mirar. [pendiente]

## Log

- L1 (ORQ, verbatim): «Ricardo me dijo que espere a que acabes» … «me decanto por 2 pero añadir un menú resumen como en 3 (todos, con acción, listos, sin medir,...)». El menú **no es una barra de búsqueda: es un resumen con CIFRAS que a la vez filtra**. Grupos cerrados por ORQ: todos · con acción · listos · sin respuesta (`offline`) · sin medir (`unknown`); el quinto no lo nombró Ricardo y sin él `offline` caería en «sin medir», que es falso: se midió y no contestó.
- L2 — Puerta: `GET /federation/peers` exige firma Ed25519 y vive en su propio listener (`main.rs:955-960`, `federation_addr()` `main.rs:105`); la consola no tiene clave ni código de firma (`grep -i federation ui/` → 0). **No hay camino local.** Decisión con ORQ: **opción A**, ruta local en `local_router` dentro del `guarded` con `require_console_origin`.
- L3 — División en dos rutas adoptada por ORQ: `GET /api/federation/peers` (caché, sin medir) + `POST /api/federation/peers/{fp}/measure`. Motivo: el handler actual mide mientras lista (`measure_peer`, `main.rs:894`), y con un peer `offline` el `FEDERATION_PROBE_TIMEOUT` de 3 s convierte un refresco en una espera.
- L4 — **El backend lo escribe ORQ**, no yo: caché `measurements: Arc<Mutex<HashMap<String, Measurement>>>` en `AppState` con `state`, `version`, `seen`, `measured_at`. Yo no toco `server/`. Arranco cuando llegue el contrato exacto.
- L5 — i18n: etiquetas por `t()` en los dos catálogos; `hint`/`reason` verbatim en inglés. «No es una contradicción: es la diferencia entre lo que la UI dice y lo que el backend informa».
- L6 — Preparación (2026-12-04): no se cambia de rama en el worktree de ORQ mientras trabaja ahí → worktree propio `/media/home1/Trabajo/IAI/gentle-companion-peers`, rama `feat/federation-peers-ui` desde `0f8e841`, `node_modules` enlazado.

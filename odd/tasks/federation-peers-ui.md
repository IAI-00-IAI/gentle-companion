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

- **S16** — El panel de ajustes de federación vive en la propia pestaña de Federación: un botón en la cabecera abre el panel. No va en Ajustes generales, porque el remedio de `blocked`/`unpaired` es «que te agreguen» y para eso la identidad propia tiene que estar a mano.
- **S17** — Lectura: huella propia **y clave pública** (la huella es lo que el otro nodo usa para reconocerte; la clave es lo que copia a su registro: mostrar sólo una obliga a pedir la otra por otro canal), dirección de la superficie, si está escuchando y `restartRequired`, con la acción «copiar pedido para ellos».
- **S18** — Encender/apagar la federación. Apagar significa **dejar de escuchar**, no «escuchar y negarse»: una superficie que responde para rechazar le dice al peer «estoy acá y te rechazo», que es una mentira sobre la intención. **En v1 el listener no se desbindea en caliente** (`axum::serve` corre hasta el shutdown): el interruptor muestra **«requiere reinicio»** y `identity` devuelve `restartRequired` cuando el ajuste y la realidad discrepan. Un switch que finge enseña al operador que apagar no cambia nada, y entonces no lo usará cuando importe.
- **S19** — Nivel por defecto (`read` | `write`) para peers nuevos. Aplica sólo a los que se registren después; nunca reescribe el nivel de uno existente: un valor por defecto que reescribe filas es un cambio de permisos silencioso. Validación estricta: `"admin"`, `""` y `"wRite"` son 400 nombrando los dos valores aceptados.
- **S21** — **Un campo ausente no es `false`, y una clave ausente no es un `null`.** Un `null` dice «esto no existe»; una ausencia dice «no sé de qué hablas» y el cliente rellena con lo que le convenga. Por eso `fingerprint` y `publicKey` van **presentes y a `null`** cuando el daemon no tiene identidad, con `reason` explicando por qué. Y el test del backend afirma la **presencia** de la clave (`Value::get(...).is_some()`), no sólo su valor: un `false` y una clave ausente son indistinguibles para un cliente que hace coercion. Si `federationEnabled` o `federationDefaultLevel` no vienen en la respuesta de settings, el panel muestra un error de lectura en vez de un interruptor apagado: `undefined` es «no lo sé», y pintarlo como apagado enseñaría un ajuste que nadie eligió.
- **S20** — Fuera de alcance: rotar la identidad (rompe todos los emparejamientos y no va al lado de un interruptor) y el alta/baja de peers (es CRUD, va en su propia entrega).

## Tasks

- T1 — S11,S14 — Entrada de nav + ruta `ui/src/routes/federation/+page.svelte` + claves i18n en `en` y `es`. [commit 1]
- T2 — S2,S3,S5,S13 — Resumen de cinco cifras con desglose de `con acción`, alimentado por `GET /api/federation/peers`. [commit 2]
- T3 — S6,S7,S8,S9,S10 — Tarjetas de `con acción`: palabra + código, huellas completas, `hint`/`reason` verbatim, nivel o `—`. [commit 2]
- T4 — S4 — Estado del filtro vacío con contadores a la vista y salida. [commit 2]
- T5 — S2,S3 — Lógica de agrupación como función pura en `ui/src/lib/`, con tests de `node --test` primero (RED), cubriendo: el grupo en cero, `state: null` como sin medir, y un estado desconocido. [commit con T2]
- T6 — S12 — Acción «Medir ahora» contra `POST …/{fp}/measure`, con el refresco posterior del registro. [commit 3]
- T7 — Escalera de cuatro pasos (ruta · túnel · te conoce · identidad) por peer. **Segunda entrega**, después de que T1-T6 se puedan mirar. [pendiente]

- T8 — S17 — Ruta local `GET /api/federation/identity` (fingerprint, address, listening) dentro del `guarded`. **Backend, de ORQ.**
- T9 — S18,S19 — Campos `federationEnabled` y `federationDefaultLevel` en `Settings` (Rust snake_case en `config.rs`, camelCase en el JSON), con el arranque/parada del listener y el nivel aplicado sólo a peers nuevos. **Backend, de ORQ.**
- T10 — S16,S17,S18,S19 — Botón en la cabecera + panel con identidad, superficie, interruptor y nivel por defecto, sobre T8/T9. [commit aparte]

## Log

- L1 (ORQ, verbatim): «Ricardo me dijo que espere a que acabes» … «me decanto por 2 pero añadir un menú resumen como en 3 (todos, con acción, listos, sin medir,...)». El menú **no es una barra de búsqueda: es un resumen con CIFRAS que a la vez filtra**. Grupos cerrados por ORQ: todos · con acción · listos · sin respuesta (`offline`) · sin medir (`unknown`); el quinto no lo nombró Ricardo y sin él `offline` caería en «sin medir», que es falso: se midió y no contestó.
- L2 — Puerta: `GET /federation/peers` exige firma Ed25519 y vive en su propio listener (`main.rs:955-960`, `federation_addr()` `main.rs:105`); la consola no tiene clave ni código de firma (`grep -i federation ui/` → 0). **No hay camino local.** Decisión con ORQ: **opción A**, ruta local en `local_router` dentro del `guarded` con `require_console_origin`.
- L3 — División en dos rutas adoptada por ORQ: `GET /api/federation/peers` (caché, sin medir) + `POST /api/federation/peers/{fp}/measure`. Motivo: el handler actual mide mientras lista (`measure_peer`, `main.rs:894`), y con un peer `offline` el `FEDERATION_PROBE_TIMEOUT` de 3 s convierte un refresco en una espera.
- L4 — **El backend lo escribe ORQ**, no yo: caché `measurements: Arc<Mutex<HashMap<String, Measurement>>>` en `AppState` con `state`, `version`, `seen`, `measured_at`. Yo no toco `server/`. Arranco cuando llegue el contrato exacto.
- L5 — i18n: etiquetas por `t()` en los dos catálogos; `hint`/`reason` verbatim en inglés. «No es una contradicción: es la diferencia entre lo que la UI dice y lo que el backend informa».
- L6 — Preparación (2026-12-04): no se cambia de rama en el worktree de ORQ mientras trabaja ahí → worktree propio `/media/home1/Trabajo/IAI/gentle-companion-peers`, rama `feat/federation-peers-ui` desde `0f8e841`, `node_modules` enlazado.
- L7 (Ricardo, verbatim): «hay que implementar los ajustes para la federación, yo los incluiría como botón y nuevo panel en la propia pestaña de federación en vez de en la de ajustes general)». Para la v1 del panel eligió: **identidad y superficie (lectura)**, **encender/apagar federación** y **nivel por defecto de peers**. Fuera de la v1: **alta/baja de peers** (es CRUD, no ajuste) y **rotar identidad** (rompe todos los emparejamientos existentes; si se hace, va con confirmación explícita y en su propio flujo).
- L8 (ORQ, verbatim): «**Apagar = dejar de escuchar. Y no se puede en caliente.**» … «`federation_enabled: false` NO apaga el listener, y `GET /api/federation/identity` devuelve `restart_required: true` cuando el ajuste y el estado real discrepan.» Contrato cerrado: `{ fingerprint|null, public_key|null, address, listening, restart_required, reason }`; `Settings += federation_enabled` (default true) y `federation_default_level` (default `read`). El nivel por defecto **sólo aplica a peers nuevos**, con un test que lo prueba sobre el `meta.json` del peer. Y los ceros sin atenuar: «el artboard se equivocaba ahí; la implementación no».
- L9 (ORQ, verbatim): «**`Settings` no vive en `settings.rs`, vive en `config.rs`**» — struct `:23`, `Default` `:70`, `validate` `:76`. **Y es `serde(rename_all = "camelCase")`**: al cliente llegan `federationEnabled`, `federationDefaultLevel`, `publicKey` y `restartRequired`. **Si el panel los pide en snake_case recibe `undefined` y el interruptor arranca apagado sin decir nada** — el fallo más caro de esta entrega, porque parece «no configurado» en vez de «campo mal escrito». Contrato final del panel: `{ fingerprint|null, publicKey|null, address, listening, restartRequired, reason }`, `federationEnabled` (bool, default `true`), `federationDefaultLevel` (`"read"|"write"`, default `"read"`, 400 case-sensitive en `"admin"`, `""` y `"wRite"`). Test que protege la puerta de atrás: registrar un peer con `write`, poner el default en `read`, y que su `meta.json` siga en `write`.
- L10 (ORQ, verbatim): «**Un campo que falta y se pinta como `false` no solo miente: miente en la dirección que el usuario no va a revisar.** Nadie audita un interruptor apagado. Se audita el que está encendido y falla.» Amplió S21 al endpoint de identidad: `fingerprint` y `publicKey` van presentes y a `null`, nunca ausentes. Y sobre T6: «el mensaje del backend sabe qué falló; la UI que lo parafrasea sabe lo que creyó entender».

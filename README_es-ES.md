<p>
  <img src="docs/federation.webp" alt="Federación de Gentle Companion: dos daemons emparejados, cada uno con sus sesiones e intercambiando una compartida" width="1024">
</p>

# Gentle Companion

Control remoto ligero, centrado en lo local, para sesiones de Gentle Shell.

[Leer en inglés](README.md)

Gentle Companion no es deliberadamente otro runtime de agente. Gentle Shell es dueño de la ejecución y del estado de la conversación. Un único daemon escrito en Rust se encarga de detectar sesiones, la asociación de dispositivos, el intercambio de archivos temporales, la difusión a navegadores (fan-out) y la interfaz web integrada.

La interfaz es una aplicación SvelteKit estática. No hay runtime de Node en producción ni shell de Tauri. Rust incorpora el frontend generado en el binario del daemon.

![Visión general de Gentle Companion, tema oscuro](docs/dashboard.png)

<p>
  <img src="docs/session-light.webp" alt="Detalle de sesión, tema claro" width="68%" />
  <img src="docs/mobile.webp" alt="Detalle de sesión en un teléfono" width="28%" />
</p>

Las capturas de pantalla usan sesiones de demostración, no datos de conversación privados, y se regeneran con `node tools/screenshots.mjs` (ver [Ejecución local desde el código fuente](#ejecución-local-desde-el-código-fuente)). Ver el [menú de sesión](docs/session-menu.webp), las [filas de sesiones de escritorio](docs/session-list-desktop.webp) y la [lista de sesiones móviles](docs/session-list.webp), además de las [vistas previas de adjuntos](docs/attachments.webp), los [cambios agrupados por archivo](docs/changes.webp) y la [recuperación de conexión](docs/connection-error.webp). Explora la nueva [lista de automatizaciones](docs/automations.webp), el [resumen](docs/automation-detail.webp), el [historial de ejecución](docs/automation-history.webp), el [editor de trabajos](docs/automation-editor.webp) y los [resultados enriquecidos](docs/automation-result.webp).

## Instalación

**Requisitos:** Node **22.19+** — el mismo mínimo que declara Gentle Shell 1.4.0 — y Rust estable sólo si
compilas desde el código; el paquete npm trae el binario del daemon, así que instalar no necesita toolchain.

**Dos paquetes, dos versiones, y ninguna es «la más nueva».** Companion va por la **0.9.25**. El canal entre
agentes es **Gentle Intercom, 0.20.6**, en npm como `gentle-intercom` y en [su propio
repositorio](https://github.com/IAI-00-IAI/gentle-intercom); su README lleva la línea de instalación y el
requisito para que las respuestas se correlacionen: **ambos extremos necesitan 0.20.3 o superior**. Son
releases separadas con vidas separadas: actualizar Companion no mueve el intercom, y el intercom no exige
una versión concreta de Companion más allá de lo que declare su propio README.

**Licencia:** [AGPL-3.0](LICENSE). Si sirves un Companion modificado por red, la AGPL te pide ofrecer ese
código modificado a quien lo usa. Ejecutarlo sin modificar, para ti o para tu equipo, no te pide nada.

    gentle-shell install npm:gentle-companion

**Los dos paquetes están en el registro de npm.** `npm:gentle-companion` resuelve a la **0.9.25**, y la
línea de abajo instala esa misma 0.9.25 desde el repositorio, que es donde está la etiqueta:

    gentle-shell install git:github.com/IAI-00-IAI/gentle-companion

Con Gentle Shell, instala el mismo paquete estándar:

    gentle-shell install npm:gentle-companion

Gentle Shell usa el comando de paquete nativo, por lo que se aplica la misma carga del manifiesto de `pi`, de la extensión y de las skills. Cuando se carga la extensión, comprueba el daemon local y lo inicia si es necesario, descargando la liberación (release) correspondiente verificada con sha256 en `~/.pi/agent/gentle-companion/bin/<version>/`. El inicio del daemon **no** comparte tu sesión.

Usa `/remote-control` en cualquier sesión para alternar el compartir; `/remote-control on` y `/remote-control off` son alternativas explícitas. No se requiere `/companion` como prerequisito. `/companion` y `/companion off` permanecen como alias de compatibilidad.

No es necesario ejecutar `gentle-companion-server` manualmente para una instalación normal de npm. El inicio manual del daemon es principalmente para desarrollo local, depuración o cuando se establece `GENTLE_COMPANION_AUTOSTART=0`.

### Ejecutar el daemon por tu cuenta

La extensión arranca el daemon al cargarse: sondea el puerto de administración y solo lanza un daemon cuando nada responde, registrando un servicio de usuario cuando la plataforma lo permite. Tres scripts cubren los casos en que querés manejarlo vos — funcionan en Linux, macOS y Windows, no tienen dependencias y viven en `tools/` (no se publican en el paquete npm):

| Script | Qué hace |
| --- | --- |
| `node tools/daemon.mjs start\|stop\|status\|restart` | Ciclo de vida manual. `status` sondea el puerto de administración e informa estado/versión/pid; `start` resuelve el binario, lo lanza en segundo plano y espera a que responda; `stop` envía SIGTERM y espera a que el puerto se cierre. Agregá `--json` para salida legible por máquina. |
| `node tools/daemon-service.mjs install\|uninstall\|status` | Registra, quita o informa el servicio de usuario: `systemd --user` en Linux, `launchd` en macOS, Task Scheduler en Windows. Refleja lo que registra la extensión, así ambos caminos se mantienen coherentes. `--binary <ruta>` permite indicar el binario. |
| `node tools/daemon-logs.mjs [--lines N] [--follow]` | Muestra el log del daemon: `journalctl --user -u gentle-companion.service` en Linux, `log show`/`log stream` en macOS, y el archivo de log cuando existe. Explica qué hacer cuando la plataforma no guarda log. |

Las mismas acciones están disponibles vía `npm run`:

    npm run daemon:start      npm run daemon:status     npm run daemon:logs
    npm run daemon:stop       npm run daemon:restart
    npm run daemon:service:install    npm run daemon:service:uninstall    npm run daemon:service:status

Orden de resolución del binario (en los tres scripts): `GENTLE_COMPANION_SERVER` → `server/target/release/` → `server/target/debug/` → la descarga cacheada en el home de Companion → `PATH`. Una instalación npm normal no tiene `server/target/`, así que usá el binario cacheado o definí `GENTLE_COMPANION_SERVER`.

El daemon se niega a arrancar dos veces (sale cuando el puerto de administración está tomado), así que un arranque manual con el servicio ya corriendo es inofensivo: informa que otro daemon tiene el puerto.

## Arquitectura

    local browser :43721
            |
            v
    +---------------------------+
    | gentle-companion-server       |
    | single Rust daemon        |
    |                           |
    | live session registry     |
    | pairing/device registry   |
    | per-session temp sandbox  |
    +-------------+-------------+
                  |
          localhost WebSocket
        +---------+---------+
        v                   v
    Gentle Shell session A        Gentle Shell session B
    extension           extension

    paired phone
         |
      HTTPS/WSS
         |
    tunnel / reverse proxy
         |
         v
    remote surface :43722
         |
         +---- same daemon

La superficie de administración local y la superficie de dispositivos asociados son escuchadores (listeners) separados. Si expones Gentle Companion a través de un túnel, apunta solo al puerto 43722. Nunca expongas el puerto 43721.

Para una referencia completa de arquitectura — modelo de proceso, superficies HTTP,
autenticación, cada subsistema, los flujos principales y las guías de operación, con
diagramas y anclajes al código — mirá el [bundle de conocimiento](knowledge/index_es-ES.md).
También está en inglés ([en](knowledge/index.md)).

## Instala la aplicación web en tu teléfono

Abre la **URL de dispositivo HTTPS** del daemon y primero asocia el teléfono. En Android/Chromium, elige **Instalar aplicación** (o **Agregar a pantalla de inicio**) en el menú del navegador. En iPhone/iPad, abre Safari y elige **Compartir → Agregar a pantalla de inicio**; habilita **Abrir como aplicación web** si se ofrece. La instalación no otorga permisos adicionales de sesión.

Los workers de servicio requieren HTTPS; `http://localhost` está permitido para el desarrollo de escritorio, pero las direcciones HTTP normales de LAN no. Un banner de origen inseguro lo explica en la interfaz. Las peticiones de instalación varían según el navegador y pueden no aparecer dentro de navegadores de aplicación.

Después de una visita en línea, se cachéan el shell de la aplicación pública y los activos inmutables visitados. Esto no es un agente offline: enviar, actividad en vivo, asociación, subidas y cambios requieren la conexión del daemon. No se guardan credenciales, respuestas de API ni archivos de sesión en la caché del worker de servicio. Reabre en línea después de una actualización para cargar la nueva compilación.

## Cómo funciona el daemon

Para una instalación normal:

    gentle-shell install npm:gentle-companion

Inicia Gentle Shell normalmente; la disponibilidad del daemon es automática. Las sesiones permanecen privadas hasta que `/remote-control` habilita el compartir. Actualizar el paquete y recargar Gentle Shell actualiza el daemon a la liberación correspondiente; los procesos de Gentle Shell más antiguos no degradan un daemon más nuevo.

El ciclo de vida es:

1. El inicio de la extensión comprueba el daemon y repite la comprobación cada 30 segundos mientras Gentle Shell esté abierto, sin publicar esta sesión.
2. Un bloqueo de inicio propiedad del proceso serializa las sesiones concurrentes, incluidas las descargas largas. El daemon también rechaza los vínculos de puerto duplicados.
3. Resuelve/descarga y comprueba la versión del sustituto **antes** de detener el daemon existente. Las liberaciones faltantes o binarios inválidos dejan el daemon antiguo sin tocar; no hay una liberación más reciente como respaldo.
4. Al iniciar un daemon administrado, registra un servicio de fondo por usuario: macOS `launchd`, Linux `systemd --user` o Task Scheduler de Windows. Su supervisor reinicia el daemon tras los fallos y lee la configuración del binario actualizado después de las actualizaciones.
5. Si el registro del servicio no está disponible (por ejemplo, sin systemd de usuario en Linux o permisos insuficientes en Windows), emite una advertencia e inicia un daemon despegado (detached) en su lugar. La carga de la extensión y las comprobaciones periódicas siguen siendo el respaldo.
6. `/remote-control` solo alterna la sesión actual. Los cambios de sesión reinician el compartir; apagar el compartir nunca detiene el daemon.
7. Las actualizaciones cierran los sockets para que los navegadores y las sesiones de Gentle Shell con opt-in vuelvan a conectarse. Las ejecuciones activas de automatización se detienen durante el apagado del daemon; el feed en memoria y el registro de archivos temporales no sobreviven al reemplazo del daemon.

Los servicios se ejecutan con los privilegios de tu usuario, no con privilegios de administrador/root. El comportamiento de inicio/salida de sesión depende del SO: Linux puede requerir la permanencia del usuario (lingering) para la persistencia tras la salida, y la programación de Windows puede estar restringida por política. Un daemon manual de la misma versión existente se reutiliza sin toma de control; el registro del servicio ocurre cuando Companion necesita iniciar o actualizarlo. La instalación del paquete por sí sola no ejecuta un descargador: Gentle Shell debe cargar la extensión una vez.

El binario del daemon se resuelve en este orden:

| Orden | Origen |
|---|---|
| 1 | GENTLE_COMPANION_SERVER (sustitución explícita de ruta) |
| 2 | una compilación cargo dentro del checkout del paquete: la más reciente de server/target/release y server/target/debug |
| 3 | descarga en caché: <companion home>/bin/<version>/ |
| 4 | gentle-companion-server en PATH |
| 5 | descarga de la liberación de GitHub que coincide con la versión del paquete, verificada contra SHA256SUMS y luego en caché |

### Directorio de datos de Companion

Companion guarda su estado, ajustes, el registro de asociación y la caché del daemon bajo un directorio de Companion. El directorio se resuelve en este orden:

1. `GENTLE_COMPANION_HOME`, cuando está establecido (la sustitución completa, comportamiento sin cambios)
2. `<agent home>/gentle-companion`, donde `<agent home>` proviene de:
   - `GENTLE_PI_AGENT_HOME`, cuando está establecido (valor por defecto del iniciador de Gentle Shell)
   - `PI_CODING_AGENT_DIR`, cuando está establecido (directorio de agente de Gentle Shell)
   - `~/.pi/agent`, de otro modo

Por lo tanto, bajo Gentle Shell, Companion por defecto usa `<GENTLE_PI_AGENT_HOME>/gentle-companion`; sin lanzador resuelve a `<PI_CODING_AGENT_DIR>/gentle-companion` o `~/.pi/agent/gentle-companion`. `GENTLE_COMPANION_HOME` siempre gana.

El directorio de datos por defecto era `<agent home>/pi-companion`. En el primer arranque con el nombre nuevo se **mueve** a `<agent home>/gentle-companion` y el movimiento se anuncia en stderr — pero sólo si el directorio viejo parece el de esta extensión (`state.json` con settings y devices, o una de nuestras carpetas). Un directorio `pi-companion` que parezca de otro se deja intacto y se sigue usando, con un aviso: puede pertenecer a otra extensión.

**El LaunchAgent de macOS y la tarea programada de Windows se han renombrado** (`dev.gentle-companion.daemon`, `Gentle Companion`); al instalar se retira la etiqueta/tarea vieja, y `/companion uninstall` borra ambos nombres. **Ese código de instalador se escribió sin ventana de prueba en macOS ni Windows** — el feedback de usuarios de esos sistemas es bienvenido. El estado de asociación, los ajustes, la carpeta del servicio y la caché del binario del daemon siguen todos el mismo directorio.

**Instalar el servicio de fondo por usuario es una elección explícita**: con `GENTLE_COMPANION_SERVICE=1` la extensión escribe, lo anuncia antes y lo arranca: `<companion home>/service/supervisor.mjs`, `<companion home>/service/daemon.json` y la unidad de servicio por usuario — Linux `~/.config/systemd/user/gentle-companion.service`, macOS `~/Library/LaunchAgents/dev.gentle-companion.daemon.plist`, Windows la tarea programada `Gentle Companion`. Sin pedirlo (lo predeterminado), el daemon corre despegado, y ambos caminos dicen lo que van a hacer antes de hacerlo.

**Para quitarlo: `/companion uninstall`** (o `/companion uninstall --purge`, o `node tools/daemon-service.mjs uninstall`). Detiene el daemon, deshabilita y elimina la unidad, y borra el supervisor y `daemon.json`. **El directorio de datos de Companion — ajustes, emparejamientos, datos — se conserva** salvo que se pase `--purge`. La eliminación del paquete por sí sola no desinstala un servicio del SO.

Variables de entorno opcionales (ninguna es requerida):

| Variable | Efecto |
|---|---|
| GENTLE_COMPANION_SERVER | usar este binario del daemon |
| GENTLE_COMPANION_URL | URL WebSocket del daemon (por defecto ws://127.0.0.1:43721); el autostart solo ocurre para URLs de loopback |
| GENTLE_COMPANION_AUTOSTART=0 | deshabilitar inicios/actualizaciones automáticos y la supervisión del inicio (no desinstala un servicio previamente registrado) |
| GENTLE_COMPANION_SERVICE=1 | instalar y arrancar el servicio de fondo por usuario (opt-in explícito; por defecto el daemon corre despegado). Se quita con `/companion uninstall` |
| GENTLE_COMPANION_QUOTAS=1 | optar por las peticiones de límite de suscripción OAuth de Companion (**apagado salvo con 1**) |
| GENTLE_COMPANION_AUTOMATION_TOKEN | token de confirmación que la consola local debe enviar como `X-Companion-Automation-Token` para crear, cambiar o arrancar una automatización que ejecuta comandos; sin él configurado, esas automatizaciones se rechazan |
| GENTLE_COMPANION_PUBLIC_URL | lado del daemon: URL pública incorporada en los códigos QR de asociación |
| GENTLE_COMPANION_ALLOWED_ORIGINS | lado del daemon: orígenes de navegador adicionales, separados por comas, aceptados además de las direcciones de loopback y la URL pública |
| GENTLE_COMPANION_ADMIN_ADDR, GENTLE_COMPANION_DEVICE_ADDR | lado del daemon: direcciones de escucha de loopback (por defecto `127.0.0.1:43721` / `127.0.0.1:43722`), para ejecutar un segundo daemon junto al habitual, por ejemplo, para capturas de pantalla. La extensión sigue buscando 43721 a menos que `GENTLE_COMPANION_URL` apunte a otra parte |
| GENTLE_PI_AGENT_HOME | el directorio de datos de Companion se convierte en `<GENTLE_PI_AGENT_HOME>/gentle-companion`; Gentle Shell lo establece. Lo sobrescribe `GENTLE_COMPANION_HOME` |
| PI_CODING_AGENT_DIR | el directorio de datos de Companion se convierte en `<PI_CODING_AGENT_DIR>/gentle-companion`; directorio de agente de Gentle Shell. Lo sobrescriben `GENTLE_COMPANION_HOME`, `GENTLE_PI_AGENT_HOME` |
**Todas las variables se llamaban antes `PI_COMPANION_*`.** Gana el nombre `GENTLE_COMPANION_*`; el viejo se sigue leyendo con un aviso de una línea en stderr, así una unidad o un perfil sin actualizar sigue funcionando.

Administración local:

    http://127.0.0.1:43721

Superficie de dispositivos asociados:

    http://127.0.0.1:43722

El escuchador remoto sigue siendo solo de loopback. Usa un túnel HTTPS autenticado o un proxy inverso para el acceso fuera de la máquina.

Establece la URL de dispositivo asociado alcanzable externamente antes de iniciar el daemon:

    GENTLE_COMPANION_PUBLIC_URL=https://companion.example.com gentle-companion-server

La URL pública configurada se usa para construir las invitaciones de asociación y es el origen del navegador que la superficie de dispositivos asociados acepta (ver Límite de seguridad).

## Control remoto por sesión

Dentro de cualquier sesión de Gentle Shell:

    /companion          # enable for this session (and print the dashboard address)
    /companion off      # stop sharing this session
    /remote-control     # toggle sharing on/off

Un dispositivo asociado no puede acceder a sesiones que no hayan habilitado explícitamente el control remoto. Apagar `/remote-control` o ejecutar `/companion off` cierra el canal del daemon de esta sesión: desaparece de los dispositivos asociados y se convierte en **Finalizada** en el panel local. Gentle Shell continúa localmente; el historial local de Gentle Shell no se toca. El compartir no se reconecta por sí solo mientras esté deshabilitado. `/remote-control` puede habilitar el compartir directamente, incluso en una sesión nueva; `/companion` también puede reanudarla. Las subidas temporales siguen la limpieza habitual de sesiones desconectadas a continuación.


### Ciclo de vida de la sesión: reactivar, reanudar, terminar

Una sesión que deja de compartir aparece como `sharing_off` en vez de desaparecer. La consola local puede **reactivarla** con `POST /api/sessions/{id}/reactivate`: el daemon la reanuda como sesión RPC headless con `GENTLE_COMPANION_SHARE=1`, con guarda de pid y lockfile y acotada por `maxManagedSessions`. Las sesiones gestionadas se anuncian con `session.managed` en el snapshot y se reanudan solas tras reiniciar el daemon; `POST /api/sessions/{id}/terminate` termina una gestionada. Lo condiciona `allowHeadlessSessions` (apagado por defecto; la consola local siempre puede reactivar, un dispositivo asociado solo si está encendido), y `dialogTimeoutSeconds` (600; `0` lo desactiva) limita los diálogos en sesiones headless — un timeout se anuncia en el feed y un `ctx.ui.custom` por RPC avisa de que necesita TUI.

**Nuevas sesiones desde el cliente**: `POST /api/sessions {cwd, name?, model?, prompt?}` crea una si `cwd` cae dentro de la lista `sessionRoots` (vacía por defecto, lo que desactiva la creación; las entradas se canonicalizan), dentro de `maxManagedSessions` (por defecto 4). Un dispositivo asociado necesita además la capacidad `sessionsCreate` — casilla al asociar, interruptor en el panel de Dispositivos, `PATCH /api/devices/{id}` —, apagada por defecto para los ya asociados.

Las capacidades del dispositivo son en caliente: un dispositivo asociado lee su `sessionsCreate` y `allowHeadlessSessions` en `/api/context` con su Bearer en `boot()`, y cuando la capacidad cambia en el panel de Dispositivos el daemon le manda un `resync` dirigido — su UI relee el contexto y habilita o deshabilita **Reactivar / Terminar / Nueva sesión** sin recargar. Cuando un dispositivo no puede abrir o reanudar sesiones, el motivo se muestra como aviso a ancho completo debajo del encabezado de Sesiones (antes era un ítem flex en el hero que descuadraba el título en móvil).

**Acceso por dispositivo a cada sesión** (consola local): `GET/PUT /api/sessions/{id}/devices` con `mode: "all" | "selected"` y `deviceIds` (por defecto `all`; lista vacía = solo la consola local). Se aplica a las rutas HTTP de dispositivo, a los WebSockets y a los tokens del puente (un token denegado responde 404); revocar acceso emite `session.removed` y un dispositivo al que se concede se resincroniza.

**Traspaso a TUI** (solo consola local; un dispositivo asociado recibe 403): para una sesión gestionada, `POST /api/sessions/{id}/handoff` para el proceso RPC limpiamente, la saca de `managed_sessions` y de su lock, deja `managed: false` y responde `200 {sessionId, outcome: "handed_off", command: "gentle-shell --session <ruta>", cwd, name?}`. Rechazos: `409 not_managed`, `409 process_alive {pid}`, `404 not_found`, `404 no_session_file` (no mata el proceso), `502 terminate_failed`, `400 bad_request`. En la UI, el menú del detalle de sesión ofrece **Abrir en TUI** cuando es la consola local y `session.managed === true`; pide confirmación y muestra el comando y el cwd con botón de copiar. Al cerrar esa TUI la sesión queda `ended` y se puede reanudar de nuevo. (Solo Fase 3a: una TUI persistente tmux/PTY y correr fuera del cgroup no entran en esta release.)

## Preguntas desde Gentle Shell

La herramienta `companion_ask_user` de Gentle Shell hace una a cuatro preguntas a la vez. Cada pregunta puede ofrecer opciones con descripciones, permitir varias selecciones (`multiSelect`) y aceptar una respuesta libre de texto "Otra"; una pregunta sin opciones es de texto libre. El navegador las muestra en una hoja inferior (bottom sheet) al alcance del pulgar; "Después" la oculta hasta que toques la insignia de la pregunta en espera.

Los diálogos de otras extensiones (`ctx.ui.select`, `ctx.ui.confirm`, `ctx.ui.input`) se retransmiten a la misma hoja mientras el diálogo del terminal permanece abierto: el lado que responde primero gana y el otro se cierra. Las herramientas de pregunta que dibujan su propio selector `ctx.ui.custom` pueden usar un adaptador de hoja nativa: `jar_ask` de pi-jar está soportado, y una respuesta de Companion completa su selector de terminal. Los diálogos estándar funcionan para cualquier extensión, no solo para `jar_ask`. Las preguntas pendientes son parte de la captura de la sesión, por lo que un navegador que se conecte después aún las ve.

Los demás componentes `ctx.ui.custom` se reflejan en una ventana emergente de estilo terminal, incluidas las pantallas de comandos slash personalizados. Los colores ANSI y el resaltado de la selección se conservan dentro de un visor de estilo clay con desplazamiento vertical y horizontal. Los controles de tamaño de texto y los botones de desplazamiento de la vista hacen más fáciles de leer las pantallas largas o anchas; controles de navegación separados y teclas adicionales expandibles operan el componente original. La barra de entrada sigue disponible mientras el cuerpo de la ventana emergente se desplaza, y el texto no enviado se conserva si se cae la conexión. Enter envía según las combinaciones de teclas de la extensión; Close envía Escape para que el componente proporcione su propio resultado de cancelación. Los componentes que ignoran Escape pueden permanecer abiertos. La finalización local cierra la vista de Companion y los cuadros (frames) pendientes sobreviven a la reconexión del navegador. Detener el compartir detiene el espejo (mirroring) sin cerrar el componente local.

Las ventanas emergentes personalizadas usan el ancho renderizado del terminal local (desplazamiento horizontal en pantallas estrechas), no un terminal redimensionado de forma independiente. Las interacciones solo con el ratón, las imágenes del terminal y la entrada/salida directa del terminal no se reflejan. Las sesiones de automatización RPC no pueden reflejar componentes de terminal personalizados porque Gentle Shell no los crea en modo RPC. `ctx.ui.editor` sigue siendo solo de terminal.

## Salas (`/rooms`)

La página **Salas** está en la navegación (consola local y dispositivos asociados; no es solo de administración) y es la vista de Companion sobre las salas de intercom. El daemon mueve gentle-intercom con su CLI — `gentle-intercom room … --name <operador> --json` (contrato: `docs/rooms-cli-contract.md` en gentle-intercom) — y expone `/api/rooms*` en ambas superficies. Cuando falta el socket del broker de intercom el daemon lo arranca con `gentle-intercom ensure-broker` (`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`); un nodo sin sesiones Pi muestra una lista de salas vacía en vez de 503, y `intercom.available` es true siempre que la CLI se resuelve. Si no se encuentra la CLI, la página dice que no se encontró la CLI de gentle-intercom en este equipo. No hay 403 para salas: el acceso lo decide la ACL de cada sala por operador, y el daemon reenvía sus errores tal cual.

- **Lista de salas**: se pliega desde el título con insignia de no leídas; un panel único que llena la altura disponible — cabecera en una fila (Salas, sala, miembros, acciones), el registro desplazándose dentro con un **Saltar a lo más reciente** flotante, bordes redondeados abajo y el compositor fijo al pie.
- **Registro**: tarjetas por tipo de entrada — mensaje, propuesta, decisión — con tema, responde a, base, sustituye a (tachado), `vía #sala`, cargar entradas anteriores / saltar a lo reciente, y un aviso al registrar una decisión.
- **Compositor**: tipo (mensaje / propuesta / decisión), tema, responde a, sustituye a, base; **Nueva sala** (el primer join la crea con el operador como admin), **Salir de la sala** y **Participantes** — la lista de la ACL con niveles `read | comment | propose | decide | admin`. Solo un admin cambia un nivel o concede/revoca; el último admin está protegido (error `room_last_admin`). El compositor mantiene tipo, responde a, tema, sustituye a y base en la línea de Enviar, con el micrófono de voz y un botón de **adjuntar** (sólo salas locales). Los **adjuntos** son archivos o fragmentos de texto — máximo 5, `content` ≤ 64 KiB (65536 bytes UTF-8) cada uno y ≤ 200 KiB (204800 bytes) en total, nombre 1-200 caracteres, `language` opcional ≤ 64 caracteres, sha256 —, mostrados como chips antes de enviar y como tarjeta plegable en la entrada; el daemon valida los mismos topes y las salas federadas rechazan adjuntos (400, `attachments are not supported in federated rooms yet`), con errores tal cual.
- **Participantes (ACL)**: cada fila lleva un chip de estado resuelto — `conectado como …`, `offline`, `federado`, `enlace` o `desconocido` — y un chip de tipo (operador / sesión / federado / externo); `GET /api/rooms/{room}/acl` devuelve `resolved` por entrada. Conceder a un participante desconocido es un 200 con un `warning` no bloqueante que se muestra como aviso ámbar (verbatim); revoke y GET no llevan aviso. El selector **Participante conocido** ofrece los operadores configurados y las sesiones conocidas más `Otro…` para pegar un id, con ayudas de si lo escrito casa con un tipo conocido.
- **Identidades de participante**: una entrada de ACL acepta el UUID largo de la sesión, el nombre completo de la sesión o su alias (sin distinguir mayúsculas), un nombre de operador (por ejemplo `companion`) o `<id>@fed:<fp8>` para un participante federado. Un id corto de 8 hex no vale. `grant` no comprueba que el participante exista: una entrada mal escrita no da acceso a nadie hasta que ese nombre o id exista (revócala si fue un error) — no hay cajón comodín `human` — y renombrar una sesión invalida una entrada concedida por el nombre viejo.
- **Operador**: se configura en **Ajustes → Salas** — la lista de operadores `intercomOperators` (añadir/quitar; 1-64 de `[A-Za-z0-9._-]`, sin duplicados, nunca vacía) y el operador por defecto `intercomOperator` (un select sobre esa lista; por defecto `companion`) — más un selector de operador activo en la página de salas. Al guardar se emite `intercom.update`, así que el selector y la lista de participantes conocidos se refrescan. El operador es una **identidad, no una credencial**, y tiene que estar también en la ACL de la sala para leer o escribir en ella.
- **En vivo**: `rooms.update` llega por el WebSocket, con un poller de 8 s como respaldo.
- **Enlaces de sala** (solo salas locales): **Enlaces** en la cabecera de la sala abre un diálogo con los enlaces **Entrantes** (`from`, nivel `comment | propose | decide`, filtros opcionales `kinds` y `topics`, con **Enlazar** y **Quitar enlace**) y **Salientes** (las salas locales a las que esta sala reenvía, con **Quitar** que hace unlink en la sala destino). El broker exige **admin** para todas las operaciones de enlaces, listar incluido, y si no responde `E_ROOM_FORBIDDEN` (403). La API del daemon es `GET/PUT /api/rooms/{room}/links?operator=` con `{action: "link", from, level, kinds?, topics?}` o `{action: "unlink", from}`, y devuelve `{room, links}` más `outgoing` en salas locales (el daemon pide `room links --outgoing`, capacidad `room-links-outgoing-v1`); las entradas reenviadas por un enlace siguen saliendo con `vía #sala` (su `origin`).

Cada entrada va firmada: `operador · consola` cuando la escribe la consola, `operador · vía <nombre del dispositivo>` cuando la escribe un dispositivo asociado (`RoomEntry.via`; las peticiones de dispositivo pasan `--via-device` y el cuerpo no puede falsear `via`). Las salas federadas también se listan (ver **Salas federadas** abajo); los enlaces locales de sala conservan `origin`.

### Salas federadas

Las pasarelas configuradas aparecen en la lista de salas, agrupadas por pasarela, y sus salas llevan un chip **federada** (`GET /api/rooms?include=federated`). Una pasarela desconectada muestra su error tal cual sin ocultar las salas locales; las salas vistas por última vez a través de esa pasarela se recuerdan por operador y siguen listadas bajo el error con un chip **sin conexión** — incluso cuando `include=federated` responde `ok: false, rooms: []`. Abrir una sala federada guarda su `host` (chip en el título, enviado en cada llamada); una respuesta en caché se etiqueta **Copia sin conexión (caché)**. El compositor escribe hacia el `host` (201, autor `<operador>@fed:<fp8>`); la ACL y los enlaces de la sala federada los edita el operador federado, y los errores llegan tal cual. Una respuesta `queued` es un aviso 202 (**En cola para `<host>`…**) y no se inserta en el registro; **Cola** lista el buzón de salida y **Reenviar ahora** lo vacía (`{sent, kept, refused}`; lo que está sin conexión queda en `kept` y pasa a `sent` al volver la pasarela). Errores: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504.

**Frontera:** F1-F4 requieren una sesión Pi pasarela viva que sea admin de la sala en el host. El daemon de Companion no necesita Pi en su máquina: **F5** hace que el daemon del host actúe como pasarela (Ajustes → Salas → Gateway: `intercomGatewayMode` `auto|pi|daemon`, `intercomGatewayOperator`, `intercomGatewaySession`, `intercomGatewayPeers`, con la luz de estado `gatewayActive`/`gatewayError`/`gatewayAppliedBy`), aplicando sobres vía `gentle-intercom room gateway-apply`; un gateway Pi vivo sigue funcionando y en `auto` el daemon cede si hay un admin Pi conectado.

### Entrada por voz (salas)

Cuando el paquete opcional de voz está instalado, el compositor muestra un botón de **micrófono** — solo si `GET /api/voice/status` dice `installed: true` (el modelo Parakeet/sherpa-onnx que gentle-shell instala en `~/.gentle-shell/gentle-ai/voice`). La grabación ocurre en el navegador con WebAudio (hasta 60 s, Esc cancela); el audio PCM (16 kHz) se sube a `POST /api/voice/transcribe` y la transcripción se inserta en el borrador, sin enviarse. Errores: `voice_not_installed` 409, `voice_audio_empty` 400, `voice_invalid_audio` 400, `voice_too_long` 413, `voice_busy` 429, `voice_timeout` 504, `voice_transcription_failed` 502; el cliente se rinde a los 125 s. Un helper persistente mantiene el modelo cargado entre peticiones: la primera transcripción lo carga (unos 7 s), las siguientes tardan unos 2 s para 5 s de audio (antes, unos 19 s cada una). `voiceHelperIdleSeconds` (u64, por defecto `0` = desactivado, rango 0..86400) cierra el helper tras esos segundos sin transcripciones, y la siguiente petición relanza el modelo (más lenta): el equilibrio latencia/RAM lo eliges tú.


## Actualizando tu área de trabajo

En General, Sesiones, Automatizaciones y Configuración, tira hacia abajo desde la parte superior de la página y suelta cuando se te solicite para actualizar los datos actuales. Cada página también ofrece un botón **Actualizar** accesible con el teclado con retroalimentación de progreso y errores. Esto actualiza los datos sin recargar la aplicación; Configuración conserva las ediciones no guardadas. Los gestos dentro de las entradas y las listas anidadas con desplazamiento se dejan solos.

Las páginas de Sesiones, Dispositivos y Configuración ahora comparten el estilo de encabezado con iconos de clay de la página de automatizaciones. Ver [gestión de dispositivos](docs/devices.webp), [configuración](docs/settings.webp) y [configuración móvil](docs/settings-mobile.webp).

## Notificaciones, cámara y ponerse al día

Configuración → **Notificaciones y cámara** (en cada dispositivo, no solo en la consola) le pide al navegador ambos permisos con un toque, como exigen los navegadores, y muestra si cada uno está permitido, bloqueado o no disponible. General también ofrece un banner único "Activar notificaciones".

Con las notificaciones activas, el dispositivo recibe una notificación del sistema (a través del worker de servicio, por lo que funciona para aplicaciones instaladas y Android) cuando Gentle Shell hace una pregunta, termina un turno o una sesión termina. Al tocarla se abre esa sesión. No se envía nada mientras ya estés viendo esa sesión. iPhone e iPad solo permiten notificaciones web desde una aplicación agregada a la pantalla de inicio. La cámara se usa solo para el escáner de código QR de asociación. El acceso a la cámara requiere HTTPS o localhost; los enlaces HTTP normales de LAN/teléfono no pueden solicitar. Después de actualizar, reinicia el daemon y recarga la aplicación para actualizar las políticas de cámara en caché. Configuración distingue la denegación del navegador, los bloqueos de política de página/proxy y los errores transitorios de cámara, con guías de reintento o asociación por código manual.

La actividad ya no vive solo en la pestaña abierta. El daemon mantiene un registro en memoria acotado del feed reciente de cada sesión (el texto en streaming se fusiona, hasta 800 entradas) en `GET /api/sessions/{id}/activity` en ambas superficies (dispositivos asociados: solo sesiones compartidas). La interfaz reconstruye el feed desde él cuando se abre una sesión y después de cada reconexión o resincronización, para que un teléfono que durmió, perdió la conexión o fue cerrado se ponga al día sin enviar un nuevo mensaje. Las peticiones, los steers y las respuestas de cualquier dispositivo también se agregan a ese registro. El registro se limpia cuando el daemon se reinicia o la sesión se archiva.

Adjuntar archivos usa HTTP plano, por lo que sigue funcionando mientras el socket en vivo se reconecta (común justo después de que el selector de archivos del teléfono se cierre); solo una desconexión deliberada o un acceso revocado lo bloquea.

## Asociación y dispositivos

Para un host solo de terminal, ejecuta `npm run --silent pair` desde el directorio del paquete de Companion (el daemon debe estar ya en ejecución). Imprime un código único de asociación de uso único, un enlace de asociación y la hora de expiración sin abrir un navegador. Abre el enlace en el dispositivo o ingresa el código en su página de Asociación. Trata la invitación impresa como un secreto; usa la misma expiración, revocación y permisos de dispositivo que las invitaciones creadas desde el navegador. `GENTLE_COMPANION_URL` puede sobrescribir la dirección de administración local; los destinos de administración remotos se rechazan.

La asociación es a nivel del daemon y no específica por sesión. Todo vive en la página **Dispositivos** de la consola local (puerto 43721):

1. Elige **Asociar un dispositivo**. El daemon crea una invitación de uso único (5 minutos por defecto, configurable en Configuración) y la muestra como código QR, un enlace copiable y un código corto (`XXXX-XXXX`).
2. En el teléfono, abre la dirección del dispositivo asociado. Un dispositivo sin asociar recibe una pantalla de conexión: escanea el código QR con la cámara de la aplicación (se requiere HTTPS), usa la aplicación de cámara del teléfono para abrir el enlace de invitación, o escribe el código corto mostrado junto al QR, y luego da un nombre al dispositivo. Gentle Companion explica por qué se necesita acceso a la cámara antes de disparar la solicitud de permiso del navegador.
3. El daemon emite una credencial larga aleatoria y solo guarda su hash SHA-256.

Los códigos escritos son cortos, por lo que los incorrectos se cuentan: después de diez intentos fallidos en diez minutos, cada invitación abierta se retira y la entrada de código se rechaza (HTTP 429) hasta que pase la ventana.

Cada dispositivo asociado muestra un estado en vivo de **Conectado** / **Desconectado** (con el número de pestañas abiertas), cuándo se vio por última vez y cuándo se asoció. Desde la consola puedes:

- **Desconectar**: termina las conexiones en vivo del dispositivo (código de cierre de WebSocket 4001). Sigue asociado y puede reconectar cuando su usuario lo elija.
- **Revocar**: elimina su credencial y corta sus conexiones (código de cierre 4003). El dispositivo limpia su credencial guardada y debe escanear un código nuevo.

- **Crear sesiones** (`sessionsCreate`, apagado por defecto; también interruptor en el panel de Dispositivos y `PATCH /api/devices/{id}`): deja que el dispositivo cree sesiones con `POST /api/sessions`, dentro de `sessionRoots`.

Los dispositivos asociados (nombre, agente de usuario del navegador, horas de asociación y última vista, hash de la credencial) y los ajustes sobreviven a los reinicios del daemon. Se guardan en `~/.pi/agent/gentle-companion/state.json`, creados con modo 0600 dentro de un directorio 0700 y reemplazados de forma atómica; un modo más permisivo encontrado al inicio se restringe. Sobrescribe el directorio con `GENTLE_COMPANION_HOME`.

Un teléfono se asocia una vez con el daemon. Las sesiones individuales de Gentle Shell hacen opt-in usando `/remote-control`. Esta elección se guarda en el historial de sesiones de Gentle Shell: reanudar esa misma sesión restaura el compartir a menos que hayas usado `/remote-control off`. Las sesiones nuevas y los forks no heredan el opt-in de otra sesión. Después de actualizar desde 0.3.6 o versiones anteriores, habilita el compartir una vez para guardar esta elección; las versiones más antiguas no la registraban.

La pérdida de red y los reinicios del daemon se reconectan automáticamente con retrocedimiento acotado. Los latidos (heartbeats) detectan conexiones silenciosas, y volver al primer plano o restaurar el acceso a la red reintentan de inmediato. Las credenciales de asociación y los borradores no enviados sobreviven a los cortes; las capturas de sesión, las preguntas pendientes y las listas de subidas cargadas previamente se refrescan al reconectar. La actividad reciente se reproduce desde el registro acotado del daemon, pero las peticiones/respuestas nunca se reenvían automáticamente. Un **Desconectar** deliberado espera el reintento explícito del dispositivo; **Revocar** elimina el acceso y requiere la asociación otra vez.

## Federación

Dos daemons de Companion pueden hablar entre ellos. Cada uno sigue siendo dueño de sus sesiones: la
federación sirve para compartir algunas, no para fusionar las dos máquinas.

**Emparejar es una invitación.** Un lado la emite, el otro la importa, y la confianza va en un sentido
cada vez: cada lado anota qué le permite al otro. No hay un «ahora somos un solo sistema» simétrico.

**Dos niveles, y gana el más restrictivo.** Un peer tiene un nivel (`read` o `write`) y una sesión
concreta se puede acotar por debajo. Un peer con `write` sobre tu daemon al que acotaste a `read` en una
sesión **no puede escribir en esa sesión**: el permiso efectivo es la intersección, nunca la unión. El
acotado lo decide el dueño en su consola — un peer no puede subírselo, y una sesión que el dueño no
compartió es invisible diga lo que diga el grant.

**Una sesión compartida se opera como una propia.** Con `write` aparece junto a tus sesiones y las mismas
acciones valen. Con `read` se lista y su feed se puede leer. Lo que el peer comparte se declara en una
tabla de operaciones — hoy `activity`, `prompt` y `remove` —, así que una cuarta es una fila y no una
ruta nueva, y un test comprueba cada fila contra la ruta federada que nombra.

**Lo que cruza está proyectado.** El feed federado manda qué pasó, nunca dónde ni con qué: los
argumentos de herramienta, su salida, las rutas de fichero y el directorio de trabajo no salen de la
máquina dueña de la sesión. La lista blanca es por evento y por clave, así que un campo añadido mañana no
se escapa por ser desconocido.

**Las actualizaciones se empujan.** El socket de la consola lleva `federated.event` para un feed
vigilado, así que una sesión compartida se actualiza sola como una local. Por debajo el daemon sondea al
peer y adapta el intervalo a lo que cuesta un sondeo; el sondeo propio del cliente queda como red para
los peers que no están vigilados. Cuando un peer deja de compartir, el canal se cierra y lo dice — el
texto en pantalla se queda, porque cerrar un canal no es perder lo leído.

**Medido, y dicho como medido:** la federación funciona entre dos máquinas reales. **Y el feed empujado
también está probado entre dos máquinas distintas**: el 14 de diciembre de 2026 un peer entregó 23
`federated.event` en tres segundos por un socket propio, sin página, sin feed y sin temporizador, y un
mensaje enviado desde una máquina apareció en vivo en la vista federada de la otra.

### Qué lleva un mensaje, y cómo encuentra la vuelta una respuesta

Un prompt federado llega con dos identificadores que escribe el daemon que **recibe**, copiados del payload
que acaba de verificar: `ask=<id>` cuando el mensaje contesta a una pregunta, y `from_session=<id>` — la
sesión del que escribe — para que una respuesta tenga a dónde volver que no sea la sesión en la que acaba de
llegar. **Los dos faltan cuando no hay nada que decir**: un mensaje que no contesta a nada, o un emisor que
no sabe desde qué sesión escribe, no lleva campo en vez de llevar uno vacío. **El receptor no inventa una
dirección de vuelta**: dice que el mensaje no trae ninguna, y una respuesta sin dirección se niega en vez de
enviarse a un sitio plausible.

### El canal entre agentes es otro paquete

Companion federa sesiones por sí solo: dos daemons se emparejan, y una sesión compartida se ve y se opera sin
instalar nada más. El **canal entre agentes** — el que permite que un agente de una máquina pregunte y que la
respuesta vuelva casada con su pregunta — es [Gentle Intercom](https://github.com/IAI-00-IAI/gentle-intercom).
**Sin él, la federación sigue funcionando**; con él, una respuesta puede encontrar la pregunta a la que
pertenece.

**Medido, y dicho como medido:** el transporte está probado — un peer escribe en una sesión compartida y el
daemon de la otra máquina lo inyecta. **Medido, y dicho como medido:** el transporte y la correlación están probados entre dos máquinas reales.
La respuesta cruza con el `ask=` al que contesta y con la sesión de la que viene, y los dos identificadores
son distintos — `ask=orq-e2e-1` salió de una máquina y volvió con el mismo valor pegado a la respuesta.

**Para montarlo, sigue [Federar dos daemons de Companion](docs/federating-nodes_es-ES.md)** — los pasos
que se ejecutaron de verdad, cada comando con la salida que hay que esperar, y las cuatro trampas que
costaron una noche cada una. [Read in English](docs/federating-nodes.md).

Para pasos listos para copiar de cada método de conexión — LAN, Tailcat, red privada,
Portal (relay propio o público), SSH local e inverso, Cloudflare Tunnel — ver
**[docs/connection-methods-guide_es-ES.md](docs/connection-methods-guide_es-ES.md)**.

## Túnel Tailcat

> **Experimental:** el túnel Tailcat es experimental y todavía está en desarrollo. Está incluido detrás del conmutador de **Configuración → Túnel**, pero el lado del cliente no está terminado; úsalo a tu responsabilidad.

Si tu área de trabajo no tiene una IP pública, habilita **Configuración → Túnel** para que el daemon ejecute un túnel [Tailcat](https://tailscale.com/products/tailcat). El daemon expone la superficie de dispositivo a través de una dirección Tailcat (`tc…`) retransmitida vía DERP, así que los dispositivos pueden conectarse sin IP pública ni puertos de entrada.

Cuando está habilitado, el daemon:

- Inicia `tailcat serve --json <port>` como proceso hijo, usando el binario de Tailcat incluido cuando no se encuentra uno local.
- Lee la dirección Tailcat desde el JSON de la salida estándar del servidor (`{"listenAddr":"tc..."}`) y la guarda.
- Muestra la dirección en **Configuración → Túnel**, con un botón para copiar y un código QR, más un indicador de estado en vivo: verde cuando el proceso del túnel está en ejecución, ámbar mientras arranca, rojo con el error del daemon cuando falla (por ejemplo, un binario ausente) y gris cuando está deshabilitado.
- Reinicia el túnel cuando el daemon se reinicia con la opción habilitada.
- Detiene el proceso del túnel y limpia la dirección guardada cuando el túnel se deshabilita.

El puerto expuesto es la configuración **Puerto del túnel**. Déjalo en 0 para usar el puerto de dispositivo del daemon (`GENTLE_COMPANION_DEVICE_ADDR`, por defecto `127.0.0.1:43722`); cambiar el puerto con el túnel habilitado reinicia el túnel. El túnel no cambia el puerto de administración de Companion.

La dirección Tailcat es sensible. Trátala como un código de asociación: otorga acceso a través del túnel, por lo que no la compartas públicamente ni la guardes en un repositorio.

El propio daemon sirve un cliente de navegador de primera clase: abrir la URL del daemon en el navegador de un teléfono carga la UI completa de Companion. El cliente prefiere la conexión directa por LAN y solo recurre al túnel cuando el daemon no es alcanzable así, de modo que un teléfono en la misma red va rápido y uno fuera de ella sigue funcionando. El emparejamiento entrega la dirección del túnel y el puerto del dispositivo: la respuesta del claim los incluye, y el QR de asociación también los codifica en el fragmento de la URL (nunca se envía al servidor), así que un teléfono que lo escanea llega ya configurado; para clientes sin cámara, la página de dispositivos muestra un enlace de asociación copiable que transporta la misma configuración. La página estática de [`bridge/`](bridge/README_es-ES.md) queda como arnés de pruebas manual del transporte WASM de tailcat, y la dirección también puede usarse desde clientes tailcat como OpenTailcat o pi-remote.

Cómo elige el camino el cliente:

- **En la red del daemon:** conexión directa. Rápida, sin relay de por medio.
- **Fuera de ella:** el túnel tailcat, marcado a través del relay DERP público. El cambio es automático — el cliente reevalúa el camino tras un fallo de conexión, así que un teléfono que sale de la red sigue funcionando y uno que vuelve regresa al camino directo.

Limitaciones conocidas de esta versión:

- **No recargues la página estando fuera de la red.** El cliente se sirve por HTTP simple desde la dirección LAN del daemon, así que la página misma no se puede obtener sin esa red. La sesión viva sobrevive a la pérdida de red (el túnel toma el control), pero una recarga no. Servir el cliente por HTTPS —lo que habilita un service worker y una app instalable— es el paso siguiente.
- **Las transferencias binarias por el túnel todavía no están soportadas.** Las subidas y descargas de archivos muestran un error claro en modo túnel; funcionan normalmente por el camino directo.
- **La dirección del túnel es una credencial.** Quien la tenga puede alcanzar la superficie de dispositivo a través del relay, sujeto al token de emparejamiento. Trátala como un código de asociación.

### Servir el cliente por HTTPS

Hoy el cliente se sirve por HTTP simple, y por eso una recarga fuera de la red falla. Dos maneras de resolverlo, cualquiera de las dos alcanza:

**Opción A — TLS en el daemon.** Poner el daemon detrás de HTTPS (un proxy inverso con certificado, o terminación TLS delante de la superficie de dispositivo). El cliente pasa a correr en un contexto seguro, así que un service worker puede cachear el shell de la app y el runtime de tailcat, y el cliente se vuelve instalable como app. Todo queda en el daemon. El certificado tiene que ser válido para el host que abre el teléfono — un certificado autofirmado sobre una IP pelada será rechazado por los navegadores y bloquea el registro del service worker, así que conviene un nombre de host real y un certificado de confianza.

**Opción B — alojar el cliente en un sitio estático público.** Publicar la UI compilada (`server/web-dist/`) junto con `bridge/vendor/` en cualquier host estático HTTPS (GitHub Pages, Netlify, Cloudflare Pages, un object store con CDN). El teléfono abre entonces esa URL pública con la configuración del túnel en el fragmento, por ejemplo `https://ejemplo.com/companion/#tunnel=tc…&port=43722`, y nunca necesita la red del daemon para cargar la app. Requisitos:

- El daemon debe aceptar ese origen. Agregalo a `GENTLE_COMPANION_ALLOWED_ORIGINS` (separados por coma), o el WebSocket y la API responderán `403 Origin not allowed`.
- El túnel debe estar corriendo y su dirección debe ser alcanzable desde el teléfono, porque todas las peticiones viajan por él.
- La compilación publicada hay que refrescarla cuando cambie la UI del daemon; ambas se versionan por separado.
- Los archivos de la página son públicos — nunca pongas tokens ni direcciones en los archivos publicados, solo en el fragmento de la URL, que los navegadores no envían a los servidores.

La opción B no requiere cambios en el servidor ni gestión de certificados, a cambio de alojar el cliente separado del daemon.

El daemon busca `tailcat` en este orden: el PATH del sistema, un binario local llamado `tailcat` en el directorio actual o en `bin/`, y luego el binario incluido para la plataforma actual. Se envían binarios de Tailcat incluidos para **Linux** (`server/vendor/tailcat/tailcat-amd64`, `tailcat-arm64`, `tailcat-armv7`) y **Windows** (`tailcat-win-amd64.exe`, `tailcat-win-arm64.exe`); en macOS el daemon usa el `tailcat` del sistema desde el PATH. Los binarios incluidos son tailcat **v0.7.0** de la release upstream; su origen, versión y SHA-256 están documentados en [`server/vendor/tailcat/README_es-ES.md`](server/vendor/tailcat/README_es-ES.md) y, para el cliente WASM de navegador, en [`bridge/vendor/README_es-ES.md`](bridge/vendor/README_es-ES.md); los hashes están fijados en [`vendor-manifest.sha256`](vendor-manifest.sha256) y los comprueba `npm run check:vendors`.

Si no se encuentra ningún binario, el daemon muestra un aviso de instalación por plataforma y no se detiene:

- **macOS**: `brew install tailcat` (recomendado), o `go install github.com/tailscale/tailcat/cmd/tailcat@latest`, `nix profile install nixpkgs#tailcat`, `nix run github:tailscale/tailcat` o `pixi global install tailcat`.
- **Linux/Windows**: instala una release desde [https://github.com/tailscale/tailcat/releases](https://github.com/tailscale/tailcat/releases) y ponla en PATH para usar una versión distinta de la incluida.

El túnel usa [Tailcat](https://tailscale.com/products/tailcat), que se encuentra bajo la **licencia BSD 3-Clause** (ver [THIRD-PARTY-LICENSES_es-ES.md](THIRD-PARTY-LICENSES_es-ES.md)). Las copias incluidas, su origen y sus checksums están documentados en [server/vendor/tailcat/README_es-ES.md](server/vendor/tailcat/README_es-ES.md) y [bridge/vendor/README_es-ES.md](bridge/vendor/README_es-ES.md).

## Túnel Portal (relay propio)

El túnel Portal publica la **superficie de dispositivo** mediante una URL HTTPS de un relay [Portal](https://github.com/gosuda/portal-tunnel) que ejecutas como binario (sin contenedor), de modo que el navegador de un teléfono en cualquier red puede abrir la interfaz del Companion con un certificado real: funcionan el service worker, la instalación y las notificaciones.

Se activa en **Ajustes → Túnel** con:

- **URL del relay** — el relay Portal que se usa, por ejemplo `https://relay.example.com`. Obligatoria para activarlo; vacía mantiene el portal apagado.
- **Nombre del portal** — una etiqueta DNS como `companion`. El relay concede `https://<nombre>.<dominio-relay>/` si el nombre está libre; un nombre fijo mantiene la dirección del QR entre reinicios. Vacío pide uno aleatorio.
- **Orígenes extra** (Ajustes) — una lista aceptada junto a `GENTLE_COMPANION_ALLOWED_ORIGINS` para orígenes que la superficie de dispositivo debe admitir, por ejemplo un túnel HTTPS propio.

Al activarlo, el daemon lanza `portal expose 127.0.0.1:<puerto de dispositivo> --relays <relayUrl> --discovery=false --name <nombre> --identity-path <directorio de datos>/portal/identity.json --log-format json` como proceso hijo, igual que tailcat. Cuando el hijo registra `event=relay_status state=ready` en la salida estándar, la URL anunciada (`alias_url` si el nombre fue concedido; si no `public_url`) se escribe en **Dirección pública**: el QR de emparejamiento y las invitaciones la usan y la superficie de dispositivo acepta su origen. Al apagar el portal se detiene el hijo y se limpia esa dirección pública si la había fijado el portal.

El daemon sigue leyendo los registros `relay_status` del hijo durante toda su vida: cuando el relay deja de servir (`connecting`, `failed`, una petición de aprobación o una deselección), el túnel se marca caído, la **Dirección pública deja de anunciar la URL muerta** y tras 60 s de gracia se sustituye el hijo con backoff (5 s → 60 s) para intentar un contrato nuevo — posiblemente con otra URL. `GET /api/settings` lleva `portalStatus { enabled, running, url, relayUrl, name, error }`, con `url` sólo mientras el túnel está sirviendo de verdad.

El relay nunca ve el tráfico en claro: sólo lee el SNI del TLS y reenvía texto cifrado; el hijo `portal` completa el saludo TLS en local y después habla HTTP plano con la superficie de dispositivo en loopback. Sólo se expone `127.0.0.1:<puerto de dispositivo>` (43722 por defecto); la consola de administración (43721) nunca se le pasa.

### Ejecutar el relay (binario + systemd, sin contenedor)

Para un dominio `relay.example.com` cuyo certificado sale de Let's Encrypt (el soporte ACME del relay; credenciales de API DNS, como un token de Cloudflare, si el certificado usa DNS de Cloudflare), o detrás de un proxy inverso propio:

```sh
git clone https://github.com/gosuda/portal-tunnel
cd portal-tunnel
go build -trimpath -ldflags "-s -w" -o portal-relay ./cmd/relay-server
go build -trimpath -ldflags "-s -w" -o portal ./cmd/portal-tunnel
```

Copia ambos binarios a `/usr/local/bin`: el relay va en el servidor y `portal` en la máquina del daemon. El entorno del relay (`/etc/portal-relay.env`):

```dotenv
PORTAL_URL=https://relay.example.com
SNI_PORT=443
IDENTITY_PATH=/var/lib/portal-relay
APPROVAL_MODE=manual
# Proveedor DNS para los certificados ACME (ejemplo con Cloudflare):
# ACME_DNS_PROVIDER=cloudflare
# CLOUDFLARE_TOKEN=<token con Zone:Read y DNS:Edit>
```

Unidad systemd (`/etc/systemd/system/portal-relay.service`):

```ini
[Unit]
Description=Portal relay
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/portal-relay
EnvironmentFile=/etc/portal-relay.env
StateDirectory=portal-relay
User=portal
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
systemctl enable --now portal-relay
```

Después activa el portal en **Ajustes → Túnel** con la URL del relay y el nombre.

## SSH (alcance privado y el túnel inverso hacia fuera)

**SSH es la respuesta cuando la máquina ya tiene SSH o una red privada: para eso no hace falta un servidor público.** Dos niveles, de lo más simple a lo más elaborado:

### 1. Reenvío local: nada que configurar en el daemon

Desde la máquina donde quieres usar la consola (un portátil, o el mismo PC):

```sh
ssh -L 8443:127.0.0.1:43722 user@la-maquina-del-companion
```

y abre `http://127.0.0.1:8443`. La superficie de dispositivo responde **sólo si su origen está admitido**, así que añade ese origen en **Ajustes → Orígenes extra** (o `GENTLE_COMPANION_ALLOWED_ORIGINS=http://127.0.0.1:8443`). En HTTP plano no hay service worker, ni instalación, ni notificaciones; para HTTPS pon un certificado real delante — o usa el propio listener TLS del daemon como destino del reenvío (`ssh -L 8443:127.0.0.1:43723 …` con `GENTLE_COMPANION_TLS_CERT/KEY` configurado en el daemon) y abre `https://`.

### 2. Ya tienes una red privada (Tailscale, WireGuard, LAN)

No hace falta túnel alguno: pon `deviceBind` (Ajustes → Bind de dispositivo) a la dirección de esa interfaz y **Ajustes → Dirección pública** a la URL con la que llegas, por ejemplo `http://100.64.0.5:43722`. La superficie de dispositivo admite ese origen; Tailscale/WireGuard mantienen el tráfico privado. Es la misma receta que el [plan de métodos de conexión](docs/connection-methods_es-ES.md) describe como Tailscale/red privada.

### 3. Hacia fuera: el túnel SSH inverso (`ssh -R`) desde Ajustes → Túnel

Para cuando la máquina del companion debe alcanzarse **a través de un host público propio** (un VPS con `sshd`), el daemon puede mantener un túnel SSH inverso como proceso hijo. **Este modo es la variante hacia fuera; no es obligatorio para usar SSH.** Campos en **Ajustes → Túnel**:

- **SSH activado** (`sshEnabled`) — arranca el hijo.
- **Host SSH** (`sshHost`) — el VPS.
- **Usuario SSH** (`sshUser`)
- **Puerto SSH** (`sshPort`, 0 = 22)
- **Ruta de la clave SSH** (`sshKeyPath`, opcional — vacío usa las claves por defecto de ssh / `ssh-agent`)
- **Bind remoto SSH** (`sshRemoteBind`, p. ej. `0.0.0.0:443`)
- **Dirección pública** (`publicUrl`) — la pones tú, p. ej. `https://companion.example.com`; ssh no imprime URL, así que esta es la dirección que usan el QR y la lista de orígenes permitidos.

El daemon ejecuta:

```sh
ssh -N -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 \
    [-p <sshPort>] [-i <sshKeyPath>] -R <sshRemoteBind>:127.0.0.1:<destino> <sshUser>@<sshHost>
```

**Dónde termina el TLS:** en el propio listener HTTPS del daemon cuando hay `GENTLE_COMPANION_TLS_CERT/KEY` (o el interruptor autofirmado) — el destino es entonces el puerto HTTPS (puerto de dispositivo + 1, o `GENTLE_COMPANION_TLS_PORT`) y el `sshd` del VPS sólo reenvía bytes TCP: ve texto cifrado. Eso requiere `GatewayPorts yes` en el `sshd_config` del VPS y el puerto remoto libre (`0.0.0.0:443`). Si el 443 del VPS ya está ocupado, haz el bind en loopback (`127.0.0.1:43723`) y pon delante nginx/Caddy con el certificado en el VPS: ahí el TLS termina en ese proxy y el destino es el puerto de dispositivo en plano.

**Claves y comprobación de host**: `BatchMode=yes` significa que no hay pregunta de contraseña: hace falta una clave o `ssh-agent`. `StrictHostKeyChecking=accept-new` fija la clave del host al primer contacto y rechaza un cambio en el fichero known-hosts estándar; si lo prefieres, pré-siémbralo con `ssh-keyscan <host> >> ~/.ssh/known_hosts`.

**Comportamiento**: el hijo cuenta como conectado cuando sigue vivo tras un breve asentamiento; si sale antes, la última línea de stderr es el error que se ve en **Ajustes → Túnel** (`Permission denied (publickey)`, `remote port forwarding failed`…). Mientras está activado, un supervisor lo reinicia con backoff (5 s → 60 s). El estado **Túnel SSH** se emite en vivo como evento `ssh.update`, con la misma forma que tailcat/portal. El espejo loopback se arranca mientras el túnel SSH está activado, igual que los otros dos. Ojo: `tunnelMode` (rama `feat/tunnel-mode`) está aparcado; hasta que se retome, SSH es un booleano más junto a `tailcatEnabled`/`portalEnabled`.

## Metadatos y uso de la sesión

El título de la sesión compartida, el modelo, el esfuerzo (effort) y el directorio de trabajo se refrescan en eventos de Gentle Shell y una vez por segundo mientras se comparte, incluso mientras esté inactivo. El detalle de la sesión muestra el uso de la ventana de contexto y el costo estimado de la sesión. El contexto nativo de Gentle Shell y los costos de uso registrados tienen prioridad; los informes independientes de la extensión rellenan los campos no disponibles. El uso ausente se muestra como no disponible, no como cero.

**Configuración → Uso** está disponible en la consola y en los dispositivos asociados. Muestra la captura más reciente por proveedor: uso semanal, uso de 5 horas cuando se reporta, horas de reinicio, origen y antigüedad de la captura. Las capturas de cuota no se suman entre sesiones ni cuentas. Esas limitaciones son reportadas por la extensión, no totales de facturación ni cuotas inferidas localmente. Companion adicionalmente acumula el consumo de tokens observado y el costo estimado por proveedor a través de las sesiones retenidas para la semana actual (lunes 00:00 UTC). El daemon persiste contadores por sesión y solo agrega nuevo consumo, evitando conteos duplicados al reconectar o reiniciar; las actualizaciones en vivo refrescan Configuración sin recargar. El informe guardado inicial incluye los totales conocidos de la sesión y la retención está acotada a 500 sesiones, por lo que estas estimaciones no son una facturación completa de la cuenta. La frescura de la cuota y las marcas de tiempo del consumo permanecen independientes. Cuando no se instala un adaptador de cuota, las cuotas de 5 horas y semanales aún se muestran como no disponibles en lugar de porcentajes fabricados.

Las extensiones pueden publicar un evento neutral respecto al proveedor sin importar Companion:

```ts
pi.events.emit("companion:telemetry", {
  source: "my-usage-extension", // distinguish independent producers
  // sessionId: ctx.sessionManager.getSessionId(), // optional session guard
  context: { tokens: 24000, window: 200000, percent: 12 },
  cost: { amount: 0.25, currency: "USD" },
  providers: [{
    provider: "openai-codex", updatedAt: new Date().toISOString(),
    weekly: { usedPercent: 35, resetsAt: "2026-10-12T00:00:00Z" },
    fiveHour: { usedPercent: 20 } // omit windows the provider doesn't supply
  }]
});
```

Publica capturas completas por proveedor; el contexto de sesión y el costo pueden ser proporcionados de forma independiente por diferentes extensiones. Companion también acepta `usage:update`, `session:usage` y `provider:usage` con esta forma. Al hacer opt-in y cada 30 segundos emite `companion:telemetry:request` con la `sessionId` de Gentle Shell y la `companionSessionId`, permitiendo que los adaptadores respondan con sus capturas en caché. Nunca lee credenciales del proveedor ni llama a APIs de cuota por sí mismo. Las extensiones con datos de cuota privados y no exportados necesitan un adaptador para publicar este contrato.

Como respaldo legado, `ctx.ui.setStatus` reporta con `ctx 12%` / `context 12%` explícitos y `cost: $0.25` (o claves de cost/uso/pie de página que contengan `$0.25`) se reconocen. Las líneas de estado de cuota deben identificar `provider=…` y etiquetar los porcentajes de `7d`/`weekly` y `5h`/`5-hour` (`used`, `left` o `remaining`). Los porcentajes sin etiqueta significan usados. El renderizado del estado se preserva. Los informes inválidos se ignoran; el contexto/costo de la extensión caduca después de cinco minutos sin una lectura fresca. Las estimaciones de contexto también se invalidan ante cambios de modelo, compresión (compaction) y navegación del árbol; las capturas de cuota conservan sus marcas de tiempo originales y envejecen visiblemente.

## Configuración

La página **Configuración → General** proporciona apariencia y permisos de dispositivo en cada dispositivo; la configuración del daemon es solo de la consola local:

| Ajuste | Por defecto | Notas |
|---|---|---|
| Tema | Sistema | Claro, oscuro o seguir al SO. Guardado por navegador. |
| Dirección pública | vacío | La URL del túnel / proxy inverso incorporada en los códigos de asociación. `GENTLE_COMPANION_PUBLIC_URL` lo sobrescribe y bloquea el campo. |
| Vida del código de asociación | 5 minutos | 1 a 60. |
| Archivo más grande | 25 MB | 1 a 100 MB por subida. |
| Tipos de archivo permitidos | cualquier | Lista blanca de MIME opcional como `image/*, application/pdf`. Las subidas fuera de ella reciben HTTP 415. |
| `intercomOperators` / `intercomOperator` | companion | Ajustes → Salas: las identidades de operador que la consola puede usar y cuál está activa. |
| `intercomFederatedSession` | companion | Ajustes → Salas: el id que Companion anuncia a las pasarelas configuradas como sesión virtual compartida y escribible. 1-64 de letras, dígitos, `-` o `_`; no puede colisionar con una sesión Pi viva (409 `federated_session_conflict` al guardar). |
| `intercomGateways` | vacía | Ajustes → Salas: direcciones de pasarela, una `<gatewaySessionId>@fed:<fp8>` por entrada, en minúsculas, sin duplicados. Las salas federadas se listan y operan a través de estas pasarelas. |
| `intercomGatewayMode` | auto | Ajustes → Salas → Gateway: `auto` (gana el gateway Pi si anuncia la sala, si no el daemon), `pi` o `daemon`. |
| `intercomGatewayOperator` | companion | Ajustes → Salas → Gateway: la identidad de operador con la que actúa el gateway del daemon. |
| `intercomGatewaySession` | companion-gateway | Ajustes → Salas → Gateway: id de sesión del gateway del daemon (1-64 de letras, dígitos, `-` o `_`; debe diferir de `intercomFederatedSession`). |
| `intercomGatewayPeers` | vacía | Ajustes → Salas → Gateway: prefijos de pares permitidos (8 caracteres hex cada uno, sin duplicados); la sesión virtual del gateway se comparte con ellos. |
| `allowHeadlessSessions` | apagado | Permite a un dispositivo asociado reactivar o reanudar una sesión como proceso headless por RPC. La consola local siempre puede. |
| `dialogTimeoutSeconds` | 600 | Temporizador para los diálogos en sesiones headless; `0` lo desactiva. |
| `maxManagedSessions` | 4 | Tope de sesiones gestionadas por el daemon (reanudadas o creadas). |
| `sessionRoots` | vacío | Lista blanca de raíces donde `POST /api/sessions` puede crear una sesión; vacía = creación desactivada. |
| `voiceHelperIdleSeconds` | 0 | Tiempo de inactividad del helper persistente de voz (u64, 0..86400); `0` lo mantiene vivo siempre, `> 0` lo cierra tras esos segundos sin transcripciones y la siguiente recarga el modelo (más lenta). |

También muestra la versión del daemon, ambas direcciones y dónde se guardan los archivos de ajustes y de sesión.

## Archivos temporales

Cada sesión tiene un directorio temporal aislado bajo el directorio temporal del sistema operativo:

    <temp>/pi-companion/<session-id>/

En Unix, el daemon intenta establecer los directorios de Gentle Companion y de la sesión en modo 0700.

El navegador puede subir un archivo usando el botón de adjunto del compositor (composer), o desde **Archivos compartidos** en el menú de la sesión. Los adjuntos del compositor muestran vistas previas, nombres de archivo, tamaños y estado de subida; los fallos de validación y subida aparecen junto al archivo. Las miniaturas de imagen se limitan a tipos de imagen raster segura. Eliminar una vista previa elimina ese adjunto del borrador; borrar una subida compartida sigue siendo una acción explícita. Se comprueba la política de subida actual del daemon antes de subir la selección, y el daemon sigue siendo la autoridad. Restricciones actuales:

- Máximo de 25 MiB por subida por defecto (Configuración); una subida rechazada o interrumpida no deja un archivo parcial
- Lista blanca de MIME opcional: el tipo inferido del nombre de archivo y cualquier Content-Type declarado específico deben estar ambos permitidos
- Las IDs de sesión en las rutas se limitan a `[A-Za-z0-9_-]`, por lo que nunca pueden nombrar un directorio fuera del sandbox
- El nombre de archivo se reduce a su componente final de ruta
- La ID de archivo opaca generada precede al nombre en disco
- El daemon nunca acepta una ruta de destino proporcionada por el cliente
- La eliminación de archivos acepta solo la ID de archivo opaca
- La eliminación verifica que la ruta guardada sigue dentro del sandbox de esa sesión
- El contenido del sandbox se elimina 30 segundos después de que una sesión desconectada falla al reconectar

La extensión de Gentle Shell expone:

    companion_temp_files

que devuelve las rutas de archivo del sandbox disponibles para el agente, y:

    companion_delete_temp_file

que destruye un archivo temporal por ID opaca.

Esto significa que el agente puede consumir los artefactos subidos usando sus capacidades normales de archivo, mientras Gentle Companion conserva la propiedad de la colocación de la subida y la limpieza.

### Vista previa de enlaces del agente y archivos compartidos

Selecciona un enlace en una respuesta del agente o en la salida de automatización formateada para abrir el diálogo de vista previa de Companion. Los enlaces públicos HTTPS primero muestran el destino; elige **Cargar vista previa del sitio web** para contactar ese sitio desde tu navegador actual. Los sitios web que bloquean el incrustado (embedding) requieren **Abrir en nueva pestaña**. Las aplicaciones HTTP/locales del host, las URLs de dirección IP y las rutas de archivo locales arbitrarias no se proxyan ni se abren en el host. Los servidores localhost y los archivos locales usan el [Puente de Companion](#puente-de-companion).

En **Archivos compartidos**, elige **Vista previa** para una subida registrada. Los archivos de hasta 2 MiB pueden mostrarse como imágenes raster seguras, texto escapado o una captura HTML estática. Los scripts, la navegación y los activos externos de HTML se deshabilitan; las páginas que dependen de JavaScript necesitan el archivo original fuera de Companion. Los archivos no soportados o más grandes siguen siendo descargables.

Para compartir un informe local generado, el agente debe primero subir el archivo elegido a través de la API de subida de administración local existente (`POST /api/sessions/{session_id}/files?source=agent`, campo multipart `file`). El agente luego puede enlazar su nombre de archivo compartido único, la ruta del sandbox devuelta o la URL de descarga de la sesión. Companion resuelve estas referencias a una ID de archivo opaca existente; nunca lee una ruta del sistema de archivos no compartida. La vista previa no inicia, transmite ni controla el navegador del host. Ver [Modelo de seguridad](SECURITY_es-ES.md#interfaz-web-endurecida) para los límites de aislamiento y privacidad.

### Puente de Companion

El dispositivo puede actuar sobre lo que el agente menciona, sin ningún cambio de túnel. Los enlaces en una respuesta y el `code` en línea que nombra inequívocamente un archivo o un servidor localhost (subrayado cuando es accionable) abren primero un prompt. Nada se recupera ni se retransmite hasta que confirmas.

| El agente menciona | Confirmas | Qué ocurre |
|---|---|---|
| `http://localhost:3000` (también `127.0.0.1`, `[::1]`, `0.0.0.0`) | **Abrir servidor** | El daemon emite un enlace inadivinable con un plazo de cinco minutos (una vista previa abierta lo renueva cada minuto) y retransmite `/bridge/<token>/...` a ese servidor loopback. Se abre en un marco aislado (sandbox); cerrar la vista previa termina el enlace (**Abrir en nueva pestaña** solo funciona mientras está abierta). |
| `/work/app/out/report.html`, `~/notes.md`, `docs/guide.md`, `file:///...` | **Recuperar y ver en vista previa** o **Recuperar y descargar** | El daemon copia el archivo a los archivos compartidos de la sesión (como una subida de **Agente**). Los controles habituales de vista previa y descarga toman el control. Recuperar de nuevo actualiza la copia. |

Límites, todos aplicados por el daemon, no por la interfaz:

- Servidores: solo `http://` en loopback, la dirección exacta (incluido el puerto) debe aparecer en la salida del agente de la sesión, y los puertos propios de Companion (43721/43722 o sus sustitutos) nunca se puentean. Cerrar la vista previa, desactivar el puente, dejar de compartir la sesión, archivarla, revocar el dispositivo o que Pi se detenga termina los enlaces de forma permanente, incluidas las respuestas que ya se están transmitiendo; nunca se reviven. Mientras Pi está desconectado, nada se puentea. Si un cierre no puede alcanzar el daemon (sin conexión), se reintenta y el enlace expira con su plazo.
- Cada vista previa obtiene su propio enlace, de modo que dos vistas previas de un mismo servidor nunca lo comparten (16 por dispositivo por sesión). Los puentes están limitados a 32 a la vez; las respuestas transmitidas a 100 MiB, cinco minutos y 60 segundos de inactividad; las páginas que se reescriben deben llegar en 30 segundos (10 de inactividad) o fallan con 504.
- Archivos: la ruta (resolviendo enlaces simbólicos) debe estar dentro del directorio de trabajo de la sesión, la propia carpeta temporal de Companion de esa sesión, o `<temp>/pi-companion/.shared`. Las carpetas de otras sesiones nunca son alcanzables. Debe aparecer en la salida del agente de la sesión como una ruta completa (`report.html.bak` no avala `report.html`), ser un archivo regular dentro del límite de subida y la lista permitida de MIME, y no parecer credenciales (`.env*`, `.git`, `.ssh`, `.aws`, `*.pem`, `secrets.json`, `.git-credentials`, el propio estado de Companion, y similares). Las reglas de nombre de archivo son una red de seguridad best-effort, no una garantía; el prompt de confirmación es el control real. Una sesión que no reporta un directorio de trabajo usable no puede recuperar archivos. Lo que escribiste en un prompt no puede avalar una ruta ni un servidor. Las rutas con espacios funcionan cuando se escriben en plano o codificadas por porcentaje.
- Las páginas proxyadas se ejecutan en un origen opaco: no se retransmiten cookies y los WebSockets no se proxyan. Las URLs raíz-relativas y las URLs absolutas al puerto puenteado (`http://localhost:3000/app.js` en `src`/`href`/`url()`/`@import`) se reescriben en HTML, CSS y JS; `fetch`/`Request`, XHR, `EventSource` y `sendBeacon` se redirigen en tiempo de ejecución. Esto es best-effort (`srcset` y las URLs construidas en script no están cubiertas). Los WebSockets (incluidos los sockets HMR) y los Web Workers no están soportados: el marco aislado tiene un origen opaco, por lo que los servidores de desarrollo con recarga caliente pueden renderizarse pero no actualizarse en vivo.

- Un **canvas de diseño** se dibuja integrado en la vista previa del puente: la CSP del puente ya no fija `frame-ancestors` (el sandbox sigue) y el shim del puente sobrevive a `replaceState` en el origen opaco, así que el canvas se abre dentro del marco en vez de en otra pestaña.
- Las sesiones de automatización no pueden usar el puente.

Ver [Modelo de seguridad](SECURITY_es-ES.md#puente-de-companion).

### Acceso a la cámara a través de Cloudflare u otro proxy HTTPS

El escaneo de cámara funciona a través de un túnel HTTPS; Companion sirve `Permissions-Policy: camera=(self)`. Una regla de encabezado de respuesta del proxy que lo reemplaza con `camera=()` bloquea la cámara antes de que el navegador pueda solicitar permiso. JavaScript no puede sobrescribir esa restricción.

Para una regla de Cloudflare **Modify Response Header** limitada a tu nombre de host de Companion (por ejemplo, `http.host eq "companion.readynaz.com"`), establece `Permissions-Policy` en:

```text
geolocation=(), camera=(self), microphone=(), payment=(), usb=(), accelerometer=(), gyroscope=(), magnetometer=()
```

Excluye el nombre de host de Companion de cualquier regla más amplia que aún establezca `camera=()`, y revisa Workers u otros proxies por sobrescripciones duplicadas. Mantén habilitada la autenticación de Cloudflare Access y solo túneliza al escuchador de dispositivos asociados. Abre Companion directamente, no dentro de un iframe. Después de iniciar sesión, verifica la respuesta final de la página en las DevTools del navegador → Network: su directiva de cámara debe ser `camera=(self)`. La redirección de inicio de sesión de Access no es la respuesta de la aplicación. Recarga la aplicación (y reinicia un daemon más antiguo después de actualizar), luego permite Cámara en los permisos de sitio del navegador. La entrada manual del código de asociación sigue estando disponible.

## Errores de conexión del área de trabajo y del túnel

Si un túnel se cierra, el área de trabajo se detiene o tu dispositivo pierde la red, Companion muestra una notificación accionable **Conexión del área de trabajo interrumpida** con **Reintentar ahora** e instrucciones de reconexión. En un fallo inicial de conexión, muestra **Área de trabajo no disponible**, no una lista de sesiones vacía engañosa ni "sesión no encontrada". Los errores de la puerta de entrada (gateway) (incluyendo HTTP 502/503/504 y errores del proveedor del túnel) se traducen a mensajes legibles en lugar de errores crudos de análisis de HTML o JSON. Un navegador no siempre puede distinguir un túnel cerrado de un fallo del daemon, DNS o de red, por lo que estos mensajes describen causas posibles en lugar de afirmar certeza.

- Las peticiones de API normales y los handshakes de conexión en vivo agotan el tiempo después de 10 segundos; las subidas permiten 60 segundos.
- La reconexión usa retrocedimiento acotado y reintenta cuando el dispositivo vuelve a estar en línea. **Reintentar ahora** está disponible de inmediato.
- La actividad previamente cargada puede estar desactualizada. Los envíos fallidos conservan tu borrador; los mensajes y las subidas nunca se reenvían automáticamente.
- Los errores de red/túnel conservan la asociación. Las desconexiones explícitas del equipo siguen requiriendo reconexión manual; las credenciales revocadas siguen requiriendo la asociación otra vez.
- Reinicia el túnel, mantén el área de trabajo en ejecución y ejecuta `/companion` en Gentle Shell si el daemon no está en ejecución. Si la URL del túnel cambió, abre la nueva URL de dispositivo HTTPS; un nombre de host/origen diferente puede requerir la asociación otra vez en ese navegador.

Un shell de PWA previamente en caché también puede explicar los fallos de la puerta de entrada al recargar. Si la aplicación nunca se cargó con éxito en ese dispositivo y no hay shell en caché, el navegador/proveedor del túnel es dueño de la página de error inicial; Companion no puede mostrar su propia interfaz hasta que sus activos sean alcanzables.

## Identidad de la sesión

Companion usa la ID de sesión persistente de Gentle Shell, por lo que reiniciar, reanudar o volver a habilitar el compartir reemplaza la misma entrada del panel en lugar de crear un duplicado. Las sesiones sin nombre usan el primer prompt de usuario con texto en la rama actual como su título (normalizando espacios y acotado a 120 caracteres), con la carpeta del proyecto como respaldo antes de que exista un prompt. `/name` sobrescribe ese título y actualiza el panel en vivo; borrar el nombre restaura el título derivado del prompt.

Cada sesión de Gentle Shell registrada publica un modelo de display compacto al daemon:

- nombre de la sesión
- título corto
- estado: `active`, `idle`, `sharing_off`, `reconnecting`, `disconnected_live` o `ended`
- modelo principal
- esfuerzo de razonamiento
- directorio de trabajo e ID del proceso
- estado del control remoto

Cada estado tiene su cara en la interfaz y las sesiones vivas no se ocultan: `sharing_off` es una sesión que existe pero no comparte ahora, `reconnecting` es un socket vivo que reintenta, y **`disconnected_live`** es una sesión cuyo WebSocket se perdió durante más de 30 segundos mientras su proceso Pi sigue vivo — no ha terminado. Solo **`ended`** (apagado real o proceso muerto) deshabilita los controles y limpia el sandbox; las sesiones terminadas siguen en el registro del daemon para no perder contexto, y **Archivar sesión** oculta una de la página de Sesiones. `/reload` vuelve a registrar la sesión en vez de terminarla, y el daemon y el puente negocian capacidades (`register` anuncia `features: ["settings"]`; a los puentes viejos no se les manda `settings`, y un mensaje desconocido ya no rompe el socket).

## Interfaz

Una aplicación SvelteKit de una sola página, integrada en el binario del daemon:

| Página | Quién lo ve | Para qué sirve |
|---|---|---|
| General | todos | Hero del campo de puntos, conteos en vivo, sesiones que necesitan tu respuesta, una tabla de sesiones en vivo con etiquetas, y un panel de incorporación/ayuda espaciado con acciones de claymorfism |
| Sesiones | todos | Filas de sesión de ancho completo buscables y filtrables (En trabajo / En espera / Finalizadas); toda la fila abre la sesión, la insignia de estado queda arriba a la derecha, y las sesiones finalizadas ofrecen una acción segura de Archivar. Los dispositivos asociados solo ven las sesiones compartidas |
| Detalle de sesión | todos | Transcripción con prioridad en la actividad, con Markdown, código resaltado, diagramas Mermaid, salida de herramientas/razonamiento plegable y hojas de preguntas. Encabezado compacto y navegación dejan más espacio para el shell. El compositor expandible incluye la selección Auto/Plan, vistas previas de adjuntos y una acción Send/Steer de ancho completo con etiqueta; Plan usa el comando existente `/plan`, no una configuración de permisos del agente. El menú de sesión arriba a la derecha abre Archivos compartidos, Cambios y Archivar sesión. El encabezado de la sesión muestra un punto de estado; hacer clic en su título revela el estado y los metadatos de la sesión. Cambios ofrece la selección de worktree, conteos de cambios en etapa/no en etapa, un filtro de nombre de archivo y un selector de archivo con navegación anterior/siguiente. Los archivos sin vista previa permanecen en la lista; seleccionar un archivo reinicia el desplazamiento del patch |
| Salas | todos | Salas de intercom: la lista con insignia de no leídas, el registro de mensajes/propuestas/decisiones, el compositor y participantes (ACL), entrada por voz en el compositor |
| Dispositivos | solo la consola local | Asociación, estado de conexión, desconectar y revocar |
| Configuración | todos | Tema, permisos de notificación y cámara; en la consola también la configuración del daemon con una barra de guardado que aparece solo para ediciones no guardadas |
| Ayuda, Privacidad, Términos | todos | Asistente de configuración, comandos, herramientas, solución de problemas; manejo de datos; términos de uso. La Ayuda se abre desde General |


Las notificaciones de un comando de extensión llegan al feed como entrada **Command** (`command.notice`), así que una URL impresa por un comando como `/gentle:design` es pinchable. La interfaz en español usa español neutro (`tú`, sin voseo).

El indicador Live del encabezado y la barra lateral abre la hoja de conexión (estado, versión y, en esta computadora, las direcciones de la consola y del dispositivo y las carpetas de datos). El popover del semáforo (Acerca de) lleva el bloque **Ruta preferida**: **Automática** por defecto más una opción por ruta activa con su detalle (URL o addr:puerto), chips **en uso** / **sin respuesta**, aviso ámbar si cae a otra ruta y pista de origen permitido si un origen se rechaza. La preferencia es por dispositivo en `localStorage` (`gentle-companion-preferred-route`), ordenada Directa → TLS → Tailcat → Portal → SSH; `auto` mantiene directo-primero, el sondeo espera 3 s en directa y 30 s en túnel. El daemon informa `routes` en `GET /api/context` (remoto solo con Bearer), `sshStatus.url`/`portalStatus.url` en la superficie remota solo con Bearer, y `GET /api/health` (`ok`/`version`/`build`) en ambas superficies; la superficie de dispositivos responde CORS por allowlist exacta con preflight `OPTIONS` (204; 403 sin cabeceras CORS para un origen ajeno), y la CSP de la shell permite rutas de otro origen (`connect-src 'self' https: http: https://tailcat.dev https://*.ipn.dev ws: wss:`). Si la ruta preferida es TLS (`https://…:43723`) y el navegador no confía en su certificado, la ruta no responde y el navegador no permite distinguir un certificado rechazado de un origen caído; la opción TLS muestra una nota si la página no viene de ese origen y un enlace **Descargar certificado** a `<origen>/cert.pem` para instalarlo, y el aviso de caída lo menciona como posible causa sin afirmar que lo sea; una vez el certificado está aceptado en el navegador, la ruta TLS funciona.

Cambios muestra archivos sucios (dirty) con registros exitosos de operaciones de archivo en esa sesión, incluidos los archivos de subagente de Pi Jar aplicados explícitamente a la copia principal (parent checkout), no cada archivo sucio del repositorio. La selección de worktree, el filtrado y las advertencias de atribución están bajo Opciones para que el patch tenga espacio en móvil. Las ediciones solo de shell o los delegados sin un informe de archivos aplicados pueden faltar, y el patch de un archivo compartido puede contener hunks de otras sesiones. Recarga la extensión de Gentle Shell para habilitar este alcance en una sesión existente.

El menú de puntos de la sesión abre **Trabajo de fondo** (shells y subagentes con tiempo transcurrido en vivo) y **Tareas** (una lista de verificación con desplazamiento, estados y subtareas). El tiempo transcurrido usa la marca de tiempo de inicio de la fuente cuando está disponible, de otro modo el primer informe activo; se congela mientras esté desconectado. Las extensiones más antiguas sin marcas de tiempo muestran "Tiempo no disponible".

Las tareas de Pi Jar se restauran desde eventos de tarea completos en la rama activa de la sesión, incluidas listas mayores que su vista previa de resultado de herramienta. Otras extensiones de tareas pueden publicar capturas completas sin importar Companion:

```ts
pi.events.emit('companion:tasks', {
  sessionId: ctx.sessionManager.getSessionId(), // guards against late reports from another session
  items: [
    { id: 'review', title: 'Review changes', status: 'in_progress', activeForm: 'Reviewing changes' },
    { id: 'tests', title: 'Run tests', status: 'pending' }
  ]
});
```

Los estados son `pending`, `in_progress` o `completed`. Usa como máximo 50 elementos, IDs alfanuméricos/hífen cortos y un nivel de subtarea con los padres listados primero. La opción `details` proporciona contexto; `{ items: [] }` limpia la lista. Las capturas se guardan en la rama activa; las capturas malformadas y las IDs de sesión no coincidentes se ignoran. La salida arbitraria de la herramienta de tareas no se interpreta como una lista de tareas completa.

Los problemas de Git en el panel de Cambios (por ejemplo, una carpeta que no es un repositorio git) se muestran como un toast, nunca en la transcripción.

Notas de diseño:

- temas claro y oscuro con un valor por defecto del sistema, aplicados antes del primer renderizado para que no haya destello
- claymorfism: superficies sólidas con una sombra externa más un resaltado y un sombreado incrustado (sin desenfoque ni vidrio); los íconos pequeños son íconos de línea Lucide sobre pozos de clay elevados, el arte de características son renders 3D de clay de [3dicons](https://3dicons.co) (CC0)
- ámbar cálido sobre grafito o papel, coincidiendo con el logo; solo fuentes del sistema, por lo que nada se carga desde la red. highlight.js y Mermaid se cargan solo cuando una respuesta contiene código o un diagrama
- la ventana nunca se desplaza. La barra lateral, el contenido de la página, el feed de actividad, la lista de archivos, el diff, las insignias y las pestañas cada una se desplazan dentro de su propio contenedor, y el compositor y la barra de pestañas móvil permanecen en su lugar
- el shell respira suavemente mientras la sesión mostrada está trabajando, con una [animación de razonamiento](docs/thinking.webp) más lenta y un barrido suave de progreso en el encabezado móvil; se detiene cuando está inactivo o desconectado y respeta las preferencias de movimiento reducido
- el feed de actividad sigue la nueva salida y deja de seguir cuando haces desplazamiento hacia arriba ("Saltar al último" te trae de vuelta)
- PWA instalable: manifiesto con alcance limitado (scoped) con íconos PNG explícitos de 192×192 y 512×512 además de un ícono maskable, modo de visualización independiente (standalone), metadatos de pantalla de inicio de Apple, y un worker de servicio que solo cachea el shell público y los activos estáticos; el tráfico de API/sesión y las subidas nunca se cachéan
- logotipos de sección: los seis logotipos elegidos (Sesiones, Dispositivos, Automatizaciones, Salas, Federación, Ajustes) son SVG inline en los encabezados de sección, con tokens del tema para seguir la paleta — Automatizaciones en sus tres sitios y en el panel del Resumen; `automation-clay.svg` se retira. El hover de los botones primarios y el borde del textarea del prompt siguen también al tema (`--accent-hover` derivado del acento cuando el catálogo no lo trae; borde neutro con `color-mix` en vez del rosa fijo)
- móvil: barra de pestañas inferior (sólo iconos), márgenes de área segura (safe-area), objetivos táctiles de 44px, entradas de 16px (sin zoom de iOS), Enter inserta un salto de línea en teclados táctiles; el botón de ajustes conmuta y vuelve a la ruta anterior, el buscador de Sesiones ya no solapa la lupa, la cabecera de Salas pasa a dos líneas con sus cuatro acciones en una fila, Automatizaciones crece con la página, Federación conserva su copia en su fila con acciones sólo icono, y el indicador de conexión es sólo el punto en la barra superior (texto oculto para lectores de pantalla)
- accesibilidad: enlace de salto, anillos de enfoque visibles, controles y metadatos de tabla etiquetados, menús de sesión accesibles, regiones en vivo para el feed y las preguntas, soporte para movimiento reducido
- el semáforo de conexión (el punto de la barra lateral, la topbar y Acerca de) y las luces de pares usan colores fijos de semáforo — `#22c55e` verde, `#eab308` ámbar, `#ef4444` rojo, `#94a3b8` gris —, no tokens del tema; no cambian con la paleta
- el campo de puntos es el componente de Raksara, se carga cuando el navegador está inactivo, se pausa cuando está oculto y es estático con movimiento reducido. Se abre en la marca de Gentle Companion y luego se transforma a través de una computadora, un teléfono y un terminal
- soltar un archivo en cualquier lugar fuera de la zona de soltado de Archivos compartidos se ignora. Sin esto, el navegador intenta abrir el archivo por sí mismo (Firefox lo reporta como "may not load or link to file:///").

### Caché y actualizaciones

La interfaz se construye con `adapter-static` en modo SPA (`200.html` como respaldo) y se incorpora con `rust-embed`:

- `/_app/immutable/**` tiene hash de contenido y se sirve con `Cache-Control: public, max-age=31536000, immutable`
- el shell, `version.json` y los íconos se sirven con `no-cache` y un ETag fuerte, por lo que una recarga cuesta un 304 hasta que algo cambie
- las rutas de archivo desconocidas devuelven 404 en lugar del shell HTML, por lo que una pestaña desactualizada nunca analiza HTML como JavaScript
- la aplicación consulta (poll) `version.json` cada minuto; cuando se detecta una nueva compilación muestra un banner de recarga y la siguiente navegación carga la nueva versión
- las respuestas HTML incluyen una Content-Security-Policy del mismo origen y `X-Frame-Options: DENY`

Los archivos generados de `server/web-dist` no se cometen (commit). CI los construye una vez y cada compilación nativa incorpora el mismo bundle.

## Controles del navegador

La porción inicial soporta:

- varias sesiones en vivo de Gentle Shell
- prompt
- steer
- abort
- /plan
- git diff
- eventos de ciclo de vida/herramienta/mensaje en streaming
- peticiones ask-user de Companion
- subida/listado/eliminación de archivos temporales
- gestión de dispositivos asociados
- opt-in de control remoto por sesión

Deliberadamente no hay shell arbitrario, invocación de herramientas arbitraria ni API de sistema de archivos arbitraria.

## Ejecución local desde el código fuente

Usa esto solo cuando desarrollas Gentle Companion en sí mismo. Una instalación publicada no requiere estos pasos.

Requisitos: Node 22.19+ (coincidente con Gentle Shell 1.4.0) y Rust estable.

Clona el repositorio y luego:

    npm install
    npm run serve

`npm run serve` construye la interfaz Svelte integrada y inicia el daemon Rust en primer plano. Imprime:

      Gentle Companion v0.9.25

      Console          http://127.0.0.1:43721
      Paired devices   http://127.0.0.1:43722
      Pairing links    http://127.0.0.1:43722  (default, this computer only; set one in Settings)
      Data             ~/.pi/agent/gentle-companion  (0 paired)

Si ya hay un daemon en ejecución (por ejemplo, uno que una sesión de Gentle Shell inició automáticamente), `npm run serve` imprime su dirección de consola y sale en lugar de iniciar una segunda copia. Detén el que está en ejecución primero (`pkill -f gentle-companion-server`) si quieres que tu nueva compilación tome el control. Establece `RUST_LOG` (por ejemplo `RUST_LOG=debug`) para logs más detallados.

Las comprobaciones de tipos cubren la extensión (`tsc`) y la interfaz (`svelte-check`, las advertencias fallan):

    npm run check

Las pruebas cubren la retransmisión de preguntas, el inicio diferido por sesión y el comportamiento de apagar-remoto/habilitar (incluyendo un arnés de extensión/puente ejecutable), la validación de adjuntos y referencias de ruta, el agrupado/filtrado de archivos cambiados, la clasificación de errores del área de trabajo y la recuperación real de la conexión, las dimensiones del ícono de instalación y el aislamiento de la caché del worker de servicio (`node --test`), además del protocolo de cable del daemon, el archivado seguro de sesiones, la expiración de la asociación y el acotamiento de códigos, la política de origen, las reconexiones del puente y del dispositivo, la traversía de rutas, los límites de subida, la lista blanca de MIME, los permisos del archivo de estado y el aislamiento de múltiples sesiones (`cargo test`):

    npm test

Las regresiones opcionales del navegador se ejecutan con `npm run test:previews`. Como el generador de capturas, esto requiere Playwright con Chromium (o `PLAYWRIGHT` apuntando a su módulo y `CHROME` a un ejecutable de navegador). El script usa estado aislado y páginas externas simuladas (mock) para verificar los diseños de automatización móvil/escritorio, el aislamiento de HTML malicioso, el consentimiento del sitio web, las credenciales/revocación de dispositivos asociados, las peticiones de enlaces desactualizados y la restauración del enfoque. No usa conversaciones reales ni contacta a los sitios web de vista previa.

Los módulos de la interfaz importan código compartido a través de la importación de subruta `#lib/*` declarada en `ui/package.json` (SvelteKit 3 reemplazó `$lib`). Las importaciones de subruta no adivinan extensiones, por lo que siempre escribe el nombre de archivo completo: `#lib/format.ts`, `#lib/companion.svelte.ts`, `#lib/Icon.svelte`. `ui/tsconfig.json` extiende el `$app/tsconfig` generado por SvelteKit.

Luego, en otro shell, inicia Gentle Shell con la extensión desde este checkout:

    gentle-shell -e ./src/index.ts

Después de ejecutar `/companion`, la extensión detecta el daemon de desarrollo ya escuchando en el puerto 43721 y no lanza otro daemon.

Para trabajo de interfaz con recarga en vivo (hot-reload), mantén el daemon en ejecución y usa:

    npm run ui:dev

que proxyea /api y /ws al daemon en 43721.

Si inicias Gentle Shell desde el checkout sin ejecutar `npm run serve`, ejecutar `/companion` aún puede iniciar automáticamente una compilación local del daemon si existe una bajo `server/target/debug` o `server/target/release`. Para un trabajo de interfaz predecible, prefiere `npm run serve` en un terminal y `gentle-shell -e ./src/index.ts` en otro.

Para regenerar las capturas de pantalla del README desde sesiones de demostración (tu daemon en ejecución se deja solo; el daemon de demostración usa los puertos 43731/43732 y una carpeta de datos descartable):

    npm run ui:build && cargo build --release --manifest-path server/Cargo.toml
    node tools/screenshots.mjs

El generador también refresca las capturas de lista/detalle/historial/editor/resultados de automatización, de sesión automatizada y de [sugerencias de comandos slash](docs/slash-commands.webp). Escribe `/` en una sesión compartida para buscar sus comandos de extensión disponibles, skills y plantillas de prompt; usa ↑/↓ y Tab/Enter para elegir, luego envía cuando estés listo. Los comandos integrados solo de terminal y los nombres de herramientas comunes no se incluyen. Las sesiones de automatización solo de respuestas nunca exponen este selector.

Necesita Playwright y `cwebp`. Establece `PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs` si Playwright no está instalado en este repositorio, y `CHROME=/path/to/chrome` para usar un navegador existente.

Para probar el mismo comportamiento que una instalación publicada, detén cualquier daemon de desarrollo primero e instala el paquete normalmente:

    gentle-shell install npm:gentle-companion

Luego inicia Gentle Shell. El inicio de la extensión asegura que el daemon liberado esté disponible; usa `/remote-control` solo para las sesiones que quieras compartir.

## Liberaciones

El paquete lleva la palabra clave requerida `pi-package`, lo que hace que el paquete npm publicado sea elegible para su descubrimiento en la galería de paquetes de Pi (https://pi.dev/packages). El manifiesto también incluye palabras clave de descubrimiento enfocadas como `pi-extension`, `pi-coding-agent`, `remote-control` y `session-dashboard`. Los paquetes proporcionados por el host (@earendil-works/pi-coding-agent, typebox) son dependencias de pareja (peer), como exige Gentle Shell.

CI se ejecuta en cada push y en cada petición de pull (con Node 25), y también puede iniciarse a mano con workflow_dispatch. El flujo de liberación se dispara solo con una etiqueta `vX.Y.Z`, y `Publish client` es manual.


`npm run check:readme` (`tools/check-readme-version.mjs`) compara las afirmaciones de versión de README.md y README_es-ES.md con `package.json`; es una comprobación local e informativa de pretag, no un job de CI.

Antes de publicar, el flujo de trabajo requiere que X.Y.Z coincida tanto con package.json como con server/Cargo.toml. Luego ejecuta las comprobaciones de TypeScript y Rust, construye archivos nativos del daemon para Linux x86_64 y arm64, macOS arm64, macOS x86_64 y Windows x86_64, genera sumas de verificación SHA-256 y crea una liberación de GitHub.

Solo después de que exista la liberación de GitHub, la misma etiqueta publica gentle-companion en npm con procedencia (provenance) a través de la publicación confiable de npm (GitHub OIDC). No se requiere un NPM_TOKEN de larga vida. El publicador confiable debe apuntar al propietario de GitHub IAI-00-IAI, repositorio gentle-companion, flujo de trabajo release.yml. Las instalaciones por git no requieren credencial de npm.

Al cargar la extensión, Companion descarga `gentle-companion-server-<os>-<arch>` para su propia versión de paquete (`releases/download/v<version>/`) si es necesario, verifica `SHA256SUMS` y la versión del binario, y lo cachea bajo `~/.pi/agent/gentle-companion/bin/<version>/`. Las actualizaciones preparan el sustituto antes de detener con gracia el daemon más antiguo. Las instalaciones por git por delante de la liberación más reciente deben proporcionar una compilación local coincidente; las liberaciones faltantes nunca disparan una degradación o apagado.

## Límite de seguridad

El diseño sigue algunas reglas innegociables:

- las superficies de administración local y de dispositivos remotos usan puertos diferentes
- ambos escuchadores se vinculan a loopback
- solo el escuchador remoto debería estar detrás de un túnel
- las invitaciones de asociación son de uso único y caducan después de cinco minutos; los códigos cortos incorrectos se acotan
- los secretos de los dispositivos asociados se guardan solo como hashes SHA-256, en un archivo de estado 0600
- comprobaciones estrictas de Origin: la superficie de dispositivos asociados acepta actualizaciones de WebSocket y POST/DELETE solo desde su propia dirección de loopback, la URL pública o `GENTLE_COMPANION_ALLOWED_ORIGINS`, y rechaza cualquier Origin extranjero; la consola acepta solo su propio origen de loopback, por lo que una página web no puede operar Gentle Shell a través de ella
- los dispositivos remotos solo ven sesiones con remoteEnabled=true
- las subidas se colocan solo en sandboxes de sesión creados por el daemon, dentro del límite de tamaño y la lista blanca de MIME opcional
- la eliminación de archivos se basa en ID y se verifica el límite
- no hay un punto de extremo (endpoint) de shell genérico
- Gentle Shell sigue siendo la autoridad que realiza las acciones del agente

## Próximos hitos de endurecimiento

1. Agrega permisos de sesión por dispositivo además del opt-in de sesión.
2. Acota las colas de eventos del navegador por tanto el conteo de elementos como los bytes, descartando primero los deltas de baja prioridad.
3. Agrega límites de conteo/cuota de subidas por sesión.
4. Empaqueta binarios del daemon firmados/notarizados y la instalación del servicio para macOS/Linux/Windows.

## Cambios

Historial completo, una entrada por versión publicada: [CHANGELOG.md](CHANGELOG.md).

**Nuevo en 0.9.25:** **ruta preferida en el cliente y el daemon del host como gateway de salas federadas**. El popover del semáforo de conexión (Acerca de) gana un bloque **Ruta preferida**: **Automática** por defecto más una opción por ruta activa con su detalle (URL o addr:puerto), chips **en uso** y **sin respuesta**, aviso ámbar cuando cae a otra ruta y pista de origen permitido si un origen se rechaza. La preferencia es por dispositivo en `localStorage` (`gentle-companion-preferred-route`), ordenada Directa → TLS → Tailcat → Portal → SSH, y `auto` mantiene directo-primero; el sondeo espera 3 s en directa y 30 s en túnel. El daemon expone `routes` en `GET /api/context` (local siempre; remoto solo con Bearer, `[]` sin token), `sshStatus.url`/`portalStatus.url` en la superficie remota solo con Bearer, `GET /api/health` (`ok`/`version`/`build`) en ambas superficies, CORS por allowlist exacta en la superficie de dispositivos con preflight `OPTIONS` (204; 403 sin cabeceras CORS para un origen ajeno), y la CSP de la shell permite rutas de otro origen (`connect-src 'self' https: http: https://tailcat.dev https://*.ipn.dev ws: wss:`). La opción TLS muestra una nota cuando el navegador debe confiar en un certificado autofirmado, con enlace **Descargar certificado** a `<origen>/cert.pem`. **F5 — gateway del daemon del host sin sesión Pi**: Ajustes → Salas gana un bloque **Gateway** con modo `auto|pi|daemon` (por defecto `auto`: gana el gateway Pi si hay una sesión Pi viva que lo anuncie; si no, el daemon; el operador puede fijar cualquiera), el operador del gateway (`intercomGatewayOperator`, por defecto `companion`), la sesión del gateway (`intercomGatewaySession`, por defecto `companion-gateway`, distinta de la sesión federada), los pares permitidos (`intercomGatewayPeers`, fp8 únicos) y una luz de estado (`gatewayActive`, `gatewayError`, `gatewayAppliedBy`: aplicando / en pausa por gateway Pi / error verbatim). El daemon actúa como gateway (sesión virtual, inbox, un worker que aplica sobres con `onBehalfOf` vía `gentle-intercom room gateway-apply`, réplica a participantes `@fed:` y cola de respuestas no entregadas); un gateway Pi vivo sigue funcionando como hasta ahora y en `auto` el daemon cede si hay un admin Pi conectado. Los binarios vendored están documentados y son comprobables (`vendor-manifest.sha256`, los dos README vendor, `npm run check:vendors`). Interno: el daemon maneja SIGTERM/SIGINT (cierre ordenado; los hijos tailcat/portal/ssh/voz se paran con él, sin tailcat huérfano tras `systemctl stop`), `knowledge:check` está en 0 y la suite Rust está estabilizada (lock de entorno entre tests).

**En 0.9.24:** **logotipos de sección, enlaces salientes y adjuntos en salas**. Los seis logotipos elegidos (Sesiones, Dispositivos, Automatizaciones, Salas, Federación, Ajustes) son SVG inline en los encabezados con tokens del tema — Automatizaciones en sus tres sitios y en el panel del Resumen; `automation-clay.svg` se retira. El encabezado de Federación queda alineado como los demás; el resumen de Sesiones cuenta también las federadas («Mostrando N de M sesiones locales y X de Y federadas»); el hover de los botones primarios y el borde del textarea del prompt siguen al tema (`--accent-hover` derivado del acento cuando el catálogo no lo trae, borde neutro con `color-mix` en vez del rosa fijo). El diálogo **Enlaces** de Salas separa **Entrantes** y **Salientes** (las salientes con **Quitar**, que hace unlink en la sala destino); el compositor pone tipo/responde a/tema/sustituye a/base en la línea de Enviar, con el micrófono de voz y un botón de **adjuntar** (sólo salas locales) — adjuntos de texto, máximo 5, 64 KiB cada uno y 200 KiB en total, sha256, como chips y tarjeta plegable en la entrada; las federadas rechazan adjuntos (400) y los errores llegan tal cual, con los topes validados en la UI y en el daemon. El feed de la sala se desplaza dentro del panel con el compositor fijo al pie, un **Saltar a lo más reciente** flotante sobre el feed, el encabezado del panel en una fila (Salas + sala + miembros + acciones) y bordes redondeados abajo; los paneles de Salas y Automatizaciones llenan el espacio de la página. Móvil: el botón de ajustes conmuta y vuelve a la ruta anterior, el buscador de Sesiones ya no solapa la lupa, la cabecera de Salas pasa a dos líneas con sus cuatro acciones en una fila, Automatizaciones crece con la página, Federación conserva su copia en su fila y acciones sólo icono, la barra inferior de secciones es sólo iconos y el indicador de conexión es sólo el punto en la barra superior (texto oculto para lectores de pantalla).

**En 0.9.23:** **salas federadas y ajustes de pasarela**. Ajustes → Salas añade `intercomFederatedSession` (por defecto `companion`, 1-64 de letras, dígitos, `-` o `_`, sin colisionar con una sesión Pi viva) e `intercomGateways` (`<gatewaySessionId>@fed:<fp8>`, en minúsculas, sin duplicados). La página Salas lista las salas federadas agrupadas por pasarela (`GET /api/rooms?include=federated`, chip **federada**), mantiene el error de una pasarela desconectada tal cual sin ocultar las salas locales y recuerda por operador las salas vistas por esa pasarela, listadas bajo el error con chip **sin conexión** incluso cuando la pasarela responde `ok: false, rooms: []`. Una sala federada abierta guarda su `host` (chip en el título, todas las llamadas), una respuesta en caché pasa a **Copia sin conexión (caché)**, el compositor escribe hacia el host (autor `<operador>@fed:<fp8>`), la ACL y los enlaces federados los edita el operador federado, un `queued` 202 muestra **En cola para `<host>`…** sin entrar en el registro, y **Cola** / **Reenviar ahora** gobiernan el buzón de salida (`flush` → `{sent, kept, refused}`; lo que está sin conexión queda en `kept` y pasa a `sent` al volver la pasarela). Errores: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504. F1-F4 requieren una sesión Pi pasarela viva que sea admin de la sala en el host; el daemon de Companion no necesita Pi en su máquina (una pasarela daemon sin Pi, F5, no está disponible). Cuando falta el socket del broker de intercom el daemon lo arranca con `gentle-intercom ensure-broker` (`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`); `intercom.available` es true siempre que la CLI se resuelve, un nodo sin sesiones Pi muestra una lista vacía en vez de 503, y el mensaje de ausencia ahora dice «No se encontró la CLI de gentle-intercom…». El semáforo de conexión (barra lateral, topbar, Acerca de) y las luces de pares usan colores fijos de semáforo (`#22c55e`, `#eab308`, `#ef4444`, `#94a3b8`) y ya no siguen la paleta del tema.

**En 0.9.22:** **salas**. La consola gana una página **Salas** (`/rooms`, en la navegación de consola y dispositivos asociados, no solo de administración): la lista de salas se pliega desde el título con insignia de no leídas, y cada sala es un panel con cabecera de tres áreas y un registro de tarjetas por tipo de entrada — mensaje, propuesta, decisión — con tema, responde a, base, sustituye a (tachado), `vía #sala`, cargar anteriores / saltar a lo reciente, y un aviso al registrar una decisión. El compositor elige tipo, tema, responde a, sustituye a y base; **Nueva sala** la crea en el primer join (operador como admin) y **Participantes** gestiona la ACL (`read | comment | propose | decide | admin`; solo los admin la cambian, el último admin está protegido con `room_last_admin`). El operador se configura en **Ajustes → Salas** (`intercomOperators` / `intercomOperator`, por defecto `companion`). El daemon mueve gentle-intercom con `gentle-intercom room … --name <operador> --json` (contrato en `docs/rooms-cli-contract.md` de gentle-intercom) y expone `/api/rooms*`; el acceso es la ACL de cada sala por operador, con `rooms.update` por el WebSocket y un poller de 8 s. Las entradas se firman `operador · consola` u `operador · vía <dispositivo>` (`RoomEntry.via`; las peticiones de dispositivo pasan `--via-device`, el cuerpo no puede falsear `via`). El compositor ofrece **entrada por voz** cuando el modelo Parakeet/sherpa-onnx está instalado: grabación en el navegador con WebAudio (hasta 60 s, Esc cancela) subida como PCM de 16 kHz a `POST /api/voice/transcribe`, transcripción insertada en el borrador sin enviar, y un helper persistente mantiene el modelo cargado (~7 s la primera, ~2 s después frente a ~19 s antes). Las salas federadas aún no se listan. Los enlaces locales de sala (solo admin, incluso listar) y el apagado por inactividad del helper de voz (`voiceHelperIdleSeconds`, apagado por defecto) completan el lote.

**En 0.9.21:** **traspaso a TUI**. Una sesión gestionada puede volver a una terminal real: `POST /api/sessions/{id}/handoff` (solo consola local; un dispositivo asociado recibe 403) para el proceso RPC limpiamente, libera `session.managed` y su lock, y devuelve `{sessionId, outcome: "handed_off", command: "gentle-shell --session <ruta>", cwd, name?}` (rechazos `409 not_managed`, `409 process_alive`, `404 not_found`, `404 no_session_file`, `502 terminate_failed`, `400 bad_request`). El menú del detalle de sesión ofrece **Abrir en TUI** cuando la sesión es gestionada y la consola es local: pide confirmación, muestra el comando y el cwd con botón de copiar, y al cerrar esa TUI la sesión queda `ended` y se puede reanudar. Las capacidades del dispositivo son en caliente: lee su `sessionsCreate` y `allowHeadlessSessions` en `/api/context` al arrancar y el daemon le manda un `resync` dirigido cuando cambian, así **Reactivar / Terminar / Nueva sesión** se habilitan o deshabilitan sin recargar; el motivo por el que un dispositivo no puede abrir o reanudar sesiones es un aviso a ancho completo debajo del encabezado de Sesiones.

**En 0.9.20:** **ciclo de vida de la sesión**. Las sesiones publican uno de seis estados — `active`, `idle`, `sharing_off`, `reconnecting`, `disconnected_live`, `ended` — y solo `ended` bloquea o archiva; un WebSocket perdido más de 30 segundos con Pi vivo es `disconnected_live`, no una sesión terminada. Una sesión dormida `sharing_off` puede **reactivarse** desde la consola (`POST /api/sessions/{id}/reactivate`: sesión RPC headless con `GENTLE_COMPANION_SHARE=1`, guarda de pid + lockfile, `maxManagedSessions`), una gestionada **terminarse** (`POST /api/sessions/{id}/terminate`), y las gestionadas se reanudan solas tras reiniciar el daemon (`session.managed` en el snapshot; `allowHeadlessSessions` apagado por defecto, `dialogTimeoutSeconds` 600, 0 lo desactiva). Un cliente puede crear una **sesión nueva** con `POST /api/sessions {cwd, name?, model?, prompt?}` dentro de `sessionRoots` (vacía = desactivado), `maxManagedSessions` (4) y la capacidad por dispositivo `sessionsCreate`. El **acceso por dispositivo a cada sesión** (`GET/PUT /api/sessions/{id}/devices`: `all` o dispositivos seleccionados; vacío = solo consola) cubre rutas de dispositivo, WebSockets y tokens del puente (404 si se deniega; `session.removed` al revocar; resync al conceder). El **canvas de diseño** se dibuja integrado en la vista previa del puente en vez de en otra pestaña (sin `frame-ancestors` en la CSP del puente, el sandbox sigue; el shim sobrevive a `replaceState`), las notificaciones de comandos de extensión llegan al feed como entrada **Command** (`command.notice`), el daemon y el puente negocian la capacidad `settings` para que los puentes viejos sigan funcionando y un mensaje desconocido no rompa el socket, `/reload` ya no marca la sesión como `ended`, la interfaz en español es neutra (`tú`, sin voseo), y `npm run check:readme` compara las versiones de los READMEs con `package.json` antes de etiquetar.

**En 0.9.19:** el directorio de datos de Companion pasa a ser `gentle-companion` (se mueve desde `pi-companion` en el primer arranque, anunciándolo) y las variables de entorno se renombran a `GENTLE_COMPANION_*` — el nombre viejo `PI_COMPANION_*` se sigue leyendo con un aviso. La unidad de systemd, el LaunchAgent de macOS y la tarea de Windows llevan también el nombre nuevo. El servicio de fondo por usuario es ahora una elección explícita (`GENTLE_COMPANION_SERVICE=1`) y se retira con `/companion uninstall [--purge]`; las peticiones de cuota están apagadas salvo que se ponga `GENTLE_COMPANION_QUOTAS=1`; una automatización que ejecuta comandos pide el token de confirmación (`GENTLE_COMPANION_AUTOMATION_TOKEN`, enviado como `X-Companion-Automation-Token`). El daemon de Linux ARM64 también se construye y se publica — cinco objetivos — y la extensión conoce el nombre de su asset. Ajustes → Túnel añade dos formas más de salir: el **túnel portal** (relay propio, TLS terminando en nuestro lado) y el **túnel SSH inverso** (`ssh -R`), con la guía del operador en `docs/connection-methods-guide_es-ES.md` y el plan detrás en `docs/connection-methods_es-ES.md`. CI corre en cada push y petición de pull. Además: la hoja de preguntas flota y habla español, el chip de modelo abre un selector con búsqueda, la paleta se puede personalizar, y el oyente TLS reintenta y dice por qué no está corriendo.

**En 0.9.13:** lo que ha traído la línea 0.9 desde la 0.9.0. Un turno en marcha se puede detener con Esc o desde el control junto al trío — un peer compartido con `write` también puede pararlo, y el registro dice quién lo hizo. El **trabajo en segundo plano** lee la instantánea de escritorio de Gentle Shell y conserva en pestañas lo detenido. La fila de una sesión **federada** muestra el semáforo del peer y cuándo otra máquina espera tu respuesta, el historial federado retrocede por páginas, y las respuestas llevan la sesión del emisor como dirección de vuelta. La consola remota puede teclear el **código de autorización** que pide el servidor, y solo un rechazo de credencial desempareja el dispositivo. La **densidad** es un modo compacto para toda la consola. Un socket de Pi perdido entra en una ventana de gracia para reconectar en vez de pararse; el daemon prefiere el binario release al de depuración; un prompt federado está limitado a 32 KiB y se nombra el campo cuando se rechaza; y la lista de preguntas pendientes marca la lista obsoleta como obsoleta. El código también compila en Windows.

**En 0.9.6:** la cabecera de la sesión, junto al título, deja elegir el **modelo**, el **esfuerzo de pensamiento** y el **modo de permiso** — normal, auto, YOLO o super-YOLO.

**En 0.9.0:** **federación entre servidores Companion.** Dos daemons se emparejan con una invitación, y cada lado decide qué puede hacer el otro — por peer y por sesión. Una sesión compartida con `write` aparece y se opera como una propia; con `read` se ve y nada más. Ver [Federación](#federación).

**En 0.8.0:** una barra lateral colapsable que se abre desde el título, una paleta plum/rose con un juego de iconos opacos, las previsualizaciones del bridge abiertas en el navegador con un clic, y un mensaje retenido mientras el agente responde — recuperable con Alt+Izquierda.

**En 0.7.0:** HTTPS opcional, para que el cliente se pueda instalar como aplicación, y un host estático público donde servirlo. La superficie i18n completa y el panel de contabilidad.

**En 0.6.0:** el **cliente tailcat** es ahora de primera clase — el propio daemon sirve la UI completa de Companion, un teléfono se empareja por QR (o un enlace copiable) y el cliente prefiere el camino directo por LAN, recurriendo al túnel tailcat (el cliente WASM de tailcat) cuando el daemon no es alcanzable así. El daemon también sirve su superficie de dispositivo en un espejo loopback mientras el túnel está activo, porque `tailcat serve` siempre reenvía a loopback. La página estática de [`bridge/`](bridge/README_es-ES.md) queda como arnés de pruebas manual. Ver [bridge/README_es-ES.md](bridge/README_es-ES.md).

**En 0.4.3:** Companion pasó a ser un puente hacia el ordenador que ejecuta Gentle Shell. Los enlaces y el `code` en línea que escribe el agente pueden abrir **servidores localhost** (`http://localhost:3000`) en un marco aislado (sandbox) retransmitido por el daemon, y los **archivos** que menciona el agente (rutas, enlaces `file://`) pueden recuperarse, verse en vista previa o descargarse en el dispositivo. Cada apertura o recuperación pide antes; los archivos se limitan al directorio de trabajo de la sesión y a las carpetas temporales de Companion de esa sesión; los archivos que se parecen a credenciales se omiten (best-effort). Puedes desactivar todo el puente en **Configuración → Puente**. Ver [Puente de Companion](#puente-de-companion).

**0.3.16:** El endurecimiento de compatibilidad con Gentle Shell 1.4.0 mantiene las sesiones activas durante el inicio y los reintentos automáticos, coloca en cola de forma segura las peticiones remotas durante ejecuciones ocupadas y evita que las respuestas de automatización canceladas o truncadas se reporten como exitosas. La cobertura de pruebas de regresión ahora incluye diálogos retransmitidos superpuestos. Los controles de desarrollo usan Gentle Shell 1.4.0. Los detalles de automatización rediseñados distinguen las ejecuciones manuales de las programaciones activas/pausadas y explican el manejo de fallas. Los enlaces de agente y los informes compartidos ofrecen vistas previas con sandbox de opt-in sin un controlador del navegador del host ni un proxy de URL.

**0.3.13:** Cambios se limita a las ediciones registradas en la sesión y a los archivos de subagente de Pi Jar aplicados, con controles compactos de revisión móvil. El menú de la sesión incluye trabajo de fondo con temporizadores transcurridos y una ventana emergente de Tareas con desplazamiento para Pi Jar y extensiones compatibles. Las páginas de error con estilo claymorfism ofrecen acciones seguras de recuperación y explican las descargas de páginas fallidas.

**0.3.12:** Revisa Cambios un archivo a la vez con un selector de archivos y controles de anterior/siguiente; el inventario completo de archivos sigue siendo visible incluso cuando las vistas previas están limitadas. Las automatizaciones admiten la selección de zonas horarias IANA, los cambios de hora de verano y la próxima ejecución programada. Asocia dispositivos desde el terminal con `npm run --silent pair`. Configuración acumula los tokens observados semanalmente y el costo estimado a través de las sesiones retenidas, manteniendo las capturas de límites de la cuenta por separado.

**0.3.11:** Cambios incluye la selección de worktree, los conteos de ramas y archivos, y vistas previas de archivos nuevos. Las capturas de uso por proveedor sobreviven a sesiones cerradas y archivadas y a reinicios del daemon, con etiquetas de cuota precisas. Las insignias de trabajo de fondo de Clay abren las listas de shell/subagente, y las fases de automatización abren diagramas de flujo con desplazamiento que muestran las rutas de falla y reintento.

**0.3.10:** La salida del shell usa una sola sección plegada de salida completa sin una vista previa duplicada, con controles de expandir/plegar más grandes. Las sesiones muestran conteos compactos de los shells de fondo en ejecución reportados y los subagentes activos.

**0.3.9:** Los títulos de sesión escritos por el modelo se guardan en el archivo de la sesión (clavados por un hash del prompt, no por el prompt en sí), por lo que reanudar o recargar una sesión muestra el mismo título sin volver a pedirle al modelo.

**0.3.8:** El feed de la sesión es más fácil de escanear: las llamadas al shell muestran un resumen de una línea para humanos ("Revisar git status, Ejecutar pruebas +1 más") en lugar del script crudo, mientras que la salida permanece intacta. El razonamiento del agente se renderiza como Markdown con un estado animado en vivo y "Pensó durante Ns" una vez terminado. Las sesiones sin nombre reciben un título corto que resume el primer prompt, inferido por el propio modelo de la sesión mientras se comparte, con una caída local instantánea.

Cuando una sesión se comparte, Companion obtiene el uso de las suscripciones de OpenAI Codex y Anthropic a través del resolutor OAuth existente de Gentle Shell, de forma independiente por proveedor, con caché de cinco minutos y retrocedimiento ante fallas. Las credenciales nunca se envían al navegador ni se guardan en el daemon. Las cuentas con clave de API y los proveedores no soportados no tienen búsqueda de suscripción integrada; las extensiones aún pueden publicar el contrato neutral de telemetría. Las fallas de límite de tasa, cuota y autenticación del proveedor se muestran en el feed de actividad con guías seguras de remediación en lugar de cargas crudas del proveedor.

La búsqueda por nombre de archivo no distingue mayúsculas de minúsculas. Las nuevas subidas del navegador se marcan como **Tú**; las subidas locales del agente pueden declarar **Agente** enviando una petición POST a `/api/sessions/{session_id}/files?source=agent`. Esta consulta se honra solo en el punto de administración local; las subidas remotas siempre permanecen como subidas de usuario. Los archivos más antiguos sin origen se muestran como **Desconocido**. Las insignias de origen describen el origen de la subida, no la autoría del contenido del archivo.

**0.3.2:** tablas de automatizaciones y de historial de ejecución responsivas, insignias de estado con esquinas redondeadas, encabezados con iconos de clay que coinciden, y un área de trabajo de automatización de una sola columna con controles de ancho completo para móvil. **Editar automatización** hace desplazamiento hasta el editor en línea y lo enfoca. Arrastra para actualizar General, Sesiones, Automatizaciones o Configuración, con un gesto; los ajustes no guardados permanecen intactos. La guía de la política de cámara ahora explica la configuración del proxy HTTPS. Se conservan los resultados enriquecidos existentes, la edición de trabajos en etapa, los reintentos opcionales y las sesiones de automatización solo de respuestas. Ver [automatizaciones](docs/automations.md) / [es-ES](docs/automations_es-ES.md).

> Fork de [pi-companion](https://github.com/ygrip/pi-companion), adaptado para Gentle Shell. Este repositorio se encuentra en [IAI-00-IAI/gentle-companion](https://github.com/IAI-00-IAI/gentle-companion).

## Licencia

Este fork se distribuye bajo la GNU Affero General Public License, versión 3.0, tal como se especifica en [LICENSE](LICENSE). El código heredado del proyecto original [pi-companion](https://github.com/ygrip/pi-companion) se proporciona bajo su licencia MIT; los archivos originales conservan sus avisos de licencia, y el texto original de la licencia se conserva en [LICENSE-MIT](LICENSE-MIT).

La función opcional de túnel usa [Tailcat](https://tailscale.com/products/tailcat), que se encuentra bajo la **licencia BSD 3-Clause**; el texto completo está disponible en [THIRD-PARTY-LICENSES_es-ES.md](THIRD-PARTY-LICENSES_es-ES.md).

---
type: Subsystem
title: Salas de intercom
description: La página /rooms de Companion y sus endpoints /api/rooms*, la identidad de operador con la que llama a la CLI de salas de gentle-intercom, las actualizaciones en vivo, la atribución y el mapa de errores.
tags: [subsystem, rooms, intercom, rooms-v1, operator, acl, links]
status: current
generated: { by: agent:SOFY, at: 2026-12-24 }
sources:
  - id: intercom-rooms-rs
    resource: server/src/intercom_rooms.rs
    title: Resolución de la CLI, el mutex de salas, los handlers /api/rooms*, el mapa de errores y el poller de 8 s
  - id: main-routes
    resource: server/src/main.rs
    title: Rutas /api/rooms locales y de dispositivo (alrededor de 3566 y 3717) y la señal intercom.update (5601)
  - id: config-rs
    resource: server/src/config.rs
    title: Ajustes intercomOperators / intercomOperator (161-182)
  - id: rooms-ui
    resource: ui/src/routes/rooms/+page.svelte
    title: "La página /rooms (F1-F4): lista de salas, registro, compositor, participantes, enlaces"
  - id: rooms-lib
    resource: ui/src/lib/rooms.ts
    title: Contrato del cliente, formas y estado derivado de la página de salas
  - id: cli-contract
    resource: gentle-intercom/docs/rooms-cli-contract.md
    title: El contrato de la CLI de salas de gentle-intercom que habla este daemon (formas JSON, códigos de salida, errores)
---

# Salas de intercom

Companion muestra las **salas** de Gentle Intercom (`rooms-v1`) sin leer los ficheros del broker ni hablar por su socket: el daemon ejecuta la CLI de operador de gentle-intercom de una vez — `gentle-intercom room … --name <operador> --json` — y normaliza su JSON. El contrato completo de la CLI (formas, códigos de salida, códigos de error, paginación, límites de federación) vive en `docs/rooms-cli-contract.md` de gentle-intercom.

## Identidad de operador

- Ajustes `intercomOperators` (lista de nombres) e `intercomOperator` (el activo), por defecto `companion` (`server/src/config.rs:161-182`), validados por `validate_operators`: nombres `[A-Za-z0-9._-]{1,64}`, sin duplicados y el activo dentro de la lista.
- Cualquier petición `/api/rooms*` acepta `?operator=<nombre>`: tiene que ser un operador configurado (`400 operator_not_configured` si no); ausente significa el activo.
- El nombre del operador es también el id estable de sesión de la CLI, y el broker rechaza un segundo proceso vivo con el mismo nombre — por eso toda invocación de salas pasa por `AppState::intercom_lock` (un mutex para todos los operadores).
- `/api/context` expone `intercom: { available, operators, defaultOperator }`; `available` es verdadero siempre que la CLI se resuelve. Cuando falta el socket del broker de intercom el daemon ejecuta primero `gentle-intercom ensure-broker --json --timeout-ms 10000` (variable del hijo `GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS=300000`), así que un nodo sin sesiones Pi responde una lista de salas vacía en vez de 503. Si ninguna CLI se resuelve, la página dice que no se encontró la CLI de gentle-intercom en este equipo; las llamadas de salas siguen respondiendo `503 intercom_unavailable`.
- **Ajustes → Salas** edita esos mismos dos valores desde la consola: la lista de operadores (añadir/quitar, validados `[A-Za-z0-9._-]{1,64}`, sin duplicados y nunca vacía) y el operador por defecto (un select sobre la lista), la sesión federada `intercomFederatedSession` (por defecto `companion`, `[A-Za-z0-9_-]{1,64}`, sin colisión con una sesión Pi viva → 409 `federated_session_conflict`) y las pasarelas `intercomGateways` (`<gatewaySessionId>@fed:<fp8>`, en minúsculas, sin duplicados). Al guardar se emite `intercom.update`, así que el selector de operador activo y la lista de participantes conocidos se refrescan. Un operador es una identidad, no una credencial: solo lee o escribe una sala si está en la ACL de esa sala.

## Resolución de la CLI, entorno y timeout

Orden (`resolve_cli`): `GENTLE_INTERCOM_CLI` (puesto pero irresoluble es autoritativo — sin reserva silenciosa), después la instalación en el home de agente (`<agent>/npm/node_modules/.bin/gentle-intercom`, o `<agent>/npm/node_modules/gentle-intercom/src/cli.mjs`), después `gentle-intercom` en `PATH`.
El hijo recibe `PI_CODING_AGENT_DIR` solo si Companion lo tiene configurado explícitamente; si no, se quita para que la CLI use su propio valor por defecto (`~/.gentle-shell/agent`).
Cada llamada tiene 8 segundos de timeout (`CLI_TIMEOUT`); pasado, la respuesta es `504 intercom_timeout`.

## Endpoints

Montados en los dos routers — consola local (`server/src/main.rs:3566-3582`) y dispositivos asociados (`:3717-3733`) — con handlers idénticos; el lado de dispositivo autentica primero al dispositivo.

| Método | Ruta | Para qué |
| --- | --- | --- |
| GET | `/api/rooms` | lista las salas que el operador puede ver |
| GET | `/api/rooms/{room}/entries?since&limit` | lee el registro a partir de un seq |
| POST | `/api/rooms/{room}/entries` | añade una entrada: `{kind: "message"\|"proposal"\|"decision", text, topic?, replyTo?, basis?, supersedes?, noWake?}` |
| POST | `/api/rooms/{room}/join` | unirse (el primer join crea la sala con el operador como admin) |
| POST | `/api/rooms/{room}/leave` | salir |
| GET/PUT | `/api/rooms/{room}/acl` | leer o cambiar la ACL (`{action: "grant"\|"revoke", …}`) |
| GET/PUT | `/api/rooms/{room}/links` | leer o cambiar los enlaces locales (`{action: "link"\|"unlink", …}`) |

Las entradas responden `201 {room, seq, entry, entryId}`. Validación del cuerpo: `topic` solo en propuesta (obligatorio) y decisión; `basis`/`supersedes` solo en decisión; `noWake` solo en mensaje.

## Participantes de la ACL y resolución

Una entrada de ACL es una identidad de participante: el UUID largo de la sesión, el nombre completo de la sesión o su alias (sin distinguir mayúsculas), un nombre de operador (por ejemplo `companion`), o `<id>@fed:<fp8>` para un participante federado. Un id corto de 8 hex no vale. `grant` no valida que exista — una entrada mal escrita no da acceso a nadie hasta que ese nombre o id exista (revócala si fue un error); no hay cajón comodín `human`, y renombrar una sesión invalida una entrada concedida por su nombre viejo.

`GET/PUT /api/rooms/{room}/acl` responde `{room, acl: [{participant, level, resolved?}], warning?}`: el broker resuelve cada fila en `resolved` (`connected` con name/sessionId, `offline`, `federated`, `link`, `unknown`). La interfaz pinta un chip de estado (`conectado como …` / `offline` / `federado` / `enlace` / `desconocido`) y un chip de tipo (operador / sesión / federado / externo), y el selector **Participante conocido** lista los operadores configurados y las sesiones conocidas más `Otro…` para pegar un id. Conceder a un participante desconocido responde `200` con el `warning` de nivel superior (ámbar, no bloqueante, reenviado verbatim); revoke y GET no llevan aviso.

## Atribución (`via`)

La entrada de un dispositivo asociado la firma el daemon: el id autenticado del dispositivo se resuelve a su nombre y viaja a la CLI como `--via-device <nombre>`; la consola no manda `via`. Un cuerpo que traiga `via` se rechaza (`400 "via is set by the daemon from the authenticated device."`). El broker persiste `entry.via = { device? }` (`room-via-v1`): es atribución, no autenticación.

## Actualizaciones en vivo

- Cada mutación correcta emite `{type: "rooms.update"}` por el WebSocket — solo señal, sin contenido.
- Un poller de fondo (`poll_loop`) corre cada 8 s (`POLL_INTERVAL`), solo mientras hay al menos un socket de navegador conectado; `poll_once` compara el `lastSeq` por sala de cada operador y emite `rooms.update` si algo cambió.
- `intercom.update` se emite cuando cambian los ajustes del operador de intercom (`main.rs:5601`).

## Errores

Los errores de salas de la CLI se convierten en un estado HTTP y un `outcome`, y el mensaje de la CLI se reenvía **tal cual** (`{outcome, message, code?, reason?}`, donde `message` es el `error` de la CLI):

| Código CLI | HTTP | outcome |
| --- | --- | --- |
| `E_ROOM_FORBIDDEN` | 403 | `room_forbidden` |
| `E_ROOM_NOT_FOUND` | 404 | `room_not_found` |
| `E_ROOM_INVALID`, `E_ROOM_REF`, `E_USAGE`, `E_INVALID` | 400 | `room_invalid` |
| `E_ROOM_DUPLICATE` | 409 | `room_duplicate` |
| `E_ROOM_LAST_ADMIN` | 409 | `room_last_admin` |
| `E_ROOM_REFUSED` | 409 | `room_refused` |
| `E_ROOM_UNSUPPORTED` | 501 | `room_unsupported` |
| `E_CONNECTION` (o CLI que no se resuelve) | 503 | `intercom_unavailable` |
| timeout / no se puede arrancar o leer la CLI | 504 `intercom_timeout` / 502 `intercom_failed` | |

## Interfaz (`/rooms`)

La página de Salas (`ui/src/routes/rooms/+page.svelte`, estado en `ui/src/lib/rooms.ts`) está en la navegación de la consola local y de los dispositivos asociados:

- **Lista de salas**: se pliega desde el título con insignia de no leídas; un panel que llena la altura disponible — cabecera en una fila (Salas, sala, miembros, acciones), el registro desplazándose dentro con un **Saltar a lo más reciente** flotante, bordes redondeados abajo, compositor fijo al pie.
- **Registro**: tarjetas por tipo (mensaje / propuesta / decisión) con tema, responde a, base, sustituye a (tachado), `via` y `vía #sala`; cargar anteriores / saltar a lo reciente; aviso al registrar una decisión.
- **Compositor**: tipo, tema, responde a, sustituye a y base en la línea de Enviar; **Nueva sala**, **Salir** y **Participantes** (niveles de ACL `read | comment | propose | decide | admin`; solo un admin cambia un nivel o concede/revoca).
- **Adjuntos** (solo salas locales): archivos o fragmentos de texto — máximo 5, `content` ≤ 64 KiB (65536 bytes UTF-8) cada uno, ≤ 200 KiB (204800 bytes) en total, `name` 1-200 caracteres, `language` ≤ 64, `sha256` — mostrados como chips y como tarjeta plegable en la entrada; el daemon valida los mismos topes (`parse_attachments`) y escribe un JSON temporal que pasa como `--attachments-file`; las salas federadas los rechazan (400).
- **Enlaces** (salas locales): la cabecera de la sala abre el diálogo de enlaces con **Entrantes** (`from`, nivel `comment|propose|decide`, filtros `kinds`/`topics`, Enlazar / Quitar enlace) y **Salientes** (las salas a las que esta reenvía, **Quitar** hace unlink en la sala destino); `GET /api/rooms/{room}/links` añade `outgoing` desde `room links --outgoing` (`room-links-outgoing-v1`). Toda operación de enlaces, listar incluido, necesita **admin** (`E_ROOM_FORBIDDEN` si no).
- **Selector de operador**: alimentado por `/api/context` (`operators`, `defaultOperator`).
- **Voz**: el micrófono del compositor aparece solo si `/api/voice/status` dice `installed: true` — ver [Voz](voice_es-ES.md).

**Salas federadas**: configuradas en **Ajustes → Salas** (`intercomFederatedSession` e `intercomGateways`), la página lista las salas federadas agrupadas por pasarela con `GET /api/rooms?include=federated` (chip **federada**). Una pasarela desconectada conserva su error tal cual sin ocultar las salas locales; las salas vistas por última vez a través de esa pasarela se recuerdan por operador y se listan bajo el error con chip **sin conexión**, incluso cuando la pasarela responde `ok: false, rooms: []`. Una sala federada abierta guarda su `host` (chip en el título, todas las llamadas; las respuestas en caché se etiquetan **Copia sin conexión (caché)**), el compositor escribe hacia el host (autor `<operador>@fed:<fp8>`), la ACL y los enlaces los edita el operador federado, y un `queued` 202 muestra **En cola para `<host>`…** sin entrar en el registro; **Cola** / **Reenviar ahora** gobiernan el buzón de salida (`flush` → `{sent, kept, refused}`). Errores: `gateway_not_configured` 400, `federated_session_conflict` 409, `room_host_offline` 503, `room_timeout` 504. F1-F4 requieren una sesión Pi pasarela viva que sea admin de la sala en el host; F5 añade la pasarela en el propio daemon del host (siguiente sección), así que tampoco ahí hace falta Pi. No hay un 403 general sobre salas — el acceso lo decide por sala la ACL del broker para el operador elegido, y el daemon reenvía lo que conteste la CLI.

## Relacionados

- [Protocolo](protocol_es-ES.md) — `rooms.update`, `intercom.update`, `settings.update` en el WS del navegador
- [Interfaz](ui_es-ES.md) — rutas y estado de conexión
- [Voz](voice_es-ES.md) — el micrófono del compositor y `/api/voice/*`
- `docs/rooms-cli-contract.md` de gentle-intercom — el contrato que habla este daemon

## Pasarela en el daemon (F5)

El host de una sala federada puede ser el propio daemon de companion en vez de una sesión Pi
(plan: `odd/plans/salas-federadas-f5-gateway-daemon.md`).

- **Ajustes** (`GET/PUT /api/settings`; también en `/api/context intercom`):
  `intercomGatewaySession` (defecto `companion-gateway`, id seguro, distinto de
  `intercomFederatedSession`), `intercomGatewayMode` (`auto` por defecto | `pi` | `daemon`),
  `intercomGatewayOperator` (defecto `companion`, operador del broker que debe ser `admin` de
  la sala en la ACL del host), `intercomGatewayPeers` (prefijos fp8 únicos de peers autorizados
  a enviar sobres de sala; vacío = la pasarela no corre).
- **Sesión virtual de pasarela**: `/federation/sessions` anuncia la sesión de pasarela como
  `write` a los peers de `intercomGatewayPeers` (match único; un grant explícito de sesión
  manda; el modo `pi` la oculta). Los prompts dirigidos a ella entran en su buzón;
  `POST /api/federation/inbox` drena las dos sesiones virtuales (requester y pasarela).
- **Worker**: `intercom_federation::gateway_loop` corre cada segundo. Drena el buzón de la
  pasarela, acepta sólo mensajes de peers permitidos con sobre `gentleIntercomRoom` de tipo
  `request` y `fromSession`, escribe el sobre en un temporal y ejecuta
  `gentle-intercom room gateway-apply --remote-participant <from>@fed:<fp8> --envelope-file
  <ruta> --name <intercomGatewayOperator>`. El helper (gentle-intercom) parsea el sobre, aplica
  `list|join|read|post|propose|decide|acl|grant|revoke|links|link|unlink` contra el broker
  local con `onBehalfOf` y devuelve el sobre de resultado y las réplicas. El daemon envía el
  resultado al solicitante y cada réplica a su participante como prompts federados firmados con
  `fromSession = sesión de pasarela`.
- **Modos**: `daemon` aplica siempre; `pi` nunca anuncia ni aplica; `auto` consulta la ACL de
  la sala y cede si hay un admin conectado distinto del operador y de la sesión virtual (un
  gateway Pi es dueño de la sala). Mientras hay un gateway Pi vivo, los remotos se dirigen a la
  sesión Pi (`<piSessionId>@fed:<fp8>`), no a la sesión virtual del daemon; al cerrarse la
  sesión Pi el daemon toma el relevo y la sesión virtual de pasarela vuelve a responder.
- **Respuestas no entregadas**: los `result`/`replicate` que fallan al enviar van a una cola en
  memoria (100 máx, TTL 10 min, 10 intentos) reintentada por el bucle; no se usa
  `rooms-outbox`.
- **Estado** en `/api/context intercom` y `GET /api/settings intercomGateway`:
  `gatewayActive` (bool), `gatewayError` (motivo verbatim si no está activa), `gatewayAppliedBy`
  (`daemon` | `pi` | `none`).
- **Tests**: ajustes/contexto, listado y enrutado de la sesión virtual, entrega de resultado
  entre dos daemons aislados con helper falso, réplicas + cola y reintento, cesión en modo auto.

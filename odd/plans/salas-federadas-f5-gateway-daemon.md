---
type: Plan
title: Salas federadas F5 — gateway en el daemon del host sin sesión Pi
description: Diseño de F5 (sólo plan): que el daemon de companion en el host pueda actuar como gateway de una sala federada sin depender de una sesión Pi viva, recibiendo y aplicando los sobres gentleIntercomRoom por el transporte federado del daemon.
status: draft
tags: [plan, companion, salas, federacion, gateway, intercom]
generated: { by: agent:CODY, at: 2026-12-25 }
---

# Salas federadas F5 — el gateway vive en el daemon del host

## 1 · Qué resuelve

Hoy (F1–F4) una sala federada necesita **dos piezas vivas**: el requester es el daemon de
companion (sesión federada virtual + inbox, `POST /api/federation/inbox`) y el **host**
necesita una **sesión Pi viva** con la extensión de gentle-intercom como gateway (admin
local de la sala, dueña del broker y del registro de sesiones). Si en el host no hay
ninguna sesión Pi abierta, la sala federada no responde aunque el daemon esté en marcha.

F5 mueve el gateway al **daemon de companion del host**: el daemon recibe los sobres
`gentleIntercomRoom` por su propio transporte federado (la ruta `/federation/sessions/{name}/prompt`
que ya verifica firma y peer), los valida y los aplica contra su broker local con su
identidad de operador/admin, replica a los miembros `@fed:` y responde al remitente por
su federación. No hace falta Pi en el host.

## 2 · Piezas

1. **Transporte y firma (ya existe)**: el daemon del host ya recibe prompts federados
   firmados (`FederationGuard` verifica peer, nonce, cuerpo y nivel) y ya sabe enviar
   (`federation_client::send_prompt`). F5 reutiliza ese canal: el sobre viaja como `text`
   de un prompt federado a la sesión virtual del host (ver punto 2), y las respuestas
   vuelven como prompts federados al `<origin>@fed:<fp8M>` del requester (que ya tiene
   su inbox).
2. **Sesión virtual también en el host**: el daemon del host anuncia una sesión virtual
   (p. ej. `intercomGatewaySession`, distinta de la del requester o la misma si el host
   también pide salas) como `write` **sólo** a los peers cuyos fingerprints estén en una
   lista de miembros permitidos (`intercomRoomPeers` o reutilizar `intercomGateways`
   con roles). Esa sesión virtual recibe los sobres `gentleIntercomRoom` en su inbox
   (la misma `POST /api/federation/inbox` que ya existe).
3. **Bucle gateway en el daemon**: un worker (tokio) que drena el inbox de la sesión
   gateway, parsea el sobre (`kind: request|replicate|result`), y para cada `request`:
   - resuelve la sala y el nivel del participante remoto (`<sessionId>@fed:<fp8>`)
     contra la ACL local (el mismo cálculo que hace el gateway Pi hoy: `roomLevelFromAcl`);
   - ejecuta la operación contra el broker local con la **identidad del operador
     gateway** (`--name <intercomGatewayOperator>`, admin de la sala en el broker) y
     `onBehalfOf: <participante remoto>` cuando la operación lo admite (post/propose/
     decide/join/read/acl/links) para que la entrada quede firmada por el remoto, no por
     el operador local;
   - valida las ops permitidas por F1–F4 (list/join/read/post/propose/decide/acl/grant/
     revoke/links/link/unlink) y rechaza `attachments` (como hoy el gateway Pi);
   - responde `{kind:"result", requestId, ok, ...}` por federación al remitente
     (`<origin>@fed:<fp8M>`), y para escrituras exitosas replica la entrada
     (`kind:"replicate"`) a los miembros `@fed:` de la ACL local;
   - aplica el tope de tamaño del sobre (32 KiB) y el `E_ROOM_*` verbatim en errores.
4. **Identidad y permisos**: la identidad del gateway es el operador configurado
   (`intercomGatewayOperator`, por defecto `companion`, debe ser admin de la sala en el
   broker local); el participante remoto se autoriza **sólo** por el prefijo firmado que
   escribe el daemon del requester (`<sessionId>@fed:<fp8>`), nunca por un campo del
   sobre. `onBehalfOf` sólo se usa cuando el nivel remoto lo permite (misma tabla que el
   gateway Pi). La sesión virtual del gateway no se expone a peers fuera de la lista de
   miembros permitidos; si `intercomGatewaySession` coincide con una sesión Pi real, se
   rechaza la configuración (igual que `federated_session_conflict`).
5. **Convivencia con el gateway Pi**: si hay una sesión Pi viva con la extensión como
   gateway de la misma sala, hay que **cortar** para que no haya dos gateways aplicando
   el mismo sobre: el daemon detecta la sesión Pi (registro del broker o presencia de la
   sesión gateway configurada) y, según preferencia del operador (`intercomGatewayMode`:
   `pi` | `daemon` | `auto`), o no arranca el bucle (modo `pi`), o el gateway Pi deja de
   ser admin/participante de la sala y el daemon toma el relevo (modo `daemon`). En
   `auto`, gana el gateway Pi si existe una sesión Pi viva que lo anuncie; si no, el
   daemon. Documentar la regla en la UI de Ajustes → Salas.
6. **Inbox/outbox**: el inbox del gateway es el mismo acotado (200 msgs, TTL 10 min) de
   la sesión virtual; si se llena o el worker muere, los sobres se descartan con aviso en
   el log y el remitente recibe `E_ROOM_TIMEOUT`/`room_host_offline` según su propia
   lógica. El outbox del daemon (para respuestas federadas que no se pudieron entregar)
   reutiliza el outbox federado existente de la extensión (`<intercomDir>/rooms-outbox`)
   o un fichero propio del daemon si se prefiere no compartir formato; decidir con LABY.
7. **Seguridad**: sólo peers registrados con nivel `write` (o `admin`) en el daemon del
   host y con fingerprint en la lista de miembros pueden inyectar sobres en la sesión
   virtual del gateway; el gateway valida el prefijo firmado contra esa lista; no se
   exponen tokens ni claves; el sobre se valida con el mismo parser que la extensión
   (`parseRoomEnvelope`, `ROOM_ENVELOPE_VERSION`, ops permitidas, tope 32 KiB) para no
   aceptar JSON arbitrario.

## 3 · Fases

- **F5a — lectura y participación**: sesión virtual de gateway en el host, bucle worker
  con `list|join|read|post|propose|decide` y respuestas federadas; pruebas con dos
  daemons aislados sin Pi.
- **F5b — ACL y enlaces**: `acl|grant|revoke|links|link|unlink` y réplica a miembros
  `@fed:`; `resolved`/`warning` con el roster local.
- **F5c — convivencia y corte con el gateway Pi**: modo `pi|daemon|auto`, detección de
  sesión Pi gateway, aviso en Ajustes, y prueba de relevo.
- **F5d — outbox/retry**: reentrega de respuestas no confirmadas y límites.

## 4 · Dependencias y decisiones abiertas

- **LABY**: el parser de sobres y la tabla de ops/niveles están en la extensión
  (`src/rooms-federation.ts`, `src/index.ts`); F5 puede portar el parser al daemon
  (Rust) o llamar a un helper Node embebido como en voz/rooms. Preferible un helper
  Node reutilizando el parser de gentle-intercom (una sola implementación), o portarlo
  a Rust con tests contra los sobres reales. Decidir con LABY; también si el sobre del
  gateway debe ir por `POST /federation/sessions/{virtual}/prompt` (recomendado, ya
  firmado y con grant) o por una ruta nueva.
- **Producto (Ricardo)**: ¿el gateway del daemon convive con el gateway Pi (`auto`) o el
  operador elige uno explícitamente? ¿El operador gateway por defecto es `companion`?
- **Riesgo**: dos gateways a la vez duplicarían entradas/replicas; el corte (F5c) debe
  entrar en la misma fase que el arranque automático.

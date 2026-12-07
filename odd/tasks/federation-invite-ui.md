# Federación: la invitación, en la consola

Rama `feat/federation-invite-ui` (de `dev/main` `4b098e0`). Encargo de Ricardo vía ORQ.

El backend de invitación está hecho desde `7824688`/`041c587`/`2972906`. **Lo que falta es la UI:
nadie llama a `/api/federation/invite`.**

## Specs

**S1.** Ricardo, el encargo: *"Si, que lo monte PINTO, y probamos con esa opción antes de complicar
más el lado del cliente."*

**S2.** ORQ, el hueco medido: *"`invite` 1 — una sola mención, y no es un control … `"Invitar"` 0 …
`/api/federation/invite` no lo llama nadie."*

**S3.** ORQ, sobre no inventar caminos: *"que sume el peer por `peers::add_peer`, que es el único
escritor. No abras un segundo camino de escritura. Si el endpoint actual no cubre aceptar, decilo y
lo decidimos antes de que inventes uno."*

**S4.** ORQ, bilingüe: *"Bilingüe `en` + `es-ES`, con las claves en los dos sitios. Y ojo con el
defecto repetido: un `_es-ES` que es copia con el título traducido no es bilingüe."*

**S5.** ORQ, sobre los tests: *"Un test no vale si el fixture lo escribís vos para reflejar tu
implementación: eso prueba que sabés leerte a ti mismo. Provocá el fallo — invitación caducada,
invitación de un nodo que ya está dado de alta, huella que no corresponde — y comprobá que el
mensaje nombra el motivo correcto."*

**S6.** ORQ, sobre el 409: *"Una invitación que choca con un peer existente tiene que decir lo mismo,
o son dos comportamientos para el mismo hecho."*

**S7.** ORQ, sobre el alcance: *"Montá el botón para el admin, que es donde ya vive el panel."* La
pestaña sigue oculta a clientes remotos (`S14`); **no se toca en esta tarea.**

**S8.** ORQ, sobre la copia: *"muestra la caducidad y copia el texto — la invitación se transporta a
mano, así que copiarla es el caso de uso, no un extra."*

## Contrato, leído del código y no supuesto

```
GET  /api/federation/invite → 200 el documento como OBJETO
     { kind, version, label, signingPublicKey, transportKey, address,
       endpoint, issuedAt, expiresInHours: 24, fingerprint }
     503 sin identidad      → { error: NO_IDENTITY_REASON }
     503 sin clave de túnel → "an invitation needs this daemon's transport key…"

POST /api/federation/invite { invitation: <valor>, label?: string }
     201 → el peer ya registrado          (peers::add_peer, el único escritor)
     400 → parse_invite rechazó el documento
```

**`invitation` es `serde_json::Value`, no `String`.** Mandar el texto pegado tal cual hace que
`document.get(field)` devuelva `None` sobre un string y el daemon conteste
`signingPublicKey: an invitation must carry…` — **un mensaje sobre el campo equivocado.** El
cliente parsea antes y dice lo que pasa de verdad.

## Las dos familias de rechazo, y por qué se separan

| Familia | Variantes | Qué rechaza |
|---|---|---|
| El documento | `Expired { age_hours }` · `FingerprintMismatch { declared, computed }` · `Malformed { field, message }` · `Unreadable { message }` | el papel |
| El registro | `AddError::AlreadyExists { fingerprint }` | la fila |

**Un test que mezcle ambas no dice cuál de los dos falló.**

## Tasks

| ID | Qué | Specs | Ruta |
|---|---|---|---|
| T1 | `ui/src/lib/federation-invite.ts`: módulo puro — normalizar, caducidad, familia de rechazo | S3, S5 | inline |
| T2 | `FederationInvite.svelte`: emitir, caducidad, copiar; pegar y aceptar | S2, S3, S8 | inline |
| T3 | Montarlo en `/federation`, para admin | S7 | inline |
| T4 | Claves i18n en `en` y `es` | S4 | inline |
| T5 | Tests que provocan los seis fallos, con el mensaje que nombra el motivo | S5 | inline |
| T6 | `409` para el peer ya existente en el import | S6 | **bloqueado: `main.rs` es de ORQ** |

## Log

**L1** — *"Si, que lo monte PINTO, y probamos con esa opción antes de complicar más el lado del
cliente."* (Ricardo, vía ORQ, 7-dic.)

**L2** — Verificado el contrato leyendo `main.rs:2010`, `api_federation_import`, `parse_invite` y
`render_invite`. **El endpoint de aceptar ya existe y ya va por `add_peer`: no hace falta un camino
nuevo** (S3 cumplida sin inventar nada).

**L3** — Medido el desajuste de S6: el alta manual da `409`, el import da `400` para el mismo hecho,
porque `api_federation_import` mapea todo `Err` a `400` sin mirar `AlreadyExists`. **Propuesto a ORQ
el `match` de cuatro líneas; `main.rs` es su zona.** T6 queda bloqueado hasta su respuesta.

**L4** — ORQ arregló el desajuste en `eca8e2a` (`dev/main`), **y encontró el hermano que yo no vi**: `/peers`
mandaba `AddError::Write` (nuestro) y `Invalid` (del que llama) los dos como `500`. Ahora las tres familias
están separadas. **Mi rama rebasó limpia.**

**L5** — Ajustado a lo que el servidor manda ahora: `refusalFamily(status)` lee **sólo el estado**, y el
fallback que leía `already registered` en la prosa **se borró**. Era una regla prestada del texto que sólo
era necesaria mientras el estado estaba mal; mantenerla dejaría que una redacción reclasifique un rechazo.

**L6** — El `503` es **estado, no fallo**: `role="status"` con el paso que lo despeja, en las dos mitades.

**L7** — Verificado contra un daemon real (`verify/invite-e2e.sh`, 13 chequeos, todos verdes): caducada,
huella que no corresponde (nombrando las dos), campo faltante, duplicado con 409 y registro intacto, y
texto crudo. **El primer intento dio `503` de verdad** — identidad sin túnel — y el test crea el fichero
de `tailcat` con su forma real, que es la entrada, no un documento a la medida del código.

**L8** — **Hallazgo no tocado:** el 409 del import no manda `fingerprint` como campo, sólo dentro de la
frase. Escribí un helper que leía ese campo, comprobé que no existe y lo borré en vez de inventarlo.

**Números:** 575 TS (antes 554: 21 nuevos) · 332 Rust · `svelte-check` 0 errores · árbol idéntico
(`2ea82ff3…`) antes y después · `feat/federation-invite-ui` en `dev`, `a76b2d0` + `07c4561`.

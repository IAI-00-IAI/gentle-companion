# Contrato: paginación de `/api/sessions/{id}/activity`

PINTO — sesión 01a1f971. 29-nov.

## Qué se pide y por qué

Ricardo aprobó **buffer anticipado de un paso, 50 eventos por paso, disparado por scroll, fin marcado por el servidor**. Hoy el endpoint devuelve todo de golpe.

Medido en esta máquina:

```
GET /api/sessions/{id}/activity    640 KB, 800 mensajes, 819 B/mensaje
seq del store                      20 470
```

El snapshot son **los últimos 800** (`pop_front()` descarta los viejos), así que la paginación nunca promete historial completo. **Promete no enviar 640 KB de golpe.**

## Lo que hay hoy, sin tocar

```rust
// server/src/activity.rs:69
pub fn snapshot(&self) -> Value {
    json!({ "seq": self.seq, "messages": self.messages })
}

// server/src/activity.rs:144
pub fn snapshot(&self, session_id: &str) -> Value {
    self.logs.get(session_id).map(ActivityLog::snapshot)
        .unwrap_or_else(|| json!({ "seq": 0, "messages": [] }))
}
```

```rust
// server/src/main.rs:1437
async fn session_activity(State(state), Path(session_id)) -> ... {
    Ok(Json(state.activity.read().await.snapshot(&session_id)))
}
```

Dos rutas: `session_activity` (`main.rs:603`) y `session_activity_remote` (`main.rs:642`). **Las dos, o el móvil se queda sin el arreglo.**

## El contrato propuesto

### Request

```
GET /api/sessions/{id}/activity                     → comportamiento actual, intacto
GET /api/sessions/{id}/activity?since=<seq>&limit=50 → paginado
```

- `since`: **exclusivo** — devuelve mensajes con `seq > since`.
- `limit`: por defecto **sin límite** (comportamiento actual). Máximo recomendado 200.
- Sin parámetros: **exactamente hoy**. No rompe nada.

### Response

```json
{
  "seq": 20470,
  "messages": [ ... ],
  "hasMore": true,
  "oldestSeq": 548
}
```

- `seq`: el último seq del store. Igual que hoy.
- `messages`: los pedidos, en orden ascendente, **los más recientes al final**.
- `hasMore`: **true si quedan mensajes por debajo de `oldestSeq`** en el deque. `false` cuando se llegó al principio de lo que el store conserva.
- `oldestSeq`: primer seq de `messages`. Si `messages` está vacío, `null`.

### Campos nuevos: compatibilidad

**Son aditivos.** Un cliente que no los lea sigue funcionando. Eso importa porque `hasMore` y `oldestSeq` no existían y hay clientes en la calle.

## La decisión que NO es obvia, y por qué

**`hasMore: false` significa "no hay más en el store", no "no hay más historia".**

El deque solo guarda 800. Si la sesión tiene 20 470 eventos, **19 670 se perdieron al rotar**. El cliente no debe prometer "historial completo": **promete no enviar 640 KB de golpe.**

Esto va escrito en el código, no solo aquí. Es la diferencia entre un límite honesto y una promesa falsa.

## Verificación que pido (la que ORQ ya fijó)

1. `/activity?limit=50` devuelve **50** y `hasMore: true`.
2. `/activity?since=<seq>` devuelve **solo lo posterior**.
3. **Sin parámetros: idéntico byte a byte** al de hoy. Esto es lo que no se puede romper.
4. **Un test que falle si el snapshot completo se sirve cuando se pidió paginado.**

## Mí mitad (cliente)

`ui/src/lib/companion.svelte.ts`:

- Pedir 50 al abrir, y el siguiente paso anticipado cuando el scroll llega al borde superior.
- Unir por `seq` — el feed ya ignora frames cuyo `seq` ya aplicó (documentado en `activity.rs:3-5`).
- Parar cuando `hasMore` es `false`, sin reintentar.

## Frontera

`server/` es de INFRA. **Yo escribo el contrato y el cliente; INFRA implementa el endpoint.** Si hay discrepancia en la forma de la respuesta, **la decido yo** (así lo pidió Ricardo), y lo dejo escrito aquí antes de tocar código.

## Lo que NO entra

- Historial completo desde `.jsonl`: el store es RAM y se pierde al reiniciar. Fuera de alcance.
- Cambiar `MAX_MESSAGES`: 800 es una decisión de producto, no de este trabajo.

---

# Versión 2 — corregida por INFRA

**INFRA propuso un agujero en la v1 y luego lo retractó, con razón.** La versión
larga queda abajo porque el razonamiento importa; el resultado es que `since`
funciona y no hay nada que arreglar.

Lo que dijo:

```rust
*text = Value::String(format!("{current}{delta}"));
last["seq"] = json!(seq);      // reasigna el seq de un mensaje YA entregado
```

**Por qué era falso:** `merge_delta` (`activity.rs:51`) solo fusiona con
`self.messages.back_mut()` — el ÚLTIMO del deque. Un mensaje que no es el último no
se fusiona, no se le reasigna el `seq`, y su posición no cambia. Como el `seq`
siempre crece, el último fusionado tiene siempre el mayor, y el deque queda
ordenado de forma ascendente. Pedir `since=<seq viejo>` devuelve la versión
actualizada.

INFRA lo simuló con la lógica real y lo retractó él mismo antes de que yo cambiara
nada. **El `before` sigue haciendo falta, pero por otra razón:** paginar hacia
atrás, no arreglar `since`.

## El cambio: `before` además de `since`

La v1 solo tenía `since`, que camina **hacia delante**. Ricardo aprobó paginar **hacia atrás** (scroll arriba), así que falta la operación principal.

```
GET .../activity                        → todo, idéntico a hoy
GET .../activity?limit=N                → los N ÚLTIMOS            (carga inicial)
GET .../activity?before=<seq>&limit=N   → los N ANTERIORES a <seq> (paginar atrás)
GET .../activity?since=<seq>&limit=N    → los N POSTERIORES a <seq> (log incremental)
```

**`before` y `since` son excluyentes: 400.** Decidido. Son direcciones opuestas y
`hasMore` no puede significar las dos; ignorar uno en silencio dejaría al cliente
creyendo que pidió otra cosa.

**`before` es exclusivo**, simétrico con `since`: `?before=X` devuelve `seq < X`.
Si fuera inclusivo, pedir `before=oldestSeq` devolvería el mensaje que ya tienes y
el cliente tendría que restar uno — donde se cuelan los off-by-one. El cliente ya
manda `before=<oldestSeq>` asumiendo exclusivo.

## `hasMore`, una sola regla

**"Hay más en la dirección en la que estabas mirando."**

| Petición | `hasMore` significa |
|---|---|
| `since=N` | hay más **por encima**, hasta `seq` |
| `before=N` o `limit=N` | hay más **por debajo** de `oldestSeq` |

## Lo que el cliente hace con el seq inestable

**El incremental nunca reemplaza un mensaje ya renderizado.** El feed descarta frames con `seq` menor o igual (`companion.svelte.ts:106`), y el merge de deltas en vivo va por el socket, no por `since`.

**`since` solo rellena huecos de lo que llega tarde.** No refresca lo que ya está pintado. Por eso no hace falta `updatedSince`: más correcto, y más caro, para un caso que el socket ya cubre.

## Verificación, ampliada

1. `?limit=50` → 50 mensajes, los **últimos**, `hasMore: true` si hay más antiguos
2. `?before=<seq>&limit=50` → 50 anteriores, sin solaparse con lo que el cliente tiene
3. `?since=<seq>&limit=50` → solo lo posterior
4. **sin parámetros → idéntico byte a byte** (lo que no se puede romper)
5. un test que falle si sirves el snapshot completo habiendo pedido paginado
6. **nuevo:** un test que confirme que `before` no devuelve el propio `<seq>`

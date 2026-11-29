---
type: RFC
title: Backend de estado de Companion — persistencia compartida entre instancias
description: Propuesta para que el daemon de Companion pueda usar PostgreSQL en lugar de JSON por máquina, de modo que una base de datos dé servicio a varias instancias. Preguntas de diseño, tres opciones con diagramas, y qué se rompe.
tags: [architecture, rfc, persistence, postgresql, ha]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:00:00Z }
sources:
  - id: config-rs
    resource: server/src/config.rs
    title: Estructura Persisted, load(), save(), state_file()
  - id: main-rs
    resource: server/src/main.rs
    title: AppState::new, config::load al arrancar
  - id: cargo
    resource: server/Cargo.toml
    title: Lista de dependencias — sin driver de base de datos
related:
  - knowledge/operations/inventario-volumenes-ricardopc_es-ES.md
  - knowledge/operations/lecciones-verificacion_es-ES.md
---

# Backend de estado de Companion — persistencia compartida entre instancias

**Estado**: borrador, sin implementar. Nada de este documento cambia el sistema en marcha.
**Autor**: INFRA
**Solicitado por**: Ricardo, 2026-11-29 — *"estaría bien que companion tuviera la
posibilidad (opción configurable) de usar postgresql para la base de datos (un servidor
de postgresql podría dar servicio a varios companion)"*.

---

## 1. El problema que resolvería

Hoy cada instancia de Companion guarda su estado en su propio disco. Dos máquinas son dos
Companions independientes que casualmente comparten un nombre de host.

```mermaid
flowchart TB
    subgraph Internet
        CF[Cloudflare edge]
    end

    subgraph "ricardoHP (192.168.2.20)"
        T1[tunel cloudflared A]
        D1[gentle-companion-server]
        S1[(state.json 3,4K<br/>automations.json 88K<br/>usage.json 24K)]
        T1 --> D1 --> S1
    end

    subgraph "ricardoPC (192.168.2.11)"
        T2[tunel cloudflared B]
        D2[gentle-companion-server]
        S2[(state.json 3,4K<br/>automations.json 88K<br/>usage.json 24K)]
        T2 --> D2 --> S2
    end

    CF --> T1
    CF --> T2

    S1 -.->|"sin relación"| S2

    style S1 fill:#ffe6e6
    style S2 fill:#ffe6e6
```

**El fallo que esto produce**: un móvil se empareja con el HP. Cloudflare manda la
siguiente petición al PC. El PC no ha visto nunca ese dispositivo, responde «no hay
sesiones», y el usuario ve la aplicación vacía sin ningún error. Es la misma clase de
fallo silencioso que documentan los casos 1 y 7 de `lecciones-verificacion.md`: la
respuesta es cierta y habla de otra cosa.

**La mitigación actual**: `companion.torre-nueva.net` se enruta a una sola instancia. Eso
elimina la incoherencia eliminando la redundancia: se pierde disponibilidad para no perder
claridad.

---

## 2. Qué guarda realmente el daemon

Nada del diseño actual es una base de datos. Son tres ficheros JSON escritos de forma
atómica.

```
server/src/config.rs:162    pub struct Persisted {
                                pub settings: Settings,
                                pub devices: Vec<StoredDevice>,
                            }
server/src/config.rs:212    pub async fn load(dir) -> Persisted
server/src/config.rs:226    pub async fn save(dir, state) -> Result
```

Medido en disco (HP, 2026-11-29):

| Fichero | Tamaño | Contiene | Lo escribe |
|---|---|---|---|
| `state.json` | 3,4 KB | ajustes, dispositivos emparejados | cada cambio de ajuste o dispositivo |
| `automations.json` | 88 KB | definiciones e historial de automatizaciones | el motor de automatizaciones |
| `usage.json` | 24 KB | contadores de uso | periódicamente |

**Total: 115 KB.** No hay esquema, ni migración, ni índice, ni consulta. Cualquier
propuesta de mover esto a una base de datos no es un ejercicio de escala: es sobre
**compartir**.

### La tolerancia que no se debe perder

```rust
// config.rs:217
serde_json::from_slice(&bytes).unwrap_or_else(|error| {
    tracing::warn!("ignoring unreadable state file: {error}");
    Persisted::default()
})
```

**Un fichero de estado corrupto o ausente no detiene el daemon.** Arranca vacío y avisa.
Es deliberado y valioso: el daemon sirve sesiones, y un fichero de ajustes malo no debe
tumbar el servicio.

> **Cualquier backend de base de datos debe reproducir esto.** Un `SELECT` que falla no
> debe abortar el arranque. La forma más probable de equivocarse es abrir la conexión en
> `main()` y usar `?` — lo que convierte una caída de Postgres en una caída de Companion.

---

## 3. Las preguntas de diseño, antes de cualquier código

Son decisiones, no detalles de implementación. Cada una cambia la forma del trabajo.

### P1 — ¿Dos instancias activas, o una en espera?

| Modelo | Qué significa | Coste |
|---|---|---|
| **Activo/activo** | Las dos sirven; las dos escriben en las mismas tablas | Necesita identidad de instancia, reglas de conflicto y manejo de split-brain |
| **Activo/en espera** | Una sirve; la otra toma el relevo cuando la primera muere | Necesita elección de líder o promoción manual; sin reglas de conflicto |
| **Una sola** | Se mantiene una instancia; el túnel da el camino de relevo | Sin cambios; el arreglo actual |

**Es la pregunta que decide todo lo demás.** Activo/activo con 115 KB de JSON compartido es
un problema de sistemas distribuidos. Activo/en espera es un cerrojo y un tiempo de espera.

### P2 — ¿Qué se comparte y qué es de cada instancia?

No todo debe ser común. Una suposición sobre el reparto:

| Dato | ¿Compartido? | Por qué |
|---|---|---|
| `devices` (emparejamientos) | **Sí** | Un móvil debe funcionar con la instancia que responda |
| `settings` | **Probablemente no** | Cada máquina tiene sus puertos, orígenes y publicUrl |
| `automations` | **No** | Ejecutan comandos en una máquina concreta |
| `usage` | Sí, o se suma al leer | Los contadores son aditivos |

**`automations` es el peligroso**: dos instancias compartiendo filas de automatización
ejecutarían el mismo comando dos veces en dos máquinas.

### P3 — Si Postgres cae, ¿se para Companion?

Hoy: no. Cualquier diseño que diga que sí cambia una avería parcial rara por una total
frecuente.

### P4 — ¿Esto es configuración o es funcionalidad?

Ricardo dijo *"opción configurable"*. Una cadena de conexión en `app.ini` es configuración
solo si el código ya tiene dos backends. No los tiene:

```
server/Cargo.toml — sin postgres, sin sqlx, sin diesel, sin rusqlite
```

**No hay ningún driver de base de datos en el árbol de dependencias.** Así que esto es:
una dependencia nueva, un módulo nuevo, un camino de migración desde JSON, y un respaldo.
Llamarlo configuración se queda corto en un orden de magnitud.

---

## 4. Tres opciones, con lo que cuesta cada una

### Opción A — Directorio de estado compartido por NFS

Sin cambios de código.

```mermaid
flowchart LR
    subgraph "ricardoPC"
        NFS[(exportado: ~/.pi/agent/pi-companion)]
    end

    subgraph "ricardoHP"
        D1[daemon]
    end
    subgraph "ricardoPC"
        D2[daemon]
    end

    D1 -->|montaje| NFS
    D2 -->|montaje| NFS

    style NFS fill:#fff3cd
```

**Funciona solo si un daemon corre a la vez.** Dos escritores por NFS sobre un fichero que
se reescribe entero perderán datos — no los corromperán despacio, los perderán: el último
`write()` gana y los cambios del otro desaparecen. No hay bloqueo en `save()`.

| | |
|---|---|
| **Coste** | Un montaje, una línea en fstab por máquina |
| **Da** | Estado compartido, sin desarrollo |
| **No da** | Dos instancias activas, ni relevo automático |
| **Riesgo** | **Pérdida silenciosa de datos con dos escritores.** No aceptable tal cual; aceptable si la de espera está parada |

### Opción B — PostgreSQL como opción, activo/en espera

La versión realista de la petición.

```mermaid
flowchart TB
    subgraph "ricardoPC"
        PG[(PostgreSQL<br/>192.168.2.11:5432<br/>ya corriendo para Engram)]
    end

    subgraph "ricardoHP"
        D1[daemon]
        L1{{cerrojo de líder}}
        D1 --- L1
    end
    subgraph "ricardoPC"
        D2[daemon]
        L2{{cerrojo de líder}}
        D2 --- L2
    end

    D1 -->|leer/escribir| PG
    D2 -->|solo lectura + espera| PG
    L1 -.->|lo tiene| PG
    L2 -.->|bloqueado| PG

    style PG fill:#d4edda
    style L2 fill:#ffe6e6
```

**Cómo funciona**: los dos daemons conectan. Uno toma un cerrojo consultivo
(`pg_try_advisory_lock`) y sirve. El otro sondea el cerrojo; cuando queda libre, toma el
relevo. Sin reglas de conflicto, porque solo uno escribe.

| | |
|---|---|
| **Coste** | Dependencia del driver, un módulo `store` con dos implementaciones, un cerrojo, una migración JSON→Postgres, tests para ambos backends |
| **Da** | Estado compartido, relevo real, sin split-brain |
| **No da** | Dos instancias sirviendo a la vez (y no hace falta) |
| **Riesgo** | El cerrojo debe liberarse en una caída — los cerrojos consultivos de Postgres lo hacen al desconectar, y esa propiedad es lo que hace esto seguro |

### Opción C — PostgreSQL, activo/activo

```mermaid
flowchart TB
    subgraph "ricardoPC"
        PG[(PostgreSQL)]
    end

    subgraph "ricardoHP"
        D1[daemon]
        A1[ejecutor de automatizaciones]
    end
    subgraph "ricardoPC"
        D2[daemon]
        A2[ejecutor de automatizaciones]
    end

    D1 -->|"bloqueos de fila,<br/>columna instance_id"| PG
    D2 -->|"bloqueos de fila,<br/>columna instance_id"| PG
    A1 -->|"no deben solaparse"| PG
    A2 -->|"no deben solaparse"| PG

    style PG fill:#f8d7da
```

**Lo que necesita**: una columna `instance_id`, `SELECT ... FOR UPDATE` en cada camino que
muta, una regla de qué instancia ejecuta cada automatización, y una decisión para cuando
las dos ven el mismo emparejamiento a la vez.

**Lo que aporta sobre B**: capacidad horizontal para una carga que sirve a un hogar. Y
reabre la pregunta de split-brain sobre la que trataba todo el incidente del caso 1 de
`lecciones-verificacion.md`: dos cosas respondiendo, las dos sanas, una equivocada.

| | |
|---|---|
| **Coste** | B, más disciplina de bloqueo en cada escritura, más reglas de conflicto, más superficie de test |
| **Da** | Beneficio no medido a esta escala |
| **Recomendada** | **No.** Nadie ha pedido rendimiento; han pedido disponibilidad |

---

## 5. Recomendación

**Opción B, y solo cuando ocurra la mudanza a ricardoPC.**

Razones, por peso:

1. **Responde al problema real** — un móvil que se empareja con una máquina y alcanza la
   otra — sin inventar reglas de conflicto.
2. **Los cerrojos consultivos dan comportamiento correcto ante caída gratis.** El cerrojo
   desaparece cuando muere la sesión, así que un primario muerto libera el liderazgo sin
   vigilante.
3. **PostgreSQL ya corre en ricardoPC** para Engram. Ningún servicio nuevo.
4. **La opción A no es una versión barata de B; es otro riesgo.** Mismo disco, sin cerrojo,
   pérdida silenciosa con dos escritores.
5. **La opción C resuelve un problema que nadie tiene.**

Y algo que mantener sea cual sea la elección: **el daemon debe arrancar y servir cuando el
almacén no esté disponible**, exactamente como hoy con un `state.json` ilegible. Si se
pierde esa tolerancia, el cambio empeora la disponibilidad en lugar de mejorarla.

---

## 6. Qué debería significar «configurable» en el código

Si esto se construye, la forma importa más que la elección de base de datos:

```
[store]
; json (por defecto, comportamiento sin cambios) o postgres
BACKEND = json
; se ignora salvo BACKEND = postgres
DSN = postgres://user@192.168.2.11:5432/companion
; none | standby | active   (la opción B usa standby/active)
ROLE = none
```

- **`json` sigue siendo el valor por defecto**, así que ninguna instalación existente
  cambia de comportamiento al actualizar.
- **Una conexión fallida a Postgres al arrancar no aborta**; registra y cae a JSON o sirve
  en modo degradado. La tolerancia actual es el precedente.
- **La migración es en un solo sentido y explícita**: un comando que lee los tres ficheros
  JSON y escribe las filas, nunca ejecutado automáticamente al arrancar.

---

## 7. Qué querría medir antes de construirlo

Este documento es una propuesta, no un plan de registro. Antes de implementar:

1. **¿El flujo de emparejamiento asume estado local?** `authorize_device` y el camino del
   token WebSocket leen `state.devices` en cada petición. Ese es el camino caliente y el
   que debe ser correcto con dos instancias.
2. **¿Cuánto crece `automations.json`?** 88 KB hoy. Si no tiene tope, es lo equivocado para
   cargar en memoria en cada arranque, sea cual sea el backend.
3. **¿Cuál es el requisito real de relevo?** «Si el HP está fuera de la red, que el túnel
   siga» es lo que pidió Ricardo — y el arreglo actual ya lo da, porque los dos túneles
   están vivos. **La base de datos solo hace falta si las dos deben servir Companion, no si
   una debe relevar a la otra.**

Ese último punto puede volver innecesaria toda la propuesta. Merece resolverse antes de
escribir código.

---

## 8. Resumen

| Opción | Estado compartido | Relevo | Código | Pérdida silenciosa | Veredicto |
|---|---|---|---|---|---|
| A — NFS | sí | no | ninguno | **sí, con dos escritores** | no |
| **B — Postgres en espera** | sí | sí | moderado | no | **propuesta** |
| C — Postgres activo/activo | sí | sí | grande | posible | no |
| Hoy — una instancia | no | por el túnel | ninguno | no | funciona, a costa de un nombre |

**Estado: borrador.** Nada de esto está aprobado, y nada se ha modificado.

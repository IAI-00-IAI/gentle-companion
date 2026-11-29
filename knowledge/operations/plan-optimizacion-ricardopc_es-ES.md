---
type: Plan
title: Plan de optimización y estructura de ricardoPC
description: "Cuadro amplio: restos de nginx, nombres de servicios, estructura de directorios. Sin ejecutar."
tags: [operations, planning]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Plan de optimización y estructura de ricardoPC

**Fecha**: 2026-11-28
**Autor**: INFRA
**Estado**: propuesta, sin ejecutar

> **Nota de solapamiento**: este documento cubre el cuadro amplio (almacenamiento, nginx,
> servicios, estructura de directorios). El detalle de volúmenes vive en
> `plan-volumenes-ricardopc_es-ES.md` y los hechos medidos en
> `inventario-volumenes-ricardopc_es-ES.md`. Si alguna vez discrepan, gana el inventario:
> está medido, no propuesto.

---

## Inventario medido (solo lectura, por SSH)

### Almacenamiento — el problema principal

```
/media/datos1      492G  462G usados    4,7G libres  100%   <- LLENO
/export/NuevoVol   864G  859G usados    4,8G libres  100%   <- LLENO
/home              679G  621G usados     24G libres   97%   <- casi
/mnt (HP por NFS)  369G  327G usados     24G libres   94%
/export/Toshiba    228G  192G usados     26G libres   89%
/media/Xubuntu-home 327G 306G usados    4,6G libres   99%   <- LLENO
/media/datos2      492G  381G usados     86G libres   82%
/media/datos3      603G  266G usados    306G libres   47%   <- el único con aire
/media/home1       144G   16K usados    137G libres    1%   <- vacío
/                  64G   19G usados      43G libres   31%
/usr (sdb1)        246G   93G usados    141G libres   40%
```

**Seis volúmenes por encima del 89%.** Cinco por encima del 94%. Un fichero grande en
cualquiera de ellos rompe algo.

**`/media/home1` está vacío con 137 GB** y nada lo usa.

### Software

```
node     v25.9.0        rustc  1.93.1
npm      11.21.1        git    2.53.0
python3  3.12.3         go     instalado (flag de versión incompatible)
SO       Ubuntu 26.04   kernel 7.2.10
```

Toolchain completo y actualizado. **No hay carencia de herramientas.**

### Servicios

**Sistema**: nginx, cloudflared, forgejo, libvirtd, nfsdcld, lightdm, acpid, fwupd, fsidd,
`0-ollama`, `0-llama-swap-datos1`.

**Usuario**: `engram-test`, `pi-companion`, `mpris-proxy`.

Dos servicios con prefijo `0-` (`0-ollama`, `0-llama-swap-datos1`) usan nomenclatura de
orden manual. Funciona, pero no dice qué hacen ni de qué dependen.

### Proyectos

```
ricardoPC:  4 en ~/Trabajo/IAI  (gentle-companion, aesthetic, gentle-shell, mistral-gateway)
HP:       106 en ~/Trabajo/IAI
```

**La diferencia no es un fallo**: ricardoPC es el servidor, no la máquina de desarrollo.
Pero conviene que sea explícito, y hoy no lo es.

---

## Diagnóstico: cuatro problemas de estructura

### 1. El almacenamiento creció sin mapa

Nueve volúmenes montados sin una lógica evidente: `datos1`, `datos2`, `datos3`, `home1`,
`NuevoVol`, `Toshiba`, `Xubuntu-home`, `Xubuntu-root`, `export/Windows10`.

Los nombres no dicen qué hay dentro ni quién lo usa. `datos1` lleno y `datos3` con 306 GB
libres es el síntoma: **el espacio no está donde se necesita**.

### 2. nginx mezcla la config del servidor con restos de otra etapa

```
sites-enabled:  comfyui.torre-nueva.org, ricardopc.conf, engram-ricardopc.conf
sites-available: 17 ficheros, entre ellos cryptpad, openwebui (3 variantes),
                 qdrant, searxng (2), mpinar, perlite, default (2), local
```

**17 ficheros en `sites-available`, 3 activos.** Los otros 14 son de instalaciones que ya
no corren. No molestan mientras no se activen, pero confunden a quien mire.

Y `torre-nueva.org` (el que tenía `default_server` y redirigía a HTTPS sin certificado) lo
desactivé ayer. Sigue en `sites-available`.

### 3. Servicios sin convención

- `0-ollama` y `0-llama-swap-datos1`: prefijo numérico, sin `Description` útil
- `engram-test`: el nombre dice «test» pero es el servidor real
- Mezcla de `systemctl` (sistema) y `systemctl --user`: `forgejo` es de sistema,
  `pi-companion` de usuario

### 4. No hay un lugar declarado para cada cosa

```
/home/ricardo/servidor/     config de sitios (creado ayer por mí)
/home/ricardo/Trabajo/IAI/  código
/media/datos*/              modelos, datos, backups, sin criterio visible
```

Un agente nuevo no sabría dónde poner nada, ni qué puede borrar.

---

## Propuesta, por fases

### Fase 0 — el mapa antes de mover nada

Sin esto, cualquier limpieza es adivinar.

- [ ] **Inventariar los nueve volúmenes**: qué hay en cada uno, de qué fecha, quién lo usa.
- [ ] **Identificar duplicados**: `datos1` lleno y `datos3` vacío sugiere que algo se copió
      y no se borró.
- [ ] **Escribir un `~/servidor/README.md`** con el mapa: qué volumen para qué.

**Criterio propuesto para los volúmenes:**

| Volumen | Para qué |
|---|---|
| `/media/datos3` (306G libres) | **Datos activos**: modelos, bases de datos, repos |
| `/media/home1` (137G libres) | **Backups** o la mudanza del HP |
| `/media/datos1` (lleno) | Archivo frío, o vaciar |
| `/export/NuevoVol` (lleno) | Revisar qué es antes de tocar |
| `/media/Xubuntu-*` | Sistema antiguo: ¿se puede desmontar y archivar? |

### Fase 1 — liberar espacio donde bloquea

- [ ] Vaciar `/media/datos1` moviendo a `datos3` lo que siga en uso.
- [ ] Revisar `/export/NuevoVol` (859 GB, 100%): si es archivo, decidir si se queda.
- [ ] `/home` al 97%: los `.cache` suelen ser varios GB recuperables.

**No borrar nada sin la Fase 0.** Un `rm` en un volumen lleno de datos de Ricardo es
irreversible.

### Fase 2 — ordenar nginx

- [ ] Mover los 14 vhosts inactivos a `sites-available/_archivo/`. No borrarlos: son
      referencia de configuraciones que funcionaron.
- [ ] Añadir un `README.md` en `sites-available/` diciendo cuál está activo y por qué.
- [ ] Renombrar `ricardopc.conf` a algo que diga qué sirve (`portal-primary.conf`), o
      dejar el prefijo `00-` para que el orden sea explícito.

### Fase 3 — convención de servicios

- [ ] Renombrar `engram-test` -> `engram-cloud` (el nombre miente: es producción).
- [ ] Añadir `Description=` útil a los `0-*`.
- [ ] Documentar en `~/servidor/README.md` qué corre en sistema y qué en usuario, y por qué.

### Fase 4 — un lugar por cosa

```
~/servidor/
  sites/          configuración de sitios (ya existe)
  certs/          certificados (ya existe)
  docs/           documentación de infraestructura (ya existe)
  scripts/        scripts de operación (sync-portal.sh vive suelto en la raíz)
  README.md       <- falta: el mapa
```

- [ ] Mover `sync-portal.sh` y `sync-portal.log` a `~/servidor/scripts/`.
- [ ] Escribir el `README.md` con el mapa completo.

---

## Lo que NO propongo

- **Borrar volúmenes** ni reformatear. El espacio se libera moviendo, no destruyendo.
- **Tocar `/export/Windows10`** (443 GB): es otra máquina, no mi superficie.
- **Desinstalar servicios** que no entiendo. `0-ollama` y `0-llama-swap` pueden ser el
  modelo local que alguien usa.
- **Migrar todavía** los proyectos del HP: eso es la Fase 4 de `plan-ricardopc.md` y
  necesita decisión de Ricardo.

---

## Lo que necesito antes de empezar

1. **Autorización para inventariar** los nueve volúmenes (solo lectura, `du` y `find`).
   Es lo único que desbloquea la Fase 0, y sin ella todo lo demás es adivinar.
2. **Confirmar qué volúmenes son de Ricardo y cuáles de otro sistema**
   (`Xubuntu-*` parece un SO antiguo; `Windows10` es Windows).
3. **Decidir si `/media/home1` (137 GB vacíos) es para backups o para la mudanza.**

---

## Riesgo

`Risk: item 1` — la Fase 1 mueve y podría borrar datos irreversibles. Se mitiga con
inventario previo y sin `rm` hasta tener el mapa.

`Risk: item 5` — las Fases 2 y 3 tocan nginx y systemd de la máquina que sirve el portal.
Cada cambio va con `nginx -t` y verificación posterior.

---

## Funcionalidades aplazadas (no son infraestructura, se anotan aquí para no perderlas)

Son cambios de producto dentro del daemon, no trabajo de servidor. Se registran porque se
pidieron y ningún agente debería implementarlos sin una decisión.

### Companion con backend PostgreSQL configurable

**Pedido** por Ricardo, 2026-11-29. **Estado**: RFC escrita, sin implementar, sin prisa.

`knowledge/architecture/companion-state-backend_es-ES.md` — tres opciones con diagramas,
cuatro preguntas de diseño abiertas, y la medición que lo reencuadra: el daemon guarda
115 KB de JSON y no tiene ningún driver de base de datos, así que es funcionalidad, no una
bandera de configuración.

**Pregunta abierta que puede volverlo innecesario**: la base solo hace falta si las dos
instancias deben *servir* Companion. Si una solo debe *relevar*, el arreglo actual de dos
túneles ya lo da.

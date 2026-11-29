---
type: Plan
title: Plan de estructura de volúmenes en ricardoPC
description: "Qué hacer con el espacio y qué no tocar. Nada se limpia hasta que Ricardo lo revise."
tags: [operations, storage, planning]
status: draft
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Plan de estructura de volúmenes en ricardoPC

**Fecha**: 2026-11-28
**Autor**: INFRA
**Estado**: planificación. **Nada se limpia ni se mueve hasta que Ricardo lo revise.**

---

## La regla de este documento

**Limpiar nada. Planificar todo.** Ricardo revisa la limpieza antes de que se ejecute.

Todo lo que sigue es inventario y propuesta, no acción. No hay `rm`, no hay `mv`.

---

## Lo que Ricardo aclaró (y cambia el mapa)

| Volumen | Qué es en realidad |
|---|---|
| **Windows10** | Solo almacenamiento. No es un SO vivo. |
| **documentos** (dentro de NuevoVol) | **IMPORTANTE.** No tocar. |
| **Xubuntu** (`Xubuntu-home`, `Xubuntu-root`) | Instalación antigua, guardada por si cae la principal. **Un plan B, no basura.** |
| **home** (`/home`) | Usado de almacenamiento, igual que NuevoVol |
| **NuevoVol** | Almacenamiento |

**Consecuencia**: cinco de los nueve volúmenes no son «desorden acumulado». Son
**almacenamiento deliberado** o **respaldo de sistema**. Ninguno es candidato a limpieza
por defecto.

**Lo que sí queda como problema**: el espacio útil no está donde se necesita, y ningún
mapa lo dice.

---

## Inventario medido

### Ocupación

```
/media/datos1      492G  462G   4,7G  100%   IAI 216G + modelos 247G
/export/NuevoVol   864G  859G   4,8G  100%   documentos (importante), backups, VMs
/home              679G  621G    24G   97%   almacenamiento declarado
/mnt (HP por NFS)  369G  327G    24G   94%   el HP, no disco local
/export/Toshiba    228G  192G    26G   89%
/media/Xubuntu-home 327G 306G   4,6G   99%   plan B (SO antiguo)
/media/datos2      492G  381G    86G   82%   dependencia, HP, eeePC, pensión
/media/datos3      603G  266G   306G   47%   <- el único con aire
/media/home1       144G   16K   137G    1%   <- vacío y sin usar
/                  64G   19G    43G   31%   sistema
/usr (sdb1)        246G   93G   141G   40%   paquetes
```

### Contenido por volumen

**`/media/datos1`** (100%, el más crítico)
```
IAI      216G    <- proyectos de trabajo
modelos  247G    <- modelos de IA
```
Es el **único volumen con los modelos**. Y está lleno.

**`/media/datos3`** (47%, el que tiene aire)
```
IAI  IAI-00-IAI  bk  boot_bk  eeePC  forgejo  jeff-uv-cache
kernel  lfs  linux.git  lost+found  owui  sesiones  sources
ubuntu-26.04-live-server.iso
```
Mezcla: código, backups, kernel, un ISO de 3 GB, fuentes.

**`/media/datos2`** (82%)
```
Dependencia, Dependencia-Final, Dependencia-Final-Ori, dependencia, dependencia3
HP, Servicios Sociales, hp_dependencia, javihd, pension_maria
eeePC-PARCIAL-1909, home, historial_chrome.csv
```
**Cinco variantes de «dependencia»**. Es trabajo de otra persona (javi/pensión), no del equipo.

**`/export/NuevoVol`** (100%, el más grande)
```
documentos  <- IMPORTANTE (Ricardo)
backups  VMs  Ana  javi  Software  Fuentes_0  E  Descargas
$RECYCLE.BIN  System Volume Information
```
Contiene una **papelera de Windows** (`$RECYCLE.BIN`) que ocupa espacio sin servir.

**`/media/home1`** (1%, 137 GB)
**Vacío.** Dieciocho veces menos ocupado que el siguiente.

---

## El diagnóstico, corregido

Mi lectura anterior («seis volúmenes llenos, uno vacío sin usar») era **incompleta**:

1. **No hay desorden que limpiar.** Cada volumen tiene su función, y Ricardo las conoce.
2. **Sí hay un problema de reparto**: `datos1` es el único con modelos y está al 100%,
   mientras `datos3` (306 GB libres) y `home1` (137 GB libres) tienen el 44% del espacio
   libre del sistema sin usar.
3. **No hay mapa escrito.** Un agente nuevo (yo, hace ocho horas) no puede saber que
   `Xubuntu-*` es un plan B deliberado o que `documentos` es importante. Lo tuve que preguntar.

---

## Propuesta, por valor y riesgo

### A. El mapa escrito — riesgo cero, valor inmediato

`~/servidor/README.md` con una tabla como la de arriba: qué volumen, qué contiene, para
qué, y **qué no se toca**.

**Sin esto**, el siguiente que mire (persona o agente) tiene que preguntar lo mismo que yo
pregunté. Es la pieza que falta y la única que no requiere decidir nada.

### B. Mover los modelos a donde hay espacio — requiere tu revisión

`datos1` está lleno **por los modelos** (247 GB) y por IAI (216 GB). `datos3` tiene 306 GB libres.

Los modelos son datos estáticos y grandes: el candidato natural para el volumen con aire.

**Pero**: las tres unidades systemd los referencian por ruta absoluta. Copiar primero,
cambiar las rutas, reiniciar, verificar, y **solo después** borrar el original — y ese
último paso lo decide Ricardo, no un script.

### C. Decidir el uso de los dos volúmenes con aire

```
datos3   306 GB   <- ¿solo repos y backups, o también modelos?
home1    137 GB   <- vacío. ¿Para qué se pensó? ¿Backups? ¿La mudanza del HP?
```

**No propongo uso: pregunto.** Un volumen vacío sin propósito declarado es el que acaba
lleno de cosas sueltas.

### D. Lo que NO propongo, y quiero que se lea

- **No borrar nada.** Ni la papelera de Windows, ni el ISO de 3 GB, ni las cinco «dependencia».
  Son tuyas.
- **No tocar `Xubuntu-*`**: es tu plan B y está declarado como tal.
- **No tocar `documentos`** en NuevoVol.
- **No desmontar nada.**
- **No tocar `/media/datos2`**: es trabajo de otra persona y no es superficie mía.

---

## Lo que necesito de ti

1. **¿Los modelos de `datos1` pueden ir a `datos3`?** Y si sí, ¿qué los referencia hoy?
   (para no romper `llama-swap`/`ollama`)
2. **¿Para qué es `/media/home1`?** 137 GB vacíos.
3. **¿`datos2` (dependencia, pension_maria) lo gestiona otra persona?** Para saber si es
   superficie mía o no.

Y confirmado lo demás: **solo planifico, tú revisas antes de limpiar.**

---

## Riesgo

`Risk: none` — este documento no ejecuta nada. Las fases B y C, si se aprueban, serían
`Risk: item 1` (mover datos) y requerirían inventario de referencias antes de tocar nada.

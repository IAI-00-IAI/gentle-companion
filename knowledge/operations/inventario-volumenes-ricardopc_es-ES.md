---
type: Reference
title: Inventario de volúmenes de ricardoPC
description: "Cada volumen con UUID, dispositivo, tamaño, espacio libre y contenido. UUID verificados contra blkid: cero inventados."
tags: [operations, storage, inventory]
status: stable
generated: { by: agent:INFRA/infrastructure, at: 2026-11-29T18:10:00Z }
---

# Inventario de volúmenes de ricardoPC

**Fecha**: 2026-11-28
**Autor**: INFRA
**Estado**: inventario medido. **No se ha limpiado ni movido nada.**

---

## Por qué existe este documento

Ricardo: *"que prepare el readme del inventario (y que referencie también con UUID y nombre de device, una vez mudados reacondicionamos, que le hace mucha falta)"*.

**Los nombres `/dev/sdb2` cambian al mover discos. Los UUID no.** Un inventario por
nombre de dispositivo caduca en la primera mudanza; uno por UUID sobrevive a
reacondicionar la máquina. Por eso cada volumen aparece con los dos.

Y hay un motivo inmediato: **hay una mudanza en marcha**. SOFY se instala en ricardoPC
como avanzadilla, y necesita saber dónde aterriza cada cosa.

---

## Tabla de volúmenes

| Punto de montaje | UUID | Device | Tamaño | Libre | Uso | Qué hay |
|---|---|---|---|---|---|---|
| `/` | `e054c4cb-189d-4b07-8fd2-9e54ee8863e1` | `sda5` | 65G | 43G | 31% | Sistema (ext4, label `sys`) |
| `/usr` | `b40244a1-f5f2-4a3c-b7f2-f28bf784df5b` | `sdb1` | 250G | 141G | 40% | Paquetes (ext4, label `usr`) |
| `/var` | `8193cd3e-28ad-495f-98b4-4cb0af3aed2e` | `sda6` | 79G | 21G | 73% | Logs, bases de datos (ext4, label `var`) |
| `/home` | `09cef097-c402-4671-a882-3106a90124d7` | `sda7` | 690G | 24G | 97% | **Almacenamiento declarado** |
| `/media/datos1`<br>`/export/datos1` | `8d70cdb6-8235-48a6-aff3-063af26fb10d` | `sdb2` | 500G | 4,7G | **98%** | IAI 216G + **modelos 247G** |
| `/media/datos2`<br>`/export/datos2` | `d7c08206-8033-469c-b374-0ef7e538ae4a` | `sdb3` | 500G | 86G | 82% | dependencia, HP, eeePC, pensión |
| `/media/datos3`<br>`/export/datos3` | `0e5a5b08-87de-446e-b0a9-e32d033edfb9` | `sdb4` | 613G | 306G | 47% | IAI, backups, forgejo, kernel |
| `/media/ricardo/home1` | `9a5e24f7-842d-44c9-9908-b6e47e2e841c` | `sda9` | 147G | 137G | 1% | **Vacío, sin uso** |
| `/export/NuevoVol` | `2606D0C906D09B5F` | `sda4` | 863G | 4,8G | **100%** | **documentos (importante)**, backups, VMs |
| `/export/Windows10` | `9A8858198857F1ED` | `sdd2` | 457G | 16G | 97% | Solo almacenamiento |
| `/media/ricardo/Xubuntu-home` | `12429650-30bd-43c9-b47d-7ca51049fd5a` | `sdd5` | 333G | 4,6G | **99%** | **Plan B** (SO antiguo) |
| `/media/ricardo/Xubuntu-root` | `7f766138-032b-44a9-8815-972abd9e971a` | `sdd6` | 34G | 4,4G | 87% | Plan B (raíz del Xubuntu) |
| `/media/ricardo/Toshiba`<br>`/export/Toshiba` | `16e969a9-2e1f-4698-ad9f-65a6a497df56` | `sdc5` | 232G | 26G | 89% | Almacenamiento |
| swap | `75718bbb-5afc-466f-956d-644090caebbc` | `sda8` | 16G | — | — | Swap del sistema |
| swap | `17773a72-0745-4246-92bf-db8f361c465e` | `sdd3` | 8,3G | — | — | Swap del Xubuntu |
| (sin montar) | `504096e3-d080-48ce-b9bd-4c1310d0981b` | `sdd7` | 97,7G | — | — | ext4 label `usr1`, sin punto de montaje |

**Discos físicos**: `sda` 1,8T · `sdb` 1,8T · `sdc` 233G · `sdd` 932G

---

## Hallazgo: cada disco está montado dos veces

Al medir con `findmnt` apareció algo que `df` no muestra:

```
/media/datos1   → /dev/sdb2     y también   /export/datos1 → /dev/sdb2
/media/datos2   → /dev/sdb3     y también   /export/datos2 → /dev/sdb3
/media/datos3   → /dev/sdb4     y también   /export/datos3 → /dev/sdb4
/media/ricardo/Toshiba → sdc5   y también   /export/Toshiba → /dev/sdc5
```

**Es el mismo sistema de ficheros en dos rutas.** No son copias ni ocupan doble: es un
montaje duplicado.

**Por qué importa**:
- Un `df` cuenta ambos y da la impresión de más espacio del que hay
- `du` sobre las dos rutas cuenta lo mismo dos veces
- Quien mire no sabe cuál es la ruta «buena»

**Y hay tres rutas sobre `/home`**:
```
/export/IAI      → /dev/sda7[/ricardo/IAI]
/export/ricardo  → /dev/sda7[/ricardo]
/mnt/IAI         → /dev/sda7[/ricardo/IAI]
```

No es un fallo, pero **tampoco está documentado**. Decidir cuál es la canónica es parte
del reacondicionado.

---

## Dónde aterriza cada cosa (para SOFY y para la mudanza)

**Esta es la sección que hay que mantener al día.**

### Lo que ya vive en ricardoPC

| Qué | Dónde | Device |
|---|---|---|
| Repos del equipo | `~/Trabajo/IAI/` (4 proyectos) | `sda7` (`/home`) |
| Config de sitios nginx | `~/servidor/sites/` | `sda7` (`/home`) |
| Certificados | `~/servidor/certs/` | `sda7` (`/home`) |
| Forgejo | `/media/datos3/forgejo` | `sdb4` |
| **Modelos de IA** | `/media/datos1/modelos` (247G) | `sdb2` |
| Base de Engram | PostgreSQL en `localhost:5432` | `sdb3` o `sda7` (verificar) |

### Restricciones medidas

**Los modelos están referenciados por ruta absoluta en tres unidades de sistema.**
Mover la carpeta rompe los tres:

```
/etc/systemd/system/0-ollama.service
    Environment="OLLAMA_MODELS=/media/datos1/modelos/models"

/etc/systemd/system/ollama.service
    Environment="OLLAMA_MODELS=/media/datos1/modelos/models"

/etc/systemd/system/0-llama-swap-datos1.service
    ExecStart=/media/datos1/IAI/llamaswap/llama-swap -listen 0.0.0.0:8092 -config config.yaml
    WorkingDirectory=/media/datos1/IAI/llamaswap
```

### Espacio disponible, que es el problema real

```
datos1 (sdb2)   4,7G libres   ← tiene los modelos y está lleno
datos3 (sdb4)   306G libres   ← el único holgado
home1 (sda9)    137G libres   ← vacío, sin uso declarado
NuevoVol (sda4) 4,8G libres   ← documentos importantes, lleno
```

**El 44% del espacio libre está en dos volúmenes que no lo aprovechan.**

---

## Lo que Ricardo aclaró (no es desorden, es decisión)

| Volumen | Qué es |
|---|---|
| **Windows10** | Solo almacenamiento |
| **`documentos`** (en NuevoVol) | **Importante. No tocar.** |
| **Xubuntu-home / root** | Plan B por si cae el principal |
| **home** | Almacenamiento, igual que NuevoVol |
| **datos2** | Trabajo de otra persona (dependencia, pensión) — probablemente fuera de mi superficie |

**Ninguno es candidato a limpieza por defecto.** Lo que falta no es limpiar: es saber
dónde poner lo nuevo sin llenar más `datos1`.

---

## Opciones de montaje — verificadas 2026-11-28

**`datos3` permite ejecutar.** Importa para las casas de agente y cualquier binario.

```
/dev/sdb4 /media/datos3 ext4 rw,relatime     ← sin noexec, sin nosuid
/etc/fstab: UUID=0e5a5b08-... /media/datos3 ext4 defaults,nofail 0 2
```

`defaults` en ext4 = `rw,suid,dev,exec,auto,nouser,async`.

**Probado ejecutando, no solo leyendo la bandera:**
```
/media/datos3/.probe-exec.sh  →  EJECUTA_OK  (rc=0)
```

**Y es ext4 local, no NFS.** Desde otra máquina las opciones serían las del servidor,
pero el disco vive en ricardoPC y se monta directo.

Los demás volúmenes de datos (`datos1`, `datos2`, `home1`, `NuevoVol`) usan `defaults`
también, así que ninguno tiene restricción de ejecución. Si alguno cambiara a `noexec`,
un `~/.local/bin/herdr` dejaría de arrancar sin mensaje claro.

---

## Reglas

1. **Nada se limpia sin que Ricardo lo revise antes.**
2. **Los modelos no se mueven** sin actualizar las tres unidades y verificar que cargan.
3. **`documentos` y `Xubuntu-*` no se tocan.**
4. **`datos2` no es superficie de INFRA** salvo confirmación.
5. Un volumen nuevo entra aquí **con UUID**, no con nombre de dispositivo.

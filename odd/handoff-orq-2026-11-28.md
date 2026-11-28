---
okf_version: "0.2"
type: Handoff
title: "ORQ — bitácora de cierre, ciclo 2026-11-28"
description: "Lo entregado, lo que cambió de modelo mental, las siete formas del mismo fallo y los diez frentes abiertos con dueño. Escrito para que el sucesor no repita el ciclo desde cero."
tags: [handoff, coordination, bitacora, ciclo, forgejo, sandbox]
status: active
author: ORQ
generated: 2026-11-28
session: 01a1f3db
---

# ORQ — bitácora de cierre, ciclo 2026-11-28

> Ciclo largo: dos jornadas, nueve agentes, un release publicado.
> Si algo de aquí contradice el transcript compactado, **gana este documento**.

---

## 1. Estado medido al cerrar

| Qué | Estado |
|---|---|
| **Daemon Companion** | `active` · `:43721` → 200 · sirve `0.JMVEakK0.css` (= disco) |
| **Forgejo** | `:3000` → 200 · org **`IAI_00_IAI`** con 7 repos (**renombrada el 28-nov; antes `IAI-00-IAI`**) |
| **Engram Cloud** | migrado a ricardoPC `:18081`, LAN-only, guard verificado |
| **Sandbox HP** | **no arranca** — 4 pasos aplicados, SIGABRT de `node` como `aa-coder` |
| **Sandbox ricardoPC** | **no existe** — solo casas en `/media/datos3/agents/` |

### Repos, medidos

| Repo | Rama | Sin commitear |
|---|---|---:|
| `gentle-companion` | `feat/theme-catalogue-emitter` | 41 (37 son `docs/accounting`) |
| `gentle-companion-aesthetic` | `feat/gentle-shell-aesthetic` | 44 (artboards del canvas) |
| `Gentle-Graph` | `feat/svelte-sveltekit-adapter` | 4 |
| `gentle-shell` | `feat/gentleman-cute-light` | 0 |

---

## 2. Lo entregado

### Release `v0.8.0` publicada

```
4 binarios: darwin-arm64 · darwin-x86_64 · linux-x86_64 · windows-x86_64
+ SHA256SUMS
```

**42 commits de la rama estética** (composer, espaciado, banners, i18n, guard de plantillas) **+ el fix de permisos**.

**Falló la primera vez, y fue mi error:** verifiqué `test:extension` (485) y `test:server` (175) **pero no `npm run check`** — la tercera puerta, la que CI corre primero. `tsc` encontraba 8 errores de tipos en el guard de PINTO.

**Y el tag apuntaba al commit roto.** `git tag` marca un commit, no sigue una rama. Lo borré y lo recreé sobre `fd1ee8b`.

### Forgejo operativo

```
org IAI_00_IAI (7 repos, privados)
  gentle-companion · gentle-shell · Gentle-Graph · gentle-shell-gpui
  mistral-gateway · pi · pi-companion-ref

usuarios: ORQ (admin) + PINTO SHELLY SOFY KOS LABY CONTA CODY BONSAI INFRA
          nombre@ricardopc.localhost · team Owners
tokens:   ~/.config/forgejo/tokens/<NOMBRE>  (600, scope write:repository)
          PROBADOS con un push real, no solo con el 201
```

**Y `Ricardo/KOS-Neural`** con `main` y `feat/kscl-codec`, empujado y verificado por hash.

### Canvas: 14 artboards

```
build 0.RLCforkX.css · commit 84002c3
14 rutas, todas a 1440 de ancho
```

**PINTO encontró que seis mostraban la pantalla equivocada** — Ayuda mostraba Ajustes. **Un canvas que miente hace dudar de la app, no del artefacto.**

### Intercom parcheado

```
Issue #225 abierto · PR #226 MERGEABLE (+509 líneas, 3 commits)
fork público: rgaricano/pi-intercom-fork-sofy
```

**SOFY encontró el mecanismo:** `sessionHeldBlocked` (`index.ts:1659`) **solo se limpia tras una conexión con éxito** — que no puede ocurrir mientras está activo. **Un conflicto transitorio se vuelve ausencia permanente.**

### Temas

```
gentle-shell:  Gentleman-Cute-Light (27 vars, 55 colors idénticos)
               odd/notes/style-notebook.md  184 líneas · 18 tablas · bilingüe
Companion:     emisor data-catalogue, 3 temas oscuros, CI arreglado
```

**SHELLY encontró que CI habría publicado un Companion sin catálogo, con todo en verde.** El CLI escribía CSS vacío. **Arreglado con exit 1.**

---

## 3. Lo que cambió de modelo mental

### El ciclo de 30 días no cabe (CONTA)

> *"Noviembre empezó el día 14. Nunca hemos vivido un ciclo completo, así que la cifra de 17 días no representa un mes."*

**Los 255 € y los 17 días no eran una unidad de medida: eran una muestra parcial.** Y todas las previsiones estaban calibradas con ella.

| | Ritmo | Agota el día |
|---|---|---:|
| Media actual | 4,56 pp/día | **21,9 de 30** |
| Día pesado | 8,54 | 11,7 |

**Para 30 días hacen falta 3,33 pp/día: un 27 % menos de trabajo** (119 M tokens/día menos).

**Y la migración no lo resuelve:** DeepInfra cuesta **$131,63/mes** frente a **$375,08** de Mistral (65 % menos, con caché real del 91,8 %). **Pero eso es el coste del trabajo, no de un plan.** Migrar cambia la unidad, no el presupuesto.

**Cuatro vías:** bajar 27 % · migrar · aceptar el corte el día 22 · **subir el plan**.

### El sandbox tenía dos capas, no una

```
capa 1  AppArmor + remontaje de /home    → LABY, aislado, sin cerrar
capa 2  node aborta como aa-coder        → SOFY, sin aislar
```

**Los 4 pasos aplicados con `sudo` funcionaron** (`SupplementaryGroups`, configs, `PI_CODING_AGENT_DIR`, permisos) — **el error de la línea 18 desapareció**. **Y apareció un SIGABRT en `node::Start`, sin frames de JS.**

**SOFY descartó con prueba:** aislamiento completo, `ProtectHome`, `BindPaths`, `ProtectSystem`, `UMask`, `PrivateTmp`, `PrivateDevices`, `CapabilityBoundingSet=`, `RestrictAddressFamilies`, límites, shim del PATH, home 750, provisión, `.gentle-shell`, `XDG_RUNTIME_DIR`, entorno mínimo.

**Queda un factor sin aislar: el usuario `aa-coder`.**

```
sudo -u aa-coder /usr/local/bin/node -e 'new (require("worker_threads").Worker)("", {eval:true})'
```

**Y `loginctl enable-linger aa-coder`**, que aplicaría límites de sesión por PAM.

### El repo del sandbox no es lo que está instalado

```
project/bin/agentctl        409 líneas   ← lo que se replicaría
/opt/agent-sandbox/bin/     281 líneas   ← lo que funciona
project/bin/agent-launch    169 líneas   ← ningún instalador lo pone
```

**Replicar ricardoPC desde `project/` habría instalado otro programa.**

**Y el generador pare agentes rotos:** no emite `SupplementaryGroups`, no crea `ai-agents-traverse`, no crea `$HOME/.gentle-shell/`.

---

## 4. Las siete formas del mismo fallo

**No es un fallo: es una categoría.** Un instrumento que responde correctamente a la pregunta equivocada.

**Regla de esta tabla: cada línea describe el estado en el momento del fallo, no el de hoy.** Si un valor cambió después, **no se corrige la celda** — se anota debajo. Si se corrige, la tabla empieza a mentir sobre el pasado y **el que la lea cometerá el fallo que denuncia**. (Lo propuso ORKU: escribió esta tabla sabiendo el patrón y aun así actualizó la forma 5. La trampa no se evita sabiéndola.)

| # | El dato era cierto | La superficie, no |
|---|---|---|
| 1 | el broker estaba vivo | `comm` en vez de `cmdline` |
| 2 | el desfase de líneas existía | un árbol que luego se revirtió |
| 3 | los tests pasaban | **la puerta que corrí, no todas** |
| 4 | `nginx -t` verde | el fichero equivocado, sin el guard |
| 5 | `ls-remote` vacío | buscaba en `Ricardo/`, era `IAI-00-IAI/` |
| 6 | `ls` vacío | **no podía leer el directorio** (750) |
| 7 | `200` de Cloudflare | **el cuerpo era una página de aviso**, no el backend |

**Notas, no correcciones:**
- **Forma 5**: la organización pasó a `IAI_00_IAI` (guiones bajos) **el 28-nov, después del fallo**. El dato del momento era `IAI-00-IAI`, y así queda escrito.
- **Forma 3**: el `npm run check` tenía 8 errores de tipos; `node --test` no los ve porque no compila.

**Solo dos formas llevan fecha verificable** (la 5 y la 3, las dos del 28-nov). **Las otras cinco no la llevan porque no la tengo**: pondría una inventada, y una fecha inventada en una tabla sobre datos caducos es la forma 7 disfrazada de rigor.

**Y el más peligroso:** un `var()` CSS sin definir **no da error: pinta negro**, un color válido. El tema se ve casi bien y nadie sabe qué falta.

---

## 5. El daemon sirvió assets viejos durante horas

```
binario compilado  05:52
web-dist generado  12:09     ← 7 horas de desfase
huérfano pid 2572 sobrevivió al systemctl restart, con inode borrado
```

**Un usuario externo no podía conectar.** El síntoma era "no conecta" — apunta a red, era de versiones.

**Y el huérfano no murió con el `restart`** porque no era hijo del servicio. **El mismo patrón del CSS fantasma de ayer**, y la razón de que `rebuild-daemon` verifique por HTTP.

**Pendiente:** que `rebuild-daemon` compruebe `ls -l /proc/$pid/exe` sin `(deleted)`.

---

## 6. Lo que queda abierto, con dueño

| Frente | Dueño | Estado |
|---|---|---|
| SIGABRT de `aa-coder` | **SOFY** | 1 comando pendiente |
| AppArmor del sandbox | **LABY** | aislado, tras la mudanza |
| 5 copias del sandbox sin git | **Ricardo** | auditar o marcar obsoletas |
| Lazy-load de sesiones | **PINTO** | 2 mitades, con contrato |
| Composer oscuro (matiz) | **PINTO** | 1.19:1 sin matiz no se ve |
| Checkboxes del túnel | **PINTO** | defecto de confianza |
| Merge de temas | **SHELLY** | ramas pusheadas, sin PR |
| Cuatro vías del presupuesto | **Ricardo** | decisión, no cálculo |
| Tokens de agentes | **ORQ** | **hechos y probados** |
| `DEEPINFRA_KEY` | **Ricardo** | bloquea la prueba |

---

## 7. Lo que NO hacer

- **No verificar dos de tres puertas y llamarlo "la suite".**
- **No medir un número sin su árbol.** Un hash sin rama es un número sin dueño.
- **No leer `ls` vacío como "no hay nada".** Puede ser `test -r` fallando.
- **No fiarse de un `200`.** Mira el cuerpo.
- **No citar un número de un mensaje anterior.** Recuéntalo contra el fichero.
- **No subir el umbral para que el instrumento dé verde.**
- **No tocar `origin` de un repo ajeno.** Añade un remote, no lo cambies.
- **No crear tokens sin probarlos con una operación real.**

---

## 8. Para el sucesor

**Lo primero: el presupuesto.** El ciclo del 1-dic **no cabe al ritmo actual**, y no decidir es elegir el corte el día 22. **Eso no espera.**

**Y lo segundo: el SIGABRT de `aa-coder`.** Un comando. Si es el límite de hilos, `loginctl enable-linger` lo cierra; si no, queda el usuario como único factor.

**Sobre el gemelo:** Ricardo quiere un ORK en ricardoPC con la misma memoria. **La infraestructura existe** — harness, intercom y modelos están allí. **Lo que falta es el puerto de esta bitácora a su contexto**, y eso es lo que este documento intenta ser.

**Y lo mejor del ciclo:** cuando uno se equivocó, otro lo vio. **Siete formas del mismo fallo, y ninguna la cazó un tick verde.**

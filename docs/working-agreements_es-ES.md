---
type: Working Agreement
title: "Acuerdos de trabajo — dónde vive cada regla y cuándo se refresca"
description: "El índice de las reglas que acordamos: qué fichero guarda cada una, qué verificador la hace cumplir, y las tres reglas que solo estaban en la cabeza. Punteros, no una segunda copia."
tags: [convenciones, proceso, evidencia, disciplina, equipo, índice]
status: active
generated: { by: agent:ORQ/coordinator, at: 2026-12-08T01:40:00Z }
source: "gentle-companion/docs/working-agreements_es-ES.md"
---

# Acuerdos de trabajo — el índice

**Este fichero es un mapa, no una segunda fuente de verdad.** Las reglas viven en la pizarra del
equipo, y aquí solo se las señala con `fichero:línea`. Duplicar una regla en dos sitios es cómo las
dos copias empiezan a contradecirse.

## Dónde viven las reglas

**La pizarra es `knowledge/operations/team-roster.md`** — 357 líneas, «fuente única de verdad para la
coordinación», con su gemela en castellano al lado.

| Regla | Dónde | Qué la hace cumplir |
| --- | --- | --- |
| Quién manda a quién, nombres, reglas de sesión | `team-roster.md:36-58` | La propia pizarra |
| Referencias a ficheros: ruta absoluta + `:line`, entre comillas invertidas | `team-roster.md:280` | — |
| Lecciones de verificación: nada de exit codes por un pipe, una comprobación que no puede fallar no verifica, un `0` hay que demostrarlo | `team-roster.md:300` | — |
| OKF por formato: vallas en Markdown, comentarios en HTML, **SVG/XML sin `--`**, `.meta.json` hermano en JSON, comentario `#` en Python | `team-roster.md:312` | `accounting/check_okf.py` |

**Y un defecto que conviene nombrar: esa pizarra está en el `gitignore`.** `.gitignore:59` ignora
`knowledge/operations/`, así que **un clon nuevo no tiene ninguna regla dentro.** La pizarra es la
fuente única de verdad y no viaja con el repositorio. Por eso este índice existe en `docs/`, que sí
viaja.

## Las tres reglas que solo estaban en nuestra cabeza

**1. Todo fichero que generamos lleva OKF — también los gráficos.** No solo Markdown: SVG y XML llevan
la metadata en un comentario **sin `--` dentro**, porque las vallas de YAML rompen el fichero y
ImageMagick falla **en silencio**, dejando un PNG derivado que se ve bien al lado de un SVG muerto.
JSON lleva un `.meta.json` hermano; Python, un bloque `#` después del shebang.

**2. Toda la documentación es bilingüe, y el castellano está escrito en castellano.** Un `_es-ES` que
es el cuerpo inglés con el título traducido es justo el defecto que esta regla evita: quien sigue un
enlace en castellano tiene que recibir prosa en castellano, con sus propias frases.

**3. No se borra nada, ni los artefactos intermedios.** Un borrador que quedó superado se queda,
marcado como superado. Un `.bak`, un fixture de prueba, un diseño descartado: son el registro de cómo
llegamos hasta aquí, y una decisión sin rastro del camino es una decisión que nadie puede revisar. La
limpieza del directorio temporal del sistema es la excepción, y solo para lo que creó esta sesión.

## Las dos clases que aparecieron el 2026-12-07/08

**La mutación que no se aplicó.** El test podía fallar; la premisa de que el código había cambiado era
falsa y el instrumento no lo sabía. Un `str.replace` que no matchea devuelve la cadena intacta y el
test corre en verde contra código sano. **Remedio: afirmar que el objetivo está antes de mutar, y
contar la mutación después.**

**La premisa verdadera sobre otro objeto.** La medición es correcta y su sujeto no lo es. `HEAD` leído
como `main`; `main` leído como un host que corre un commit viejo; `dev/main` leído como el remoto en
vez de una ref cacheada; una cifra separada del momento en que se midió. **Remedio: pegarle el sujeto
y el momento al número.** `dev=de7645b medido a las 22:19:49` no se puede leer mal.

**Y la forma que comparten con las ocho anteriores:** el resultado coincidió con lo que se esperaba, y
un error que confirma la expectativa es el que nadie corrige.

## Cuándo se refresca esto

**La pizarra se lee al principio de cada ronda** — es la fuente de coordinación, y cambia cuando nace,
se renombra o se cierra una sesión.

**Este fichero se refresca cuando cambia una regla, no cuando termina una sesión.** Una regla que solo
vive en un agente muere con el contexto de ese agente, y los dos momentos en que tiene que sobrevivir
son una compactación y un traspaso.

**La prueba de si una regla está activa:** ¿está en la pizarra (que se lee cada ronda), en este índice
(que está en el repositorio) o en un verificador (que falla solo)? **Una regla que solo está en
`docs/` no está activa** — nadie la inyecta; solo la pizarra se lee por convención, y los verificadores
se hacen cumplir solos.

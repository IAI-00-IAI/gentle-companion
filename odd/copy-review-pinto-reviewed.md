---
type: Review Reply
title: Copy reviewe — Spanish wording (PINTO) - Ricardo reviewed
description: "Strings PINTO wrote in Spanish and wants checked before they stand. Tabular, no prose. Three are already committed; the rest are blocked pending Ricardo's wording."
status: awaiting-review
source: "gentle-companion-aesthetic/odd/copy-review-pinto.md"
Author: Ricardo (_00_)
Version: Rev0.0.2
generated: 2026-11-23
---

# Copy review — Spanish wording

Ricardo: *"si tenéis dudas con la traducción decídmelo, que con el inglés me apaño y el castellano es lo mío"*.

Two blocks below. **A** is already committed and can be corrected in place. **B** is not
written yet — it waits for your wording, so nothing is invented first and fixed later.

---

## A. Already committed — needs a second opinion

| Key | English (current) | My Spanish (committed) | Where it shows |
|---|---|---|---|
| `session.detail.thought` | Thought for a moment | Pensó un momento | Session detail, thinking timer under 2 s |
| `session.detail.thought.seconds` | Thought for {n}s | Pensó {n}s | Same, under 1 min |
| `session.detail.thought.minutes` | Thought for {m}m {s}s | Pensó {m}m {s}s | Same, over 1 min |
| `sessiontable.caption` | Sessions with their workspace, model and status. {label} | Sesiones con su espacio de trabajo, modelo y estado. {label} | Screen-reader caption on the sessions table (home page) |
| `permissions.notifications.test.description` | Send a test notification to check that alerts arrive on this device. | Envía una notificación de prueba para comprobar que las alertas llegan a este dispositivo. | Body of the real test notification pushed to the device |

Notes worth knowing before you change anything:
- `session.detail.thought` is only used below **2 seconds**. "Pensó un momento" reads as a
  completed action; if you prefer present, "Pensando un momento" fits the live timer better.
- `sessiontable.caption` is **screen-reader only** (`sr-only`), never seen on screen. Complete
  sentences are correct there; commercial copy would be wrong.
- `permissions.notifications.test.description` is the **body of an OS notification**, so length
  matters — some systems truncate around 100 characters. The Spanish is 92.

---

## B. Not written yet — needs your wording first

These are **hardcoded in English today**, so they are visible bugs, not a style question.
I have deliberately not translated them: you asked to see them first.

### B1. `ui/src/lib/TerminalPopup.svelte`

| English today | My proposal | Where it shows |
|---|---|---|
| Pi popup | Ventana de Gentle-Shell | Popup heading |
| Connected to your terminal | Conectado a tu terminal | Popup status |
| Terminal view | Vista de terminal | Section heading |
| More terminal keys | Más teclas del terminal | Button/aria |
| Send text | Enviar texto | Button |
| Send text to Pi | Enviar texto a Gentle-Shell | Button aria |
| Send Escape to the popup | Enviar Escape a la ventana | Button title |
| Send Escape to close the terminal popup | Enviar Escape para cerrar la ventana del terminal | Button title |
| Back / Esc | Atrás / Esc | Hint |
| Scroll view down | Desplazar la vista abajo | aria |
| Smaller terminal text | Texto del terminal más pequeño | aria |
| Terminal view controls | Controles de la vista del terminal | aria |
| Waiting for the popup to render… | Esperando a que se dibuje la ventana… | Status |

### B2. `ui/src/lib/AskSheet.svelte`

| English today | My proposal | Where it shows |
|---|---|---|
| Answer | Responder | Button |
| Choose any | Elige cualquiera | Radio group hint |
| Later | Más tarde | Button |
| Other | Otro | Radio option |
| Question from Pi | Pregunta de Gentle-Shell | Sheet heading |
| Write your own answer | Escribe tu propia respuesta | Textarea placeholder |
| Your own answer | Tu propia respuesta | Textarea label |
| Your answer | Tu respuesta | Textarea placeholder |

### B3. `ui/src/lib/AutomatedSessionBadge.svelte`

| English today | My proposal | Where it shows |
|---|---|---|
| Automated · answers only | Automatizada · solo respuestas | Visible badge on an automation-driven session |

### B4. The long warning — blocked on scope, not on wording

`src/git-changes.ts:124`, consumed by `src/bridge.ts:9`. Lives in the **root `src/`**, not in
`ui/`. Currently hardcoded English:

> Only recorded session edits and applied Pi-Jar subagent files are shown. Shell-only edits or
> delegates without an applied-file report may be missing; shared files can include other changes.

**Not translated, deliberately.** Two open questions before wording matters:
1. Does `src/` (the bridge / daemon side) fall inside translation scope at all, or is this
   diagnostic text that stays English?
2. If it does: my draft is below, and it is long enough that wording is worth your pass.
   > Solo se muestran las ediciones registradas de la sesión y los archivos de subagente
   > aplicados de Pi Jar. Pueden faltar ediciones hechas solo desde la shell, o delegados sin
   > informe de archivos aplicados; los archivos compartidos pueden incluir cambios de otros.

---

## C. Two things I decided, so you can overrule them

**`sessiontable.model.mobile` and `sessiontable.model.none` have identical text** ("No model" /
"Ningún modelo"). Different contexts, same wording. I left them equal rather than inventing a
distinction the interface does not make. If the mobile one should read differently, say so.

-NO- 
**"Pi" stays as "Pi"** inside phrases (Pi popup, Question from Pi, Sesión de Pi). Only the  
surrounding words are translated. Renaming the product token was ruled out separately, and
`Pi-Jar` keeps its name — you confirmed that.
-SI-
**"Pi" don't stays as "Pi"** inside phrases, Gentle Shell does (Gentle Shell popup, Question from Gentle Shell, Sesión de Gentle Shell). Only the  
surrounding words are translated. Renaming the product token was ruled out separately, and
`Pi-Jar` keeps its name — you confirmed that
---

## How to answer

Cheapest for you: reply with the rows that are wrong and the wording you prefer. I do not need
a full table back. Anything you do not mention I will take as acceptable.

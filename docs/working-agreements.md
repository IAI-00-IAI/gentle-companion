---
type: Working Agreement
title: "Working agreements — where each rule lives, and when it refreshes"
description: "The index of our agreed rules: which file holds each one, which checker enforces it, and the three rules that were only in our heads. Pointers, not a second copy."
tags: [conventions, process, evidence, discipline, team, index]
status: active
generated: { by: agent:ORQ/coordinator, at: 2026-12-08T01:40:00Z }
source: "gentle-companion/docs/working-agreements.md"
---

# Working agreements — the index

**This file is a map, not a second source of truth.** The rules live in the team board, and this points
at them with `file:line`. Duplicating a rule in two places is how the two copies start disagreeing.

## Where the rules live

**The team board is `knowledge/operations/team-roster.md`** — 357 lines, "single source of truth for
coordination", with its Spanish twin beside it.

| Rule | Where | Enforced by |
| --- | --- | --- |
| Who orders whom, naming, session rules | `team-roster.md:36-58` | The board itself |
| File references in conversation: absolute path + `:line`, in backticks | `team-roster.md:280` | — |
| Verification lessons: no exit code through a pipe, a check that cannot fail verifies nothing, a 0 must be proven | `team-roster.md:300` | — |
| OKF by format: Markdown fences, HTML comments, **SVG/XML without `--`**, JSON sibling `.meta.json`, Python comment | `team-roster.md:312` | `accounting/check_okf.py` |

**And a defect worth naming: that board is `gitignore`d.** `.gitignore:59` ignores
`knowledge/operations/`, so **a fresh clone has no rules in it.** The board is the single source of
truth and it does not travel with the repository. That is why this index exists in `docs/`, which does.

## The three rules that were only in our heads

**1. Every file we generate carries OKF — including graphics.** Not just Markdown: SVG and XML carry
the metadata in a comment **without `--` inside**, because YAML fences break the file and ImageMagick
then fails **silently**, leaving a derived PNG that looks fine beside a dead SVG. JSON gets a sibling
`.meta.json`; Python gets a `#` block after the shebang.

**2. All documentation is bilingual, and the Spanish is written in Spanish.** An `_es-ES` that is the
English body with a translated title is the defect this rule exists to prevent — a Spanish reader who
follows a Spanish link must get Spanish prose with its own sentences.

**3. Nothing is deleted, not even intermediate artifacts.** A draft that was superseded stays, marked
superseded. A `.bak`, a scratch fixture, a rejected design: they are the record of how we got here, and
a decision with no trace of the road is a decision nobody can re-examine. Cleanup of the OS temp
directory is the exception, and only for what this session created.

## The two classes added on 2026-12-07/08

**A mutation that did not apply.** The test could have failed; the premise that the code changed was
false and the instrument did not know. A `str.replace` that does not match returns the string
unchanged and the test runs green against healthy code. **Fix: assert the target is present before
mutating, and count the mutation after.**

**A true premise about another object.** The measurement is correct and its subject is not.
`HEAD` read as `main`; `main` read as a host running an older commit; `dev/main` read as the remote
instead of a cached ref; a figure stripped of the moment it was measured. **Fix: glue the subject and
the moment to the number.** `dev=de7645b measured at 22:19:49` cannot be misread.

**And the shape they share with the eight before them:** the result matched what was expected, and an
error that confirms the expectation is the one nobody fixes.

## When these refresh

**Read the board at the start of every round** — it is the coordination source, and it changes when a
session is born, renamed, or closed.

**Refresh this file when a rule changes, not when a session ends.** A rule that only lives in an agent
dies with that agent's context, and the two moments it must survive are a compaction and a handover.

**The test of whether a rule is active:** is it in the board (read each round), in this index (in the
repository), or in a checker (it fails on its own)? **A rule in `docs/` alone is not active** — nothing
injects it; only the board is read by convention, and the checkers enforce themselves.

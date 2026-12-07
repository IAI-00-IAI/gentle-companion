# Paginating the activity feed from the archive

After a restart the feed refills only the last 100 transcript records. Two pages exhaust that window,
the daemon answers `hasMore: false`, and the client stops asking — while the transcript may hold
12,000 lines. Ricardo described it as "a ceiling set by opening the companion", and it is exactly that:
`TRANSCRIPT_TAIL_RECORDS = 100`.

## Specs

**S1.** The cursor is a **byte offset** in the transcript, not a line number. Counting lines requires
reading everything before the one you want; an offset is a seek.

**S2.** `hasMore` comes from the **offset**, not from the in-memory store. If the offset reached 0
there is nothing before it; otherwise there is, even when the store holds nothing.

**S3.** Reading older history does **not** grow the in-memory log. The store stays a cache of the tail;
the file answers the old pages. Growing the window instead would let `MAX_MESSAGES = 800` evict
exactly what the reader is looking at.

**S4.** The page is the same shape the client already consumes, so nothing in the interface changes to
read old history.

**S5.** Cancellation checks before and after each page read. A page read from the file takes longer
than one from memory, so a reader who scrolls back down has work in flight that is no longer wanted.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S4 | inline | — |
| T2 | S5 | PINTO | — |

## Log

L1 (user): la sesión no carga más allá de lo que trajo al abrir.
L2 (PINTO): el tope está en `TRANSCRIPT_TAIL_RECORDS = 100`, no en el scroll.
L3 (PINTO): la cancelación va aparte del tope; Ricardo excluyó sólo el tope.

## The scar at the join, sized

**A gap, measured, and left in place with a number on it.** A 7,374-record transcript:

- the opening page comes from the store, and its cursor jumps to the archive;
- 48 feed entries — **0.52% of 9,262** — sit in a **528-second stretch** between the opening page and
  the first archive page, and neither source emits them;
- it is not a duplicated record at the seam: it is a stretch nobody answers.

Closing it means answering from the store until it is exhausted while carrying two cursors — `seq`
for the store, byte for the file. **Tried and reverted:** it made three tests describe a contract they
had not described, and two live cursors in one walk is a larger change than 0.52% warrants.

Written down because a debt with a size can be decided, and an unmeasured one cannot. If a reader ever
notices a visible jump when crossing the frontier, this is the number that says whether it is worth
the change.

L4 (PINTO): el hueco no es un registro duplicado, es un tramo que ninguna fuente emite.

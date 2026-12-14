import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { savedTitles, TITLE_ENTRY } from "../src/title.ts";

/**
 * **A stored custom entry is read by shape, never by presence.**
 *
 * `appendEntry` writes into an append-only transcript that outlives the code that wrote it, so a reader runs
 * over every shape the extension has *ever* written — plus whatever a future version writes. **The defect this
 * pins is the one that made a session unopenable in another extension today:** a guard of `if (!details)`
 * passes on a `details` that is truthy and the wrong shape, and the renderer then throws on a missing field.
 * **A renderer that throws kills the process, and the entry stays in the transcript — so the session dies on
 * every attempt to open it, permanently.**
 *
 * Here the wrong shape is the real one: `{ federatedAsk, outcome }` under the *same* `customType` that carries
 * `{ key, title }`.
 */
describe("stored custom entries are read by shape", () => {
  it("ignores the wrong shape under the right custom type, instead of throwing on it", () => {
    const entries = [
      { type: "custom", customType: TITLE_ENTRY, data: { federatedAsk: "ask-1", outcome: "settled" } },
      { type: "custom", customType: TITLE_ENTRY, data: null },
      { type: "custom", customType: TITLE_ENTRY, data: { key: "a", title: 42 } },
      { type: "custom", customType: TITLE_ENTRY, data: { key: "a" } },
    ];
    assert.deepEqual(savedTitles(entries), new Map(), "no shape matches, so nothing is read and nothing throws");
  });

  it("still reads the shape it knows", () => {
    const titles = savedTitles([{ type: "custom", customType: TITLE_ENTRY, data: { key: "a", title: "  Fix  " } }]);
    assert.equal(titles.get("a"), "Fix");
  });

  it("ignores another type's entry that happens to carry the same fields", () => {
    // A reader keyed on fields alone would adopt a stranger's entry; the type is part of the match.
    const titles = savedTitles([{ type: "custom", customType: "companion.tasks", data: { key: "a", title: "Fix" } }]);
    assert.equal(titles.size, 0);
  });
});

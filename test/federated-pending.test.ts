import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeFederatedPending } from "../src/federated-pending.ts";

const ask = (peer: string, id: string, session = "work") => ({ peer, ask: id, session });

describe("federated pending questions, as another extension reports them", () => {
  it("passes a well-formed list through unchanged, in the order it arrived", () => {
    // The sender orders by (peer, ask) so a redraw shows no movement that is not a change; re-sorting here
    // would give one list two orders.
    const items = [ask("6f6285b6", "ask-2"), ask("6f6285b6", "ask-9"), ask("a1b2c3d4", "ask-1")];
    assert.deepEqual(normalizeFederatedPending({ asks: items }), items);
  });

  it("keeps two peers' identical ask ids apart, which is the whole reason the key has two parts", () => {
    // Two peers may both mint `ask-1`. Keyed by the id alone, the second would overwrite the first in
    // silence — the defect this list exists to make impossible.
    const items = [ask("6f6285b6", "ask-1"), ask("a1b2c3d4", "ask-1")];
    assert.equal(normalizeFederatedPending({ asks: items })?.length, 2);
  });

  it("treats an empty list as a fact: nothing is waiting", () => {
    // `[]` means «nothing pending» and must be accepted; `undefined` means «I could not read this».
    assert.deepEqual(normalizeFederatedPending({ asks: [] }), []);
  });

  it("refuses a report it cannot believe, rather than clearing the badge", () => {
    // «I could not read this» and «there is nothing waiting» must not look alike: the second turns the badge
    // off while a question is still open.
    for (const bad of [undefined, null, 42, "asks", {}, { asks: "nope" }, { asks: [null] }]) {
      assert.equal(normalizeFederatedPending(bad), undefined, `${JSON.stringify(bad)} must be refused`);
    }
  });

  it("refuses an entry whose id or peer could not match the answer", () => {
    const bad = [
      ask("6f6285b6", ""),                    // empty id
      ask("6f6285b6", "ask 1"),               // space: outside the alphabet ids use
      ask("6f6285b6", "x".repeat(65)),        // longer than any id
      ask("6F6285B6", "ask-1"),               // fingerprint is lowercase hex
      ask("6f628", "ask-1"),                  // neither the prefix's 8 nor the origin's 64
      ask("6f6285b6", "ask-1", ""),           // no session to show
      ask("6f6285b6", "ask-1", "wor\u0000k"), // control characters do not belong in a rendered label
    ];
    for (const entry of bad) {
      assert.equal(normalizeFederatedPending({ asks: [entry] }), undefined, `${JSON.stringify(entry)} must be refused`);
    }
  });

  it("refuses a duplicated (peer, ask) instead of deduplicating it", () => {
    // Two entries for one question would render twice and one of them would be a lie. Deduplicating here
    // would hide a producer's bug — and hiding it is how it lives for months.
    const duplicated = [ask("6f6285b6", "ask-1"), ask("6f6285b6", "ask-1", "other")];
    assert.equal(normalizeFederatedPending({ asks: duplicated }), undefined);
  });

  it("refuses a list longer than the console can show", () => {
    // The list is rendered, not paged. An unbounded one is a promise this side cannot keep.
    const many = Array.from({ length: 201 }, (_, index) => ask("6f6285b6", `ask-${index}`));
    assert.equal(normalizeFederatedPending({ asks: many }), undefined);
    assert.equal(normalizeFederatedPending({ asks: many.slice(0, 200) })?.length, 200);
  });
});

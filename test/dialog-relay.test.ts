import assert from "node:assert/strict";
import { test } from "node:test";
import { relayDialogs } from "../src/ask.ts";

const hang = () => new Promise<never>(() => {});
const channel = {
  ask: (_request: unknown, signal?: AbortSignal) =>
    new Promise<null>(resolve => {
      if (signal?.aborted) return resolve(null);
      signal?.addEventListener("abort", () => resolve(null), { once: true });
    })
};

function fakeUi() {
  const notices: string[] = [];
  const ui: any = {
    select: hang,
    confirm: hang,
    input: hang,
    editor: hang,
    custom: async () => undefined
  };
  const tools = { claim: () => undefined };
  return { ui, tools, notices };
}

test("relayed select, confirm and input time out to their defaults with a visible notice", async () => {
  const { ui, tools, notices } = fakeUi();
  relayDialogs(ui, channel as any, tools as any, undefined, { dialogTimeoutMs: () => 25, onNotice: text => notices.push(text) });
  assert.equal(await ui.select("Pick one", ["a", "b"]), undefined);
  assert.equal(await ui.confirm("Proceed?", "Sure?"), false);
  assert.equal(await ui.input("Name?", "x"), undefined);
  assert.equal(notices.length, 3);
  assert.match(notices[0], /Unanswered question: "Pick one" — cancelled after 1 s\./);
  assert.match(notices[1], /Unanswered question: "Proceed\?"/);
});

test("a relayed editor call times out instead of hanging forever", async () => {
  const { ui, tools, notices } = fakeUi();
  relayDialogs(ui, channel as any, tools as any, undefined, { dialogTimeoutMs: () => 25, onNotice: text => notices.push(text) });
  assert.equal(await ui.editor("Notes?", ""), undefined);
  assert.match(notices[0], /Unanswered question: "Notes\?" — cancelled after 1 s\./);
});

test("in RPC mode ui.custom cancels with a visible notice and does not call the component", async () => {
  const { ui, tools, notices } = fakeUi();
  let called = false;
  ui.custom = async () => { called = true; return "original"; };
  relayDialogs(ui, channel as any, tools as any, undefined, { mode: () => "rpc", onNotice: text => notices.push(text) });
  const result = await ui.custom(() => { throw new Error("factory must not run in RPC"); });
  assert.equal(result, undefined);
  assert.equal(called, false);
  assert.match(notices[0], /needs the TUI/);
});

test("in TUI mode ui.custom still delegates to the original component", async () => {
  const { ui, tools } = fakeUi();
  let original = false;
  ui.custom = async () => { original = true; return "tui"; };
  relayDialogs(ui, channel as any, tools as any, undefined, { mode: () => "tui" });
  assert.equal(await ui.custom(() => undefined), "tui");
  assert.equal(original, true);
});

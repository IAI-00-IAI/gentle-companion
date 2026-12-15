import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { writeLockPid } from "../src/daemon.ts";

/**
 * **The lock's handle is closed even when writing the PID fails.**
 *
 * This is the defect that killed live sessions: `close()` sat on the happy path, the outer `catch` swallowed a
 * `writeFile` failure, and the `FileHandle` was dropped unclosed. **Node turns a handle collected without being
 * closed into an uncaught exception, which kills the host process** — the Pi session died minutes later, far
 * from the lock that caused it. **With the version mismatch above, every retry opened a lock, so one failed
 * write anywhere left a handle waiting to fire.**
 */
const fake = (writeFile: () => Promise<unknown>, close: () => Promise<void>) => {
  const calls = { writes: 0, closes: 0 };
  return {
    calls,
    handle: {
      writeFile: async () => { calls.writes += 1; return writeFile(); },
      close: async () => { calls.closes += 1; return close(); },
    },
  };
};

describe("the spawn lock closes its handle on every path", () => {
  it("closes after a successful write", async () => {
    const { handle, calls } = fake(async () => undefined, async () => undefined);
    await writeLockPid(handle, "1234");
    assert.deepEqual(calls, { writes: 1, closes: 1 });
  });

  it("closes when the write throws, and still reports the failure", async () => {
    // The failure has to reach the caller: the outer catch decides whether the lock is stale, and it must not
    // be told the write succeeded.
    const { handle, calls } = fake(async () => { throw new Error("ENOSPC"); }, async () => undefined);
    await assert.rejects(() => writeLockPid(handle, "1234"), /ENOSPC/);
    assert.deepEqual(calls, { writes: 1, closes: 1 }, "the handle is closed exactly once, on the failure path");
  });

  it("does not hide a close failure, because a handle that did not close is the defect itself", async () => {
    const { handle } = fake(async () => undefined, async () => { throw new Error("EBADF"); });
    await assert.rejects(() => writeLockPid(handle, "1234"), /EBADF/);
  });
});

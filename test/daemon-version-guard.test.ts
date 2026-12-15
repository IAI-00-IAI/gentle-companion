import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseServerVersion } from "../src/daemon.ts";

/**
 * **The `--version` guard reads the version token, not the line.**
 *
 * The binary learned to name its source (`0.9.1 (70c4eb5a)`), and the guard still compared the whole line for
 * exact equality — **so it rejected every binary it existed to accept**, and `ensureDaemon` threw before the
 * extension finished starting. The symptom reached the surface as «the pending badge does not appear», two
 * layers away from the cause.
 *
 * These cases pin both directions: **a suffix is allowed, a different version is not.**
 */
describe("server --version guard", () => {
  it("accepts the line with the build suffix", () => {
    assert.equal(parseServerVersion("gentle-companion-server 0.9.1 (70c4eb5a)\n"), "0.9.1");
  });

  it("accepts the line without it, so an older build still passes", () => {
    assert.equal(parseServerVersion("gentle-companion-server 0.9.1"), "0.9.1");
  });

  it("accepts the suffixed line for a different version, and the caller sees the difference", () => {
    // The suffix must not hide a mismatch: the version token is what is compared, and it is not the expected one.
    assert.equal(parseServerVersion("gentle-companion-server 0.9.0 (70c4eb5a)"), "0.9.0");
    assert.notEqual(parseServerVersion("gentle-companion-server 0.9.0"), "0.9.1");
  });

  it("refuses a line that is not this program, instead of mining a number out of it", () => {
    for (const line of ["", "0.9.1", "gentle-companion-server", "something-else 0.9.1", "gentle-companion-server v0.9.1"]) {
      assert.equal(parseServerVersion(line), undefined, `${JSON.stringify(line)} must not yield a version`);
    }
  });
});

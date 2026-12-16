// The local daemon binary a checkout should run: release when it exists, debug only as a
// fallback.
//
// Why this is pinned: the three resolvers used two different rules. `src/daemon.ts` and
// `tools/daemon.mjs` picked "the newest of release and debug", and `tools/daemon-service.mjs`
// took the first existing. After a deploy the debug copy is the newer file (the deploy copies
// release -> debug), so the extension wrote a `daemon.json` pointing at target/debug. Measured
// on 2026-12-16: the PC's daemon.json pointed at server/target/debug/gentle-companion-server
// while both md5s were still equal. The day a stray `cargo build` or `cargo test` left a
// different binary there, the service would have run it.
//
// The rule is now the same everywhere: release first; debug only when there is no release.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localDaemonBinary } from "../src/daemon.ts";

const here = dirname(fileURLToPath(import.meta.url));
const exe = process.platform === "win32" ? "gentle-companion-server.exe" : "gentle-companion-server";

function checkoutWith({ release = false, debug = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gc-release-first-"));
  for (const [profile, present] of [["release", release], ["debug", debug]] as const) {
    if (!present) continue;
    const dir = join(root, "server", "target", profile);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, exe), profile);
  }
  return root;
}

test("release wins over a newer debug build", () => {
  const root = checkoutWith({ release: true, debug: true });
  const old = new Date(2020, 0, 1);
  utimesSync(join(root, "server", "target", "release", exe), old, old);

  assert.equal(localDaemonBinary(root), join(root, "server", "target", "release", exe));
});

test("debug is the fallback when there is no release build", () => {
  const root = checkoutWith({ debug: true });

  assert.equal(localDaemonBinary(root), join(root, "server", "target", "debug", exe));
});

test("no local build gives null", () => {
  const root = mkdtempSync(join(tmpdir(), "gc-release-none-"));

  assert.equal(localDaemonBinary(root), null);
});

test("tools/daemon.mjs tries release first and does not compare mtimes", () => {
  const source = readFileSync(join(here, "..", "tools", "daemon.mjs"), "utf8");
  const body = source.slice(
    source.indexOf("export function resolveDaemonBinary"),
    source.indexOf("function spawnDetached")
  );

  assert.match(body, /for \(const profile of \["release", "debug"\]\)/, "the loop must try release first");
  assert.ok(!/mtime|statSync/.test(body), "the newest file must not win: after a deploy debug is the newer one");
});

test("tools/daemon-service.mjs tries release first", () => {
  const source = readFileSync(join(here, "..", "tools", "daemon-service.mjs"), "utf8");

  assert.match(source, /for \(const profile of \["release", "debug"\]\)/);
});

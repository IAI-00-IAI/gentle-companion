import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseAssetFor } from "../src/release-asset.ts";

test("linux arm64 resolves to the published tar.gz asset", () => {
  assert.equal(releaseAssetFor("linux", "arm64"), "gentle-companion-server-linux-arm64.tar.gz");
});

test("the other published platforms and the refusal of an unpublished one are unchanged", () => {
  assert.equal(releaseAssetFor("linux", "x64"), "gentle-companion-server-linux-x86_64.tar.gz");
  assert.equal(releaseAssetFor("darwin", "arm64"), "gentle-companion-server-darwin-arm64.tar.gz");
  assert.equal(releaseAssetFor("darwin", "x64"), "gentle-companion-server-darwin-x86_64.tar.gz");
  assert.equal(releaseAssetFor("win32", "x64"), "gentle-companion-server-windows-x86_64.zip");
  assert.equal(releaseAssetFor("freebsd", "x64"), null);
  assert.equal(releaseAssetFor("linux", "ia32"), null);
});

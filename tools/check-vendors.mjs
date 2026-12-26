#!/usr/bin/env node
// check-vendors — do the vendored binaries match what we say they are?
//
// The tree carries third-party binaries (tailcat for five platforms, and the tailcat
// browser WASM). Their origin, version and hashes are documented in
// server/vendor/tailcat/README.md and bridge/vendor/README.md, and pinned in
// vendor-manifest.sha256 at the repository root.
//
// Local run (default): every manifest entry exists and hashes to its pinned value, and
// no unlisted file sits in the vendor directories.
//
// With --online: also fetches the upstream v0.7.0 checksums.txt and compares the
// pinned archive hashes, proving the release the tailcat binaries were extracted from
// is still the one documented. The WASM build has no upstream release artifact to
// compare against: its provenance is the commit and the rebuild command in its README.
//
// Informative local pre-release check, like check:readme — not a CI job.
//
// Usage: node tools/check-vendors.mjs [--online]   (or: npm run check:vendors [-- --online])

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = "vendor-manifest.sha256";
const VENDOR_DIRS = ["server/vendor/tailcat", "bridge/vendor"];
const ALLOWED_EXTRA = /^README(_es-ES)?\.md$/;

// Upstream release the tailcat binaries come from, with the archive hashes from its
// checksums.txt. Update these together with the binaries (see the vendor README).
const UPSTREAM = {
  version: "v0.7.0",
  checksumsUrl: "https://github.com/tailscale/tailcat/releases/download/v0.7.0/checksums.txt",
  archives: {
    "tailcat_0.7.0_linux_amd64.tar.gz": "23c0b1887a5ec422f0d18a9c52b4f5357815febdaae738a1eb54036d10bd9ee6",
    "tailcat_0.7.0_linux_arm64.tar.gz": "bbb1ab50f24f00effe1e1fd86d0501803fb80793a90785a2a16ff3428f03d8ef",
    "tailcat_0.7.0_linux_armv7.tar.gz": "cad3994b1f336b67e8a3a5273a9cecb44331d14d57eb32bfe7d0919adeab22b7",
    "tailcat_0.7.0_windows_amd64.zip": "f04cac07e3bf6c700b0b543df0d3315a3b312cd5a05ee76714e1cc848e9b2dff",
    "tailcat_0.7.0_windows_arm64.zip": "1c2d081375ade2365402f9fcf611e89dbb2c5c5ee06936aaff2b205dbe427578",
  },
};

const online = process.argv.includes("--online");
let failures = 0;

function fail(message) {
  failures += 1;
  console.log(`  FAIL ${message}`);
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function parseManifest(text) {
  const entries = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(trimmed);
    if (!match) throw new Error(`unparsable manifest line: ${line}`);
    entries.push({ hash: match[1], path: match[2] });
  }
  return entries;
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

console.log(`vendor-manifest.sha256 (${MANIFEST})`);
let entries;
try {
  entries = parseManifest(readFileSync(join(root, MANIFEST), "utf8"));
} catch (error) {
  console.log(`  FAIL cannot read manifest: ${error.message}`);
  process.exit(1);
}

const listed = new Set();
for (const entry of entries) {
  listed.add(entry.path);
  const full = join(root, entry.path);
  if (!existsSync(full)) {
    fail(`${entry.path}: missing`);
    continue;
  }
  const actual = sha256(full);
  if (actual === entry.hash) {
    console.log(`  ok   ${entry.path}`);
  } else {
    fail(`${entry.path}: expected ${entry.hash}, got ${actual}`);
  }
}

for (const dir of VENDOR_DIRS) {
  const full = join(root, dir);
  if (!existsSync(full)) {
    fail(`${dir}: vendor directory missing`);
    continue;
  }
  for (const file of walk(full)) {
    const rel = relative(root, file).split("\\").join("/");
    if (listed.has(rel) || ALLOWED_EXTRA.test(rel.split("/").pop())) continue;
    fail(`${rel}: not in the manifest (unexpected file in ${dir})`);
  }
}

if (online) {
  console.log(`\nupstream ${UPSTREAM.version} (${UPSTREAM.checksumsUrl})`);
  try {
    const response = await fetch(UPSTREAM.checksumsUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const published = new Map(
      (await response.text())
        .split("\n")
        .map((line) => line.trim().split(/\s+/))
        .filter((parts) => parts.length === 2 && /^[0-9a-f]{64}$/.test(parts[0]))
        .map(([hash, name]) => [name, hash]),
    );
    for (const [name, pinned] of Object.entries(UPSTREAM.archives)) {
      const actual = published.get(name);
      if (actual === pinned) console.log(`  ok   ${name}`);
      else if (actual === undefined) fail(`${name}: not in the upstream checksums.txt`);
      else fail(`${name}: pinned ${pinned}, upstream says ${actual}`);
    }
  } catch (error) {
    fail(`could not fetch upstream checksums (${error.message}); rerun offline or check the network`);
  }
}

if (failures > 0) {
  console.log(`\n${failures} vendor check(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${entries.length} vendored files match the manifest${online ? " and the pinned upstream release" : ""}.`);

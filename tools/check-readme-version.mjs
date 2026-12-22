#!/usr/bin/env node
// check-readme-version — does what the READMEs say match the version package.json ships?
//
// Run by hand before tagging a release, not as a CI job: a README that still says
// "Companion is 0.9.13" after 0.9.19 is how a stranger reads yesterday's instruction.
// Informative: it prints each claim it finds and exits 1 only when a claim disagrees
// with package.json.
//
// It checks the slots that name the CURRENT version in README.md and README_es-ES.md:
//   - "Companion is **X**" / "Companion va por la **X**"
//   - "npm resolves to **X**" / "resuelve a la **X**"
//   - "installs that same X" / "instala esa misma X"
//   - "Gentle Companion vX" (the daemon's sample output)
//   - the first "New in X" / "Nuevo en X" heading in the changes block
//
// Usage: node tools/check-readme-version.mjs   (or: npm run check:readme)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;

const FILES = ["README.md", "README_es-ES.md"];
const V = "([0-9]+\\.[0-9]+\\.[0-9]+)";
const CLAIMS = [
  { name: "Companion is / Companion va por", re: new RegExp(`Companion (?:is|va por la) \\*\\*${V}\\*\\*`) },
  { name: "npm resolves to / resuelve a", re: new RegExp(`(?:resolves to|resuelve a la) \\*\\*${V}\\*\\*`) },
  { name: "installs that same / instala esa misma", re: new RegExp(`(?:installs that same|instala esa misma) ${V}`) },
  { name: "daemon sample output", re: new RegExp(`Gentle Companion v${V}`) },
  { name: "newest changes heading", re: new RegExp(`\\*\\*(?:New in|Nuevo en) ${V}:\\*\\*`) },
];

let failures = 0;
for (const file of FILES) {
  const text = readFileSync(join(root, file), "utf8");
  console.log(`\n${file} (package.json says ${version})`);
  for (const claim of CLAIMS) {
    const match = text.match(claim.re);
    if (!match) {
      console.log(`  ?  ${claim.name}: not found (skipped)`);
      continue;
    }
    const found = match[1];
    const ok = found === version;
    if (!ok) failures += 1;
    console.log(`  ${ok ? "ok " : "FAIL"} ${claim.name}: ${found}${ok ? "" : `  <- expected ${version}`}`);
  }
}

if (failures > 0) {
  console.log(`\n${failures} claim(s) disagree with package.json ${version}. Update the READMEs before tagging.`);
  process.exit(1);
}
console.log(`\nAll README version claims match package.json ${version}.`);

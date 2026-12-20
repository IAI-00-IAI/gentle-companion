import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir as tmpdirFn } from "node:os";
import { existsSync as existsSyncFn, mkdirSync as mkdirSyncFn, mkdtempSync as mkdtempSyncFn, writeFileSync as writeFileSyncFn } from "node:fs";

const moduleURL = (source: string) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

const transpile = async (text: string) =>
  (await import("typescript")).default.transpileModule(text, {
    compilerOptions: { module: 99, target: 99 },
  }).outputText;

const { resolveCompanionHome, migrateLegacyHome, ensureCompanionHome } = await import(
  moduleURL(
    await transpile(
      (await readFile(new URL("../src/home.ts", import.meta.url), "utf8"))
        .replace('from \'./env.ts\';', `from ${JSON.stringify(new URL("../src/env.ts", import.meta.url).href)};`)
    )
  )
);

function withEnv(env: Record<string, string | undefined>): () => void {
  const saved: Record<string, string | undefined> = {};
  const keys = Object.keys(env);
  for (const key of keys) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  return () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
}

test("GENTLE_COMPANION_HOME wins and is resolved absolute", () => {
  const restore = withEnv({ GENTLE_COMPANION_HOME: "/opt/companion" });
  try {
    assert.equal(resolveCompanionHome(), "/opt/companion");
  } finally {
    restore();
  }
});

test("GENTLE_PI_AGENT_HOME takes precedence over the stock fallback", () => {
  const home = "/agent/home";
  const restore = withEnv({ GENTLE_PI_AGENT_HOME: home, PI_CODING_AGENT_DIR: "/other" });
  try {
    assert.equal(resolveCompanionHome(), join(home, "gentle-companion"));
  } finally {
    restore();
  }
});

test("PI_CODING_AGENT_DIR takes precedence when GENTLE_PI_AGENT_HOME is unset", () => {
  const home = "/agent/home";
  const restore = withEnv({
    GENTLE_PI_AGENT_HOME: undefined,
    PI_CODING_AGENT_DIR: home,
  });
  try {
    assert.equal(resolveCompanionHome(), join(home, "gentle-companion"));
  } finally {
    restore();
  }
});

test("falls back to ~/.pi/agent/gentle-companion when no env vars are set", () => {
  const restore = withEnv({
    GENTLE_COMPANION_HOME: undefined,
    GENTLE_PI_AGENT_HOME: undefined,
    PI_CODING_AGENT_DIR: undefined,
  });
  try {
    assert.equal(
      resolveCompanionHome(),
      join(homedir(), ".pi", "agent", "gentle-companion"),
    );
  } finally {
    restore();
  }
});

test("the old pi-companion home is moved to the new name on first use, announced", () => {
  const dir = mkdtempSyncFn(join(tmpdirFn(), "companion-home-migration-"));
  const legacy = join(dir, "pi-companion");
  const target = join(dir, "gentle-companion");
  mkdirSyncFn(legacy);
  writeFileSyncFn(join(legacy, "state.json"), JSON.stringify({ settings: {}, devices: [] }));
  assert.equal(migrateLegacyHome(legacy, target), target);
  assert.ok(existsSyncFn(join(target, "state.json")));
  assert.ok(!existsSyncFn(legacy));

  // A directory that does not look like ours is left alone and stays in use.
  const foreignDir = mkdtempSyncFn(join(tmpdirFn(), "companion-home-foreign-"));
  const foreignLegacy = join(foreignDir, "pi-companion");
  mkdirSyncFn(foreignLegacy);
  writeFileSyncFn(join(foreignLegacy, "README.txt"), "somebody else's files");
  assert.equal(migrateLegacyHome(foreignLegacy, join(foreignDir, "gentle-companion")), foreignLegacy);
  assert.ok(existsSyncFn(foreignLegacy));
});

test("resolving the companion home never touches the disk; only ensureCompanionHome migrates", () => {
  const dir = mkdtempSyncFn(join(tmpdirFn(), "companion-home-pure-"));
  const legacy = join(dir, "pi-companion");
  mkdirSyncFn(legacy);
  writeFileSyncFn(join(legacy, "state.json"), JSON.stringify({ settings: {}, devices: [] }));
  const restore = withEnv({ GENTLE_COMPANION_HOME: undefined, GENTLE_PI_AGENT_HOME: dir, PI_CODING_AGENT_DIR: undefined });
  try {
    assert.equal(resolveCompanionHome(), join(dir, "gentle-companion"));
    assert.ok(existsSyncFn(legacy), "resolving must leave the legacy home in place");
    assert.equal(ensureCompanionHome(), join(dir, "gentle-companion"));
    assert.ok(existsSyncFn(join(dir, "gentle-companion")), "ensuring migrates it");
    assert.ok(!existsSyncFn(legacy));
  } finally { restore(); }
});

#!/usr/bin/env node
// Manual Pi Companion daemon lifecycle, dependency-free.
//
// Usage:
//   node tools/daemon.mjs <start|stop|status|restart> [--json]
//
// Mirrors the lifecycle logic of src/daemon.ts and the companion-home
// precedence of src/home.ts, without depending on TypeScript at runtime.

import { spawn, execFile } from "node:child_process";
import { envRenamed } from "./env.mjs";
import { closeSync, existsSync, openSync, readFileSync, readlinkSync, renameSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = platform() === "win32";
const EXE = IS_WIN ? "gentle-companion-server.exe" : "gentle-companion-server";
const DEFAULT_URL = "ws://127.0.0.1:43721";
const PROBE_TIMEOUT_MS = 800;
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 10_000;

function die(msg) {
  console.error(`error: ${msg}\n`);
  process.exit(1);
}

export function adminHttpUrl() {
  const ws = envRenamed('GENTLE_COMPANION_URL', 'PI_COMPANION_URL') ?? DEFAULT_URL;
  return ws.replace(/^ws/, "http").replace(/\/$/, "");
}

export function resolveCompanionHome() {
  const explicit = envRenamed('GENTLE_COMPANION_HOME', 'PI_COMPANION_HOME');
  if (explicit) return resolve(explicit);
  const agentHome =
    process.env.GENTLE_PI_AGENT_HOME ||
    process.env.PI_CODING_AGENT_DIR ||
    join(homedir(), ".pi", "agent");
  return join(agentHome, "gentle-companion");
}

export function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")).version;
  } catch {
    return "0.0.0";
  }
}

async function daemonContext(timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const response = await fetch(adminHttpUrl() + "/api/context", {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function isDaemonUp(timeoutMs = PROBE_TIMEOUT_MS) {
  return Boolean(await daemonContext(timeoutMs));
}

async function waitForDaemon(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const context = await daemonContext(500);
    if (context) return context;
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function waitForDaemonDown(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!(await isDaemonUp(300))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function onPath() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, EXE))) return join(dir, EXE);
  }
  return null;
}

/**
 * Binary resolution order (same precedence as resolveDaemonBinary in src/daemon.ts):
 * 1. GENTLE_COMPANION_SERVER (explicit override)
 * 2. local cargo build: release, then debug as a fallback (release wins regardless of mtime)
 * 3. cached release download: <companion home>/cache/<version>/
 * 4. gentle-companion-server on PATH
 */
function openDaemonLog() {
  try {
    const path = join(resolveCompanionHome(), "daemon.log");
    try { if (statSync(path).size > 2 * 1024 * 1024) renameSync(path, path + ".1"); } catch { /* first run */ }
    return openSync(path, "a");
  } catch {
    return "ignore";
  }
}

export function resolveDaemonBinary(root = PACKAGE_ROOT) {
  return envRenamed('GENTLE_COMPANION_SERVER', 'PI_COMPANION_SERVER') ?? undefined;

  for (const profile of ["release", "debug"]) {
    const candidate = join(root, "server", "target", profile, EXE);
    if (existsSync(candidate)) return candidate;
  }

  const cached = join(resolveCompanionHome(), "cache", packageVersion(), EXE);
  if (existsSync(cached)) return cached;

  return onPath();
}

function spawnDetached(binary) {
  return new Promise((resolveSpawn, reject) => {
    const log = openDaemonLog();
    const child = spawn(binary, [], {
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true
    });
    if (typeof log === "number") { try { closeSync(log); } catch { /* the child holds its own copy */ } }
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolveSpawn();
    });
  });
}

async function stopDaemon(context) {
  const pid = context?.pid;
  if (!Number.isInteger(pid) || pid <= 1) {
    return { stopped: false, reason: "the daemon did not report a usable PID" };
  }
  try {
    if (IS_WIN) {
      await execFileAsync("taskkill", ["/PID", String(pid)], { timeout: 5_000 });
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // The process may already have exited between the probe and the stop attempt.
  }
  const stopped = await waitForDaemonDown(STOP_TIMEOUT_MS);
  return {
    stopped,
    reason: stopped ? null : `pid ${pid} did not exit within ${STOP_TIMEOUT_MS / 1000}s`
  };
}

// ---------------------------------------------------------------------------
// Actions. Each returns { ok, error?, ... } and the caller prints/exit-codes.
// ---------------------------------------------------------------------------

/**
 * Identity of a live process, as the OS sees it - not as the daemon reports it.
 *
 * Everything in this file used to decide "is it up?" by asking the port. That
 * answers "something is listening", never "is it the process we expect". A
 * stale orphan holding the port answers 200 forever, and `restart` reported
 * success because the probe came back.
 *
 * Returns null when the pid is not a live process.
 */
export function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (IS_WIN) return { pid, exe: null, deleted: false, matchesBinary: null };
  let exe;
  try {
    exe = readlinkSync(`/proc/${pid}/exe`);
  } catch {
    return null;
  }
  // A deleted binary reads as "<path> (deleted)": the code is no longer on disk.
  const deleted = exe.endsWith(" (deleted)");
  return { pid, exe: deleted ? exe.slice(0, -" (deleted)".length) : exe, deleted, matchesBinary: null };
}

/** How many supervisor processes are running. More than one means two units fight
 * over the same ports, and the older one usually wins the bind - while the port
 * still answers 200. Counting processes is the only thing that sees this. */
async function supervisorCount() {
  if (IS_WIN) return null;
  try {
    const { stdout } = await execFileAsync("pgrep", ["-af", "service/supervisor\\.mjs"], { timeout: 5_000 });
    return stdout.split("\n").filter((line) => line.trim()).length;
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
}

/**
 * Cross-check a live daemon against the binary we would run.
 *
 * Three layers, none of which the HTTP probe can cover:
 *   1. is the process's binary still on disk (not `(deleted)`)?
 *   2. is the binary it runs the one we resolved?
 *   3. is there more than one supervisor fighting for the ports?
 */
async function verifyIdentity(context) {
  const resolved = resolveDaemonBinary();
  const identity = processIdentity(context?.pid);
  const supervisors = await supervisorCount();
  const problems = [];

  if (!identity) {
    problems.push(`pid ${context?.pid} is not a live process, yet something answers on the port`);
  } else {
    if (identity.deleted) {
      problems.push(`pid ${identity.pid} runs a binary that no longer exists on disk (${identity.exe})`);
    } else if (resolved && identity.exe && identity.exe !== resolved) {
      problems.push(`pid ${identity.pid} runs ${identity.exe}, but the built binary is ${resolved}`);
    }
  }
  if (supervisors !== null && supervisors > 1) {
    problems.push(`${supervisors} supervisors are running; more than one means they fight over the same ports`);
  }

  return { resolved, identity, supervisors, problems, ok: problems.length === 0 };
}

async function actionStatus() {
  const context = await daemonContext();
  const running = Boolean(context);
  const binary = resolveDaemonBinary();
  // Only meaningful when something answered: verifying a pid that no longer
  // exists would report a scary failure for a healthy "not running" state.
  const identityCheck = running ? await verifyIdentity(context) : null;
  return {
    ok: running && (identityCheck?.ok ?? true),
    running,
    version: context?.version,
    pid: context?.pid,
    binary,
    identity: identityCheck
      ? { exe: identityCheck.identity?.exe ?? null,
          deleted: identityCheck.identity?.deleted ?? null,
          supervisors: identityCheck.supervisors,
          problems: identityCheck.problems }
      : null,
    url: adminHttpUrl().replace(/^http/, "ws"),
    error: running
      ? (identityCheck?.ok ? null : identityCheck.problems.join("; "))
      : "no daemon answered on " + adminHttpUrl()
  };
}

async function actionStart() {
  const existing = await daemonContext();
  if (existing) {
    return {
      ok: true,
      running: true,
      version: existing.version,
      pid: existing.pid,
      url: adminHttpUrl().replace(/^http/, "ws"),
      error: null,
      note: "already running"
    };
  }

  const binary = resolveDaemonBinary();
  if (!binary) {
    return {
      ok: false,
      running: false,
      binary: null,
      url: adminHttpUrl().replace(/^http/, "ws"),
      error:
        "no daemon binary found. Set GENTLE_COMPANION_SERVER, build server/target/release, or install gentle-companion-server on PATH"
    };
  }

  try {
    await spawnDetached(binary);
  } catch (error) {
    return {
      ok: false,
      running: false,
      binary,
      url: adminHttpUrl().replace(/^http/, "ws"),
      error: "could not spawn " + binary + ": " + (error instanceof Error ? error.message : String(error))
    };
  }

  const context = await waitForDaemon(START_TIMEOUT_MS);
  if (!context) {
    return {
      ok: false,
      running: false,
      binary,
      url: adminHttpUrl().replace(/^http/, "ws"),
      error: `spawned ${binary} but it did not become ready within ${START_TIMEOUT_MS / 1000}s`
    };
  }
  return {
    ok: true,
    running: true,
    version: context.version,
    pid: context.pid,
    binary,
    url: adminHttpUrl().replace(/^http/, "ws"),
    error: null
  };
}

async function actionStop() {
  const context = await daemonContext();
  if (!context) {
    return { ok: true, running: false, error: null, note: "not running" };
  }
  const { stopped, reason } = await stopDaemon(context);
  return {
    ok: stopped,
    running: !stopped,
    pid: context.pid,
    version: context.version,
    url: adminHttpUrl().replace(/^http/, "ws"),
    error: stopped ? null : reason
  };
}

async function actionRestart() {
  const stopResult = await actionStop();
  if (!stopResult.ok) return { ...stopResult, action: "restart" };
  const startResult = await actionStart();
  return { ...startResult, action: "restart" };
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const [actionArg, ...rest] = process.argv.slice(2);
const jsonMode = rest.includes("--json");
if (rest.filter((a) => a !== "--json").length > 0 || !["start", "stop", "status", "restart"].includes(actionArg)) {
  die("usage: node tools/daemon.mjs <start|stop|status|restart> [--json]");
}

const ACTION_LABEL = { start: "start", stop: "stop", status: "status", restart: "restart" };
const result = { action: ACTION_LABEL[actionArg] };
Object.assign(result, await ({ start: actionStart, stop: actionStop, status: actionStatus, restart: actionRestart })[actionArg]());

if (jsonMode) {
  console.log(
    JSON.stringify({
      ok: result.ok ?? false,
      action: result.action,
      running: result.running ?? false,
      version: result.version ?? null,
      pid: result.pid ?? null,
      binary: result.binary ?? null,
      url: result.url ?? null,
      error: result.error ?? null
    })
  );
} else {
  const wsUrl = result.url;
  switch (result.action) {
    case "status":
      if (result.ok) {
        console.log(`Pi Companion daemon is running (v${result.version ?? "unknown"}, pid ${result.pid ?? "?"})`);
        console.log(`console: ${wsUrl}`);
      } else {
        console.log("Pi Companion daemon is not running.");
        console.log(`start it with: node tools/daemon.mjs start  (binary: ${result.binary ?? "not found"})`);
      }
      if (result.action === "status") {
        console.log(`binary: ${result.binary ?? "not found"}`);
      }
      break;
    case "start":
      if (result.ok && result.note === "already running") {
        console.log(`Pi Companion daemon is already running (v${result.version ?? "unknown"}, pid ${result.pid ?? "?"}).`);
        console.log(`console: ${wsUrl}`);
      } else if (result.ok) {
        console.log(`Pi Companion daemon started (v${result.version ?? "unknown"}, pid ${result.pid ?? "?"}).`);
        console.log(`console: ${wsUrl}`);
      } else {
        die(result.error);
      }
      break;
    case "stop":
      if (result.ok && result.note === "not running") {
        console.log("Pi Companion daemon is not running; nothing to stop.");
      } else if (result.ok) {
        console.log("Pi Companion daemon stopped.");
      } else {
        die(result.error);
      }
      break;
    case "restart":
      if (result.ok) {
        console.log(`Pi Companion daemon restarted (v${result.version ?? "unknown"}, pid ${result.pid ?? "?"}).`);
        console.log(`console: ${wsUrl}`);
      } else {
        die(result.error);
      }
      break;
  }
}
process.exit(result.ok ? 0 : 1);

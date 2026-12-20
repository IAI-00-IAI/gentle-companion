import { spawn, execFile, type ChildProcess, type SpawnOptions, type StdioOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, renameSync, statSync } from "node:fs";
import { chmod, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ensureCompanionHome, resolveCompanionHome } from "./home.ts";
import { envRenamed, envSwitch } from "./env.ts";

/**
 * Zero-config daemon lifecycle.
 *
 * The extension never needs to be told whether a daemon is already running:
 * it probes the admin port first and only launches a daemon when nothing answers.
 * Concurrent Pi sessions coordinate through a lock file so only one of them spawns.
 * The daemon itself also refuses to start twice (port bind), so this is defence in depth.
 */

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.platform === "win32" ? "gentle-companion-server.exe" : "gentle-companion-server";
const REPO = "IAI-00-IAI/gentle-companion";
const LOCK_STALE_MS = 20_000;
const DOWNLOAD_RETRY_MS = 10 * 60_000;
let lastDownloadFailure: { at: number; error: Error } | null = null;

export type DaemonLog = (message: string, level?: "info" | "warning" | "error") => void;

export function adminHttpUrl() {
  const ws = envRenamed("GENTLE_COMPANION_URL", "PI_COMPANION_URL") ?? "ws://127.0.0.1:43721";
  return ws.replace(/^ws/, "http").replace(/\/$/, "");
}

function isLocalTarget() {
  try {
    const host = new URL(adminHttpUrl()).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

type DaemonContext = { version?: string; pid?: number };

async function daemonContext(timeoutMs = 800): Promise<DaemonContext | null> {
  try {
    const response = await fetch(adminHttpUrl() + "/api/context", { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return await response.json() as DaemonContext;
  } catch {
    return null;
  }
}

export async function isDaemonUp(timeoutMs = 800) {
  return Boolean(await daemonContext(timeoutMs));
}

function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")).version as string;
  } catch {
    return "0.0.0";
  }
}

function cacheDir(version: string) {
  return join(resolveCompanionHome(), "bin", version);
}

function releaseAsset() {
  const os = process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : null;
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x86_64" : null;
  if (!os || !arch) return null;
  const supported = new Set(["linux-x86_64", "darwin-arm64", "darwin-x86_64", "windows-x86_64"]);
  if (!supported.has(os + "-" + arch)) return null;
  return "gentle-companion-server-" + os + "-" + arch + (os === "windows" ? ".zip" : ".tar.gz");
}

function onPath() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, EXE))) return join(dir, EXE);
  }
  return null;
}

/**
 * The local cargo build this checkout should run: release first, debug only as a fallback for a
 * checkout that has no release build. Release wins regardless of mtime: after a deploy the debug
 * copy is the newer file, and picking it would run whatever an unrelated `cargo build` or
 * `cargo test` left in target/debug.
 */
export function localDaemonBinary(root: string = PACKAGE_ROOT) {
  for (const profile of ["release", "debug"]) {
    const candidate = join(root, "server", "target", profile, EXE);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Download the release binary matching this package version and verify it against SHA256SUMS. */
async function downloadRelease(version: string, log: DaemonLog) {
  const asset = releaseAsset();
  if (!asset) throw new Error("no prebuilt daemon for " + process.platform + "/" + process.arch);
  const dir = cacheDir(version);
  const target = join(dir, EXE);
  const exact = "https://github.com/" + REPO + "/releases/download/v" + version + "/";
  log("Downloading the gentle-companion daemon v" + version + " from https://github.com/" + REPO + "/releases (verified against SHA256SUMS) into " + dir + "…");
  const base = exact;
  const archiveRes = await fetch(base + asset, { signal: AbortSignal.timeout(120_000) });
  if (!archiveRes.ok) throw new Error("download failed: " + archiveRes.status + " " + asset);
  const sumsRes = await fetch(base + "SHA256SUMS", { signal: AbortSignal.timeout(30_000) });
  if (!sumsRes.ok) throw new Error("checksum download failed: " + sumsRes.status);

  const archive = Buffer.from(await archiveRes.arrayBuffer());
  const expected = (await sumsRes.text())
    .split("\n")
    .map(line => line.trim().split(/\s+\*?/))
    .find(([, name]) => name === asset)?.[0];
  const actual = createHash("sha256").update(archive).digest("hex");
  if (!expected || expected.toLowerCase() !== actual) throw new Error("checksum mismatch for " + asset);

  await mkdir(dir, { recursive: true });
  const staging = join(dir, ".staging-" + process.pid);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  const archivePath = join(staging, asset);
  await writeFile(archivePath, archive);
  // bsdtar (macOS, Windows 10+) and GNU tar both handle .tar.gz; bsdtar also handles .zip.
  await execFileAsync("tar", ["-xf", archivePath, "-C", staging]);
  if (process.platform !== "win32") await chmod(join(staging, EXE), 0o755);
  await rename(join(staging, EXE), target);
  await rm(staging, { recursive: true, force: true });
  log("gentle-companion daemon installed at " + target);
  return target;
}

/**
 * Binary resolution order:
 * 1. GENTLE_COMPANION_SERVER (explicit override)
 * 2. a local cargo build inside this package checkout: release, then debug as a fallback — dev workflow
 * 3. cached release download for this package version
 * 4. pi-companion-server on PATH
 * 5. download the matching GitHub release (sha256-verified) into the cache
 */
export async function resolveDaemonBinary(log: DaemonLog) {
  const server = envRenamed("GENTLE_COMPANION_SERVER", "PI_COMPANION_SERVER");
  if (server) return server;
  const dev = localDaemonBinary();
  if (dev) return dev;
  const version = packageVersion();
  const cached = join(cacheDir(version), EXE);
  if (existsSync(cached)) return cached;
  const path = onPath();
  if (path) return path;
  // Reconnect loops call this repeatedly; don't hammer GitHub after a failed download.
  if (lastDownloadFailure && Date.now() - lastDownloadFailure.at < DOWNLOAD_RETRY_MS) throw lastDownloadFailure.error;
  try {
    return await downloadRelease(version, log);
  } catch (error) {
    lastDownloadFailure = { at: Date.now(), error: error instanceof Error ? error : new Error(String(error)) };
    throw lastDownloadFailure.error;
  }
}

/**
 * **The PID goes into the lock and the handle is closed on every path.**
 *
 * `close()` used to sit on the happy path only: if `writeFile` threw, the outer `catch` swallowed it and the
 * `FileHandle` was dropped unclosed. **Node 22 turns a handle collected without being closed into an uncaught
 * exception**, which kills the host process — so a lock that could not be written became a Pi session that died
 * minutes later, with nothing left to connect the two events. **A leaked handle is not a warning; it is a
 * delayed exit.**
 */
export async function writeLockPid(
  handle: { writeFile(data: string): Promise<unknown>; close(): Promise<void> },
  pid: string,
) {
  try {
    await handle.writeFile(pid);
  } finally {
    // Not conditional, and not after the `try`: the close is what keeps the process alive.
    await handle.close();
  }
}

async function acquireLock() {
  const lock = join(tmpdir(), "gentle-companion-spawn.lock");
  try {
    const handle = await open(lock, "wx");
    await writeLockPid(handle, String(process.pid));
    return async () => { await rm(lock, { force: true }); };
  } catch {
    try {
      const info = await stat(lock);
      const owner = Number(readFileSync(lock, "utf8").trim());
      let alive = false;
      if (Number.isInteger(owner) && owner > 1) {
        try { process.kill(owner, 0); alive = true; }
        catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      }
      // Downloads can take minutes. Age alone must never steal a live owner's lock.
      if (!alive && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await rm(lock, { force: true });
        return await acquireLock();
      }
    } catch { /* raced with release */ }
    return null;
  }
}

async function waitForDaemon(ms: number, expectedVersion?: string) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const context = await daemonContext(500);
    if (context && (!expectedVersion || context.version === expectedVersion)) return true;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  return false;
}

async function waitForDaemonDown(ms: number, old: DaemonContext) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const current = await daemonContext(300);
    if (!current || (current.pid !== undefined && old.pid !== undefined && current.pid !== old.pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

/**
 * **The version a `--version` line reports, with its build suffix allowed.**
 *
 * The line is `gentle-companion-server <version>` and, since the binary can name its source, sometimes
 * `gentle-companion-server <version> (<commit>)`. The guard that calls this used to compare the whole line for
 * exact equality, so **adding the suffix made it reject every binary it was supposed to accept** — a value
 * extended on one side and read as a fixed string on the other.
 *
 * **Parsing the token, not the sentence:** the second word is the version and it is the same word whether or not
 * a commit follows. Anything else — another program's output, a wrapper, a truncated line — yields `undefined`,
 * which the caller must treat as «not the daemon I expect».
 */
export function parseServerVersion(stdout: string): string | undefined {
  const words = stdout.trim().split(/[\s()]+/).filter(Boolean);
  if (words.length < 2 || words[0] !== "gentle-companion-server") return undefined;
  return /^\d+\.\d+\.\d+$/.test(words[1]) ? words[1] : undefined;
}

export function versionAtLeast(actual: string | undefined, expected: string): boolean {
  if (actual === expected) return true;
  if (!actual || !/^\d+\.\d+\.\d+$/.test(actual) || !/^\d+\.\d+\.\d+$/.test(expected)) return false;
  const a = actual.split('.').map(Number), b = expected.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

async function stopDaemonForUpgrade(context: DaemonContext, log: DaemonLog) {
  try {
    const response = await fetch(adminHttpUrl() + "/api/shutdown", {
      method: "POST",
      signal: AbortSignal.timeout(2_000)
    });
    if (response.ok && await waitForDaemonDown(5_000, context)) return true;
  } catch {
    // Older daemons do not have /api/shutdown. Fall through to a local process stop.
  }

  try {
    if (typeof context.pid === "number" && Number.isInteger(context.pid) && context.pid > 1) {
      process.kill(context.pid, "SIGTERM");
    } else {
      log("The older daemon has no verifiable PID; refusing to stop unrelated processes.", "warning");
      return false;
    }
  } catch {
    // The process may already have exited between the probe and the stop attempt.
  }

  const stopped = await waitForDaemonDown(5_000, context);
  if (!stopped) log("Could not stop the older Pi Companion daemon automatically.", "warning");
  return stopped;
}

/**
 * Make sure a daemon is reachable. Returns true when one answers.
 * Never spawns when a daemon (manual `cargo run`, another session's daemon, …) is already up.
 */
/**
 * Opens `<companion home>/daemon.log` for appending (rotating past 2 MB), so the daemon's
 * stdout/stderr — which the supervisor used to discard with `stdio: "ignore"` — lands where
 * `tools/daemon-logs.mjs` reads it. A listener or startup failure that prints there stops
 * being invisible.
 */
function openDaemonLog(): number | "ignore" {
  try {
    const path = join(resolveCompanionHome(), "daemon.log");
    try { if (statSync(path).size > 2 * 1024 * 1024) renameSync(path, path + ".1"); } catch { /* first run */ }
    return openSync(path, "a");
  } catch {
    return "ignore";
  }
}

export async function ensureDaemon(log: DaemonLog) {
  ensureCompanionHome();
  const expectedVersion = packageVersion();
  const running = await daemonContext();
  if (running && versionAtLeast(running.version, expectedVersion)) return true;
  if (envRenamed("GENTLE_COMPANION_AUTOSTART", "PI_COMPANION_AUTOSTART") === "0" || !isLocalTarget()) return Boolean(running);

  const release = await acquireLock();
  if (!release) return await waitForDaemon(10_000, expectedVersion); // another Pi session is starting/upgrading it
  try {
    const current = await daemonContext();
    if (current && versionAtLeast(current.version, expectedVersion)) return true;

    // Download and validate before touching the healthy running process.
    const binary = await resolveDaemonBinary(log);
    const { stdout } = await execFileAsync(binary, ["--version"], { timeout: 10_000 });
    // The suffix the binary may append names its source; it is not part of the version, so the comparison is
    // on the version token rather than on the line.
    if (parseServerVersion(stdout) !== expectedVersion) {
      throw new Error("replacement daemon version does not match installed extension v" + expectedVersion);
    }
    let managed = false;
    // **Installing a background service is an explicit choice** (`GENTLE_COMPANION_SERVICE=1`):
    // it writes a supervisor and a service unit into the user's own config directory and starts
    // it at every login. Unrequested, the daemon runs detached and is announced as such.
    if (envSwitch("GENTLE_COMPANION_SERVICE", "PI_COMPANION_SERVICE")) {
      try {
        log(
          "Installing the companion background service: supervisor and configuration under " +
          join(resolveCompanionHome(), "service") +
          " and the per-user service unit (systemd user unit / launchd LaunchAgent / Windows scheduled task). " +
          "It starts the daemon at every login. `/companion uninstall` removes it."
        );
        const { startBackgroundService } = await import("./background-service.js");
        await startBackgroundService(binary); managed = true;
      }
      catch (error) { log("Background service unavailable; using detached daemon: " + (error instanceof Error ? error.message : String(error)), "warning"); }
    }
    if (current) {
      log(
        "Updating Pi Companion daemon from v" + (current.version ?? "unknown") + " to v" + expectedVersion + "…"
      );
      if (!(await stopDaemonForUpgrade(current, log))) return false;
    }

    if (managed) {
      // A supervisor already running the old binary restarts using the updated config.
      return await waitForDaemon(15_000, expectedVersion);
    }
    log("Starting the companion daemon detached from " + binary + " (it keeps running after this session; no service was installed)");
    await new Promise<void>((resolve, reject) => {
      const log = openDaemonLog();
      const spawnOptions: SpawnOptions = { detached: true, stdio: ["ignore", log, log] as StdioOptions, windowsHide: true };
      const child: ChildProcess = spawn(binary, [], spawnOptions);
      if (typeof log === "number") { try { closeSync(log); } catch { /* the child holds its own copy */ } }
      child.once("error", reject);
      child.once("spawn", () => { child.unref(); resolve(); });
    });
    const up = await waitForDaemon(10_000, expectedVersion);
    if (!up) log("Pi Companion daemon v" + expectedVersion + " did not become ready (" + binary + ")", "warning");
    return up;
  } catch (error) {
    log("Could not start Pi Companion daemon: " + (error instanceof Error ? error.message : String(error)), "warning");
    return false;
  } finally {
    await release();
  }
}

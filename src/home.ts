import { envRenamed } from './env.ts';
import { existsSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Resolve the Pi Companion home directory.
 *
 * Precedence:
 * 1. `GENTLE_COMPANION_HOME` — explicit, absolute or relative.
 * 2. `GENTLE_PI_AGENT_HOME` — the Gentle Shell / Gentle Pi agent home.
 * 3. `PI_CODING_AGENT_DIR` — the Pi coding agent home (also set by Gentle Shell).
 * 4. `~/.pi/agent` — the stock Pi fallback.
 *
 * Cases 2 through 4 resolve to `<agent home>/gentle-companion`; case 1 is used
 * verbatim so existing `GENTLE_COMPANION_HOME` installations keep their exact path.
 *
 * The home used to be `<agent home>/pi-companion`. On the first product start (ensureCompanionHome) the old
 * home is MOVED to the new one — with a line on stderr — but only when it looks like this
 * extension's home. A `pi-companion` directory that looks like somebody else's is left untouched
 * (and stays in use, with a warning): another extension may own it, and moving it would be the
 * interference the rename exists to avoid.
 */
export function resolveCompanionHome(): string {
  const explicit = envRenamed('GENTLE_COMPANION_HOME', 'PI_COMPANION_HOME');
  if (explicit) return resolve(explicit);
  const agentHome =
    process.env.GENTLE_PI_AGENT_HOME ||
    process.env.PI_CODING_AGENT_DIR ||
    join(homedir(), ".pi", "agent");
  return join(agentHome, "gentle-companion");
}

/**
 * The same resolution, but performing the one-time move from `<agent home>/pi-companion`
 * (see migrateLegacyHome). It is deliberately NOT part of resolveCompanionHome: resolution
 * must be pure, or any code path or test that merely asks where the home is would move a
 * real directory.
 */
export function ensureCompanionHome(): string {
  const explicit = envRenamed('GENTLE_COMPANION_HOME', 'PI_COMPANION_HOME');
  if (explicit) return resolve(explicit);
  const agentHome =
    process.env.GENTLE_PI_AGENT_HOME ||
    process.env.PI_CODING_AGENT_DIR ||
    join(homedir(), ".pi", "agent");
  return migrateLegacyHome(join(agentHome, "pi-companion"), join(agentHome, "gentle-companion"));
}

/** Whether `dir` looks like this extension's companion home rather than another pi-companion. */
export function looksLikeCompanionHome(dir: string): boolean {
  try {
    const state = join(dir, "state.json");
    if (existsSync(state)) {
      try {
        const parsed = JSON.parse(readFileSync(state, "utf8")) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && "settings" in parsed && "devices" in parsed) return true;
      } catch { return false; }
    }
    return ["peers", "service", "tls", "automations.json", "daemon.log", "bin"].some(name => existsSync(join(dir, name)));
  } catch { return false; }
}

/** See the comment on resolveCompanionHome. Returns the home to use. */
export function migrateLegacyHome(legacy: string, target: string): string {
  if (target === legacy) return target;
  if (existsSync(target)) return target;
  if (!existsSync(legacy)) return target;
  if (!looksLikeCompanionHome(legacy)) {
    process.stderr.write(`gentle-companion: ${legacy} exists but does not look like this extension's home; leaving it untouched and using it.\n`);
    return legacy;
  }
  try {
    renameSync(legacy, target);
    process.stderr.write(`gentle-companion: moving the companion home from ${legacy} to ${target}\n`);
    return target;
  } catch (error) {
    process.stderr.write(`gentle-companion: could not move ${legacy} to ${target} (${error instanceof Error ? error.message : String(error)}); using ${legacy}\n`);
    return legacy;
  }
}

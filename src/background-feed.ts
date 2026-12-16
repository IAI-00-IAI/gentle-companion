import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Gentle Shell's desktop snapshot: the one place a session's background work is published whole.
 *
 * It is a FILE, not an event. gentle-shell docs/desktop-feed.md describes it and
 * lib/desktop-feed.ts owns the schema (`gentle-shell.desktop-feed/v1`). The only
 * pi.events alternative, `gentle-ai:jobs-sidebar` (gentle-shell lib/jobs-sidebar-state.ts),
 * carries jobs alone -- no agents -- and keeps finished ones for a short TTL only.
 */

/** Ingest key the tracker recognises; also names the source in the trace. */
export const DESKTOP_FEED_TOOL = 'gentle-shell.desktop-feed';

/**
 * `<agentDir>/desktop/sessions/<name>.json`, with gentle-shell's own resolution:
 * GENTLE_PI_AGENT_HOME, then PI_CODING_AGENT_DIR, then ~/.pi/agent.
 */
export function desktopFeedPath(
  sessionId: string,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir()
): string {
  const agentDir = env.GENTLE_PI_AGENT_HOME || env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  // docs/desktop-feed.md: an id that is not a plain [A-Za-z0-9_-] name is stored under its SHA-256.
  const name = /^[A-Za-z0-9_-]+$/.test(sessionId) ? sessionId : createHash('sha256').update(sessionId).digest('hex');
  return join(agentDir, 'desktop', 'sessions', `${name}.json`);
}

/** The snapshot as an object, or undefined when missing, unreadable or not a JSON object. */
export function readDesktopFeed(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/**
 * mtime of the snapshot, or 0 when it does not exist. The file is replaced atomically and only
 * when its content changed, so an unchanged mtime means there is nothing to read.
 */
export function desktopFeedStamp(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

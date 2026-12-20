import { execFile } from 'node:child_process';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { ensureCompanionHome } from './home.ts';

const exec = promisify(execFile);
const name = 'gentle-companion';
/**
 * The name this service used before the rename. Written here so the old unit can be
 * retired: a machine that upgrades keeps both units, both start the same supervisor, and
 * they race for the same ports. Whichever binds first serves, the other stays active and
 * serves nothing -- and the one that loses is the one whose configuration a human edited.
 */
const RETIRED_NAME = 'pi-companion';

/** A fixed, per-user service name: multiple extensions update the same service under the spawn lock. */
export async function startBackgroundService(binary: string): Promise<void> {
  const home = ensureCompanionHome();
  const dir = join(home, 'service');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const script = join(dir, 'supervisor.mjs');
  const config = join(dir, 'daemon.json');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value && (key.startsWith('GENTLE_COMPANION_') || key.startsWith('PI_COMPANION_') || key === 'PATH')));
  await writeFile(config + '.tmp', JSON.stringify({ binary, env }), { mode: 0o600 });
  await rename(config + '.tmp', config);
  await writeFile(script, `import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, renameSync, statSync } from 'node:fs';
let child; let stopping = false;
// The daemon's output goes to <companion home>/daemon.log instead of /dev/null: the
// supervisor used to discard it, so a listener that failed to start left no trace anywhere.
function openLog() {
  try {
    const logPath = new URL('../daemon.log', import.meta.url);
    try { if (statSync(logPath).size > 2 * 1024 * 1024) renameSync(logPath, new URL('../daemon.log.1', import.meta.url)); } catch {}
    return openSync(logPath, 'a');
  } catch { return 'ignore'; }
}
function run() {
  if (stopping) return;
  try {
    const { binary, env } = JSON.parse(readFileSync(new URL('./daemon.json', import.meta.url), 'utf8'));
    const log = openLog();
    child = spawn(binary, [], { env: { ...process.env, ...env }, stdio: ['ignore', log, log], windowsHide: true });
    if (typeof log === 'number') { try { closeSync(log); } catch {} }
    let scheduled = false;
    const retry = () => { if (!scheduled && !stopping) { scheduled = true; setTimeout(run, 3000); } };
    child.once('error', retry); child.once('exit', retry);
  } catch { setTimeout(run, 3000); }
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { stopping = true; child?.kill('SIGTERM'); setTimeout(() => process.exit(), 1000); });
run();
`, { mode: 0o600 });
  const run = (command: string, args: string[]) => exec(command, args, { timeout: 15_000 });
  if (process.platform === 'darwin') {
    const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
    const label = 'dev.gentle-companion.daemon';
    // The old label's LaunchAgent is retired first: two agents would fight over the same daemon.
    const legacyLabel = 'dev.pi-companion.daemon';
    const legacyPlist = join(homedir(), 'Library', 'LaunchAgents', legacyLabel + '.plist');
    if (existsSync(legacyPlist)) {
      await run('launchctl', ['bootout', 'gui/' + process.getuid!() + '/' + legacyLabel]).catch(() => undefined);
      await rm(legacyPlist, { force: true });
    }
    const plist = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
    await mkdir(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${escape(process.execPath)}</string><string>${escape(script)}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>`, { mode: 0o600 });
    const domain = 'gui/' + process.getuid!();
    try { await run('launchctl', ['print', domain + '/' + label]); }
    catch { await run('launchctl', ['bootstrap', domain, plist]); }
    await run('launchctl', ['kickstart', domain + '/' + label]);
  } else if (process.platform === 'linux') {
    const unitDir = join(homedir(), '.config', 'systemd', 'user');
    await mkdir(unitDir, { recursive: true });
    const quote = (text: string) => '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$') + '"';
    await writeFile(join(unitDir, name + '.service'), `[Unit]\nDescription=Pi Companion daemon\n[Service]\nExecStart=${quote(process.execPath)} ${quote(script)}\nRestart=always\nRestartSec=3\n[Install]\nWantedBy=default.target\n`, { mode: 0o600 });
    await run('systemctl', ['--user', 'daemon-reload']);
    // Retire the pre-rename unit by disabling it, never by deleting it: the human may have
    // edited that file, and a service that silently removes a file it did not write is a
    // worse failure than one that leaves it behind. Disabled it no longer starts, and the
    // file stays as evidence of what was there.
    try {
      await run('systemctl', ['--user', 'disable', RETIRED_NAME + '.service']);
    } catch {
      // Absent on a fresh machine, which is the common case and not a problem.
    }
    await run('systemctl', ['--user', 'enable', '--now', name + '.service']);
  } else if (process.platform === 'win32') {
    const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
    const user = [process.env.USERDOMAIN, process.env.USERNAME].filter(Boolean).join('\\');
    if (!user) throw new Error('Cannot resolve the current Windows account');
    const task = join(dir, 'task.xml');
    // No default 72-hour limit, battery/idle stop, or overlapping task instances.
    await writeFile(task, `\uFEFF<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${escape(user)}</UserId></LogonTrigger></Triggers><Principals><Principal id="User"><UserId>${escape(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure></Settings><Actions Context="User"><Exec><Command>${escape(process.execPath)}</Command><Arguments>&quot;${escape(script)}&quot;</Arguments></Exec></Actions></Task>`, { encoding: 'utf16le', mode: 0o600 });
    // Retire the task under the old name first, or two scheduled tasks start the daemon.
    await run('schtasks', ['/Delete', '/TN', 'Pi Companion', '/F']).catch(() => undefined);
    await run('schtasks', ['/Create', '/F', '/TN', 'Gentle Companion', '/XML', task]);
    await run('schtasks', ['/Run', '/TN', 'Gentle Companion']);
  } else {
    throw new Error('No supported per-user background service on ' + process.platform);
  }
}

/**
 * Undo everything the background service put on this machine: stop the daemon, disable and
 * remove the per-user service unit (systemd user unit, launchd LaunchAgent or Windows scheduled
 * task), and remove the supervisor and its configuration under `<companion home>/service`.
 *
 * **The companion home — settings, pairings, the daemon binary cache — is kept** (`--purge`
 * removes it too). The result says what was removed and what stayed, so a command can repeat it
 * truthfully instead of claiming a clean sweep it did not do.
 */
export async function uninstallBackgroundService(options: { purge?: boolean } = {}): Promise<{ removed: string[]; kept: string[] }> {
  const home = ensureCompanionHome();
  const dir = join(home, 'service');
  const removed: string[] = [];
  const kept: string[] = [];
  const run = (command: string, args: string[]) => exec(command, args, { timeout: 15_000 }).catch(() => undefined);
  // Graceful shutdown first; the unit goes next, so no supervisor can start it again.
  let stopped = false;
  try {
    const response = await fetch('http://127.0.0.1:43721/api/shutdown', { method: 'POST', signal: AbortSignal.timeout(2000) });
    stopped = response.ok || response.status === 204;
  } catch { /* not running is fine */ }
  if (stopped) removed.push('the running daemon (asked it to shut down)');

  if (process.platform === 'darwin') {
    for (const label of ['dev.gentle-companion.daemon', 'dev.pi-companion.daemon']) {
      const plist = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
      await run('launchctl', ['bootout', 'gui/' + process.getuid!() + '/' + label]).catch(() => undefined);
      await rm(plist, { force: true });
      removed.push(plist);
    }
  } else if (process.platform === 'linux') {
    const unit = join(homedir(), '.config', 'systemd', 'user', name + '.service');
    await run('systemctl', ['--user', 'disable', '--now', name + '.service']);
    await rm(unit, { force: true });
    await run('systemctl', ['--user', 'daemon-reload']);
    removed.push(unit);
  } else if (process.platform === 'win32') {
    for (const task of ['Gentle Companion', 'Pi Companion']) {
      await run('schtasks', ['/End', '/TN', task]).catch(() => undefined);
      await run('schtasks', ['/Delete', '/TN', task, '/F']).catch(() => undefined);
      removed.push('the Windows scheduled task "' + task + '"');
    }
  }

  const files = ['supervisor.mjs', 'daemon.json', 'task.xml'];
  for (const file of files) {
    const path = join(dir, file);
    await rm(path, { force: true });
    if (file !== 'task.xml') removed.push(path);
  }
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);

  if (options.purge) {
    await rm(home, { recursive: true, force: true });
    removed.push(home + ' (companion home: settings, pairings and data)');
  } else if (home) {
    kept.push(home + ' stays: settings, pairings and data (pass --purge to remove it too)');
  }
  return { removed, kept };
}

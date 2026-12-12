// The daemon lifecycle decided "is it up?" by asking the port. That answers
// "something is listening", never "is it the process we expect". Measured on a
// real machine, the first run of this guard found:
//
//   pid 45620 runs /home/.../gentle-companion/server/target/release/...
//   but the built binary is /home/.../gentle-companion-aesthetic/server/...
//   2 supervisors are running; more than one means they fight for the ports
//
// The port answered 200 throughout. This is the failure that let an orphaned
// process serve stale assets to a user: not that it answered wrongly, but that
// nothing ever asked who was answering.
//
// Three layers, none reachable from an HTTP probe:
//   1. is the running binary still on disk (not "(deleted)")?
//   2. is it the binary we resolved?
//   3. is there more than one supervisor?

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../tools/daemon.mjs', import.meta.url), 'utf8');

test('the daemon scripts can read the identity of a live process', () => {
	assert.match(source, /export function processIdentity\(pid\)/, 'processIdentity must be exported so other tooling can reuse it');
	assert.match(source, /readlinkSync\(`\/proc\/\$\{pid\}\/exe`\)/, 'identity must come from /proc/PID/exe, the only place the OS reports the real image');
	assert.match(source, /const deleted = exe\.endsWith\(" \(deleted\)"\)/, 'a binary deleted off disk reads as "<path> (deleted)" and must be detected, not silently accepted');
});

test('a live daemon is cross-checked against the binary we would run', () => {
	assert.match(source, /async function verifyIdentity\(context\)/, 'verifyIdentity must exist');
	assert.match(source, /identity\.exe !== resolved/, 'the running binary must be compared with the resolved one; without this, a daemon from another checkout looks healthy');
	assert.match(source, /identity\.deleted/, 'a binary that no longer exists on disk must be reported');
});

test('more than one supervisor is reported, since the port cannot see it', () => {
	assert.match(source, /pgrep/, 'counting supervisors needs a process listing; the HTTP probe cannot see a second instance');
	assert.match(source, /supervisors > 1/, 'more than one supervisor means they fight over the same ports and the older one usually wins the bind');
});

test('status stops trusting the port alone', () => {
	// The regression this pins: `ok: running` was true whenever anything answered.
	assert.match(source, /ok: running && \(identityCheck\?\.ok \?\? true\)/, 'status must fail when identity verification fails, not merely when nothing answers');
	assert.doesNotMatch(source, /\n {2}ok: running,\n/, 'a bare `ok: running` is the defect: it treats a reply as proof of identity');
});

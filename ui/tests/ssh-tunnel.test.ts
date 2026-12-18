// The SSH tunnel section in Settings, and the light that reports it.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/ssh-tunnel.test.ts
//
// Behaviour first, where it can be: the four-state light and the status the page seeds from the
// settings GET are pure functions (`ui/src/lib/ssh-tunnel.ts`), so they are asserted by calling
// them. The page itself cannot be mounted here, so its wiring -- the six fields, the dirty check
// and the PUT body -- is asserted structurally, the way the rest of this suite does it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sshLight, SSH_LIGHT_KEY, seedSshStatus, type SshLight } from '../src/lib/ssh-tunnel.ts';
import type { SshStatus } from '../src/lib/types.ts';

const page = readFileSync(new URL('../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

const status = (overrides: Partial<SshStatus> = {}): SshStatus => ({
  enabled: false,
  running: false,
  host: '',
  error: '',
  ...overrides
});

test('the light is green only when the daemon says the child is running', () => {
  assert.equal(sshLight(status({ enabled: true, running: true, host: 'vps.example' })), 'ok');
  // Running is the whole of the evidence: ssh prints no URL, so there is nothing else to need.
  assert.equal(sshLight(status({ enabled: true, running: true, host: 'vps.example', error: '' })), 'ok');
});

test('the light is amber while the supervisor is starting or retrying', () => {
  // The supervisor restarts the child with backoff 5 s -> 60 s, so "enabled, not running, no
  // error" is a real state: the first attempt failed, the error was cleared, the next is pending.
  assert.equal(sshLight(status({ enabled: true, running: false, error: '' })), 'pending');
});

test('the light is red for the daemon error, and the error beats pending', () => {
  const error = 'ssh exited (255): Permission denied (publickey).';
  assert.equal(sshLight(status({ enabled: true, running: false, error })), 'error');
  assert.equal(sshLight(status({ enabled: true, running: false, error: 'ssh key not found at /home/me/.ssh/id_ed25519' })), 'error');
  assert.equal(sshLight(status({ enabled: true, running: false, host: 'vps.example', error })), 'error', 'an error is not overridden by any other field');
});

test('the light is grey when the tunnel is off, even with an error left over from a failure', () => {
  assert.equal(sshLight(status({ enabled: false })), 'off');
  assert.equal(sshLight(status({ enabled: false, error: 'ssh exited (255): Permission denied (publickey).' })), 'off');
  assert.equal(sshLight(status({ enabled: false, running: true })), 'off', 'off beats a stale running flag too');
});

test('every light state has a word, and the map is written out so the catalogue can be checked', () => {
  const states: SshLight[] = ['ok', 'pending', 'error', 'off'];
  assert.deepEqual(Object.keys(SSH_LIGHT_KEY).sort(), [...states].sort());
  for (const state of states) assert.match(SSH_LIGHT_KEY[state], /^settings\.ssh\./);
});

test('the settings GET carries no ssh status, so the page seeds one from what the daemon did report', () => {
  // GET /api/settings answers with `tailcatStatus` and no ssh equivalent: `ssh.update` is the only
  // producer. Unlike the portal, ssh discovers no address either -- `sshHost` is what the operator
  // typed -- so there is no evidence of a past live child. Enabled and no error therefore seeds
  // amber ("starting"), which is honest, instead of a fabricated green.
  const starting = seedSshStatus({ sshEnabled: true, sshHost: 'vps.example' });
  assert.deepEqual(starting, { enabled: true, running: false, host: 'vps.example', error: '' });
  assert.equal(sshLight(starting), 'pending');

  const off = seedSshStatus({ sshEnabled: false, sshHost: '' });
  assert.equal(sshLight(off), 'off');
});

test('the six settings fields cross the boundary with the daemon names', () => {
  assert.match(types, /export type Settings = \{[\s\S]*?sshEnabled: boolean;/, 'sshEnabled');
  assert.match(types, /export type Settings = \{[\s\S]*?sshHost: string;/, 'sshHost');
  assert.match(types, /export type Settings = \{[\s\S]*?sshUser: string;/, 'sshUser');
  assert.match(types, /export type Settings = \{[\s\S]*?sshPort: number;/, 'sshPort');
  assert.match(types, /export type Settings = \{[\s\S]*?sshKeyPath: string;/, 'sshKeyPath');
  assert.match(types, /export type Settings = \{[\s\S]*?sshRemoteBind: string;/, 'sshRemoteBind');
});

test('the live status type mirrors the ssh.update payload', () => {
  assert.match(types, /export type SshStatus = \{[\s\S]*?enabled: boolean;[\s\S]*?running: boolean;[\s\S]*?host: string;[\s\S]*?error: string;[\s\S]*?\};/);
});

test('the socket handles ssh.update and hands it to the page like portal.update', () => {
  assert.match(companion, /case 'ssh\.update':/, 'the case exists');
  assert.match(companion, /onSshUpdate\?: \(status: SshStatus\) => void;/, 'an observer, declared beside onPortalUpdate');
  assert.match(companion, /this\.onSshUpdate\?\.\(ssh\);/, 'and it is called with the frame status');
  assert.match(companion, /import type \{[^}]*SshStatus[^}]*\} from '\.\/types\.ts';/, 'typed, not any');
});

test('the settings page has the enabled switch and the five connection fields', () => {
  assert.match(page, /id="ssh-enabled"[^>]*bind:checked=\{draft\.sshEnabled\}/, 'enabled switch');
  assert.match(page, /id="ssh-host"[^>]*bind:value=\{draft\.sshHost\}/, 'host');
  assert.match(page, /id="ssh-user"[^>]*bind:value=\{draft\.sshUser\}/, 'user');
  assert.match(page, /id="ssh-port"[^>]*type="number"[^>]*bind:value=\{draft\.sshPort\}/, 'port, a number like tailcatPort');
  assert.match(page, /id="ssh-key"[^>]*bind:value=\{draft\.sshKeyPath\}/, 'private key path');
  assert.match(page, /id="ssh-remote-bind"[^>]*bind:value=\{draft\.sshRemoteBind\}/, 'remote bind');
});

test('the section carries the four-state light, its statement and the daemon error verbatim', () => {
  assert.match(page, /import \{ sshLight, SSH_LIGHT_KEY, seedSshStatus \} from '#lib\/ssh-tunnel\.ts';/);
  assert.match(page, /const sshText = \(status: SshStatus\) => t\(SSH_LIGHT_KEY\[sshLight\(status\)\]\);/, 'the statement comes from the light, as the portal one does');
  assert.match(page, /<h2 id="ssh">\{t\('settings\.ssh\.title'\)\}<\/h2>/);
  assert.match(page, /class="tailcat-status \{sshClass\(sshStatus\)\}" aria-live="polite"/, 'the shared four-colour dot');
  assert.match(page, /\{#if sshStatus && sshLight\(sshStatus\) === 'error'\}[\s\S]*?role="alert">\{t\('settings\.ssh\.error'\)\}: \{sshStatus\.error\}[\s\S]*?\{\/if\}/, 'the daemon sentence is painted as it arrived, and only when the light is red');
  // No URL to copy and no QR in this block: ssh discovers no address, the QR carries the runner.
  const section = page.slice(page.indexOf('<section class="card tile section" aria-labelledby="ssh">'));
  const block = section.slice(0, section.indexOf('</section>'));
  assert.doesNotMatch(block, /navigator\.clipboard/, 'no copy button');
  assert.doesNotMatch(block, /qr/, 'no QR');
});

test('the ssh fields are part of the draft, the response mapping and the dirty check', () => {
  const initial = /let draft = \$state<Settings>\(\{[\s\S]*?\}\);/.exec(page)?.[0] ?? '';
  for (const field of ['sshEnabled: false', "sshHost: ''", "sshUser: ''", 'sshPort: 0', "sshKeyPath: ''", "sshRemoteBind: ''"]) {
    assert.ok(initial.includes(field), `draft initial state carries ${field}`);
  }
  const dirty = /const dirty = \$derived\([\s\S]*?\n  \);/.exec(page)?.[0] ?? '';
  assert.match(dirty, /draft\.sshEnabled !== data!\.settings\.sshEnabled/, 'enabled in the dirty check');
  assert.match(dirty, /draft\.sshHost\.trim\(\) !== data!\.settings\.sshHost/, 'host in the dirty check');
  assert.match(dirty, /draft\.sshUser\.trim\(\) !== data!\.settings\.sshUser/, 'user in the dirty check');
  assert.match(dirty, /Number\(draft\.sshPort\) !== Number\(data!\.settings\.sshPort\)/, 'port compared as a number');
  assert.match(dirty, /draft\.sshKeyPath\.trim\(\) !== data!\.settings\.sshKeyPath/, 'key path in the dirty check');
  assert.match(dirty, /draft\.sshRemoteBind\.trim\(\) !== data!\.settings\.sshRemoteBind/, 'remote bind in the dirty check');
});

test('save() sends the ssh fields in the PUT and applies the response', () => {
  const save = /async function save\(\) \{[\s\S]*?\n  \}/.exec(page)?.[0] ?? '';
  assert.match(save, /sshEnabled: draft\.sshEnabled/);
  assert.match(save, /sshHost: draft\.sshHost\.trim\(\)/);
  assert.match(save, /sshUser: draft\.sshUser\.trim\(\)/);
  assert.match(save, /sshPort: Number\(draft\.sshPort\)/);
  assert.match(save, /sshKeyPath: draft\.sshKeyPath\.trim\(\)/);
  assert.match(save, /sshRemoteBind: draft\.sshRemoteBind\.trim\(\)/);
  // The daemon validates (required host/user/remote bind, no leading -, [addr:]port) and its 400
  // sentence is stored verbatim by save() and painted by the save bar.
  assert.match(save, /error = errorMessage\(e\);/, 'the daemon message is what is shown');
});

test('the response mapping defaults every ssh field instead of leaving it undefined', () => {
  const apply = /function apply\(response: SettingsResponse\) \{[\s\S]*?\n  \}/.exec(page)?.[0] ?? '';
  assert.match(apply, /sshEnabled: response\.settings\?\.sshEnabled \?\? false/);
  assert.match(apply, /sshHost: response\.settings\?\.sshHost \?\? ''/);
  assert.match(apply, /sshUser: response\.settings\?\.sshUser \?\? ''/);
  assert.match(apply, /sshPort: Number\(response\.settings\?\.sshPort \?\? 0\)/);
  assert.match(apply, /sshKeyPath: response\.settings\?\.sshKeyPath \?\? ''/);
  assert.match(apply, /sshRemoteBind: response\.settings\?\.sshRemoteBind \?\? ''/);
  // Was: sshStatus = seedSshStatus(settings); only. CODY's 207050c puts sshStatus in the settings
  // response, so the page takes the daemon's live status when it comes and keeps the seed as the
  // fallback for a daemon that answers without the field.
  assert.match(apply, /sshStatus = response\.sshStatus \?\? seedSshStatus\(settings\);/, 'live status first, seed as fallback');
  const types = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
  assert.match(types, /sshStatus\?: SshStatus;/, 'the response type carries the live status');
});

test('the page subscribes to the live frame and is unsubscribed on teardown', () => {
  assert.match(page, /companion\.onSshUpdate = \(status\) => \{ sshStatus = status; \};/);
  assert.match(page, /companion\.onSshUpdate = undefined;/);
});

test('the section is translated in both catalogues', () => {
  const keys = [
    'settings.ssh.title',
    'settings.ssh.hint',
    'settings.ssh.label',
    'settings.ssh.host.label',
    'settings.ssh.host.placeholder',
    'settings.ssh.host.hint',
    'settings.ssh.user.label',
    'settings.ssh.user.placeholder',
    'settings.ssh.user.hint',
    'settings.ssh.port.label',
    'settings.ssh.port.hint',
    'settings.ssh.key.label',
    'settings.ssh.key.placeholder',
    'settings.ssh.key.hint',
    'settings.ssh.bind.label',
    'settings.ssh.bind.placeholder',
    'settings.ssh.bind.hint',
    'settings.ssh.status.hint',
    'settings.ssh.optional.hint',
    'settings.ssh.publicurl.hint',
    'settings.ssh.disabled.hint',
    ...Object.values(SSH_LIGHT_KEY)
  ];
  for (const key of keys) {
    assert.equal(i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length, 2, `${key} in en and es`);
  }
  assert.match(i18n, /settings\.ssh\.title': 'SSH tunnel'/, 'en says SSH tunnel');
  assert.match(i18n, /settings\.ssh\.title': 'Túnel SSH'/, 'es says Túnel SSH');
  for (const [key, en, es] of [
    ['host.label', 'Host', 'Host'],
    ['user.label', 'User', 'Usuario'],
    ['port.label', 'Port', 'Puerto'],
    ['key.label', 'Private key path', 'Ruta de la clave privada'],
    ['bind.label', 'Remote bind', 'Bind remoto']
  ]) {
    assert.match(i18n, new RegExp(`settings\\.ssh\\.${key}': '${en}'`), `en ${key}`);
    assert.match(i18n, new RegExp(`settings\\.ssh\\.${key}': '${es}'`), `es ${key}`);
  }
});

test('the hint says SSH is optional and names the two recipes that need no tunnel', () => {
  // Ricardo: do not present this as "get a VPS". It is the outward variant, and the two simpler
  // ways reach Companion without any of it.
  const hints = [...i18n.matchAll(/'(settings\.ssh\.optional\.hint)': '([^']*)'/g)].map((match) => match[2]);
  assert.equal(hints.length, 2, 'the hint is written once per catalogue');
  for (const hint of hints) {
    assert.match(hint, /optional|opcional/i, 'it says the block is optional');
    assert.match(hint, /ssh -L 8443:127\.0\.0\.1:43722/, 'the local forward recipe');
    assert.match(hint, /http:\/\/127\.0\.0\.1:8443/, 'and the address that forward serves');
    assert.match(hint, /deviceBind/, 'the private-network recipe');
    assert.match(hint, /Tailscale/, 'with the networks it names');
  }
  assert.match(i18n, /SSH \(private reach, and the outward reverse tunnel\)/, 'en points at README.md «SSH»');
  assert.match(i18n, /SSH \(alcance privado y el túnel inverso hacia fuera\)/, 'es points at README_es-ES.md «SSH»');
  // The public-address field is the operator's: ssh prints no URL, so that field is what the QR
  // and the origin allow-list use.
  const publicUrl = [...i18n.matchAll(/'(settings\.ssh\.publicurl\.hint)': '([^']*)'/g)].map((match) => match[2]);
  assert.equal(publicUrl.length, 2);
  for (const hint of publicUrl) {
    assert.match(hint, /QR/, 'the pairing QR uses it');
    assert.match(hint, /allow-list|lista de orígenes permitidos/i, 'and the allow-list');
  }
});

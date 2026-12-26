// The automation token gate on the console side (feature hardening-gentle-rename).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/automation-token.test.ts
//
// The daemon refuses to create, change or start an automation that runs commands unless the
// console sends `X-Companion-Automation-Token` matching `GENTLE_COMPANION_AUTOMATION_TOKEN`
// (server/src/automation.rs:373-410). Two kinds of check, the same split
// model-permission-controls.test.ts uses:
//
// The rules that are pure functions (which draft runs commands, when a header exists, what the
// refusal sentence is, where the token is kept) are asserted by calling them. The rules that are
// properties of a template or a catalogue (the field is a password input, the three gated calls
// send the header, the copy exists in both languages) are asserted by reading the source.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  AUTOMATION_TOKEN_HEADER,
  AUTOMATION_TOKEN_KEY,
  automationTokenHeaders,
  automationTokenRefusal,
  draftRunsCommands,
  readAutomationToken,
  rememberAutomationToken
} from '../src/lib/automations.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const help = read('../src/lib/automations.ts');
const editor = read('../src/lib/AutomationEditor.svelte');
const createPage = read('../src/routes/automations/+page.svelte');
const detailPage = read('../src/routes/automations/[id]/+page.svelte');
const catalogueSource = read('../src/lib/i18n.svelte.ts');
const helpPage = read('../src/routes/help/+page.svelte');

const command = (extra: Record<string, unknown> = {}) => ({ type: 'command', command: 'echo', args: ['hi'], ...extra });
const shellTurn = { type: 'gentle-shell', prompt: 'Summarize.', cwd: '/tmp' };

/** A `Storage` that keeps its values in a Map, so a test never touches the browser's. */
function fakeStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); }
  };
}

// ---------------------------------------------------------------- which drafts need the token

test('a draft needs the token exactly when it runs a command', () => {
  assert.equal(draftRunsCommands({ preconditions: [], actions: [command()] }), true, 'a command action is gated');
  assert.equal(
    draftRunsCommands({ preconditions: [command()], actions: [shellTurn] }),
    true,
    'a command precondition is gated too: the daemon chains both'
  );
  assert.equal(
    draftRunsCommands({ preconditions: [], actions: [shellTurn] }),
    false,
    'an automation that only drives a Gentle Shell turn is not gated'
  );
  assert.equal(draftRunsCommands({ preconditions: [], actions: [] }), false, 'no steps, no command');
  assert.equal(draftRunsCommands({}), false, 'a draft without the sections is not a command draft');
  assert.equal(draftRunsCommands(null), false);
  assert.equal(draftRunsCommands(undefined), false);
  // Steps can arrive from a textarea as null, a string or an array before they are validated;
  // none of those is a command step, and guessing one would hide the field for a real command.
  assert.equal(draftRunsCommands({ preconditions: [], actions: [null, 'command', ['type', 'command']] }), false);
  assert.equal(draftRunsCommands({ preconditions: [], actions: [{ type: 'command' }, { type: 'pi', prompt: 'x', cwd: '/tmp' }] }), true);
});

test('a command used only as a finalizer is gated too', () => {
  // Was: finalizers are not what the daemon gates, so they do not ask for the token.
  // CODY fixed server/src/automation.rs runs_commands to chain post_actions (b74eec2), so the
  // daemon now refuses a command finalizer without the token; the editor must ask for it before
  // the request instead of eating a 403.
  const draft = { preconditions: [], actions: [shellTurn], postActions: [command()] };
  assert.equal(draftRunsCommands(draft), true);
  assert.equal(draftRunsCommands({ preconditions: [], actions: [shellTurn], postActions: [shellTurn] }), false, 'gentle-shell finalizers still need no token');
});

// ---------------------------------------------------------------- the header

test('the header is sent only when a token exists, and never empty', () => {
  assert.deepEqual(automationTokenHeaders('s3cret'), { 'X-Companion-Automation-Token': 's3cret' });
  assert.deepEqual(automationTokenHeaders('  s3cret  '), { 'X-Companion-Automation-Token': 's3cret' }, 'the daemon trims its own value, so spaces around a paste are not part of the token');
  for (const empty of ['', '   ', '\t\n', null, undefined]) {
    assert.deepEqual(automationTokenHeaders(empty), {}, `${JSON.stringify(empty)} must not become an empty header`);
  }
  assert.equal(AUTOMATION_TOKEN_HEADER, 'X-Companion-Automation-Token', 'the daemon reads x-companion-automation-token');
});

// ---------------------------------------------------------------- where the token is kept

test('the token is remembered for the tab, not for the machine', () => {
  assert.equal(AUTOMATION_TOKEN_KEY, 'gentle-companion-automation-token');
  const storage = fakeStorage();
  assert.equal(readAutomationToken(storage), '', 'nothing stored is an empty token, not a crash');
  assert.equal(rememberAutomationToken(storage, ' s3cret '), 's3cret', 'the stored value is the token itself');
  assert.equal(storage.getItem(AUTOMATION_TOKEN_KEY), 's3cret');
  assert.equal(readAutomationToken(storage), 's3cret', 'a reload in the same tab keeps the value');
  rememberAutomationToken(storage, 'other');
  assert.equal(readAutomationToken(storage), 'other', 'changing it replaces it, never appends');
  rememberAutomationToken(storage, '   ');
  assert.equal(storage.getItem(AUTOMATION_TOKEN_KEY), null, 'clearing the field clears the stored token');
  assert.equal(readAutomationToken(storage), '');
  assert.equal(readAutomationToken(null), '', 'no storage at all is still an empty token');
  assert.equal(rememberAutomationToken(null, 's3cret'), 's3cret', 'blocked storage must not break saving');
});

test('the token lives in sessionStorage, never in localStorage', () => {
  // localStorage outlives the tab and is shared with every other window of the origin; the
  // token belongs to the console session that typed it.
  assert.match(help, /sessionStorage/, 'the module reads and writes sessionStorage');
  assert.doesNotMatch(help, /localStorage/, 'the automation token must never reach localStorage');
  assert.match(
    editor,
    /storedAutomationToken\(\)|readAutomationToken\(sessionStorage\)/,
    'the editor starts from the stored token'
  );
  assert.ok(/rememberAutomationToken(ForTab)?\(/.test(editor), 'typing in the field persists the token');
  for (const page of [createPage, detailPage]) {
    assert.match(page, /storedAutomationToken\(\)/, 'the request sites read the same stored token');
  }
});

// ---------------------------------------------------------------- the daemon's 403

test('the daemon\'s refusal is shown verbatim', () => {
  const missing = 'Automation token required to create, change or start an automation that runs commands.';
  const unconfigured =
    'Automations that run commands need a confirmation token. Set GENTLE_COMPANION_AUTOMATION_TOKEN on the daemon and ' +
    'send it in the X-Companion-Automation-Token header.';
  assert.equal(automationTokenRefusal(new ApiError(403, missing)), missing, 'not a word may change');
  assert.equal(automationTokenRefusal(new ApiError(403, unconfigured)), unconfigured, 'the text naming the variable is the daemon\'s to write');
  assert.equal(automationTokenRefusal(new ApiError(400, 'Provide a name.')), null, 'only the gate\'s 403 is this refusal');
  assert.equal(automationTokenRefusal(new Error('boom')), null, 'a plain failure is not a token refusal');
  assert.equal(automationTokenRefusal(null), null);
  assert.equal(automationTokenRefusal(undefined), null);
});

// ---------------------------------------------------------------- the three gated calls

test('create, edit and start send the header, and nothing else does', () => {
  // POST /api/automations
  assert.match(
    createPage,
    /companion\.request<Automation>\('\/api\/automations',\s*\{\s*method: 'POST',\s*headers: \{[^}]*\.\.\.automationTokenHeaders\(storedAutomationToken\(\)\)/,
    'creating an automation must carry the token'
  );
  // PUT /api/automations/{id}
  assert.match(
    detailPage,
    /method: 'PUT',\s*headers: \{[^}]*\.\.\.automationTokenHeaders\(storedAutomationToken\(\)\)/,
    'editing an automation must carry the token: a command step can be added in the same PUT'
  );
  // POST /api/automations/{id}/start
  assert.match(detailPage, /action === 'start'[\s\S]{0,200}automationTokenHeaders\(storedAutomationToken\(\)\)/, 'starting must carry the token');
  assert.match(detailPage, /headers: (action === 'start' \? automationTokenHeaders\(storedAutomationToken\(\)\) : \{\})/, 'stop is not gated and must not send the token');
  // The device surface is authenticated by its bearer token and is not gated: `act` is reached
  // from the console only (canEdit), so no second path is needed here.
  assert.doesNotMatch(createPage, /localStorage/, 'the create page must not read a persisted token');
});

// PRESERVE: a console with no token must send the very same request it sent before the gate
// existed. `automationTokenHeaders('')` is `{}`, so the spread adds nothing - not an empty header.
test('without a token the requests are unchanged', () => {
  const base = { 'content-type': 'application/json' };
  assert.deepEqual({ ...base, ...automationTokenHeaders(readAutomationToken(fakeStorage())) }, base);
  assert.deepEqual({ ...base, ...automationTokenHeaders('s3cret') }, { 'content-type': 'application/json', 'X-Companion-Automation-Token': 's3cret' });
});

// ---------------------------------------------------------------- the editor field

test('the editor shows a password field for the token only when a command step is present', () => {
  assert.match(editor, /draftRunsCommands\(/, 'the field is gated on the tested helper, not on a guess');
  assert.match(editor, /\{#if needsToken\}/, 'without a command step the field is not rendered at all');
  assert.ok(/t\('automation\.token\.label'\)[\s\S]{0,160}type="password"/.test(editor), 'the field is a password input with a label');
  assert.match(editor, /aria-describedby="automation-token-hint"/, 'the field points at its hint');
  assert.match(editor, /id="automation-token-hint"/, 'the hint the field points at exists');
  assert.match(editor, /t\('automation\.token\.hint'\)/, 'the hint is translated');
  assert.match(editor, /automationTokenRefusal\(/, 'a 403 from the gate is shown as the daemon wrote it');
  // The daemon's 403 is the truth: an empty field must not disable the save button.
  assert.doesNotMatch(
    editor,
    /disabled=\{[^}]*\btoken\b[^}]*\}/,
    'the submit button must not be disabled on an empty token'
  );
});

// ---------------------------------------------------------------- the copy

function catalogue(locale: 'en' | 'es'): string {
  const enStart = catalogueSource.indexOf('  en: {');
  const esStart = catalogueSource.indexOf('  es: {');
  assert.ok(enStart >= 0 && esStart > enStart, 'the catalogue keeps one block per language');
  return locale === 'en' ? catalogueSource.slice(enStart, esStart) : catalogueSource.slice(esStart);
}

function message(locale: 'en' | 'es', key: string): string {
  const match = catalogue(locale).match(new RegExp(`'${key.replace(/[.]/g, '\\.')}': '([^']*)'`));
  assert.ok(match, `${locale} is missing ${key}`);
  return match[1];
}

test('the token label, hint and aria exist in both languages and name the variable', () => {
  assert.equal(message('en', 'automation.token.label'), 'Automation token');
  assert.equal(message('es', 'automation.token.label'), 'Token de automatización');
  for (const locale of ['en', 'es'] as const) {
    assert.match(message(locale, 'automation.token.hint'), /GENTLE_COMPANION_AUTOMATION_TOKEN/, `${locale} hint must name the variable configured on the daemon`);
    assert.ok(message(locale, 'automation.token.aria').length > 10, `${locale} needs a longer aria label than the visible label`);
    assert.match(message(locale, 'automation.token.aria'), /token/i);
  }
  // Neither language offers a `=0` story: the variable is the token itself, not a switch.
  for (const locale of ['en', 'es'] as const) {
    assert.doesNotMatch(message(locale, 'automation.token.hint'), /=(0|1)\b/, 'a token is not a toggle');
  }
  assert.equal(
    (catalogueSource.match(/'automation\.token\.label':/g) ?? []).length,
    2,
    'one label per catalogue, no orphan translation'
  );
});

test('the catalogues carry no leftover PI_COMPANION_ name', () => {
  for (const locale of ['en', 'es'] as const) {
    assert.doesNotMatch(catalogue(locale), /PI_COMPANION_/, `${locale} still mentions the retired prefix`);
  }
  // The two renamed hints that survive in the console must read with the new prefix.
  for (const locale of ['en', 'es'] as const) {
    assert.match(message(locale, 'settings.tailcat.port.hint'), /GENTLE_COMPANION_DEVICE_ADDR/);
    assert.match(message(locale, 'settings.portal.origins.hint'), /GENTLE_COMPANION_ALLOWED_ORIGINS/);
  }
});

test('the copy says the OAuth quotas are off unless asked for, in both languages', () => {
  // Before the hardening this read «Percentages are against the provider's weekly allowance
  // where available», which promised subscription limits the daemon no longer requests.
  for (const locale of ['en', 'es'] as const) {
    const hint = message(locale, 'settings.usage.hint2');
    assert.match(hint, /GENTLE_COMPANION_QUOTAS=1/, `${locale} must name the opt-in variable`);
    assert.match(hint, /off|apagad/i, `${locale} must say the requests are off by default`);
    assert.doesNotMatch(hint, /=0/, `${locale} must not describe the retired =0 opt-out`);
  }
});

test('the help page says the background service is installed only when asked, and how to remove it', () => {
  // The guide moved its copy out of i18n into help.en.html / help.es.html: the note is asserted
  // in those files now (the previous assertion read the removed key help.local.service.note).
  for (const locale of ['en', 'es'] as const) {
    const note = read(`../src/lib/help/help.${locale}.html`);
    assert.match(note, /GENTLE_COMPANION_SERVICE=1/, `${locale} must name the opt-in variable`);
    assert.match(note, /only when asked|solo cuando se pide/i, `${locale} must say the service is not the default`);
    assert.match(note, /\/companion uninstall \[--purge\]/, `${locale} must say how to remove it`);
  }
  assert.match(helpPage, /import helpEs from '#lib\/help\/help\.es\.html\?raw';/);
  assert.match(helpPage, /import helpEn from '#lib\/help\/help\.en\.html\?raw';/);
  assert.match(helpPage, /\{@html content\}/, 'the page renders the HTML content file');
  for (const locale of ['en', 'es'] as const) {
    const html = read(`../src/lib/help/help.${locale}.html`);
    assert.match(
      html,
      /install-command[\s\S]{0,1400}GENTLE_COMPANION_SERVICE=1/,
      `${locale}: the note belongs beside the install command, not in a distant section`
    );
  }
});

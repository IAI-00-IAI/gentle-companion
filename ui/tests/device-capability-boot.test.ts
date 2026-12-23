// A device learns its own session capability from /api/context, and it only gets it when the
// request carries its bearer. Two defects fixed (feature fix/device-capability-boot):
//
//   1. `boot()` called `/api/context` with no Authorization header and read the stored token only
//      after that call; `remote_context` (server/src/main.rs) answers `sessionsCreate` from the
//      bearer's device record, so every device booted with the capability denied.
//   2. `resync` re-read the snapshots but not the context, so a capability flipped on the local
//      console (the daemon announces it with `devices.update`, which `visible_to_device` never
//      delivers to a device socket) stayed invisible to the open device.
//
// The store is a runes module, so the rules are asserted on its source — the same approach
// `session-capability.test.ts` uses.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/device-capability-boot.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const companion = readFileSync(new URL('../src/lib/companion.svelte.ts', import.meta.url), 'utf8');

test('boot sends the stored device token as a bearer on the context request', () => {
  const start = companion.indexOf('async boot()');
  const boot = companion.slice(start, companion.indexOf('if (!this.paired) return;', start));
  assert.ok(boot.length > 0, 'boot is still there');
  // The token is read before the context call and carried in the headers.
  assert.match(boot, /const storedToken = storedDeviceToken\(\);/);
  assert.match(boot, /const contextHeaders: RequestInit = storedToken\s*\?\s*\{ headers: \{ authorization: 'Bearer ' \+ storedToken \} \}\s*:\s*\{\};/);
  assert.match(boot, /workspaceRequest<[^>]*>\('\/api\/context', contextHeaders, undefined, 'json', this\.effectiveTransport\(\)\)/);
  assert.doesNotMatch(boot, /workspaceRequest<[^>]*>\('\/api\/context', \{\},/, 'the bare call is gone');
  // The order matters: the token has to exist when the context is fetched.
  assert.ok(boot.indexOf('storedToken') < boot.indexOf("'/api/context'"), 'the token is read before the request');
  // The store's token is the same one the context was asked with, and only a remote console keeps it.
  assert.match(boot, /this\.token = this\.remote \? storedToken : null;/);
  // With no stored token the header object is empty: the local console asks as before.
  assert.match(companion, /function storedDeviceToken\(\): string \| null \{[\s\S]*?localStorage\.getItem\(TOKEN_KEY\)[\s\S]*?\}/);
});

test('resync re-reads /api/context besides the snapshots', () => {
  const start = companion.indexOf("case 'resync':");
  assert.ok(start > 0, 'the resync case exists');
  const block = companion.slice(start, companion.indexOf('break;', start));
  assert.match(block, /void this\.refresh\(\)\.catch\(\(\) => \{\}\)/, 'the snapshots are still refreshed');
  assert.match(block, /void this\.refreshUploadPolicy\(\)\.catch\(\(\) => \{\}\)/, 'the context is re-read too');
  assert.match(companion, /async refreshUploadPolicy\(\)[\s\S]{0,400}?context\.sessionsCreate[\s\S]{0,200}?context\.allowHeadlessSessions/);
});

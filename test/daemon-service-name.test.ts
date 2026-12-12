// The daemon-service installer names the systemd unit after `name`. That string
// has a history: the product was renamed from "pi-companion" to "gentle-companion"
// on 2026-11-28, and the installer kept writing the retired name for another day.
//
// The cost, measured on 2026-11-29: two units existed, both enabled. The retired
// one held ports 43721/43722/43723; the new one opened, failed to bind, exited,
// and its supervisor retried every three seconds forever. `:43721` answered 200
// the whole time, so nothing looked broken. Removing the retired unit by hand did
// not help either: the next `install` wrote it back.
//
// These tests pin the two things that make that repeat impossible: the installed
// name is the current one, and installing under the retired name refuses.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'tools', 'daemon-service.mjs'), 'utf8');

test('the unit name is the current product name, not the retired one', () => {
  const match = /const name = "([^"]+)";/.exec(source);
  assert.ok(match, 'tools/daemon-service.mjs must declare `const name = "..."`');
  assert.equal(
    match[1],
    'gentle-companion',
    'the unit name must be gentle-companion; pi-companion is the retired name and ' +
      'writing it installs a second unit that fights for the same ports',
  );
});

test('installing under the retired name is refused before any binary is resolved', () => {
  // The guard has to run before resolveBinary, otherwise it never fires on a
  // machine without a built binary -- which is exactly where a second daemon gets
  // installed by accident.
  assert.match(
    source,
    /function assertUnitNameMatchesInstall\(\)/,
    'the installer must define a name guard',
  );

  const doInstall = /async function doInstall\(options\) \{([\s\S]*?)\n\}/.exec(source);
  assert.ok(doInstall, 'doInstall must exist');
  const body = doInstall[1];
  const guardAt = body.indexOf('assertUnitNameMatchesInstall()');
  const binaryAt = body.indexOf('resolveBinary(');
  assert.ok(guardAt >= 0, 'doInstall must call the name guard');
  assert.ok(binaryAt >= 0, 'doInstall must resolve a binary');
  assert.ok(
    guardAt < binaryAt,
    'the name guard must run before resolveBinary, or it will not fire when the ' +
      'binary is missing',
  );
});

test('the guard names the retired unit so the operator can remove it', () => {
  assert.match(
    source,
    /pi-companion\.service/,
    'the guard must mention the retired unit path, so its warning is actionable',
  );
  assert.match(
    source,
    /retired name/,
    'the refusal must say why, not just that it refused',
  );
});

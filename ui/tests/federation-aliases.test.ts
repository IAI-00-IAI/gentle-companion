// The alias a person gives to a session on another machine (feature federated-sessions, S10).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-aliases.test.ts
//
// The federated route sends `{ id, level }` and no name, so a shared session arrives as a UUID.
// Eleven UUIDs in a list are eleven opaque strings, which is what S10 asks to fix.
//
// The alias is local on purpose and these tests pin why: it is never sent back, never stored in a
// grant, and never presented as the other node's own name. A label I invented and one they wrote
// look identical on screen and mean different things, so the module keeps them apart.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALIAS_STORAGE_KEY,
  aliasKey,
  displayName,
  isLocalAlias,
  readAliases,
  setAlias,
  writeAliases
} from '../src/lib/federation-aliases.ts';

const node = 'd3b92f19'.repeat(8);
const other = 'a1b2c3d4'.repeat(8);
const sessionId = '01a1f3db-6b1e-7000-8000-000000000001';

function memoryStore(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
    peek: () => value
  };
}

test('the key is the node and the id together, so two nodes may share an id', () => {
  assert.equal(aliasKey(node, sessionId), node + ':' + sessionId);
  assert.notEqual(aliasKey(node, sessionId), aliasKey(other, sessionId));
});

test('an alias survives a write and a read', () => {
  const store = memoryStore();
  writeAliases(store, setAlias({}, aliasKey(node, sessionId), 'trabajo'));
  assert.equal(readAliases(store)[aliasKey(node, sessionId)], 'trabajo');
});

test('the same id on another node keeps its own alias', () => {
  // Ids only need to be unique on their own daemon, so the node is part of the key.
  let aliases = setAlias({}, aliasKey(node, sessionId), 'del HP');
  aliases = setAlias(aliases, aliasKey(other, sessionId), 'del PC');
  assert.equal(aliases[aliasKey(node, sessionId)], 'del HP');
  assert.equal(aliases[aliasKey(other, sessionId)], 'del PC');
});

test('an empty label clears the alias, because a wrong one must be removable', () => {
  const key = aliasKey(node, sessionId);
  const set = setAlias({}, key, 'equivoque');
  assert.equal(set[key], 'equivoque');
  assert.equal(setAlias(set, key, '   ') [key], undefined, 'whitespace clears it too');
});

test('the owner\'s own alias wins over mine, because theirs is a fact and mine is a memory', () => {
  const aliases = setAlias({}, aliasKey(node, sessionId), 'mi invento');
  assert.equal(displayName('trabajo', aliases, node, sessionId), 'trabajo');
});

test('with no alias from them, mine is shown', () => {
  const aliases = setAlias({}, aliasKey(node, sessionId), 'mi invento');
  assert.equal(displayName(null, aliases, node, sessionId), 'mi invento');
});

test('with neither, the id is shown rather than an empty label', () => {
  assert.equal(displayName(null, {}, node, sessionId), sessionId);
});

test('an invented alias is never presented as theirs', () => {
  // The screen has to be able to tell a name they wrote from one I typed, because only one of the
  // two says something about their machine.
  const aliases = setAlias({}, aliasKey(node, sessionId), 'mi invento');
  assert.equal(isLocalAlias(null, aliases, node, sessionId), true);
  assert.equal(isLocalAlias('trabajo', aliases, node, sessionId), false, 'theirs is not local');
  assert.equal(isLocalAlias(null, {}, node, sessionId), false, 'neither is not a local alias');
});

test('corrupt storage yields no aliases instead of a broken screen', () => {
  assert.deepEqual(readAliases(memoryStore('not json')), {});
  assert.deepEqual(readAliases(memoryStore('[]')), {});
  assert.deepEqual(readAliases(memoryStore('"txt"')), {});
  assert.deepEqual(readAliases(memoryStore('{"a":1,"b":"ok","c":null}')), { b: 'ok' });
});

test('a storage that refuses does not throw', () => {
  const throwing = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    }
  };
  assert.deepEqual(readAliases(throwing), {});
  assert.doesNotThrow(() => writeAliases(throwing, { a: 'b' }));
});

test('no storage at all is handled, which is the server-rendered case', () => {
  assert.deepEqual(readAliases(null), {});
  assert.doesNotThrow(() => writeAliases(null, { a: 'b' }));
});

test('the storage key is namespaced, so it cannot collide with the device token', () => {
  assert.match(ALIAS_STORAGE_KEY, /^gentle-companion\./);
  assert.notEqual(ALIAS_STORAGE_KEY, 'gentle-companion.device-token');
});

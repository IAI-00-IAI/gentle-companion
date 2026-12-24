// The connection light (and the other status dots) are traffic lights with fixed colours:
// they must read the same in every theme and custom palette, never the theme's accent/ok/danger.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/connection-light.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');

function rule(selector) {
  const at = css.indexOf(selector + ' {');
  assert.ok(at >= 0, `rule not found: ${selector}`);
  return css.slice(at, css.indexOf('}', at));
}

test('the connection light is a fixed traffic light, not a theme token', () => {
  const green = rule('.dot.active,\n.dot.online,\n.dot.ok');
  assert.match(green, /background: #22c55e/, 'online/active/ok is green');
  assert.doesNotMatch(green, /var\(--ok\)/, 'the green cannot come from the theme');
  const amber = rule('.dot.idle,\n.dot.connecting,\n.dot.reconnecting,\n.dot.sharing_off,\n.dot.disconnected_live');
  assert.match(amber, /background: #eab308/, 'connecting/idle/degraded is amber');
  assert.doesNotMatch(amber, /var\(--accent\)|var\(--warning\)/, 'amber is not the theme accent');
  const red = rule('.dot.offline,\n.dot.revoked,\n.dot.disconnected');
  assert.match(red, /background: #ef4444/, 'offline/revoked/disconnected is red');
  assert.doesNotMatch(red, /var\(--danger\)/, 'red is fixed, not the theme danger');
  const grey = rule('.dot');
  assert.match(grey, /background: #94a3b8/, 'the off/unknown dot is a fixed grey');
  assert.match(rule('.dot.ended'), /background: #94a3b8/);
});

test('the peer light shares the same fixed traffic-light values', () => {
  assert.match(rule('.badge.light'), /background: #94a3b8/);
  assert.match(rule('.badge.light.answered'), /background: #22c55e/);
  assert.match(rule('.badge.light.unreachable'), /background: #ef4444/);
  assert.match(rule('.badge.light.not-federation'), /background: #eab308/);
  assert.match(rule('.badge.light.unknown'), /background: #94a3b8/);
});

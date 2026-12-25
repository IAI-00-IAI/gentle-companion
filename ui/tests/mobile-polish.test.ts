// Mobile polish: the settings button toggles the settings panel, the sessions search leaves
// room for its icon, the rooms header is two lines, the automations panel reaches the end of
// the page, the federation header keeps its title horizontal with one row of icon buttons,
// and the bottom tab bar is icon-only.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/mobile-polish.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const layout = readFileSync(new URL('../src/routes/+layout.svelte', import.meta.url), 'utf8');
const sessions = readFileSync(new URL('../src/routes/sessions/+page.svelte', import.meta.url), 'utf8');
const rooms = readFileSync(new URL('../src/routes/rooms/+page.svelte', import.meta.url), 'utf8');
const federation = readFileSync(new URL('../src/routes/federation/+page.svelte', import.meta.url), 'utf8');
const automationCss = readFileSync(new URL('../src/lib/automation.css', import.meta.url), 'utf8');

test('the top-bar settings button toggles the settings panel and returns where you were', () => {
  assert.match(layout, /let settingsReturn = '\/';/);
  assert.match(layout, /if \(here !== '\/settings'\) settingsReturn = here;/);
  assert.match(layout, /function toggleSettings\(event: MouseEvent\) \{[\s\S]{0,300}?if \(page\.url\.pathname === '\/settings'\) void goto\(settingsReturn \|\| '\/'\);\s*else void goto\('\/settings'\);/);
  assert.match(layout, /href="\/settings" onclick=\{toggleSettings\}/);
});

test('the sessions search input keeps room for the magnifier icon', () => {
  // The generic `.automation-workspace input` padding rule outranked `.search .input` and put
  // the placeholder on top of the icon; the selector now carries the extra class and the input.
  assert.match(sessions, /\.search \.search-field input\.input \{ padding-left: 40px; \}/);
  assert.match(sessions, /\.search-field :global\(\.icon\) \{ position: absolute; left: 13px;/);
});

test('the mobile tab bar is icon-only, with the label as accessible name', () => {
  assert.match(layout, /<a href=\{item\.href\} class:active=\{active\(item\.href\)\} aria-current=\{active\(item\.href\) \? 'page' : undefined\} aria-label=\{item\.label\} title=\{item\.label\}>/);
  assert.match(layout, /<span class="tab-label">\{item\.label\}<\/span>/);
  assert.match(layout, /\.tabbar \.tab-label \{\s*position: absolute;\s*width: 1px;\s*height: 1px;\s*overflow: hidden;\s*clip-path: inset\(50%\);/);
});

test('on a phone the connection indicator is the dot alone, its label kept as the accessible name', () => {
  assert.match(layout, /<span class="status-text">\{connectionLabel\}<\/span>/);
  assert.match(layout, /@media \(max-width: 900px\) \{[\s\S]{0,900}?\.status\.compact \.status-text \{\s*position: absolute;\s*width: 1px;\s*height: 1px;\s*overflow: hidden;\s*clip-path: inset\(50%\);\s*white-space: nowrap;\s*\}/);
  assert.match(layout, /\.status-trigger\.compact \{ width: 44px; min-height: 44px; padding: 0; justify-content: center;/);
  // The name stays on the button, so hiding the text never removes it for assistive tech.
  assert.match(layout, /class="status compact status-trigger" aria-haspopup="dialog" aria-label=\{t\('shell\.connection\.aria', \{ status: connectionLabel \}\)\}[\s\S]{0,200}?title=\{connectionLabel\}/);
});

test('the rooms header is two lines on a phone: switch and title, then the options in one row', () => {
  assert.match(rooms, /@media \(max-width: 700px\) \{[\s\S]{0,600}?\.head-center \{ flex: 1 1 auto; \}\s*\.head-right \{ flex-basis: 100%; margin-left: 0; gap: calc\(2px \* var\(--dens\)\); \}/);
  assert.match(rooms, /\.head-right \.btn \{ padding-inline: calc\(5px \* var\(--dens\)\); gap: calc\(4px \* var\(--dens\)\); font-size: 0\.72rem; \}/);
});

test('on a phone the automations page grows with its content and the panel ends with the page', () => {
  assert.match(automationCss, /@media \(max-width: 900px\) \{[\s\S]{0,500}?\.automation-workspace\.automations-page \{ flex: 1 0 auto; \}/);
  assert.match(automationCss, /\.automation-workspace\.automations-page \.collection-scroll \{ flex: 0 0 auto; max-height: none; overflow-y: visible; \}/);
});

test('the federation hero keeps its title horizontal and the actions in one icon-only row on a phone', () => {
  assert.match(federation, /@media \(max-width: 760px\) \{[\s\S]{0,500}?:global\(\.automation-hero > \.hero-copy\) \{ flex-basis: 100%; \}/);
  assert.match(federation, /\.hero-actions \{ width: 100%; flex-wrap: nowrap; gap: calc\(6px \* var\(--dens\)\); \}/);
  assert.match(federation, /\.hero-actions \.btn-bento \{ flex: 1 1 0; min-width: 44px; justify-content: center;/);
  assert.match(federation, /\.hero-actions \.action-label \{\s*position: absolute;\s*width: 1px;\s*height: 1px;/);
  // Every action button keeps its name for assistive tech when the label is hidden.
  const actions = federation.slice(federation.indexOf('<div class="hero-actions">'), federation.indexOf('</div>', federation.indexOf('<div class="hero-actions">')));
  for (const name of ['federation.peer.add', 'federation.invite.action', 'federation.authorize.action', 'federation.panel.open']) {
    assert.ok(actions.includes(`aria-label={t('${name}')}`), `${name} has an aria-label`);
    assert.ok(actions.includes(`<span class="action-label">{t('${name}')}</span>`), `${name} has a hideable label`);
  }
});

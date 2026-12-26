// Help & guide: the content lives in per-language HTML files (help.es.html / help.en.html) so
// editing a step or a command is editing HTML, not hunting an i18n key. i18n keeps only the page
// title and the copy toast; the install text, gentle-intercom and the commands table are fixed
// here.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/help-guide.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = read('../src/routes/help/+page.svelte');
const css = read('../src/lib/help/help.css');
const i18n = read('../src/lib/i18n.svelte.ts');
const extension = read('../../src/index.ts');
const es = read('../src/lib/help/help.es.html');
const en = read('../src/lib/help/help.en.html');

test('the guide content lives in per-language HTML files rendered by the page', () => {
  assert.ok(existsSync(new URL('../src/lib/help/help.es.html', import.meta.url)));
  assert.ok(existsSync(new URL('../src/lib/help/help.en.html', import.meta.url)));
  assert.match(page, /import helpEs from '#lib\/help\/help\.es\.html\?raw';/);
  assert.match(page, /import helpEn from '#lib\/help\/help\.en\.html\?raw';/);
  assert.match(page, /import '#lib\/help\/help\.css';/);
  assert.match(page, /const content = \$derived\(\$langStore === 'en' \? helpEn : helpEs\);/);
  assert.match(page, /\{@html content\}/);
  // Copy buttons are declared in the HTML with data-copy and handled by one delegated listener.
  assert.match(page, /closest<HTMLElement>\('\[data-copy\]'\)/);
  assert.match(page, /trigger\.dataset\.copy/);
  assert.match(page, /addEventListener\('click', handler\)/);
});

test('i18n keeps only the page title and the copy toast — no help.* content keys remain', () => {
  const keys = [...i18n.matchAll(/'(help\.[a-z0-9.]+)':/g)].map((m) => m[1]);
  const unique = [...new Set(keys)].sort();
  assert.deepEqual(unique, ['help.title', 'help.toast.copy', 'help.toast.fail']);
  // Both languages keep the same three keys.
  assert.equal(keys.length, 6);
});

test('the install step carries Ricardo\'s exact wording in Spanish and the same sense in English', () => {
  assert.ok(es.includes('Ejecuta el comando de instalación en el ordenador que ejecutará Gentle Shell, el binario del demonio viene dentro, así que no hace falta Rust.'));
  assert.ok(es.includes('<p>Desde npm:</p>'));
  assert.ok(es.includes('<code>gentle-shell install npm:gentle-companion</code>'));
  assert.ok(es.includes('<p>o desde el repositorio de GitHub:</p>'));
  assert.ok(es.includes('<code>gentle-shell install git:github.com/IAI-00-IAI/gentle-companion</code>'));
  assert.ok(es.includes('(puedes añadir la etiqueta de versión para instalar una versión determinada)'));
  // The order is: why no Rust → "Desde npm:" → npm command → "o desde el repositorio de GitHub:" → repo command → tag note.
  const order = ['así que no hace falta Rust', 'Desde npm:', 'gentle-shell install npm:gentle-companion', 'o desde el repositorio de GitHub:', 'gentle-shell install git:github.com/IAI-00-IAI/gentle-companion', 'etiqueta de versión'];
  let at = -1;
  for (const piece of order) {
    const found = es.indexOf(piece);
    assert.ok(found > at, `ES install text order at ${piece}`);
    at = found;
  }

  assert.ok(en.includes('Run the install command on the computer that will run Gentle Shell; the daemon binary ships inside, so no Rust toolchain is needed.'));
  assert.ok(en.includes('<p>From npm:</p>'));
  assert.ok(en.includes('<code>gentle-shell install npm:gentle-companion</code>'));
  assert.ok(en.includes('<p>or from the GitHub repository:</p>'));
  assert.ok(en.includes('<code>gentle-shell install git:github.com/IAI-00-IAI/gentle-companion</code>'));
  assert.ok(en.includes('(you can add the version tag to install a specific version)'));
  const orderEn = ['no Rust toolchain is needed', 'From npm:', 'gentle-shell install npm:gentle-companion', 'or from the GitHub repository:', 'gentle-shell install git:github.com/IAI-00-IAI/gentle-companion', 'version tag'];
  at = -1;
  for (const piece of orderEn) {
    const found = en.indexOf(piece);
    assert.ok(found > at, `EN install text order at ${piece}`);
    at = found;
  }
});

test('both HTML files carry the copy buttons, gentle-intercom and the real commands', () => {
  for (const [locale, html] of [['es', es], ['en', en]] as const) {
    assert.ok(html.includes('data-copy="gentle-shell install npm:gentle-companion"'), `${locale}: npm copy button`);
    assert.ok(html.includes('data-copy="gentle-shell install git:github.com/IAI-00-IAI/gentle-companion"'), `${locale}: repo copy button`);
    assert.ok(html.includes('data-copy="gentle-shell install npm:gentle-intercom"'), `${locale}: intercom copy button`);
    assert.ok(html.includes('<code>gentle-shell install npm:gentle-intercom</code>'), `${locale}: intercom command`);
    assert.ok(html.includes('<code>/remote-control</code>'), `${locale}: /remote-control`);
    assert.ok(html.includes('<code>/companion</code>'), `${locale}: /companion`);
    assert.ok(html.includes('<code>/companion uninstall [--purge]</code>'), `${locale}: uninstall`);
    assert.ok(html.includes('GENTLE_COMPANION_SERVICE=1'), `${locale}: service note`);
    assert.ok(html.includes('<ol>') && html.includes('<table>'), `${locale}: numbered steps and table kept`);
  }
  assert.match(extension, /pi\.registerCommand\("companion"/);
  assert.match(extension, /pi\.registerCommand\("remote-control"/);
  assert.match(css, /\.help-content \.stepper ol \{/);
  assert.match(css, /\.help-content \.install-command \{/);
});

test('gentle-intercom is named as the optional requirement for intercom, Rooms and federation', () => {
  assert.ok(es.includes('Instalar gentle-intercom (opcional)'));
  assert.ok(es.includes('El canal entre agentes, las Salas y la federación viven en gentle-intercom.'));
  assert.ok(es.includes('Sin gentle-intercom, Companion funciona igual (sesiones, dispositivos, automatizaciones), pero el canal intercom, las Salas y la federación no están disponibles.'));
  assert.ok(en.includes('Install gentle-intercom (optional)'));
  assert.ok(en.includes('The channel between agents, Rooms and federation live in gentle-intercom.'));
  assert.ok(en.includes('Without gentle-intercom, Companion still works (sessions, devices, automations), but the intercom channel, Rooms and federation are unavailable.'));
});

test('the guide answers data home, device sessions and preferred route in both languages', () => {
  for (const [locale, html] of [['es', es], ['en', en]] as const) {
    assert.ok(html.includes('gentle-companion (~/.pi/agent/gentle-companion por defecto)') || html.includes('gentle-companion (~/.pi/agent/gentle-companion by default)'), `${locale}: data home`);
    assert.ok(html.includes('allowHeadlessSessions'), `${locale}: device sessions`);
    assert.ok(/Ruta preferida|Preferred route/.test(html), `${locale}: preferred route`);
  }
  // Neutral Spanish: the old typo and any voseo are gone from the Spanish guide.
  assert.ok(!es.includes('¿Se envía mi datos'));
  assert.ok(!/tenés|podés|elegí|activá|usá|mirá|hacé/.test(es), 'no voseo in the Spanish guide');
});

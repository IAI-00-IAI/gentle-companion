import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

import { setLang, t } from '../ui/src/lib/i18n.svelte.ts';

/**
 * Concurrency guards for the question sheet.
 *
 * Ricardo, while using the app: "race condition al seleccionar pregunta, y hay
 * que poner un retraso porque si estás escribiendo se le puede entrar por
 * equivocación, como me acaba de pasar ahora". A keystroke aimed at his own
 * editor landed on a question that had just appeared and was sent as an answer.
 *
 * That is not cosmetic: an answer goes to the agent, which acts on it. It is an
 * action taken in the user's name that the user did not take. These tests pin
 * the three properties that make it impossible:
 *
 *   1. the sheet does not appear in the same frame the question arrives
 *   2. a keystroke cannot reach a submit path before the sheet has settled
 *   3. selecting an option never sends on its own
 *
 * The same sheet is also the answer to a second complaint: "cuando aparece un
 * panel de 'pregunta' no se puede ver el feed ni desplazarse por él; en
 * ocasiones para responder hace falta revisar el feed; en el terminal sí que se
 * puede." A modal dialog with a backdrop makes the page behind it inert, so the
 * sheet is non-modal now, with a compact state and an Escape that belongs to it.
 *
 * Source-as-text, like the other layout tests here: no DOM rendering.
 */

const sheet = readFileSync(new URL('../ui/src/lib/AskSheet.svelte', import.meta.url), 'utf8');
const sessionsPage = readFileSync(
  new URL('../ui/src/routes/sessions/[id]/+page.svelte', import.meta.url),
  'utf8',
);

/** The body of a two-space-indented function in the component. */
function bodyOf(name: string): string {
  const start = sheet.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `function ${name} is gone`);
  const end = sheet.indexOf('\n  }', start);
  assert.ok(end > start, `function ${name} is not closed as expected`);
  return sheet.slice(start, end);
}

test('the sheet opens after a delay, never in the frame the question arrives', () => {
  assert.match(sheet, /OPEN_DELAY_MS\s*=\s*\d+/, 'no named delay constant');
  assert.match(sheet, /setTimeout\([\s\S]{0,80}OPEN_DELAY_MS/, 'the open is not deferred');
  // REPLACED assertion: this test used to pin
  //   (open && settle && !dialog.open) dialog.showModal()
  // and now pins the same guard around the non-modal open. The change is not a
  // relaxation: showModal() is what put a backdrop over the feed and made it
  // unscrollable, so the call changed while the condition it is gated on did not.
  // If the settle flag stops gating the open, a keystroke in flight becomes an
  // answer again.
  assert.match(
    sheet,
    /if\s*\(open\s*&&\s*settle\s*&&\s*!dialog\.open\)\s*showSheet\(\)/,
    'the open is not gated on the settle flag',
  );
});

test('the sheet opens non-modally, so the feed stays readable behind it', () => {
  // Ricardo: «no se puede ver el feed ni desplazarse por él… en el terminal sí
  // que se puede». showModal() puts the dialog in the top layer with an inert
  // backdrop; show() leaves the page live.
  // The call, not the word: the comment above the open explains why showModal()
  // was wrong, and prose is not a call site.
  assert.doesNotMatch(sheet, /\.showModal\s*\(/, 'a modal open blocks the feed again');
  assert.match(sheet, /dialog\.show\(\)/, 'the sheet never opens');
  assert.match(bodyOf('showSheet'), /dialog\.show\(\)/, 'the open path does not call show()');
  // Outside the top layer the sheet needs its own stacking order, or the feed's
  // own positioned parts paint over it.
  assert.match(sheet, /z-index:\s*\d+/, 'no stacking order: the page would paint over the sheet');
  // And it must not lean on the shared `.sheet::backdrop` rule for separation.
  assert.doesNotMatch(sheet, /::backdrop/, 'the ask sheet still depends on a backdrop');
});

test('the sheet collapses to a bar and expands again', () => {
  assert.match(sheet, /let collapsed = \$state\(false\)/, 'no collapsed state');
  assert.match(bodyOf('minimize'), /collapsed = true/, 'minimise does not collapse');
  assert.match(bodyOf('expand'), /collapsed = false/, 'expand does not restore');
  // The question and its actions are what collapse: the header line stays on
  // screen as the bar, so the person still sees that Pi is waiting.
  assert.match(sheet, /\{#if !collapsed\}/, 'nothing is hidden when collapsed');
  assert.match(sheet, /\{:else if asks\.length > 1\}/, 'the collapsed bar lost its count/expand shape');
});

test('a question arriving while minimised does not pop the sheet open', () => {
  // The person is reading the feed with the bar collapsed; a new question must
  // not take the screen back. The bar (or the pill, when the sheet is closed)
  // carries the news; only an explicit expand shows the full sheet.
  const fresh = sheet.match(/\$effect\(\(\) => \{\s*let fresh = false;[\s\S]*?\n  \}\);/);
  assert.ok(fresh, 'the fresh-question effect is gone');
  assert.doesNotMatch(fresh[0], /collapsed/, 'a new question re-expands the sheet');
  const writes = [...sheet.matchAll(/collapsed\s*=\s*(true|false)/g)].map((m) => m[1]).sort();
  assert.deepEqual(
    writes,
    ['false', 'false', 'true'],
    'collapsed is written somewhere new: showing the sheet and an explicit expand are the only clears',
  );
});

test('the minimise and expand controls are named in both catalogues', () => {
  assert.match(sheet, /t\('ask\.minimize\.aria'\)/, 'the minimise control has no translated name');
  assert.match(sheet, /t\('ask\.expand\.aria'\)/, 'the expand control has no translated name');
  const rendered: Record<string, string> = {};
  try {
    for (const locale of ['en', 'es'] as const) {
      setLang(locale);
      for (const key of ['ask.minimize.aria', 'ask.expand.aria']) {
        const value = t(key);
        assert.notEqual(value, key, `${locale}: ${key} is missing from the catalogue`);
        assert.ok(value.trim().length > 2, `${locale}: ${key} is blank`);
        rendered[`${locale}:${key}`] = value;
      }
    }
  } finally {
    setLang('en');
  }
  for (const key of ['ask.minimize.aria', 'ask.expand.aria']) {
    assert.notEqual(
      rendered[`en:${key}`],
      rendered[`es:${key}`],
      `${key} says the same in Spanish as in English`,
    );
  }
});

test('Escape closes the sheet instead of stopping the turn', () => {
  // A non-modal dialog gets no `cancel` event, so the dismissal needs a key
  // handler of its own. It must stop the event: the composer turns Escape into
  // "stop the running turn", and answering a question must not abort the work.
  const handler = bodyOf('onEscape');
  assert.match(handler, /event\.key !== 'Escape'/, 'the handler does not filter for Escape');
  assert.match(handler, /if \(!dialog\?\.open\) return;/, 'the handler fires while the sheet is closed');
  assert.match(handler, /event\.preventDefault\(\)/, 'the default is not suppressed');
  assert.match(handler, /event\.stopPropagation\(\)/, 'Escape would also reach the page and stop the turn');
  assert.match(handler, /later\(\)/, 'Escape does not dismiss the sheet');
  // Capture phase on the window: the page's handler sits on the composer, deeper
  // in the tree, so a bubble listener here would arrive too late.
  assert.match(
    sheet,
    /window\.addEventListener\('keydown', [^,]+, true\)/,
    'the Escape listener is not in the capture phase',
  );
  assert.match(
    sheet,
    /window\.removeEventListener\('keydown', [^,]+, true\)/,
    'the Escape listener outlives the sheet',
  );
});

test('with the sheet closed, Escape still stops the running turn', () => {
  // Both sides of the boundary: the sheet swallows Escape only while
  // `dialog.open`, and the page's own Escape-to-stop path is untouched.
  assert.match(
    sessionsPage,
    /if \(event\.key === 'Escape' && !event\.isComposing && canStop\) \{/,
    'the page lost its Escape-to-stop shortcut',
  );
  assert.match(sessionsPage, /stopTurn\(\);/, 'stopTurn is no longer reachable from Escape');
});

test('a submit that arrives before the sheet settles is refused', () => {
  // Submitting must require `settle`, and there must be a guard that cancels the
  // event, so a stray Enter is a no-op rather than a quiet answer.
  assert.match(sheet, /function guarded\(/, 'no submit guard');
  assert.match(sheet, /if\s*\(!settle\)\s*\{\s*e\.preventDefault\(\);\s*return;\s*\}/, 'guard does not cancel');
  assert.match(sheet, /guarded\(event\);/, 'form submit does not run through the guard');
});

test('the free-text input does not steal focus when the sheet appears', () => {
  // autofocus was the mechanism: it pulled the caret out of whatever the user was
  // typing into, so their next keystrokes went to the answer field instead. A
  // non-modal sheet makes this stronger, not weaker: focus stays where it was.
  assert.doesNotMatch(sheet, /\bautofocus\b/, 'autofocus returns: focus is stolen again');
});

test('selecting an option never sends the answer by itself', () => {
  // The "instant" path sent a single-choice answer on one click. A click that
  // lands while the sheet is appearing is not a decision.
  assert.doesNotMatch(sheet, /if\s*\(instant\)\s*submit\(\)/, 'instant submit returned');
  assert.doesNotMatch(sheet, /const instant\s*=\s*\$derived/, 'instant derived value returned');
  // The only remaining caller of submit() must be the confirm/submit path.
  const calls = [...sheet.matchAll(/submit\(\)/g)];
  assert.ok(calls.length >= 1, 'submit is never called: the sheet cannot answer at all');
});

test('answering once cannot wedge the sheet', () => {
  // ORQ: "la UI no queda atrancada después". A failed send must not leave the
  // sheet open and unclickable; the answer call reports failure and the sheet
  // keeps a usable path back.
  assert.match(sheet, /if\s*\(!companion\.answer\(/, 'a failed send is not reported');
  assert.match(sheet, /toasts\.show\(/, 'no feedback when the send fails');
  assert.match(sheet, /function skip\(\)/, 'no escape hatch if the send fails');
});

test('the question sheet speaks the console language: no English literals left in the markup', () => {
  // Ricardo, 21 dic: with the catalogue in Spanish the sheet showed English words next to
  // translated aria-labels. Every visible string goes through t() and exists in both catalogues.
  const i18n = readFileSync(new URL('../ui/src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  const keys = [
    'ask.source.asking', 'ask.source.select', 'ask.source.confirm', 'ask.source.input',
    'ask.question.sr', 'ask.multi.hint', 'ask.answer.label', 'ask.answer.typed',
    'ask.other.label', 'ask.other.hint', 'ask.other.aria', 'ask.later', 'ask.skip',
    'ask.answer', 'ask.notconnected',
  ];
  for (const key of keys) {
    assert.equal(i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length, 2, `${key} in en and es`);
    // The four source labels are looked up through the sourceLabel map, so the key appears as a
    // quoted string and is passed to t() at the call site; the rest are direct t('key') calls.
    assert.ok(sheet.includes(`t('${key}')`) || sheet.includes(`'${key}'`), `${key} is used through t()`);
  }
  // Literals that used to be hardcoded in the sheet.
  for (const literal of ['Pi is asking', 'Choose an option', 'Pi needs input', 'Question from Pi', 'Choose any', 'Type your answer', 'Write your own answer', 'Your own answer', '>Later<', '>Skip<', '>Answer<']) {
    assert.ok(!sheet.includes(literal), `hardcoded English still in AskSheet: ${literal}`);
  }
  assert.match(i18n, /'ask.later': 'Después'/, 'es says Después');
  assert.match(i18n, /'ask.answer': 'Responder'/, 'es says Responder');
});

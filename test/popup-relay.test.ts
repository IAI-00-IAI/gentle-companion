import assert from 'node:assert/strict';
import test from 'node:test';
import { PopupRelay } from '../src/popup.ts';
import { terminalSpans, popupKey } from '../ui/src/lib/terminal-popup.ts';
import type { TerminalPopup } from '../src/protocol.ts';

test('custom component frames, remote input, local completion and stale ids', async () => {
  let frames: TerminalPopup[] = [];
  let renders = 0;
  let value = 'first';
  const answers: unknown[] = [];
  let done!: (value: unknown) => void;
  const relay = new PopupRelay(next => { frames = next; });
  const component = { invalidate() {}, render: (width: number) => [value + width], handleInput: (data: string) => { value = data; } };
  const wrapped = await relay.wrap((_tui, _theme, _keys, finish) => { done = finish; return component; })(
    { requestRender() { renders++; } } as never, {} as never, {} as never, result => answers.push(result)
  );
  assert.equal(wrapped, component);
  assert.deepEqual(wrapped.render(80), ['first80']);
  const id = frames[0].id;
  relay.input('stale', 'ignored');
  relay.input(id, 'next');
  assert.equal(renders, 1);
  wrapped.render(80);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(frames[0].lines, ['next80']);
  done('selected');
  assert.deepEqual(frames, []);
  relay.close(id);
  done('twice');
  assert.deepEqual(answers, ['selected']);
});

test('remote close uses the component cancellation result, disposal restores local behavior, sharing stop does not close', async () => {
  let frames: TerminalPopup[] = [];
  let disposed = 0;
  const answers: unknown[] = [];
  const relay = new PopupRelay(next => { frames = next; });
  const create = () => relay.wrap((_tui, _theme, _keys, done) => ({ invalidate() {}, render: () => ['hello'], handleInput(data) { if (data === '\x1b') done({ kind: 'cancel' }); }, dispose() { disposed++; } }))(
    { requestRender() {} } as never, {} as never, {} as never, value => answers.push(value)
  );
  const first = await create();
  first.render(80);
  relay.close(frames[0].id);
  assert.deepEqual(answers, [{ kind: 'cancel' }]);
  first.dispose?.();
  assert.equal(disposed, 1);
  const second = await create();
  second.render(80);
  relay.clear();
  second.render(80);
  assert.deepEqual(frames, []);
  assert.equal(answers.length, 1);
  second.dispose?.();
  assert.equal(disposed, 2);
});

test('async factories and completion before factory returns do not leave phantom popups', async () => {
  let frames: TerminalPopup[] = [];
  const relay = new PopupRelay(next => { frames = next; });
  const component = await relay.wrap(async (_tui, _theme, _keys, done) => {
    done('ready');
    return { invalidate() {}, render: () => ['gone'] };
  })({} as never, {} as never, {} as never, () => {});
  component.render(80);
  assert.deepEqual(frames, []);
});

test('ending sharing while an async factory loads does not publish a late popup', async () => {
  let frames: TerminalPopup[] = [];
  const relay = new PopupRelay(next => { frames = next; });
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { ready = resolve; });
  const pending = relay.wrap(async () => { await gate; return { invalidate() {}, render: () => ['late'] }; })(
    {} as never, {} as never, {} as never, () => {}
  );
  relay.clear();
  ready();
  const component = await pending;
  component.render(80);
  assert.deepEqual(frames, []);
});

test('ANSI text is safe, colors and selection survive, terminal controls are discarded', () => {
  const spans = terminalSpans('\x1b[1;38;2;100;120;140m<b>text</b>\x1b[0m normal\x1b[7m selected');
  assert.equal(spans[0].text, '<b>text</b>');
  assert.equal(spans[0].color, 'rgb(100,120,140)');
  assert.equal(spans[0].bold, true);
  assert.equal(spans[1].bold, false);
  assert.equal(spans[2].inverse, true);
  assert.equal(terminalSpans('\x1b]52;c;secret\x07safe\x1b[2J').map(s => s.text).join(''), 'safe');
});

test('the Pi cursor pair becomes a cursor, not text and not nothing', () => {
  // Pi 1.2 wraps the focused cell in an APC pair: ESC _ pi:fc BEL ... ESC _ pi:/fc BEL.
  //
  // What this asserted before, and why it changed twice: first the pair leaked as the literal text
  // `pi:fc` (the escape stripper ate the introducer and left the payload), then it was removed whole
  // -- which stopped the lie and also removed the cursor, so nobody could see where they were
  // typing. The pair is not noise and not text: it marks a cell, and the cell has to be drawn.
  const spans = terminalSpans('> hola\x1b_pi:fc\x07 \x1b_pi:/fc\x07');
  const text = spans.map(span => span.text).join('');
  assert.equal(text, '> hola ', 'the marker itself never becomes text');
  assert.ok(!text.includes('pi:fc') && !text.includes('pi:/fc'), 'no trace of the marker');
  const cursor = spans.find(span => span.inverse === true);
  assert.ok(cursor, 'and something is drawn as the cursor');
  assert.equal(cursor.text, ' ', 'the cell between the pair, which is where the caret sits');

  // With text on both sides, so the closing half has something to prove: the pair opens and closes
  // like SGR 7 and 27, and what follows the caret is not inverted.
  const split = terminalSpans('a\x1b_pi:fc\x07b\x1b_pi:/fc\x07c');
  assert.equal(split.map(span => span.text).join(''), 'abc', 'the row keeps every real character');
  assert.deepEqual(
    split.map(span => [span.text, span.inverse]),
    [['a', false], ['b', true], ['c', false]],
    'the caret is the cell between the pair, and only that cell'
  );
  // The same control string may be terminated by ST instead of BEL; both are legal and neither may
  // leave a payload behind.
  assert.equal(terminalSpans('a\x1b_pi:fc\x1b\\b').map(span => span.text).join(''), 'ab');
});

test('keyboard forwards terminal sequences, not browser shortcuts', () => {
  const event = (key: string, ctrlKey = false) => ({ key, ctrlKey, altKey: false, metaKey: false });
  assert.equal(popupKey(event('ArrowUp')), '\x1b[A');
  assert.equal(popupKey(event('Enter')), '\r');
  assert.equal(popupKey(event('c', true)), '\x03');
  assert.equal(popupKey({ ...event('a'), metaKey: true }), undefined);
});

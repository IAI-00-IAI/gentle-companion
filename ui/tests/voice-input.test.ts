// Voice input in the composer (option A): the pure half is called, the page wiring is asserted
// on the source like the other UI tests in this folder.
// Run: node --test --experimental-strip-types --no-warnings ui/tests/voice-input.test.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  VOICE_MAX_BYTES,
  VOICE_MAX_SECONDS,
  VOICE_MIN_BYTES,
  VOICE_SAMPLE_RATE,
  VOICE_STATUS_PATH,
  VOICE_TRANSCRIBE_PATH,
  VOICE_TRANSCRIBE_TIMEOUT_MS,
  encodePcm16,
  formatVoiceTime,
  insertTranscript,
  resampleLinear,
  voiceErrorState,
  voiceInstalled,
  voiceMicFailure,
  voiceSeconds,
  voiceTakeRefusal,
  voiceTranscriptFrom
} from '../src/lib/voice-input.ts';
import { ApiError } from '../src/lib/workspace-connection.ts';
import { setLang, t } from '../src/lib/i18n.svelte.ts';

const page = readFileSync(new URL('../src/routes/sessions/[id]/+page.svelte', import.meta.url), 'utf8');
const icon = readFileSync(new URL('../src/lib/Icon.svelte', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');

test('the voice status says installed only when the daemon says true', () => {
  assert.equal(VOICE_STATUS_PATH, '/api/voice/status');
  assert.equal(voiceInstalled({ installed: true, model: true, runtime: true }), true);
  assert.equal(voiceInstalled({ installed: false, model: true, runtime: false }), false);
  assert.equal(voiceInstalled({ installed: 'true' }), false);
  assert.equal(voiceInstalled(null), false);
  assert.equal(voiceInstalled(undefined), false);
  assert.equal(voiceTranscriptFrom({ text: '  hola mundo  ' }), 'hola mundo');
  assert.equal(voiceTranscriptFrom({ text: 3 }), '');
  assert.equal(voiceTranscriptFrom(null), '');
});

test('audio is resampled to 16 kHz mono and encoded as 16-bit little-endian PCM', () => {
  assert.equal(VOICE_SAMPLE_RATE, 16000);
  const same = new Float32Array([0.1, -0.2]);
  assert.equal(resampleLinear(same, 16000, 16000), same, 'same rate is a no-op');
  const at48k = new Float32Array(4800).fill(0.5);
  const at16k = resampleLinear(at48k, 48000, 16000);
  assert.equal(at16k.length, 1600);
  assert.equal(at16k[10], 0.5);
  const ramp = new Float32Array([0, 10, 20, 30]);
  assert.deepEqual([...resampleLinear(ramp, 8000, 16000)], [0, 5, 10, 15, 20, 25, 30, 30]);
  assert.equal(voiceSeconds(new Float32Array(16000), 16000), 1);

  const pcm = encodePcm16(new Float32Array([0, 1, -1, 0.5, 2, -2]));
  assert.equal(pcm.byteLength, 12);
  const view = new DataView(pcm.buffer);
  assert.equal(view.getInt16(0, true), 0);
  assert.equal(view.getInt16(2, true), 32767);
  assert.equal(view.getInt16(4, true), -32768);
  assert.equal(view.getInt16(6, true), 16384);
  assert.equal(view.getInt16(8, true), 32767, 'values above 1 clamp');
  assert.equal(view.getInt16(10, true), -32768, 'values below -1 clamp');
  // little-endian on the wire: 0x7FFF is FF 7F
  assert.equal(pcm[2], 0xff);
  assert.equal(pcm[3], 0x7f);
});

test('a take shorter than 0,1 s or longer than 60 s is refused before upload', () => {
  assert.equal(VOICE_MIN_BYTES, 3200);
  assert.equal(VOICE_MAX_SECONDS, 60);
  assert.equal(VOICE_MAX_BYTES, 1920000);
  assert.equal(voiceTakeRefusal(0), 'voice.error.too_short');
  assert.equal(voiceTakeRefusal(3199), 'voice.error.too_short');
  assert.equal(voiceTakeRefusal(3200), null);
  assert.equal(voiceTakeRefusal(1920000), null);
  assert.equal(voiceTakeRefusal(1920001), 'voice.error.too_long');
});

test('the transcript is inserted at the caret, never sent, with sane spacing', () => {
  assert.deepEqual(insertTranscript('', 'hola', null, null), { text: 'hola', caret: 4 });
  assert.deepEqual(insertTranscript('hola ', 'mundo', 5, 5), { text: 'hola mundo', caret: 10 });
  assert.deepEqual(insertTranscript('hola', 'mundo', 4, 4), { text: 'hola mundo', caret: 10 });
  assert.deepEqual(insertTranscript('hola mundo', 'pid', 4, 4), { text: 'hola pid mundo', caret: 8 });
  assert.deepEqual(insertTranscript('hola mundo', 'adiós', 0, 4), { text: 'adiós mundo', caret: 5 });
  assert.deepEqual(insertTranscript('hola, mundo', 'bien', 4, 4), { text: 'hola bien, mundo', caret: 9 });
  assert.deepEqual(insertTranscript('hola', 'di', 0, 0), { text: 'di hola', caret: 2 });
  assert.deepEqual(insertTranscript('hola', '  dos   palabras ', 4, 4), { text: 'hola dos palabras', caret: 17 });
  assert.deepEqual(insertTranscript('hola', '   ', 2, 2), { text: 'hola', caret: 2 });
  assert.deepEqual(insertTranscript('abc', 'x', -5, 99), { text: 'x', caret: 1 }, 'out-of-range carets clamp and the selection is replaced');
  assert.deepEqual(insertTranscript('abc', 'x', null, 1), { text: 'abc x', caret: 5 }, 'a null caret inserts at the end');
});

test('the recording timer reads m:ss', () => {
  assert.equal(formatVoiceTime(0), '0:00');
  assert.equal(formatVoiceTime(7.9), '0:07');
  assert.equal(formatVoiceTime(65), '1:05');
  assert.equal(formatVoiceTime(Number.NaN), '0:00');
  assert.equal(formatVoiceTime(-3), '0:00');
});

test('microphone failures and daemon refusals become one short sentence with the daemon text verbatim', () => {
  assert.equal(voiceMicFailure({ name: 'NotAllowedError' }).messageKey, 'voice.error.denied');
  assert.equal(voiceMicFailure({ name: 'SecurityError' }).messageKey, 'voice.error.denied');
  assert.equal(voiceMicFailure({ name: 'NotFoundError' }).messageKey, 'voice.error.no_device');
  assert.equal(voiceMicFailure({ name: 'NotReadableError' }).messageKey, 'voice.error.busy');
  assert.equal(voiceMicFailure(new Error('boom')).messageKey, 'voice.error.mic_failed');
  assert.equal(voiceMicFailure(new Error('boom')).detail, 'boom');

  const cases: [string, number, string][] = [
    ['voice_not_installed', 409, 'voice.error.not_installed'],
    ['voice_audio_empty', 400, 'voice.error.empty_audio'],
    ['voice_invalid_audio', 400, 'voice.error.invalid_audio'],
    ['voice_too_long', 413, 'voice.error.too_long'],
    ['voice_transcription_failed', 502, 'voice.error.transcription_failed'],
    ['voice_timeout', 504, 'voice.error.timeout'],
    ['voice_busy', 429, 'voice.error.busy'],
    ['unauthorized', 401, 'voice.error.unauthorized']
  ];
  for (const [outcome, status, key] of cases) {
    const state = voiceErrorState(new ApiError(status, 'x', { outcome, message: 'The daemon said so.' }));
    assert.equal(state.state, 'error', outcome);
    assert.equal(state.messageKey, key, outcome);
    assert.equal(state.detail, 'The daemon said so.', outcome);
  }
  assert.equal(voiceErrorState(new ApiError(500, 'plain', { outcome: 'new' })).messageKey, 'voice.error.failed');
  assert.equal(voiceErrorState(new Error('boom')).detail, 'boom');
});

test('the composer mic exists only when the model is installed and never sends on its own', () => {
  assert.match(icon, /mic: '<path/, 'the mic icon exists');
  assert.match(page, /import \{ startVoiceCapture, type VoiceCapture \} from '#lib\/voice-capture\.ts'/);
  // The button is behind `{#if voiceReady}`, which comes from /api/voice/status -> installed.
  assert.match(page, /voiceReady = voiceStatusInstalled\(await companion\.request<unknown>\(VOICE_STATUS_PATH\)\)/);
  const micAt = page.indexOf('class="btn btn-ghost btn-icon mic"');
  assert.ok(micAt > 0, 'the mic button exists');
  assert.match(page.slice(micAt - 200, micAt), /\{#if voiceReady\}/, 'the button is not painted when the model is missing');
  assert.match(page, /onclick=\{\(\) => void toggleVoice\(\)\}/);
  assert.match(page, /aria-label=\{t\(voiceAriaKey\)\}/);
  assert.match(page, /aria-pressed=\{voiceState === 'recording'\}/);
  assert.match(page, /disabled=\{companion\.connection !== 'online' \|\| voiceState === 'requesting' \|\| voiceState === 'transcribing'\}/);
  // Upload: raw PCM as audio/pcm to the agreed endpoint, with a transcription timeout.
  assert.match(page, /VOICE_TRANSCRIBE_PATH/);
  assert.match(page, /headers: \{ 'content-type': 'audio\/pcm' \}/);
  // The client waits longer than the daemon's 120 s so its voice_timeout (504) reaches the page
  // instead of the client aborting mid-transcription (SHELLY's review, CODY's numbers).
  assert.equal(VOICE_TRANSCRIBE_TIMEOUT_MS, 125_000);
  assert.ok(VOICE_TRANSCRIBE_TIMEOUT_MS > 120_000, 'client timeout above the server one');
  assert.match(page, /body: bytes\s*\}, VOICE_TRANSCRIBE_TIMEOUT_MS\)/);
  assert.doesNotMatch(page, /VOICE_TRANSCRIBE_PATH[\s\S]{0,200}?\}, 60_000\)/, 'the 60 s client timeout is gone');
  assert.match(page, /voiceTakeRefusal\(bytes\.byteLength\)/);
  // States: recording with timer and cancel, transcribing, error, requesting.
  assert.match(page, /t\('voice\.recording', \{ time: formatVoiceTime\(voiceSeconds\) \}\)/);
  assert.match(page, /voiceState === 'transcribing'/);
  assert.match(page, /voiceState === 'error' && voiceError/);
  assert.match(page, /voiceMicFailure\(error\)/);
  assert.match(page, /voiceErrorState\(error\)/);
  // Escape cancels wherever the focus is, in the capture phase, before the page's Esc shortcuts.
  assert.match(page, /window\.addEventListener\('keydown', onKey, true\)/);
  assert.match(page, /event\.stopPropagation\(\);\s*stopVoice\(true\);/);
  // The status is polled while the view is open: model installed later => button appears.
  assert.match(page, /setInterval\(\(\) => \{ if \(document\.visibilityState === 'visible'\) void refreshVoiceStatus\(\); \}, 30_000\)/);
  assert.match(page, /document\.addEventListener\('visibilitychange', onVisible\)/);
  // The transcript lands in the draft at the caret and nothing calls submit from the voice path.
  const insert = page.slice(page.indexOf('function insertVoiceTranscript'), page.indexOf('onDestroy(() => {\n    stopVoiceTicker();'));
  assert.ok(insert.length > 0);
  assert.match(insert, /insertTranscript\(prompt, text, element\?\.selectionStart \?\? null, element\?\.selectionEnd \?\? null\)/);
  assert.match(insert, /prompt = next\.text;/);
  assert.match(insert, /promptEl\.setSelectionRange\(next\.caret, next\.caret\)/);
  assert.doesNotMatch(insert, /submit\(/, 'inserting the transcript never sends the prompt');
});

test('every voice key exists in both catalogues and the Spanish is neutral', () => {
  const keys = [
    'voice.action',
    'voice.stop',
    'voice.cancel',
    'voice.requesting',
    'voice.recording',
    'voice.transcribing',
    'voice.error.denied',
    'voice.error.no_device',
    'voice.error.busy',
    'voice.error.mic_failed',
    'voice.error.too_short',
    'voice.error.too_long',
    'voice.error.not_installed',
    'voice.error.empty_audio',
    'voice.error.invalid_audio',
    'voice.error.empty_transcript',
    'voice.error.transcription_failed',
    'voice.error.timeout',
    'voice.error.unauthorized',
    'voice.error.failed'
  ];
  for (const lang of ['en', 'es'] as const) {
    setLang(lang);
    for (const key of keys) {
      const value = t(key);
      assert.notEqual(value, key, `${key} is missing from ${lang}`);
      assert.ok(value.trim().length > 0, `${key} is empty in ${lang}`);
    }
  }
  setLang('en');
  for (const key of keys) {
    const occurrences = i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g'))?.length ?? 0;
    assert.equal(occurrences, 2, `${key} is in en and es (found ${occurrences})`);
  }
  setLang('es');
  for (const key of keys) {
    assert.doesNotMatch(t(key), /\b(Activá|Seleccioná|Elegí|Guardá|Marcá|Probá|Volvé|Pegá|Añadí|Escribí|Revisá|Creá|Salí|Dejá|Dictá|Pará|Cancelá|Mantené)\b/, `${key} uses voseo`);
  }
  setLang('en');
});

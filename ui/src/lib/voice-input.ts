/**
 * Voice input in the session composer: the pure half.
 *
 * Flow agreed with SHELLY/CODY (option A, approved by Ricardo): the browser records from the
 * microphone with WebAudio (no MediaRecorder), resamples to **16 kHz mono Int16LE PCM** and
 * uploads the raw bytes to the daemon, which transcribes with the local Parakeet model. The
 * transcript is inserted into the composer draft at the caret — it is **never sent** on its own.
 *
 * The mic button only exists while `/api/voice/status` says `installed: true`; when the model
 * is not installed the button is not painted at all (not disabled, no tooltip).
 *
 * Everything here is pure and called in tests; the browser capture lives in `voice-capture.ts`
 * and the wiring in the session page.
 */
import { ApiError } from './workspace-connection.ts';

export const VOICE_STATUS_PATH = '/api/voice/status';
export const VOICE_TRANSCRIBE_PATH = '/api/voice/transcribe';
export const VOICE_SAMPLE_RATE = 16000;
/** Do not upload a take shorter than this: silence is not a recording. */
export const VOICE_MIN_SECONDS = 0.1;
/**
 * The client waits longer than the daemon's own transcription timeout (120 s in
 * `server/src/voice.rs`): a long take spends seconds loading the ~670 MB model, and aborting
 * before the daemon decides would show an error while the daemon finishes fine. With the
 * client above the server, the daemon's `voice_timeout` (504) reaches the page instead.
 */
export const VOICE_TRANSCRIBE_TIMEOUT_MS = 125_000;
/** One take never exceeds this; the daemon enforces the same cap on its side. */
export const VOICE_MAX_SECONDS = 60;
export const VOICE_MAX_BYTES = VOICE_SAMPLE_RATE * 2 * VOICE_MAX_SECONDS;
export const VOICE_MIN_BYTES = Math.ceil(VOICE_SAMPLE_RATE * VOICE_MIN_SECONDS) * 2;

export type VoiceState = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'error';

/** `/api/voice/status` says whether the transcription model is installed on the computer. */
export function voiceInstalled(answer: unknown): boolean {
  if (!answer || typeof answer !== 'object') return false;
  return (answer as { installed?: unknown }).installed === true;
}

/** The 200 answer of a transcription: `{text}`. Anything else is an empty transcript. */
export function voiceTranscriptFrom(answer: unknown): string {
  if (!answer || typeof answer !== 'object') return '';
  const text = (answer as { text?: unknown }).text;
  return typeof text === 'string' ? text.trim() : '';
}

/**
 * Linear resampling to the rate the daemon expects. Speech does not need a windowed sinc: the
 * browser's `AudioContext` usually runs at 44.1/48 kHz and 16 kHz for the recogniser is plenty.
 */
export function resampleLinear(input: Float32Array, inputRate: number, outputRate: number = VOICE_SAMPLE_RATE): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0 || inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const length = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const left = Math.floor(position);
    const fraction = position - left;
    const a = input[left] ?? 0;
    const b = input[left + 1] ?? a;
    out[index] = a + (b - a) * fraction;
  }
  return out;
}

/** Seconds of audio a buffer holds at a given rate. */
export function voiceSeconds(samples: Float32Array, rate: number = VOICE_SAMPLE_RATE): number {
  if (!(rate > 0)) return 0;
  return samples.length / rate;
}

/**
 * Float samples (-1..1) to **signed 16-bit little-endian** PCM bytes: the exact wire format of
 * `POST /api/voice/transcribe` (`Content-Type: audio/pcm`).
 */
export function encodePcm16(input: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(input.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < input.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, input[index] ?? 0));
    const value = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
    view.setInt16(index * 2, value, true);
  }
  return bytes;
}

export type VoiceTakeRefusal = 'voice.error.too_short' | 'voice.error.too_long';

/** Why a take is not uploaded; null when it is fine. */
export function voiceTakeRefusal(bytes: number): VoiceTakeRefusal | null {
  if (bytes < VOICE_MIN_BYTES) return 'voice.error.too_short';
  if (bytes > VOICE_MAX_BYTES) return 'voice.error.too_long';
  return null;
}

/**
 * Insert a transcript into the draft at the caret, replacing the selection when there is one.
 * Never sends: it only returns the new text and where the caret should land. Words keep a
 * single space between them and the existing draft; punctuation after the caret does not get
 * one.
 */
export function insertTranscript(
  current: string,
  transcript: string,
  start: number | null | undefined,
  end?: number | null
): { text: string; caret: number } {
  const spoken = transcript.replace(/\s+/g, ' ').trim();
  const length = current.length;
  const rawStart = typeof start === 'number' && Number.isFinite(start) ? Math.max(0, Math.min(length, Math.trunc(start))) : length;
  const rawEnd = typeof end === 'number' && Number.isFinite(end) ? Math.max(rawStart, Math.min(length, Math.trunc(end))) : rawStart;
  if (!spoken) return { text: current, caret: rawEnd };
  const before = current.slice(0, rawStart);
  const after = current.slice(rawEnd);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^\s/.test(after) && !/^[.,;:!?)]/.test(after) ? ' ' : '';
  const inserted = lead + spoken + trail;
  return { text: before + inserted + after, caret: (before + lead + spoken).length };
}

/** `m:ss` for the recording indicator. */
export function formatVoiceTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, '0');
  return minutes + ':' + rest;
}

/** What the page draws for a failed capture or a refused transcription. */
export type VoiceFailure = { state: VoiceState; messageKey: string; detail: string };

/**
 * A microphone failure, mapped to one short sentence key. The browser's own `error.name` is
 * the only classification available before the daemon is involved.
 */
export function voiceMicFailure(error: unknown): VoiceFailure {
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return { state: 'error', messageKey: 'voice.error.denied', detail: '' };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return { state: 'error', messageKey: 'voice.error.no_device', detail: '' };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return { state: 'error', messageKey: 'voice.error.busy', detail: '' };
  }
  return { state: 'error', messageKey: 'voice.error.mic_failed', detail: error instanceof Error ? error.message : String(error ?? '') };
}

const VOICE_OUTCOME_KEYS: Record<string, string> = {
  voice_not_installed: 'voice.error.not_installed',
  voice_audio_empty: 'voice.error.empty_audio',
  voice_invalid_audio: 'voice.error.invalid_audio',
  voice_too_long: 'voice.error.too_long',
  voice_transcription_failed: 'voice.error.transcription_failed',
  voice_timeout: 'voice.error.timeout',
  voice_busy: 'voice.error.busy',
  unauthorized: 'voice.error.unauthorized'
};

/** Map the daemon's refusal (`{outcome, message}`) to a short key and its sentence verbatim. */
export function voiceErrorState(error: unknown): VoiceFailure {
  if (error instanceof ApiError) {
    const body = (error.body ?? {}) as { outcome?: unknown; message?: unknown };
    const outcome = typeof body.outcome === 'string' ? body.outcome : '';
    const messageKey = VOICE_OUTCOME_KEYS[outcome] ?? 'voice.error.failed';
    const detail = typeof body.message === 'string' && body.message ? body.message : (error.message ?? '');
    return { state: 'error', messageKey, detail };
  }
  return { state: 'error', messageKey: 'voice.error.failed', detail: error instanceof Error ? error.message : String(error ?? '') };
}

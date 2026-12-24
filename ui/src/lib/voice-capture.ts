/**
 * Microphone capture for the composer's voice input — the browser half.
 *
 * WebAudio only, no `MediaRecorder`: the daemon wants **16 kHz mono Int16LE PCM** with no
 * container, so the AudioContext's samples are collected untransformed and resampled/encoded
 * on stop (`voice-input.ts` owns that pure part, and its tests).
 */
import { VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE, encodePcm16, resampleLinear } from './voice-input.ts';

export type VoiceCapture = {
  /** Stop and return the PCM bytes, resampled to 16 kHz mono Int16LE. */
  stop(): Uint8Array<ArrayBuffer>;
  /** Stop and release everything without returning audio. */
  cancel(): void;
};

/**
 * Start capturing from the microphone. Resolves once the graph is running; rejects with the
 * browser's `getUserMedia` error (the page maps `error.name` to a short sentence).
 */
export async function startVoiceCapture(): Promise<VoiceCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
  });
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const context = new Context();
  const inputRate = context.sampleRate;
  const source = context.createMediaStreamSource(stream);
  const chunks: Float32Array[] = [];
  let frames = 0;
  const maxFrames = Math.floor(inputRate * VOICE_MAX_SECONDS);
  // ScriptProcessor is deprecated but works on every browser the console targets without an
  // AudioWorklet module file to serve; the graph is a straight microphone pass-through.
  const processor = context.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const room = maxFrames - frames;
    if (room <= 0) return;
    const copy = new Float32Array(Math.min(input.length, room));
    copy.set(input.subarray(0, copy.length));
    chunks.push(copy);
    frames += copy.length;
  };
  source.connect(processor);
  processor.connect(context.destination);
  if (context.state === 'suspended') await context.resume().catch(() => {});

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try { processor.disconnect(); } catch { /* already gone */ }
    try { source.disconnect(); } catch { /* already gone */ }
    stream.getTracks().forEach((track) => track.stop());
    void context.close().catch(() => {});
  };

  return {
    stop() {
      const all = new Float32Array(frames);
      let offset = 0;
      for (const chunk of chunks) {
        all.set(chunk, offset);
        offset += chunk.length;
      }
      release();
      return encodePcm16(resampleLinear(all, inputRate, VOICE_SAMPLE_RATE));
    },
    cancel() {
      release();
    }
  };
}

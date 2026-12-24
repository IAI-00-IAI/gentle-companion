---
type: Subsystem
title: Local voice input
description: Companion's Parakeet dictation endpoints, the persistent Node helper, model/runtime discovery and the configurable idle shutdown.
tags: [subsystem, voice, transcription, parakeet, sherpa-onnx]
status: current
generated: { by: agent:CODY, at: 2026-12-24 }
sources:
  - id: voice-rs
    resource: server/src/voice.rs
    title: Voice endpoints, discovery, persistent VoiceRuntime and idle eviction
  - id: voice-helper
    resource: server/src/voice_transcribe.cjs
    title: Persistent Node helper protocol and sherpa-onnx recognizer
  - id: voice-tests
    resource: server/src/tests.rs
    title: Voice contract, reuse, recycle, timeout, idle shutdown and helper tests
---

# Local voice input

Companion transcribes local dictation with the Parakeet model installed by gentle-shell.
No new port is opened: the endpoints live on the existing local and device surfaces.

## Endpoints

- `GET /api/voice/status` (local and device auth) → `200 {installed, model, runtime}`.
  `installed` requires the Parakeet model files and `sherpa-onnx-node` under a voice root.
  Voice roots: `voiceHome` setting when non-empty (absolute path override), otherwise
  `GENTLE_SHELL_PREFIX/config/gentle-ai/voice`, `GENTLE_SHELL_CONFIG_HOME/voice`,
  `GENTLE_PI_CONFIG_HOME/voice`, `~/.gentle-shell/gentle-ai/voice`, `~/.pi/gentle-ai/voice`.
  Model discovery matches `models/parakeet-*` with the four model files and picks the newest
  by mtime (survives gentle-shell revision bumps); runtime discovery picks the newest
  `runtime/sherpa-onnx-*` with `node_modules/sherpa-onnx-node` by mtime.
- `POST /api/voice/transcribe` (local and device auth) accepts raw PCM s16le, 16 kHz, mono
  (0.1–60 s, 3200–1 920 000 bytes) and returns `200 {text}`. No WAV header. Errors:
  `409 voice_not_installed`, `400 voice_audio_empty`, `400 voice_invalid_audio`,
  `413 voice_too_long`, `502 voice_transcription_failed`, `504 voice_timeout`,
  `429 voice_busy` (one transcription at a time), `401 unauthorized` on device.
  The text is never sent automatically.

## Persistent helper

One Node helper per daemon is started lazily on the first transcription. It loads
`sherpa-onnx-node` and the Parakeet model once and serves requests over stdin/stdout:
binary request frames `(u32 id, u32 pcm length, PCM)` and JSON-line replies
`{id, ok, text|code}`. Audio never touches disk; the embedded helper script is written to
the daemon temp root only while the helper is alive and removed on shutdown/drop.

- If the helper dies before/during a request it is restarted transparently (one retry).
- Timeout or broken protocol recycles it and returns `voice_timeout` /
  `voice_transcription_failed`; a changed model/runtime also restarts it.
- The helper watches its parent pid and exits if the daemon dies abruptly, so no orphan
  remains; the daemon also shuts it down cleanly after its servers stop.

## Idle shutdown

`voiceHelperIdleSeconds` (`GET/PUT /api/settings`, default `0`, range `0..=86400`, `0`
disables it) closes the helper after that many seconds without a transcription. The next
transcription relaunches it and reloads the model (slower first call); timeout/crash/model
recycling is unchanged. Enabling the setting while a helper is alive schedules the
shutdown immediately; setting it to `0` cancels pending idle shutdowns.

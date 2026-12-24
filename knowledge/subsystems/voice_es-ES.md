---
type: Subsystem
title: Entrada por voz local
description: Endpoints de dictado con Parakeet en Companion, el helper Node persistente, el descubrimiento de modelo/runtime y el cierre por inactividad configurable.
tags: [subsystem, voice, transcription, parakeet, sherpa-onnx]
status: current
generated: { by: agent:CODY, at: 2026-12-24 }
sources:
  - id: voice-rs
    resource: server/src/voice.rs
    title: Endpoints de voz, descubrimiento, VoiceRuntime persistente y cierre por inactividad
  - id: voice-helper
    resource: server/src/voice_transcribe.cjs
    title: Protocolo del helper Node persistente y reconocedor sherpa-onnx
  - id: voice-tests
    resource: server/src/tests.rs
    title: Contrato de voz, reutilización, reciclado, timeout, cierre por inactividad y helper
---

# Entrada por voz local

Companion transcribe dictado local con el modelo Parakeet que instala gentle-shell. No se
abre ningún puerto nuevo: los endpoints viven en las superficies local y de dispositivo ya
existentes.

## Endpoints

- `GET /api/voice/status` (auth local y de dispositivo) → `200 {installed, model, runtime}`.
  `installed` exige los ficheros del modelo Parakeet y `sherpa-onnx-node` bajo una raíz de
  voz. Raíces: ajuste `voiceHome` si no está vacío (ruta absoluta como override); si no,
  `GENTLE_SHELL_PREFIX/config/gentle-ai/voice`, `GENTLE_SHELL_CONFIG_HOME/voice`,
  `GENTLE_PI_CONFIG_HOME/voice`, `~/.gentle-shell/gentle-ai/voice`,
  `~/.pi/gentle-ai/voice`. El modelo se busca en `models/parakeet-*` con los cuatro ficheros
  y se elige el más reciente por mtime (sobrevive a cambios de revisión de gentle-shell);
  el runtime se elige entre `runtime/sherpa-onnx-*` con `node_modules/sherpa-onnx-node` por
  mtime.
- `POST /api/voice/transcribe` (auth local y de dispositivo) acepta PCM crudo s16le,
  16 kHz, mono (0,1–60 s, 3200–1 920 000 bytes) y devuelve `200 {text}`. Sin cabecera WAV.
  Errores: `409 voice_not_installed`, `400 voice_audio_empty`, `400 voice_invalid_audio`,
  `413 voice_too_long`, `502 voice_transcription_failed`, `504 voice_timeout`,
  `429 voice_busy` (una transcripción a la vez), `401 unauthorized` en dispositivo.
  El texto nunca se envía automáticamente.

## Helper persistente

Un helper Node por daemon arranca de forma perezosa en la primera transcripción. Carga
`sherpa-onnx-node` y el modelo Parakeet una vez y sirve peticiones por stdin/stdout:
tramas binarias `(u32 id, u32 longitud PCM, PCM)` y respuestas JSON-line
`{id, ok, text|code}`. El audio nunca toca disco; el script embebido del helper se escribe
en el temp root del daemon sólo mientras el helper vive y se borra al parar/liberar.

- Si el helper muere antes o durante una petición se relanza de forma transparente (un
  reintento).
- Timeout o protocolo roto lo reciclan y devuelven `voice_timeout` /
  `voice_transcription_failed`; un cambio de modelo/runtime también lo reinicia.
- El helper vigila el pid de su padre y sale si el daemon muere de golpe, sin huérfanos; el
  daemon también lo para limpiamente tras detener sus servidores.

## Cierre por inactividad

`voiceHelperIdleSeconds` (`GET/PUT /api/settings`, defecto `0`, rango `0..=86400`, `0` lo
desactiva) cierra el helper tras esos segundos sin transcripciones. La siguiente
transcripción lo relanza y recarga el modelo (primera llamada más lenta); el reciclado por
timeout/fallo/cambio de modelo no cambia. Activar el ajuste con un helper vivo programa el
cierre de inmediato; ponerlo a `0` cancela los cierres pendientes.

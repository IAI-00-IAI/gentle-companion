"use strict";
// Persistent transcription helper for Gentle Companion.
// Loads the Parakeet model and sherpa-onnx runtime once, then serves requests on
// stdin/stdout until the daemon closes stdin or kills it.
//
// Request frame (little-endian): u32 id, u32 pcmLength, pcmLength bytes of raw PCM
// (s16le, 16 kHz, mono). Response: one JSON line { id, ok: true, text } or
// { id, ok: false, code }. Errors carry a closed code only, never a path or native
// error text. Audio is never written to disk.

const path = require("node:path");

const TARGET_RATE = 16000;
const MIN_SAMPLES = 1600; // 0.1 s
const MAX_SAMPLES = 60 * TARGET_RATE;
const MAX_BYTES = MAX_SAMPLES * 2;
const MAX_TEXT = 16 * 1024;
const HEADER_BYTES = 8;

class HelperError extends Error {
	constructor(code) {
		super(code);
		this.code = code;
	}
}

const parseArgs = (argv) => {
	let modelDir;
	let runtimeRoot;
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === "--model-dir") modelDir = argv[++i];
		else if (argv[i] === "--runtime-root") runtimeRoot = argv[++i];
		else return undefined;
	}
	if (typeof modelDir !== "string" || typeof runtimeRoot !== "string") return undefined;
	return { modelDir, runtimeRoot };
};

const args = parseArgs(process.argv.slice(2));
if (!args) {
	process.stdout.write(JSON.stringify({ ok: false, code: "invalid-args" }) + "\n");
	process.exit(0);
}

// If the daemon dies without closing stdin (crash/SIGKILL), exit instead of
// lingering as an orphan.
const parentPid = process.ppid;
if (Number.isInteger(parentPid) && parentPid > 1) {
	setInterval(() => {
		try {
			process.kill(parentPid, 0);
		} catch {
			process.exit(0);
		}
	}, 1000).unref();
}

let recognizer = null;

const loadRecognizer = () => {
	if (recognizer) return recognizer;
	let asr;
	try {
		asr = require(path.join(args.runtimeRoot, "node_modules", "sherpa-onnx-node"));
	} catch {
		throw new HelperError("runtime-load");
	}
	const fromModel = (name) => path.join(args.modelDir, name);
	try {
		recognizer = new asr.OfflineRecognizer({
			featConfig: { sampleRate: TARGET_RATE, featureDim: 80 },
			modelConfig: {
				transducer: {
					encoder: fromModel("encoder.int8.onnx"),
					decoder: fromModel("decoder.int8.onnx"),
					joiner: fromModel("joiner.int8.onnx"),
				},
				tokens: fromModel("tokens.txt"),
				numThreads: 1,
				provider: "cpu",
				modelType: "nemo_transducer",
			},
		});
	} catch {
		recognizer = null;
		throw new HelperError("model-load");
	}
	return recognizer;
};

const decodePcm = (pcm) => {
	if (pcm.length % 2 !== 0) throw new HelperError("invalid-audio");
	const count = pcm.length / 2;
	if (count < MIN_SAMPLES) throw new HelperError("empty-audio");
	if (count > MAX_SAMPLES) throw new HelperError("too-long");
	const engine = loadRecognizer();
	const samples = new Float32Array(count);
	for (let i = 0; i < count; i += 1) samples[i] = pcm.readInt16LE(i * 2) / 32768;
	let text;
	try {
		const stream = engine.createStream();
		stream.acceptWaveform({ sampleRate: TARGET_RATE, samples });
		engine.decode(stream);
		text = engine.getResult(stream)?.text;
	} catch {
		throw new HelperError("decode");
	}
	if (typeof text !== "string") throw new HelperError("decode");
	return text.trim().slice(0, MAX_TEXT);
};

const respond = (id, payload) => {
	process.stdout.write(JSON.stringify({ id, ...payload }) + "\n");
};

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
	buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
	while (buffer.length >= HEADER_BYTES) {
		const id = buffer.readUInt32LE(0);
		const length = buffer.readUInt32LE(4);
		if (length > MAX_BYTES) {
			respond(id, { ok: false, code: "too-long" });
			process.exit(0);
		}
		if (buffer.length < HEADER_BYTES + length) break;
		const pcm = buffer.subarray(HEADER_BYTES, HEADER_BYTES + length);
		buffer = buffer.subarray(HEADER_BYTES + length);
		try {
			respond(id, { ok: true, text: decodePcm(pcm) });
		} catch (error) {
			const code = error instanceof HelperError ? error.code : "internal";
			respond(id, { ok: false, code });
		}
	}
});
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();

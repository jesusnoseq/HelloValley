import { TextToSpeech } from "@mediapipe/tasks-audio";
// The ES-module build of the Wasm loader: it sets `globalThis.ModuleFactory` when imported, which
// is how MediaPipe loads it in a module worker. Both files are self-hosted (CSP `script-src 'self'`).
import wasmLoaderPath from "@mediapipe/tasks-audio/audio_wasm_module_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-audio/audio_wasm_module_internal.wasm?url";
import { openModelReader } from "./modelStore";
import type { FromWorker, ToWorker } from "./protocol";

/**
 * On-device NPC voices: Kokoro-82M through the MediaPipe Text-to-Speech task, off the main thread
 * so synthesis never stalls the diorama. The engine starts on the first `init` with the model
 * from Cache Storage and synthesizes one line at a time.
 */

/** The parts of `DedicatedWorkerGlobalScope` used here (the client's lib is DOM, not WebWorker). */
interface WorkerScope {
  caches: CacheStorage;
  postMessage(message: FromWorker, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;
let engine: TextToSpeech | null = null;
let voices = new Set<string>();
/** Lines run one after another: the engine is single-threaded. */
let queue: Promise<unknown> = Promise.resolve();

const post = (message: FromWorker, transfer: Transferable[] = []) => scope.postMessage(message, transfer);

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

async function init(message: Extract<ToWorker, { type: "init" }>) {
  const reader = await openModelReader(scope.caches, message.model);
  if (!reader) {
    post({ type: "initFailed", message: "model not in cache", badModel: false });
    return;
  }
  const delegate = (await hasWebGpu()) ? "GPU" : "CPU";
  try {
    engine = await TextToSpeech.createFromOptions(
      { wasmLoaderPath, wasmBinaryPath },
      { baseOptions: { modelAssetBuffer: reader, delegate }, defaultVoiceId: message.defaultVoiceId },
    );
  } catch (error) {
    post({ type: "initFailed", message: String(error), badModel: true });
    return;
  }
  voices = new Set((await engine.listVoices().catch(() => [])).map((v) => v.voiceId));
  post({ type: "ready", delegate, voices: [...voices] });
}

async function synthesize(message: Extract<ToWorker, { type: "synthesize" }>) {
  if (!engine) {
    post({ type: "error", id: message.id, message: "engine not started" });
    return;
  }
  try {
    // A voice the bundle lacks would throw: fall back to the engine's default voice.
    const options = voices.size === 0 || voices.has(message.voiceId) ? { voiceId: message.voiceId } : undefined;
    const result = await engine.synthesize(message.text, options);
    const samples = new Float32Array(result.samples);
    post({ type: "audio", id: message.id, samples, sampleRateHz: result.sampleRateHz }, [samples.buffer]);
  } catch (error) {
    post({ type: "error", id: message.id, message: String(error) });
  }
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  queue = queue.then(() => (message.type === "init" ? init(message) : synthesize(message))).catch(() => {});
};

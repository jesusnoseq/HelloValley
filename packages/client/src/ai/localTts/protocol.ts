import type { ModelFile } from "./modelStore";

/** Messages between `localTts/index.ts` (main thread) and `localTts/worker.ts`. */

export type ToWorker =
  | { type: "init"; model: ModelFile; defaultVoiceId: string }
  | { type: "synthesize"; id: number; text: string; voiceId: string };

export type FromWorker =
  | { type: "ready"; delegate: "GPU" | "CPU"; voices: string[] }
  /** The engine could not start; `badModel` when the stored file is the likely cause. */
  | { type: "initFailed"; message: string; badModel: boolean }
  | { type: "audio"; id: number; samples: Float32Array; sampleRateHz: number }
  | { type: "error"; id: number; message: string };

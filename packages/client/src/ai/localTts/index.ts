import { LOCAL_TTS_MODEL, localTtsModelUrl, type LocalTtsRequest } from "@hellovalley/shared";
import {
  deleteModel,
  deleteStaleModels,
  downloadModel,
  type DownloadProgress,
  isModelCached,
  type ModelFile,
  type ModelStoreDeps,
} from "./modelStore";
import type { FromWorker, ToWorker } from "./protocol";

/**
 * On-device fallback voices (Kokoro-82M through MediaPipe/LiteRT). `start()` begins the model
 * download in the background when the game opens: it waits for the page to load and the browser
 * to be idle, fetches at low priority and never blocks the UI or onboarding. Once the file is in
 * Cache Storage it is not downloaded again. The engine itself (a Web Worker holding the model
 * in Wasm memory) starts only when a line first needs a local voice, so a player who never runs
 * out of cloud TTS never pays its memory.
 */

export type LocalTtsStatus = "idle" | "unsupported" | "downloading" | "ready" | "failed";

export interface LocalAudio {
  samples: Float32Array;
  sampleRateHz: number;
}

export interface LocalTts {
  /**
   * Starts (or joins) the background download. Safe to call more than once. The promise settles
   * when the background work ends (it never rejects); nothing needs to wait for it.
   */
  start(): Promise<void>;
  status(): LocalTtsStatus;
  progress(): DownloadProgress | null;
  /** Audio for a line, or null when the model is not ready or synthesis fails. */
  synthesize(request: LocalTtsRequest): Promise<LocalAudio | null>;
}

/** The worker's `postMessage` surface (a fake in tests). */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export interface LocalTtsDeps {
  /** Null where the browser cannot run it (no Cache Storage, Worker or WebAssembly). */
  store: ModelStoreDeps | null;
  model?: ModelFile;
  createWorker: () => WorkerLike;
  /** Runs `task` when the page is loaded and idle. */
  whenIdle?: (task: () => void) => void;
  /** Serialises downloads across tabs (Web Locks); runs `task` directly when absent. */
  withLock?: (task: () => Promise<void>) => Promise<void>;
  /** Free bytes for this origin, or null when unknown. */
  freeBytes?: () => Promise<number | null>;
  /** True when the player asked the browser to save data. */
  saveData?: () => boolean;
  initTimeoutMs?: number;
  synthTimeoutMs?: number;
  log?: (message: string) => void;
  warn?: (message: string, error: unknown) => void;
}

export const DEFAULT_MODEL: ModelFile = {
  url: localTtsModelUrl(),
  size: LOCAL_TTS_MODEL.size,
  revision: LOCAL_TTS_MODEL.revision,
  file: LOCAL_TTS_MODEL.file,
};

/** Kokoro's default voice; every line names its own (`localTtsVoice`). */
const DEFAULT_VOICE = "af_heart";

/** Headroom kept free after the model is stored (my number). */
const SPACE_MARGIN = 64 * 1024 * 1024;

export function createLocalTts(deps: LocalTtsDeps): LocalTts {
  const model = deps.model ?? DEFAULT_MODEL;
  const log = deps.log ?? ((m: string) => console.debug(m));
  const warn = deps.warn ?? ((m: string, e: unknown) => console.warn(m, e));
  const initTimeoutMs = deps.initTimeoutMs ?? 180_000;
  const synthTimeoutMs = deps.synthTimeoutMs ?? 60_000;

  let status: LocalTtsStatus = deps.store ? "idle" : "unsupported";
  let progress: DownloadProgress | null = null;
  let downloading: Promise<void> | null = null;

  let worker: WorkerLike | null = null;
  let engine: Promise<boolean> | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve: (a: LocalAudio | null) => void; timer: ReturnType<typeof setTimeout> }>();
  let onInit: ((m: Extract<FromWorker, { type: "ready" | "initFailed" }>) => void) | null = null;

  const download = async () => {
    const store = deps.store!;
    if (await isModelCached(store.caches, model)) {
      status = "ready";
      progress = { loaded: model.size, total: model.size };
      return;
    }
    if (deps.saveData?.()) {
      log("local-tts: data saver is on; the voice model is not downloaded");
      status = "idle";
      return;
    }
    await deleteStaleModels(store.caches, model);
    const free = await deps.freeBytes?.().catch(() => null);
    if (free != null && free < model.size + SPACE_MARGIN) {
      log(`local-tts: not enough storage for the voice model (${Math.round(free / 1e6)} MB free)`);
      status = "failed";
      return;
    }
    status = "downloading";
    log("local-tts: downloading the voice model in the background");
    await (deps.withLock ?? ((task) => task()))(() =>
      downloadModel(store, model, {
        onProgress: (p) => {
          progress = p;
        },
      }),
    );
    status = "ready";
    log("local-tts: voice model ready (cached)");
  };

  const start = (): Promise<void> => {
    if (!deps.store) return Promise.resolve();
    if (downloading) return downloading;
    downloading = new Promise<void>((resolve) => {
      (deps.whenIdle ?? ((task) => task()))(() => {
        download()
          .catch((error: unknown) => {
            warn("local-tts: model download failed (resumes next session)", error);
            status = "failed";
          })
          .finally(resolve);
      });
    });
    return downloading;
  };

  const stopWorker = () => {
    worker?.terminate();
    worker = null;
    engine = null;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.resolve(null);
      pending.delete(id);
    }
  };

  const startEngine = (): Promise<boolean> => {
    engine ??= new Promise<boolean>((resolve) => {
      const w = deps.createWorker();
      worker = w;
      const timer = setTimeout(() => {
        warn("local-tts: the engine did not start in time", null);
        onInit = null;
        stopWorker();
        resolve(false);
      }, initTimeoutMs);
      onInit = (m) => {
        clearTimeout(timer);
        onInit = null;
        if (m.type === "ready") {
          log(`local-tts: engine ready (${m.delegate})`);
          resolve(true);
          return;
        }
        warn(`local-tts: the engine did not start: ${m.message}`, null);
        stopWorker();
        if (m.badModel && deps.store) {
          // A file the engine cannot read is downloaded again next session.
          status = "failed";
          void deleteModel(deps.store.caches, model).catch(() => {});
        }
        resolve(false);
      };
      w.onmessage = (event) => {
        const m = event.data;
        if (m.type === "ready" || m.type === "initFailed") {
          onInit?.(m);
          return;
        }
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.type === "audio") p.resolve({ samples: m.samples, sampleRateHz: m.sampleRateHz });
        else {
          warn(`local-tts: synthesis failed: ${m.message}`, null);
          p.resolve(null);
        }
      };
      w.onerror = (event) => {
        warn("local-tts: the worker crashed", event);
        clearTimeout(timer);
        onInit = null;
        stopWorker();
        resolve(false);
      };
      w.postMessage({ type: "init", model, defaultVoiceId: DEFAULT_VOICE });
    });
    return engine;
  };

  return {
    start,
    status: () => status,
    progress: () => progress,
    async synthesize(request) {
      if (status !== "ready") return null;
      if (!(await startEngine()) || !worker) return null;
      const id = nextId++;
      const w = worker;
      return new Promise<LocalAudio | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          warn("local-tts: synthesis timed out", null);
          resolve(null);
        }, synthTimeoutMs);
        pending.set(id, { resolve, timer });
        w.postMessage({ type: "synthesize", id, text: request.text, voiceId: request.voiceId });
      });
    },
  };
}

function browserStore(): ModelStoreDeps | null {
  if (typeof window === "undefined" || !window.isSecureContext) return null;
  if (typeof caches === "undefined" || typeof Worker === "undefined" || typeof WebAssembly === "undefined") return null;
  return { caches, fetch: (input, init) => fetch(input, init) };
}

function whenIdle(task: () => void) {
  const idle = () => (typeof requestIdleCallback === "function" ? requestIdleCallback(() => task(), { timeout: 10_000 }) : setTimeout(task, 2000));
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", () => idle(), { once: true });
}

/** The game's instance: `main.tsx` starts the download, `ai/runtime.ts` uses it for TTS. */
export const localTts: LocalTts = createLocalTts({
  store: browserStore(),
  createWorker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "local-tts" }) as unknown as WorkerLike,
  whenIdle,
  withLock: navigator.locks ? async (task) => void (await navigator.locks.request("hv-local-tts-download", () => task())) : undefined,
  freeBytes: async () => {
    const estimate = await navigator.storage?.estimate?.();
    return estimate?.quota != null && estimate.usage != null ? estimate.quota - estimate.usage : null;
  },
  saveData: () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData),
});

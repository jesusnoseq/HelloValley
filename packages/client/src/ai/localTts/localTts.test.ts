import { describe, expect, it, vi } from "vitest";
import { createLocalTts, type LocalTtsDeps, type WorkerLike } from "./index";
import { downloadModel, type ModelFile } from "./modelStore";
import type { FromWorker, ToWorker } from "./protocol";
import { FakeCacheStorage, fakeServer, modelBytes } from "./testFakes";

const model: ModelFile = { url: "https://huggingface.co/x/resolve/abc/kokoro.litertlm", size: 600, revision: "abcdef0123456789", file: "kokoro.litertlm" };
const request = { voiceId: "ef_dora", text: "¡Hola!", keyMaterial: "k" };

/** A worker that answers like `worker.ts` (or fails the way it is told to). */
function fakeWorker(mode: "ok" | "badModel" | "silent" = "ok") {
  const sent: ToWorker[] = [];
  let terminated = false;
  const w: WorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => void (terminated = true),
    postMessage(message) {
      sent.push(message);
      const reply = (m: FromWorker) => queueMicrotask(() => w.onmessage?.({ data: m } as MessageEvent<FromWorker>));
      if (mode === "silent") return;
      if (message.type === "init") reply(mode === "ok" ? { type: "ready", delegate: "CPU", voices: ["ef_dora"] } : { type: "initFailed", message: "bad file", badModel: true });
      else reply({ type: "audio", id: message.id, samples: new Float32Array([0.1, -0.1]), sampleRateHz: 24_000 });
    },
  };
  return { w, sent, terminated: () => terminated };
}

async function setup(over: Partial<LocalTtsDeps> = {}, { cached = false } = {}) {
  const caches = new FakeCacheStorage();
  const server = fakeServer(modelBytes(model.size));
  const store = { caches: caches.asCacheStorage, fetch: server.fetch, chunkSize: 256, delay: async () => {} };
  if (cached) await downloadModel(store, model);
  server.ranges.length = 0;
  const worker = fakeWorker();
  const createWorker = vi.fn(() => worker.w);
  let idleTask: (() => void) | null = null;
  const tts = createLocalTts({
    store,
    model,
    createWorker,
    whenIdle: (task) => void (idleTask = task),
    log: () => {},
    warn: () => {},
    ...over,
  });
  /** Runs the idle task `start()` queued and waits for the background work to end. */
  const runIdle = async () => {
    const done = tts.start();
    idleTask?.();
    await done;
  };
  return { tts, caches, server, worker, createWorker, runIdle, idle: () => idleTask };
}

describe("local TTS: background download", () => {
  it("waits for the page to be idle, then downloads and caches the model", async () => {
    const { tts, server, runIdle, idle } = await setup();
    tts.start();
    expect(server.ranges).toEqual([]);
    expect(idle()).not.toBeNull();
    await runIdle();
    expect(tts.status()).toBe("ready");
    expect(server.ranges).toHaveLength(3);
    expect(tts.progress()).toEqual({ loaded: 600, total: 600 });
  });

  it("does not download again when the model is already cached", async () => {
    const { tts, server, runIdle } = await setup({}, { cached: true });
    tts.start();
    await runIdle();
    expect(tts.status()).toBe("ready");
    expect(server.ranges).toEqual([]);
  });

  it("starts only once", async () => {
    const whenIdle = vi.fn();
    const { tts } = await setup({ whenIdle });
    tts.start();
    tts.start();
    expect(whenIdle).toHaveBeenCalledTimes(1);
  });

  it("skips the download with data saver on, or without enough storage", async () => {
    const saver = await setup({ saveData: () => true });
    saver.tts.start();
    await saver.runIdle();
    expect(saver.server.ranges).toEqual([]);
    expect(saver.tts.status()).toBe("idle");

    const full = await setup({ freeBytes: async () => 1000 });
    full.tts.start();
    await full.runIdle();
    expect(full.server.ranges).toEqual([]);
    expect(full.tts.status()).toBe("failed");
  });

  it("runs the download inside the cross-tab lock", async () => {
    const withLock = vi.fn((task: () => Promise<void>) => task());
    const { tts, runIdle } = await setup({ withLock });
    tts.start();
    await runIdle();
    expect(withLock).toHaveBeenCalledTimes(1);
  });

  it("is unsupported without a store", async () => {
    const { tts, createWorker } = await setup({ store: null });
    tts.start();
    expect(tts.status()).toBe("unsupported");
    expect(await tts.synthesize(request)).toBeNull();
    expect(createWorker).not.toHaveBeenCalled();
  });
});

describe("local TTS: synthesis", () => {
  it("gives nothing before the model is ready, and starts no engine", async () => {
    const { tts, createWorker } = await setup();
    expect(await tts.synthesize(request)).toBeNull();
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("starts the engine on first use, once, and returns the worker's audio", async () => {
    const { tts, runIdle, createWorker, worker } = await setup({}, { cached: true });
    tts.start();
    await runIdle();
    const [a, b] = await Promise.all([tts.synthesize(request), tts.synthesize({ ...request, text: "Adiós" })]);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(a?.sampleRateHz).toBe(24_000);
    expect(b?.samples).toHaveLength(2);
    expect(worker.sent.map((m) => m.type)).toEqual(["init", "synthesize", "synthesize"]);
    expect(worker.sent[1]).toMatchObject({ text: "¡Hola!", voiceId: "ef_dora" });
  });

  it("drops a model the engine cannot load, so it downloads again next session", async () => {
    const bad = fakeWorker("badModel");
    const { tts, runIdle, caches } = await setup({ createWorker: () => bad.w }, { cached: true });
    tts.start();
    await runIdle();
    expect(await tts.synthesize(request)).toBeNull();
    expect(bad.terminated()).toBe(true);
    expect(tts.status()).toBe("failed");
    await vi.waitFor(async () => expect(await caches.keys()).toEqual([]));
  });

  it("gives up on an engine that never starts, and on a line that never comes back", async () => {
    vi.useFakeTimers();
    try {
      const silent = fakeWorker("silent");
      const { tts, caches } = await setup({ createWorker: () => silent.w, whenIdle: (t) => t(), initTimeoutMs: 1000 }, { cached: true });
      await tts.start();
      expect(tts.status()).toBe("ready");
      const result = tts.synthesize(request);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toBeNull();
      expect(silent.terminated()).toBe(true);
      // A timeout is not a bad file: the model stays cached.
      expect(await caches.keys()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

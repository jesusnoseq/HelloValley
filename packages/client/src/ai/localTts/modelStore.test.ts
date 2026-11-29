import { describe, expect, it } from "vitest";
import {
  deleteModel,
  deleteStaleModels,
  downloadModel,
  type DownloadProgress,
  isModelCached,
  type ModelFile,
  modelCacheName,
  ModelDownloadError,
  openModelReader,
} from "./modelStore";
import { FakeCacheStorage, fakeServer, modelBytes, readAll } from "./testFakes";

const SIZE = 1000;
const CHUNK = 256; // 4 chunks, the last one short
const model: ModelFile = { url: "https://huggingface.co/x/resolve/abc/kokoro.litertlm", size: SIZE, revision: "abcdef0123456789", file: "kokoro.litertlm" };
const noDelay = async () => {};

function setup() {
  const caches = new FakeCacheStorage();
  const bytes = modelBytes(SIZE);
  const server = fakeServer(bytes);
  const deps = { caches: caches.asCacheStorage, fetch: server.fetch, chunkSize: CHUNK, delay: noDelay };
  return { caches, bytes, server, deps };
}

describe("local TTS model store", () => {
  it("downloads the file in Range chunks and reads it back byte for byte", async () => {
    const { caches, bytes, server, deps } = setup();
    const progress: DownloadProgress[] = [];
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(false);
    await downloadModel(deps, model, { onProgress: (p) => progress.push(p) });
    expect(server.ranges).toEqual(["bytes=0-255", "bytes=256-511", "bytes=512-767", "bytes=768-999"]);
    expect(progress.at(-1)).toEqual({ loaded: SIZE, total: SIZE });
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(true);
    const reader = await openModelReader(caches.asCacheStorage, model);
    expect(await readAll(reader!)).toEqual(bytes);
  });

  it("does not download a cached model again", async () => {
    const { server, deps } = setup();
    await downloadModel(deps, model);
    server.ranges.length = 0;
    await downloadModel(deps, model);
    expect(server.ranges).toEqual([]);
  });

  it("resumes at the first missing chunk after an interrupted session", async () => {
    const { caches, bytes, server, deps } = setup();
    server.failNext(100);
    await expect(downloadModel({ ...deps, retries: 1 }, model)).rejects.toBeInstanceOf(ModelDownloadError);
    // First session: two chunks stored, then the connection drops for good.
    server.failNext(0);
    const cache = await caches.open(modelCacheName(model));
    await cache.put(`${model.url}?hv-part=0`, new Response(bytes.slice(0, 256)));
    await cache.put(`${model.url}?hv-part=1`, new Response(bytes.slice(256, 512)));
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(false);
    expect(await openModelReader(caches.asCacheStorage, model)).toBeNull();
    server.ranges.length = 0;
    await downloadModel(deps, model);
    expect(server.ranges).toEqual(["bytes=512-767", "bytes=768-999"]);
    expect(await readAll((await openModelReader(caches.asCacheStorage, model))!)).toEqual(bytes);
  });

  it("retries a chunk after a network error", async () => {
    const { server, deps } = setup();
    server.failNext(2);
    await downloadModel(deps, model);
    expect(server.ranges.slice(0, 3)).toEqual(["bytes=0-255", "bytes=0-255", "bytes=0-255"]);
  });

  it("stops when the server ignores Range (it would send the whole file per chunk)", async () => {
    const { caches, server, deps } = setup();
    server.answerWith(200);
    await expect(downloadModel(deps, model)).rejects.toThrow(/HTTP 200/);
    expect(server.ranges).toHaveLength(1);
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(false);
  });

  it("rejects a chunk of the wrong length", async () => {
    const { caches, deps } = setup();
    const short = { ...deps, fetch: (async () => new Response(new Uint8Array(10), { status: 206 })) as typeof fetch };
    await expect(downloadModel(short, model)).rejects.toThrow(/10 bytes, expected 256/);
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(false);
  });

  it("deletes other revisions and can drop the current one", async () => {
    const { caches, deps } = setup();
    await caches.open("hv-local-tts-000000000000-kokoro.litertlm");
    await caches.open("hv-tts-somebody");
    await downloadModel(deps, model);
    await deleteStaleModels(caches.asCacheStorage, model);
    expect(await caches.keys()).toEqual(["hv-tts-somebody", modelCacheName(model)]);
    await deleteModel(caches.asCacheStorage, model);
    expect(await isModelCached(caches.asCacheStorage, model)).toBe(false);
  });

  it("errors the stream when a chunk was evicted mid-read", async () => {
    const { caches, deps } = setup();
    await downloadModel(deps, model);
    const store = caches.stores.get(modelCacheName(model))!;
    store.entries.delete(`${model.url}?hv-part=2`);
    await expect(readAll((await openModelReader(caches.asCacheStorage, model))!)).rejects.toThrow(/chunk 2 is missing/);
  });
});

/**
 * The on-device TTS model file in Cache Storage (shared `ai/localTts.ts`: `LOCAL_TTS_MODEL`).
 * The ~295 MB file is fetched in Range chunks, each stored as its own cache entry, so a closed
 * tab or a dropped connection resumes at the next missing chunk instead of starting over. A
 * marker entry is written once every chunk is in; only then is the model ready. The worker reads
 * it back as one stream (`openModelReader`), so the whole file is never held in one JS buffer.
 *
 * Works on the main thread and in workers (Cache Storage exists in both).
 */

export interface ModelFile {
  url: string;
  size: number;
  /** Names the cache, so a new revision gets a fresh one and old ones are deleted. */
  revision: string;
  file: string;
}

export interface ModelStoreDeps {
  caches: CacheStorage;
  fetch: typeof fetch;
  /** Chunk size in bytes (16 MiB by default). */
  chunkSize?: number;
  /** Tries per chunk before the download gives up for this session. */
  retries?: number;
  /** Waits before a retry (injected so tests do not sleep). */
  delay?: (ms: number) => Promise<void>;
}

export const MODEL_CHUNK_SIZE = 16 * 1024 * 1024;
const CACHE_PREFIX = "hv-local-tts-";

export const modelCacheName = (model: ModelFile) => `${CACHE_PREFIX}${model.revision.slice(0, 12)}-${model.file}`;
const partKey = (model: ModelFile, index: number) => `${model.url}?hv-part=${index}`;
const completeKey = (model: ModelFile) => `${model.url}?hv-complete`;
const chunkCount = (model: ModelFile, chunkSize: number) => Math.ceil(model.size / chunkSize);

/** The chunk size a complete download was stored with (kept in the marker, so reads match). */
async function storedChunkSize(cache: Cache, model: ModelFile): Promise<number | null> {
  const marker = await cache.match(completeKey(model));
  if (!marker) return null;
  const size = Number(await marker.text());
  return Number.isInteger(size) && size > 0 ? size : null;
}

export async function isModelCached(caches: CacheStorage, model: ModelFile): Promise<boolean> {
  if (!(await caches.has(modelCacheName(model)))) return false;
  return (await storedChunkSize(await caches.open(modelCacheName(model)), model)) !== null;
}

/** Deletes the caches of other model revisions (an update leaves no 300 MB orphan behind). */
export async function deleteStaleModels(caches: CacheStorage, model: ModelFile): Promise<void> {
  const keep = modelCacheName(model);
  for (const name of await caches.keys()) {
    if (name.startsWith(CACHE_PREFIX) && name !== keep) await caches.delete(name);
  }
}

/** Drops the stored model (a file the engine cannot load is downloaded again next session). */
export async function deleteModel(caches: CacheStorage, model: ModelFile): Promise<void> {
  await caches.delete(modelCacheName(model));
}

export interface DownloadProgress {
  loaded: number;
  total: number;
}

export class ModelDownloadError extends Error {}

/**
 * Downloads every missing chunk, then writes the marker. Resolves when the model is ready.
 * Throws `ModelDownloadError` when a chunk keeps failing or the server answers with the wrong
 * bytes; the chunks already stored are kept for the next attempt.
 */
export async function downloadModel(
  deps: ModelStoreDeps,
  model: ModelFile,
  options: { signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void } = {},
): Promise<void> {
  const chunkSize = deps.chunkSize ?? MODEL_CHUNK_SIZE;
  const retries = deps.retries ?? 4;
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = await deps.caches.open(modelCacheName(model));
  if ((await storedChunkSize(cache, model)) !== null) return;

  const count = chunkCount(model, chunkSize);
  let loaded = 0;
  const missing: number[] = [];
  // `cache.put` commits an entry only once its whole body is written, so a stored chunk is whole.
  for (let i = 0; i < count; i++) {
    if (await cache.match(partKey(model, i))) loaded += chunkBytes(model, chunkSize, i);
    else missing.push(i);
  }
  options.onProgress?.({ loaded, total: model.size });

  for (const index of missing) {
    const bytes = await fetchChunk(deps, model, chunkSize, index, retries, delay, options.signal);
    await cache.put(partKey(model, index), new Response(bytes, { headers: { "content-type": "application/octet-stream" } }));
    loaded += bytes.size;
    options.onProgress?.({ loaded, total: model.size });
  }
  await cache.put(completeKey(model), new Response(String(chunkSize), { headers: { "content-type": "text/plain" } }));
}

function chunkBytes(model: ModelFile, chunkSize: number, index: number): number {
  return Math.min(chunkSize, model.size - index * chunkSize);
}

async function fetchChunk(
  deps: ModelStoreDeps,
  model: ModelFile,
  chunkSize: number,
  index: number,
  retries: number,
  delay: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<Blob> {
  const start = index * chunkSize;
  const expected = chunkBytes(model, chunkSize, index);
  let lastError: unknown = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    if (attempt > 0) await delay(Math.min(30_000, 1000 * 2 ** attempt));
    signal?.throwIfAborted();
    try {
      // A single `bytes=a-b` range is a CORS-safelisted header: no preflight.
      const response = await deps.fetch(model.url, {
        headers: { Range: `bytes=${start}-${start + expected - 1}` },
        signal,
        // Chrome: do not compete with the game's own assets.
        priority: "low",
      } as RequestInit);
      if (response.status !== 206) {
        await response.body?.cancel();
        // A server that ignores Range would send the whole file for every chunk: stop.
        throw new ModelDownloadError(`model chunk ${index}: HTTP ${response.status}`);
      }
      const blob = await response.blob();
      if (blob.size !== expected) throw new ModelDownloadError(`model chunk ${index}: ${blob.size} bytes, expected ${expected}`);
      return blob;
    } catch (error) {
      if (signal?.aborted) throw error;
      // A wrong answer will not fix itself on retry; a network error might.
      if (error instanceof ModelDownloadError && !/HTTP 5\d\d|HTTP 429/.test(error.message)) throw error;
      lastError = error;
    }
  }
  throw new ModelDownloadError(`model chunk ${index} failed after ${retries} tries: ${String(lastError)}`);
}

/**
 * The stored model as one byte stream, chunk by chunk, or null when it is not complete. A chunk
 * missing mid-read (evicted) errors the stream.
 */
export async function openModelReader(caches: CacheStorage, model: ModelFile): Promise<ReadableStreamDefaultReader<Uint8Array> | null> {
  if (!(await caches.has(modelCacheName(model)))) return null;
  const cache = await caches.open(modelCacheName(model));
  const chunkSize = await storedChunkSize(cache, model);
  if (chunkSize === null) return null;
  const count = chunkCount(model, chunkSize);
  let index = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index >= count) {
        controller.close();
        return;
      }
      const part = await cache.match(partKey(model, index));
      if (!part) {
        controller.error(new Error(`model chunk ${index} is missing`));
        return;
      }
      controller.enqueue(new Uint8Array(await part.arrayBuffer()));
      index++;
    },
  }).getReader();
}

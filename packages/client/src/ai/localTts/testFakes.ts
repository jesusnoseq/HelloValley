/** In-memory Cache Storage and a Range-serving `fetch`, for the local TTS tests. */

class FakeCache {
  readonly entries = new Map<string, { body: ArrayBuffer; type: string }>();
  async match(key: RequestInfo | URL): Promise<Response | undefined> {
    const entry = this.entries.get(String(key));
    return entry ? new Response(entry.body.slice(0), { headers: { "content-type": entry.type } }) : undefined;
  }
  async put(key: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(String(key), { body: await response.arrayBuffer(), type: response.headers.get("content-type") ?? "" });
  }
}

export class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();
  async has(name: string) {
    return this.stores.has(name);
  }
  async open(name: string) {
    let cache = this.stores.get(name);
    if (!cache) this.stores.set(name, (cache = new FakeCache()));
    return cache as unknown as Cache;
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  get asCacheStorage() {
    return this as unknown as CacheStorage;
  }
}

/** The bytes of a fake model file of `size` bytes. */
export const modelBytes = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 7 + 3) % 251);

export interface FakeServer {
  fetch: typeof fetch;
  /** Ranges asked for, in order. */
  ranges: string[];
  /** Makes the next `n` requests fail with a network error. */
  failNext(n: number): void;
  /** Answers every request with this status instead. */
  answerWith(status: number | null): void;
}

export function fakeServer(bytes: Uint8Array): FakeServer {
  const ranges: string[] = [];
  let failures = 0;
  let status: number | null = null;
  const fetchFn = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const range = new Headers(init?.headers).get("range") ?? "";
    ranges.push(range);
    if (failures > 0) {
      failures--;
      throw new TypeError("network error");
    }
    if (status !== null) return new Response(bytes.slice(), { status });
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!m) return new Response(bytes.slice(), { status: 200 });
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), bytes.length - 1);
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: { "content-range": `bytes ${start}-${end}/${bytes.length}` } });
  };
  return {
    fetch: fetchFn as typeof fetch,
    ranges,
    failNext: (n) => void (failures = n),
    answerWith: (s) => void (status = s),
  };
}

export async function readAll(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

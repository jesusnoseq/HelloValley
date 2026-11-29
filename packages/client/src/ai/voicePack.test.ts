import { describe, expect, it, vi } from "vitest";
import { createVoicePackReader, type FetchLike, voicePackRoot } from "./voicePack";

const HASH = "c".repeat(64);
const OTHER = "d".repeat(64);

function server(files: Record<string, unknown>) {
  const fetchFn = vi.fn<FetchLike>(async (url) => {
    const body = files[url];
    if (body === undefined) return { ok: false, json: async () => null, arrayBuffer: async () => new ArrayBuffer(0) };
    return {
      ok: true,
      json: async () => {
        if (body instanceof ArrayBuffer) throw new Error("not json");
        return body;
      },
      arrayBuffer: async () => (body instanceof ArrayBuffer ? body : new ArrayBuffer(0)),
    };
  });
  return fetchFn;
}

const ogg = new Uint8Array(300).buffer;
const index = { version: 1, lang: "es", clips: { [HASH]: { voice: "Kore", durationMs: 640 } } };

describe("voice pack reader", () => {
  it("roots the pack under the base URL", () => {
    expect(voicePackRoot("/")).toBe("/assets/voice");
    expect(voicePackRoot("/game/")).toBe("/game/assets/voice");
  });

  it("serves an indexed clip in the right voice and fetches the index once", async () => {
    const fetchFn = server({ "/v/es/index.json": index, [`/v/es/${HASH}.ogg`]: ogg });
    const pack = createVoicePackReader("/v", fetchFn);
    expect(await pack.clip("es", HASH, "Kore")).toEqual({ mime: "audio/ogg", data: ogg, durationMs: 640 });
    expect(await pack.clip("es", HASH, "Puck")).toBeNull();
    expect(await pack.clip("es", OTHER, "Kore")).toBeNull();
    expect(fetchFn.mock.calls.filter(([url]) => url.endsWith("index.json"))).toHaveLength(1);
  });

  it("misses on a language without a pack, a malformed index or a missing clip", async () => {
    const fetchFn = server({ "/v/fr/index.json": { version: 9 }, "/v/es/index.json": index });
    const pack = createVoicePackReader("/v", fetchFn);
    expect(await pack.clip("de", HASH, "Kore")).toBeNull();
    expect(await pack.clip("fr", HASH, "Kore")).toBeNull();
    expect(await pack.clip("es", HASH, "Kore")).toBeNull();
    expect(await pack.clip("../x", HASH, "Kore")).toBeNull();
  });

  it("reads a language's labels, validated", async () => {
    const pack = createVoicePackReader(
      "/v",
      server({
        "/v/es/labels.json": { version: 1, lang: "es", labels: { "item.bread": { word: "pan" } } },
        "/v/fr/labels.json": { version: 1, lang: "es", labels: {} },
      }),
    );
    expect(await pack.labels("es")).toEqual({ "item.bread": { word: "pan" } });
    expect(await pack.labels("fr")).toBeNull();
    expect(await pack.labels("de")).toBeNull();
  });
});

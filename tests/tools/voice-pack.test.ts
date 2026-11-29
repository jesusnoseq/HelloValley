import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTtsRequest, LABEL_KEYS, NPC_IDS, type TtsRequest, VoicePackIndexSchema, VoicePackLabelsSchema, voicePackLines, wordTtsLine } from "../../packages/shared/src/index";
import { main, type PackPorts, pcmFromAudio, sha256Hex } from "../../tools/seed/voice-pack";

// The voice pack generator with fake model and encoder ports: nothing here calls Gemini or ffmpeg.
let dir = "";

function fakePorts() {
  const spoken: TtsRequest[] = [];
  const ports: PackPorts = {
    speak: vi.fn(async (request: TtsRequest) => {
      spoken.push(request);
      return new Uint8Array(4800); // 0.1 s
    }),
    json: vi.fn(async (prompt: string) => {
      const items = JSON.parse(/\[\{"key".*?\}\]/s.exec(prompt)![0]) as { key: string; en: string }[];
      return JSON.stringify({ labels: items.map((i) => ({ key: i.key, word: `es-${i.en}` })) });
    }),
    encode: vi.fn(() => new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3])),
    log: () => {},
  };
  return { ports, spoken };
}

const readIndex = async (lang: string) => VoicePackIndexSchema.parse(JSON.parse(await readFile(join(dir, lang, "index.json"), "utf8")));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hv-voice-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("voice pack generator", () => {
  it("writes the labels and a clip per line, keyed like the client", async () => {
    const { ports, spoken } = fakePorts();
    expect(await main(["--lang", "es"], {}, dir, ports)).toBe(0);
    const labels = VoicePackLabelsSchema.parse(JSON.parse(await readFile(join(dir, "es", "labels.json"), "utf8")));
    expect(Object.keys(labels.labels)).toHaveLength(LABEL_KEYS.length);
    const index = await readIndex("es");
    // Every distinct label word, plus two greetings in every villager's voice.
    const words = new Set(Object.values(labels.labels).map((l) => l.word));
    expect(Object.keys(index.clips)).toHaveLength(words.size + 2 * NPC_IDS.length);
    expect(voicePackLines("es", labels.labels)).toHaveLength(words.size + 2 * NPC_IDS.length);
    const key = LABEL_KEYS[0]!;
    const request = buildTtsRequest(wordTtsLine({ surface: labels.labels[key]!.word, source: `object:${key}` }, "es"))!;
    const hash = sha256Hex(request.keyMaterial);
    expect(index.clips[hash]).toEqual({ voice: request.voiceName, durationMs: 100 });
    expect(existsSync(join(dir, "es", `${hash}.ogg`))).toBe(true);
    expect(spoken).toContainEqual(request);
  });

  it("resumes: keeps existing labels and clips, and deletes clips nothing needs", async () => {
    const first = fakePorts();
    await main(["--lang", "es"], {}, dir, first.ports);
    await writeFile(join(dir, "es", `${"f".repeat(64)}.ogg`), "stale");
    const again = fakePorts();
    await main(["--lang", "es"], {}, dir, again.ports);
    expect(again.ports.speak).not.toHaveBeenCalled();
    expect(again.ports.json).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "es", `${"f".repeat(64)}.ogg`))).toBe(false);
  });

  it("needs a key unless it is a dry run, and knows only the pack languages", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await main(["--lang", "es"], {}, dir)).toBe(2);
    expect(await main(["--lang", "ko"], {}, dir)).toBe(2);
    expect(await main(["--dry-run", "--lang", "es"], {}, dir)).toBe(0);
    expect(existsSync(join(dir, "es"))).toBe(false);
  });

  it("takes the PCM out of a WAV answer", () => {
    const wav = new Uint8Array(44 + 6);
    wav.set(new TextEncoder().encode("RIFF"), 0);
    wav.set(new TextEncoder().encode("WAVEfmt "), 8);
    new DataView(wav.buffer).setUint32(16, 16, true);
    wav.set(new TextEncoder().encode("data"), 36);
    new DataView(wav.buffer).setUint32(40, 6, true);
    wav.set([1, 2, 3, 4, 5, 6], 44);
    expect([...pcmFromAudio(wav)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(pcmFromAudio(new Uint8Array([1, 2, 3]))).toHaveLength(2);
  });
});

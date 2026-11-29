import { describe, expect, it } from "vitest";
import { FEATURED_LANGUAGE_CODES } from "../data/languages";
import { NPC_IDS } from "../data/npcs";
import { WORD_VOICE_LEVEL, WORD_VOICE_NPC, wordTtsLine } from "../srs/notebook";
import { LABEL_KEYS } from "../world/labels";
import { PACK_GREETINGS, VOICE_PACK_LANGS, VoicePackIndexSchema, VoicePackLabelsSchema, voicePackLines, VoicePackPaths } from "./index";

const HASH = "a".repeat(64);

describe("voice pack", () => {
  it("covers the featured languages, each with a greeting", () => {
    expect(VOICE_PACK_LANGS).toEqual(FEATURED_LANGUAGE_CODES);
    for (const lang of VOICE_PACK_LANGS) expect(PACK_GREETINGS[lang]?.length, lang).toBeGreaterThan(0);
  });

  it("voices labels the way a label chip asks for them", () => {
    const key = LABEL_KEYS[0]!;
    const lines = voicePackLines("es", { [key]: { word: "pan" } });
    const label = lines.find((l) => l.what === `label ${key}`);
    expect(label).toMatchObject(wordTtsLine({ surface: "pan", source: `object:${key}` }, "es"));
    expect(label).toMatchObject({ npcId: WORD_VOICE_NPC, level: WORD_VOICE_LEVEL, text: "pan" });
  });

  it("voices each greeting in the word voice and every villager's, without duplicates", () => {
    const lines = voicePackLines("es", {});
    const hola = lines.filter((l) => l.text === "Hola");
    expect(new Set(hola.map((l) => l.npcId))).toEqual(new Set(NPC_IDS));
    expect(hola).toHaveLength(NPC_IDS.length);
    expect(lines).toHaveLength(2 * NPC_IDS.length);
  });

  it("skips labels the language does not have and greetings it has none for", () => {
    expect(voicePackLines("ko", {})).toEqual([]);
  });

  it("builds safe paths only", () => {
    expect(VoicePackPaths.clip("pt-BR", HASH)).toBe(`pt-BR/${HASH}.ogg`);
    expect(VoicePackPaths.index("ja")).toBe("ja/index.json");
    expect(() => VoicePackPaths.labels("../x")).toThrow();
    expect(() => VoicePackPaths.clip("es", "nope")).toThrow();
  });

  it("validates its files", () => {
    expect(VoicePackIndexSchema.safeParse({ version: 1, lang: "es", clips: { [HASH]: { voice: "Kore", durationMs: 600 } } }).success).toBe(true);
    expect(VoicePackIndexSchema.safeParse({ version: 1, lang: "es", clips: { bad: { voice: "Kore", durationMs: 600 } } }).success).toBe(false);
    expect(VoicePackLabelsSchema.safeParse({ version: 1, lang: "es", labels: { "item.bread": { word: "pan" } } }).success).toBe(true);
    expect(VoicePackLabelsSchema.safeParse({ version: 2, lang: "es", labels: {} }).success).toBe(false);
  });
});

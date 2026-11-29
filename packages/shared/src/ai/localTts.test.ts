import { describe, expect, it } from "vitest";
import { LANGUAGE_CODES } from "../data/languages";
import { NPCS } from "../data/npcs";
import {
  buildLocalTtsRequest,
  GEMINI_VOICE_REGISTER,
  LOCAL_TTS_MODEL,
  LOCAL_TTS_VOICES,
  localTtsModelUrl,
  localTtsSupports,
  localTtsVoice,
} from "./localTts";
import { buildTtsRequest } from "./tts";

describe("local TTS model", () => {
  it("is pinned to a commit and keeps the published file name", () => {
    expect(LOCAL_TTS_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(localTtsModelUrl()).toBe(
      `https://huggingface.co/litert-community/Kokoro-82M/resolve/${LOCAL_TTS_MODEL.revision}/kokoro_int8_fp16.litertlm`,
    );
    expect(LOCAL_TTS_MODEL.size).toBeGreaterThan(100_000_000);
  });
});

describe("local TTS voices", () => {
  it("knows the register of every NPC's Gemini voice", () => {
    for (const npc of NPCS) expect(GEMINI_VOICE_REGISTER[npc.voice.prebuiltVoice], npc.id).toBeDefined();
  });

  it("lists only game languages, each with at least one voice", () => {
    for (const [lang, voices] of Object.entries(LOCAL_TTS_VOICES)) {
      expect(LANGUAGE_CODES, lang).toContain(lang);
      expect(voices.female.length + voices.male.length, lang).toBeGreaterThan(0);
    }
  });

  it("gives every NPC a voice in every supported language, in the NPC's register where one exists", () => {
    for (const lang of Object.keys(LOCAL_TTS_VOICES)) {
      for (const npc of NPCS) {
        const voice = localTtsVoice(npc.id, lang);
        expect(voice, `${npc.id}/${lang}`).not.toBeNull();
        const register = GEMINI_VOICE_REGISTER[npc.voice.prebuiltVoice]!;
        if (LOCAL_TTS_VOICES[lang]![register].length > 0) expect(LOCAL_TTS_VOICES[lang]![register]).toContain(voice);
      }
    }
  });

  it("spreads NPCs of one register over the language's voices", () => {
    const male = NPCS.filter((n) => GEMINI_VOICE_REGISTER[n.voice.prebuiltVoice] === "male").map((n) => localTtsVoice(n.id, "en"));
    expect(new Set(male).size).toBe(male.length);
    expect(localTtsVoice("shopkeeper", "en")).toBe("am_puck");
    expect(localTtsVoice("mayor", "en")).toBe("am_fenrir");
    expect(localTtsVoice("baker", "en")).toBe("af_heart");
    expect(localTtsVoice("elder", "ja")).toBe("jf_gongitsune");
  });

  it("falls back to the other register when a language has none", () => {
    expect(localTtsVoice("mayor", "fr")).toBe("ff_siwis");
  });

  it("is null for languages Kokoro does not speak and for unknown NPCs", () => {
    expect(localTtsSupports("de")).toBe(false);
    expect(localTtsVoice("baker", "de")).toBeNull();
    expect(localTtsVoice("nobody", "en")).toBeNull();
  });
});

describe("buildLocalTtsRequest", () => {
  const line = { npcId: "baker", lang: "es", level: "A1", text: "¡Hola, cariño! <laugh>", ttsTags: "¡Hola, <laugh> cariño!" } as const;

  it("speaks the plain line, without tags or style", () => {
    expect(buildLocalTtsRequest(line)).toMatchObject({ voiceId: "ef_dora", text: "¡Hola, cariño!" });
  });

  it("keys its clips apart from the cloud ones", () => {
    expect(buildLocalTtsRequest(line)!.keyMaterial).not.toBe(buildTtsRequest(line)!.keyMaterial);
  });

  it("is null when the line cannot be voiced locally", () => {
    expect(buildLocalTtsRequest({ ...line, lang: "de" })).toBeNull();
    expect(buildLocalTtsRequest({ ...line, text: "<sigh>" })).toBeNull();
  });
});

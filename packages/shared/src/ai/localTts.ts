import { getNpc, NPCS } from "../data/npcs";
import { isLevel } from "../data/difficulty";
import { contentKeyMaterial } from "./cacheKey";
import { stripTtsTags, TTS_MAX_TRANSCRIPT, type TtsLine } from "./tts";

export { LOCAL_TTS_MODEL, localTtsModelUrl } from "./localTtsModel";

/**
 * On-device NPC voices: the fallback when cloud TTS cannot voice a line (the player's TTS budget
 * is used up, the call fails, or there is no cloud backend). Kokoro-82M runs in the browser
 * through the MediaPipe Text-to-Speech task (LiteRT), in a Web Worker on the client
 * (`client/src/ai/localTts/`). This module holds the pure parts: the game language → Kokoro
 * voices table and the NPC → voice choice. The pinned model file is in `localTtsModel.ts`.
 *
 * Kokoro has no style prompt and no inline vocal tags, so a local clip is the plain line in a
 * voice of the NPC's register. It is a fallback, never the primary voice.
 */

export type VoiceRegister = "female" | "male";

/**
 * The register of each Gemini prebuilt voice the NPCs use (Gemini speech-generation docs). Kokoro
 * voices are picked in the same register. A voice swap in `data/npcs.ts` must be added here.
 */
export const GEMINI_VOICE_REGISTER: Readonly<Record<string, VoiceRegister>> = {
  Puck: "male",
  Sulafat: "female",
  Zubenelgenubi: "male",
  Algenib: "male",
  Fenrir: "male",
  Sadaltager: "male",
  Schedar: "male",
  Sadachbia: "male",
  Gacrux: "female",
};

/**
 * Kokoro voices by game language, best first (Kokoro's voice grades, novelty voices such as
 * `*_santa` left out). A language with no voice in a register uses the other register. Only
 * languages Kokoro's front-end reads are listed: German and the rest stay text only.
 */
export const LOCAL_TTS_VOICES: Readonly<Record<string, Readonly<Record<VoiceRegister, readonly string[]>>>> = {
  en: {
    female: ["af_heart", "af_bella", "af_nicole", "af_aoede", "af_kore", "af_sarah"],
    // Ordered so the NPCs that use Puck and Fenrir in Gemini get Kokoro's namesakes.
    male: ["am_puck", "am_michael", "am_onyx", "am_fenrir", "am_eric", "am_liam", "am_adam"],
  },
  es: { female: ["ef_dora"], male: ["em_alex"] },
  fr: { female: ["ff_siwis"], male: [] },
  it: { female: ["if_sara"], male: ["im_nicola"] },
  pt: { female: ["pf_dora"], male: ["pm_alex"] },
  hi: { female: ["hf_alpha", "hf_beta"], male: ["hm_omega", "hm_psi"] },
  "zh-Hans": {
    female: ["zf_xiaoxiao", "zf_xiaoyi", "zf_xiaobei", "zf_xiaoni"],
    male: ["zm_yunxi", "zm_yunjian", "zm_yunyang", "zm_yunxia"],
  },
  ja: { female: ["jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro"], male: ["jm_kumo"] },
};

export function localTtsSupports(lang: string): boolean {
  return Object.hasOwn(LOCAL_TTS_VOICES, lang);
}

/**
 * The Kokoro voice for an NPC in a language, or null when Kokoro does not speak it. NPCs of the
 * same register take that register's voices in NPC order, so they sound different where the
 * language has enough voices.
 */
export function localTtsVoice(npcId: string, lang: string): string | null {
  const npc = getNpc(npcId);
  if (!npc || !localTtsSupports(lang)) return null;
  const voices = LOCAL_TTS_VOICES[lang]!;
  const register = GEMINI_VOICE_REGISTER[npc.voice.prebuiltVoice] ?? "female";
  const pool = voices[register].length > 0 ? voices[register] : voices[register === "female" ? "male" : "female"];
  if (pool.length === 0) return null;
  const sameRegister = NPCS.filter((n) => (GEMINI_VOICE_REGISTER[n.voice.prebuiltVoice] ?? "female") === register);
  const index = Math.max(0, sameRegister.findIndex((n) => n.id === npcId));
  return pool[index % pool.length]!;
}

/** One local synthesis: the plain line (no style, no tags) in a Kokoro voice. */
export interface LocalTtsRequest {
  voiceId: string;
  text: string;
  /** Cache key material. Its own kind, so a local clip never stands in for the cloud one. */
  keyMaterial: string;
}

export function buildLocalTtsRequest(line: TtsLine): LocalTtsRequest | null {
  const voiceId = localTtsVoice(line.npcId, line.lang);
  const text = stripTtsTags(line.text).slice(0, TTS_MAX_TRANSCRIPT);
  if (!voiceId || !isLevel(line.level) || !text) return null;
  return {
    voiceId,
    text,
    keyMaterial: contentKeyMaterial({ kind: `tts-local:${voiceId}`, npcId: line.npcId, lang: line.lang, level: line.level, text: line.text }),
  };
}

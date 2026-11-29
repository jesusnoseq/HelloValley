import { z } from "zod";
import { FEATURED_LANGUAGE_CODES } from "../data/languages";
import { NPC_IDS } from "../data/npcs";
import { CachedLabelsSchema, type CachedLabels } from "../firestore/schemas";
import { WORD_VOICE_NPC, wordTtsLine } from "../srs/notebook";
import { LABEL_KEYS } from "../world/labels";
import type { TtsLine } from "../ai/tts";

/**
 * The bundled voice pack (`packages/client/public/assets/voice/`): clips for fixed words that
 * every player hears, so they are made once by the admin generator (`tools/seed/voice-pack.ts`)
 * and shipped with the client instead of being voiced again per player. Like the seeded caches
 * (architecture §6.3) it is written only by the admin tool; players only read it.
 *
 * - `{lang}/labels.json`: the world labels of a language (the words, so the clips match them).
 * - `{lang}/index.json`: hash → clip, where hash = `sha256(ttsKeyMaterial(line))`, the key the
 *   client computes for a line, so a packed clip is found by the text it voices.
 * - `{lang}/{hash}.ogg`: the clip (Ogg/Opus).
 *
 * What is packed per featured language: every world label in the word voice (labels and chat
 * words are read by WORD_VOICE_NPC), and "hello" in every villager's voice (a greeting saved from
 * a villager's bubble is read in that villager's voice). NPC openers are not packed: their text is
 * generated per player and carries the player's name, so the per-player cache keeps those.
 */

export const VOICE_PACK_VERSION = 1;

/** The languages the pack covers. */
export const VOICE_PACK_LANGS: readonly string[] = FEATURED_LANGUAGE_CODES;

/** "Hello" as it shows in a bubble or chat line (sentence start and mid-sentence). */
export const PACK_GREETINGS: Readonly<Record<string, readonly string[]>> = {
  en: ["Hello", "hello"],
  es: ["Hola", "hola"],
  fr: ["Bonjour", "bonjour"],
  de: ["Hallo", "hallo"],
  it: ["Ciao", "ciao"],
  pt: ["Olá", "olá"],
  ja: ["こんにちは"],
};

const HASH = /^[0-9a-f]{64}$/;

export const VoicePackIndexSchema = z.strictObject({
  version: z.literal(VOICE_PACK_VERSION),
  lang: z.string().min(2).max(20),
  clips: z.record(
    z.string().regex(HASH),
    z.strictObject({
      voice: z.string().min(1).max(64),
      durationMs: z.number().int().min(1).max(60_000),
    }),
  ),
});
export type VoicePackIndex = z.infer<typeof VoicePackIndexSchema>;

export const VoicePackLabelsSchema = z.strictObject({
  version: z.literal(VOICE_PACK_VERSION),
  lang: z.string().min(2).max(20),
  labels: CachedLabelsSchema,
});
export type VoicePackLabels = z.infer<typeof VoicePackLabelsSchema>;

const safeLang = (lang: string) => {
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) throw new Error(`bad pack language: ${lang}`);
  return lang;
};

/** Pack file paths, relative to the pack root (`assets/voice/`). */
export const VoicePackPaths = {
  index: (lang: string) => `${safeLang(lang)}/index.json`,
  labels: (lang: string) => `${safeLang(lang)}/labels.json`,
  clip: (lang: string, hash: string) => {
    if (!HASH.test(hash)) throw new Error("voice pack hash must be 64 hex characters");
    return `${safeLang(lang)}/${hash}.ogg`;
  },
};

/** One line the pack voices, with what it is for (shown by the generator). */
export interface VoicePackLine extends Pick<TtsLine, "npcId" | "lang" | "level" | "text"> {
  what: string;
}

/**
 * The lines the pack voices for a language: each label word (`labels`, as players will see them)
 * in the word voice, then each greeting in every villager's voice. Duplicates are dropped.
 */
export function voicePackLines(lang: string, labels: CachedLabels): VoicePackLine[] {
  const out: VoicePackLine[] = [];
  const seen = new Set<string>();
  const add = (line: VoicePackLine) => {
    const id = `${line.npcId}\u0000${line.level}\u0000${line.text}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push(line);
  };
  for (const key of LABEL_KEYS) {
    const label = labels[key];
    if (label) add({ ...wordTtsLine({ surface: label.word, source: `object:${key}` }, lang), what: `label ${key}` });
  }
  for (const word of PACK_GREETINGS[lang.split("-")[0]!.toLowerCase()] ?? []) {
    add({ ...wordTtsLine({ surface: word, source: "chat" }, lang), what: `greeting (${WORD_VOICE_NPC})` });
    for (const npcId of NPC_IDS) add({ ...wordTtsLine({ surface: word, source: `npc:${npcId}` }, lang), what: `greeting (${npcId})` });
  }
  return out;
}

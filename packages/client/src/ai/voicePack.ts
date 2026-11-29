import { type CachedLabels, type VoicePackIndex, VoicePackIndexSchema, VoicePackLabelsSchema, VoicePackPaths } from "@hellovalley/shared";
import type { TtsClip } from "./tts";

/** Largest packed clip read (the generator keeps words far below this). */
const MAX_PACK_CLIP_BYTES = 256 * 1024;

export interface VoicePackReader {
  /** A packed clip for a line's hash in `voice`, or null. Never throws. */
  clip(lang: string, hash: string, voice: string): Promise<TtsClip | null>;
  /** The packed world labels of a language, or null. Never throws. */
  labels(lang: string): Promise<CachedLabels | null>;
}

export type FetchLike = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

/** The pack root, `{BASE_URL}assets/voice`. */
export function voicePackRoot(baseUrl: string = import.meta.env.BASE_URL ?? "/"): string {
  return `${baseUrl.replace(/\/+$/, "")}/assets/voice`;
}

/**
 * Reads the bundled voice pack (shared `voicePack/`, written by `tools/seed/voice-pack.ts`). It is
 * a static part of the client, so it works before sign-in and offline once cached by the browser.
 * Each language's index and labels are fetched at most once per session; a language without a
 * pack (a 404, a malformed file) is simply a miss.
 */
export function createVoicePackReader(root: string = voicePackRoot(), fetchFn: FetchLike = (url) => fetch(url)): VoicePackReader {
  const indexes = new Map<string, Promise<VoicePackIndex | null>>();
  const labels = new Map<string, Promise<CachedLabels | null>>();

  const json = async (path: string): Promise<unknown> => {
    const response = await fetchFn(`${root}/${path}`);
    return response.ok ? response.json() : null;
  };

  const indexFor = (lang: string) => {
    let p = indexes.get(lang);
    if (!p) {
      p = (async () => {
        try {
          const parsed = VoicePackIndexSchema.safeParse(await json(VoicePackPaths.index(lang)));
          return parsed.success && parsed.data.lang === lang ? parsed.data : null;
        } catch {
          return null;
        }
      })();
      indexes.set(lang, p);
    }
    return p;
  };

  return {
    async clip(lang, hash, voice) {
      try {
        const entry = (await indexFor(lang))?.clips[hash];
        if (!entry || entry.voice !== voice) return null;
        const response = await fetchFn(`${root}/${VoicePackPaths.clip(lang, hash)}`);
        if (!response.ok) return null;
        const data = await response.arrayBuffer();
        if (data.byteLength <= 44 || data.byteLength > MAX_PACK_CLIP_BYTES) return null;
        return { mime: "audio/ogg", data, durationMs: entry.durationMs };
      } catch {
        return null;
      }
    },
    labels(lang) {
      let p = labels.get(lang);
      if (!p) {
        p = (async () => {
          try {
            const parsed = VoicePackLabelsSchema.safeParse(await json(VoicePackPaths.labels(lang)));
            return parsed.success && parsed.data.lang === lang ? parsed.data.labels : null;
          } catch {
            return null;
          }
        })();
        labels.set(lang, p);
      }
      return p;
    },
  };
}

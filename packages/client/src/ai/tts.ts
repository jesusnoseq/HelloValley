import { buildLocalTtsRequest, buildTtsRequest, estimateTtsSeconds, type LocalTtsRequest, type TtsLine, type TtsRequest } from "@hellovalley/shared";
import type { AiBudget } from "./budget";
import { createLru, type PersistentStore, sha256Hex } from "./cache";
import { decodeTtsAudio, floatToPcm16, pcmDurationMs, pcmToWav } from "./pcm";
import type { VoicePackReader } from "./voicePack";

/**
 * NPC voices (build plan M22, architecture §5.4). The client calls Gemini TTS through Firebase
 * AI Logic with the NPC's prebuilt voice and style; the game server never calls a model. Lookup
 * order for a line, keyed by `sha256(ttsKeyMaterial(line))`:
 *
 * 1. the session's memory LRU;
 * 1b. the bundled voice pack (`assets/voice/`, shared `voicePack/`): fixed words every player
 *    hears (world labels, "hello" in each voice), made once by the admin generator;
 * 2. seeded content (openers, barks, labels, intro): `cache/tts/{hash}` → the Storage clip, which
 *    only the admin seeding tool writes (architecture §6.3);
 * 3. the player's own IndexedDB (`hv-tts-{uid}`);
 * 4. otherwise one TTS call; the clip goes to memory and IndexedDB, never to a shared cache;
 * 5. when step 4 cannot run or fails (a used-up TTS budget, build plan M36; no cloud backend; a
 *    failed call, after which step 4 is not tried again this session), the on-device voice (Kokoro through MediaPipe, `localTts/`) once its model is
 *    downloaded. A local clip is kept in memory and IndexedDB under its own key, so it is made
 *    only once, while the Gemini voice (checked first) still takes over when the budget allows.
 *
 * When nothing can voice the line it gives `{ok: false}` (not cached): the line stays text only,
 * with a 🔇 badge. Only step 4 costs anything, so cached and seeded clips still play on a used-up
 * budget; a generated clip is charged its real length, a local one nothing.
 * Text is always shown first; callers ask for audio after the text is on screen.
 */

export interface TtsClip {
  /** `audio/wav` for generated clips (PCM in a WAV header), `audio/ogg` for seeded Opus clips. */
  mime: "audio/wav" | "audio/ogg";
  data: ArrayBuffer;
  durationMs: number;
}

/** Re-validates a stored entry (IndexedDB can hold anything an old build wrote). */
export function isTtsClip(value: unknown): value is TtsClip {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<TtsClip>;
  return (
    (v.mime === "audio/wav" || v.mime === "audio/ogg") &&
    v.data instanceof ArrayBuffer &&
    v.data.byteLength > 44 &&
    typeof v.durationMs === "number" &&
    Number.isFinite(v.durationMs) &&
    v.durationMs >= 0
  );
}

export type TtsSource = "memory" | "pack" | "seeded" | "idb" | "generated" | "local";
export type TtsResult = { ok: true; clip: TtsClip; source: TtsSource; hash: string } | { ok: false; reason: "unavailable" | "failed" };

/** A line to voice; `seeded` marks shared content that may have a seeded clip. */
export interface TtsLineRequest extends TtsLine {
  seeded?: boolean;
}

/** One TTS call: the audio bytes of the first candidate (base64 already decoded). */
export type TtsPort = (request: TtsRequest) => Promise<{ mime: string; data: Uint8Array }>;

/** On-device synthesis of a line (mono float samples), or null when it cannot run. */
export type LocalTtsPort = (request: LocalTtsRequest) => Promise<{ samples: Float32Array; sampleRateHz: number } | null>;

/** Reads a seeded clip (`cache/tts/{hash}` → Storage); null on a miss. Never throws. */
export interface SeededTtsReader {
  get(hash: string, voice: string): Promise<TtsClip | null>;
}

export interface TtsSpeaker {
  clip(line: TtsLineRequest): Promise<TtsResult>;
}

export interface TtsDeps {
  port: TtsPort;
  /** False without a cloud backend (the `demo-*` emulator project, no API key). */
  cloudEnabled: boolean;
  /** The player's IndexedDB clip store; null before sign-in. */
  persistent: PersistentStore | null;
  seeded?: SeededTtsReader | null;
  /** The bundled voice pack (readable before sign-in); absent or null for none. */
  pack?: Pick<VoicePackReader, "clip"> | null;
  memoryMax?: number;
  log?: (message: string) => void;
  warn?: (message: string, error: unknown) => void;
  /** The player's TTS seconds budget (build plan M36). */
  budget?: Pick<AiBudget, "allow" | "charge">;
  /** The on-device fallback voice; absent or null for none. */
  local?: LocalTtsPort | null;
}

/** Clips kept in memory per session (my number: a 5 s clip is about 240 kB). */
export const TTS_MEMORY_MAX_CLIPS = 64;
/** Clips kept in the player's IndexedDB (my number: about 50 MB of short lines). */
export const TTS_IDB_MAX_CLIPS = 200;

export function createTts(deps: TtsDeps): TtsSpeaker {
  const memory = createLru<TtsClip>(deps.memoryMax ?? TTS_MEMORY_MAX_CLIPS);
  const inFlight = new Map<string, Promise<TtsResult>>();
  /** Set when a cloud TTS call throws (a FirebaseError, quota, a rejected model); lasts the session. */
  let cloudFailed = false;
  const log = deps.log ?? ((m: string) => console.debug(m));
  const warn = deps.warn ?? ((m: string, e: unknown) => console.warn(m, e));

  const served = (clip: TtsClip, source: TtsSource, hash: string): TtsResult => {
    const what = source === "generated" ? "generated" : source === "local" ? "generated on device" : `served from cache (${source})`;
    log(`tts: ${what} ${hash.slice(0, 12)}`);
    return { ok: true, clip, source, hash };
  };

  /** Step 5: the on-device voice, or `fallback` when it cannot voice the line. */
  const speakLocally = async (line: TtsLineRequest, fallback: TtsResult): Promise<TtsResult> => {
    if (!deps.local) return fallback;
    const request = buildLocalTtsRequest(line);
    if (!request) return fallback;
    const hash = await sha256Hex(request.keyMaterial);
    const hit = memory.get(hash);
    if (hit) return served(hit, "memory", hash);
    if (deps.persistent) {
      const stored = await deps.persistent.get(hash);
      if (isTtsClip(stored)) {
        memory.set(hash, stored);
        return served(stored, "idb", hash);
      }
    }
    try {
      const audio = await deps.local(request);
      if (!audio || audio.samples.length === 0) return fallback;
      const pcm = floatToPcm16(audio.samples, audio.sampleRateHz);
      const clip: TtsClip = { mime: "audio/wav", data: pcmToWav(pcm).buffer, durationMs: pcmDurationMs(pcm) };
      memory.set(hash, clip);
      await deps.persistent?.set(hash, clip);
      return served(clip, "local", hash);
    } catch (error) {
      warn("tts: on-device generation failed", error);
      return fallback;
    }
  };

  const load = async (line: TtsLineRequest, request: TtsRequest, hash: string): Promise<TtsResult> => {
    if (deps.pack) {
      const clip = await deps.pack.clip(line.lang, hash, request.voiceName).catch(() => null);
      if (clip) {
        memory.set(hash, clip);
        return served(clip, "pack", hash);
      }
    }
    if (line.seeded && deps.seeded) {
      const clip = await deps.seeded.get(hash, request.voiceName).catch(() => null);
      if (clip) {
        memory.set(hash, clip);
        return served(clip, "seeded", hash);
      }
    }
    if (deps.persistent) {
      const stored = await deps.persistent.get(hash);
      if (isTtsClip(stored)) {
        memory.set(hash, stored);
        return served(stored, "idb", hash);
      }
    }
    if (!deps.cloudEnabled) return speakLocally(line, { ok: false, reason: "unavailable" });
    // The cloud call already failed this session: do not pay for another doomed request per line.
    if (cloudFailed) return speakLocally(line, { ok: false, reason: "failed" });
    if (deps.budget && !deps.budget.allow("tts", estimateTtsSeconds(request.transcript))) return speakLocally(line, { ok: false, reason: "unavailable" });
    try {
      const answer = await deps.port(request);
      const pcm = decodeTtsAudio(answer.mime, answer.data);
      if (!pcm || pcm.data.length === 0) {
        warn(`tts: unusable audio (${answer.mime}, ${answer.data.length} bytes)`, null);
        return speakLocally(line, { ok: false, reason: "failed" });
      }
      const clip: TtsClip = { mime: "audio/wav", data: pcmToWav(pcm).buffer, durationMs: pcmDurationMs(pcm) };
      deps.budget?.charge("tts", clip.durationMs / 1000);
      memory.set(hash, clip);
      await deps.persistent?.set(hash, clip);
      return served(clip, "generated", hash);
    } catch (error) {
      warn("tts: generation failed; skipping cloud TTS for the rest of the session", error);
      cloudFailed = true;
      return speakLocally(line, { ok: false, reason: "failed" });
    }
  };

  return {
    async clip(line) {
      const request = buildTtsRequest(line);
      if (!request) return { ok: false, reason: "unavailable" };
      const hash = await sha256Hex(request.keyMaterial);
      const hit = memory.get(hash);
      if (hit) return served(hit, "memory", hash);
      let pending = inFlight.get(hash);
      if (!pending) {
        pending = load(line, request, hash).finally(() => inFlight.delete(hash));
        inFlight.set(hash, pending);
      }
      return pending;
    },
  };
}

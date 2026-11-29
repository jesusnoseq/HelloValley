import { aiStatusStore, refreshOnDeviceStatus } from "./availability";
import type { AiUsageMessage, AmbientBark, FishId, GrammarFeedback, GrammarPromptInput, Level, QuestNotice } from "@hellovalley/shared";
import type { NpcAi } from "../net/npcConversation";
import type { TaskResult } from "./hybrid";
import type { ChatModeration } from "./moderation";
import type { TranslateResult, Translator } from "./translate";
import type { TtsResult, TtsSpeaker } from "./tts";
import type { LabelLoad, LabelMap } from "../labels/labelSource";
import type { BarkLine } from "./barks";

/**
 * Entry-chunk access to the AI module. The runtime (Firebase AI Logic, zod) is a lazy chunk
 * loaded on first use, so the first screen does not download it (GDD §9.5).
 */
type Runtime = typeof import("./runtime");
let runtime: Promise<Runtime> | null = null;
let user: string | null = null;

export function loadAiRuntime(): Promise<Runtime> {
  runtime ??= import("./runtime").then((r) => {
    r.setUser(user);
    return r;
  });
  return runtime;
}

/**
 * The AI usage since the last call (build plan M36, `ai:usage`); null when the runtime never
 * loaded (no AI was used) or nothing was spent.
 */
export function drainAiUsage(): Promise<AiUsageMessage | null> {
  return runtime ? runtime.then((r) => r.drainUsage()) : Promise.resolve(null);
}

/** The signed-in player, whose IndexedDB holds their cached answers. */
export function setAiUser(uid: string | null) {
  user = uid;
  void runtime?.then((r) => r.setUser(uid));
}

export const lazyTranslator: Translator = {
  translate: (request) =>
    loadAiRuntime()
      .then((r) => r.translator.translate(request))
      .catch((): TranslateResult => ({ ok: false, reason: "failed" })),
};

export const lazyModeration: ChatModeration = {
  checkOutgoing: (text, lang) =>
    loadAiRuntime()
      .then((r) => r.moderation.checkOutgoing(text, lang))
      .catch(() => ({ flagged: false }) as const),
  checkIncoming: (text, lang) =>
    loadAiRuntime()
      .then((r) => r.moderation.checkIncoming(text, lang))
      .catch(() => ({ flagged: false }) as const),
};

/**
 * The warm-up (architecture §5.2): if the model is `downloadable`, start the download. Call it
 * from a click or key handler (the Prompt API needs a user gesture); preload the runtime earlier
 * (`loadAiRuntime`) so the gesture is still active when the download starts.
 */
export function startWarmUp() {
  const { onDevice, progress } = aiStatusStore.getState();
  if (onDevice !== "downloadable" || progress !== null) return;
  void loadAiRuntime()
    .then((r) => r.warmUp())
    .catch(() => undefined);
}

/** At login: ask the Prompt API, and preload the runtime when there is something to warm up. */
export async function checkOnDeviceAtLogin(): Promise<void> {
  const status = await refreshOnDeviceStatus();
  if (status === "downloadable") void loadAiRuntime().catch(() => undefined);
}

/** NPC turns and openers from the lazy runtime (build plan M21), for `NpcConversation` (the M23 conversation panel). */
export async function loadNpcAi(): Promise<NpcAi> {
  const r = await loadAiRuntime();
  return {
    run: (input) => r.npcTurns.run(input),
    canned: (kind, context) => r.npcTurns.canned(kind, context),
    opener: (context, playerName) => r.openers().get(context, playerName),
    // Build plan M24: PREFER_ON_DEVICE, so the SDK falls back to the cloud model itself when
    // Gemini Nano is unavailable (the "cloud fallback" of GDD §9.2; the server never calls a model).
    compact: (input) => r.hybrid().compactConversation(input).then((res) => (res.ok ? res.value : null)),
  };
}

/**
 * The conversation panel's input helpers (build plan M23, npc-runtime.md §4): on-device grammar
 * feedback (skipped when unavailable) and language detection for the native-language redirect.
 */
export interface InputHelpers {
  grammarFeedback(input: GrammarPromptInput): Promise<TaskResult<GrammarFeedback>>;
  detectLanguage(text: string): Promise<TaskResult<{ lang: string }>>;
}

export async function loadInputHelpers(): Promise<InputHelpers> {
  const r = await loadAiRuntime();
  return {
    grammarFeedback: (input) => r.hybrid().grammarFeedback(input),
    detectLanguage: (text) => r.hybrid().detectLanguage(text),
  };
}

/** NPC voices from the lazy runtime (build plan M22); a failure leaves the line text only. */
export const lazyTts: TtsSpeaker = {
  clip: (line) =>
    loadAiRuntime()
      .then((r) => r.tts().clip(line))
      .catch((): TtsResult => ({ ok: false, reason: "failed" })),
};

/** World labels for a target language (build plan M25); a failure leaves the English words. */
export function loadWorldLabels(lang: string, onProgress?: (labels: LabelMap) => void): Promise<LabelLoad> {
  return loadAiRuntime()
    .then((r) => r.labels().load(lang, onProgress))
    .catch((): LabelLoad => ({ labels: {}, complete: false }));
}

/** The Elder's comment on a catch (build plan M27); null when there is none (offline, no AI backend). */
export function loadElderBark(input: { fishId: FishId; targetLang: string; nativeLang: string }): Promise<BarkLine | null> {
  return loadAiRuntime()
    .then((r) => r.elderBarks().get(input))
    .catch(() => null);
}

/** A request's notice in the target language (build plan M30); null when there is none (offline, no AI backend). */
export function loadQuestNotice(input: { templateId: string; targetLang: string; nativeLang: string; level: Level }): Promise<QuestNotice | null> {
  return loadAiRuntime()
    .then((r) => r.questNotices().get(input))
    .catch(() => null);
}

/** The words of an ambient bark in the player's target language (build plan M31); null when there are none (offline, no AI backend). */
export function loadAmbientBark(input: { bark: AmbientBark; targetLang: string; nativeLang: string }): Promise<BarkLine[] | null> {
  return loadAiRuntime()
    .then((r) => r.ambientBarks().get(input))
    .catch(() => null);
}

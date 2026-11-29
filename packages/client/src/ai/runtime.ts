import { firebaseApp, firebaseConfig } from "../firebase/app";
import { aiCloudEnabled } from "../firebase/config";
import { createTemplateIds, remoteConfigLoader } from "../firebase/remoteConfig";
import { db } from "../firebase/firestore";
import { storage } from "../firebase/storage";
import { onDeviceReady, reportDownloadProgress, reportWarmUpDone } from "./availability";
import { createElderBarks, type ElderBarks } from "./barks";
import { type AiBudget, aiBudgetFor, currentAiBudget } from "./budget";
import { type AmbientBarks, createAmbientBarks } from "./ambient";
import { type ContentCache, createContentCache, createIdbStore, sha256Hex } from "./cache";
import { createFirebaseModelPort, createFirebaseTemplatePorts, createFirebaseTtsPort, createOnDeviceNpcChatPort, sharedAi } from "./firebaseModel";
import npcTurnTemplateSource from "../../../shared/src/ai/templates/npc-turn.prompt?raw";
import { createHybridAI, type HybridAI } from "./hybrid";
import { type ChatModeration, hybridModeration } from "./moderation";
import { createOpeners, type Openers } from "./openers";
import { createRouteLog } from "./routeLog";
import { createQuestNotices, type QuestNotices } from "./questNotices";
import { createNpcTurnRunner, type NpcTurnRunner } from "./templates";
import { hybridTranslator, type Translator } from "./translate";
import { createTts, TTS_IDB_MAX_CLIPS, type TtsSpeaker } from "./tts";
import { createVoicePackReader } from "./voicePack";
import { createSeededTtsReader } from "./ttsSeeded";
import { localTts } from "./localTts";
import { doc, getDoc } from "firebase/firestore";
import { createLabelSource, type LabelSource, seededLabelsReader } from "../labels/labelSource";
import { FirestorePaths } from "@hellovalley/shared";

/**
 * The game's hybrid AI instance (a lazy chunk: it carries `firebase/ai` and the shared zod
 * schemas, so `ai/client.ts` loads it on first use). The per-player cache follows the signed-in
 * uid (`setUser`); before sign-in, answers are cached in memory only.
 */
const getAi = sharedAi(firebaseApp);
const firebase = createFirebaseModelPort(firebaseApp, getAi);
const routeLog = createRouteLog();
const cloudTemplates = createFirebaseTemplatePorts(getAi);
/** Templates are cloud only; with the demo route log on (build plan M38), say which one ran. */
const templates: typeof cloudTemplates = routeLog
  ? {
      chat: (request) => {
        routeLog({ task: "npcTurn", source: "cloud", detail: `template ${request.templateId}` });
        return cloudTemplates.chat(request);
      },
      generate: (request) => {
        routeLog({ task: "npcOpener", source: "cloud", detail: `template ${request.templateId}` });
        return cloudTemplates.generate(request);
      },
    }
  : cloudTemplates;
const ttsPort = createFirebaseTtsPort(getAi);
const seededTts = createSeededTtsReader(db, storage);
const voicePack = createVoicePackReader();
const cloudEnabled = aiCloudEnabled(firebaseConfig.options);
/** Build plan M38: the active template ids from Remote Config (the bundled ones until it answers). */
const templateIds = createTemplateIds(cloudEnabled ? remoteConfigLoader(firebaseApp) : null);
/** Build plan M36: the signed-in player's AI budget, looked up per call so a uid change applies. */
const budget: Pick<AiBudget, "allow" | "charge"> = {
  allow: (kind, amount) => currentAiBudget().allow(kind, amount),
  charge: (kind, amount) => currentAiBudget().charge(kind, amount),
};

/** What this device spent on AI since the last report (`ai:usage`, build plan M36). */
export const drainUsage = () => currentAiBudget().drain();

let uid: string | null = null;
let cache: ContentCache = createContentCache(null);
let instance: HybridAI | null = null;
let openerInstance: Openers | null = null;
let ttsInstance: TtsSpeaker | null = null;
let labelInstance: LabelSource | null = null;
let barkInstance: ElderBarks | null = null;
let noticeInstance: QuestNotices | null = null;
let ambientInstance: AmbientBarks | null = null;

export function setUser(next: string | null) {
  if (next === uid) return;
  uid = next;
  aiBudgetFor(next);
  cache = createContentCache(next ? createIdbStore(next) : null);
  instance = null;
  openerInstance = null;
  ttsInstance = null;
  labelInstance = null;
  barkInstance = null;
  noticeInstance = null;
  ambientInstance = null;
}

export function hybrid(): HybridAI {
  instance ??= createHybridAI({ model: firebase.port, onDeviceReady, cloudEnabled, cache, budget, ...(routeLog ? { onRoute: routeLog } : {}) });
  return instance;
}

/** NPC turns on Gemini Nano: the template source ships in this lazy chunk only. */
const nanoTurns = createOnDeviceNpcChatPort(getAi, npcTurnTemplateSource);
const onDeviceTurns: typeof nanoTurns = routeLog
  ? (request) => {
      routeLog({ task: "npcTurn", source: "on-device", detail: "Gemini Nano" });
      return nanoTurns(request);
    }
  : nanoTurns;

/**
 * NPC dialogue turns (build plan M21): on Gemini Nano first when Chrome has it ready, else (or
 * when its answer is unusable) through the `npc-turn` server prompt template.
 */
export const npcTurns: NpcTurnRunner = createNpcTurnRunner({
  chat: templates.chat,
  cloudEnabled,
  budget,
  templateId: () => templateIds.get("npcTurn"),
  onDevice: { ready: onDeviceReady, chat: onDeviceTurns },
});

/** Conversation openers, cached per player (build plan M21). */
export function openers(): Openers {
  openerInstance ??= createOpeners({
    generate: templates.generate,
    templateId: () => templateIds.get("npcOpener"),
    cloudEnabled,
    budget,
    cache,
    personalise: (input) => hybrid().personaliseOpener(input),
    gloss: (input) => hybrid().gloss(input),
  });
  return openerInstance;
}

/**
 * NPC voices (build plan M22): memory, the bundled voice pack, seeded `cache/tts`, then the player's own IndexedDB
 * (`hv-tts-{uid}`), then Gemini TTS, then the on-device Kokoro voice when the cloud cannot voice
 * the line (a used-up budget, a failed call). Before sign-in clips stay in memory (and seeded
 * clips are not readable: Storage needs a signed-in user).
 */
export function tts(): TtsSpeaker {
  ttsInstance ??= createTts({
    port: ttsPort,
    cloudEnabled,
    budget,
    persistent: uid ? createIdbStore(uid, TTS_IDB_MAX_CLIPS, undefined, "hv-tts") : null,
    seeded: uid ? seededTts : null,
    pack: voicePack,
    local: (request) => localTts.synthesize(request),
  });
  return ttsInstance;
}

/**
 * World labels (build plan M25): the bundled voice pack's labels, seeded `cache/labels/{lang}` (readable once signed in), then the
 * player's own generation of the missing keys through the hybrid `worldLabels` task.
 */
export function labels(): LabelSource {
  labelInstance ??= createLabelSource({
    seeded: uid
      ? seededLabelsReader(async (path) => {
          const snap = await getDoc(doc(db, path));
          return { exists: snap.exists(), data: snap.data() };
        })
      : async () => null,
    pack: (lang) => voicePack.labels(lang),
    generate: (input) => hybrid().worldLabels(input),
  });
  return labelInstance;
}

/**
 * The Elder's catch comments (build plan M27): seeded `cache/lines/{hash}` (once signed in), then
 * the player's own generation through the hybrid `elderBark` task.
 */
export function elderBarks(): ElderBarks {
  barkInstance ??= createElderBarks({
    ...(uid
      ? {
          seeded: async (material: string) => {
            const snap = await getDoc(doc(db, FirestorePaths.cacheEntry("lines", await sha256Hex(material))));
            return snap.exists() ? snap.data() : null;
          },
        }
      : {}),
    generate: (input) => hybrid().elderBark(input),
  });
  return barkInstance;
}

/**
 * Request notices (build plan M30): seeded `cache/lines/{hash}` (once signed in), then the
 * player's own generation through the hybrid `questNotice` task.
 */
export function questNotices(): QuestNotices {
  noticeInstance ??= createQuestNotices({
    ...(uid
      ? {
          seeded: async (material: string) => {
            const snap = await getDoc(doc(db, FirestorePaths.cacheEntry("lines", await sha256Hex(material))));
            return snap.exists() ? snap.data() : null;
          },
        }
      : {}),
    generate: (input) => hybrid().questNotice(input),
  });
  return noticeInstance;
}

/**
 * Ambient barks (build plan M31): seeded `cache/lines/{hash}` (once signed in), then the player's
 * own generation through the hybrid `ambientBarks` task.
 */
export function ambientBarks(): AmbientBarks {
  ambientInstance ??= createAmbientBarks({
    ...(uid
      ? {
          seeded: async (material: string) => {
            const snap = await getDoc(doc(db, FirestorePaths.cacheEntry("lines", await sha256Hex(material))));
            return snap.exists() ? snap.data() : null;
          },
        }
      : {}),
    generate: (input) => hybrid().ambientBarks(input),
  });
  return ambientInstance;
}

// Adapters for the M18 chat hooks; they look the instance up per call, so a uid change applies.
export const translator: Translator = hybridTranslator({ translate: (input) => hybrid().translate(input) });
export const moderation: ChatModeration = hybridModeration({ moderate: (input) => hybrid().moderate(input) });

let warming: Promise<void> | null = null;

/**
 * Starts (or joins) the on-device model download. Call it from a user gesture: Chrome refuses
 * to start a download without one. Failures leave the status to the Prompt API's answer.
 */
export function warmUp(): Promise<void> {
  warming ??= firebase
    .initializeDeviceModel(reportDownloadProgress)
    .then(() => reportWarmUpDone(true))
    .catch((error: unknown) => {
      console.warn("ai: on-device warm-up failed", error);
      reportWarmUpDone(false);
      warming = null;
    });
  return warming;
}

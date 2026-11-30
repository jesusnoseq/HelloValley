import {
  buildNpcTurnRequest,
  type CannedKind,
  cannedLine,
  type HistoryContent,
  type InputMethod,
  type NpcContextMessage,
  type NpcHistoryTurn,
  type NpcLine,
  type NpcPlayerInfo,
  NPC_TURN_MAX_OUTPUT_CHARS,
  type NpcTurnReply,
  parseNpcTurnReply,
  PROMPT_TEMPLATE_IDS,
  streamedLineTexts,
  type TemplateVariables,
  estimateTokens,
  isRunawayRepetition,
  dropGarbledSuggestions,
  dropStrayCorrection,
  needsReadings,
} from "@hellovalley/shared";
import type { AiBudget } from "./budget";
import type { InferenceSourceName } from "./hybrid";

/**
 * NPC dialogue turns (build plan M21, architecture §5.3). In Chrome with Gemini Nano ready, a turn
 * runs on the device first (`NpcTurnDeps.onDevice`); otherwise, or when that answer is unusable,
 * it is one message to the `npc-turn` server prompt template through Firebase AI Logic. The client fills the template's variables from the server's `npc:context`, sends
 * the last 8 turns as the chat history and the player's text as quoted `<player_text>` data, and
 * streams the answer so the bubble shows text before the whole turn has arrived.
 *
 * The answer is validated with zod (with a local repair of fences, chatter and nulls). An answer
 * that still fails gets one repair retry, which tells the model what was wrong. After that the
 * turn falls back to a canned line ("say that again" / "come back later"); the server's turn id
 * stays unused, so the player can simply try again.
 *
 * The model is injected (`TemplateChatPort`); `firebaseModel.ts` has the real one. Streaming:
 * the web SDK's `TemplateChatSession.sendMessageStream` streams template chat answers (checked
 * against firebase/ai 3.1.0's types; architecture §12 asked).
 */

export interface TemplateChatRequest {
  templateId: string;
  variables: TemplateVariables;
  history: HistoryContent[];
  message: string;
  signal: AbortSignal;
  /** The target language (the on-device port leaves readings out of its constraint for Latin scripts). */
  lang?: string;
}

/** Streams the answer's text chunks. Throws on a failed call. */
export type TemplateChatPort = (request: TemplateChatRequest) => AsyncIterable<string>;

/** A single (non-chat) template call returning the answer text (openers). */
export type TemplateGeneratePort = (request: { templateId: string; variables: TemplateVariables }) => Promise<string>;

/** Attempts per turn: the first and one repair retry. */
export const NPC_TURN_ATTEMPTS = 2;

export interface NpcTurnInput {
  context: NpcContextMessage;
  player: NpcPlayerInfo;
  /** Earlier turns of this conversation (the last 8 are sent). */
  history: readonly NpcHistoryTurn[];
  playerText: string;
  method: InputMethod;
  /** Line texts as they stream in (target language). Called again on the retry. */
  onText?: (lines: string[]) => void;
}

export type NpcTurnResult =
  | { ok: true; reply: NpcTurnReply; attempts: number; source: InferenceSourceName }
  | {
      ok: false;
      /**
       * `unavailable`: no backend could answer (none ready, budget or cloud quota used up);
       * `failed`: the answer stayed unusable.
       */
      reason: "unavailable" | "failed";
      /** A canned line in the target language, or null (then the UI shows its own message). */
      fallback: NpcLine | null;
    };

export interface NpcTurnDeps {
  chat: TemplateChatPort;
  /** A real Firebase project with AI Logic (false for the `demo-*` emulator project). */
  cloudEnabled: boolean;
  /**
   * The template id, or a getter read on every turn (build plan M38: the active id from Remote
   * Config, `firebase/remoteConfig.ts`); defaults to the bundled `PROMPT_TEMPLATE_IDS.npcTurn`.
   */
  templateId?: string | (() => string);
  warn?: (message: string, error: unknown) => void;
  /**
   * The player's AI budget (build plan M36): with no NPC turns or cloud tokens left the turn is not
   * sent and the NPC answers with the canned "busy" line. Each turn is charged one turn plus the
   * estimated tokens of what was sent and received.
   */
  budget?: Pick<AiBudget, "allow" | "charge">;
  /**
   * Gemini Nano in Chrome (`ready` is asked on every turn). When ready, turns run on the device
   * first, rendered from the same template source as one prompt (`firebaseModel.ts`); an unusable
   * on-device answer falls back to the cloud template. On-device turns cost no budget.
   */
  onDevice?: { ready: () => boolean; chat: TemplateChatPort };
}

export interface NpcTurnRunner {
  run(input: NpcTurnInput): Promise<NpcTurnResult>;
  /** A canned line of a kind, for the caller's own fallbacks (limits reached). */
  canned(kind: CannedKind, context: Pick<NpcContextMessage, "lang" | "nativeLang">): NpcLine | null;
}

/** How much of a runaway answer's end the too-long warning shows (which field the model looped on). */
const TOO_LONG_TAIL_CHARS = 300;

class TooLongError extends Error {
  /** `looping`: stopped early because the answer was repeating itself (`isRunawayRepetition`). */
  constructor(
    text: string,
    readonly looping = false,
  ) {
    const tail = text.slice(-TOO_LONG_TAIL_CHARS);
    super(looping ? `answer stuck repeating itself after ${text.length} characters, ending: …${tail}` : `answer longer than ${NPC_TURN_MAX_OUTPUT_CHARS} characters, ending: …${tail}`);
  }
}

/**
 * A quota or rate-limit refusal (HTTP 429, RESOURCE_EXHAUSTED): AI Logic's `AIError` carries the
 * status in `customErrorData`; the message is the fallback for other wrappers.
 */
export function isRateLimited(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status = (error as { customErrorData?: { status?: unknown } }).customErrorData?.status;
  if (status === 429) return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /\b429\b|RESOURCE_EXHAUSTED|exceeded your current quota/i.test(message);
}

/** The repair retry's note, after the quoted player text (never inside it). */
export function repairNote(error: string): string {
  const reason = error.replace(/\s+/g, " ").slice(0, 200);
  return `\n\n(Your previous answer to this message could not be used: ${reason}. Answer again with ONLY valid JSON matching the output schema, in character.)`;
}

export function createNpcTurnRunner(deps: NpcTurnDeps): NpcTurnRunner {
  const warn = deps.warn ?? ((message, error) => console.warn(message, error));
  const currentTemplateId = () => (typeof deps.templateId === "function" ? deps.templateId() : deps.templateId) ?? PROMPT_TEMPLATE_IDS.npcTurn;

  async function attempt(chat: TemplateChatPort, request: TemplateChatRequest, onText: NpcTurnInput["onText"]): Promise<string> {
    let text = "";
    let shown = 0;
    for await (const chunk of chat(request)) {
      text += chunk;
      // The per-turn output cap: stop reading (and paying for nothing) past it.
      if (text.length > NPC_TURN_MAX_OUTPUT_CHARS) throw new TooLongError(text);
      // A decoding loop would only stop at the cap, minutes later on Gemini Nano.
      if (isRunawayRepetition(text)) throw new TooLongError(text, true);
      if (onText) {
        const lines = streamedLineTexts(text);
        if (lines.length > shown) {
          shown = lines.length;
          onText(lines);
        }
      }
    }
    return text;
  }

  type Attempts = { ok: true; reply: NpcTurnReply; attempts: number } | { ok: false; rateLimited: boolean; error: unknown };

  /** Up to NPC_TURN_ATTEMPTS calls on one backend: the first, then one with a repair note. */
  async function attempts(source: InferenceSourceName, chat: TemplateChatPort, input: NpcTurnInput, base: ReturnType<typeof buildNpcTurnRequest>): Promise<Attempts> {
    const cloud = source === "cloud";
    const templateId = currentTemplateId();
    let lastError = "";
    let lastCause: unknown = null;
    for (let n = 1; n <= NPC_TURN_ATTEMPTS; n++) {
      const controller = new AbortController();
      const message = n === 1 ? base.message : base.message + repairNote(lastError);
      try {
        const text = await attempt(chat, { templateId, variables: base.variables, history: base.history, message, signal: controller.signal, lang: input.context.lang }, input.onText);
        if (cloud) deps.budget?.charge("tokens", base.tokens + estimateTokens(text));
        const parsed = parseNpcTurnReply(text);
        if (parsed.ok) {
          const reply = dropStrayCorrection(dropGarbledSuggestions(parsed.reply, !needsReadings(input.context.lang)), input.playerText);
          return { ok: true, reply, attempts: n };
        }
        // Every rejected attempt is logged, including one a retry then fixes (the length helps
        // spot an answer the model's output cap cut off mid-JSON).
        warn(`ai: npc turn ${source} attempt ${n}/${NPC_TURN_ATTEMPTS} invalid (${text.length} chars)`, parsed.error);
        lastError = parsed.error;
        lastCause = parsed.error;
      } catch (error) {
        controller.abort();
        // A failed or aborted cloud call may still have been billed for its input.
        if (cloud) deps.budget?.charge("tokens", base.tokens);
        // Out of quota (or rate limited): a repair retry would fail the same way and spend another
        // request, and "say that again" would blame the player.
        if (isRateLimited(error)) return { ok: false, rateLimited: true, error };
        const tooLong = error instanceof TooLongError;
        const looping = tooLong && error.looping;
        warn(`ai: npc turn ${source} attempt ${n}/${NPC_TURN_ATTEMPTS} ${looping ? "looping" : tooLong ? "too long" : "failed"}`, error);
        lastError = looping ? "it got stuck repeating the same characters; write compact JSON and close every string" : tooLong ? "it was far too long; keep lines short" : "the call failed";
        lastCause = error;
        // An on-device answer that ran to the cap tends to do so again and costs another long
        // generation: go to the cloud instead. A loop caught early is cheap to retry on the device.
        if (tooLong && !looping && !cloud) break;
      }
    }
    return { ok: false, rateLimited: false, error: lastCause };
  }

  const canned: NpcTurnRunner["canned"] = (kind, ctx) => cannedLine(kind, ctx.lang, ctx.nativeLang);

  return {
    canned,
    async run(input) {
      const base = buildNpcTurnRequest(input.context, input.player, input.history, input.playerText, input.method);
      // Gemini Nano first when Chrome has it: free, private, and no cloud quota.
      if (deps.onDevice?.ready()) {
        const local = await attempts("on-device", deps.onDevice.chat, input, base);
        if (local.ok) return { ...local, source: "on-device" };
        warn("ai: on-device npc turn unusable, trying the cloud", local.error);
      }
      if (!deps.cloudEnabled) return { ok: false, reason: "unavailable", fallback: canned("busy", input.context) };
      const budget = deps.budget;
      if (budget && !(budget.allow("turns") && budget.allow("tokens"))) return { ok: false, reason: "unavailable", fallback: canned("busy", input.context) };
      budget?.charge("turns");
      const result = await attempts("cloud", deps.chat, input, base);
      if (result.ok) return { ...result, source: "cloud" };
      if (result.rateLimited) {
        warn("ai: npc turn rate limited or out of quota", result.error);
        return { ok: false, reason: "unavailable", fallback: canned("busy", input.context) };
      }
      warn(`ai: npc turn unusable after ${NPC_TURN_ATTEMPTS} attempts`, result.error);
      return { ok: false, reason: "failed", fallback: canned("retry", input.context) };
    },
  };
}

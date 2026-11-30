import { renderTemplateBody, splitDotprompt } from "../ai/dotprompt";
import type { AiJsonSchema } from "../ai/schemas";
import { getLanguage } from "../data/languages";
import { POS_TAGS } from "../language/tokens";
import { MAX_ACTIONS_PER_TURN } from "./actions";
import type { NpcTurnRequest } from "./prompt";
import { NPC_EMOTIONS, NPC_TURN_MAX_LINES, NPC_TURN_MAX_SUGGESTIONS } from "./reply";

/**
 * NPC turns on the player's own device (Chrome's Gemini Nano, through Firebase AI Logic in
 * `ONLY_ON_DEVICE` mode). On-device inference has no chat and no server prompt templates, only
 * single-turn prompts, so the client renders the same `npc-turn` template source itself and folds
 * the remembered exchanges into one prompt: the persona and rules, the conversation so far, then
 * the new player line (still quoted as `<player_text>` data). The answer is constrained by
 * `NPC_TURN_JSON_SCHEMA` and validated with `NpcTurnReplySchema` like a cloud answer, and its
 * actions stay a proposal the game server checks (architecture §6.1).
 */

const s = (): AiJsonSchema => ({ type: "string" });
const i = (): AiJsonSchema => ({ type: "integer" });
// Closed objects: without it, Nano copies the line shape into suggested replies (a `tokens` list
// and an `emotion` on each), which can double the answer's length.
const obj = (properties: Record<string, AiJsonSchema>, required: string[]): AiJsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/**
 * Most tokens per line in the on-device constraint: the longest line asked for is 30 words (C1+,
 * `maxWordsPerLine`) plus punctuation. Tighter than `TOKEN_LIMITS.tokens`, which bounds any source.
 */
export const ON_DEVICE_MAX_TOKENS_PER_LINE = 40;

/**
 * The token gloss, described in the constraint (Chrome shows the schema to the model): without it,
 * Gemini Nano often filled `gloss` with part-of-speech names ("conjunction, adjective").
 */
export const ON_DEVICE_GLOSS_DESCRIPTION = "What this word means, in 1-3 words of the player's native language (never its part of speech)";

/** Whether answers in this target language carry a `reading` (non-Latin scripts, as `scriptNote`). */
export function needsReadings(targetLang: string): boolean {
  return (getLanguage(targetLang)?.romanization ?? null) !== null;
}

/**
 * The `npc-turn` template's output schema as plain JSON Schema (the on-device `responseConstraint`).
 * Every array is bounded: without `minItems`, Gemini Nano answers `"tokens": []` for every line
 * (and the whole turn fails validation); without `maxItems`, it can loop on a list until the
 * answer passes `NPC_TURN_MAX_OUTPUT_CHARS` and is aborted.
 *
 * `readings: false` (Latin-script targets) leaves out every `reading` and `romanized`: Nano filled
 * them with a copy of the word anyway, which made the answer longer and slower for nothing. The
 * on-device schema never asks for `ttsTags` (TTS reads the line text instead, `ttsTranscript`).
 *
 * No `translation` either, for lines or suggested replies: every Nano decoding loop seen in Chrome
 * was inside one (a translation that drifted into another language and repeated), and the player
 * asks for a translation with the 🌐 button when they want one.
 */
export function npcTurnJsonSchema({ readings }: { readings: boolean }): AiJsonSchema {
  const reading = (): Record<string, AiJsonSchema> => (readings ? { reading: s() } : {});
  return obj(
    {
      lines: {
        type: "array",
        minItems: 1,
        maxItems: NPC_TURN_MAX_LINES,
        items: obj(
          {
            text: s(),
            ...reading(),
            emotion: { type: "string", enum: [...NPC_EMOTIONS] },
            tokens: {
              type: "array",
              minItems: 1,
              maxItems: ON_DEVICE_MAX_TOKENS_PER_LINE,
              items: obj(
                {
                  surface: s(),
                  lemma: s(),
                  ...(readings ? { reading: s(), romanized: s() } : {}),
                  // Before the gloss, so the part of speech has its own place.
                  pos: { type: "string", enum: [...POS_TAGS] },
                  gloss: { type: "string", description: ON_DEVICE_GLOSS_DESCRIPTION },
                },
                ["surface", "gloss"],
              ),
            },
          },
          ["text", "tokens"],
        ),
      },
      suggestedReplies: {
        type: "array",
        description: "What the player could say back to the NPC next, in the player's voice (never the NPC's)",
        maxItems: NPC_TURN_MAX_SUGGESTIONS,
        // Latin scripts: plain strings. As `{text}` objects, Nano kept trying to add a translation
        // after the text and looped when the closed object refused it (2/9 answers lost in an A/B
        // run in Chrome; 0/9 as strings, and shorter answers).
        items: readings ? obj({ text: s(), reading: s() }, ["text"]) : s(),
      },
      correction: obj({ original: s(), better: s(), note: s() }, []),
      teach: obj({ phrase: s(), ...reading(), meaning: s() }, ["phrase"]),
      actions: {
        type: "array",
        maxItems: MAX_ACTIONS_PER_TURN,
        items: obj({ type: s(), itemId: s(), qty: i(), price: i(), questId: s(), recipeId: s(), pct: i(), delta: i() }, ["type"]),
      },
    },
    ["lines", "suggestedReplies", "actions"],
  );
}

/** The full on-device schema (non-Latin scripts). */
export const NPC_TURN_JSON_SCHEMA: AiJsonSchema = npcTurnJsonSchema({ readings: true });

/** The conversation so far as plain text, after the system prompt (the template's `{{history}}`). */
export function onDeviceHistory(history: NpcTurnRequest["history"], npcName: string): string {
  if (history.length === 0) return "";
  const lines = history.map((h) => (h.role === "user" ? `Player: ${h.text}` : `${npcName}: ${h.text}`));
  return `# Conversation so far\n${lines.join("\n")}\n`;
}

/**
 * The single on-device prompt for one NPC turn: the rendered `npc-turn` template body (one persona,
 * the context, the rules), the history, then the new player message.
 */
export function buildOnDeviceNpcTurnPrompt(templateSource: string, request: Pick<NpcTurnRequest, "variables" | "history" | "message">): string {
  const { body } = splitDotprompt(templateSource);
  const npcName = String(request.variables.npc_name ?? "NPC");
  const system = renderTemplateBody(body, request.variables, { history: onDeviceHistory(request.history, npcName) })
    // Role markers mean nothing in a single prompt.
    .replace(/^\[(system|user)\]\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `${system}\n\n# The player's new message\n${request.message}\n\n${ON_DEVICE_TURN_RULES}\n\nAnswer as ${npcName} with ONLY the JSON object. ${ON_DEVICE_COMPACT_JSON}`;
}

/**
 * Nano pretty-prints JSON unless told otherwise: in tests in Chrome, 40–46 % of an answer was
 * indentation, which counts towards `NPC_TURN_MAX_OUTPUT_CHARS` and makes the turn slower.
 */
export const ON_DEVICE_COMPACT_JSON = "Write it as compact JSON on a single line, with no indentation or line breaks.";

/**
 * Reminders right before the answer, for what Gemini Nano got wrong in a 20-turn test in Chrome:
 * an `offer` on almost every turn ("yes", "haha", small talk), corrections of its own lines or of
 * earlier turns, and lines that echoed the player or repeated its previous line word for word.
 * This wording measured best of those tried (an A/B run in Chrome): no invalid answers, the real
 * mistake corrected, shorter answers. Naming `offer` in a "never" rule made Nano offer more.
 */
export const ON_DEVICE_TURN_RULES = [
  "# For this answer",
  "- Answer the player's new message with new words. Do not repeat the player's words or a line you already said.",
  "- If the player's new message has a grammar mistake, model the right form in your line and add `correction` for it. If it has none, leave `correction` out; never correct your own lines.",
  "- `actions` is usually []. Propose a sale only when the player's new message asks to buy something or asks for a price.",
].join("\n");

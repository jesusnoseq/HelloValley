import { renderTemplateBody, splitDotprompt } from "../ai/dotprompt";
import type { AiJsonSchema } from "../ai/schemas";
import { POS_TAGS, TOKEN_LIMITS } from "../language/tokens";
import type { NpcTurnRequest } from "./prompt";
import { NPC_EMOTIONS, NPC_TURN_MAX_LINES } from "./reply";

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
const obj = (properties: Record<string, AiJsonSchema>, required: string[]): AiJsonSchema => ({ type: "object", properties, required });

/**
 * The `npc-turn` template's output schema as plain JSON Schema (the on-device `responseConstraint`).
 * The array bounds match `NpcTurnReplySchema`: without `minItems`, Gemini Nano answers
 * `"tokens": []` for every line, and the whole turn fails validation and falls back to the cloud.
 */
export const NPC_TURN_JSON_SCHEMA: AiJsonSchema = obj(
  {
    lines: {
      type: "array",
      minItems: 1,
      maxItems: NPC_TURN_MAX_LINES,
      items: obj(
        {
          text: s(),
          reading: s(),
          translation: s(),
          emotion: { type: "string", enum: [...NPC_EMOTIONS] },
          ttsTags: s(),
          tokens: {
            type: "array",
            minItems: 1,
            maxItems: TOKEN_LIMITS.tokens,
            items: obj({ surface: s(), lemma: s(), reading: s(), romanized: s(), gloss: s(), pos: { type: "string", enum: [...POS_TAGS] } }, ["surface", "gloss"]),
          },
        },
        ["text", "translation", "tokens"],
      ),
    },
    suggestedReplies: {
      type: "array",
      description: "What the player could say back to the NPC next, in the player's voice (never the NPC's)",
      items: obj({ text: s(), reading: s(), translation: s() }, ["text", "translation"]),
    },
    correction: obj({ original: s(), better: s(), note: s() }, []),
    teach: obj({ phrase: s(), reading: s(), meaning: s() }, ["phrase"]),
    actions: {
      type: "array",
      items: obj({ type: s(), itemId: s(), qty: i(), price: i(), questId: s(), recipeId: s(), pct: i(), delta: i() }, ["type"]),
    },
  },
  ["lines", "suggestedReplies", "actions"],
);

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
  return `${system}\n\n# The player's new message\n${request.message}\n\nAnswer as ${npcName} with ONLY the JSON object.`;
}

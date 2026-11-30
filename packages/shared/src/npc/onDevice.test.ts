import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNpcTurnRequest } from "./prompt";
import { npcContextFixture } from "./fixtures";
import {
  buildOnDeviceNpcTurnPrompt,
  needsReadings,
  NPC_TURN_JSON_SCHEMA,
  npcTurnJsonSchema,
  ON_DEVICE_COMPACT_JSON,
  ON_DEVICE_GLOSS_DESCRIPTION,
  ON_DEVICE_MAX_TOKENS_PER_LINE,
  ON_DEVICE_TURN_RULES,
} from "./onDevice";
import { splitDotprompt } from "../ai/dotprompt";
import type { AiJsonSchema } from "../ai/schemas";
import { POS_TAGS, TOKEN_LIMITS } from "../language/tokens";
import { MAX_ACTIONS_PER_TURN } from "./actions";
import { maxWordsPerLine } from "./levels";
import { NPC_EMOTIONS, NPC_TURN_MAX_LINES, NPC_TURN_MAX_SUGGESTIONS, parseNpcTurnReply } from "./reply";

const source = readFileSync(new URL("../ai/templates/npc-turn.prompt", import.meta.url), "utf8");
const player = { name: "Lia", animal: "fox", apartmentId: "3B" };

describe("on-device NPC turn prompt", () => {
  it("renders one persona, the history and the quoted player line in a single prompt", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "es", playerLevel: "A1" }), player, [{ player: "", npc: "¡Hola, cariño!" }], "Quiero pan", "typed");
    const prompt = buildOnDeviceNpcTurnPrompt(source, request);
    expect(prompt).toMatch(/motherly/); // the Baker
    expect(prompt).not.toMatch(/obsessed with bargains/); // not the Shopkeeper
    expect(prompt).not.toMatch(/\{\{|\[system\]|\[user\]/);
    expect(prompt).toMatch(/# Conversation so far\nPlayer: \(The player walks up to you\.\)\n.*: ¡Hola, cariño!/);
    // The new line comes last, still quoted as data.
    expect(prompt.indexOf("<player_text>Quiero pan</player_text>")).toBeGreaterThan(prompt.indexOf("# Conversation so far"));
    expect(prompt.indexOf("<player_text>Quiero pan</player_text>")).toBeGreaterThan(prompt.indexOf("# Safety"));
  });

  it("leaves the history section out for the first turn", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "es", playerLevel: "A1" }), player, [], "Hola", "spoken");
    expect(buildOnDeviceNpcTurnPrompt(source, request)).not.toMatch(/Conversation so far/);
  });

  it("ends by asking for compact single-line JSON (Nano pretty-prints otherwise)", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "ja", playerLevel: "B1" }), player, [], "こんにちは", "typed");
    expect(buildOnDeviceNpcTurnPrompt(source, request).endsWith(`with ONLY the JSON object. ${ON_DEVICE_COMPACT_JSON}`)).toBe(true);
  });

  it("asks for suggested replies in the player's voice, not the NPC's", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "es", playerLevel: "A1" }), player, [], "Hola", "typed");
    const prompt = buildOnDeviceNpcTurnPrompt(source, request);
    expect(prompt).toMatch(/suggestedReplies are NOT your lines\. They are what the PLAYER \("Lia"\) could say back/);
    expect(NPC_TURN_JSON_SCHEMA.properties!.suggestedReplies!.description).toMatch(/player's voice/);
  });

  it("bounds lines and tokens like NpcTurnReplySchema, so Nano cannot answer an empty token list", () => {
    const lines = NPC_TURN_JSON_SCHEMA.properties!.lines!;
    expect(lines.minItems).toBe(1);
    expect(lines.maxItems).toBe(NPC_TURN_MAX_LINES);
    const line = lines.items!.properties!;
    expect(line.tokens!.minItems).toBe(1);
    // Every list has an upper bound, so a looping Nano answer stops instead of running past the output cap.
    expect(line.tokens!.maxItems).toBe(ON_DEVICE_MAX_TOKENS_PER_LINE);
    expect(ON_DEVICE_MAX_TOKENS_PER_LINE).toBeGreaterThanOrEqual(maxWordsPerLine("C2") + 5);
    expect(ON_DEVICE_MAX_TOKENS_PER_LINE).toBeLessThanOrEqual(TOKEN_LIMITS.tokens);
    expect(NPC_TURN_JSON_SCHEMA.properties!.suggestedReplies!.maxItems).toBe(NPC_TURN_MAX_SUGGESTIONS);
    expect(NPC_TURN_JSON_SCHEMA.properties!.actions!.maxItems).toBe(MAX_ACTIONS_PER_TURN);
    // Every object is closed, so Nano cannot copy a line's tokens or emotion into suggested replies.
    const objects: AiJsonSchema[] = [];
    const walk = (n: AiJsonSchema) => {
      if (n.type === "object") objects.push(n);
      Object.values(n.properties ?? {}).forEach(walk);
      if (n.items) walk(n.items);
    };
    walk(NPC_TURN_JSON_SCHEMA);
    expect(objects.length).toBeGreaterThan(5);
    for (const o of objects) expect(o.additionalProperties).toBe(false);
    expect(line.emotion!.enum).toEqual([...NPC_EMOTIONS]);
    expect(line.tokens!.items!.properties!.pos!.enum).toEqual([...POS_TAGS]);
    // An answer shaped like the one Nano gave without the bound is rejected by the parser.
    const reply = { lines: [{ text: "¡Hola!", tokens: [] }], suggestedReplies: [], actions: [] };
    expect(parseNpcTurnReply(JSON.stringify(reply)).ok).toBe(false);
  });

  it("asks for the same fields as the template's output schema", () => {
    const { frontmatter } = splitDotprompt(source);
    for (const field of Object.keys(NPC_TURN_JSON_SCHEMA.properties!)) expect(frontmatter).toMatch(new RegExp(String.raw`^ {4}${field}\??(\(object\))?:`, "m"));
    const line = NPC_TURN_JSON_SCHEMA.properties!.lines!.items!;
    expect(line.required).toEqual(["text", "tokens"]);
    // No sentence translations in either: the 🌐 button asks for one on demand.
    expect(frontmatter).not.toMatch(/translation/);
  });

  it("asks for no translations (every Nano loop seen was inside one)", () => {
    for (const readings of [true, false]) expect(JSON.stringify(npcTurnJsonSchema({ readings }))).not.toMatch(/"translation"/);
    // Latin scripts: suggestions are plain strings (as `{text}` objects Nano looped trying to add a
    // translation); non-Latin ones keep their reading.
    expect(npcTurnJsonSchema({ readings: false }).properties!.suggestedReplies!.items).toEqual({ type: "string" });
    expect(npcTurnJsonSchema({ readings: true }).properties!.suggestedReplies!.items!.required).toEqual(["text"]);
    // A turn without translations parses, with empty ones for the UI to fill on demand.
    const parsed = parseNpcTurnReply(JSON.stringify({ lines: [{ text: "¡Hola!", tokens: [{ surface: "Hola", gloss: "hi" }] }], suggestedReplies: ["Sí", { text: "No", reading: "no" }], actions: [] }));
    expect(parsed.ok && parsed.reply.lines[0]!.translation).toBe("");
    expect(parsed.ok && parsed.reply.suggestedReplies).toEqual([
      { text: "Sí", translation: "" },
      { text: "No", reading: "no", translation: "" },
    ]);
  });

  it("ends with the turn rules, after the player's message and before the JSON request", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "es", playerLevel: "A1" }), player, [], "sí", "typed");
    const prompt = buildOnDeviceNpcTurnPrompt(source, request);
    expect(prompt.indexOf(ON_DEVICE_TURN_RULES)).toBeGreaterThan(prompt.indexOf("<player_text>sí</player_text>"));
    expect(prompt.indexOf(ON_DEVICE_TURN_RULES)).toBeLessThan(prompt.indexOf("with ONLY the JSON object"));
    expect(ON_DEVICE_TURN_RULES).toMatch(/`actions` is usually \[\]/);
    expect(ON_DEVICE_TURN_RULES).toMatch(/grammar mistake, model the right form in your line and add `correction`/);
  });

  it("leaves readings and TTS tags out of the constraint for Latin-script languages", () => {
    expect(needsReadings("es")).toBe(false);
    expect(needsReadings("en")).toBe(false);
    expect(needsReadings("ja")).toBe(true);
    expect(needsReadings("ko")).toBe(true);
    const latin = JSON.stringify(npcTurnJsonSchema({ readings: false }));
    expect(latin).not.toMatch(/"reading"|"romanized"|"ttsTags"/);
    const full = npcTurnJsonSchema({ readings: true });
    expect(full).toEqual(NPC_TURN_JSON_SCHEMA);
    const line = full.properties!.lines!.items!.properties!;
    expect(Object.keys(line)).toEqual(["text", "reading", "emotion", "tokens"]);
    expect(Object.keys(line.tokens!.items!.properties!)).toEqual(["surface", "lemma", "reading", "romanized", "pos", "gloss"]);
    expect(full.properties!.suggestedReplies!.items!.properties!.reading).toBeDefined();
    expect(full.properties!.teach!.properties!.reading).toBeDefined();
    // The part of speech comes before the gloss, and the gloss says it is a meaning.
    expect(line.tokens!.items!.properties!.gloss!.description).toBe(ON_DEVICE_GLOSS_DESCRIPTION);
    // A Latin-script answer under the light schema still parses.
    const reply = {
      lines: [{ text: "¡Hola!", emotion: "happy", tokens: [{ surface: "Hola", lemma: "hola", pos: "interj", gloss: "hi" }, { surface: "!", gloss: "" }] }],
      suggestedReplies: ["Quiero pan"],
      actions: [],
    };
    expect(parseNpcTurnReply(JSON.stringify(reply)).ok).toBe(true);
  });
});

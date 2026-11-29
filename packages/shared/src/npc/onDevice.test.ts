import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNpcTurnRequest } from "./prompt";
import { npcContextFixture } from "./fixtures";
import { buildOnDeviceNpcTurnPrompt, NPC_TURN_JSON_SCHEMA } from "./onDevice";
import { splitDotprompt } from "../ai/dotprompt";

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

  it("asks for suggested replies in the player's voice, not the NPC's", () => {
    const request = buildNpcTurnRequest(npcContextFixture({ lang: "es", playerLevel: "A1" }), player, [], "Hola", "typed");
    const prompt = buildOnDeviceNpcTurnPrompt(source, request);
    expect(prompt).toMatch(/suggestedReplies are NOT your lines\. They are what the PLAYER \("Lia"\) could say back/);
    expect(NPC_TURN_JSON_SCHEMA.properties!.suggestedReplies!.description).toMatch(/player's voice/);
  });

  it("asks for the same fields as the template's output schema", () => {
    const { frontmatter } = splitDotprompt(source);
    for (const field of Object.keys(NPC_TURN_JSON_SCHEMA.properties!)) expect(frontmatter).toMatch(new RegExp(String.raw`^ {4}${field}\??(\(object\))?:`, "m"));
    const line = NPC_TURN_JSON_SCHEMA.properties!.lines!.items!;
    expect(line.required).toEqual(["text", "translation", "tokens"]);
  });
});

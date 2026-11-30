import { describe, expect, it, vi } from "vitest";
import { BAKER_ES_A1_REPLY, BAKER_JA_B2_REPLY, npcContextFixture } from "../../../shared/src/npc/fixtures";
import { NPC_TURN_MAX_OUTPUT_CHARS, PROMPT_TEMPLATE_IDS } from "@hellovalley/shared";
import { createNpcTurnRunner, isRateLimited, type TemplateChatPort, type TemplateChatRequest } from "./templates";

/**
 * NPC turns with a mocked model (build plan M21 acceptance): the Baker in Spanish at A1 and in
 * Japanese at B2 offering bread, streamed text, malformed answers repaired or falling back.
 */

const player = { name: "Lia", animal: "fox", apartmentId: "3B" };

/** A model that answers each call with the next script entry, streamed in small chunks. */
function scripted(answers: (string | Error)[]): { port: TemplateChatPort; calls: TemplateChatRequest[] } {
  const calls: TemplateChatRequest[] = [];
  const port: TemplateChatPort = (request) => {
    calls.push(request);
    const answer = answers[calls.length - 1] ?? new Error("no more answers");
    return (async function* () {
      if (answer instanceof Error) throw answer;
      for (let i = 0; i < answer.length; i += 17) yield answer.slice(i, i + 17);
    })();
  };
  return { port, calls };
}

/** A long answer that is not a loop: distinct words, past the output cap. */
const runaway = () => Array.from({ length: NPC_TURN_MAX_OUTPUT_CHARS / 4 }, (_, i) => `w${i} `).join("");

const input = (lang: "es" | "ja", playerLevel: "A1" | "B2", playerText: string) => ({
  context: npcContextFixture({ lang, playerLevel }),
  player,
  history: [],
  playerText,
  method: "typed" as const,
});

describe("NPC turn runner", () => {
  it("talks to the Baker in Spanish at A1 and gets an offer for bread", async () => {
    const { port, calls } = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const runner = createNpcTurnRunner({ chat: port, cloudEnabled: true });
    const streamed: string[][] = [];
    const result = await runner.run({ ...input("es", "A1", "Quiero pan, por favor."), onText: (l) => streamed.push(l) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reply.lines[0]!.text).toBe("¡Sí, cariño! Pan, cinco monedas.");
    expect(result.reply.actions).toEqual([{ type: "offer", itemId: "bread", qty: 1, price: 1 }]);
    expect(result.attempts).toBe(1);
    // The line showed while the rest of the answer was still streaming.
    expect(streamed).toEqual([["¡Sí, cariño! Pan, cinco monedas."]]);
    const call = calls[0]!;
    expect(call.templateId).toBe(PROMPT_TEMPLATE_IDS.npcTurn);
    expect(call.variables).toMatchObject({ target: "Spanish", effective_level: "A1", num_suggestions: 3, is_baker: true });
    expect(call.message).toBe("<player_text>Quiero pan, por favor.</player_text>\nInput method: typed");
  });

  it("passes the target language to the port and drops garbled suggestions", async () => {
    const suggestions = BAKER_ES_A1_REPLY.suggestedReplies ?? [];
    const garbled = { ...BAKER_ES_A1_REPLY, suggestedReplies: [{ text: "¿Y el r洋e pan?", translation: "And the bread?" }, ...suggestions] };
    const { port, calls } = scripted([JSON.stringify(garbled)]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true }).run(input("es", "A1", "pan"));
    expect(calls[0]!.lang).toBe("es");
    expect(result.ok && result.reply.suggestedReplies.map((r) => r.text)).toEqual(suggestions.map((r) => (typeof r === "string" ? r : r.text)));
  });

  it("reads the active template id on every turn (build plan M38: Remote Config)", async () => {
    const { port, calls } = scripted([JSON.stringify(BAKER_ES_A1_REPLY), JSON.stringify(BAKER_ES_A1_REPLY)]);
    let active = "npc-turn-v1-0-0";
    const runner = createNpcTurnRunner({ chat: port, cloudEnabled: true, templateId: () => active });
    await runner.run(input("es", "A1", "Hola"));
    active = "npc-turn-v1-1-0";
    await runner.run(input("es", "A1", "Hola"));
    expect(calls.map((c) => c.templateId)).toEqual(["npc-turn-v1-0-0", "npc-turn-v1-1-0"]);
  });

  it("talks to the Baker in Japanese at B2 (effective B1) with readings", async () => {
    const { port, calls } = scripted([JSON.stringify(BAKER_JA_B2_REPLY)]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true }).run(input("ja", "B2", "パンをください。"));
    expect(result.ok && result.reply.lines[0]!.reading).toMatch(/yakitate/);
    expect(result.ok && result.reply.actions[0]).toMatchObject({ type: "offer", itemId: "bread" });
    expect(calls[0]!.variables).toMatchObject({ target: "Japanese", effective_level: "B1", max_words_per_line: 16 });
  });

  it("repairs a fenced answer with chatter locally, without a second call", async () => {
    const { port, calls } = scripted(["Here you go!\n```json\n" + JSON.stringify(BAKER_ES_A1_REPLY) + "\n```"]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true }).run(input("es", "A1", "pan"));
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("retries once with a repair note when the answer has the wrong shape", async () => {
    const warn = vi.fn();
    const bad = '{"lines":[{"text":"Hola"}]}';
    const { port, calls } = scripted([bad, JSON.stringify(BAKER_ES_A1_REPLY)]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true, warn }).run(input("es", "A1", "pan"));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    // The rejected first attempt is logged with its reason, even though the retry worked.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`ai: npc turn cloud attempt 1/2 invalid (${bad.length} chars)`, expect.stringMatching(/^lines\.0\./));
    expect(calls[1]!.message).toMatch(/^<player_text>pan<\/player_text>\nInput method: typed\n\n\(Your previous answer to this message could not be used: lines\.0\./);
    // The repair note is outside the quoted player text.
    expect(calls[1]!.message.indexOf("</player_text>")).toBeLessThan(calls[1]!.message.indexOf("could not be used"));
  });

  it("falls back to a canned line when both attempts fail (and the turn id stays unused)", async () => {
    const warn = vi.fn();
    const { port, calls } = scripted(["not json at all", new Error("503")]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true, warn }).run(input("es", "A1", "pan"));
    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("failed");
    expect(result.fallback?.text).toMatch(/Puedes repetirlo/);
    expect(warn).toHaveBeenCalled();
  });

  it("stops reading an answer past the per-turn output cap", async () => {
    const { port, calls } = scripted([runaway(), JSON.stringify(BAKER_JA_B2_REPLY)]);
    const warn = vi.fn();
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true, warn }).run(input("ja", "B2", "パン"));
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(warn).toHaveBeenCalledWith(
      "ai: npc turn cloud attempt 1/2 too long",
      expect.objectContaining({ message: expect.stringMatching(new RegExp(`^answer longer than ${NPC_TURN_MAX_OUTPUT_CHARS} characters, ending: …[\\s\\S]{300}$`)) }),
    );
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls[1]!.message).toMatch(/far too long/);
  });

  it("gives up at once with the busy line when the model is out of quota (no repair retry)", async () => {
    const quota = Object.assign(new Error("[429] You exceeded your current quota"), { customErrorData: { status: 429 } });
    const { port, calls } = scripted([quota, JSON.stringify(BAKER_ES_A1_REPLY)]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: true, warn: () => undefined }).run(input("es", "A1", "pan"));
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect(!result.ok && result.fallback?.text).toMatch(/Vuelve más tarde/);
  });

  it("recognises quota errors by status or message", () => {
    expect(isRateLimited({ customErrorData: { status: 429 } })).toBe(true);
    expect(isRateLimited(new Error("Quota exceeded: RESOURCE_EXHAUSTED"))).toBe(true);
    expect(isRateLimited(new Error("503"))).toBe(false);
    expect(isRateLimited(null)).toBe(false);
  });

  it("runs the turn on Gemini Nano when it is ready: no cloud call, no budget spent", async () => {
    const cloud = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const nano = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const budget = { allow: vi.fn(() => true), charge: vi.fn() };
    const runner = createNpcTurnRunner({ chat: cloud.port, cloudEnabled: true, budget, onDevice: { ready: () => true, chat: nano.port } });
    const result = await runner.run(input("es", "A1", "Quiero pan"));
    expect(result).toMatchObject({ ok: true, source: "on-device", attempts: 1 });
    expect(nano.calls[0]!.message).toBe("<player_text>Quiero pan</player_text>\nInput method: typed");
    expect(cloud.calls).toHaveLength(0);
    expect(budget.charge).not.toHaveBeenCalled();
  });

  it("falls back to the cloud template when the on-device answer stays unusable", async () => {
    const cloud = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const nano = scripted(["not json", new Error("nano crashed")]);
    const runner = createNpcTurnRunner({ chat: cloud.port, cloudEnabled: true, warn: () => undefined, onDevice: { ready: () => true, chat: nano.port } });
    const result = await runner.run(input("es", "A1", "pan"));
    expect(nano.calls).toHaveLength(2);
    expect(result).toMatchObject({ ok: true, source: "cloud", attempts: 1 });
  });

  it("goes to the cloud after one runaway on-device answer (no on-device retry)", async () => {
    const cloud = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const nano = scripted([runaway(), JSON.stringify(BAKER_ES_A1_REPLY)]);
    const warn = vi.fn();
    const runner = createNpcTurnRunner({ chat: cloud.port, cloudEnabled: true, warn, onDevice: { ready: () => true, chat: nano.port } });
    const result = await runner.run(input("es", "A1", "pan"));
    expect(nano.calls).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith("ai: npc turn on-device attempt 1/2 too long", expect.anything());
    expect(result).toMatchObject({ ok: true, source: "cloud", attempts: 1 });
  });

  it("stops a Nano answer stuck in a loop early and retries it on the device", async () => {
    const cloud = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    // What Nano produced in Chrome: a leaked control token, then whitespace until the output cap.
    const looping = JSON.stringify(BAKER_ES_A1_REPLY).slice(0, 200) + '<ctrl3348>"}],' + "  \n".repeat(4000);
    const nano = scripted([looping, JSON.stringify(BAKER_ES_A1_REPLY)]);
    const warn = vi.fn();
    const seen: number[] = [];
    const port: TemplateChatPort = (request) => {
      const stream = nano.port(request);
      return (async function* () {
        let n = 0;
        for await (const chunk of stream) {
          n += chunk.length;
          seen[nano.calls.length - 1] = n;
          yield chunk;
        }
      })();
    };
    const runner = createNpcTurnRunner({ chat: cloud.port, cloudEnabled: true, warn, onDevice: { ready: () => true, chat: port } });
    const result = await runner.run(input("es", "A1", "pan"));
    expect(result).toMatchObject({ ok: true, source: "on-device", attempts: 2 });
    expect(cloud.calls).toHaveLength(0);
    expect(nano.calls[0]!.signal.aborted).toBe(true);
    expect(seen[0]).toBeLessThan(400);
    expect(warn).toHaveBeenCalledWith("ai: npc turn on-device attempt 1/2 looping", expect.objectContaining({ message: expect.stringMatching(/^answer stuck repeating itself/) }));
    expect(nano.calls[1]!.message).toMatch(/stuck repeating/);
  });

  it("uses the cloud while Gemini Nano is not ready, and Nano alone without a cloud backend", async () => {
    const nano = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const cloud = scripted([JSON.stringify(BAKER_ES_A1_REPLY)]);
    const waiting = await createNpcTurnRunner({ chat: cloud.port, cloudEnabled: true, onDevice: { ready: () => false, chat: nano.port } }).run(input("es", "A1", "pan"));
    expect(waiting).toMatchObject({ ok: true, source: "cloud" });
    expect(nano.calls).toHaveLength(0);
    const offline = await createNpcTurnRunner({ chat: cloud.port, cloudEnabled: false, onDevice: { ready: () => true, chat: nano.port } }).run(input("es", "A1", "pan"));
    expect(offline).toMatchObject({ ok: true, source: "on-device" });
  });

  it("makes no call without a cloud backend and says the NPC is busy", async () => {
    const { port, calls } = scripted([]);
    const result = await createNpcTurnRunner({ chat: port, cloudEnabled: false }).run(input("ja", "B2", "パン"));
    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect(!result.ok && result.fallback?.text).toMatch(/忙しい/);
  });
});

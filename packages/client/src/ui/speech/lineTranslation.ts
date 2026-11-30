import { createContext, useCallback, useContext, useState } from "react";
import { lazyTranslator } from "../../ai/client";
import { createCachedTranslator, type Translator } from "../../ai/translate";

/**
 * On-demand translations of NPC lines and suggested replies (npc-runtime.md §5.2). NPC turns carry
 * no translation: generating one for every line made answers longer, and every Gemini Nano
 * decoding loop seen in Chrome was inside one. The 🌐 button asks for it instead, through the
 * hybrid translator (on-device first), cached per text and language. A line that already has a
 * translation (an opener, a canned line) shows it without a call.
 */

/** The shared translator for NPC text: one cache for the whole session. */
export const npcLineTranslator: Translator = createCachedTranslator(lazyTranslator);

/** The translator `useLineTranslation` calls (tests provide their own). */
export const LineTranslatorContext = createContext<Translator>(npcLineTranslator);

export type LineTranslation = { status: "idle" } | { status: "pending" } | { status: "done"; text: string } | { status: "unavailable" };

/** The cache key of a line: the same words in the same language share one translation. */
export const lineTranslationId = (from: string, text: string) => `npc\u0000${from}\u0000${text}`;

/**
 * A line's translation into `to`: `given` when the line has one, otherwise idle until `request()`
 * (the 🌐 click), then pending and done or unavailable. A failed request can be asked again.
 */
export function useLineTranslation(text: string, given: string, from: string, to: string): { translation: LineTranslation; request: () => void } {
  const translator = useContext(LineTranslatorContext);
  const key = lineTranslationId(from, text);
  const [result, setResult] = useState<{ key: string; value: LineTranslation } | null>(null);
  const translation: LineTranslation = given ? { status: "done", text: given } : result?.key === key ? result.value : { status: "idle" };
  const busy = translation.status === "pending" || translation.status === "done";
  const request = useCallback(() => {
    if (busy || !text.trim()) return;
    setResult({ key, value: { status: "pending" } });
    void translator.translate({ messageId: key, text, from, to }).then((r) =>
      setResult((current) => (current?.key === key ? { key, value: r.ok ? { status: "done", text: r.text } : { status: "unavailable" } } : current)),
    );
  }, [busy, translator, key, text, from, to]);
  return { translation, request };
}

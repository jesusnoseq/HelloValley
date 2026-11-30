import { type FormEvent, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type InputMethod,
  isRecipeId,
  lineText,
  type NpcContextMessage,
  type NpcId,
  parseQuestId,
  PLAYER_TEXT_MAX_LENGTH,
  requestedSuggestions,
  type ScriptCode,
  type ScriptMode,
  type SuggestedReply,
  type TokenizedLine,
} from "@hellovalley/shared";
import type { TtsSpeaker } from "../../ai/tts";
import { useLabelMap } from "../../labels/labelStore";
import { languageDisplayName } from "../../i18n/i18n";
import { useI18n } from "../../i18n/I18nProvider";
import type { MessageKey } from "../../i18n/messages.en";
import { type Card, type ConversationNotice, type ConversationState, type LogEntry, useConversation } from "../../state/conversationStore";
import { RecipeCard } from "../food/RecipeCard";
import { useSettings } from "../../settings/settingsStore";
import { GlobeIcon, MicIcon, SendIcon } from "../icons";
import { type LangInfo, langInfo, ScriptToggle, SpeechLine, useLineScript } from "../speech/SpeechBubble";
import { useLineTranslation } from "../speech/lineTranslation";
import { emitSaveWord } from "../speech/wordEvents";
import { VoiceControls } from "../speech/VoiceControls";
import type { VoicePlayer } from "../speech/voicePlayer";
import type { ConversationController } from "./controller";
import { formatHearts, formatHeartsDelta, itemName, NpcProfileCard } from "./NpcProfileCard";
import type { SpeechInput, SpeechSession } from "./speechInput";
import "./conversation.css";

export interface ConversationPanelProps {
  controller: ConversationController;
  /** NPC voices and playback (tests replace them). */
  tts?: TtsSpeaker;
  voice?: VoicePlayer;
  /** Browser speech recognition for the optional mic button. */
  speech?: SpeechInput;
  /** Script font loader for the bubble (tests replace it). */
  loadFont?: (script: ScriptCode) => Promise<void>;
}

export { itemName };

export function npcNameKey(npcId: NpcId): MessageKey {
  return `npc.name.${npcId}` as MessageKey;
}

function findLast<T>(list: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i]!)) return list[i];
  return undefined;
}

/**
 * The conversation panel (build plan M23, GDD §6.2, §8.1). A non-modal dialog at the bottom of
 * the screen: a scrolling thread of the whole talk (the NPC's lines with the M19 word glosses and
 * translation, the player's replies, and cards for what the server accepted, trades waiting for
 * Buy / No), the newest NPC line's voice (M22: replay, 0.75×), the script toggle in the header,
 * suggested replies by level with hover (and focus) translations, the reply box with an optional
 * mic, and the soft grammar chip before sending. The ♥ button in the header opens the
 * NPC profile card (build plan M24: hearts, friendship band, gifts).
 *
 * Keyboard: focus starts in the reply box; Enter sends; ↑ from an empty reply box goes to the
 * suggestions, where ← → ↑ ↓ move and Enter or Space picks; a new trade card takes focus (Enter
 * buys, Tab then Enter declines); Escape closes the grammar chip, otherwise says goodbye. Every
 * control is a real button or input, so Tab order and screen readers work as usual.
 */
export function ConversationPanel({ controller, tts, voice, speech, loadFont }: ConversationPanelProps) {
  // Settings (build plan M37): the microphone button can be turned off.
  const micButton = useSettings((s) => s.settings.micButton);
  const { t, locale } = useI18n();
  const store = controller.store;
  const state = useConversation((s) => s, store);
  const { phase, npcId, context } = state;
  const titleId = useId();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [text, setText] = useState("");
  const [method, setMethod] = useState<InputMethod>("typed");
  const [profileOpen, setProfileOpen] = useState(false);
  const profileId = useId();
  /** The suggestion text that was put into the box (starter / hint), to tell "suggested" from "typed". */
  const filledFrom = useRef<string | null>(null);

  const script = useLineScript(context?.lang ?? "en", loadFont);
  const name = npcId ? t(npcNameKey(npcId)) : "";
  const language = context ? languageDisplayName(context.lang, locale, context.lang) : "";
  const canType = phase === "open" || phase === "thinking";
  /** The NPC is answering: the line is not in yet, so its buttons wait (typing ahead still works). */
  const busy = phase === "thinking";

  // Focus the reply box when the player can talk, unless focus is already somewhere in the panel.
  useEffect(() => {
    if (!canType) return;
    const active = document.activeElement;
    if (!active || active === document.body || !panel.current?.contains(active)) input.current?.focus();
  }, [canType, phase]);

  const focusInput = () => void setTimeout(() => input.current?.focus(), 0);

  const fill = (value: string, from: string | null, how: InputMethod = "typed") => {
    setText(value);
    setMethod(how);
    filledFrom.current = from;
    controller.clearCheck();
    input.current?.focus();
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) return;
    const how: InputMethod = filledFrom.current !== null && text.trim() === filledFrom.current.trim() ? "suggested" : method;
    const result = await controller.submit(text, how);
    if (result === "sent") {
      setText("");
      setMethod("typed");
      filledFrom.current = null;
    }
  };

  const pickSuggestion = (s: SuggestedReply) => {
    if (state.style === "replies") {
      void controller.submit(s.text, "suggested");
      focusInput();
    } else {
      // A starter fragment (B2) or the 💡 hint (C1+): the player finishes it in the box.
      fill(s.text, s.text, "typed");
    }
  };

  const onPanelKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (state.check.status === "suggest") {
      controller.clearCheck();
      input.current?.focus();
      return;
    }
    controller.end();
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" && text === "") {
      const first = panel.current?.querySelector<HTMLButtonElement>(".hv-suggestion__pick");
      if (first) {
        e.preventDefault();
        e.stopPropagation();
        first.focus();
      }
    }
  };

  if (phase === "idle" || !npcId) return null;
  const newest = findLast(state.log, (e) => e.kind === "npc");
  // Build plan M29: the coffee's extra suggestion stays hidden until its button is pressed.
  const baseCount = context ? requestedSuggestions(context.effectiveLevel) : state.suggestions.length;
  const shownSuggestions = state.extraHint === "shown" ? state.suggestions : state.suggestions.slice(0, baseCount);
  const extraWaiting = state.extraHint === "available" && state.suggestions.length > baseCount;
  const showSuggestions = canType && shownSuggestions.length > 0 && (state.style !== "hint" || state.hintShown);

  return (
    <section ref={panel} className="hv-convo" role="dialog" aria-labelledby={titleId} onKeyDown={onPanelKeyDown}>
      <header className="hv-convo__header">
        <span className="hv-convo__avatar" aria-hidden="true">
          {name.slice(0, 1)}
        </span>
        <div className="hv-convo__who">
          <h2 id={titleId} className="hv-convo__title">
            {t("convo.title", { name })}
          </h2>
          {context ? <span className="hv-convo__lang">{language}</span> : null}
        </div>
        {context && script.toggle ? <ScriptToggle lang={context.lang} mode={script.mode} script={script.info.script} /> : null}
        {state.coins !== null ? <span className="hv-convo__coins">🪙 {t("convo.coins", { coins: String(state.coins) })}</span> : null}
        {context ? (
          <button
            type="button"
            className="hv-convo__hearts"
            aria-expanded={profileOpen}
            aria-controls={profileId}
            aria-label={t("convo.profile.open", { name, hearts: formatHearts(context.hearts, locale) })}
            onClick={() => setProfileOpen((o) => !o)}
          >
            ♥ {formatHearts(context.hearts, locale)}
          </button>
        ) : null}
        <button type="button" className="hv-convo__bye" onClick={() => controller.end()} aria-keyshortcuts="Escape">
          {t(phase === "unavailable" || phase === "ended" ? "convo.close" : "convo.goodbye")} <kbd>Esc</kbd>
        </button>
      </header>

      {context && profileOpen ? (
        <div id={profileId}>
          <NpcProfileCard context={context} name={name} controller={controller} gifting={state.gifting} canGive={phase === "open" || phase === "thinking" || phase === "ended"} busy={busy} />
        </div>
      ) : null}

      {phase === "unavailable" ? (
        <p role="alert" className="hv-convo__note">
          {noticeText(t, state.notice, name, language)}
        </p>
      ) : null}

      {phase === "starting" ? (
        <p role="status" className="hv-convo__status">
          {t("convo.starting", { name })}
        </p>
      ) : null}

      {context && (state.log.length > 0 || state.cards.length > 0 || phase === "thinking") ? (
        <Thread
          state={state}
          context={context}
          name={name}
          info={script.info}
          mode={script.mode}
          controller={controller}
          onCardDone={focusInput}
          {...(tts ? { tts } : {})}
          {...(voice ? { voice } : {})}
        />
      ) : null}

      {newest && newest.kind === "npc" && newest.teach ? (
        <p className="hv-convo__note">
          <span lang={context?.lang}>{t("convo.teach", { phrase: newest.teach.phrase })}</span>
          {newest.teach.meaning ? <span lang={context?.nativeLang}>({newest.teach.meaning})</span> : null}
          {canType ? (
            <button type="button" disabled={busy} onClick={() => fill(newest.teach!.phrase, newest.teach!.phrase)}>
              {t("convo.teach.use")}
            </button>
          ) : null}
        </p>
      ) : null}

      {phase !== "unavailable" && state.notice ? (
        <p role="status" className="hv-convo__note">
          {noticeText(t, state.notice, name, language)}
        </p>
      ) : null}

      {phase === "ended" ? (
        <p role="status" className="hv-convo__status">
          {t("convo.ended")}
        </p>
      ) : null}

      {canType ? (
        <>
          {state.style === "hint" && !state.hintShown && state.suggestions.length > 0 ? (
            <button type="button" className="hv-convo__hint" disabled={busy} onClick={() => controller.revealHint()}>
              {t("convo.hint.show")}
            </button>
          ) : null}
          {extraWaiting && phase === "open" ? (
            <button type="button" className="hv-convo__hint" onClick={() => controller.revealExtraHint()}>
              {t("convo.hint.extra")}
            </button>
          ) : null}
          {showSuggestions ? (
            <Suggestions
              suggestions={shownSuggestions}
              label={t(state.style === "replies" ? "convo.suggestions" : "convo.starter")}
              lang={context?.lang}
              nativeLang={context?.nativeLang}
              disabled={busy}
              onPick={pickSuggestion}
              onLeave={() => input.current?.focus()}
            />
          ) : null}
          <CheckChip state={state} controller={controller} onDone={() => (setText(""), setMethod("typed"), (filledFrom.current = null), focusInput())} />
          <form className="hv-convo__form" onSubmit={(e) => void submit(e)}>
            <input
              ref={input}
              aria-label={t("convo.input.label", { language })}
              placeholder={t("convo.input.placeholder", { language })}
              lang={context?.lang}
              value={text}
              maxLength={PLAYER_TEXT_MAX_LENGTH}
              autoComplete="off"
              onChange={(e) => {
                setText(e.target.value);
                if (e.target.value === "") setMethod("typed");
                controller.clearCheck();
              }}
              onKeyDown={onInputKeyDown}
            />
            {speech?.supported && context && micButton ? <MicButton speech={speech} lang={context.lang} onText={(heard) => fill(text ? `${text} ${heard}` : heard, null, "spoken")} /> : null}
            <button type="submit" className="hv-convo__send" aria-label={t("convo.send")} title={t("convo.send")} disabled={phase !== "open" || state.check.status === "checking" || !text.trim()}>
              <SendIcon />
            </button>
          </form>
          {state.check.status === "checking" ? (
            <p role="status" className="hv-convo__status">
              {t("convo.checking")}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

interface ThreadProps {
  state: ConversationState;
  context: NpcContextMessage;
  name: string;
  info: LangInfo;
  mode: ScriptMode;
  controller: ConversationController;
  tts?: TtsSpeaker;
  voice?: VoicePlayer;
  onCardDone: () => void;
}

type ThreadItem = { kind: "log"; entry: LogEntry } | { kind: "card"; card: Card };

const itemId = (item: ThreadItem) => (item.kind === "log" ? item.entry.id : item.card.id);

/**
 * The conversation as a thread (build plan M23, GDD §6.1–6.2): the NPC's lines on the left (the
 * M19 line pieces: word glosses, saving, translation), the player's on the right, and the cards
 * the server accepted where they happened (log entries and cards share one id counter). The
 * newest NPC line carries its voice controls (M22). The thread scrolls, so the panel keeps its
 * size however long the talk gets, and it follows new lines to the bottom.
 */
function Thread({ state, context, name, info, mode, controller, tts, voice, onCardDone }: ThreadProps) {
  const { t } = useI18n();
  const list = useRef<HTMLOListElement>(null);
  const { log, cards, phase, streaming } = state;
  const newest = findLast(log, (e) => e.kind === "npc");
  const items: ThreadItem[] = [...log.map((entry) => ({ kind: "log" as const, entry })), ...cards.map((card) => ({ kind: "card" as const, card }))].sort((a, b) => itemId(a) - itemId(b));
  const thinking = phase === "thinking";

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log.length, cards.length, thinking, streaming.length]);

  const source = `npc:${context.npcId}`;
  // Stable, so the memoized lines skip re-rendering (and re-reporting) on every keystroke.
  const noteTranslation = useCallback((line: TokenizedLine) => controller.noteTranslation(lineText(line, info.script)), [controller, info.script]);

  return (
    <ol ref={list} className="hv-convo__thread" data-script-mode={mode}>
      {items.map((item) => {
        if (item.kind === "card") {
          return (
            <li key={`c${item.card.id}`} className="hv-msg hv-msg--card">
              <CardView card={item.card} name={name} coins={state.coins} controller={controller} busy={thinking} onDone={onCardDone} />
            </li>
          );
        }
        const e = item.entry;
        if (e.kind === "player") {
          return (
            <li key={e.id} className="hv-msg hv-msg--player">
              <div className="hv-msg__bubble">
                <span className="hv-visually-hidden">{t("convo.you")}: </span>
                <span lang={e.native ? context.nativeLang : context.lang} dir="auto">
                  {e.text}
                </span>
              </div>
              {e.correction?.better ? (
                <p className="hv-msg__note">
                  <span>{t("convo.correction", { name, better: e.correction.better })}</span>
                  {e.correction.note ? <span lang={context.nativeLang}>{e.correction.note}</span> : null}
                </p>
              ) : null}
            </li>
          );
        }
        const isNewest = e === newest;
        return (
          <li key={e.id} className={`hv-msg hv-msg--npc${isNewest ? " hv-msg--newest" : ""}`}>
            <span className="hv-msg__avatar" aria-hidden="true" />
            <div className="hv-msg__bubble">
              <span className="hv-visually-hidden">{name}: </span>
              <SpeechLine line={e.line} info={info} mode={mode} nativeLang={context.nativeLang} source={source} onSave={emitSaveWord} onTranslationShown={noteTranslation} />
              {isNewest ? (
                <div className="hv-msg__tools">
                  <VoiceControls
                    line={{ npcId: context.npcId, lang: context.lang, level: context.effectiveLevel, text: e.line.text, ttsTags: e.line.ttsTags, emotion: e.line.emotion, seeded: e.seeded }}
                    tts={tts}
                    player={voice}
                  />
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
      {thinking ? (
        <li className="hv-msg hv-msg--npc">
          <span className="hv-msg__avatar" aria-hidden="true" />
          <div className="hv-msg__bubble hv-msg__bubble--thinking" role="status">
            {/* The dots stay until the whole turn is in (the streamed text may still change). */}
            {streaming.length ? <span lang={context.lang}>{streaming.join(" ")}</span> : null}
            <span className="hv-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="hv-visually-hidden">{t("convo.thinking", { name })}</span>
          </div>
        </li>
      ) : null}
    </ol>
  );
}

function noticeText(t: ReturnType<typeof useI18n>["t"], notice: ConversationNotice | null, name: string, language: string): string {
  if (!notice) return "";
  switch (notice.kind) {
    case "offline":
      return t("convo.notice.offline");
    case "retry":
      return t("convo.notice.retry", { name });
    case "busy":
      return t("convo.notice.busy", { name });
    case "native":
      return t("convo.notice.native", { name, language });
    case "refused":
      if (notice.reason === "too_far") return t("convo.notice.tooFar", { name });
      if (notice.reason === "daily_limit" || notice.reason === "turn_limit") return t("convo.notice.limit", { name });
      if (notice.reason === "rate") return t("convo.notice.rate");
      return t("convo.notice.refused", { name });
  }
}

function Suggestions({
  suggestions,
  label,
  lang,
  nativeLang,
  disabled,
  onPick,
  onLeave,
}: {
  suggestions: readonly SuggestedReply[];
  label: string;
  lang: string | undefined;
  nativeLang: string | undefined;
  disabled: boolean;
  onPick: (s: SuggestedReply) => void;
  onLeave: () => void;
}) {
  const { t } = useI18n();
  const group = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const buttons = [...(group.current?.querySelectorAll<HTMLButtonElement>(".hv-suggestion__pick") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    // Arrow keys stay in the panel (they also walk the player otherwise).
    e.preventDefault();
    e.stopPropagation();
    const next = at + step;
    if (next >= buttons.length) onLeave();
    else buttons[Math.max(0, next)]!.focus();
  };
  return (
    <div ref={group} role="group" aria-label={label} aria-describedby={hintId} className="hv-convo__suggestions" onKeyDown={onKeyDown}>
      <span id={hintId} className="hv-visually-hidden">
        {t("convo.suggestions.hint")}
      </span>
      {suggestions.map((s, i) => (
        <Suggestion key={`${i}:${s.text}`} suggestion={s} lang={lang} nativeLang={nativeLang} disabled={disabled} onPick={() => onPick(s)} />
      ))}
    </div>
  );
}

/**
 * One suggested reply: a click sends it. Hovering or focusing shows its reading (non-Latin
 * scripts); its translation is asked for only on a click of its 🌐 button (`useLineTranslation`).
 */
function Suggestion({ suggestion, lang, nativeLang, disabled, onPick }: { suggestion: SuggestedReply; lang: string | undefined; nativeLang: string | undefined; disabled: boolean; onPick: () => void }) {
  const { t } = useI18n();
  const tipId = useId();
  const [tip, setTip] = useState(false);
  const [open, setOpen] = useState(false);
  const canTranslate = lang !== undefined && nativeLang !== undefined;
  const { translation, request } = useLineTranslation(suggestion.text, suggestion.translation, lang ?? "", nativeLang ?? "");
  const showTip = open || (tip && suggestion.reading !== undefined);
  return (
    <span className="hv-suggestion" onPointerEnter={() => setTip(true)} onPointerLeave={() => setTip(false)}>
      <button
        type="button"
        className="hv-suggestion__pick"
        lang={lang}
        aria-disabled={disabled || undefined}
        aria-describedby={showTip ? tipId : undefined}
        onFocus={() => setTip(true)}
        onBlur={() => setTip(false)}
        onClick={() => {
          if (!disabled) onPick();
        }}
      >
        {suggestion.text}
      </button>
      {canTranslate ? (
        <button
          type="button"
          className="hv-suggestion__globe"
          aria-label={t("speech.translation.show")}
          aria-expanded={open}
          aria-controls={tipId}
          onClick={() => {
            if (!open) request();
            setOpen(!open);
          }}
        >
          <GlobeIcon />
        </button>
      ) : null}
      {showTip ? (
        <span role="tooltip" id={tipId} className="hv-suggestion__tip" aria-live="polite">
          {suggestion.reading ? (
            <span lang={lang ? langInfo(lang).latinTag : undefined}>
              {suggestion.reading}
              {open ? " · " : ""}
            </span>
          ) : null}
          {open ? (
            translation.status === "done" ? (
              <span lang={nativeLang}>{translation.text}</span>
            ) : (
              <span>{t(translation.status === "unavailable" ? "speech.translation.unavailable" : "speech.translation.pending")}</span>
            )
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function CheckChip({ state, controller, onDone }: { state: ConversationState; controller: ConversationController; onDone: () => void }) {
  const { t } = useI18n();
  const use = useRef<HTMLButtonElement>(null);
  const check = state.check;
  const showing = check.status === "suggest";
  useEffect(() => {
    if (showing) use.current?.focus();
  }, [showing]);
  if (check.status !== "suggest") return null;
  return (
    <div role="alert" className="hv-convo__note">
      <span lang={state.context?.lang}>{t("convo.check.better", { better: check.better })}</span>
      {check.note ? <span lang={state.context?.nativeLang}>{check.note}</span> : null}
      <button ref={use} type="button" onClick={() => (controller.useBetter(), onDone())}>
        {t("convo.check.use")}
      </button>
      <button type="button" onClick={() => (controller.sendAnyway(), onDone())}>
        {t("convo.check.sendAnyway")}
      </button>
    </div>
  );
}

function CardView({ card, name, coins, controller, busy, onDone }: { card: Card; name: string; coins: number | null; controller: ConversationController; busy: boolean; onDone: () => void }) {
  const { t, locale } = useI18n();
  const labels = useLabelMap(controller.store.getState().context?.lang ?? null);
  const accept = useRef<HTMLButtonElement>(null);
  const open = card.kind === "trade" && card.status === "open";
  // A new trade card takes focus, so a keyboard player can answer it at once.
  useEffect(() => {
    if (open) accept.current?.focus();
  }, [open]);
  if (card.kind === "gift") return <p className="hv-card">🎁 {t("convo.card.gift", { name, item: itemName(card.itemId, labels) })}</p>;
  if (card.kind === "quest") {
    // Build plan M30: the request's own card (with its notice) is in the quest log; here just its name.
    const template = parseQuestId(card.questId)?.templateId ?? card.questId;
    return <p className="hv-card">📜 {t("convo.card.quest", { name, quest: itemName(template, labels) })}</p>;
  }
  if (card.kind === "recipe") {
    // Build plan M29: the recipe card itself, written in the target language.
    const lang = controller.store.getState().context?.lang;
    return (
      <div className="hv-card">
        <p>📖 {t("convo.card.recipe", { name, recipe: itemName(card.recipeId, labels) })}</p>
        {lang && isRecipeId(card.recipeId) ? <RecipeCard recipeId={card.recipeId} lang={lang} /> : null}
      </div>
    );
  }
  if (card.kind === "given") {
    return (
      <p className="hv-card" role="status">
        🎁 {t(`convo.gift.${card.reaction}` as MessageKey, { name, item: itemName(card.itemId, labels) })}
        {card.delta !== 0 ? ` ${formatHeartsDelta(card.delta, locale)} ♥` : ""}
      </p>
    );
  }
  if (card.kind === "returned") {
    return (
      <p className="hv-card" role="status">
        ✨ {t(card.delta > 0 ? "convo.return.done" : "convo.return.again", { name, item: itemName(card.itemId, labels) })}
        {card.delta !== 0 ? ` ${formatHeartsDelta(card.delta, locale)} ♥` : ""}
      </p>
    );
  }
  if (card.kind === "returnFailed") {
    return (
      <p className="hv-card" role="status">
        ✨ {t(`convo.return.failed.${card.reason}` as MessageKey, { name, item: itemName(card.itemId, labels) })}
      </p>
    );
  }
  if (card.kind === "giftFailed") {
    return (
      <p className="hv-card" role="status">
        🎁 {t(`convo.gift.failed.${card.reason}` as MessageKey, { name, item: itemName(card.itemId, labels) })}
      </p>
    );
  }
  const { trade } = card;
  const kind = trade.kind;
  const answer = async (yes: boolean) => {
    await controller.confirm(card.id, yes);
    onDone();
  };
  let status = "";
  if (card.status === "sending") status = t("convo.trade.sending");
  else if (card.status === "done") status = t(kind === "offer" ? "convo.trade.done.offer" : "convo.trade.done.buy", { coins: String(coins ?? "") });
  else if (card.status === "declined") status = t("convo.trade.declined");
  else if (card.status === "failed") {
    const key = `convo.trade.failed.${card.reason ?? ""}` as MessageKey;
    status = ["insufficient_coins", "not_owned", "inventory_full"].includes(card.reason ?? "") ? t(key) : t("convo.trade.failed");
  }
  const label = t(kind === "offer" ? "convo.trade.offer" : "convo.trade.buy", { name, item: itemName(trade.itemId, labels), qty: String(trade.qty) });
  return (
    <div className="hv-card" role="group" aria-label={label}>
      <span className="hv-card__text">
        {kind === "offer" ? "🛒" : "💰"} {label} · 🪙 {t("convo.trade.price", { price: String(trade.price) })}
      </span>
      {card.status === "open" ? (
        <>
          <button ref={accept} type="button" disabled={busy} onClick={() => void answer(true)}>
            {t(kind === "offer" ? "convo.trade.accept.offer" : "convo.trade.accept.buy")}
          </button>
          <button type="button" disabled={busy} onClick={() => void answer(false)}>
            {t("convo.trade.decline")}
          </button>
        </>
      ) : (
        <span role="status">{status}</span>
      )}
    </div>
  );
}

function MicButton({ speech, lang, onText }: { speech: SpeechInput; lang: string; onText: (text: string) => void }) {
  const { t } = useI18n();
  const [session, setSession] = useState<SpeechSession | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => session?.stop(), [session]);
  const toggle = () => {
    if (session) {
      session.stop();
      return;
    }
    setFailed(false);
    let heard = false;
    const started = speech.listen(
      lang,
      (text) => {
        heard = true;
        onText(text);
      },
      () => {
        setSession(null);
        if (!heard) setFailed(true);
      },
    );
    setSession(started);
    if (!started) setFailed(true);
  };
  return (
    <>
      <button type="button" className="hv-convo__mic" aria-pressed={session !== null} aria-label={t(session ? "convo.mic.stop" : "convo.mic.start")} title={t(session ? "convo.mic.stop" : "convo.mic.start")} onClick={toggle}>
        <MicIcon />
      </button>
      {session ? (
        <span role="status" className="hv-visually-hidden">
          {t("convo.mic.listening")}
        </span>
      ) : null}
      {failed ? (
        <span role="status" className="hv-convo__status">
          {t("convo.mic.failed")}
        </span>
      ) : null}
    </>
  );
}

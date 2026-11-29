import { Html } from "@react-three/drei";
import { useEffect, useMemo, useState } from "react";
import { chat, type ChatLine, useChat } from "../net/chatSession";
import { bubbleLines, hasHover, nextBubbleExpiry } from "../ui/chat/chatView";
import { ChatWords } from "../ui/chat/ChatWords";
import { GlobeIcon } from "../ui/icons";
import "./bubbles.css";

/**
 * The chat bubble above an avatar (build plan M18, GDD §6.6): the speaker's last lines of the
 * past few seconds, each in the reader's target language, the newest one highlighted and older
 * ones faded, with a tail down to the speaker; the local player's own bubble is tinted blue.
 * Hovering a line shows the original as written plus its translation into the reader's native
 * language. A DOM overlay (drei `Html`), so it costs no draw calls and any script renders with
 * the system fonts. The avatar's name tag sits right below, so the bubble carries no name.
 * Build plan M25: words of a line shown in the reader's target language can be clicked and saved
 * to the notebook (source `chat`, ui/chat/ChatWords). The words are split with `Intl.Segmenter`
 * rather than the hybrid `gloss` task (a model call per chat line for every reader); the notebook
 * adds a short gloss when a word is saved. Word hover glosses and the script toggle on chat lines
 * (the M19 speech bubble pieces) have no milestone yet (pending.md, M25).
 */
/**
 * The `Html` wrapper's transform for a bubble: centred on the anchor horizontally, with the tail's
 * tip on it, so taller bubbles grow upward. drei's `center` prop sets its own transform but
 * `style` overrides it, so the centring has to live here.
 */
export const BUBBLE_ANCHOR = "translate3d(-50%, -100%, 0)";

export function ChatBubble({ sessionId, y }: { sessionId: string; y: number }) {
  const lines = useChat((s) => s.lines);
  const [now, setNow] = useState(() => Date.now());
  const shown = useMemo(() => bubbleLines(lines, sessionId, now), [lines, sessionId, now]);
  // The bubble re-renders when its oldest line expires (new lines always count as fresh).
  useEffect(() => {
    const wait = nextBubbleExpiry(shown, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setNow(Date.now()), wait + 20);
    return () => clearTimeout(timer);
  }, [shown]);
  if (shown.length === 0) return null;
  const own = shown[0]!.own;
  return (
    <Html position={[0, y, 0]} zIndexRange={[20, 0]} style={{ transform: BUBBLE_ANCHOR }}>
      <div className={own ? "hv-bubble hv-bubble--own" : "hv-bubble"}>
        <div className="hv-bubble__body">
          {shown.map((line, i) => (
            <BubbleLine key={line.id} line={line} newest={i === shown.length - 1} />
          ))}
        </div>
        <span className="hv-bubble__tail" aria-hidden="true" />
      </div>
    </Html>
  );
}

function BubbleLine({ line, newest }: { line: ChatLine; newest: boolean }) {
  const [hover, setHover] = useState(false);
  const pending = line.shown.status === "pending";
  const classes = ["hv-bubble__line", newest ? "hv-bubble__line--new" : "hv-bubble__line--old", pending ? "hv-bubble__line--pending" : ""].filter(Boolean).join(" ");
  return (
    <div
      className={classes}
      lang={line.shown.status === "translated" ? line.plan.shownLang : line.lang}
      onPointerEnter={() => {
        setHover(true);
        chat.requestHover(line.id);
      }}
      onPointerLeave={() => setHover(false)}
    >
      <span className="hv-bubble__text">
        <ChatWords line={line} />
      </span>
      {pending ? <span className="hv-bubble__shimmer" aria-hidden="true" /> : null}
      {hover && hasHover(line) ? <HoverDetails line={line} /> : null}
    </div>
  );
}

/** The original as written, plus the native-language translation when there is one. */
export function HoverDetails({ line }: { line: ChatLine }) {
  return (
    <div className="hv-bubble__tray">
      {line.shown.status === "translated" ? (
        <div>
          <span className="hv-bubble__lang">{line.lang.toUpperCase()}</span>
          <span lang={line.lang}>{line.original}</span>
        </div>
      ) : null}
      {line.hover.status === "ready" ? (
        <div className="hv-bubble__translation" lang={line.plan.hover?.translateTo ?? undefined}>
          <GlobeIcon size={13} />
          {line.hover.text}
        </div>
      ) : null}
      {line.hover.status === "pending" ? (
        <div className="hv-bubble__translation" aria-hidden="true">
          <GlobeIcon size={13} />…
        </div>
      ) : null}
    </div>
  );
}

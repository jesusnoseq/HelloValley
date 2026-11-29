import { useEffect, useState, type ReactNode } from "react";
import { TTS_SLOW_RATE } from "@hellovalley/shared";
import { lazyTts } from "../../ai/client";
import type { TtsClip, TtsLineRequest, TtsSpeaker } from "../../ai/tts";
import { useI18n } from "../../i18n/I18nProvider";
import { MutedIcon, SpeakerIcon, SpinnerIcon } from "../icons";
import { type VoicePlayer, voicePlayer } from "./voicePlayer";
import "./speech.css";

export interface VoiceControlsProps {
  /** The line as shown; its audio is requested only after the text is on screen. */
  line: TtsLineRequest;
  /** Plays the clip once when it arrives (GDD §6.1). */
  autoPlay?: boolean;
  /** TTS and playback (tests replace them). */
  tts?: TtsSpeaker;
  player?: VoicePlayer;
}

type VoiceState = { status: "loading" } | { status: "ready"; clip: TtsClip } | { status: "muted" };

/**
 * The NPC voice for one line (build plan M22, GDD §6.1): a replay button and a 0.75× button that
 * replays slower on the client (no new generation), or a muted badge when there is no audio. While
 * the clip loads, both buttons show disabled with a spinner; the text never waits for it. The
 * parent renders the text first; the clip is fetched in an effect, after that render is on
 * screen, and played once when it arrives.
 */
export function VoiceControls({ line, autoPlay = true, tts = lazyTts, player = voicePlayer() }: VoiceControlsProps) {
  const { t } = useI18n();
  const { npcId, lang, level, text, ttsTags, emotion, seeded } = line;
  const key = JSON.stringify([npcId, lang, level, text, ttsTags ?? "", emotion ?? "", seeded ?? false]);
  // The answer is stored with the line it belongs to, so a new line reads as loading at once.
  const [answer, setAnswer] = useState<{ key: string; state: VoiceState } | null>(null);
  const state: VoiceState = answer?.key === key ? answer.state : { status: "loading" };

  useEffect(() => {
    let cancelled = false;
    void tts.clip({ npcId, lang, level, text, ttsTags, emotion, seeded }).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setAnswer({ key, state: { status: "muted" } });
        return;
      }
      setAnswer({ key, state: { status: "ready", clip: result.clip } });
      // Autoplay can be refused (no user gesture yet): the replay button still works.
      if (autoPlay) void player.play(result.clip, 1).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [tts, player, autoPlay, key, npcId, lang, level, text, ttsTags, emotion, seeded]);

  if (state.status === "muted") {
    return (
      <span className="hv-voice hv-voice--muted" role="img" aria-label={t("speech.audio.unavailable")} title={t("speech.audio.unavailable")}>
        <MutedIcon />
      </span>
    );
  }
  // While loading, the same buttons are in place, disabled, so nothing moves when the clip arrives.
  const clip = state.status === "ready" ? state.clip : null;
  const play = (rate: number) => (clip ? () => void player.play(clip, rate).catch(() => undefined) : undefined);
  return (
    <span className={clip ? "hv-voice" : "hv-voice hv-voice--loading"} aria-busy={clip ? undefined : "true"}>
      <VoiceButton label={t(clip ? "speech.audio.replay" : "speech.audio.loading")} onClick={play(1)}>
        {clip ? <SpeakerIcon /> : <SpinnerIcon />}
      </VoiceButton>
      <VoiceButton label={t("speech.audio.slow")} onClick={play(TTS_SLOW_RATE)}>
        {TTS_SLOW_RATE}×
      </VoiceButton>
    </span>
  );
}

/** A voice button, disabled without `onClick` (while the clip loads). */
function VoiceButton({ label, onClick, children }: { label: string; onClick: (() => void) | undefined; children: ReactNode }) {
  return (
    <button type="button" className="hv-voice__button" disabled={!onClick} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

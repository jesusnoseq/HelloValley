import { useCallback, useEffect, useRef, useState } from "react";
import type { TtsLineRequest, TtsSpeaker } from "../../ai/tts";
import type { VoicePlayer } from "./voicePlayer";

export interface WordPlayback {
  /** The key of the word whose clip is being made, or null. */
  loading: string | null;
  /** Fetches the clip for `line` and plays it once it arrives; `key` names it for `loading`. */
  play(key: string, line: TtsLineRequest): void;
}

/**
 * On-click playback for a word (world labels, the notebook list). Generating a clip can take a
 * moment, so the button that asked shows a spinner until the clip plays (or fails). A newer
 * click takes over: only the last word asked for plays.
 */
export function useWordPlayback(tts: TtsSpeaker, player: VoicePlayer): WordPlayback {
  const [loading, setLoading] = useState<string | null>(null);
  const latest = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const play = useCallback(
    (key: string, line: TtsLineRequest) => {
      const request = ++latest.current;
      setLoading(key);
      void tts
        .clip(line)
        .then((r) => {
          if (request !== latest.current || !mounted.current) return;
          if (r.ok) player.play(r.clip, 1).catch(() => undefined);
        })
        .catch(() => undefined)
        .finally(() => {
          if (request === latest.current && mounted.current) setLoading(null);
        });
    },
    [tts, player],
  );

  return { loading, play };
}

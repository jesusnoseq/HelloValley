import { type CSSProperties, useEffect } from "react";
import { type AiStatus, clearJustReady, dismissNanoOffer, useAiStatus } from "../ai/availability";
import { startWarmUp } from "../ai/client";
import type { MessageKey } from "../i18n/i18n";
import { useI18n } from "../i18n/I18nProvider";

/** How long the "ready" message stays (ms, my number). */
export const AI_READY_CHIP_MS = 5000;

const chip: CSSProperties = {
  position: "fixed",
  right: 12,
  bottom: 12,
  zIndex: 30,
  maxWidth: "min(360px, calc(100vw - 24px))",
  padding: "6px 12px",
  borderRadius: 999,
  background: "rgba(255, 250, 240, 0.95)",
  color: "#3d3a44",
  font: "13px/1.35 system-ui, sans-serif",
  boxShadow: "0 2px 8px rgba(0, 0, 0, 0.18)",
  pointerEvents: "none",
};

const offerCard: CSSProperties = {
  ...chip,
  borderRadius: 12,
  padding: "10px 12px",
  pointerEvents: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const buttons: CSSProperties = { display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" };

/** What the chip says for a status, or null when it is hidden. `offer`: with Download / Not now buttons. */
export function aiChipMessage(s: AiStatus): { key: MessageKey; percent?: number; offer?: true } | null {
  if (s.onDevice === "downloading") {
    return s.progress === null ? { key: "ai.chip.downloading" } : { key: "ai.chip.progress", percent: Math.round(s.progress * 100) };
  }
  if (s.justReady) return { key: "ai.chip.ready" };
  if (s.onDevice === "downloadable" && s.progress === null && !s.offerDismissed) return { key: "ai.chip.offer", offer: true };
  return null;
}

/**
 * The on-device model chip (GDD §9.2 warm-up, architecture §5.2). When Chrome can run Gemini Nano
 * but has not downloaded it, it offers the download (the click is the user gesture the Prompt API
 * needs); then it shows the progress and a short "ready" note. Hidden otherwise: a browser without
 * on-device AI still gets the cloud, so there is nothing to say.
 */
export function AiStatusChip() {
  const { t } = useI18n();
  const status = useAiStatus((s) => s);
  const message = aiChipMessage(status);
  useEffect(() => {
    if (!status.justReady) return;
    const timer = setTimeout(clearJustReady, AI_READY_CHIP_MS);
    return () => clearTimeout(timer);
  }, [status.justReady]);
  if (!message) return null;
  if (message.offer) {
    return (
      <div style={offerCard} role="region" aria-label={t("ai.chip.offer.download")}>
        <span>{t(message.key)}</span>
        <div style={buttons}>
          <button type="button" onClick={dismissNanoOffer}>
            {t("ai.chip.offer.later")}
          </button>
          <button type="button" onClick={() => startWarmUp()}>
            {t("ai.chip.offer.download")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div style={chip} role="status" aria-live="polite">
      {message.percent === undefined ? t(message.key) : t(message.key, { percent: String(message.percent) })}
    </div>
  );
}

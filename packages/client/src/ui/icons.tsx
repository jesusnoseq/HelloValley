/**
 * Small line icons for the HUD (2 px stroke, `currentColor`), used in place of emoji so they
 * render the same on every system. Decorative: the button or element around them carries the label.
 */

const base = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export function GlobeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z" />
    </svg>
  );
}

export function SpeakerIcon({ size = 14 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size}>
      <path d="M4 10v4h4l5 4V6L8 10z" />
      <path d="M16.5 8.5a5 5 0 0 1 0 7" />
    </svg>
  );
}

export function MutedIcon({ size = 14 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size}>
      <path d="M4 10v4h4l5 4V6L8 10z" />
      <path d="M17 9l4 6M21 9l-4 6" />
    </svg>
  );
}

export function SendIcon({ size = 20 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2.2}>
      <path d="M5 12h13M13 6l6 6-6 6" />
    </svg>
  );
}

export function MicIcon({ size = 20 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

/** A loading spinner: a three-quarter ring that turns (`.hv-spin`, still under reduced motion). */
export function SpinnerIcon({ size = 14 }: { size?: number }) {
  return (
    <svg {...base} width={size} height={size} className="hv-spin">
      <path d="M12 3a9 9 0 1 1-9 9" />
    </svg>
  );
}

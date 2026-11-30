import { SAKURA_FUBUKI_STYLES, type StyleId } from "@hellovalley/shared";
import type { SakuraFubukiMode } from "../state/dioramaStore";

/**
 * How the sakura fubuki (shared/world/sakuraFubuki.ts) looks: pure numbers, no three.js. The
 * weather driver eases the storm strength with these every frame, and the petal shader
 * (SakuraPetals.tsx) and canopy sway read the result.
 */

/** Extra wind at full storm, as a multiplier added to the weather's own wind (1 + this). */
export const FUBUKI_WIND_BOOST = 1.8;
/** Seconds for the eased strength to follow a change (a style switch, a dev toggle). */
export const FUBUKI_EASE_SECONDS = 3;

/**
 * The storm strength the scene should show: the scheduled strength in a style that shows the
 * event, faded out by rain or fog (`sunShare`, the sun's weather weight). Dev pages force it.
 */
export function fubukiTarget(mode: SakuraFubukiMode, style: StyleId, scheduled: number, sunShare: number): number {
  if (mode === "off" || !SAKURA_FUBUKI_STYLES.includes(style)) return 0;
  if (mode === "on") return 1;
  const v = scheduled * sunShare;
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** Ease the shown strength towards the target, frame-rate independent; snaps when close. */
export function easeFubuki(current: number, target: number, dtSeconds: number, ease = FUBUKI_EASE_SECONDS): number {
  if (!Number.isFinite(current)) return target;
  const k = ease > 0 ? 1 - Math.exp((-4.6 * Math.max(0, dtSeconds)) / ease) : 1;
  const v = current + (target - current) * k;
  return Math.abs(v - target) < 1e-3 ? target : v;
}

/** The wind multiplier for the sway shader with the storm blowing. */
export function fubukiWind(weatherWind: number, fubuki: number): number {
  return weatherWind * (1 + FUBUKI_WIND_BOOST * Math.min(1, Math.max(0, fubuki)));
}

export const PETAL_COUNT = 1200;

/**
 * Per-petal seeds: four values in [0, 1) each (position in the storm volume, plus one for phase,
 * size and tint). Deterministic.
 */
export function petalSeeds(count = PETAL_COUNT, seed = 7): Float32Array {
  const out = new Float32Array(count * 4);
  let s = seed >>> 0 || 1;
  for (let k = 0; k < out.length; k++) {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    out[k] = s / 4294967296;
  }
  return out;
}

import type { StyleId } from "../data/styles";
import { slotHash, WEATHER_FADE_SECONDS, WEATHER_SLOT_MS, weatherForSlot } from "./weather";

/**
 * Sakura fubuki (桜吹雪, "cherry-blossom blizzard"): a rare cosmetic event of the Japanese town. A
 * gust sweeps a storm of cherry petals through the valley for a few minutes. Like the weather it
 * is world state derived from the wall clock (weather.ts): one deterministic schedule per weather
 * slot and seed, so every player in the valley sees the same storm at the same moment without
 * syncing anything, and clients only render it in the styles listed in `SAKURA_FUBUKI_STYLES`.
 *
 * It only blows in a sunny slot, and starts after the slot's weather fade has finished and ends
 * before the next slot begins, so it never overlaps rain or fog. No two slots in a row.
 */

/** Styles whose town shows the event (the cherry trees grow there, world/dressing.ts). */
export const SAKURA_FUBUKI_STYLES: readonly StyleId[] = ["japanese"];

/** Chance that a sunny weather slot has a storm: with 60 % sun, about one every 5–6 real hours. */
export const SAKURA_FUBUKI_CHANCE = 0.05;
/** How long one storm lasts, real seconds (ramps included). */
export const SAKURA_FUBUKI_SECONDS = 180;
/** Seconds the storm takes to build up and to die down. */
export const SAKURA_FUBUKI_RAMP_SECONDS = 25;

/** Salt that keeps the storm roll independent of the weather roll of the same slot. */
const FUBUKI_SALT = 0x5a4c_0ba5;

export interface SakuraFubukiWindow {
  slot: number;
  /** Wall time (ms since the Unix epoch) when the storm starts and ends. */
  startMs: number;
  endMs: number;
}

/** The storm roll of a slot alone, without the no-two-in-a-row rule. */
function rollSlot(slot: number, seed: number): number | null {
  if (weatherForSlot(slot, seed) !== "sun") return null;
  const r = slotHash(slot, seed ^ FUBUKI_SALT);
  return r < SAKURA_FUBUKI_CHANCE ? r / SAKURA_FUBUKI_CHANCE : null;
}

/** The storm of a weather slot, or null when the slot has none. */
export function sakuraFubukiForSlot(slot: number, seed = 0): SakuraFubukiWindow | null {
  const roll = rollSlot(slot, seed);
  if (roll === null || rollSlot(slot - 1, seed) !== null) return null;
  // Start once the slot's weather has finished fading in; the reused roll is uniform in [0, 1).
  const earliest = WEATHER_FADE_SECONDS * 1000;
  const latest = WEATHER_SLOT_MS - SAKURA_FUBUKI_SECONDS * 1000 - WEATHER_FADE_SECONDS * 1000;
  const startMs = slot * WEATHER_SLOT_MS + Math.floor(earliest + roll * (latest - earliest));
  return { slot, startMs, endMs: startMs + SAKURA_FUBUKI_SECONDS * 1000 };
}

/** How strong a storm blows at a wall time, 0–1: smooth ramps up and down, full in between. */
export function sakuraFubukiIntensity(window: SakuraFubukiWindow, epochMs: number): number {
  const ramp = SAKURA_FUBUKI_RAMP_SECONDS * 1000;
  const edge = Math.min(epochMs - window.startMs, window.endMs - epochMs);
  if (!(edge > 0)) return 0;
  const f = Math.min(1, edge / ramp);
  return f * f * (3 - 2 * f);
}

/** The storm intensity at a wall time (ms since the Unix epoch), 0 when none is blowing. */
export function sakuraFubukiAt(epochMs: number, seed = 0): number {
  const w = sakuraFubukiForSlot(Math.floor(epochMs / WEATHER_SLOT_MS), seed);
  return w ? sakuraFubukiIntensity(w, epochMs) : 0;
}

/** The storm blowing at a wall time, or else the next one, searching up to `maxSlots` slots ahead. */
export function nextSakuraFubuki(fromMs: number, seed = 0, maxSlots = 5000): SakuraFubukiWindow | null {
  const first = Math.floor(fromMs / WEATHER_SLOT_MS);
  for (let slot = first; slot < first + maxSlots; slot++) {
    const w = sakuraFubukiForSlot(slot, seed);
    if (w && w.endMs > fromMs) return w;
  }
  return null;
}

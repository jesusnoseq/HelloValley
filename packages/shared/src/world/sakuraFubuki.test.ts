import { describe, expect, it } from "vitest";
import {
  nextSakuraFubuki,
  SAKURA_FUBUKI_RAMP_SECONDS,
  SAKURA_FUBUKI_SECONDS,
  SAKURA_FUBUKI_STYLES,
  sakuraFubukiAt,
  sakuraFubukiForSlot,
  sakuraFubukiIntensity,
} from "./sakuraFubuki";
import { WEATHER_FADE_SECONDS, WEATHER_SLOT_MS, weatherForSlot } from "./weather";

const SLOTS = 20000;
const stormSlots = (seed = 0) => Array.from({ length: SLOTS }, (_, s) => sakuraFubukiForSlot(s, seed)).filter((w) => w !== null);

describe("sakura fubuki schedule", () => {
  it("belongs to the Japanese town", () => {
    expect(SAKURA_FUBUKI_STYLES).toEqual(["japanese"]);
  });

  it("is rare: a few per cent of slots, every few hours of real time", () => {
    const n = stormSlots().length;
    expect(n / SLOTS).toBeGreaterThan(0.015);
    expect(n / SLOTS).toBeLessThan(0.05);
  });

  it("is deterministic per slot and seed", () => {
    const a = stormSlots(3).map((w) => w.startMs);
    expect(stormSlots(3).map((w) => w.startMs)).toEqual(a);
    expect(stormSlots(4).map((w) => w.startMs)).not.toEqual(a);
  });

  it("only blows inside a sunny slot, clear of the weather fades, never two slots running", () => {
    for (const w of stormSlots()) {
      expect(weatherForSlot(w.slot)).toBe("sun");
      expect(sakuraFubukiForSlot(w.slot - 1)).toBeNull();
      expect(w.endMs - w.startMs).toBe(SAKURA_FUBUKI_SECONDS * 1000);
      expect(w.startMs).toBeGreaterThanOrEqual(w.slot * WEATHER_SLOT_MS + WEATHER_FADE_SECONDS * 1000);
      expect(w.endMs).toBeLessThanOrEqual((w.slot + 1) * WEATHER_SLOT_MS - WEATHER_FADE_SECONDS * 1000);
    }
  });

  it("ramps up, blows at full strength, and dies down", () => {
    const w = nextSakuraFubuki(1_700_000_000_000)!;
    expect(w).not.toBeNull();
    const ramp = SAKURA_FUBUKI_RAMP_SECONDS * 1000;
    expect(sakuraFubukiAt(w.startMs - 1)).toBe(0);
    expect(sakuraFubukiAt(w.startMs + ramp / 2)).toBeCloseTo(0.5);
    expect(sakuraFubukiAt(w.startMs + ramp)).toBe(1);
    expect(sakuraFubukiAt((w.startMs + w.endMs) / 2)).toBe(1);
    expect(sakuraFubukiAt(w.endMs - ramp / 2)).toBeCloseTo(0.5);
    expect(sakuraFubukiAt(w.endMs)).toBe(0);
    expect(sakuraFubukiIntensity(w, Number.NaN)).toBe(0);
  });

  it("finds the storm blowing now, or the next one", () => {
    const w = nextSakuraFubuki(1_700_000_000_000)!;
    expect(nextSakuraFubuki(w.startMs + 1000)).toEqual(w);
    expect(nextSakuraFubuki(w.endMs)!.startMs).toBeGreaterThan(w.endMs);
    expect(nextSakuraFubuki(w.endMs, 0, 1)).toBeNull();
  });
});

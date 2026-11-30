import { describe, expect, it } from "vitest";
import { createDioramaStore } from "../state/dioramaStore";
import { easeFubuki, FUBUKI_EASE_SECONDS, FUBUKI_WIND_BOOST, fubukiTarget, fubukiWind, PETAL_COUNT, petalSeeds } from "./sakuraFubukiLook";

describe("sakura fubuki look", () => {
  it("only blows in the Japanese town", () => {
    expect(fubukiTarget("auto", "japanese", 1, 1)).toBe(1);
    for (const style of ["european", "mediterranean", "arabic"] as const) {
      expect(fubukiTarget("auto", style, 1, 1)).toBe(0);
      expect(fubukiTarget("on", style, 1, 1)).toBe(0);
    }
  });

  it("follows the schedule, fades out with rain or fog, and can be forced", () => {
    expect(fubukiTarget("auto", "japanese", 0, 1)).toBe(0);
    expect(fubukiTarget("auto", "japanese", 0.5, 1)).toBe(0.5);
    expect(fubukiTarget("auto", "japanese", 1, 0.25)).toBe(0.25);
    expect(fubukiTarget("auto", "japanese", Number.NaN, 1)).toBe(0);
    expect(fubukiTarget("on", "japanese", 0, 0)).toBe(1);
    expect(fubukiTarget("off", "japanese", 1, 1)).toBe(0);
  });

  it("eases at any frame rate and settles exactly", () => {
    const run = (dt: number) => {
      let v = 0;
      for (let t = 0; t < FUBUKI_EASE_SECONDS / 2; t += dt) v = easeFubuki(v, 1, dt);
      return v;
    };
    expect(run(1 / 120)).toBeGreaterThan(0.8);
    expect(run(1 / 120)).toBeLessThan(1);
    expect(Math.abs(run(1 / 120) - run(1 / 20))).toBeLessThan(0.02);
    let v = 1;
    for (let k = 0; k < 200; k++) v = easeFubuki(v, 0, 0.1);
    expect(v).toBe(0);
    expect(easeFubuki(Number.NaN, 0.4, 0.1)).toBe(0.4);
    expect(easeFubuki(0, 1, 1e6)).toBe(1);
  });

  it("boosts the wind in the gust", () => {
    expect(fubukiWind(1, 0)).toBe(1);
    expect(fubukiWind(1, 1)).toBeCloseTo(1 + FUBUKI_WIND_BOOST);
    expect(fubukiWind(0.5, 2)).toBeCloseTo(0.5 * (1 + FUBUKI_WIND_BOOST));
  });

  it("seeds every petal deterministically inside the unit cube", () => {
    const seeds = petalSeeds(50, 3);
    expect(seeds.length).toBe(200);
    for (const v of seeds) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(petalSeeds(50, 3)).toEqual(seeds);
    expect(petalSeeds().length).toBe(PETAL_COUNT * 4);
  });

  it("follows the schedule in the store until a dev page forces it", () => {
    const store = createDioramaStore();
    expect(store.getState().sakuraFubuki).toBe("auto");
    store.getState().setSakuraFubuki("on");
    expect(store.getState().sakuraFubuki).toBe("on");
  });
});

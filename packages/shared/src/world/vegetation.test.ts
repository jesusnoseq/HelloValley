import { describe, expect, it } from "vitest";
import { townBlockers } from "./navgrid";
import { townRenderPlan } from "./render";
import { groundAt } from "./terrain";
import { townGround } from "./town";
import { groundIndex } from "./terrain";
import { GRASS_TUFT_CLEARANCE, GRASS_TUFT_SHARE, GRASS_TUFT_VARIANTS, GRASS_TUFTS_PER_CELL, grassTufts, isPlantModule, meadowLushness, townGrassTufts, tuftChance } from "./vegetation";

describe("vegetation", () => {
  it("knows which modules sway", () => {
    expect(isPlantModule("tree.deciduous")).toBe(true);
    expect(isPlantModule("bush")).toBe(true);
    expect(isPlantModule("flowers")).toBe(true);
    expect(isPlantModule("rock")).toBe(false);
    expect(isPlantModule("terrain.grass")).toBe(false);
    expect(townRenderPlan().modules.filter((m) => isPlantModule(m.module)).length).toBeGreaterThan(30);
  });

  it("grows grass clusters on open grass, clear of blockers", () => {
    const tufts = townGrassTufts();
    const ground = townGround();
    const blockers = townBlockers();
    // Enough to read as a meadow, few enough for the triangle budget.
    expect(tufts.length).toBeGreaterThan(120);
    expect(tufts.length).toBeLessThan(700);
    for (const t of tufts) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) expect(groundAt(ground, t.x + dx * 0.9, t.z + dz * 0.9)).toBe("grass");
      for (const b of blockers) {
        const inside = t.x > b.area[0] - GRASS_TUFT_CLEARANCE && t.x < b.area[2] + GRASS_TUFT_CLEARANCE && t.z > b.area[1] - GRASS_TUFT_CLEARANCE && t.z < b.area[3] + GRASS_TUFT_CLEARANCE;
        expect(inside, `${t.x}, ${t.z} in ${b.source}`).toBe(false);
      }
      expect(t.variant).toBeGreaterThanOrEqual(0);
      expect(t.variant).toBeLessThan(GRASS_TUFT_VARIANTS);
      expect(t.scale).toBeGreaterThanOrEqual(0.8);
      expect(t.scale).toBeLessThanOrEqual(1.2);
    }
    // Every look shows up; the blooming ones are rarer.
    const counts = Array.from({ length: GRASS_TUFT_VARIANTS }, (_, v) => tufts.filter((t) => t.variant === v).length);
    expect(counts.every((c) => c > 0)).toBe(true);
    expect(counts[0]! + counts[1]!).toBeGreaterThan(counts[2]! + counts[3]!);
  });

  it("is deterministic and scales with the share", () => {
    const ground = townGround();
    const a = grassTufts(ground, [], 0.05);
    expect(grassTufts(ground, [], 0.05)).toEqual(a);
    expect(grassTufts(ground, [], 0.1).length).toBeGreaterThan(a.length);
    expect(grassTufts(ground, [], 0)).toEqual([]);
  });

  it("varies the meadow's lushness smoothly, in patches of both kinds", () => {
    const values: number[] = [];
    for (let x = -40; x < 110; x += 0.9) {
      for (let z = -40; z < 140; z += 1.3) {
        const l = meadowLushness(x, z);
        expect(l).toBeGreaterThanOrEqual(0);
        expect(l).toBeLessThanOrEqual(1);
        expect(Math.abs(meadowLushness(x + 0.1, z) - l)).toBeLessThan(0.08);
        values.push(l);
      }
    }
    const share = (f: (l: number) => boolean) => values.filter(f).length / values.length;
    expect(share((l) => l < 0.2)).toBeGreaterThan(0.1);
    expect(share((l) => l > 0.8)).toBeGreaterThan(0.1);
  });

  it("gathers the clusters on the lush patches, about `share` per cell over the town", () => {
    const ground = townGround();
    const grass = groundIndex("grass");
    let cells = 0;
    let expected = 0;
    let lushAll = 0;
    for (let z = 0; z < ground.d; z++) {
      for (let x = 0; x < ground.w; x++) {
        if (ground.cells[z * ground.w + x] !== grass) continue;
        const l = meadowLushness(x + 0.5, z + 0.5);
        cells++;
        lushAll += l;
        expected += Math.min(GRASS_TUFTS_PER_CELL, tuftChance(l, GRASS_TUFT_SHARE));
      }
    }
    expect(expected / cells).toBeGreaterThan(GRASS_TUFT_SHARE * 0.7);
    expect(expected / cells).toBeLessThan(GRASS_TUFT_SHARE * 1.5);
    expect(tuftChance(0, 0.1)).toBeLessThan(tuftChance(1, 0.1) / 5);
    const tufts = grassTufts(ground, []);
    const lushTufts = tufts.reduce((n, t) => n + meadowLushness(Math.floor(t.x) + 0.5, Math.floor(t.z) + 0.5), 0) / tufts.length;
    expect(lushTufts).toBeGreaterThan(lushAll / cells + 0.15);
    // No cell grows more than its share.
    const perCell = new Map<string, number>();
    for (const t of tufts) perCell.set(`${Math.floor(t.x)},${Math.floor(t.z)}`, (perCell.get(`${Math.floor(t.x)},${Math.floor(t.z)}`) ?? 0) + 1);
    expect(Math.max(...perCell.values())).toBeLessThanOrEqual(GRASS_TUFTS_PER_CELL);
  });
});

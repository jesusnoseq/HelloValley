import { BufferAttribute, BufferGeometry } from "three";
import { describe, expect, it } from "vitest";
import { isGrassSwatch, MEADOW_DRY, MEADOW_LUSH, MEADOW_MOTTLE, meadowTint, meadowUvMap, paintMeadow } from "./meadow";

const GRASS = [0.34, 0.545, 0.197] as const;
const TILES = { grass: [0.0, 0.25, 0.25, 0.5], plaster: [0.25, 0.0, 0.5, 0.25], dirt: [0.25, 0.25, 0.5, 0.5] };

function geometry(points: { at: [number, number]; color: readonly number[]; uv: [number, number] }[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(points.flatMap((p) => [p.at[0], 0, p.at[1]])), 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(points.flatMap((p) => [...p.color])), 3));
  g.setAttribute("uv", new BufferAttribute(new Float32Array(points.flatMap((p) => p.uv)), 2));
  return g;
}

describe("meadow", () => {
  it("tints between the dry and the lush swatch, smoothly across the world", () => {
    const lo = [0, 1, 2].map((c) => Math.min(MEADOW_DRY[c]!, MEADOW_LUSH[c]!) * (1 - MEADOW_MOTTLE / 2) - 1e-9);
    const hi = [0, 1, 2].map((c) => Math.max(MEADOW_DRY[c]!, MEADOW_LUSH[c]!) * (1 + MEADOW_MOTTLE / 2) + 1e-9);
    const greens: number[] = [];
    for (let x = -40; x < 110; x += 1.7) {
      for (let z = -40; z < 140; z += 2.3) {
        const t = meadowTint(x, z);
        t.forEach((v, c) => {
          expect(v).toBeGreaterThanOrEqual(lo[c]!);
          expect(v).toBeLessThanOrEqual(hi[c]!);
        });
        // No jumps between neighbouring points (a seam would show).
        const n = meadowTint(x + 0.1, z + 0.1);
        expect(Math.max(...t.map((v, c) => Math.abs(v - n[c]!)))).toBeLessThan(0.05);
        greens.push(t[1]);
      }
    }
    // Both kinds of patch show up.
    expect(Math.max(...greens) - Math.min(...greens)).toBeGreaterThan(0.12);
    // Deterministic, and writes into a target when given one.
    const target: [number, number, number] = [0, 0, 0];
    expect(meadowTint(3, 4, target)).toBe(target);
    expect(target).toEqual(meadowTint(3, 4));
  });

  it("recognises the grass swatch through the kit's colour jitter, but not other paint", () => {
    expect(isGrassSwatch(GRASS[0], GRASS[1], GRASS[2], GRASS)).toBe(true);
    expect(isGrassSwatch(GRASS[0] * 1.05, GRASS[1] * 1.04, GRASS[2] * 1.06, GRASS)).toBe(true);
    expect(isGrassSwatch(GRASS[0] * 0.95, GRASS[1] * 0.96, GRASS[2] * 0.94, GRASS)).toBe(true);
    // A bank's shaded rim, the earth, a path: other hues or much darker.
    expect(isGrassSwatch(0.251, 0.314, 0.255, GRASS)).toBe(false);
    expect(isGrassSwatch(0.384, 0.345, 0.286, GRASS)).toBe(false);
    expect(isGrassSwatch(GRASS[0] * 0.7, GRASS[1] * 0.7, GRASS[2] * 0.7, GRASS)).toBe(false);
  });

  it("moves UVs from the grass tile to the same place on the meadow tile", () => {
    expect(meadowUvMap(undefined)).toBeNull();
    expect(meadowUvMap({ grass: TILES.grass })).toBeNull();
    const map = meadowUvMap(TILES)!;
    expect(map(0, 0.25)).toEqual([0.25, 0]);
    expect(map(0.25, 0.5)).toEqual([0.5, 0.25]);
    expect(map(0.125, 0.375)).toEqual([0.375, 0.125]);
  });

  it("paints only grass-coloured vertices and moves every grass-tile UV", () => {
    const g = geometry([
      { at: [5, 7], color: GRASS, uv: [0.1, 0.3] },
      // The shaded rim of a bank: on the grass tile, but not grass-coloured.
      { at: [5, 8], color: [0.251, 0.314, 0.255], uv: [0.2, 0.4] },
      // A path vertex on the dirt tile.
      { at: [6, 7], color: [0.7, 0.5, 0.3], uv: [0.3, 0.3] },
    ]);
    expect(paintMeadow(g, GRASS, TILES)).toBe(1);
    const col = g.getAttribute("color");
    const tint = meadowTint(5, 7);
    expect(col.getX(0)).toBeCloseTo(GRASS[0] * tint[0]);
    expect(col.getY(0)).toBeCloseTo(GRASS[1] * tint[1]);
    expect(col.getZ(0)).toBeCloseTo(GRASS[2] * tint[2]);
    expect(col.getX(1)).toBeCloseTo(0.251);
    expect(col.getX(2)).toBeCloseTo(0.7);
    const uv = g.getAttribute("uv");
    expect([uv.getX(0), uv.getY(0)].map((v) => +v.toFixed(5))).toEqual([0.35, 0.05]);
    expect([uv.getX(1), uv.getY(1)].map((v) => +v.toFixed(5))).toEqual([0.45, 0.15]);
    expect([uv.getX(2), uv.getY(2)].map((v) => +v.toFixed(5))).toEqual([0.3, 0.3]);
    // Without the atlas tiles the UVs stay; with no colours nothing happens.
    const plain = geometry([{ at: [0, 0], color: GRASS, uv: [0.1, 0.3] }]);
    expect(paintMeadow(plain, GRASS)).toBe(1);
    expect(plain.getAttribute("uv").getX(0)).toBeCloseTo(0.1);
    plain.deleteAttribute("color");
    expect(paintMeadow(plain, GRASS, TILES)).toBe(0);
  });
});

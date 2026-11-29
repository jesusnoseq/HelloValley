import { describe, expect, it } from "vitest";
import { townNavGrid } from "./navgrid";
import { TOWN_BOUNDS, TOWN_D, TOWN_W } from "./town";
import {
  inTown,
  occlusionCeiling,
  townEdgeDistance,
  VALLEY_BANK_PROFILE,
  VALLEY_BED_Y,
  VALLEY_BOUNDS,
  VALLEY_MARGIN,
  VALLEY_NEAR_BAND,
  VALLEY_RIVERS,
  VALLEY_VIEW_PITCH_DEG,
  VALLEY_WATCHED_AREA,
  VALLEY_WATER_Y,
  valleyAxis,
  valleyGrid,
  valleyHeight,
  valleySurface,
  valleyTrees,
} from "./valley";

const TAN = Math.tan((VALLEY_VIEW_PITCH_DEG * Math.PI) / 180);
const DIRS = [
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
] as const;

describe("valley", () => {
  it("is flat in the town and rises into mountains outside it", () => {
    expect(valleyHeight(TOWN_W / 2, TOWN_D / 2)).toBe(0);
    expect(valleyHeight(TOWN_BOUNDS[0], 80)).toBe(0);
    expect(townEdgeDistance(TOWN_W / 2, -10)).toBeCloseTo(10.5);
    const { heights } = valleyGrid();
    expect(Math.max(...heights)).toBeGreaterThan(25);
    // The far ring is mountainous all round (the gorges aside).
    let high = 0;
    let far = 0;
    for (let a = 0; a < 360; a += 5) {
      const t = (a * Math.PI) / 180;
      const x = TOWN_W / 2 + Math.cos(t) * (TOWN_W / 2 + 50);
      const z = TOWN_D / 2 + Math.sin(t) * (TOWN_D / 2 + 50);
      far++;
      if (valleyHeight(x, z) > 12) high++;
    }
    expect(high / far).toBeGreaterThan(0.8);
  });

  it("never hides walkable ground from the camera at any of its four facings", () => {
    const grid = townNavGrid();
    const failures: string[] = [];
    // Every 2 m of walkable ground near the edges, where the mountains are close.
    for (let z = VALLEY_WATCHED_AREA[1]; z <= VALLEY_WATCHED_AREA[3]; z += 2) {
      for (let x = VALLEY_WATCHED_AREA[0]; x <= VALLEY_WATCHED_AREA[2]; x += 2) {
        if (Math.min(x - 1, z - 1, TOWN_W - 1 - x, TOWN_D - 1 - z) > 8) continue;
        const i = Math.min(grid.w - 1, Math.floor(x / grid.cell));
        const j = Math.min(grid.d - 1, Math.floor(z / grid.cell));
        if (grid.walk[j * grid.w + i] !== 1) continue;
        for (const [cx, cz] of DIRS) {
          // March towards the camera: the line of sight rises TAN per metre.
          for (let u = 0.5; u < VALLEY_MARGIN * 1.5; u += 0.5) {
            const px = x + cx * u;
            const pz = z + cz * u;
            if (px < VALLEY_BOUNDS[0] || pz < VALLEY_BOUNDS[1] || px > VALLEY_BOUNDS[2] || pz > VALLEY_BOUNDS[3]) break;
            if (valleySurface(px, pz) > TAN * u) {
              failures.push(`${x},${z} dir ${cx.toFixed(1)},${cz.toFixed(1)} at ${u}`);
              break;
            }
          }
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it("keeps the ceiling under the line of sight from the nearest walkable point", () => {
    // Straight out from the middle of the west edge, a diagonal view rises ~0.99 m per metre out.
    expect(occlusionCeiling(-10, 50)).toBeCloseTo(TAN * (11 * Math.SQRT2), 5);
    // Off the corner, only the diagonal through the corner sees the town.
    expect(occlusionCeiling(-10, -10)).toBeCloseTo(TAN * 11 * Math.SQRT2, 5);
    expect(occlusionCeiling(TOWN_W / 2, TOWN_D / 2)).toBe(0);
  });

  it("lets each river reach leave through a gorge with the town's bank profile", () => {
    expect(VALLEY_RIVERS.map((r) => r.side).sort()).toEqual(["east", "west"]);
    for (const r of VALLEY_RIVERS) {
      const sign = r.side === "west" ? -1 : 1;
      const edge = r.side === "west" ? TOWN_BOUNDS[0] : TOWN_BOUNDS[2];
      for (const out of [0, 5, 30, VALLEY_MARGIN - 1]) {
        const x = edge + sign * out;
        // The bed mid-stream, the water line on the bank line and dry land beyond the profile.
        expect(valleyHeight(x, r.z), `${r.side} +${out}`).toBeCloseTo(VALLEY_BED_Y);
        expect(valleyHeight(x, r.z + r.halfWidth)).toBeCloseTo(VALLEY_BANK_PROFILE[1]![1]);
        expect(valleyHeight(x, r.z - r.halfWidth)).toBeLessThan(VALLEY_WATER_Y + 0.05);
        expect(valleyHeight(x, r.z + r.halfWidth + 0.3)).toBeGreaterThanOrEqual(0);
      }
      // A flat meadow by the water, then the gorge walls.
      expect(valleyHeight(edge + sign * 30, r.z + r.halfWidth + 1.5)).toBeLessThan(0.5);
      expect(valleyHeight(edge + sign * 50, r.z + 30)).toBeGreaterThan(8);
    }
  });

  it("grids 1 m next to the town and wider further out, out to the valley edge", () => {
    const xs = valleyAxis(TOWN_BOUNDS[0], TOWN_BOUNDS[2]);
    expect(xs[0]).toBe(VALLEY_BOUNDS[0]);
    expect(xs.at(-1)).toBe(VALLEY_BOUNDS[2]);
    expect(xs).toContain(TOWN_BOUNDS[0]);
    const k = xs.indexOf(TOWN_BOUNDS[0]);
    for (let n = 1; n <= VALLEY_NEAR_BAND; n++) expect(xs[k]! - xs[k - n]!).toBeCloseTo(n);
    for (let n = 1; n < xs.length; n++) expect(xs[n]! - xs[n - 1]!).toBeGreaterThan(0.1);
    const { zs } = valleyGrid();
    for (const r of VALLEY_RIVERS) for (const [o] of VALLEY_BANK_PROFILE) expect(zs).toContain(r.z + r.halfWidth + o);
    expect(inTown(10, 10, 11, 11)).toBe(true);
    expect(inTown(-0.5, 10, 0.5, 11)).toBe(false);
  });

  it("covers every square outside the town with one cell, without cracks between cells", () => {
    const { xs, zs, heights, cells, cellAt } = valleyGrid();
    const w = xs.length;
    for (let j = 0; j < zs.length - 1; j++) {
      for (let i = 0; i < w - 1; i++) {
        const town = inTown(xs[i]!, zs[j]!, xs[i + 1]!, zs[j + 1]!);
        expect(cellAt[j * (w - 1) + i]! < 0).toBe(town);
      }
    }
    // Far from the town the cells are wider, which keeps the valley cheap.
    expect(cells.length).toBeLessThan(((w - 1) * (zs.length - 1) - 63 * 99) * 0.75);
    // Every grid point on a cell's side lies on the straight line between that side's corners,
    // so the neighbours across it (narrower cells) meet it exactly.
    const h = (i: number, j: number) => heights[j * w + i]!;
    for (const { i0, i1, j0, j1 } of cells) {
      for (const j of [j0, j1]) {
        for (let i = i0 + 1; i < i1; i++) {
          const t = (xs[i]! - xs[i0]!) / (xs[i1]! - xs[i0]!);
          expect(h(i, j)).toBeCloseTo(h(i0, j) + (h(i1, j) - h(i0, j)) * t, 4);
        }
      }
      for (const i of [i0, i1]) {
        for (let j = j0 + 1; j < j1; j++) {
          const t = (zs[j]! - zs[j0]!) / (zs[j1]! - zs[j0]!);
          expect(h(i, j)).toBeCloseTo(h(i, j0) + (h(i, j1) - h(i, j0)) * t, 4);
        }
      }
    }
    // The drawn surface meets the grid at its points.
    expect(valleySurface(xs[3]!, zs[5]!)).toBeCloseTo(h(3, 5), 4);
    expect(valleySurface(TOWN_W / 2, TOWN_D / 2)).toBe(0);
  });

  it("plants a fir forest on the lower slopes, out of the town, the gorges and every line of sight", () => {
    const trees = valleyTrees();
    expect(trees.length).toBeGreaterThan(60);
    // Each instance costs ~400 triangles: keep the forest a backdrop.
    expect(trees.length).toBeLessThan(180);
    for (const t of trees) {
      expect(t.module).toBe("tree.conifer");
      expect(t.scale).toBeGreaterThan(0.8);
      expect(t.position[1]).toBeLessThan(14);
      // The pivot is a corner of the scaled 2 x 2 m footprint, so the trunk stands further out.
      expect(townEdgeDistance(t.position[0], t.position[2])).toBeGreaterThan(0);
    }
    expect(valleyTrees()).toBe(trees);
  });
});

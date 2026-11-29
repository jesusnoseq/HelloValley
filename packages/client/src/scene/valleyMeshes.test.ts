/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Texture, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { TOWN_BOUNDS, VALLEY_BOUNDS, VALLEY_VIEW_PITCH_DEG, VALLEY_WATCHED_AREA, valleyGrid, valleySurface, valleyTrees } from "@hellovalley/shared";
import { CAMERA_FAR, CAMERA_NEAR, CAMERA_PITCH_DEG, cameraOffset, degToRad, yawForStep, ZOOM_LEVELS } from "./cameraMath";
import { createKitLoader } from "./kitLoader";
import type { FlatSamples } from "./townMeshes";
import { sampleFlats } from "./townMeshes";
import { meadowTint } from "./meadow";
import { buildValleyLayer, facetColor, VALLEY_BASE_Y, VALLEY_CHUNKS, VALLEY_COLORS, valleyChunk, valleyGroundGeometry, valleyPlants } from "./valleyMeshes";

const GRASS = [0.3, 0.5, 0.2] as const;
const sample = (color: readonly number[]) => ({
  kind: "atlas" as const,
  uv: [
    [0.1, 0.4],
    [0.2, 0.4],
    [0.1, 0.3],
    [0.2, 0.3],
  ] as [number, number][],
  color: [...color] as [number, number, number],
});
const SAMPLES: FlatSamples = {
  ground: { grass: sample(GRASS), path: sample([0.6, 0.5, 0.3]), cobble: sample([0.5, 0.5, 0.4]), sand: sample([0.8, 0.7, 0.4]) },
  water: { ...sample([0.2, 0.5, 0.6]), kind: "water" },
};

/** Where the gameplay camera can look: the walkable corners and the middle of each edge. */
const [wx0, wz0, wx1, wz1] = VALLEY_WATCHED_AREA;
const TARGETS: [number, number][] = [
  [wx0, wz0],
  [wx1, wz0],
  [wx0, wz1],
  [wx1, wz1],
  [(wx0 + wx1) / 2, wz0],
  [(wx0 + wx1) / 2, wz1],
  [wx0, (wz0 + wz1) / 2],
  [wx1, (wz0 + wz1) / 2],
];

/** Camera frame for a facing: where it sits relative to its target, and its view, right and up axes. */
function cameraFrame(step: number) {
  const offset = new Vector3(...cameraOffset(yawForStep(step), degToRad(CAMERA_PITCH_DEG)));
  const forward = offset.clone().negate().normalize();
  const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
  const up = new Vector3().crossVectors(right, forward).normalize();
  return { offset, forward, right, up };
}

describe("valley meshes", () => {
  it("uses the camera's pitch for the line-of-sight rule", () => {
    expect(VALLEY_VIEW_PITCH_DEG).toBe(CAMERA_PITCH_DEG);
  });

  it("paints the meadow like the town's grass, then hills, rock and snow", () => {
    expect(facetColor(GRASS, 0, 1, 0.9)).toEqual([...GRASS]);
    const hill = facetColor(GRASS, 6, 0.97, 0.5);
    expect(hill).not.toEqual([...GRASS]);
    expect(hill[1]).toBeGreaterThan(hill[2]);
    // Steep faces are rock; high, gentle ones are snow.
    const steep = facetColor(GRASS, 4, 0.4, 0.5);
    const rock = VALLEY_COLORS.rock.map((c, k) => (c + VALLEY_COLORS.darkRock[k]!) / 2);
    expect(steep.every((c, k) => Math.abs(c - rock[k]!) < 0.03)).toBe(true);
    const peak = facetColor(GRASS, 30, 0.9, 0.5);
    expect(peak[2]).toBeGreaterThan(0.8);
    // The river's earth bank below the grass.
    expect(facetColor(GRASS, -0.2, 0.3, 0.5)).toEqual([...VALLEY_COLORS.bank]);
  });

  it("builds the ground round the town in a few chunks, the base side included", () => {
    const { chunks, water, triangles } = valleyGroundGeometry(SAMPLES);
    expect(chunks.length).toBe(VALLEY_CHUNKS);
    expect(triangles).toBeLessThan(11_000);
    expect(water.getAttribute("position").count).toBeGreaterThan(0);
    let below = Infinity;
    for (const g of chunks) {
      const pos = g.getAttribute("position");
      const nor = g.getAttribute("normal");
      for (let t = 0; t < pos.count; t += 3) {
        const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3;
        const cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3;
        // Nothing over the town itself.
        const inside = cx > TOWN_BOUNDS[0] + 1e-3 && cx < TOWN_BOUNDS[2] - 1e-3 && cz > TOWN_BOUNDS[1] + 1e-3 && cz < TOWN_BOUNDS[3] - 1e-3;
        expect(inside).toBe(false);
        // Ground faces up; only the base's cut side and the river banks are steeper.
        const onEdge = cx <= VALLEY_BOUNDS[0] + 1e-3 || cx >= VALLEY_BOUNDS[2] - 1e-3 || cz <= VALLEY_BOUNDS[1] + 1e-3 || cz >= VALLEY_BOUNDS[3] - 1e-3;
        if (!onEdge) expect(nor.getY(t)).toBeGreaterThan(0);
        below = Math.min(below, pos.getY(t), pos.getY(t + 1), pos.getY(t + 2));
      }
    }
    expect(below).toBeCloseTo(VALLEY_BASE_Y);
    // The water lies on the river's surface, outside the town.
    const w = water.getAttribute("position");
    for (let i = 0; i < w.count; i++) expect(w.getX(i) <= TOWN_BOUNDS[0] + 1e-3 || w.getX(i) >= TOWN_BOUNDS[2] - 1e-3).toBe(true);
    for (const g of [...chunks, water]) g.dispose();
  });

  it("carries the meadow's patches across the town's edge, on the meadow tile", () => {
    const tiles = { grass: [0, 0.25, 0.25, 0.5], plaster: [0.25, 0, 0.5, 0.25] };
    const { chunks, water } = valleyGroundGeometry({ ...SAMPLES, ground: { ...SAMPLES.ground, grass: { ...SAMPLES.ground.grass, uv: [[0.1, 0.4], [0.2, 0.4], [0.1, 0.3], [0.2, 0.3]] } } }, tiles);
    let flat = 0;
    for (const g of chunks) {
      const pos = g.getAttribute("position");
      const col = g.getAttribute("color");
      const uv = g.getAttribute("uv");
      for (let i = 0; i < pos.count; i++) {
        // The flat meadow next to the town: the swatch times the meadow at that very point,
        // exactly what the town's own grass gets there.
        if (Math.abs(pos.getY(i)) > 1e-6 || Math.abs(g.getAttribute("normal").getY(i) - 1) > 1e-6) continue;
        const tint = meadowTint(pos.getX(i), pos.getZ(i));
        if (Math.abs(col.getY(i) - GRASS[1] * tint[1]) > 1e-5) continue;
        flat++;
        expect(col.getX(i)).toBeCloseTo(GRASS[0] * tint[0]);
        expect(col.getZ(i)).toBeCloseTo(GRASS[2] * tint[2]);
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0.25);
        expect(uv.getY(i)).toBeLessThanOrEqual(0.25);
      }
    }
    expect(flat).toBeGreaterThan(100);
    for (const g of [...chunks, water]) g.dispose();
  });

  it("splits the ring into north, south and the long sides, the corners going with the north and south", () => {
    expect([valleyChunk(30, -5), valleyChunk(30, 105), valleyChunk(-5, 50), valleyChunk(70, 50)]).toEqual([0, 1, 2, 2]);
    expect([valleyChunk(-5, -5), valleyChunk(70, 105)]).toEqual([0, 1]);
  });

  it("keeps everything on screen between the camera's near and far planes wherever the player stands", () => {
    const { xs, zs, heights } = valleyGrid();
    // The far zoom on an ultrawide screen, with a margin.
    const half = { h: ZOOM_LEVELS.at(-1)!.viewHeight / 2 + 2, w: (ZOOM_LEVELS.at(-1)!.viewHeight / 2) * (21 / 9) + 2 };
    for (const step of [0, 1, 2, 3]) {
      const { offset, forward, right, up } = cameraFrame(step);
      for (const [tx, tz] of TARGETS) {
        let near = Infinity;
        let far = -Infinity;
        zs.forEach((z, j) =>
          xs.forEach((x, i) => {
            for (const y of [heights[j * xs.length + i]!, VALLEY_BASE_Y]) {
              const v = new Vector3(x - tx, y, z - tz);
              if (Math.abs(v.dot(right)) > half.w || Math.abs(v.dot(up)) > half.h) continue;
              const depth = v.sub(offset).dot(forward);
              near = Math.min(near, depth);
              far = Math.max(far, depth);
            }
          }),
        );
        expect(near, `step ${step} at ${tx},${tz}`).toBeGreaterThan(CAMERA_NEAR + 5);
        expect(far).toBeLessThan(CAMERA_FAR);
      }
    }
  });

  it("never shows the valley's cut edge at the far zoom, even on an ultrawide screen", () => {
    const half = { h: ZOOM_LEVELS.at(-1)!.viewHeight / 2, w: (ZOOM_LEVELS.at(-1)!.viewHeight / 2) * (21 / 9) };
    const [bx0, bz0, bx1, bz1] = VALLEY_BOUNDS;
    const inside = (p: Vector3) => p.x >= bx0 && p.x <= bx1 && p.z >= bz0 && p.z <= bz1;
    const failures: string[] = [];
    for (const step of [0, 1, 2, 3]) {
      const { offset, forward, right, up } = cameraFrame(step);
      for (const [tx, tz] of TARGETS) {
        for (const sx of [-1, -0.5, 0, 0.5, 1]) {
          for (const sy of [-1, -0.5, 0, 0.5, 1]) {
            const origin = new Vector3(tx, 0, tz).add(offset).addScaledVector(right, sx * half.w).addScaledVector(up, sy * half.h);
            // March down the view ray until it meets the ground; it must meet it inside the valley.
            let hit: Vector3 | null = null;
            for (let t = 0; t < CAMERA_FAR; t += 0.5) {
              const p = origin.clone().addScaledVector(forward, t);
              if (p.y < VALLEY_BASE_Y) break;
              if (inside(p) && p.y <= valleySurface(p.x, p.z)) {
                hit = p;
                break;
              }
            }
            if (!hit || !inside(hit.clone().addScaledVector(forward, -0.5))) failures.push(`step ${step} at ${tx},${tz} screen ${sx},${sy} hit ${hit ? hit.toArray().map((v) => v.toFixed(1)).join(",") : "none"}`);
          }
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it("places every fir as a scaled common-kit plant", () => {
    const plants = valleyPlants();
    expect(plants.length).toBe(valleyTrees().length);
    for (const p of plants) {
      expect(p.kit).toBe("common");
      expect(p.scale).toBeGreaterThan(0.8);
    }
  });
});

const PUBLIC = new URL("../../public/", import.meta.url);
const present = existsSync(fileURLToPath(new URL("assets/kits/common/kit-manifest.json", PUBLIC)));

function fetchFromPublic(url: string) {
  const file = fileURLToPath(new URL(url.replace(/^\//, ""), PUBLIC));
  const ok = existsSync(file);
  const bytes = ok ? readFileSync(file) : Buffer.alloc(0);
  return Promise.resolve({
    ok,
    status: ok ? 200 : 404,
    json: () => Promise.resolve(JSON.parse(bytes.toString("utf8"))),
    arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
  });
}

describe.skipIf(!present)("valley layer (common kit)", () => {
  it("draws the ground, the gorge water and the fir trunks with the common kit's materials", async () => {
    const loader = createKitLoader({ baseUrl: "/", fetchImpl: fetchFromPublic, loadTexture: () => Promise.resolve(new Texture()) });
    const kit = await loader.load("common");
    const layer = await buildValleyLayer(kit, await sampleFlats(kit));
    expect(layer.kitId).toBe("valley");
    expect(layer.parts.every((p) => p.kit === kit.id)).toBe(true);
    // Three ground meshes (the trunks merged in) and the gorge water: four draw calls, no shadow casters.
    expect(layer.parts.filter((p) => p.kind === "atlas").length).toBe(VALLEY_CHUNKS);
    expect(layer.parts.filter((p) => p.kind === "water").length).toBe(1);
    expect(layer.parts.every((p) => p.ground)).toBe(true);
    const { triangles } = valleyGroundGeometry(SAMPLES);
    expect(layer.triangles).toBeGreaterThan(triangles);
    expect(layer.triangles).toBeLessThan(14_000);
    for (const p of layer.parts) p.geometry.dispose();
  });
});

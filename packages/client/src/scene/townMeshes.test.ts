/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Box3, Frustum, Matrix4, OrthographicCamera, Texture } from "three";
import { describe, expect, it } from "vitest";
import { difficultySigns, isPlantModule, SPAWN_POINT, STYLE_IDS, TERRAIN_TOP, TERRAIN_Y, TOWN_BOUNDS, TOWN_CENTER, TOWN_D, TOWN_W, townGrassTufts, townPlaces, townRenderPlan } from "@hellovalley/shared";
import { CAMERA_FAR, CAMERA_NEAR, CAMERA_PITCH_DEG, cameraOffset, degToRad, yawForStep, ZOOM_LEVELS } from "./cameraMath";
import { SIGN_BOARD, SIGN_POST, signpostIcons } from "./Signposts";
import { iconCell, SIGN_ICON_SIZE, signIconsGeometry } from "./SignIcons";
import { DRAW_CALL_BUDGET, estimateDrawCalls, TOWN_DRAW_CALLS_WITH_HEADROOM, TOWN_TRIANGLES_WITH_HEADROOM } from "./drawCalls";
import { crowdDrawItems, planCrowd } from "./crowdPlan";
import { createKitLoader } from "./kitLoader";
import { playerDrawItems } from "./playerDraw";
import { preloadStyle } from "./stylePreload";
import { baseWallsGeometry, townDrawItems } from "./Town";
import { OVERVIEW_VIEW_HEIGHT, SPAWN_TARGET } from "./townCamera";
import { buildCommonLayer, buildStyleLayer, chunkOf, disposeTownLayer, flatMirror, flatQuads, sampleFlats, TOWN_CHUNK_X, TOWN_CHUNK_Z, type TownLayer } from "./townMeshes";
import { buildValleyLayer, valleyPlants } from "./valleyMeshes";
import { buildVegetation, disposeVegetation, type VegetationBatch } from "./vegetation";

const PUBLIC = new URL("../../public/", import.meta.url);
const present = ["common", ...STYLE_IDS].every((k) => existsSync(fileURLToPath(new URL(`assets/kits/${k}/kit-manifest.json`, PUBLIC))));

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

const loader = createKitLoader({ baseUrl: "/", fetchImpl: fetchFromPublic, loadTexture: () => Promise.resolve(new Texture()) });

/** The frustum of a 16:9 orthographic view at `viewHeight` around `target`. */
function viewFrustum(target: [number, number], viewHeight: number, step = 0): Frustum {
  const aspect = 16 / 9;
  const camera = new OrthographicCamera((-viewHeight * aspect) / 2, (viewHeight * aspect) / 2, viewHeight / 2, -viewHeight / 2, CAMERA_NEAR, CAMERA_FAR);
  const [ox, oy, oz] = cameraOffset(yawForStep(step), degToRad(CAMERA_PITCH_DEG));
  camera.position.set(target[0] + ox, oy, target[1] + oz);
  camera.lookAt(target[0], 0, target[1]);
  camera.updateMatrixWorld();
  return new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
}

/** Triangles and meshes a 16:9 orthographic view at `viewHeight` around `target` would draw. */
function onScreen(layers: readonly TownLayer[], target: [number, number], viewHeight: number, step = 0): { triangles: number; meshes: number } {
  const frustum = viewFrustum(target, viewHeight, step);
  let triangles = 0;
  let meshes = 0;
  for (const layer of layers) {
    for (const part of layer.parts) {
      if (!frustum.intersectsBox(part.geometry.boundingBox!)) continue;
      meshes++;
      triangles += (part.geometry.index?.count ?? part.geometry.getAttribute("position").count) / 3;
    }
  }
  return { triangles, meshes };
}

/** Triangles of a vegetation batch's instances in that view (the BatchedMesh culls per instance). */
function batchOnScreen(batch: VegetationBatch, target: [number, number], viewHeight: number, step = 0): number {
  const frustum = viewFrustum(target, viewHeight, step);
  let triangles = 0;
  for (const i of batch.instances) {
    const g = batch.geometries[i.geometry]!.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    if (frustum.intersectsSphere(g.boundingSphere!.clone().applyMatrix4(i.matrix))) triangles += (g.index?.count ?? g.getAttribute("position").count) / 3;
  }
  return triangles;
}

describe("town scene helpers", () => {
  it("aims the main scene's camera at the shared spawn point", () => {
    expect([SPAWN_TARGET[0], SPAWN_TARGET[2]]).toEqual(SPAWN_POINT);
  });

  it("splits the town into chunks", () => {
    expect(chunkOf(0, 0)).toBe(0);
    expect(chunkOf(TOWN_CHUNK_X + 1, 0)).toBe(1);
    expect(chunkOf(0, TOWN_CHUNK_Z + 1)).toBe(2);
    expect(chunkOf(TOWN_W + 5, TOWN_D + 5)).toBe(chunkOf(TOWN_W - 1, TOWN_D - 1));
    expect(chunkOf(-3, -3)).toBe(0);
  });

  it("builds flat quads facing up with the sampled paint", () => {
    const sample = { kind: "atlas" as const, uv: [[0, 0], [1, 0], [0, 1], [1, 1]] as [number, number][], color: [0.5, 0.6, 0.7] as [number, number, number] };
    const g = flatQuads([{ x: 2, z: 3, y: 0, sample }]);
    expect(g.index!.count).toBe(6);
    g.computeVertexNormals();
    expect(g.getAttribute("normal").getY(0)).toBeCloseTo(1);
    expect(g.getAttribute("color").getZ(3)).toBeCloseTo(0.7);
    g.computeBoundingBox();
    expect(g.boundingBox!.min.toArray()).toEqual([2, 0, 3]);
    expect(g.boundingBox!.max.toArray()).toEqual([3, 0, 4]);
  });

  it("mirrors the grass texture on odd columns and rows so neighbouring tiles meet edge to edge", () => {
    expect(flatMirror("grass", 2, 4)).toEqual([false, false]);
    expect(flatMirror("grass", 3, 4)).toEqual([true, false]);
    expect(flatMirror("grass", 2, 5)).toEqual([false, true]);
    expect(flatMirror("cobble", 3, 5)).toEqual([false, false]);
    const sample = { kind: "atlas" as const, uv: [[0, 1], [1, 1], [0, 0], [1, 0]] as [number, number][], color: [0.3, 0.5, 0.2] as [number, number, number] };
    const g = flatQuads([2, 3].map((x) => ({ x, z: 0, y: 0, sample, mirror: flatMirror("grass", x, 0) })));
    const pos = g.getAttribute("position");
    const uv = g.getAttribute("uv");
    // Where the two tiles touch (x = 3), both sample the same texels.
    const at = (tile: number, k: number) => ({ x: pos.getX(tile * 4 + k), uv: [uv.getX(tile * 4 + k), uv.getY(tile * 4 + k)] });
    expect(at(0, 1).x).toBe(3);
    expect(at(1, 0).x).toBe(3);
    expect(at(0, 1).uv).toEqual(at(1, 0).uv);
    expect(at(0, 3).uv).toEqual(at(1, 2).uv);
    // Mirrored both ways, the front-left corner takes the back-right UV.
    const both = flatQuads([{ x: 3, z: 3, y: 0, sample, mirror: [true, true] }]).getAttribute("uv");
    expect([both.getX(0), both.getY(0)]).toEqual(sample.uv[3]);
  });

  it("walls the diorama base on all four sides, facing out", () => {
    const g = baseWallsGeometry();
    expect(g.index!.count).toBe(24);
    const before = g.getAttribute("normal").array.slice();
    g.computeVertexNormals();
    expect(Array.from(g.getAttribute("normal").array).map((v) => Math.round(v) + 0)).toEqual(Array.from(before));
    g.computeBoundingBox();
    expect(g.boundingBox!.min.x).toBe(TOWN_BOUNDS[0]);
    expect(g.boundingBox!.max.z).toBe(TOWN_BOUNDS[3]);
  });

  it("shows the building icon on both faces of each signpost", () => {
    const signs = difficultySigns();
    const icons = signpostIcons(signs);
    expect(icons).toHaveLength(signs.length * 2);
    signs.forEach((s, i) => {
      const [front, back] = [icons[i * 2]!, icons[i * 2 + 1]!];
      expect(front.icon).toBe(s.icon);
      expect(back.icon).toBe(s.icon);
      // Opposite faces, both on the board and within reach of the post.
      expect(front.normal[0] + back.normal[0]).toBeCloseTo(0);
      expect(front.normal[2] + back.normal[2]).toBeCloseTo(0);
      for (const p of [front, back]) {
        expect(p.position[1]).toBe(SIGN_BOARD.centreY);
        expect(Math.hypot(p.position[0] - s.position[0], p.position[2] - s.position[1])).toBeLessThan(SIGN_BOARD.w / 2);
      }
    });
  });

  it("keeps the signpost's post below the icon so it never covers it", () => {
    // The post is deeper than the board; if it reached the icon it would poke through both faces.
    expect(SIGN_POST.width).toBeGreaterThan(SIGN_BOARD.depth);
    expect(SIGN_POST.top).toBeLessThanOrEqual(SIGN_BOARD.centreY - SIGN_ICON_SIZE / 2);
    expect(SIGN_POST.top).toBeCloseTo(SIGN_BOARD.centreY - SIGN_BOARD.h / 2);
  });

  it("merges sign icons into one quad each with UVs inside the icon's atlas cell", () => {
    const icons = signpostIcons(difficultySigns());
    const g = signIconsGeometry(icons);
    expect(g.getAttribute("position").count).toBe(icons.length * 4);
    expect(g.index!.count).toBe(icons.length * 6);
    const uv = g.getAttribute("uv");
    icons.forEach((s, i) => {
      const [u0, v0, u1, v1] = iconCell(s.icon);
      for (let k = 0; k < 4; k++) {
        expect([u0, u1]).toContain(uv.getX(i * 4 + k));
        expect([v0, v1]).toContain(uv.getY(i * 4 + k));
      }
    });
    expect(iconCell("bread")).not.toEqual(iconCell("home"));
  });

  it("fits the whole town in the overview", () => {
    // The town's half-diagonal fits the shorter (vertical) half of the view at every facing.
    const halfDiagonal = Math.hypot(TOWN_W / 2, TOWN_D / 2);
    expect(OVERVIEW_VIEW_HEIGHT / 2).toBeGreaterThan(halfDiagonal * Math.sin(degToRad(CAMERA_PITCH_DEG)) + 3);
    expect(TOWN_CENTER).toEqual([TOWN_W / 2, TOWN_D / 2]);
  });
});

describe.skipIf(!present)("town meshes (common + style kits)", () => {
  it("paints flat tiles like the kit tiles they stand in for", async () => {
    const common = await loader.load("common");
    const samples = await sampleFlats(common);
    for (const s of Object.values(samples.ground)) {
      expect(s.kind).toBe("atlas");
      // Real UVs inside the atlas, not the all-zero fallback.
      expect(s.uv.some(([u, v]) => u > 0 && v > 0)).toBe(true);
    }
    expect(samples.water.kind).toBe("water");
    expect(samples.ground.grass.color[1]).toBeGreaterThan(samples.ground.grass.color[0]);
  });

  it("paints the meadow's patches over every grass ground piece, on the meadow tile", async () => {
    const kit = await loader.load("common");
    const grassTile = kit.manifest.atlas!.tiles.grass!;
    const common = await buildCommonLayer(kit);
    const greens = new Set<number>();
    let onGrassTile = 0;
    for (const p of common.parts) {
      if (!p.ground || p.kind !== "atlas") continue;
      const uv = p.geometry.getAttribute("uv");
      const col = p.geometry.getAttribute("color");
      for (let i = 0; i < uv.count; i++) {
        const [u, v] = [uv.getX(i), uv.getY(i)];
        if (u >= grassTile[0]! && u <= grassTile[2]! && v >= grassTile[1]! && v <= grassTile[3]!) onGrassTile++;
        if (col.getY(i) > col.getX(i) && col.getY(i) > col.getZ(i)) greens.add(Math.round(col.getY(i) * 200));
      }
    }
    // Nothing samples the flecked grass tile any more, and the greens vary across the town.
    expect(onGrassTile).toBe(0);
    expect(greens.size).toBeGreaterThan(30);
    disposeTownLayer(common);
  });

  it.each(STYLE_IDS)("merges the %s town into a few chunked meshes within the GDD budget", async (styleId) => {
    const kit = await loader.load("common");
    const common = await buildCommonLayer(kit);
    const style = await buildStyleLayer(await loader.loadStyle(styleId), kit);
    const vegetation = await buildVegetation(kit, (await sampleFlats(kit)).ground.grass);
    const meshes = common.parts.length + style.parts.length;
    // Everything the town draws: merged chunks plus the instanced vegetation (canopies and grass).
    const triangles = common.triangles + style.triangles + vegetation.triangles;
    // GDD §7.2: under 300k triangles on screen and 150 draw calls for the whole town, here with
    // everything in view at once and with headroom (M37: hidden ground faces culled at build
    // time, no river bed under the opaque water).
    expect(triangles, `${styleId}: ${triangles}`).toBeLessThan(TOWN_TRIANGLES_WITH_HEADROOM);
    expect(meshes).toBeLessThan(30);
    // Ground meshes do not cast shadows; canopies left the chunks for the sway batch.
    expect(common.parts.some((p) => p.ground)).toBe(true);
    expect(common.parts.some((p) => p.kind === "canopy")).toBe(false);
    expect(common.parts.some((p) => p.kind === "water")).toBe(true);
    // Every merged part sits inside the diorama (plus overhangs) and on or under the ground plane.
    const box = new Box3();
    for (const p of [...common.parts, ...style.parts]) box.union(p.geometry.boundingBox!);
    expect(box.min.x).toBeGreaterThan(-1);
    expect(box.max.x).toBeLessThan(TOWN_W + 1);
    expect(box.min.y).toBeGreaterThanOrEqual(TERRAIN_Y + -0.5 - 1e-3);
    expect(TERRAIN_Y + TERRAIN_TOP.grass).toBeCloseTo(0);
    // Ten buildings' hanging signs, both faces.
    expect(style.signs.length).toBeGreaterThan(0);
    expect(style.signs.length % 2).toBe(0);

    // The valley round the town (valleyMeshes.ts); its firs join the vegetation batch in the scene.
    const samples = await sampleFlats(kit);
    const valley = await buildValleyLayer(kit, samples);
    const forest = await buildVegetation(kit, samples.ground.grass, valleyPlants(), []);

    // What gameplay views draw: the far zoom around the spawn point and the square, with the
    // valley (the town's vegetation counted whole, as if none of it were culled; the valley's
    // firs, which share its batch, as the batch culls them: per instance).
    const far = ZOOM_LEVELS.at(-1)!.viewHeight;
    for (const [label, target] of [
      ["spawn", SPAWN_POINT],
      ["square", townPlaces().town_square],
      ["bridge", townPlaces().bridge],
    ] as const) {
      for (const step of [0, 1, 2, 3]) {
        const view = onScreen([common, style, valley], [target[0], target[1]], far, step);
        const firs = batchOnScreen(forest, [target[0], target[1]], far, step);
        expect(view.triangles + vegetation.triangles + firs, `${label} step ${step}`).toBeLessThan(300_000);
        expect(view.meshes).toBeLessThanOrEqual(meshes + valley.parts.length);
      }
    }
    // The overview sees everything.
    const all = onScreen([common, style], TOWN_CENTER, OVERVIEW_VIEW_HEIGHT);
    expect(all.meshes).toBe(meshes);

    // Draw calls, upper bound: every mesh in view, every caster in the shadow camera, the post
    // stack, and the local player's avatar and click marker (M13).
    const calls = estimateDrawCalls([...townDrawItems(common, style, vegetation, valley), ...playerDrawItems()]);
    expect(calls.total, JSON.stringify(calls)).toBeLessThan(DRAW_CALL_BUDGET);
    // M37: room left for the villagers and a crowd of remote players (scene/crowdPlan.ts).
    expect(calls.total, JSON.stringify(calls)).toBeLessThanOrEqual(TOWN_DRAW_CALLS_WITH_HEADROOM);
    // A full 40-player shard and all nine villagers on the square, everyone in view.
    const square = townPlaces().town_square;
    const members = Array.from({ length: 49 }, (_, i) => ({ id: `c${i}`, x: square[0] + (i % 7) - 3, z: square[1] + Math.floor(i / 7) - 3 }));
    const crowded = estimateDrawCalls([...townDrawItems(common, style, vegetation, valley), ...playerDrawItems(), ...crowdDrawItems(planCrowd(square, members))]);
    expect(crowded.total, JSON.stringify(crowded)).toBeLessThan(DRAW_CALL_BUDGET);
    disposeTownLayer(common);
    disposeTownLayer(style);
    disposeTownLayer(valley);
    disposeVegetation(vegetation);
    disposeVegetation(forest);
  });

  it("batches every plant canopy and grass cluster with a sway weight", async () => {
    const kit = await loader.load("common");
    const vegetation = await buildVegetation(kit, (await sampleFlats(kit)).ground.grass);
    const plants = townRenderPlan().modules.filter((m) => m.kit === "common" && !m.dressed && isPlantModule(m.module));
    expect(vegetation.instances.length).toBe(plants.length + townGrassTufts().length);
    // Grass clusters carry the meadow's tint where they stand; plants keep their own colours.
    expect(vegetation.instances.filter((i) => i.color).length).toBe(townGrassTufts().length);
    // One geometry per plant variant and grass look, shared by all their instances.
    expect(vegetation.geometries.length).toBeLessThan(25);
    for (const { key, geometry } of vegetation.geometries) {
      const sway = geometry.getAttribute("sway");
      expect(sway, key).toBeDefined();
      const pos = geometry.getAttribute("position");
      let top = -Infinity;
      let topSway = 0;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) > top) {
          top = pos.getY(i);
          topSway = sway.getX(i);
        }
      }
      // The top of every canopy moves with the wind; tree canopies pivot on the trunk top.
      expect(topSway, key).toBeGreaterThan(0.2);
      if (key.startsWith("tree.")) expect(Math.min(...Array.from(sway.array as Float32Array)), key).toBeGreaterThan(-0.5);
    }
    // Trunks stay in the static chunks.
    const common = await buildCommonLayer(kit);
    expect(common.parts.some((p) => p.kind === "atlas" && !p.ground)).toBe(true);
    for (const p of common.parts) p.geometry.dispose();
    disposeVegetation(vegetation);
  });

  it("preloads a style so switching to it needs nothing from the network", async () => {
    let fetches = 0;
    const counting = createKitLoader({
      baseUrl: "/",
      fetchImpl: (url: string) => {
        fetches++;
        return fetchFromPublic(url);
      },
      loadTexture: () => Promise.resolve(new Texture()),
    });
    await preloadStyle("japanese", counting);
    const before = fetches;
    expect(before).toBeGreaterThan(0);
    const layer = await buildStyleLayer(await counting.loadStyle("japanese"), await counting.load("common"));
    expect(fetches).toBe(before);
    expect(layer.kitId).toBe("japanese");
    disposeTownLayer(layer);
  });

  it("swaps the style layer without moving the buildings, and dresses the town for the style", async () => {
    const common = await loader.load("common");
    const a = await buildStyleLayer(await loader.loadStyle("european"), common);
    const b = await buildStyleLayer(await loader.loadStyle("japanese"), common);
    expect(a.kitId).toBe("european");
    expect(b.kitId).toBe("japanese");
    expect(b.signs).toEqual(a.signs);
    // Japan's dressed plants (pines, maples) sway with the Japanese atlas, its cherries with the
    // common one; Europe's swapped trees and lantern-spot bushes are common-kit plants.
    expect(b.vegetation.map((v) => v.kit).sort()).toEqual(["common", "japanese"]);
    expect(a.vegetation.map((v) => v.kit)).toEqual(["common"]);
    expect(b.parts.some((p) => p.kit === "japanese")).toBe(true);
    for (const layer of [a, b]) {
      for (const p of layer.parts) expect(p.kind, `${layer.kitId} ${p.kit}`).not.toBe("canopy");
      disposeTownLayer(layer);
    }
  });
});

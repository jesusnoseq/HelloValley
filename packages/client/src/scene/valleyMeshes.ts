import { BufferAttribute, BufferGeometry, Color, Matrix4 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { cellHash, TOWN_BOUNDS, type TownModulePlacement, VALLEY_WATER_Y, valleyDiagonal, valleyGrid, valleyTrees } from "@hellovalley/shared";
import { placementMatrix } from "./buildingMeshes";
import type { LoadedKit } from "./kitLoader";
import { meadowTint, meadowUvMap } from "./meadow";
import { FLAT_UV_INSET, type FlatSample, type FlatSamples, type TownLayer, type TownMeshPart, WHOLE_TOWN_CHUNK } from "./townMeshes";

/**
 * The mountains around the town (shared/world/valley.ts) as meshes: the height grid as flat-shaded
 * facets painted with the common kit's atlas material (meadow, forest floor, rock and snow by
 * height and slope), the river's water running out through the gorges, the trunks of the slope
 * firs (their crowns sway in the vegetation batch, `valleyPlants`) and, at the valley's outer
 * edge, the cut side of the diorama base. Next to the town the facets are 1 m cells painted
 * exactly like the town's flat grass, so the seam does not show.
 */

/** Bottom of the diorama base under the valley's outer edge. */
export const VALLEY_BASE_Y = -3;
/**
 * Ground chunks: north and south of the town (corners included) and its two long sides together,
 * so views near one end cull the other (three draw calls; the town's budget has room for three
 * more than the old base walls). The firs' trunks are merged into them, so they take no draw call
 * of their own and cast no shadow (their crowns, in the vegetation batch, do).
 */
export const VALLEY_CHUNKS = 3;

const linear = (hex: string): [number, number, number] => new Color(hex).toArray() as [number, number, number];
/** Valley colours (sRGB in, linear out); the meadow next to the town is the town's grass sample. */
export const VALLEY_COLORS = {
  hill: linear("#7a9a45"),
  rock: linear("#9a8f80"),
  darkRock: linear("#766d63"),
  snow: linear("#f3f5f8"),
  soil: linear("#8a6a52"),
  bank: linear("#8f5f3a"),
} as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const mix = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t];

/**
 * Colour of one facet from its centre height, its normal's y and a per-facet hash: the town's
 * grass on the flat meadow, greener hills, rock on steep faces and high up, snow on the peaks.
 */
export function facetColor(grass: readonly number[], y: number, ny: number, hash: number): [number, number, number] {
  // The river's earth banks and bed (the bed is under the opaque water).
  if (y < -0.01) return [...VALLEY_COLORS.bank];
  if (y < 0.05 && ny > 0.999) return [grass[0]!, grass[1]!, grass[2]!];
  let c = mix(grass, VALLEY_COLORS.hill, smoothstep(0.2, 9, y));
  const rock = Math.max(smoothstep(0.8, 0.6, ny + (hash - 0.5) * 0.06), smoothstep(13, 20, y + (hash - 0.5) * 6));
  c = mix(c, mix(VALLEY_COLORS.rock, VALLEY_COLORS.darkRock, hash), rock);
  const snow = smoothstep(22, 26, y + (hash - 0.5) * 5) * smoothstep(0.45, 0.65, ny);
  c = mix(c, VALLEY_COLORS.snow, snow);
  // Each facet a shade lighter or darker, for the low-poly look (the flat meadow excepted).
  const k = 1 + (hash - 0.5) * 0.1 * smoothstep(0, 1.5, y);
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** The grass swatch tinted by the meadow at a point (meadow.ts). */
function meadowGrass(grass: readonly number[], p: readonly number[]): [number, number, number] {
  const t = meadowTint(p[0]!, p[2]!);
  return [grass[0]! * t[0], grass[1]! * t[1], grass[2]! * t[2]];
}

/** An atlas tile's corner UVs (front-left, front-right, back-left, back-right), inset like the flat tiles. */
function tileUvs(rect: readonly number[] | undefined, fallback: [number, number][]): [number, number][] {
  if (!rect) return fallback;
  const [u0, v0, u1, v1] = rect as [number, number, number, number];
  const mu = (u0 + u1) / 2;
  const mv = (v0 + v1) / 2;
  const hu = ((u1 - u0) / 2) * FLAT_UV_INSET;
  const hv = ((v1 - v0) / 2) * FLAT_UV_INSET;
  return [
    [mu - hu, mv + hv],
    [mu + hu, mv + hv],
    [mu - hu, mv - hv],
    [mu + hu, mv - hv],
  ];
}

/**
 * Where a cell's two edges fall across the tile (0–1): their place in their metre, or the whole
 * tile. Odd metres are mirrored, like the town's flat grass (townMeshes `flatMirror`), so the
 * tiles meet without seams.
 */
function cellSpan(a: number, b: number): [number, number] {
  if (b - a > 1 + 1e-6) return [0, 1];
  const metre = Math.floor((a + b) / 2);
  const span: [number, number] = [Math.max(0, a - metre), Math.min(1, b - metre)];
  return Math.abs(metre) % 2 === 1 ? [1 - span[0], 1 - span[1]] : span;
}

/** The UV at (fx, fz) across a tile given by its corner UVs (front-left, front-right, back-left, back-right; fz = 1 at the front). */
function tileAt(uv: readonly [number, number][], fx: number, fz: number): [number, number] {
  const [fl, fr, bl, br] = uv as [[number, number], [number, number], [number, number], [number, number]];
  const w = [(1 - fx) * fz, fx * fz, (1 - fx) * (1 - fz), fx * (1 - fz)];
  return [w[0]! * fl[0] + w[1]! * fr[0] + w[2]! * bl[0] + w[3]! * br[0], w[0]! * fl[1] + w[1]! * fr[1] + w[2]! * bl[1] + w[3]! * br[1]];
}

/** Which ground chunk a point outside the town belongs to (0 north and 1 south, corners included; 2 west and east). */
export function valleyChunk(_x: number, z: number): number {
  const [, z0, , z1] = TOWN_BOUNDS;
  if (z < z0) return 0;
  if (z > z1) return 1;
  return 2;
}

class Mesh {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly uv: number[] = [];
  readonly color: number[] = [];

  /**
   * One triangle with a flat normal, wound so it faces along `facing` (default: up), in one colour
   * or one per corner (a, b, c).
   */
  tri(a: number[], b: number[], c: number[], uvs: [number, number][], color: readonly number[] | readonly (readonly number[])[], facing: readonly number[] = [0, 1, 0]): void {
    const colors = (typeof color[0] === "number" ? [color, color, color] : color) as readonly (readonly number[])[];
    const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!;
    const vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    let order = [0, 1, 2];
    if (nx * facing[0]! + ny * facing[1]! + nz * facing[2]! < 0) {
      order = [0, 2, 1];
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const len = Math.hypot(nx, ny, nz) || 1;
    const pts = [a, b, c];
    for (const k of order) {
      this.position.push(pts[k]![0]!, pts[k]![1]!, pts[k]![2]!);
      this.normal.push(nx / len, ny / len, nz / len);
      this.uv.push(...uvs[k]!);
      this.color.push(colors[k]![0]!, colors[k]![1]!, colors[k]![2]!);
    }
  }

  get triangles(): number {
    return this.position.length / 9;
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute("normal", new BufferAttribute(new Float32Array(this.normal), 3));
    g.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.color), 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

/** Facet normal's y for the triangle a, b, c (upward-facing). */
function normalY(a: number[], b: number[], c: number[]): number {
  const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!;
  const vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
}

/** The ground, water and base-side geometry of the valley, plain (no kit needed): one mesh per chunk. */
export function valleyGroundGeometry(samples: Pick<FlatSamples, "ground" | "water">, tiles: Readonly<Record<string, readonly number[]>> = {}): {
  chunks: BufferGeometry[];
  water: BufferGeometry;
  triangles: number;
} {
  const { xs, zs, heights, cells } = valleyGrid();
  const grass: FlatSample = samples.ground.grass;
  // The meadow's texture, as on the town's grass (meadow.ts `MEADOW_TILE`).
  const toMeadow = meadowUvMap(tiles);
  const grassUv = toMeadow ? grass.uv.map(([u, v]) => toMeadow(u, v)) : grass.uv;
  const rockUv = tileUvs(tiles.plaster, grass.uv);
  const plainUv = tileUvs(tiles.plain, grass.uv);
  const chunks = Array.from({ length: VALLEY_CHUNKS }, () => new Mesh());
  const water = new Mesh();
  const h = (i: number, j: number) => heights[j * xs.length + i]!;
  const p = (i: number, j: number) => [xs[i]!, h(i, j), zs[j]!];

  for (const { i0, i1, j0, j1 } of cells) {
    const x0 = xs[i0]!, x1 = xs[i1]!, z0 = zs[j0]!, z1 = zs[j1]!;
    const mesh = chunks[valleyChunk((x0 + x1) / 2, (z0 + z1) / 2)]!;
    // Corners: back-left, back-right, front-left, front-right (front = +z), with their UVs.
    const bl = p(i0, j0), br = p(i1, j0), fl = p(i0, j1), fr = p(i1, j1);
    // The split valleySurface samples (the firs stand on it).
    const tris: [number[], number[], number[], number[]][] =
      valleyDiagonal(bl[1]!, br[1]!, fl[1]!, fr[1]!) === "bl-fr"
        ? [
            [bl, fr, br, [2, 1, 3]],
            [bl, fl, fr, [2, 0, 1]],
          ]
        : [
            [bl, fl, br, [2, 0, 3]],
            [br, fl, fr, [3, 0, 1]],
          ];
    const facets = tris.map(([a, b, c, k]) => {
      const y = (a[1]! + b[1]! + c[1]!) / 3;
      const ny = normalY(a, b, c);
      const hash = cellHash((a[0]! + b[0]! + c[0]!) / 3, (a[2]! + b[2]! + c[2]!) / 3, 61);
      // The facet's colour at each corner from the meadow there, so its patches run on from the
      // town's grass (the hills fade them out as they leave the grass behind).
      const colors = [a, b, c].map((v) => facetColor(meadowGrass(grass.color, v), y, ny, hash));
      return { a, b, c, k, colors, rocky: y > 12 || ny < 0.75 };
    });
    // One atlas tile per cell (UVs cannot blend between tiles): grass, or the mottled plaster on rock.
    const tile = facets.every((f) => f.rocky) ? rockUv : grassUv;
    // Cells up to 1 m wide take their share of their metre's tile, as the town's 1 m tiles do;
    // wider ones stretch it.
    const fx = cellSpan(x0, x1);
    const fz = cellSpan(z0, z1);
    const corners = [tileAt(tile, fx[0], fz[1]), tileAt(tile, fx[1], fz[1]), tileAt(tile, fx[0], fz[0]), tileAt(tile, fx[1], fz[0])];
    for (const f of facets) mesh.tri(f.a, f.b, f.c, f.k.map((k) => corners[k]!), f.colors);
    // The river runs out through the gorge: a water surface wherever the cell dips under it.
    if (Math.min(bl[1]!, br[1]!, fl[1]!, fr[1]!) < VALLEY_WATER_Y - 1e-3) {
      const y = VALLEY_WATER_Y;
      const wuv = samples.water.uv;
      water.tri([x0, y, z0], [x1, y, z1], [x1, y, z0], [wuv[2]!, wuv[1]!, wuv[3]!], samples.water.color);
      water.tri([x0, y, z0], [x0, y, z1], [x1, y, z1], [wuv[2]!, wuv[0]!, wuv[1]!], samples.water.color);
    }
  }

  // The cut side of the diorama base along the valley's outer edge, facing out.
  const last = { i: xs.length - 1, j: zs.length - 1 };
  const top = (i: number, j: number) => Math.max(h(i, j), VALLEY_WATER_Y);
  const side = (a: [number, number], b: [number, number], ta: number, tb: number, out: [number, number]) => {
    const mesh = chunks[valleyChunk((a[0] + b[0]) / 2 + out[0], (a[1] + b[1]) / 2 + out[1])]!;
    const A = [a[0], ta, a[1]], B = [b[0], tb, b[1]], C = [a[0], VALLEY_BASE_Y, a[1]], D = [b[0], VALLEY_BASE_Y, b[1]];
    const facing = [out[0], 0, out[1]];
    mesh.tri(A, B, C, [plainUv[0]!, plainUv[1]!, plainUv[2]!], VALLEY_COLORS.soil, facing);
    mesh.tri(B, D, C, [plainUv[1]!, plainUv[3]!, plainUv[2]!], VALLEY_COLORS.soil, facing);
  };
  for (let i = 0; i < last.i; i++) {
    side([xs[i]!, zs[0]!], [xs[i + 1]!, zs[0]!], top(i, 0), top(i + 1, 0), [0, -1]);
    side([xs[i]!, zs[last.j]!], [xs[i + 1]!, zs[last.j]!], top(i, last.j), top(i + 1, last.j), [0, 1]);
  }
  for (let j = 0; j < last.j; j++) {
    side([xs[0]!, zs[j]!], [xs[0]!, zs[j + 1]!], top(0, j), top(0, j + 1), [-1, 0]);
    side([xs[last.i]!, zs[j]!], [xs[last.i]!, zs[j + 1]!], top(last.i, j), top(last.i, j + 1), [1, 0]);
  }

  const triangles = chunks.reduce((n, m) => n + m.triangles, 0) + water.triangles;
  return { chunks: chunks.map((m) => m.geometry()), water: water.geometry(), triangles };
}

/** The slope firs as module placements (scaled about their pivot), for the trunks and the vegetation batch. */
export function valleyPlants(): TownModulePlacement[] {
  return valleyTrees().map((t) => ({ kit: "common", module: t.module, variant: t.variant, position: t.position, rot: t.rot, scale: t.scale }));
}

/**
 * The valley as a town layer drawn with the common kit's materials: ground chunks (they receive
 * shadows but cast none), the gorge water (river material) and the firs' trunks.
 */
export async function buildValleyLayer(common: LoadedKit, samples: FlatSamples): Promise<TownLayer> {
  const ground = valleyGroundGeometry(samples, common.manifest.atlas?.tiles ?? {});
  // The firs' trunks join the ground chunk they stand in (kit geometry shares its attributes).
  const trunks = ground.chunks.map((): BufferGeometry[] => []);
  const matrix = new Matrix4();
  for (const m of valleyPlants()) {
    const kitParts = await common.variantParts(m.module, m.variant % common.module(m.module).variants);
    const s = m.scale ?? 1;
    placementMatrix({ position: m.position, rot: m.rot, scale: [s, s, s] }, matrix);
    const chunk = valleyChunk(m.position[0], m.position[2]);
    for (const part of kitParts) if (part.kind === "atlas") trunks[chunk]?.push(part.geometry.clone().applyMatrix4(matrix).toNonIndexed());
  }
  let triangles = ground.triangles;
  const parts: TownMeshPart[] = ground.chunks.map((chunkGeometry, chunk) => {
    let geometry = chunkGeometry;
    const list = trunks[chunk]!;
    if (list.length > 0) {
      const merged = mergeGeometries([chunkGeometry, ...list], false);
      for (const g of [chunkGeometry, ...list]) g.dispose();
      if (!merged) throw new Error(`valley: could not merge chunk ${chunk}`);
      triangles += list.reduce((n, g) => n + g.getAttribute("position").count / 3, 0);
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      geometry = merged;
    }
    return { kit: common.id, chunk, kind: "atlas", ground: true, geometry };
  });
  if (ground.water.getAttribute("position").count > 0) parts.push({ kit: common.id, chunk: WHOLE_TOWN_CHUNK, kind: "water", ground: true, geometry: ground.water });
  else ground.water.dispose();
  return { kitId: "valley", parts, signs: [], vegetation: [], triangles };
}

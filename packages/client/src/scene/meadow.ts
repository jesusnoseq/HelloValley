import type { BufferGeometry } from "three";
import { meadowLushness, valueNoise } from "@hellovalley/shared";

/**
 * The meadow's colour across the world: the kit paints all grass with one swatch, which reads as
 * a flat green sheet from the gameplay camera. Here the swatch is multiplied, per vertex, by a
 * tint from the shared meadow lushness field (deep green on lush patches, a sunlit straw green on
 * dry ones) plus a fine mottle. It depends only on the world position, so the town's flat tiles,
 * its terrain pieces, the valley around it and the grass clusters all agree where they meet.
 */

/** Multipliers (linear RGB) at the dry and the lush end of the meadow. */
export const MEADOW_DRY: readonly [number, number, number] = [1.16, 1.08, 0.74];
export const MEADOW_LUSH: readonly [number, number, number] = [0.74, 0.9, 0.8];
/** Brightness range of the fine mottle (about 1.5 m blotches). */
export const MEADOW_MOTTLE = 0.1;

/** The grass colour multiplier at (x, z), in linear RGB. */
export function meadowTint(x: number, z: number, target: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const lush = meadowLushness(x, z);
  const mottle = 1 + (valueNoise(x / 1.5, z / 1.5, 73) - 0.5) * MEADOW_MOTTLE;
  for (let c = 0; c < 3; c++) target[c] = (MEADOW_DRY[c]! + (MEADOW_LUSH[c]! - MEADOW_DRY[c]!) * lush) * mottle;
  return target;
}

/**
 * The atlas tile the meadow is textured with. The kit's grass tile carries hard dark flecks that
 * repeat every metre and draw a dotted grid over open ground; the plaster tile is the same soft
 * mottle without them (the colour comes from the vertex colours either way).
 */
export const MEADOW_TILE = "plaster";

/** An atlas tile rectangle: [u0, v0, u1, v1]. */
export type AtlasRect = readonly number[];

/**
 * Moves UVs from the grass tile to the same place on the meadow tile; null when the kit's atlas
 * lacks either (fixtures), and the grass keeps its own tile.
 */
export function meadowUvMap(tiles: Readonly<Record<string, AtlasRect>> | undefined): ((u: number, v: number) => [number, number]) | null {
  const from = tiles?.grass;
  const to = tiles?.[MEADOW_TILE];
  if (!from || !to) return null;
  const [a0, b0, a1, b1] = from as [number, number, number, number];
  const [c0, d0, c1, d1] = to as [number, number, number, number];
  return (u, v) => [c0 + ((u - a0) / (a1 - a0)) * (c1 - c0), d0 + ((v - b0) / (b1 - b0)) * (d1 - d0)];
}

/** Whether a UV lies on the given atlas tile. */
const onTile = (rect: AtlasRect, u: number, v: number) => u >= rect[0]! - 1e-4 && u <= rect[2]! + 1e-4 && v >= rect[1]! - 1e-4 && v <= rect[3]! + 1e-4;

/**
 * Whether a vertex colour is the grass swatch: the kit jitters its vertex colours by a few percent,
 * so each channel may sit within `MEADOW_SWATCH_RANGE` of the swatch as long as all three move
 * together (same hue). The darker earth and shaded rims of banks and edges fail that.
 */
export const MEADOW_SWATCH_RANGE = 0.12;
export function isGrassSwatch(r: number, g: number, b: number, grass: readonly number[]): boolean {
  const k = [r / grass[0]!, g / grass[1]!, b / grass[2]!];
  const lo = Math.min(...k);
  const hi = Math.max(...k);
  return lo > 1 - MEADOW_SWATCH_RANGE && hi < 1 + MEADOW_SWATCH_RANGE && hi - lo < MEADOW_SWATCH_RANGE / 2;
}

/**
 * Tint every vertex painted with the grass swatch by the meadow at its (world) position: flat
 * tiles, the grass margins of path, cobble and sand edges, and river banks. Other colours (paths,
 * stones, earth) are left alone. With `tiles`, every vertex that samples the grass tile moves to
 * the meadow tile, whatever its colour, so no triangle stretches across two atlas tiles. Returns
 * how many vertices were tinted.
 */
export function paintMeadow(geometry: BufferGeometry, grass: readonly number[], tiles?: Readonly<Record<string, AtlasRect>>): number {
  const pos = geometry.getAttribute("position");
  const col = geometry.getAttribute("color");
  if (!pos || !col) return 0;
  const uv = geometry.getAttribute("uv");
  const remap = uv ? meadowUvMap(tiles) : null;
  const tint: [number, number, number] = [0, 0, 0];
  let n = 0;
  let moved = 0;
  for (let i = 0; i < pos.count; i++) {
    if (remap && onTile(tiles!.grass!, uv.getX(i), uv.getY(i))) {
      uv.setXY(i, ...remap(uv.getX(i), uv.getY(i)));
      moved++;
    }
    const r = col.getX(i);
    const g = col.getY(i);
    const b = col.getZ(i);
    if (!isGrassSwatch(r, g, b, grass)) continue;
    meadowTint(pos.getX(i), pos.getZ(i), tint);
    col.setXYZ(i, r * tint[0], g * tint[1], b * tint[2]);
    n++;
  }
  if (n > 0) col.needsUpdate = true;
  if (moved > 0) uv.needsUpdate = true;
  return n;
}

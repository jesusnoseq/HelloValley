import { rotateXZ } from "../buildings/schema";
import { cellHash } from "./hash";
import { TERRAIN_TOP, TERRAIN_Y } from "./terrain";
import { type Area, TOWN_BOUNDS, TOWN_D, TOWN_GROUND, TOWN_W, type Vec2 } from "./town";

/**
 * The valley around the town: a ring of mountains instead of a cut edge. Grass foothills rise from
 * the town's edge, with a fir forest on the lower slopes, rock higher up and snow on the peaks.
 * Each river reach leaves the map through a gorge. It is scenery only: nobody walks there (the nav
 * grid ends at the town edge), the server never reads it, and it is the same in every style.
 *
 * The mountains must never hide the town. The camera is orthographic and always looks down at
 * CAMERA_PITCH_DEG along one of four diagonals (client scene/cameraMath.ts), so a point outside
 * the town hides walkable ground only if it rises above the line of sight from that ground to
 * the camera. `occlusionCeiling` is the lowest such line over the four facings. The terrain and
 * every tree stay under it.
 *
 * Town frame (terrain.ts): metres, x east, z south, y up. The grass top of the town is y = 0.
 */

/** How far the valley reaches past the town edge, in metres (enough for the far zoom at the corners). */
export const VALLEY_MARGIN = 72;
/** The valley's outer edge, where the diorama base shows its cut. Gameplay views never reach it. */
export const VALLEY_BOUNDS: Area = [TOWN_BOUNDS[0] - VALLEY_MARGIN, TOWN_BOUNDS[1] - VALLEY_MARGIN, TOWN_BOUNDS[2] + VALLEY_MARGIN, TOWN_BOUNDS[3] + VALLEY_MARGIN];
/** Where players can stand (the nav grid's walkable box, navgrid.ts), which the mountains must not hide. */
export const VALLEY_WATCHED_AREA: Area = [1, 1, TOWN_W - 1, TOWN_D - 1];

/** Camera pitch in degrees (equals CAMERA_PITCH_DEG, client scene/cameraMath.ts; a client test checks it). */
export const VALLEY_VIEW_PITCH_DEG = 35;
const TAN_PITCH = Math.tan((VALLEY_VIEW_PITCH_DEG * Math.PI) / 180);
/** Horizontal unit vectors towards the camera at its four facings (yaw 45° + k·90°). */
const VIEW_DIRS: readonly Vec2[] = [
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

/** Typical crest height in metres, before the noise. */
export const VALLEY_PEAK = 26;
/** Share of the occlusion ceiling the terrain may use (margin for the facets between samples). */
export const VALLEY_CEILING_SHARE = 0.6;
/** Water surface and bed of the river (the bank pieces' heights, sunk like the town terrain). */
export const VALLEY_WATER_Y = TERRAIN_Y + TERRAIN_TOP.water;
export const VALLEY_BED_Y = TERRAIN_Y - 0.45;
/**
 * Cross-section of the river bank pieces (common kit bank.straight, sunk like the town terrain):
 * [distance from the bank line out of the water, height]. The land starts to drop 25 cm before the
 * bank line, meets the water on it and reaches the bed 20 cm out into the river.
 */
export const VALLEY_BANK_PROFILE: readonly (readonly [number, number])[] = [
  [0.25, 0],
  [0, VALLEY_WATER_Y + 0.012],
  [-0.2, VALLEY_BED_Y],
];

function bankHeight(outOfWater: number): number {
  const p = VALLEY_BANK_PROFILE;
  if (outOfWater >= p[0]![0]) return 0;
  for (let k = 1; k < p.length; k++) {
    const [r1, y1] = p[k]!;
    const [r0, y0] = p[k - 1]!;
    if (outOfWater >= r1) return y1 + ((y0 - y1) * (outOfWater - r1)) / (r0 - r1);
  }
  return VALLEY_BED_Y;
}

// ---------------------------------------------------------------------------------------------
// Noise

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Value noise in [0, 1) on an integer lattice, smoothly interpolated. */
export function valueNoise(x: number, z: number, salt: number): number {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const fx = x - i;
  const fz = z - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  // cellHash floors twice its inputs, so halves keep each lattice point distinct.
  const at = (a: number, b: number) => cellHash(a / 2, b / 2, salt);
  const top = at(i, j) + (at(i + 1, j) - at(i, j)) * u;
  const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u;
  return top + (bottom - top) * v;
}

/** Three octaves of value noise, normalised to [0, 1). */
function fbm(x: number, z: number, salt: number): number {
  return (valueNoise(x, z, salt) * 4 + valueNoise(x * 2.03, z * 2.03, salt + 1) * 2 + valueNoise(x * 4.1, z * 4.1, salt + 2)) / 7;
}

/** Ridged noise in [0, 1]: sharp crests where the value noise crosses its middle. */
function ridged(x: number, z: number, salt: number): number {
  const n = 1 - Math.abs(valueNoise(x, z, salt) * 2 - 1);
  return n * n;
}

// ---------------------------------------------------------------------------------------------
// Shape

/** Distance in metres from a point to the town's edge (0 inside the town). */
export function townEdgeDistance(x: number, z: number, area: Area = TOWN_BOUNDS): number {
  const dx = Math.max(area[0] - x, 0, x - area[2]);
  const dz = Math.max(area[1] - z, 0, z - area[3]);
  return Math.hypot(dx, dz);
}

/** Distance along a ray from (x, z) in direction (dx, dz) to where it enters `area`, or Infinity. */
function rayEntry(x: number, z: number, dx: number, dz: number, area: Area): number {
  let near = 0;
  let far = Infinity;
  for (const [p, d, lo, hi] of [
    [x, dx, area[0], area[2]],
    [z, dz, area[1], area[3]],
  ] as const) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return Infinity;
      continue;
    }
    const a = (lo - p) / d;
    const b = (hi - p) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : Infinity;
}

/**
 * The highest a point at (x, z) may reach without hiding any walkable ground (at `eye` metres
 * above it) from the camera at any of its four facings: the lowest line of sight passing over it.
 * Infinity where no line of sight from the town passes over the point.
 */
export function occlusionCeiling(x: number, z: number, eye = 0): number {
  let ceiling = Infinity;
  for (const [cx, cz] of VIEW_DIRS) {
    // Walk away from the camera: the first walkable point behind (x, z) is the one it could hide.
    const u = rayEntry(x, z, -cx, -cz, VALLEY_WATCHED_AREA);
    ceiling = Math.min(ceiling, eye + TAN_PITCH * u);
  }
  return ceiling;
}

/** A river reach that leaves the town: its centre line (z) and half-width, and which side it leaves by. */
export interface ValleyRiver {
  side: "west" | "east";
  z: number;
  halfWidth: number;
}

/** The river reaches at the town's west and east edges (town.ts TOWN_GROUND). */
export const VALLEY_RIVERS: readonly ValleyRiver[] = TOWN_GROUND.filter((g) => g.ground === "water" && (g.area[0] === 0 || g.area[2] === TOWN_W)).map(
  ({ area }): ValleyRiver => ({ side: area[0] === 0 ? "west" : "east", z: (area[1] + area[3]) / 2, halfWidth: (area[3] - area[1]) / 2 }),
);

/** The river reach whose gorge (x, z) lies in, with its distance from the centre line. */
function riverNear(x: number, z: number): { river: ValleyRiver; distance: number } | null {
  let best: { river: ValleyRiver; distance: number } | null = null;
  for (const river of VALLEY_RIVERS) {
    // On the town edge too, where the valley's channel meets the town's river banks.
    const outside = river.side === "west" ? x <= TOWN_BOUNDS[0] : x >= TOWN_BOUNDS[2];
    if (!outside) continue;
    const distance = Math.abs(z - river.z);
    if (!best || distance < best.distance) best = { river, distance };
  }
  return best;
}

/**
 * Terrain height at (x, z): 0 in the town; outside, foothills that rise into a ring of peaks, cut
 * by a gorge with the river at the bottom where each river reach leaves the town.
 */
export function valleyHeight(x: number, z: number): number {
  const d = townEdgeDistance(x, z);
  const river = riverNear(x, z);
  if (d <= 0 && !river) return 0;
  // Foothills, then mountains: the rise flattens out towards the crest height.
  const rise = 1 - Math.exp(-((d / 30) ** 2));
  const massif = 0.6 + 0.8 * fbm(x / 34, z / 34, 11);
  const crags = ridged(x / 10, z / 10, 23) * 8 * smoothstep(16, 48, d);
  const knolls = (fbm(x / 6, z / 6, 31) - 0.5) * 1.6 * smoothstep(2, 10, d);
  // Past the crest the range falls away again, so near the valley's cut edge the view passes over
  // the low rim onto the range's back slope instead of meeting the cut.
  const back = 1 - 0.65 * smoothstep(46, VALLEY_MARGIN, d);
  let h = (VALLEY_PEAK * rise * massif + crags) * back + knolls;
  if (river) {
    // The gorge: a flat riverside meadow, then walls that rise to the full height.
    const w = river.river.halfWidth;
    h *= smoothstep(w + 2, w + 18, river.distance) ** 1.5;
  }
  h = Math.max(0, Math.min(h, VALLEY_CEILING_SHARE * occlusionCeiling(x, z)));
  if (river && river.distance < river.river.halfWidth + VALLEY_BANK_PROFILE[0]![0]) {
    // The river channel, shaped like the town's bank pieces so the two meet without a gap (the
    // grid has a line at each corner of the profile).
    h = Math.min(h, bankHeight(river.distance - river.river.halfWidth));
  }
  return h;
}

// ---------------------------------------------------------------------------------------------
// Grid

/** Grid steps outwards from the town edge: 1 m next to the town (to match its grass), then wider. */
const OUTWARD_STEPS = [1, 1, 1, 1, 2, 3, 4, 6] as const;
const FAR_STEP = 8;
/** Width of the band round the town drawn in 1 m cells along the edge too. */
export const VALLEY_NEAR_BAND = 4;
/** Cell size along the town's edge beyond the near band (the town is 63 x 99 m: both divide by 3). */
export const VALLEY_FAR_ALONG = 3;
/** How far either side of a river the gorge keeps every grid line (the bank profile needs them). */
const GORGE_KEEP = 3;

/** Steps that add up to `length`, following OUTWARD_STEPS then FAR_STEP (the last one shortened). */
function outwardOffsets(length: number): number[] {
  const out: number[] = [];
  let at = 0;
  for (let k = 0; at < length - 1e-6; k++) {
    at = Math.min(length, at + (OUTWARD_STEPS[k] ?? FAR_STEP));
    // Drop a sliver step: the last line moves out to the edge instead.
    if (length - at > 0 && length - at < 1) at = length;
    out.push(at);
  }
  return out;
}

/** Grid lines along one axis: 1 m across the town, widening outwards to the valley edge. */
export function valleyAxis(lo: number, hi: number, margin = VALLEY_MARGIN): number[] {
  const inside: number[] = [];
  for (let v = lo; v <= hi + 1e-6; v += 1) inside.push(v);
  const out = outwardOffsets(margin);
  return [...out.map((o) => lo - o).reverse(), ...inside, ...out.map((o) => hi + o)];
}

/** One drawn cell: the grid lines at its sides (indices into xs and zs). Far from the town a cell spans several lines. */
export interface ValleyCell {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

/**
 * The valley's height grid: lines along x and z, the height at each crossing (row-major, z rows),
 * and the cells drawn over it. Cells are 1 m along the town's edge in the near band and
 * VALLEY_FAR_ALONG beyond it (but for the gorges); the heights on the lines a far cell skips are
 * interpolated along its side, so neighbouring cells meet without cracks.
 */
export interface ValleyGrid {
  xs: number[];
  zs: number[];
  heights: Float32Array;
  cells: ValleyCell[];
  /** The cell over each line-to-line square (row-major over xs.length - 1), or -1 in the town. */
  cellAt: Int32Array;
}

/** Whether the grid cell [x0, x1] x [z0, z1] is inside the town (drawn by the town, not the valley). */
export function inTown(x0: number, z0: number, x1: number, z1: number): boolean {
  return x0 >= TOWN_BOUNDS[0] - 1e-6 && z0 >= TOWN_BOUNDS[1] - 1e-6 && x1 <= TOWN_BOUNDS[2] + 1e-6 && z1 <= TOWN_BOUNDS[3] + 1e-6;
}

/**
 * Which diagonal splits a cell, from its corner heights (back-left, back-right, front-left,
 * front-right): the one with the smaller height difference, so ridges stay ridges.
 */
export function valleyDiagonal(bl: number, br: number, fl: number, fr: number): "bl-fr" | "br-fl" {
  return Math.abs(bl - fr) <= Math.abs(br - fl) ? "bl-fr" : "br-fl";
}

/** Height on a cell's two triangles at (u, v) across it (u along x, v along z, 0–1). */
function cellHeight(bl: number, br: number, fl: number, fr: number, u: number, v: number): number {
  if (valleyDiagonal(bl, br, fl, fr) === "bl-fr") return u >= v ? bl + (br - bl) * u + (fr - br) * v : bl + (fl - bl) * v + (fr - fl) * u;
  return u + v <= 1 ? bl + (br - bl) * u + (fl - bl) * v : fr + (fl - fr) * (1 - u) + (br - fr) * (1 - v);
}

/**
 * Lines kept along the town's edge beyond the near band: every VALLEY_FAR_ALONG metres, every
 * line outside the town's span, and those `keep` asks for.
 */
function farLines(lines: readonly number[], lo: number, hi: number, keep: (v: number) => boolean = () => false): boolean[] {
  const onStep = (v: number) => {
    const k = (v - lo) / VALLEY_FAR_ALONG;
    return Math.abs(k - Math.round(k)) < 1e-6;
  };
  return lines.map((v) => v < lo - 1e-6 || v > hi + 1e-6 || onStep(v) || Math.abs(v - hi) < 1e-6 || keep(v));
}

/** Set the heights on skipped lines to the straight line between the kept ones either side. */
function interpolateSkipped(heights: Float32Array, kept: readonly boolean[], at: (k: number) => number, pos: readonly number[]): void {
  let a = 0;
  for (let b = 1; b < kept.length; b++) {
    if (!kept[b]) continue;
    for (let k = a + 1; k < b; k++) heights[at(k)] = heights[at(a)]! + ((heights[at(b)]! - heights[at(a)]!) * (pos[k]! - pos[a]!)) / (pos[b]! - pos[a]!);
    a = b;
  }
}

let grid: ValleyGrid | undefined;

/** The valley's height grid and cells (computed once). */
export function valleyGrid(): ValleyGrid {
  if (grid) return grid;
  const [x0, z0, x1, z1] = TOWN_BOUNDS;
  const near = VALLEY_NEAR_BAND - 1e-6;
  const xs = valleyAxis(x0, x1);
  // Each corner of the river banks' profile gets its own line, so the banks keep their shape.
  const banks = VALLEY_RIVERS.flatMap((r) => VALLEY_BANK_PROFILE.flatMap(([o]) => [r.z - r.halfWidth - o, r.z + r.halfWidth + o]));
  const zs = [...new Set([...valleyAxis(z0, z1), ...banks])].sort((a, b) => a - b);
  const w = xs.length;
  const heights = new Float32Array(w * zs.length);
  zs.forEach((z, j) => xs.forEach((x, i) => (heights[j * w + i] = valleyHeight(x, z))));

  const keptX = farLines(xs, x0, x1);
  const keptZ = farLines(zs, z0, z1, (z) => VALLEY_RIVERS.some((r) => Math.abs(z - r.z) <= r.halfWidth + GORGE_KEEP));
  // Lines along the far rows and columns follow the sides of their (wider) cells.
  zs.forEach((z, j) => {
    if (z <= z0 - near || z >= z1 + near) interpolateSkipped(heights, keptX, (i) => j * w + i, xs);
  });
  xs.forEach((x, i) => {
    if (x <= x0 - near || x >= x1 + near) interpolateSkipped(heights, keptZ, (j) => j * w + i, zs);
  });

  const cells: ValleyCell[] = [];
  const cellAt = new Int32Array((w - 1) * (zs.length - 1)).fill(-1);
  const add = (i0: number, i1: number, j0: number, j1: number) => {
    const id = cells.push({ i0, i1, j0, j1 }) - 1;
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) cellAt[j * (w - 1) + i] = id;
  };
  /** Consecutive line pairs from `from` to `to`, skipping the unkept lines when `coarse`. */
  const runs = (kept: readonly boolean[], from: number, to: number, coarse: boolean, each: (a: number, b: number) => void) => {
    let a = from;
    for (let b = from + 1; b <= to; b++) {
      if (coarse && !kept[b] && b < to) continue;
      each(a, b);
      a = b;
    }
  };
  for (let j = 0; j < zs.length - 1; j++) {
    if (zs[j]! >= z0 - 1e-6 && zs[j + 1]! <= z1 + 1e-6) continue;
    // North and south of the town, corners included: cells along x, wider in the far rows.
    const far = zs[j + 1]! <= z0 - near || zs[j]! >= z1 + near;
    runs(keptX, 0, w - 1, far, (a, b) => add(a, b, j, j + 1));
  }
  const top = zs.findIndex((z) => Math.abs(z - z0) < 1e-6);
  const bottom = zs.findIndex((z) => Math.abs(z - z1) < 1e-6);
  for (let i = 0; i < w - 1; i++) {
    if (xs[i]! >= x0 - 1e-6 && xs[i + 1]! <= x1 + 1e-6) continue;
    // West and east of the town: cells along z, longer in the far columns.
    const far = xs[i + 1]! <= x0 - near || xs[i]! >= x1 + near;
    runs(keptZ, top, bottom, far, (a, b) => add(i, i + 1, a, b));
  }
  return (grid = { xs, zs, heights, cells, cellAt });
}

/** Index of the grid line at or before `v` (clamped to the grid's cells). */
function lineBefore(lines: readonly number[], v: number): number {
  let lo = 0;
  let hi = lines.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]! <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Height of the drawn valley surface at (x, z): 0 in the town; outside, the grid's cells as triangulated. */
export function valleySurface(x: number, z: number): number {
  const { xs, zs, heights, cells, cellAt } = valleyGrid();
  const id = cellAt[lineBefore(zs, z) * (xs.length - 1) + lineBefore(xs, x)]!;
  if (id < 0) return 0;
  const c = cells[id]!;
  const h = (i: number, j: number) => heights[j * xs.length + i]!;
  const u = Math.min(1, Math.max(0, (x - xs[c.i0]!) / (xs[c.i1]! - xs[c.i0]!)));
  const v = Math.min(1, Math.max(0, (z - zs[c.j0]!) / (zs[c.j1]! - zs[c.j0]!)));
  return cellHeight(h(c.i0, c.j0), h(c.i1, c.j0), h(c.i0, c.j1), h(c.i1, c.j1), u, v);
}

// ---------------------------------------------------------------------------------------------
// Forest

/** One fir tree on the slopes: a common-kit module placed like a town prop, at its own scale. */
export interface ValleyTree {
  module: "tree.conifer";
  variant: number;
  /** Module pivot (the footprint's front-left corner, scaled) in the town frame, y included. */
  position: [number, number, number];
  rot: number;
  scale: number;
}

/** Height of the kit fir and its crown radius (kit manifest bounds, rounded up). */
const FIR_HEIGHT = 3.8;
const FIR_RADIUS = 0.85;
const FOREST_SPACING = 3.2;

let forest: ValleyTree[] | undefined;

/**
 * Firs on the lower slopes, in clumps: on a jittered grid, where the ground is low and not too
 * steep, out of the gorges, and never tall enough to hide anyone in the town.
 */
export function valleyTrees(): readonly ValleyTree[] {
  if (forest) return forest;
  const trees: ValleyTree[] = [];
  const [x0, z0, x1, z1] = VALLEY_BOUNDS;
  for (let gz = z0 + FOREST_SPACING / 2; gz < z1; gz += FOREST_SPACING) {
    for (let gx = x0 + FOREST_SPACING / 2; gx < x1; gx += FOREST_SPACING) {
      const x = gx + (cellHash(gx, gz, 51) - 0.5) * FOREST_SPACING * 0.8;
      const z = gz + (cellHash(gx, gz, 52) - 0.5) * FOREST_SPACING * 0.8;
      const d = townEdgeDistance(x, z);
      if (d < 2.5 || d > 40) continue;
      // Clumps: dense where the noise is high, thinning out higher up.
      const density = fbm(x / 16, z / 16, 41) - 0.06 * Math.max(0, valleyHeight(x, z) - 4);
      if (density < 0.5 || cellHash(gx, gz, 53) > 0.85) continue;
      const river = riverNear(x, z);
      if (river && river.distance < river.river.halfWidth + 3) continue;
      const around = [
        [0, 0],
        [0.7, 0],
        [-0.7, 0],
        [0, 0.7],
        [0, -0.7],
      ].map(([ox, oz]) => valleySurface(x + ox!, z + oz!));
      const ground = Math.min(...around);
      if (ground > 14 || Math.max(...around) - ground > 1.2) continue;
      const scale = 0.85 + 0.55 * cellHash(gx, gz, 54) + Math.min(0.5, d / 60);
      // The crown's top, checked at its edges too, stays under every line of sight.
      const top = ground + FIR_HEIGHT * scale;
      const r = FIR_RADIUS * scale;
      const ceiling = Math.min(...[[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].map(([ox, oz]) => occlusionCeiling(x + ox!, z + oz!)));
      if (top > ceiling) continue;
      const rot = Math.floor(cellHash(gx, gz, 55) * 4);
      // The kit fir stands at (1, -1) from its pivot (its base socket).
      const [bx, bz] = rotateXZ(scale, -scale, rot);
      trees.push({ module: "tree.conifer", variant: Math.floor(cellHash(gx, gz, 56) * 3), position: [x - bx, ground - 0.05, z - bz], rot, scale });
    }
  }
  return (forest = trees);
}

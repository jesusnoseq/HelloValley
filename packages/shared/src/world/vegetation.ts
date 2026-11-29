import { townBlockers } from "./navgrid";
import { cellHash } from "./hash";
import { valueNoise } from "./valley";
import { groundIndex, type GroundMap } from "./terrain";
import { type Area, townGround } from "./town";

/**
 * Swaying vegetation (build plan M12): which town modules are plants (their canopies sway in the
 * client's vertex shader) and where the small grass and flower clusters grow. Pure data, so the
 * triangle budget of the instanced vegetation can be tested against the kit manifests.
 */

/** Common-kit modules whose `canopy` meshes sway: trees, bushes and flower beds. */
export function isPlantModule(id: string): boolean {
  return id.startsWith("tree.") || id === "bush" || id === "flowers";
}

/** Grass cluster looks: two plain tufts and two with a small bloom (pink, butter yellow). */
export const GRASS_TUFT_VARIANTS = 4;

export interface GrassTuft {
  x: number;
  z: number;
  /** Turn about +Y in radians. */
  yaw: number;
  /** Uniform scale, about 0.8–1.2. */
  scale: number;
  variant: number;
}

/**
 * Share of the open grass cells that grow a cluster, on average: the lush patches grow up to two
 * per cell and the dry ones a few (meadowLushness).
 */
export const GRASS_TUFT_SHARE = 0.11;
/** Clearance from anything that blocks walking (buildings, props, tree trunks), in metres. */
export const GRASS_TUFT_CLEARANCE = 0.35;
/** Most clusters one cell grows. */
export const GRASS_TUFTS_PER_CELL = 2;

function inArea(a: Area, x: number, z: number, margin: number): boolean {
  return x >= a[0] - margin && x <= a[2] + margin && z >= a[1] - margin && z <= a[3] + margin;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * How lush the meadow is at (x, z), in [0, 1]: patches about 8 m across with 3 m detail, the same
 * everywhere in the world (town and valley). The client paints the grass deeper green where it is
 * high and a sunlit straw green where it is low, and the grass clusters gather on the lush patches.
 */
export function meadowLushness(x: number, z: number): number {
  const n = 0.7 * valueNoise(x / 8, z / 8, 71) + 0.3 * valueNoise(x / 3, z / 3, 72);
  // Value noise bunches up around 0.5: spread it out so both ends of the range show.
  return smoothstep(0.25, 0.75, n);
}

/** Expected clusters in a cell with this lushness at this share (the mean over the town is about `share`). */
export function tuftChance(lushness: number, share: number): number {
  return share * (0.25 + 2.4 * lushness * lushness);
}

/**
 * Grass clusters on open grass: a cell grows them when it and its eight neighbours are grass (so
 * clusters keep off paths, cobbles and banks), as many as a deterministic hash and the meadow's
 * lushness give, each at a jittered point clear of every blocker.
 */
export function grassTufts(map: GroundMap, blockers: readonly Area[], share = GRASS_TUFT_SHARE): GrassTuft[] {
  const grass = groundIndex("grass");
  const at = (x: number, z: number) => (x < 0 || z < 0 || x >= map.w || z >= map.d ? -1 : map.cells[z * map.w + x]);
  const out: GrassTuft[] = [];
  for (let z = 1; z < map.d - 1; z++) {
    for (let x = 1; x < map.w - 1; x++) {
      const count = Math.min(GRASS_TUFTS_PER_CELL, Math.floor(tuftChance(meadowLushness(x + 0.5, z + 0.5), share) + cellHash(x, z, 31)));
      if (count === 0) continue;
      let open = true;
      for (let dz = -1; dz <= 1 && open; dz++) for (let dx = -1; dx <= 1 && open; dx++) open = at(x + dx, z + dz) === grass;
      if (!open) continue;
      for (let k = 0; k < count; k++) {
        const salt = 32 + k * 10;
        const px = x + 0.15 + 0.7 * cellHash(x, z, salt);
        const pz = z + 0.15 + 0.7 * cellHash(x, z, salt + 1);
        if (blockers.some((a) => inArea(a, px, pz, GRASS_TUFT_CLEARANCE))) continue;
        const v = cellHash(x, z, salt + 2);
        out.push({
          x: px,
          z: pz,
          yaw: cellHash(x, z, salt + 3) * Math.PI * 2,
          scale: 0.8 + 0.4 * cellHash(x, z, salt + 4),
          variant: v < 0.4 ? 0 : v < 0.8 ? 1 : v < 0.9 ? 2 : 3,
        });
      }
    }
  }
  return out;
}

let tufts: GrassTuft[] | undefined;

/** The town's grass clusters (computed once). */
export function townGrassTufts(): readonly GrassTuft[] {
  return (tufts ??= grassTufts(
    townGround(),
    townBlockers().map((b) => b.area),
  ));
}

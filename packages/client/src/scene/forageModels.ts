import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CatmullRomCurve3,
  Color,
  type ColorRepresentation,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  ExtrudeGeometry,
  IcosahedronGeometry,
  LatheGeometry,
  Matrix4,
  Quaternion,
  Shape,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { COLLECTIBLE_IDS, type CollectibleId } from "@hellovalley/shared";

/**
 * Low-poly models of everything that lies on the ground in town (build plan M28, GDD §5.3): the 14
 * forage finds and the 6 lost villager belongings, one model each. Every model is built here from
 * three primitives into one merged, vertex-coloured geometry (one draw call per spawn), with its
 * base on the ground (y = 0) and centred on the spawn point. Sizes are a little larger than life so
 * they read from the isometric camera.
 *
 * `finish` picks the material: metal, glass and crystal are "shiny", the rest "matte".
 */

export type ForageFinish = "matte" | "shiny";

export interface ForageModel {
  geometry: BufferGeometry;
  finish: ForageFinish;
}

/** Most triangles one model may have (22 spawns a day stay well under 10k triangles). */
export const FORAGE_MODEL_MAX_TRIANGLES = 600;

type Vec3 = readonly [number, number, number];

interface Transform {
  p?: Vec3;
  r?: Vec3;
  s?: Vec3 | number;
}

interface PartOptions extends Transform {
  color: ColorRepresentation;
  /** Per-vertex colour from the part's local position (before its transform). */
  paint?: (v: Vector3) => ColorRepresentation;
  /** Moves each vertex in local space (before its transform); normals are recomputed. */
  deform?: (v: Vector3) => void;
  /** "flat": faceted normals; "smooth": weld the seams and smooth the normals. */
  shade?: "flat" | "smooth";
}

function matrixOf({ p = [0, 0, 0], r = [0, 0, 0], s = 1 }: Transform): Matrix4 {
  const scale = typeof s === "number" ? new Vector3(s, s, s) : new Vector3(...s);
  return new Matrix4().compose(new Vector3(...p), new Quaternion().setFromEuler(new Euler(...r)), scale);
}

/** Collects coloured parts under a stack of transforms and merges them into one geometry. */
class ModelBuilder {
  private readonly parts: BufferGeometry[] = [];
  private readonly stack: Matrix4[] = [new Matrix4()];

  /** Parts added inside `fn` are placed in this transform's frame. */
  group(t: Transform, fn: () => void): void {
    this.stack.push(this.top().clone().multiply(matrixOf(t)));
    fn();
    this.stack.pop();
  }

  add(geometry: BufferGeometry, options: PartOptions): void {
    let g = geometry;
    g.deleteAttribute("uv");
    const v = new Vector3();
    if (options.deform) {
      const pos = g.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        options.deform(v.fromBufferAttribute(pos, i));
        pos.setXYZ(i, v.x, v.y, v.z);
      }
    }
    if (options.shade === "flat") {
      g = swap(g, g.index ? g.toNonIndexed() : g);
      g.computeVertexNormals();
    } else if (options.shade === "smooth") {
      g.deleteAttribute("normal");
      g = swap(g, mergeVertices(g, 1e-4));
      g.computeVertexNormals();
    } else if (options.deform) {
      g.computeVertexNormals();
    }
    const pos = g.getAttribute("position");
    const colors = new Float32Array(pos.count * 3);
    const base = new Color(options.color);
    const c = new Color();
    for (let i = 0; i < pos.count; i++) {
      const col = options.paint ? c.set(options.paint(v.fromBufferAttribute(pos, i))) : base;
      colors.set([col.r, col.g, col.b], i * 3);
    }
    g.setAttribute("color", new BufferAttribute(colors, 3));
    if (!g.index) g.setIndex(Array.from({ length: pos.count }, (_, i) => i));
    g.applyMatrix4(this.top().clone().multiply(matrixOf(options)));
    this.parts.push(g);
  }

  build(): BufferGeometry {
    const merged = mergeGeometries(this.parts, false);
    for (const g of this.parts) g.dispose();
    if (!merged) throw new Error("forage model: parts do not merge");
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  }

  private top(): Matrix4 {
    return this.stack[this.stack.length - 1]!;
  }
}

function swap(old: BufferGeometry, next: BufferGeometry): BufferGeometry {
  if (next !== old) old.dispose();
  return next;
}

// Primitives ------------------------------------------------------------------------------------

const sphere = (r: number, w = 8, h = 6) => new SphereGeometry(r, w, h);
const cyl = (top: number, bottom: number, h: number, seg = 10) => new CylinderGeometry(top, bottom, h, seg);
const box = (x: number, y: number, z: number) => new BoxGeometry(x, y, z);
/** An upper hemisphere (open at the bottom; pair it with a disc). */
const dome = (r: number, w = 10, h = 4) => new SphereGeometry(r, w, h, 0, Math.PI * 2, 0, Math.PI / 2);
/** A solid of revolution from (radius, height) points, bottom to top. */
const lathe = (points: readonly (readonly [number, number])[], seg = 10) => new LatheGeometry(points.map(([x, y]) => new Vector2(x, y)), seg);

const mix = (a: ColorRepresentation, b: ColorRepresentation, t: number) => new Color(a).lerp(new Color(b), Math.min(1, Math.max(0, t)));
/** A colour that varies from `a` at height y0 to `b` at y1. */
const gradientY = (a: ColorRepresentation, b: ColorRepresentation, y0: number, y1: number) => (v: Vector3) => mix(a, b, (v.y - y0) / (y1 - y0));

const LEAF = "#4f8a3a";
const STEM = "#5f9a3e";

/** A leaf lying along +x from the origin: a flattened, pointed ellipsoid. */
function leaf(b: ModelBuilder, length: number, width: number, color: ColorRepresentation, t: Transform): void {
  b.group(t, () =>
    b.add(sphere(0.5, 6, 4), {
      color,
      p: [length / 2, 0, 0],
      s: [length, width * 0.2, width],
      paint: (v) => mix(color, "#2f5a26", 0.5 - v.x),
    }),
  );
}

// Forage ----------------------------------------------------------------------------------------

function daisy(b: ModelBuilder): void {
  b.add(cyl(0.008, 0.011, 0.17, 5), { color: STEM, p: [0, 0.085, 0] });
  leaf(b, 0.07, 0.035, LEAF, { p: [0, 0.01, 0], r: [0, 0.4, 0.45] });
  leaf(b, 0.06, 0.03, LEAF, { p: [0, 0.01, 0], r: [0, 3.4, 0.5] });
  b.group({ p: [0, 0.17, 0], r: [-0.35, 0, 0.15] }, () => {
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      b.group({ r: [0, a, 0] }, () => b.add(sphere(0.5, 6, 3), { color: "#fbf7ea", p: [0.04, 0, 0], s: [0.055, 0.01, 0.022] }));
    }
    b.add(sphere(0.022, 8, 4), { color: "#f2c230", p: [0, 0.004, 0], s: [1, 0.5, 1], paint: gradientY("#d99a1e", "#f6cf3c", -0.01, 0.011) });
  });
}

function poppy(b: ModelBuilder): void {
  b.add(cyl(0.007, 0.01, 0.2, 5), { color: STEM, p: [0.01, 0.1, 0], r: [0, 0, -0.1] });
  leaf(b, 0.08, 0.04, LEAF, { p: [0, 0.01, 0], r: [0, 1.2, 0.35] });
  leaf(b, 0.07, 0.035, LEAF, { p: [0, 0.01, 0], r: [0, -2.1, 0.4] });
  // A drooping bud on a second stem.
  b.add(cyl(0.006, 0.008, 0.1, 5), { color: STEM, p: [-0.025, 0.05, 0.01], r: [0, 0, 0.35] });
  b.add(sphere(0.016, 6, 4), { color: "#5f9a3e", p: [-0.045, 0.1, 0.01], s: [1, 1.4, 1] });
  b.group({ p: [0.02, 0.2, 0], r: [-0.25, 0, 0] }, () => {
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      b.group({ r: [0, a, 0] }, () =>
        b.add(sphere(0.5, 8, 5), { color: "#e0453a", p: [0.028, 0.02, 0], r: [0, 0, 0.75], s: [0.06, 0.012, 0.055], paint: (v) => mix("#a8221e", "#ea5444", v.x + 0.5) }),
      );
    }
    b.add(sphere(0.014, 6, 4), { color: "#2a1f2a", p: [0, 0.012, 0] });
  });
}

function bluebell(b: ModelBuilder): void {
  const curve = new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(0, 0.13, 0), new Vector3(0.035, 0.2, 0), new Vector3(0.09, 0.19, 0)]);
  b.add(new TubeGeometry(curve, 10, 0.006, 4), { color: STEM });
  leaf(b, 0.12, 0.025, LEAF, { p: [0, 0.005, 0], r: [0, 0.6, 0.9] });
  leaf(b, 0.11, 0.025, LEAF, { p: [0, 0.005, 0], r: [0, 2.6, 0.8] });
  const bell = [[0, 0.045], [0.014, 0.044], [0.02, 0.03], [0.024, 0.012], [0.033, 0], [0.028, 0.002], [0.018, 0.014], [0, 0.02]] as const;
  for (const [t, size] of [[0.62, 0.8], [0.8, 0.9], [0.98, 1]] as const) {
    const at = curve.getPoint(t);
    b.add(cyl(0.002, 0.002, 0.02, 3), { color: STEM, p: [at.x, at.y - 0.01, at.z] });
    b.add(lathe(bell, 8), { color: "#6f7fe0", p: [at.x, at.y - 0.02 - 0.045 * size, at.z], r: [0.15, 0, -0.2], s: size, paint: gradientY("#8f9cf0", "#4b58c0", 0, 0.045) });
  }
}

function buttonMushroom(b: ModelBuilder): void {
  const one = (x: number, z: number, size: number, tilt: number) =>
    b.group({ p: [x, 0, z], r: [tilt, 0, tilt * 0.6], s: size }, () => {
      b.add(cyl(0.017, 0.022, 0.05, 8), { color: "#efe6d6", p: [0, 0.025, 0] });
      b.add(dome(0.042, 10, 4), { color: "#efe3cf", p: [0, 0.045, 0], s: [1, 0.75, 1], paint: gradientY("#efe3cf", "#c9a983", 0.02, 0.042) });
      b.add(cyl(0.041, 0.041, 0.004, 10), { color: "#a88a6a", p: [0, 0.045, 0] });
    });
  one(0, 0, 1, 0.08);
  one(0.055, 0.03, 0.75, -0.2);
  one(-0.035, 0.045, 0.55, 0.3);
}

function chanterelle(b: ModelBuilder): void {
  const profile = [[0, 0], [0.012, 0], [0.013, 0.03], [0.026, 0.06], [0.05, 0.08], [0.056, 0.086], [0.046, 0.088], [0.02, 0.077], [0, 0.072]] as const;
  const one = (x: number, z: number, size: number, r: Vec3) =>
    b.add(lathe(profile, 12), {
      color: "#e9a23b",
      p: [x, 0, z],
      r,
      s: size,
      // A wavy, frilled rim.
      deform: (v) => {
        const rad = Math.hypot(v.x, v.z);
        if (rad > 0.035) v.y += 0.008 * Math.sin(Math.atan2(v.z, v.x) * 5) * ((rad - 0.035) / 0.02);
      },
      paint: gradientY("#f2c46a", "#e08e26", 0, 0.085),
    });
  one(0, 0, 1, [0.1, 0, -0.12]);
  one(0.06, -0.02, 0.7, [-0.15, 1, 0.2]);
  one(-0.04, 0.05, 0.6, [0.25, 2, 0]);
}

function riverShell(b: ModelBuilder): void {
  // A ribbed fan shell lying on the sand: a flattened dome pinched towards the hinge.
  const ribs = (v: Vector3) => mix("#f2d9c4", "#c99878", 0.5 + 0.5 * Math.cos(Math.atan2(v.z, v.x) * 9));
  const fan = (v: Vector3) => {
    const pinch = 0.45 + 0.55 * Math.min(1, (v.z + 0.07) / 0.1);
    v.x *= pinch;
    const a = Math.atan2(v.z, v.x);
    v.y *= 1 + 0.18 * Math.cos(a * 9);
  };
  b.add(dome(0.075, 18, 4), { color: "#f2d9c4", p: [0, 0, 0.01], s: [1, 0.38, 0.85], deform: fan, paint: ribs });
  b.add(new CylinderGeometry(0.075, 0.075, 0.003, 18), { color: "#e3c2a8", p: [0, 0.0015, 0.01], s: [1, 1, 0.85], deform: fan });
  // The hinge "ears".
  b.add(box(0.06, 0.012, 0.018), { color: "#d9b39a", p: [0, 0.006, -0.052] });
}

function spiralShell(b: ModelBuilder): void {
  // A conch: whorls shrinking along a helix towards the tip, lying on its side.
  b.group({ p: [0, 0.035, 0], r: [0, 0.5, 1.35] }, () => {
    const turns = 9;
    for (let i = 0; i < turns; i++) {
      const t = i / (turns - 1);
      const a = t * Math.PI * 3.4;
      const r = 0.04 * (1 - t) + 0.006;
      const color = i % 2 === 0 ? "#e8b7a8" : "#d39486";
      b.add(sphere(r, 7, 4), { color, p: [Math.cos(a) * 0.018 * (1 - t), -0.03 + t * 0.11, Math.sin(a) * 0.018 * (1 - t)], s: [1, 0.85, 1] });
    }
    // The pale, flared opening.
    b.add(sphere(0.034, 8, 5), { color: "#fbe6dc", p: [0.022, -0.045, 0], s: [0.6, 1.2, 0.9] });
  });
}

function smoothPebble(b: ModelBuilder): void {
  const pebble = (color: string, p: Vec3, s: Vec3, ry: number) =>
    b.add(new IcosahedronGeometry(0.5, 1), { color, p, r: [0, ry, 0], s, shade: "smooth", paint: (v) => mix(color, "#e8e6e0", (v.y + 0.5) * 0.35) });
  pebble("#8e8f8c", [0, 0.024, 0], [0.11, 0.05, 0.08], 0.3);
  pebble("#b3ada2", [0.07, 0.016, 0.035], [0.07, 0.034, 0.055], 1.4);
  pebble("#767b82", [-0.045, 0.012, 0.055], [0.05, 0.026, 0.045], 2.2);
}

function crystalPebble(b: ModelBuilder): void {
  const crystal = (h: number, r: number, p: Vec3, rot: Vec3) =>
    b.group({ p, r: rot }, () => {
      b.add(cyl(r, r * 0.9, h, 6), { color: "#9be3f0", p: [0, h / 2, 0], shade: "flat", paint: gradientY("#6fd0e4", "#d4f7fc", -h / 2, h / 2) });
      b.add(new ConeGeometry(r, r * 1.6, 6), { color: "#d6f6fb", p: [0, h + r * 0.8, 0], shade: "flat", paint: gradientY("#bdeff8", "#f2fdff", -r * 0.8, r * 0.8) });
    });
  b.add(new IcosahedronGeometry(0.5, 0), { color: "#9a9a96", p: [0, 0.015, 0], s: [0.12, 0.04, 0.1], shade: "flat" });
  crystal(0.09, 0.022, [0, 0.01, 0], [0.1, 0, -0.12]);
  crystal(0.06, 0.017, [0.03, 0.01, 0.02], [0.4, 0.5, -0.55]);
  crystal(0.05, 0.015, [-0.03, 0.01, -0.01], [-0.3, 0.3, 0.55]);
  crystal(0.035, 0.012, [-0.01, 0.01, 0.035], [0.7, 0, 0.2]);
}

function wildBerries(b: ModelBuilder): void {
  b.add(cyl(0.005, 0.007, 0.08, 4), { color: "#6a4a2a", p: [0, 0.04, 0], r: [0, 0, 0.2] });
  leaf(b, 0.08, 0.045, "#3f7a3a", { p: [0, 0.02, 0], r: [0, 0.3, 0.3] });
  leaf(b, 0.075, 0.04, "#3f7a3a", { p: [0, 0.02, 0], r: [0, 2.5, 0.35] });
  leaf(b, 0.07, 0.04, "#467f3c", { p: [0, 0.05, 0], r: [0, -1.6, 0.25] });
  const berries: Vec3[] = [[0, 0.085, 0], [0.025, 0.075, 0.012], [-0.02, 0.072, 0.018], [0.008, 0.07, -0.024], [-0.012, 0.098, -0.008], [0.018, 0.1, 0.012], [-0.028, 0.06, -0.012]];
  berries.forEach((p, i) => b.add(sphere(0.017, 7, 5), { color: i % 3 === 0 ? "#5a2366" : "#7a2f7a", p, paint: gradientY("#3e1648", "#9a4a9a", -0.017, 0.017) }));
  // A tiny highlight-free calyx on top of the cluster.
  b.add(new ConeGeometry(0.012, 0.012, 5), { color: "#3f6a32", p: [-0.01, 0.118, -0.008] });
}

function wildHerb(b: ModelBuilder): void {
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    const len = 0.1 + 0.025 * ((i * 3) % 4) / 3;
    leaf(b, len, 0.028, i % 2 ? "#5aa64a" : "#4c9440", { p: [0, 0.008, 0], r: [0, a, 0.75 + 0.15 * (i % 3)] });
  }
  // Two thin stalks with tiny white flower heads, so it reads as an herb, not grass.
  for (const [x, z, h] of [[0.012, -0.008, 0.14], [-0.01, 0.012, 0.12]] as const) {
    b.add(cyl(0.003, 0.004, h, 4), { color: STEM, p: [x, h / 2, z] });
    b.add(sphere(0.012, 6, 4), { color: "#f4f1e4", p: [x, h + 0.006, z], s: [1, 0.8, 1] });
  }
}

function mint(b: ModelBuilder): void {
  const stem = (x: number, z: number, h: number, lean: number) =>
    b.group({ p: [x, 0, z], r: [lean, 0, -lean] }, () => {
      b.add(cyl(0.005, 0.007, h, 4), { color: "#6a9a4a", p: [0, h / 2, 0] });
      const pairs = 3;
      for (let i = 0; i < pairs; i++) {
        const y = h * (0.35 + (0.6 * i) / pairs);
        const size = 1 - i * 0.2;
        for (const side of [0, Math.PI]) leaf(b, 0.055 * size, 0.04 * size, "#7fd39a", { p: [0, y, 0], r: [0, side + (i % 2) * (Math.PI / 2), 0.35] });
      }
      b.add(sphere(0.012, 6, 4), { color: "#9be3b0", p: [0, h + 0.006, 0], s: [1, 1.4, 1] });
    });
  stem(0, 0, 0.16, 0.08);
  stem(0.04, 0.025, 0.12, -0.2);
}

function oldCoin(b: ModelBuilder): void {
  // Two tarnished coins, one leaning on the other, each with a raised rim and a stamped face.
  const coin = (t: Transform) =>
    b.group(t, () => {
      b.add(cyl(0.055, 0.055, 0.012, 18), { color: "#d8b23a", paint: gradientY("#a8822a", "#e3c04a", -0.006, 0.006) });
      b.add(cyl(0.044, 0.044, 0.004, 18), { color: "#b8902a", p: [0, 0.006, 0] });
      b.add(sphere(0.016, 6, 4), { color: "#e3c45a", p: [0, 0.008, 0], s: [1, 0.3, 1.25] });
      b.add(box(0.012, 0.004, 0.012), { color: "#8a6a1e", p: [0, 0.011, 0] });
    });
  coin({ p: [0, 0.006, 0] });
  coin({ p: [0.045, 0.03, 0.02], r: [0.15, 0.4, 0.42] });
}

function oldLetter(b: ModelBuilder): void {
  // A rolled, aged scroll tied with twine, its loose end unrolled on the ground.
  const aged = (v: Vector3) => mix("#efe6cf", "#b89a6a", (Math.abs(v.y) - 0.07) / 0.03);
  b.add(new CylinderGeometry(0.028, 0.028, 0.2, 12, 6), { color: "#efe6cf", p: [0, 0.028, 0], r: [0, 0.2, Math.PI / 2], paint: aged });
  b.add(cyl(0.03, 0.03, 0.014, 12), { color: "#8a5a3a", p: [0, 0.028, 0], r: [0, 0.2, Math.PI / 2] });
  b.add(box(0.17, 0.003, 0.07), { color: "#e9dfc4", p: [0.012, 0.0015, 0.055], r: [0, 0.2, 0] });
  // Faded lines of writing on the unrolled end.
  for (let i = 0; i < 3; i++) b.add(box(0.12 - i * 0.025, 0.002, 0.005), { color: "#7a6a58", p: [0.02 - i * 0.006, 0.004, 0.068 + i * 0.014], r: [0, 0.2, 0] });
}

// Lost items ------------------------------------------------------------------------------------

function lostGlasses(b: ModelBuilder): void {
  const frame = "#5a3a2a";
  for (const x of [-0.048, 0.048]) {
    b.add(new TorusGeometry(0.038, 0.006, 5, 16), { color: frame, p: [x, 0.006, 0], r: [Math.PI / 2, 0, 0], s: [1.1, 1, 1] });
    b.add(cyl(0.037, 0.037, 0.003, 16), { color: "#cfe8f0", p: [x, 0.006, 0], s: [1.1, 1, 1] });
  }
  // The bridge arching over the nose.
  b.add(new TorusGeometry(0.014, 0.004, 4, 8, Math.PI), { color: frame, p: [0, 0.006, -0.008], r: [-Math.PI / 2, 0, 0] });
  // The temples, opened backwards, with ear hooks bent down.
  for (const side of [-1, 1]) {
    const x = side * 0.09;
    b.add(box(0.006, 0.006, 0.13), { color: frame, p: [x, 0.006, -0.065] });
    b.add(box(0.006, 0.006, 0.03), { color: frame, p: [x, -0.004, -0.137], r: [0.6, 0, 0] });
  }
}

function lostHat(b: ModelBuilder): void {
  // A straw hat: a gently waved brim, a rounded crown and a red band with a bow.
  b.add(cyl(0.17, 0.17, 0.012, 24), { color: "#e8cf8a", p: [0, 0.006, 0], paint: gradientY("#c9a95e", "#ead392", -0.006, 0.006), deform: (v) => (v.y += 0.012 * Math.cos(Math.atan2(v.z, v.x) * 2) * (Math.hypot(v.x, v.z) / 0.17)) });
  b.add(cyl(0.078, 0.088, 0.07, 18), { color: "#e3c47a", p: [0, 0.046, 0], paint: gradientY("#cfae62", "#e8cd86", -0.035, 0.035) });
  b.add(dome(0.078, 18, 4), { color: "#e8cd86", p: [0, 0.08, 0], s: [1, 0.35, 1] });
  b.add(cyl(0.09, 0.09, 0.02, 18), { color: "#c0453a", p: [0, 0.022, 0] });
  b.add(box(0.03, 0.022, 0.012), { color: "#a8362d", p: [0.09, 0.02, 0.02], r: [0, -0.4, 0.3] });
}

function lostLetter(b: ModelBuilder): void {
  // A sealed envelope: closed flap and a red wax seal.
  b.add(box(0.2, 0.012, 0.13), { color: "#f3ead6", p: [0, 0.006, 0] });
  const flap = new Shape([new Vector2(-0.1, 0), new Vector2(0.1, 0), new Vector2(0, -0.075)]);
  b.add(new ExtrudeGeometry(flap, { depth: 0.002, bevelEnabled: false }), { color: "#e4d8bc", p: [0, 0.012, -0.065], r: [-Math.PI / 2, 0, 0] });
  b.add(cyl(0.02, 0.022, 0.008, 12), { color: "#b02a2a", p: [0, 0.016, 0.008], deform: (v) => (v.x += 0.002 * Math.sin(Math.atan2(v.z, v.x) * 7)) });
  b.add(cyl(0.011, 0.011, 0.003, 10), { color: "#8a1e1e", p: [0, 0.0205, 0.008] });
}

function lostScarf(b: ModelBuilder): void {
  // A silk scarf dropped in loose folds, gold-striped at both ends, with a fringe.
  const len = 0.4;
  const fold = (v: Vector3) => {
    const x = v.x;
    v.y += 0.016 * (1 + Math.sin(x * 22)) + 0.006;
    v.z += 0.05 * Math.sin(x * 7);
  };
  const stripes = (v: Vector3) => {
    const end = Math.abs(v.x) / (len / 2);
    return end > 0.78 && Math.floor(end * 30) % 2 === 0 ? "#f2c94c" : "#c94f7c";
  };
  b.add(new BoxGeometry(len, 0.008, 0.09, 30, 1, 2), { color: "#c94f7c", deform: fold, paint: stripes });
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const z = -0.033 + i * 0.022;
      const p = new Vector3(side * (len / 2 + 0.012), 0, z);
      fold(p);
      b.add(box(0.024, 0.004, 0.005), { color: "#f2c94c", p: [p.x, p.y - 0.004, p.z] });
    }
  }
}

function lostKeys(b: ModelBuilder): void {
  // A ring of shop keys: an iron ring, a big brass key, a small iron key and a wooden tag.
  b.add(new TorusGeometry(0.026, 0.004, 5, 16), { color: "#8a8d92", p: [0, 0.004, 0], r: [Math.PI / 2, 0, 0] });
  const key = (angle: number, length: number, metal: string) =>
    b.group({ p: [0, 0.004, 0], r: [0, angle, 0] }, () => {
      b.add(cyl(0.016, 0.016, 0.006, 10), { color: metal, p: [0.04, 0, 0] });
      b.add(cyl(0.006, 0.006, 0.008, 8), { color: "#3a3a3a", p: [0.04, 0, 0] });
      b.add(box(length, 0.006, 0.008), { color: metal, p: [0.055 + length / 2, 0, 0] });
      b.add(box(0.008, 0.006, 0.014), { color: metal, p: [0.05 + length, 0, 0.008] });
      b.add(box(0.006, 0.006, 0.01), { color: metal, p: [0.04 + length, 0, 0.007] });
    });
  key(0.3, 0.07, "#c9a23a");
  key(-1.6, 0.05, "#a4a8ae");
  b.group({ p: [0, 0.004, 0], r: [0, 2.4, 0] }, () => {
    b.add(box(0.05, 0.008, 0.028), { color: "#a0703f", p: [0.05, 0, 0] });
    b.add(box(0.03, 0.009, 0.004), { color: "#6a4526", p: [0.054, 0, 0] });
  });
}

function lostPocketWatch(b: ModelBuilder): void {
  // A gold pocket watch lying face up, with its crown, bow and a trailing chain.
  b.add(cyl(0.05, 0.05, 0.018, 20), { color: "#d8b23a", p: [0, 0.009, 0], paint: gradientY("#a8822a", "#f0cf5a", -0.009, 0.009) });
  b.add(cyl(0.043, 0.043, 0.004, 20), { color: "#f7f2e4", p: [0, 0.019, 0] });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    b.add(box(0.008, 0.002, 0.003), { color: "#3a3a3a", p: [Math.cos(a) * 0.036, 0.0215, Math.sin(a) * 0.036], r: [0, -a, 0] });
  }
  b.add(box(0.022, 0.002, 0.003), { color: "#222222", p: [0.009, 0.0225, -0.004], r: [0, 0.4, 0] });
  b.add(box(0.03, 0.002, 0.002), { color: "#222222", p: [-0.004, 0.023, -0.013], r: [0, 1.25, 0] });
  b.add(cyl(0.005, 0.005, 0.004, 8), { color: "#c9a23a", p: [0, 0.024, 0] });
  b.add(cyl(0.008, 0.008, 0.012, 8), { color: "#d8b23a", p: [0, 0.009, -0.056], r: [Math.PI / 2, 0, 0] });
  b.add(new TorusGeometry(0.012, 0.003, 4, 12), { color: "#e3c45a", p: [0, 0.006, -0.072], r: [Math.PI / 2, 0, 0] });
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    b.add(sphere(0.0045, 5, 3), { color: "#c9a23a", p: [Math.sin(t * 2.6) * 0.06, 0.0045, -0.085 - t * 0.07], s: [1.5, 1, 1] });
  }
}

const BUILDERS: Readonly<Record<CollectibleId, { build: (b: ModelBuilder) => void; finish: ForageFinish }>> = {
  daisy: { build: daisy, finish: "matte" },
  poppy: { build: poppy, finish: "matte" },
  bluebell: { build: bluebell, finish: "matte" },
  button_mushroom: { build: buttonMushroom, finish: "matte" },
  chanterelle: { build: chanterelle, finish: "matte" },
  river_shell: { build: riverShell, finish: "matte" },
  spiral_shell: { build: spiralShell, finish: "matte" },
  smooth_pebble: { build: smoothPebble, finish: "matte" },
  crystal_pebble: { build: crystalPebble, finish: "shiny" },
  wild_berries: { build: wildBerries, finish: "matte" },
  wild_herb: { build: wildHerb, finish: "matte" },
  mint: { build: mint, finish: "matte" },
  old_coin: { build: oldCoin, finish: "shiny" },
  old_letter: { build: oldLetter, finish: "matte" },
  lost_glasses: { build: lostGlasses, finish: "shiny" },
  lost_hat: { build: lostHat, finish: "matte" },
  lost_letter: { build: lostLetter, finish: "matte" },
  lost_scarf: { build: lostScarf, finish: "matte" },
  lost_keys: { build: lostKeys, finish: "shiny" },
  lost_pocket_watch: { build: lostPocketWatch, finish: "shiny" },
};

/** Builds the model of one collectible (the caller owns and disposes the geometry). */
export function buildForageModel(id: CollectibleId): ForageModel {
  const def = BUILDERS[id];
  const b = new ModelBuilder();
  def.build(b);
  const geometry = b.build();
  // Rest the lowest point on the ground.
  const minY = geometry.boundingBox!.min.y;
  if (Math.abs(minY) > 1e-6) {
    geometry.translate(0, -minY, 0);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  geometry.name = `forage:${id}`;
  return { geometry, finish: def.finish };
}

/** Every collectible's model, keyed by id. */
export function buildForageModels(): Map<CollectibleId, ForageModel> {
  return new Map(COLLECTIBLE_IDS.map((id) => [id, buildForageModel(id)]));
}

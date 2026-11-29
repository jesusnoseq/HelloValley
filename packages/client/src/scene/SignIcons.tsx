import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry, CanvasTexture, MeshStandardMaterial, Quaternion, SRGBColorSpace, Vector3 } from "three";
import { SIGN_ICONS, type SignIcon } from "@hellovalley/shared";
import { type BuildingCutaway, cutawayMaterial } from "./buildingCutaway";
import type { BuildingSign } from "./buildingMeshes";

/**
 * Building icons on `sign.hanging` boards (at the board's `icon` sockets) and on the signposts
 * (Signposts.tsx). Placeholder glyphs painted into one canvas atlas, so every icon of a building or of the
 * whole town is a single merged mesh and one draw call; TODO(backlog): the hand-drawn icon set
 * (art.md) in the same atlas.
 */
export const SIGN_ICON_GLYPHS: Readonly<Record<SignIcon, string>> = {
  bread: "🥖",
  wheat: "🌾",
  basket: "🧺",
  cross: "✚",
  coffee: "☕",
  heart: "♥",
  scroll: "📜",
  book: "📚",
  teapot: "🫖",
  home: "🏠",
};

/** Icon size on the board in metres (the board is about 0.44 m square). */
export const SIGN_ICON_SIZE = 0.3;
/** Lift off the board so the icon never z-fights with it. */
const SURFACE_OFFSET = 0.004;

/** Atlas grid: cells of CELL px, ATLAS_COLS × ATLAS_COLS. */
const CELL = 128;
export const ATLAS_COLS = Math.ceil(Math.sqrt(SIGN_ICONS.length));

/** An icon's atlas cell as UV bounds [u0, v0, u1, v1] (v up, like three's flipY textures). */
export function iconCell(icon: SignIcon): [number, number, number, number] {
  const i = SIGN_ICONS.indexOf(icon);
  const col = i % ATLAS_COLS;
  const row = Math.floor(i / ATLAS_COLS);
  const step = 1 / ATLAS_COLS;
  return [col * step, 1 - (row + 1) * step, (col + 1) * step, 1 - row * step];
}

let atlasMaterial: MeshStandardMaterial | null = null;

function iconAtlasMaterial(): MeshStandardMaterial {
  if (atlasMaterial) return atlasMaterial;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CELL * ATLAS_COLS;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    SIGN_ICONS.forEach((icon, i) => {
      const x = (i % ATLAS_COLS) * CELL;
      const y = Math.floor(i / ATLAS_COLS) * CELL;
      ctx.fillStyle = "#fbf3df";
      ctx.beginPath();
      ctx.arc(x + CELL / 2, y + CELL / 2, CELL / 2 - 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#7a5a43";
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = icon === "cross" ? "#d9534f" : icon === "heart" ? "#e06c8c" : "#3d3a44";
      ctx.font = `${CELL * 0.55}px "Noto Color Emoji", "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.fillText(SIGN_ICON_GLYPHS[icon], x + CELL / 2, y + CELL / 2 + 4);
    });
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  atlasMaterial = new MeshStandardMaterial({ map, transparent: true, alphaTest: 0.5, roughness: 0.8 });
  return atlasMaterial;
}

const FORWARD = new Vector3(0, 0, 1);
const CORNERS = [
  [-0.5, -0.5],
  [0.5, -0.5],
  [0.5, 0.5],
  [-0.5, 0.5],
] as const;

/** One quad per sign, facing its normal, with UVs into the icon atlas. */
export function signIconsGeometry(signs: readonly BuildingSign[]): BufferGeometry {
  const positions = new Float32Array(signs.length * 12);
  const normals = new Float32Array(signs.length * 12);
  const uvs = new Float32Array(signs.length * 8);
  const index: number[] = [];
  const q = new Quaternion();
  const corner = new Vector3();
  signs.forEach((s, i) => {
    const normal = new Vector3(...s.normal).normalize();
    const centre = new Vector3(...s.position).addScaledVector(normal, SURFACE_OFFSET);
    q.setFromUnitVectors(FORWARD, normal);
    const [u0, v0, u1, v1] = iconCell(s.icon);
    CORNERS.forEach(([cx, cy], k) => {
      corner.set(cx * SIGN_ICON_SIZE, cy * SIGN_ICON_SIZE, 0).applyQuaternion(q).add(centre);
      positions.set([corner.x, corner.y, corner.z], (i * 4 + k) * 3);
      normals.set([normal.x, normal.y, normal.z], (i * 4 + k) * 3);
      uvs.set([cx < 0 ? u0 : u1, cy < 0 ? v0 : v1], (i * 4 + k) * 2);
    });
    const b = i * 4;
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(positions, 3));
  g.setAttribute("normal", new BufferAttribute(normals, 3));
  g.setAttribute("uv", new BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

/** All the given icons as one mesh (one draw call). */
export function SignIcons({ signs, cutaway }: { signs: readonly BuildingSign[]; cutaway?: BuildingCutaway }) {
  const geometry = useMemo(() => signIconsGeometry(signs), [signs]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useMemo(() => (cutaway ? cutawayMaterial(iconAtlasMaterial(), cutaway, false) : iconAtlasMaterial()), [cutaway]);
  useEffect(() => () => {
    if (cutaway) material.dispose();
  }, [material, cutaway]);
  if (signs.length === 0) return null;
  return <mesh geometry={geometry} material={material} />;
}

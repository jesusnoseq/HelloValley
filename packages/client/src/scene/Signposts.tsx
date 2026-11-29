import { useLayoutEffect, useMemo, useRef } from "react";
import { BoxGeometry, BufferAttribute, type BufferGeometry, Color, type InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { DifficultySign } from "@hellovalley/shared";
import type { BuildingSign } from "./buildingMeshes";
import { SignIcons } from "./SignIcons";

/**
 * The signposts in front of the buildings: a post with a cream board showing the building's icon
 * on both faces. The town's difficulty rings (GDD §4.1) decide where they stand, but the player
 * never sees a difficulty: no leaves, no levels. One instanced mesh for the posts plus one merged
 * mesh of icons from the shared atlas (SignIcons.tsx). Placeholder geometry built here;
 * TODO(backlog): a kit `sign.post` module.
 */

export const SIGN_BOARD = { w: 0.42, h: 0.38, depth: 0.05, centreY: 1.05 } as const;
/**
 * The post is deeper than the board, so it stops at the board's bottom edge: running it through
 * the board would poke out of both faces and cover the icons.
 */
export const SIGN_POST = { width: 0.08, top: SIGN_BOARD.centreY - SIGN_BOARD.h / 2 } as const;

function painted(g: BufferGeometry, hex: string): BufferGeometry {
  const c = new Color(hex);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new BufferAttribute(colors, 3));
  g.deleteAttribute("uv");
  return g;
}

function postGeometry(): BufferGeometry {
  const post = painted(new BoxGeometry(SIGN_POST.width, SIGN_POST.top, SIGN_POST.width).translate(0, SIGN_POST.top / 2, 0), "#8a6446");
  const board = painted(new BoxGeometry(SIGN_BOARD.w, SIGN_BOARD.h, SIGN_BOARD.depth).translate(0, SIGN_BOARD.centreY, 0), "#f6ecd2");
  return mergeGeometries([post, board], false)!;
}

/** The building icon centred on both faces of each board, in the town frame. */
export function signpostIcons(signs: readonly DifficultySign[]): BuildingSign[] {
  return signs.flatMap((s) => {
    const a = (s.rot * Math.PI) / 2;
    // The board faces +z before its rotation about Y by `a`.
    const front: [number, number] = [Math.sin(a), Math.cos(a)];
    return [1, -1].map((face) => {
      const z = (face * SIGN_BOARD.depth) / 2;
      return {
        icon: s.icon,
        position: [s.position[0] + front[0] * z, SIGN_BOARD.centreY, s.position[1] + front[1] * z],
        normal: [front[0] * face, 0, front[1] * face],
      };
    });
  });
}

const Y = new Vector3(0, 1, 0);

export function Signposts({ signs }: { signs: readonly DifficultySign[] }) {
  const resources = useMemo(
    () => ({
      post: postGeometry(),
      material: new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }),
    }),
    [],
  );
  const posts = useRef<InstancedMesh>(null);
  const icons = useMemo(() => signpostIcons(signs), [signs]);

  useLayoutEffect(() => {
    const p = posts.current;
    if (!p) return;
    const m = new Matrix4();
    const q = new Quaternion();
    signs.forEach((s, i) => {
      q.setFromAxisAngle(Y, (s.rot * Math.PI) / 2);
      m.compose(new Vector3(s.position[0], 0, s.position[1]), q, new Vector3(1, 1, 1));
      p.setMatrixAt(i, m);
    });
    p.instanceMatrix.needsUpdate = true;
    p.computeBoundingSphere();
  }, [signs]);

  useLayoutEffect(
    () => () => {
      resources.post.dispose();
      resources.material.dispose();
    },
    [resources],
  );

  return (
    <>
      <instancedMesh key={`posts:${signs.length}`} ref={posts} args={[resources.post, resources.material, signs.length]} castShadow receiveShadow />
      <SignIcons signs={icons} />
    </>
  );
}

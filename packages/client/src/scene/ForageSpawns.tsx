import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { type Group, MeshStandardMaterial } from "three";
import { useForage } from "../state/forageStore";
import { buildForageModels, type ForageFinish } from "./forageModels";

/** Lost items float this high above the spot (metres), bobbing and turning slowly. */
const LOST_LIFT = 0.28;
const LOST_BOB = 0.05;

/**
 * The day's forage spawns and lost items lying in town (build plan M28, GDD §5.3), from the
 * room's synced `forage` map: one low-poly model per collectible (scene/forageModels.ts). Lost
 * villager belongings float a little above the spot, bobbing, turning and faintly glowing so they
 * catch the eye ("something shiny…"). The spawn within reach grows a little; F picks it up.
 */
export function ForageSpawns({ visible }: { visible: boolean }) {
  const spawns = useForage((s) => s.spawns);
  const nearby = useForage((s) => s.nearby);
  const list = useMemo(() => Object.values(spawns), [spawns]);
  const group = useRef<Group>(null);

  const res = useMemo(() => {
    const models = buildForageModels();
    const materials = new Map<string, MeshStandardMaterial>();
    const material = (finish: ForageFinish, lost: boolean) => {
      const key = `${finish}:${lost}`;
      let m = materials.get(key);
      if (!m) {
        const shiny = finish === "shiny";
        m = new MeshStandardMaterial({
          vertexColors: true,
          // Low metalness: with no environment map, metal reads dark and muddy from above.
          roughness: shiny ? 0.32 : 0.75,
          metalness: shiny ? 0.2 : 0,
          emissive: lost ? "#fff1c4" : "#000000",
          emissiveIntensity: lost ? 0.16 : 0,
        });
        materials.set(key, m);
      }
      return m;
    };
    return { models, material, materials };
  }, []);
  useEffect(
    () => () => {
      for (const m of res.models.values()) m.geometry.dispose();
      for (const m of res.materials.values()) m.dispose();
    },
    [res],
  );

  // Lost items bob and turn so they catch the eye.
  useFrame(() => {
    const g = group.current;
    if (!g?.visible) return;
    const t = performance.now() / 1000;
    for (const child of g.children) {
      if (child.userData.lost !== true) continue;
      child.position.y = LOST_LIFT + Math.sin(t * 2 + child.position.x) * LOST_BOB;
      child.rotation.y = t * 1.2;
    }
  });

  return (
    <group ref={group} name="forage-spawns" visible={visible}>
      {list.map((s) => {
        const model = res.models.get(s.itemId);
        if (!model) return null;
        const lost = s.kind === "lost";
        return (
          <mesh
            key={s.spawnId}
            name={`forage:${s.spawnId}`}
            userData={{ lost }}
            geometry={model.geometry}
            material={res.material(model.finish, lost)}
            position={[s.x, lost ? LOST_LIFT : 0, s.z]}
            // Lost items tip towards the camera a little so their shape reads while they float.
            rotation={lost ? [0.35, 0, 0] : [0, (s.x * 7) % Math.PI, 0]}
            scale={s.spawnId === nearby ? 1.35 : 1}
            castShadow
          />
        );
      })}
    </group>
  );
}

import { type MeshStandardMaterial, Vector4 } from "three";

export const BUILDING_OCCLUDER = "buildingOccluder";

/**
 * How much nearer the camera than the avatar's feet (metres, on the ground plane) a building
 * surface must be before it is cut. Covers the body's depth and a doorway recess, so the wall
 * the player stands against is never opened.
 */
const CUTAWAY_DEPTH_MARGIN_M = 0.35;

/** World-space feet (xyz) and standing height (w). Zero height disables the cutaway. */
export type BuildingCutaway = { value: Vector4 };

export function createBuildingCutaway(): BuildingCutaway {
  return { value: new Vector4(0, 0, 0, 0) };
}

/** Keep the original lighting, textures and depth ordering. Only discard foreground fragments. */
export function cutawayMaterial(source: MeshStandardMaterial, player: BuildingCutaway, masked = true): MeshStandardMaterial {
  const material = source.clone();
  material.customProgramCacheKey = () => `building-cutaway:${masked}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.cutawayPlayer = player;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        uniform vec4 cutawayPlayer;
        varying vec3 vCutawayOffset;
        ${masked ? `attribute float ${BUILDING_OCCLUDER}; varying float vCutawayMask;` : ""}`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vCutawayOffset = mvPosition.xyz - (viewMatrix * vec4(cutawayPlayer.xyz, 1.0)).xyz;
        ${masked ? `vCutawayMask = ${BUILDING_OCCLUDER};` : ""}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform vec4 cutawayPlayer;
        varying vec3 vCutawayOffset;
        ${masked ? "varying float vCutawayMask;" : ""}

        // Repeat a 4x4 Bayer pattern at the rim; the centre is fully open.
        float cutawayDither(vec2 pixel) {
          const float bayer[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
          ivec2 cell = ivec2(mod(floor(pixel), 4.0));
          return (bayer[cell.x + cell.y * 4] + 0.5) / 16.0;
        }`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
        if (cutawayPlayer.w > 0.0 ${masked ? "&& vCutawayMask > 0.5" : ""}) {
          // World up in view space. A surface hides the avatar only when it stands between the
          // avatar and the camera on the ground plane: walls behind the avatar stay solid at any
          // height, so the hole opens only while a building really covers the player.
          vec3 up = viewMatrix[1].xyz;
          vec3 toward = vec3(0.0, 0.0, 1.0) - up.z * up;
          float nearer = dot(vCutawayOffset, toward) * inversesqrt(max(dot(toward, toward), 1e-4));
          if (nearer > ${CUTAWAY_DEPTH_MARGIN_M.toFixed(2)}) {
            float height = clamp(dot(vCutawayOffset.xy, up.xy) / max(dot(up.xy, up.xy), 1e-4), 0.0, cutawayPlayer.w);
            float edge = length(vCutawayOffset.xy - up.xy * height);
            if (edge < 0.70 && smoothstep(0.50, 0.70, edge) < cutawayDither(gl_FragCoord.xy)) discard;
          }
        }`);
  };
  return material;
}

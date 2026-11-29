import { type MeshStandardMaterial, Vector4 } from "three";

export const BUILDING_OCCLUDER = "buildingOccluder";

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
          // In the isometric view, world up projects onto view Y and also changes depth.
          // Compare with the avatar at the same screen height so walls behind it stay solid.
          vec2 up = viewMatrix[1].yz;
          float height = clamp(vCutawayOffset.y / up.x, 0.0, cutawayPlayer.w);
          if (vCutawayOffset.z > up.y * height - 0.25) {
            vec2 fromBody = vCutawayOffset.xy - vec2(0.0, up.x * height);
            float edge = length(fromBody);
            if (edge < 0.70 && smoothstep(0.50, 0.70, edge) < cutawayDither(gl_FragCoord.xy)) discard;
          }
        }`);
  };
  return material;
}

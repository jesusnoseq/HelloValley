import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { BufferAttribute, BufferGeometry, Color, NormalBlending, type OrthographicCamera, Points, ShaderMaterial, Vector2, Vector3 } from "three";
import { dioramaStore } from "../state/dioramaStore";
import { toastStore } from "../state/toastStore";
import { worldStore } from "../state/worldStore";
import { lightingAt } from "./dayNight";
import { PETAL_COUNT, petalSeeds } from "./sakuraFubukiLook";
import { weatherRuntime, worldUniforms } from "./worldFx";

/** Height of the petal volume above the ground, metres: petals swirl lower than rain falls. */
export const PETAL_HEIGHT = 9;
/** Size of a petal on screen, metres (diorama scale, bigger than life so it reads). */
export const PETAL_SIZE = 0.17;
/** Petal drift along the wind, metres per second per unit of sway wind (≈ 2 m/s calm, 5.5 in the gust). */
const DRIFT_PER_WIND = 60;
/** The accumulated drift resets while no petal shows, before float precision suffers. */
const DRIFT_RESET = 1e4;
/** Strength above which the storm is announced (with hysteresis: re-armed once it is gone). */
export const FUBUKI_ANNOUNCE_AT = 0.15;

const PETAL_VERTEX = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uHvTime;
  uniform vec2 uDrift;
  uniform vec3 uCenter;
  uniform vec3 uBox;
  uniform float uIntensity;
  uniform float uPxPerMetre;
  uniform float uSize;
  varying float vAngle;
  varying float vFlip;
  varying float vTint;
  varying float vAlpha;
  void main() {
    float t = uHvTime;
    float ph = aSeed.w * 6.2831853 + aSeed.z * 12.0;
    vec3 b = aSeed.xyz * uBox;
    // Slow, uneven fall with a little bob, and a swirl on top of the wind drift.
    float y = mod(b.y - t * (0.45 + 0.5 * aSeed.w), uBox.y) + 0.35 * sin(t * 2.1 + ph);
    vec2 swirl = vec2(sin(t * 1.3 + ph), cos(t * 0.9 + ph * 1.7)) * (0.5 + 0.9 * aSeed.y);
    vec2 xz = b.xz + uDrift * (0.7 + 0.6 * aSeed.x) + swirl;
    // Wrap in world space around the view centre, so petals stay put while the camera moves.
    vec2 origin = uCenter.xz - uBox.xz * 0.5;
    xz = origin + mod(xz - origin, uBox.xz);
    // The storm thickens by switching petals on one by one.
    float on = step(fract(aSeed.x * 7.31 + aSeed.z * 3.17), uIntensity);
    vAlpha = on * smoothstep(0.0, 0.6, y) * (1.0 - smoothstep(uBox.y - 1.5, uBox.y, y));
    vAngle = t * (1.2 + 2.2 * aSeed.x) + ph;
    vFlip = cos(t * (1.8 + 3.0 * aSeed.z) + ph);
    vTint = aSeed.y;
    gl_PointSize = on * uSize * uPxPerMetre * (0.7 + 0.6 * aSeed.w);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(xz.x, uCenter.y + y, xz.y, 1.0);
  }
`;

const PETAL_FRAGMENT = /* glsl */ `
  uniform vec3 uPale;
  uniform vec3 uDeep;
  uniform float uLight;
  varying float vAngle;
  varying float vFlip;
  varying float vTint;
  varying float vAlpha;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float c = cos(vAngle);
    float s = sin(vAngle);
    q = mat2(c, -s, s, c) * q;
    // Tumbling: the petal narrows as it turns edge-on.
    float flip = max(abs(vFlip), 0.2);
    q.x /= flip;
    // An oval petal with the cherry blossom's notch at its tip.
    float body = 1.0 - smoothstep(0.82, 1.0, length(vec2(q.x / 0.2, q.y / 0.34)));
    float notch = smoothstep(0.05, 0.09, length(q - vec2(0.0, 0.35)));
    float a = body * notch * vAlpha;
    if (a < 0.02) discard;
    vec3 col = mix(uPale, uDeep, vTint) * mix(0.78, 1.0, flip) * uLight;
    gl_FragColor = vec4(col, a * 0.95);
  }
`;

/**
 * The sakura fubuki's petals (shared/world/sakuraFubuki.ts): point sprites tumbling through a box
 * around the point the camera looks at, carried by the wind (uHvWind) and swirling, all animated
 * in the shaders (one draw call, no per-frame buffer updates). The petal shape is drawn in the
 * fragment shader. Hidden whenever the storm is not blowing. Announces each storm with a toast.
 */
export function SakuraPetals() {
  const ref = useRef<Points<BufferGeometry, ShaderMaterial>>(null);
  const forward = useRef(new Vector3());
  const armed = useRef(true);
  const resources = useMemo(() => {
    const geometry = new BufferGeometry();
    const seeds = petalSeeds(PETAL_COUNT);
    geometry.setAttribute("aSeed", new BufferAttribute(seeds, 4));
    // Positions are computed in the shader; three still needs a position attribute to draw.
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(PETAL_COUNT * 3), 3));
    const material = new ShaderMaterial({
      name: "sakura-petals",
      vertexShader: PETAL_VERTEX,
      fragmentShader: PETAL_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
      uniforms: {
        uHvTime: worldUniforms.uHvTime,
        uDrift: { value: new Vector2() },
        uCenter: { value: new Vector3() },
        uBox: { value: new Vector3(40, PETAL_HEIGHT, 40) },
        uIntensity: { value: 0 },
        uPxPerMetre: { value: 50 },
        uSize: { value: PETAL_SIZE },
        uPale: { value: new Color("#ffe1ea") },
        uDeep: { value: new Color("#f4a6bf") },
        uLight: { value: 1 },
      },
    });
    return { geometry, material };
  }, []);

  useEffect(
    () => () => {
      resources.geometry.dispose();
      resources.material.dispose();
    },
    [resources],
  );

  useFrame(({ camera, size, viewport }, dt) => {
    const points = ref.current;
    if (!points) return;
    const fubuki = weatherRuntime.fubuki;
    if (fubuki >= FUBUKI_ANNOUNCE_AT && armed.current) {
      armed.current = false;
      toastStore.push({ kind: "fubuki" });
    } else if (fubuki <= 0) armed.current = true;

    const u = points.material.uniforms;
    const drift = u.uDrift!.value as Vector2;
    points.visible = fubuki > 0.01 && worldStore.getState().space === "town";
    if (!points.visible) {
      if (Math.abs(drift.x) + Math.abs(drift.y) > DRIFT_RESET) drift.set(0, 0);
      return;
    }
    const wind = worldUniforms.uHvWind.value;
    const step = Math.min(dt, 0.1) * DRIFT_PER_WIND;
    drift.x += wind.x * step;
    drift.y += wind.y * step;
    u.uIntensity!.value = fubuki;
    u.uLight!.value = 1 - 0.6 * lightingAt(dioramaStore.getState().worldTime).nightGlow;

    // The ground point under the middle of the screen, as for the rain.
    camera.getWorldDirection(forward.current);
    const t = forward.current.y < -1e-3 ? -camera.position.y / forward.current.y : 0;
    (u.uCenter!.value as Vector3).copy(camera.position).addScaledVector(forward.current, t).setY(0);
    const ortho = camera as OrthographicCamera;
    const viewHeight = ortho.isOrthographicCamera ? (ortho.top - ortho.bottom) / ortho.zoom : 20;
    const box = Math.max(28, viewHeight * 1.8);
    (u.uBox!.value as Vector3).set(box, PETAL_HEIGHT, box);
    // gl_PointSize is in framebuffer pixels.
    u.uPxPerMetre!.value = (size.height * viewport.dpr) / Math.max(1, viewHeight);
  });

  return <points ref={ref} name="sakura-petals" geometry={resources.geometry} material={resources.material} frustumCulled={false} renderOrder={11} visible={false} />;
}

import type { CSSProperties } from "react";
import { COLLECTIBLE_IDS, isLostItemId } from "@hellovalley/shared";
import { ForageSpawns } from "../scene/ForageSpawns";
import { DioramaView } from "../scene/DioramaView";
import { dioramaStore } from "../state/dioramaStore";
import { type ClientSpawn, forageStore } from "../state/forageStore";

const panel: CSSProperties = {
  position: "fixed",
  left: 8,
  bottom: 8,
  padding: "8px 12px",
  borderRadius: 8,
  background: "rgba(255, 250, 240, 0.9)",
  color: "#3d3a44",
  font: "13px/1.4 system-ui, sans-serif",
};

const PER_ROW = 5;
/** Metres between gallery slots. */
const PITCH = 0.6;

/** Every collectible as a spawn on a 5-wide grid centred on the origin. */
function gallerySpawns(): Record<string, ClientSpawn> {
  const rows = Math.ceil(COLLECTIBLE_IDS.length / PER_ROW);
  const out: Record<string, ClientSpawn> = {};
  COLLECTIBLE_IDS.forEach((itemId, i) => {
    const x = ((i % PER_ROW) - (PER_ROW - 1) / 2) * PITCH;
    const z = (Math.floor(i / PER_ROW) - (rows - 1) / 2) * PITCH;
    const spawnId = `gallery-${itemId}`;
    out[spawnId] = { spawnId, itemId, kind: isLostItemId(itemId) ? "lost" : "forage", x, z, pos: [x, z] };
  });
  return out;
}

const query = new URLSearchParams(window.location.search);
dioramaStore.setState({ zoomLevel: 0 });
if (query.has("t")) dioramaStore.getState().setWorldTime(Number(query.get("t")) || 0.5);
if (query.get("speed") === "0") dioramaStore.getState().setTimeScale(0);
forageStore.setState({ spawns: gallerySpawns(), nearby: query.get("near") });

/**
 * Dev-only gallery (`/dev/forage`, build plan M28): every forage find and lost item drawn by the
 * real ForageSpawns component, 14 forage models then the 6 lost items (floating). Query
 * parameters: `?t=0.5&speed=0&near=gallery-old_coin`.
 */
export function ForageGallery() {
  return (
    <DioramaView
      shadowExtent={6}
      world={
        <>
          <mesh position={[0, -0.05, 0]} receiveShadow>
            <boxGeometry args={[6, 0.1, 6]} />
            <meshStandardMaterial color="#a9cf86" roughness={0.95} />
          </mesh>
          <ForageSpawns visible />
        </>
      }
    >
      <div style={panel}>
        <strong>Forage and lost items (M28)</strong>
        <div>{COLLECTIBLE_IDS.join(" · ")}</div>
      </div>
    </DioramaView>
  );
}

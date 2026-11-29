import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import { COLLECTIBLE_IDS, LOST_ITEM_IDS } from "@hellovalley/shared";
import { buildForageModel, buildForageModels, FORAGE_MODEL_MAX_TRIANGLES } from "./forageModels";

const triangles = (id: (typeof COLLECTIBLE_IDS)[number]) => {
  const g = buildForageModel(id).geometry;
  return (g.index ? g.index.count : g.getAttribute("position").count) / 3;
};

describe("forage models", () => {
  const models = buildForageModels();

  it("has one model for every collectible", () => {
    expect([...models.keys()].sort()).toEqual([...COLLECTIBLE_IDS].sort());
  });

  it.each(COLLECTIBLE_IDS)("%s is one vertex-coloured mesh resting on the ground", (id) => {
    const { geometry } = models.get(id)!;
    for (const attr of ["position", "normal", "color"]) expect(geometry.getAttribute(attr), attr).toBeDefined();
    expect(geometry.index).not.toBeNull();
    const box = geometry.boundingBox!;
    expect(box.min.y).toBeCloseTo(0, 5);
    const size = box.getSize(new Vector3());
    // Readable from the isometric camera, but still a small thing on the ground.
    expect(Math.max(size.x, size.z)).toBeGreaterThan(0.08);
    expect(Math.max(size.x, size.y, size.z)).toBeLessThan(0.45);
    // Centred on the spawn point (the pick-up radius is 1.2 m).
    expect(Math.hypot((box.min.x + box.max.x) / 2, (box.min.z + box.max.z) / 2)).toBeLessThan(0.1);
    for (const v of geometry.getAttribute("position").array) expect(Number.isFinite(v)).toBe(true);
  });

  it.each(COLLECTIBLE_IDS)("%s stays low-poly", (id) => {
    expect(triangles(id)).toBeLessThanOrEqual(FORAGE_MODEL_MAX_TRIANGLES);
  });

  it("gives every collectible its own shape (no shared placeholder)", () => {
    const signatures = new Set(
      COLLECTIBLE_IDS.map((id) => {
        const g = models.get(id)!.geometry;
        const s = g.boundingBox!.getSize(new Vector3());
        return `${g.getAttribute("position").count}:${s.x.toFixed(3)}:${s.y.toFixed(3)}:${s.z.toFixed(3)}`;
      }),
    );
    expect(signatures.size).toBe(COLLECTIBLE_IDS.length);
  });

  it("makes metal, glass and crystal shiny", () => {
    const shiny = COLLECTIBLE_IDS.filter((id) => models.get(id)!.finish === "shiny").sort();
    expect(shiny).toEqual(["crystal_pebble", "lost_glasses", "lost_keys", "lost_pocket_watch", "old_coin"]);
    expect(LOST_ITEM_IDS.every((id) => models.has(id))).toBe(true);
  });
});

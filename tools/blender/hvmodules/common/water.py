"""River pieces, the stone bridge, the wooden fishing dock and the fountain.

River banks follow the marching-squares convention in ``base`` with water as the feature:
``bank.straight`` (water on the front half), ``bank.outer`` (water only in a quarter disc
around the front-left corner), ``bank.inner`` (land only in a quarter disc around the
back-right corner), the 2 x 2 bends ``bank.curve_outer`` (water inside a 1.5 m arc around the
front-left corner) and ``bank.curve_inner`` (land inside a 1.5 m arc around the back-right
corner), and ``bank.water`` (open river). The land is a height field that slopes from the
grass top (``GROUND_Z``) down to the bed (``BED_Z``); the water surface (``WATER_Z``) is a
separate mesh with the ``water`` material and ``hv_part: water`` (river shader: client scene/riverMaterial.ts).
"""

from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Tuple

from hvkit.grid import Footprint
from hvkit.module import Socket, register
from hvkit.variants import VariantRng

from .base import BED_Z, GROUND_Z, SINK_M, WATER_Z, CommonModule, pick, scatter, smoothstep

GRID_PER_M = 8
"""Height-field resolution of the bank pieces (lines per metre); every piece uses the same
one so neighbouring pieces share their seam vertices."""
LAND_BAND = 0.25
"""Distance from the shoreline (inland) where the bank starts to fall."""
BED_BAND = 0.3
"""Distance from the shoreline (out into the water) where the bed is reached."""

BANK_KINDS: Dict[str, Tuple[int, Callable[[float, float], float]]] = {
    # kind: (cells per side, signed distance to the shoreline, positive on land)
    "straight": (1, lambda x, y: y - 0.5),
    "outer": (1, lambda x, y: math.hypot(x, y) - 0.5),
    "inner": (1, lambda x, y: 0.5 - math.hypot(1.0 - x, 1.0 - y)),
    "curve_outer": (2, lambda x, y: math.hypot(x, y) - 1.5),
    "curve_inner": (2, lambda x, y: 1.5 - math.hypot(2.0 - x, 2.0 - y)),
    "water": (1, lambda x, y: -1.0),
}


def bank_height(d: float) -> float:
    """Ground height at signed shoreline distance ``d``: flat grass inland, a soft S-curve down
    to the bed in the water."""
    t = (d + BED_BAND) / (LAND_BAND + BED_BAND)
    return BED_Z + (GROUND_Z - BED_Z) * smoothstep(t)


def bank_lines(cells: int) -> List[float]:
    n = GRID_PER_M * cells
    return [round(cells * i / n, 6) for i in range(n + 1)]


def bank_band(z: float) -> str:
    """Palette band of a bank vertex by height: grass on top, earth on the slope, bed below."""
    if z >= GROUND_Z - 0.02:
        return "grass"
    if z > WATER_Z + 0.04:
        return "earth"
    return "bed"


class Bank(CommonModule):
    kind = "straight"
    sink_m = SINK_M

    def variant_params(self, style, variant: int, rng: VariantRng) -> Dict[str, Any]:
        return {
            "grass": pick(rng, (0, 1, 2), variant) % len(style.palette["grass"]),
            "deco": pick(rng, ("pebbles", "reeds", "rocks"), variant),
            "seed": rng.randint(0, 9999),
        }

    def distance(self, x: float, y: float) -> float:
        return BANK_KINDS[self.kind][1](x, y)

    def height(self, x: float, y: float) -> float:
        return bank_height(self.distance(x, y))

    def build(self, ctx, variant: int, params: Dict[str, Any], rng: VariantRng) -> List[Any]:
        from hvkit import solids

        cells = BANK_KINDS[self.kind][0]
        xs = bank_lines(cells)
        verts, faces, _ = solids.heightfield(xs, xs, self.height)
        colours = {
            "grass": ctx.style.linear("grass", params["grass"]),
            "earth": ctx.style.linear("earth", 0),
            "bed": ctx.style.linear("bed", 0),
        }
        land = ctx.builder(self, variant, rng, "land")
        paint = ctx.paint("grass", params["grass"], tile="grass")
        land.solid((verts, faces), paint, bevel=0.0, noise=0.0, smooth=True, colors=[colours[bank_band(v[2])] for v in verts])
        deco = VariantRng(params["seed"])
        self._decorate(ctx, land, params["deco"], deco, cells)
        objects = [land.to_object(ctx.collection, part="land")]

        heights = {(i, j): self.height(xs[i], xs[j]) for i in range(len(xs)) for j in range(len(xs))}

        def wet(i: int, j: int) -> bool:
            return min(heights[(i + a, j + c)] for a in (0, 1) for c in (0, 1)) < WATER_Z + 0.01

        wverts, wfaces, _ = solids.heightfield(xs, xs, lambda x, y: WATER_Z, keep=wet)
        if wfaces:
            water = ctx.builder(self, variant, rng, "water")
            water.solid((wverts, wfaces), ctx.paint("water", 0, tile="plain", material="water"), bevel=0.0, noise=0.0)
            objects.append(water.to_object(ctx.collection, part="water"))
        return objects

    def _decorate(self, ctx, b, deco: str, rng: VariantRng, cells: int) -> None:
        size = float(cells)
        hi = (size - 0.08, size - 0.08)
        if self.kind == "water":
            self._decorate_open(ctx, b, deco, rng)
            return
        if deco == "reeds":
            reed = ctx.paint("foliage", 3, tile="leaves")
            spots = scatter(rng, 5 * cells, lambda x, y: -0.12 < self.distance(x, y) < 0.06, (0.08, 0.08), hi, 0.12)
            for x, y in spots:
                z = self.height(x, y) - 0.03
                for dx, dy, h in ((0.0, 0.0, 0.42), (0.03, 0.02, 0.32), (-0.025, 0.025, 0.36)):
                    b.cylinder((x + dx, y + dy, z), 0.012, h + rng.uniform(-0.05, 0.05), reed, sides=3, radius_top=0.0, bevel=0.0, noise=0.0)
                b.cylinder((x, y, z + 0.3), 0.02, 0.09, ctx.paint("bark", 0, tile="bark"), sides=5, bevel=0.0, noise=0.0)
        elif deco == "rocks":
            stone = ctx.paint("stone", 1, tile="stone")
            spots = scatter(rng, 3 * cells, lambda x, y: -0.2 < self.distance(x, y) < 0.15, (0.12, 0.12), (size - 0.12, size - 0.12), 0.25)
            for x, y in spots:
                r = rng.uniform(0.07, 0.12)
                b.blob((x, y, self.height(x, y)), r, stone, scale=(1.2, 1.0, 0.7), wobble=0.15, smooth=False, flatten_below=BED_Z)
        else:
            pebble = ctx.paint("stone", 2, tile="stone")
            spots = scatter(rng, 6 * cells, lambda x, y: -0.25 < self.distance(x, y) < 0.0, (0.06, 0.06), (size - 0.06, size - 0.06), 0.1)
            for x, y in spots:
                b.blob((x, y, self.height(x, y)), rng.uniform(0.025, 0.045), pebble, scale=(1.3, 1.0, 0.5), wobble=0.12, smooth=False, flatten_below=BED_Z)


    def _decorate_open(self, ctx, b, deco: str, rng: VariantRng) -> None:
        """Open water: bed stones, lily pads or a boulder breaking the surface."""
        anywhere = lambda x, y: True  # noqa: E731
        if deco == "reeds":
            pad = ctx.paint("foliage", 1, tile="leaves")
            for x, y in scatter(rng, 4, anywhere, (0.15, 0.15), (0.85, 0.85), 0.22):
                b.cylinder((x, y, WATER_Z + 0.005), rng.uniform(0.07, 0.11), 0.015, pad, sides=8, bevel=0.0, noise=0.0)
                if rng.chance(0.5):
                    b.blob((x + 0.03, y, WATER_Z + 0.04), 0.025, ctx.paint("blossom", 0, tile="plain"), wobble=0.0)
        elif deco == "rocks":
            stone = ctx.paint("stone", 1, tile="stone")
            for x, y in scatter(rng, 2, anywhere, (0.3, 0.3), (0.7, 0.7), 0.25):
                b.blob((x, y, BED_Z + 0.1), rng.uniform(0.16, 0.2), stone, scale=(1.2, 1.0, 1.9), wobble=0.15, smooth=False, flatten_below=BED_Z)
        else:
            pebble = ctx.paint("stone", 2, tile="stone")
            for x, y in scatter(rng, 6, anywhere, (0.1, 0.1), (0.9, 0.9), 0.15):
                b.blob((x, y, BED_Z), rng.uniform(0.04, 0.07), pebble, scale=(1.3, 1.0, 0.6), wobble=0.12, smooth=False, flatten_below=BED_Z)


def _make_bank(kind: str) -> type:
    cells = BANK_KINDS[kind][0]
    attrs = {
        "id": f"bank.{kind}",
        "kind": kind,
        "footprint": Footprint(w=cells, d=cells, h=1.0),
        "tags": ("water", "river", "bank", kind),
        "sockets": (),
        "__module__": __name__,
        "__doc__": f"River bank piece: {kind}.",
    }
    return register(type("Bank" + kind.title().replace("_", ""), (Bank,), attrs))


BANK_CLASSES = [_make_bank(k) for k in BANK_KINDS]
BANK_IDS = tuple(c.id for c in BANK_CLASSES)


# --- stone bridge ----------------------------------------------------------------------------

BRIDGE_W = 2
BRIDGE_D = 4
ARCH_Y = (0.95, 3.05)
"""The arch opening spans the river between the abutments."""
ARCH_SPRING_Z = -0.2
ARCH_RISE = 0.6
DECK_CROWN = 0.55
"""How far the deck rises above the ground at mid-span."""


def deck_z(y: float) -> float:
    """Top of the bridge deck along the span: ground level at both ends, a gentle hump."""
    t = (y - BRIDGE_D / 2) / (BRIDGE_D / 2)
    return GROUND_Z + DECK_CROWN * (1.0 - t * t)


def arch_z(y: float) -> float:
    """Underside of the arch (half ellipse) inside ``ARCH_Y``."""
    half = (ARCH_Y[1] - ARCH_Y[0]) / 2
    t = (y - (ARCH_Y[0] + half)) / half
    return ARCH_SPRING_Z + ARCH_RISE * math.sqrt(max(0.0, 1.0 - t * t))


def bridge_profile(segments: int = 10) -> List[Tuple[float, float]]:
    """Side elevation (y, z) of the bridge body: deck on top, arch below, footings in the bed."""
    top = [(BRIDGE_D * i / segments, deck_z(BRIDGE_D * i / segments)) for i in range(segments + 1)]
    a0, a1 = ARCH_Y
    arch = [(a0 + (a1 - a0) * i / segments, arch_z(a0 + (a1 - a0) * i / segments)) for i in range(segments + 1)]
    bottom = [(0.0, 0.0), (0.55, 0.0), (0.75, BED_Z), (a0, BED_Z), (a0, ARCH_SPRING_Z)] + arch[1:-1]
    bottom += [(a1, ARCH_SPRING_Z), (a1, BED_Z), (BRIDGE_D - 0.75, BED_Z), (BRIDGE_D - 0.55, 0.0), (BRIDGE_D, 0.0)]
    return bottom + list(reversed(top))


@register
class BridgeStone(CommonModule):
    """A humped stone bridge, 2 cells wide, spanning 4 cells front to back (y). The river runs
    along x under the arch (``ARCH_Y``); the deck meets the ground at both ends."""

    id = "bridge.stone"
    footprint = Footprint(w=BRIDGE_W, d=BRIDGE_D, h=1.2)
    sink_m = SINK_M
    tags = ("water", "bridge", "walkable")
    sockets = (
        Socket("front", "edge", (1.0, 0.0, GROUND_Z), (0.0, -1.0, 0.0)),
        Socket("back", "edge", (1.0, float(BRIDGE_D), GROUND_Z), (0.0, 1.0, 0.0)),
        Socket("crown", "prop", (1.0, BRIDGE_D / 2, GROUND_Z + DECK_CROWN), (0.0, 0.0, 1.0)),
    )

    def variant_params(self, style, variant, rng):
        return {
            "stone": pick(rng, (0, 1, 2), variant),
            "parapet": pick(rng, ("wall", "posts", "wall"), variant),
            "moss": variant == 2,
            "deck": pick(rng, ("cobble", "cobble", "path"), variant),
        }

    def build(self, ctx, variant, params, rng):
        from hvkit import solids

        b = ctx.builder(self, variant, rng)
        stone = ctx.paint("stone", params["stone"], tile="stone")
        trim = ctx.paint("stone", (params["stone"] + 1) % 3, tile="stone")
        prof = bridge_profile()
        b.solid(solids.prism(prof, "x", 0.12, BRIDGE_W - 0.12, slices=2), stone, bevel=0.0)
        # Voussoir rings, a little proud of each face.
        a0, a1 = ARCH_Y
        n = 9
        for xa, xb in ((0.08, 0.12), (BRIDGE_W - 0.12, BRIDGE_W - 0.08)):
            for i in range(n):
                ya = a0 + (a1 - a0) * i / n
                yb = a0 + (a1 - a0) * (i + 1) / n
                ring = [(ya, arch_z(ya)), (yb, arch_z(yb)), (yb, arch_z(yb) + 0.16), (ya, arch_z(ya) + 0.16)]
                b.solid(solids.prism(ring, "x", xa, xb), trim if i % 2 else stone, bevel=0.0)
        # Deck surface between the parapets.
        group, tile = ("cobble", "cobble") if params["deck"] == "cobble" else ("path", "dirt")
        deck = ctx.paint(group, 0, tile=tile)
        steps = 10
        band = [(BRIDGE_D * i / steps, deck_z(BRIDGE_D * i / steps)) for i in range(steps + 1)]
        surface = band + [(y, z + 0.03) for y, z in reversed(band)]
        b.solid(solids.prism(surface, "x", 0.22, BRIDGE_W - 0.22, slices=1), deck, bevel=0.0, noise=0.0)
        # Parapets along both sides.
        for xa, xb in ((0.0, 0.22), (BRIDGE_W - 0.22, BRIDGE_W)):
            if params["parapet"] == "wall":
                lo = [(y, z - 0.25) for y, z in band]
                hi = [(y, z + 0.42) for y, z in reversed(band)]
                b.solid(solids.prism(lo + hi, "x", xa, xb), stone, bevel=0.02, segments=1)
                cap = [(y, z + 0.42) for y, z in band] + [(y, z + 0.48) for y, z in reversed(band)]
                b.solid(solids.prism(cap, "x", xa - 0.02 if xa > 0 else xa, xb + 0.02 if xb < BRIDGE_W else xb), trim, bevel=0.0)
            else:
                lo = [(y, z - 0.25) for y, z in band]
                hi = [(y, z + 0.1) for y, z in reversed(band)]
                b.solid(solids.prism(lo + hi, "x", xa, xb), stone, bevel=0.02, segments=1)
                for i in range(0, steps + 1, 2):
                    y = min(max(BRIDGE_D * i / steps, 0.08), BRIDGE_D - 0.08)
                    z = deck_z(y)
                    b.box((xa + 0.03, y - 0.07, z + 0.1), (xb - 0.03, y + 0.07, z + 0.5), trim, bevel=0.02, segments=1)
                rail = [(y, z + 0.42) for y, z in band] + [(y, z + 0.5) for y, z in reversed(band)]
                b.solid(solids.prism(rail, "x", xa + 0.02, xb - 0.02), trim, bevel=0.0)
        if params["moss"]:
            moss = ctx.paint("foliage", 3, tile="leaves")
            for y in (a0 + 0.1, a1 - 0.1):
                for x in (0.1, BRIDGE_W - 0.1):
                    b.blob((x, y, ARCH_SPRING_Z + 0.1), 0.1, moss, scale=(0.6, 1.4, 0.8), wobble=0.15)
        return [b.to_object(ctx.collection)]


# --- fishing dock ------------------------------------------------------------------------------

DOCK_W = 2
DOCK_D = 3
DECK_Z = 0.2


@register
class DockFishing(CommonModule):
    """A wooden fishing dock, 2 x 3 cells. The back (y = 3) rests on the bank; the deck runs out
    over the water to the front, where ``fish`` is the casting spot (the Elder's place)."""

    id = "dock.fishing"
    footprint = Footprint(w=DOCK_W, d=DOCK_D, h=1.3)
    sink_m = SINK_M
    max_overhang_m = 0.05
    tags = ("water", "dock", "walkable", "fishing")
    sockets = (
        Socket("land", "edge", (1.0, float(DOCK_D), GROUND_Z), (0.0, 1.0, 0.0)),
        Socket("fish", "prop", (1.0, 0.25, DECK_Z), (0.0, -1.0, 0.0)),
        Socket("seat", "prop", (0.35, 0.3, DECK_Z), (0.0, -1.0, 0.0)),
    )

    def variant_params(self, style, variant, rng):
        return {
            "wood": pick(rng, (0, 1, 2), variant),
            "extra": pick(rng, ("bollards", "lantern", "crates"), variant),
            "planks": rng.randint(10, 12),
        }

    def build(self, ctx, variant, params, rng):
        b = ctx.builder(self, variant, rng)
        wood = ctx.paint("wood", params["wood"], tile="wood")
        dark = ctx.paint("darkwood", 0, tile="wood")
        n = params["planks"]
        step = DOCK_D / n
        for i in range(n):
            ya, yb = i * step + 0.01, (i + 1) * step - 0.01
            dx = rng.jitter(0.03)
            b.box((0.05 + dx, ya, DECK_Z - 0.05), (DOCK_W - 0.05 + dx, yb, DECK_Z), wood, bevel=0.012, segments=1, noise=0.008)
        for x in (0.15, DOCK_W - 0.15):
            b.box((x - 0.06, 0.0, DECK_Z - 0.14), (x + 0.06, DOCK_D, DECK_Z - 0.05), dark, bevel=0.01, segments=1, seams=("y",))
            for y in (0.12, DOCK_D / 2, DOCK_D - 0.3):
                top = DECK_Z + (0.18 if params["extra"] == "bollards" and y < 1 else -0.02)
                b.cylinder((x, y, BED_Z), 0.08, top - BED_Z, dark, sides=8, bevel=0.0)
        if params["extra"] == "bollards":
            rope = ctx.paint("fabric", 3, tile="plain")
            for x in (0.15, DOCK_W - 0.15):
                b.cylinder((x, 0.12, DECK_Z + 0.08), 0.095, 0.04, rope, sides=8, bevel=0.0)
        elif params["extra"] == "lantern":
            b.box((DOCK_W - 0.2, 0.25, DECK_Z), (DOCK_W - 0.12, 0.33, DECK_Z + 1.0), dark, bevel=0.01, segments=1)
            b.box((DOCK_W - 0.4, 0.27, DECK_Z + 0.95), (DOCK_W - 0.12, 0.31, DECK_Z + 1.0), dark, bevel=0.0)
            glow = ctx.paint("light", 0, tile="plain", material="glow")
            iron = ctx.paint("iron", 0, tile="plain")
            b.box((DOCK_W - 0.37, 0.24, DECK_Z + 0.68), (DOCK_W - 0.23, 0.34, DECK_Z + 0.86), glow, bevel=0.0, noise=0.0)
            b.box((DOCK_W - 0.39, 0.22, DECK_Z + 0.86), (DOCK_W - 0.21, 0.36, DECK_Z + 0.9), iron, bevel=0.0)
        else:
            crate = ctx.paint("wood", (params["wood"] + 1) % 3, tile="wood")
            b.box((DOCK_W - 0.6, DOCK_D - 0.9, DECK_Z), (DOCK_W - 0.15, DOCK_D - 0.45, DECK_Z + 0.4), crate, bevel=0.02, segments=1)
            b.cylinder((0.45, DOCK_D - 0.7, DECK_Z), 0.2, 0.08, ctx.paint("fabric", 3, tile="plain"), sides=10, bevel=0.0)
        # A short ladder down to the water at the front.
        for x in (DOCK_W / 2 - 0.22, DOCK_W / 2 + 0.22):
            b.box((x - 0.025, 0.0, WATER_Z - 0.1), (x + 0.025, 0.05, DECK_Z + 0.1), dark, bevel=0.0)
        for z in (WATER_Z + 0.05, 0.0, DECK_Z - 0.08):
            b.box((DOCK_W / 2 - 0.22, 0.0, z), (DOCK_W / 2 + 0.22, 0.04, z + 0.03), dark, bevel=0.0)
        return [b.to_object(ctx.collection)]


# --- fountain ----------------------------------------------------------------------------------


@register
class Fountain(CommonModule):
    """The Frog Cavalier: a marble double portrait above a carved village well."""

    id = "fountain"
    footprint = Footprint(w=2, d=2, h=2.0)
    tags = ("prop", "water", "square")
    sockets = (
        Socket("center", "prop", (1.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
        Socket("rim_front", "prop", (1.0, 0.12, 0.45), (0.0, -1.0, 0.0)),
    )

    def variant_params(self, style, variant, rng):
        return {"stone": pick(rng, (0, 1, 2), variant), "jet_lift": (0.10, 0.14, 0.18)[variant % 3]}

    def build(self, ctx, variant, params, rng):
        from hvkit.blender.shapes import Paint
        from hvkit.solids import tube

        b = ctx.builder(self, variant, rng)
        w = ctx.builder(self, variant, rng, "water")
        stone = ctx.paint("stone", params["stone"], tile="stone")
        trim = ctx.paint("stone", (params["stone"] + 1) % 3, tile="stone")
        water = ctx.paint("water", 0, tile="plain", material="water")
        ivory = Paint((.95, .93, .87, 1), "plaster", jitter=.018)
        pearl = Paint((.78, .75, .84, 1), "plaster", jitter=.018)
        gold = Paint((.94, .75, .46, 1), "plain")
        ink = Paint((.16, .14, .18, 1), "plain")

        def oval(x, y, z, rx, ry, rz, paint=ivory, detail=1):
            b.blob((1+x, 1+y, z), 1, paint, scale=(rx, ry, rz), subdivisions=detail, wobble=0)

        def stroke(points, radii, paint, sides=5, mesh=b):
            mesh.solid(tube([(1+x, 1+y, z) for x, y, z in points], radii, sides), paint,
                       smooth=True, bevel=0, noise=0)

        # Revolved coping rolls over into the pool; the rim never caps the water.
        n = 20
        profile = [(.83, 0), (.92, .045), (.88, .10), (.91, .31), (.96, .35), (.95, .42), (.88, .45), (.81, .41), (.79, .22)]
        verts = [(1+r*math.cos(i*math.tau/n), 1+r*math.sin(i*math.tau/n), z) for r,z in profile for i in range(n)]
        for j in range(len(profile)-1):
            faces = [[i, (i+1)%n, n+(i+1)%n, n+i] for i in range(n)]
            b.solid((verts[j*n:(j+2)*n], faces), trim if j in (0,4,5,6) else stone, bevel=0, noise=0)
        w.cylinder((1,1,.26), .83, .075, water, sides=n, bevel=0, noise=0)
        b.cylinder((1,1,.30), .28, .22, stone, sides=12, radius_top=.33, bevel=0)
        b.cylinder((1,1,.52), .39, .08, trim, sides=16, radius_top=.38, bevel=0)

        # A repeating pointed lozenge cut in shallow relief on the outer frieze.
        for i in range(0,n,2):
            a = (i+.5)*math.tau/n
            c,s = math.cos(a), math.sin(a)
            motif = [(1+r*c-u*s,1+r*s+u*c,z) for r,u,z in [(.88,-.075,.21),(.89,0,.27),(.88,.075,.21),(.88,0,.15),(.91,0,.21)]]
            b.solid((motif, [[p,(p+1)%4,4] for p in range(4)]), trim, bevel=0, noise=0)

        # Hooves, hocks, barrel, arching neck and a single champagne horn.
        for x in (-.22,.19):
            for y in (-.105,.105):
                stroke([(x,y,.60),(x-.015,y,.76),(x+.025,y,.91),(x,y,1.04)], [.056,.044,.061,.084], ivory)
        oval(-.035,0,1.025,.365,.17,.205,detail=2)
        stroke([(.16,0,1.04),(.23,0,1.21),(.29,0,1.38)], [.17,.134,.10], ivory,8)
        oval(.34,0,1.39,.173,.129,.145,detail=2)
        oval(.466,-.01,1.345,.129,.106,.09,detail=2)
        for side in (-1,1):
            stroke([(.265,side*.075,1.47),(.25,side*.098,1.54),(.235,side*.115,1.605)], [.048,.032,.004], ivory)
            oval(.387,side*.115,1.414,.024,.012,.019,ink)
            oval(.546,side*.066,1.365,.013,.009,.011,pearl)
        stroke([(.38,0,1.50),(.414,0,1.64),(.456,0,1.76)], [.049,.026,.002], gold,7)
        stroke([(.29,.015,1.50),(.195,.02,1.43),(.142,.02,1.32),(.08,.022,1.22)], [.05,.081,.068,.017], pearl,7)
        stroke([(-.31,0,1.09),(-.414,0,1.05),(-.45,0,.91),(-.51,-.01,.85),(-.55,-.02,.87)], [.052,.078,.064,.037,.006], pearl,7)

        # The upright rider faces the square rather than the horse's direction.
        for side in (-1,1):
            x = -.11 + side*.083
            oval(x,-.015,1.22,.054,.088,.028)
            stroke([(x,.018,1.23),(x+side*.039,.033,1.31),(-.11+side*.063,.025,1.36)], [.033,.054,.042], ivory)
        oval(-.11,.018,1.365,.118,.09,.138,detail=2)
        oval(-.11,-.012,1.508,.173,.112,.095,detail=2)
        for side in (-1,1):
            x = -.11+side*.098
            oval(x,-.043,1.576,.048,.046,.053)
            oval(x,-.084,1.583,.024,.012,.025,ink)
            stroke([(x,.002,1.40),(x+side*.029,-.036,1.35),(x,-.072,1.32)], [.027,.023,.019], ivory)
        stroke([(-.19,-.10,1.50),(-.11,-.119,1.485),(-.03,-.10,1.50)], [.003,.006,.003], pearl)

        for i in range(4):
            a = (i+.5)*math.tau/4
            path = []
            for k in range(7):
                t = k/6
                r = .31+.40*t
                path.append((r*math.cos(a),r*math.sin(a),.50-.17*t*t+4*params['jet_lift']*t*(1-t)))
            stroke(path, [.018]*7, water,4,w)
        return [b.to_object(ctx.collection), w.to_object(ctx.collection, part="water")]


WATER_IDS = BANK_IDS + ("bridge.stone", "dock.fishing", "fountain")

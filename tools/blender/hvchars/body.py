"""Subdivision cage for the shared body. Clothing boundaries share the same vertices."""

from dataclasses import dataclass, field
from math import cos, radians, sin


@dataclass
class BodyCage:
    vertices: list = field(default_factory=list)
    bones: list = field(default_factory=list)
    faces: list = field(default_factory=list)
    slots: list = field(default_factory=list)

    def vertex(self, x, y, z, bone):
        self.vertices.append((x, y, z))
        self.bones.append(bone)
        return len(self.vertices) - 1

    def face(self, indices, slot):
        self.faces.append(indices)
        self.slots.append(slot)

    def bridge(self, a, b, slot, skip=()):
        for i in range(len(a)):
            j = (i + 1) % len(a)
            if i not in skip:
                self.face((a[i], a[j], b[j], b[i]), slot)


def body_cage():
    c = BodyCage()
    rings = []
    for z, width, depth, slot, bone in [
        (.305, .159, .103, 'trousers', 'hips'), (.365, .177, .124, 'trousers', 'hips'),
        (.392, .177, .126, 'trousers', 'hips'), (.395, .184, .131, 'shirt', 'hips'),
        (.415, .185, .133, 'shirt', 'hips'), (.492, .189, .145, 'shirt', 'spine'),
        (.554, .158, .130, 'shirt', 'spine'), (.648, .171, .106, 'shirt', 'spine'),
        (.676, .074, .068, 'shirt', 'spine'), (.684, .061, .058, 'fur', 'spine'),
        (.735, .058, .056, 'fur', 'spine'),
    ]:
        ring = [c.vertex(width*cos(radians(a)), depth*sin(radians(a)), z, bone) for a in range(0, 360, 45)]
        if rings:
            # Omit the side panels between underarm and shoulder for the sleeves.
            c.bridge(rings[-1], ring, slot, (7, 0, 3, 4) if len(rings) == 7 else ())
        rings.append(ring)
    c.face(rings[-1], 'fur')
    inseam = c.vertex(0, 0, .277, 'hips')

    for sign, side in [(1, 'l'), (-1, 'r')]:
        def index(i):
            return (i if sign == 1 else 4-i) % 8

        def limb(opening, angles, profile):
            previous = opening
            for x, y, z, width, depth, tilt, slot, bone in profile:
                ring = []
                for a in map(radians, angles):
                    dx = width*cos(a)
                    ring.append(c.vertex(sign*(x+dx), y+depth*sin(a), z+tilt*dx, f'{bone}_{side}'))
                c.bridge(previous, ring, slot)
                previous = ring
            c.face(previous, slot)

        leg = [rings[0][index(i)] for i in (-2,-1,0,1,2)] + [inseam]
        limb(leg, (-120,-60,0,60,120,180), [
            (.084,0,.256,.084,.100,0,'trousers','thigh'),
            (.085,0,.195,.078,.084,0,'trousers','thigh'),
            (.085,0,.146,.074,.079,0,'trousers','shin'),
            (.085,0,.081,.071,.073,0,'trousers','shin'),
            (.085,0,.071,.070,.072,0,'trousers','shin'),
            (.085,-.012,.064,.062,.075,0,'fur','foot'),
            (.085,-.033,.042,.072,.104,0,'fur','foot'),
            (.085,-.035,.006,.066,.092,0,'fur','foot'),
            (.085,-.035,0,.056,.079,0,'fur','foot'),
        ])
        arm = [rings[6][index(i)] for i in (-1,0,1)] + [rings[7][index(i)] for i in (1,0,-1)]
        limb(arm, (-120,180,120,60,0,-60), [
            (.181,0,.595,.060,.070,.55,'shirt','upper_arm'),
            (.214,0,.540,.060,.065,.40,'shirt','upper_arm'),
            (.218,0,.530,.060,.064,.38,'shirt','upper_arm'),
            (.221,0,.525,.049,.051,.35,'fur','upper_arm'),
            (.233,0,.488,.049,.050,.30,'fur','forearm'),
            (.254,0,.428,.041,.043,.25,'fur','forearm'),
            (.266,-.003,.400,.053,.050,.20,'fur','hand'),
            (.269,-.006,.366,.051,.049,.12,'fur','hand'),
            (.269,-.006,.346,.032,.032,.08,'fur','hand'),
        ])
    return c

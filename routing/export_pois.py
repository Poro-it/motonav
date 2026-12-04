#!/usr/bin/env python3
"""Lists the places a rider may want along a route: fuel, fireplaces,
lean-to shelters, viewpoints, cafes, speed cameras and well-known sights.

Output: JSON array of [lon, lat, kind, name, flag]
  kind: fuel | fire | laavu | hut | view | tower | waterfall | cafe | camera | sight
  flag: fuel = 1 when marked open 24/7; sight = number from the Wikidata id
        (kept for the fame ranking later); otherwise 0

Usage: export_pois.py in.osm.pbf out.json
Two passes over the file, so it needs little memory.
"""
import json
import sys

import osmium


PETROL = ('fuel:octane_95', 'fuel:octane_98', 'fuel:octane_100', 'fuel:e10', 'fuel:e5', 'fuel:octane_91', 'fuel:octane_92')
NOT_PETROL = ('cng', 'lng', 'lpg', 'biogas', 'biogaas', 'biokaasu', 'gaas', 'kaasu', 'adblue')


def sells_petrol(t):
    """False for gas-only, diesel-only and charging stations."""
    listed = [k for k, v in ((x.k, x.v) for x in t) if k.startswith('fuel:') and v == 'yes']
    if listed and not any(k in PETROL for k in listed):
        return False
    name = (t.get('name') or '').lower().split()
    return not any(word in NOT_PETROL for word in name)


def classify(t):
    """(kind, flag) for a tagged object, or None."""
    if t.get('amenity') == 'fuel':
        if t.get('access') in ('private', 'no') or not sells_petrol(t):
            return None
        return 'fuel', 1 if t.get('opening_hours') == '24/7' else 0
    if t.get('highway') == 'speed_camera':
        return 'camera', 0
    if t.get('amenity') == 'shelter' and t.get('shelter_type') == 'lean_to':
        return 'laavu', 0
    if t.get('tourism') == 'wilderness_hut':
        return 'hut', 0
    if t.get('leisure') == 'firepit' or t.get('fireplace') == 'yes' or t.get('amenity') == 'bbq':
        if t.get('access') in ('private', 'no'):
            return None
        return 'fire', 0
    if t.get('tourism') == 'viewpoint':
        return 'view', 0
    if t.get('waterway') == 'waterfall':
        return 'waterfall', 0
    if t.get('man_made') == 'lighthouse' or (t.get('man_made') == 'tower' and t.get('tower:type') == 'observation'):
        return 'tower', 0
    if t.get('tourism') in ('attraction', 'museum') or 'historic' in t:
        q = t.get('wikidata', '')
        if q[:1] == 'Q' and q[1:].isdigit():
            return 'sight', int(q[1:])
        if 'wikipedia' in t:
            return 'sight', 0
        return None  # thousands of small local sites; only the known ones are kept
    if t.get('amenity') == 'cafe':
        return 'cafe', 0
    return None


def label(t):
    return (t.get('name') or t.get('brand') or t.get('operator') or '')[:60]


class Pass1(osmium.SimpleHandler):
    """Point objects directly; for buildings and areas, remember one corner."""

    def __init__(self):
        super().__init__()
        self.points = []
        self.corner = {}  # node id -> (kind, name, flag)

    def node(self, n):
        if len(n.tags):
            c = classify(n.tags)
            if c:
                self.points.append([round(n.location.lon, 5), round(n.location.lat, 5), c[0], label(n.tags), c[1]])

    def way(self, w):
        if len(w.tags) and len(w.nodes):
            c = classify(w.tags)
            if c and c[0] != 'camera':
                self.corner[w.nodes[0].ref] = (c[0], label(w.tags), c[1])


class Pass2(osmium.SimpleHandler):
    def __init__(self, corner, points):
        super().__init__()
        self.corner = corner
        self.points = points

    def node(self, n):
        c = self.corner.get(n.id)
        if c:
            self.points.append([round(n.location.lon, 5), round(n.location.lat, 5), c[0], c[1], c[2]])


def main(src, dst):
    p1 = Pass1()
    p1.apply_file(src)
    Pass2(p1.corner, p1.points).apply_file(src)
    with open(dst, 'w', encoding='utf8') as f:
        json.dump(p1.points, f, ensure_ascii=False, separators=(',', ':'))
    counts = {}
    for p in p1.points:
        counts[p[2]] = counts.get(p[2], 0) + 1
    print(', '.join(f'{k} {v}' for k, v in sorted(counts.items(), key=lambda x: -x[1])), '->', dst)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

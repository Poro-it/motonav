#!/usr/bin/env python3
"""Lists the places a rider may want along a route: fuel, fireplaces,
lean-to shelters, viewpoints, places to eat, makers of wine, cider, beer and
spirits, speed cameras and sights.

Output: JSON array of [lon, lat, kind, name, flag, rank, town]
  kind: fuel | fire | laavu | hut | camera
        cafe (cafes, bakeries, ice cream) | food (restaurants, pubs)
        maker (winery, cidery, brewery, distillery, farm shop)
        view | tower | waterfall | castle (castles, manors, forts) | ruin |
        museum | mill | nature (cliffs, caves, big stones, springs) |
        monument | sight (any other)
  flag: fuel = 1 when marked open 24/7; a sight = the number from its
        Wikidata id, else 0
  rank: sights only. 1 local (named, no Wikipedia), 2 known (has a Wikipedia
        or Wikidata link), 3 famous (set later by rank_sights.py from the
        number of Wikipedia languages). Other kinds carry 0.
  town: 1 inside a big town. The app leaves those out, except fuel and
        cameras: the point is to find places out on the road, and a town's
        hundred cafes and monuments bury them.

Fast food is kept only outside the big towns, as food.

Usage: export_pois.py in.osm.pbf out.json
Two passes over the file, so it needs little memory.
"""
import json
import math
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
    # Makers first: a manor that is a winery is visited for the wine.
    if (t.get('craft') in MAKER_CRAFT or t.get('microbrewery') == 'yes' or t.get('tourism') == 'wine_cellar'
            or t.get('shop') == 'farm' or (t.get('landuse') == 'vineyard' and t.get('name'))):
        if t.get('access') in ('private', 'no') or not t.get('name'):
            return None
        return 'maker', 0
    s = sight(t)
    if s:
        return s
    amenity = t.get('amenity')
    if amenity in ('cafe', 'ice_cream') or t.get('shop') == 'bakery':
        return 'cafe', 0
    if amenity in ('restaurant', 'pub', 'biergarten'):
        return 'food', 0
    if amenity == 'fast_food':
        return 'fastfood', 0  # becomes food outside the big towns, is dropped inside them
    return None


MAKER_CRAFT = ('winery', 'brewery', 'distillery', 'cider')
SIGHT_KIND = {
    'castle': 'castle', 'manor': 'castle', 'fort': 'castle', 'palace': 'castle',
    'ruins': 'ruin', 'archaeological_site': 'ruin', 'citywalls': 'ruin',
    'monument': 'monument', 'memorial': 'monument',
}
NATURE = ('cliff', 'cave_entrance', 'stone', 'rock', 'spring', 'peak')
# Kinds worth a stop even when no Wikipedia knows them.
LOCAL_OK = {'castle', 'mill', 'nature'}


def sight(t):
    """(kind, wikidata number, rank) for a sight, or None."""
    historic = t.get('historic')
    tourism = t.get('tourism')
    kind = None
    if historic in SIGHT_KIND:
        kind = SIGHT_KIND[historic]
    elif t.get('man_made') in ('windmill', 'watermill'):
        kind = 'mill'
    elif tourism == 'museum':
        kind = 'museum'
    elif t.get('natural') in NATURE:
        kind = 'nature'
    elif tourism == 'attraction' or historic:
        kind = 'sight'
    if not kind:
        return None
    q = t.get('wikidata', '')
    number = int(q[1:]) if q[:1] == 'Q' and q[1:].isdigit() else 0
    known = bool(number) or 'wikipedia' in t
    if not known and (kind not in LOCAL_OK or not t.get('name')):
        return None  # thousands of small local sites; only the known ones are kept
    if t.get('access') in ('private', 'no') and not known:
        return None
    # a spring or a stone is a sight only when somebody wrote about it
    if kind == 'nature' and not known and t.get('natural') != 'cliff':
        return None
    return kind, number, 2 if known else 1


BIG_TOWN = 8000  # people; from here a town's cafes are town life, not a stop on the road


def town_radius(t):
    """How far a big town reaches from its centre, in km; 0 for a small one."""
    try:
        people = int(float((t.get('population') or '').replace(' ', '').replace(',', '')))
    except ValueError:
        people = 50000 if t.get('place') == 'city' else 0
    return max(1.5, 0.6 * math.sqrt(people / 1000)) if people >= BIG_TOWN else 0


def label(t):
    return (t.get('name') or t.get('brand') or t.get('operator') or '')[:60]


class Pass1(osmium.SimpleHandler):
    """Point objects directly; for buildings and areas, remember one corner."""

    def __init__(self):
        super().__init__()
        self.points = []
        self.corner = {}  # node id -> (kind, name, flag, rank)
        self.towns = []  # (lon, lat, radius km) of the big towns

    def node(self, n):
        if len(n.tags):
            if n.tags.get('place') in ('city', 'town'):
                r = town_radius(n.tags)
                if r:
                    self.towns.append((n.location.lon, n.location.lat, r))
            c = classify(n.tags)
            if c:
                self.points.append([round(n.location.lon, 5), round(n.location.lat, 5), c[0], label(n.tags), c[1], c[2] if len(c) > 2 else 0])

    def way(self, w):
        if len(w.tags) and len(w.nodes):
            c = classify(w.tags)
            if c and c[0] != 'camera':
                self.corner[w.nodes[0].ref] = (c[0], label(w.tags), c[1], c[2] if len(c) > 2 else 0)


class Pass2(osmium.SimpleHandler):
    def __init__(self, corner, points):
        super().__init__()
        self.corner = corner
        self.points = points

    def node(self, n):
        c = self.corner.get(n.id)
        if c:
            self.points.append([round(n.location.lon, 5), round(n.location.lat, 5), c[0], c[1], c[2], c[3]])


def main(src, dst):
    p1 = Pass1()
    p1.apply_file(src)
    Pass2(p1.corner, p1.points).apply_file(src)
    in_town = 0
    for p in p1.points:
        kx = 111.32 * math.cos(math.radians(p[1]))
        town = any(math.hypot((p[0] - lon) * kx, (p[1] - lat) * 110.57) <= r for lon, lat, r in p1.towns)
        p.append(1 if town else 0)
        in_town += town
    # Fast food: a stop out on the road, noise in a town.
    p1.points = [p for p in p1.points if not (p[2] == 'fastfood' and p[6])]
    for p in p1.points:
        if p[2] == 'fastfood':
            p[2] = 'food'
    print(f'{len(p1.towns)} big towns; {in_town} of {len(p1.points)} places are inside them')
    with open(dst, 'w', encoding='utf8') as f:
        json.dump(p1.points, f, ensure_ascii=False, separators=(',', ':'))
    counts = {}
    for p in p1.points:
        counts[p[2]] = counts.get(p[2], 0) + 1
    print(', '.join(f'{k} {v}' for k, v in sorted(counts.items(), key=lambda x: -x[1])), '->', dst)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

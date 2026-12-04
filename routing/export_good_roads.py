#!/usr/bin/env python3
"""Lists one point on every road piece ranked good (a four-digit or longer
number in Finland; each country's own rule is in tag_road_numbers.py).

Round trips use these as turning points, so a loop is pulled onto the roads
riders want instead of wherever a compass direction happens to land.

Output: JSON array of [lon, lat, gravel] with gravel 1 when the surface is
tagged unpaved, else 0.

Usage: export_good_roads.py in.osm.pbf out.json [country]
Two passes over the file, so it needs little memory.
"""
import json
import sys

import osmium

from tag_road_numbers import country_of, rank

UNPAVED = {'gravel', 'fine_gravel', 'compacted', 'unpaved', 'dirt', 'ground', 'grass', 'sand', 'earth', 'mud', 'pebblestone'}
SKIP_HIGHWAY = {'track', 'service', 'path', 'footway', 'cycleway', 'construction', 'proposed'}
NO_ACCESS = {'private', 'no'}


class Ways(osmium.SimpleHandler):
    """Pass 1: the middle node of each wanted road piece."""

    def __init__(self, country=''):
        super().__init__()
        self.country = country
        self.middle = {}  # node id -> gravel flag

    def way(self, w):
        hw = w.tags.get('highway')
        if not hw or hw in SKIP_HIGHWAY or len(w.nodes) < 3:
            return
        if rank(w.tags.get('ref'), hw, self.country) < 4:
            return
        if w.tags.get('access') in NO_ACCESS or w.tags.get('motor_vehicle') in NO_ACCESS:
            return
        gravel = 1 if w.tags.get('surface') in UNPAVED else 0
        self.middle[w.nodes[len(w.nodes) // 2].ref] = gravel


class Nodes(osmium.SimpleHandler):
    """Pass 2: where those nodes are."""

    def __init__(self, wanted):
        super().__init__()
        self.wanted = wanted
        self.points = []

    def node(self, n):
        gravel = self.wanted.get(n.id)
        if gravel is not None:
            self.points.append([round(n.location.lon, 5), round(n.location.lat, 5), gravel])


def main(src, dst, country=None):
    ways = Ways(country or country_of(src))
    ways.apply_file(src)
    nodes = Nodes(ways.middle)
    nodes.apply_file(src)
    with open(dst, 'w') as f:
        json.dump(nodes.points, f, separators=(',', ':'))
    gravel = sum(p[2] for p in nodes.points)
    print(f'{len(nodes.points)} points, {gravel} on gravel -> {dst}')


if __name__ == '__main__':
    main(*sys.argv[1:4])

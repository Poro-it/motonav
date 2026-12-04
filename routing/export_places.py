#!/usr/bin/env python3
"""Lists cities, towns and villages with their names, so the app can name the
places along a route and find a town by name without an outside service.

Output: JSON array of [lon, lat, name, size] with size 3 city, 2 town, 1 village.

Usage: export_places.py in.osm.pbf out.json
"""
import json
import sys

import osmium

SIZE = {'city': 3, 'town': 2, 'village': 1}


class Places(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.rows = []

    def node(self, n):
        if not len(n.tags):
            return
        size = SIZE.get(n.tags.get('place'))
        name = n.tags.get('name')
        if size and name:
            self.rows.append([round(n.location.lon, 4), round(n.location.lat, 4), name[:60], size])


def main(src, dst):
    h = Places()
    h.apply_file(src)
    with open(dst, 'w', encoding='utf8') as f:
        json.dump(h.rows, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(h.rows)} places -> {dst}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

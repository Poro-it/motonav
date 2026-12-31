#!/usr/bin/env python3
"""Exact country borders for the routing engine, from the map data itself.

The engine's own country outlines are coarse: a road along a border river can
land in the wrong country, and a country that is not open yet would then block
a road of an open one. This writes the exact outline of each country in a band
along every border between two of ours. The engine prefers the smallest area a
road lies in, so inside the bands these win over its own outlines.

  python export_borders.py <dir with country .geojson> <out dir>

The .geojson files come from `osmium getid -r` + `osmium export` of each
country's boundary relation (see prepare notes in the README).
"""
import json
import sys
from itertools import combinations
from pathlib import Path

from shapely.geometry import mapping, shape
from shapely.ops import unary_union

CODES = {'finland': 'FI', 'sweden': 'SE', 'norway': 'NO', 'estonia': 'EE', 'latvia': 'LV', 'lithuania': 'LT', 'denmark': 'DK', 'poland': 'PL', 'germany': 'DE'}
BAND = 0.3  # degrees each side of a shared border


def country(path: Path):
    """The country's outline; where the data has none whole, its counties joined."""
    by_level = {}
    for f in json.loads(path.read_text(encoding='utf8'))['features']:
        if f['geometry']['type'] not in ('Polygon', 'MultiPolygon'):
            continue
        g = shape(f['geometry'])
        by_level.setdefault(f['properties'].get('admin_level'), []).append(g if g.is_valid else g.buffer(0))
    if by_level.get('2'):
        return max(by_level['2'], key=lambda g: g.area)
    if by_level.get('4'):
        return unary_union(by_level['4'])
    sys.exit(f'no country outline in {path}')


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    shapes = {p.stem: country(p) for p in sorted(src.glob('*.geojson')) if p.stem in CODES}
    rough = {n: g.simplify(0.01).buffer(BAND) for n, g in shapes.items()}
    zones = [rough[a].intersection(rough[b]) for a, b in combinations(shapes, 2)]
    zone = unary_union([z for z in zones if not z.is_empty])
    features = []
    for name, g in shapes.items():
        piece = g.intersection(zone)
        polys = [piece] if piece.geom_type == 'Polygon' else [p for p in getattr(piece, 'geoms', []) if p.geom_type == 'Polygon']
        for n, p in enumerate(polys):
            if p.area < 1e-7:
                continue
            features.append({'type': 'Feature', 'id': f'{name}_border_{n}', 'properties': {'ISO3166-2': CODES[name]}, 'geometry': mapping(p)})
        print(name, len(polys), 'pieces')
    out.mkdir(parents=True, exist_ok=True)
    (out / 'border-bands.geojson').write_text(json.dumps({'type': 'FeatureCollection', 'features': features}), encoding='utf8')
    print('wrote', out / 'border-bands.geojson', len(features), 'areas')


if __name__ == '__main__':
    main()

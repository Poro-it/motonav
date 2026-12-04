#!/usr/bin/env python3
"""Gives every road a scenery score from 0 to 10 and writes it into the map
file, so the routing engine can prefer scenic roads.

What counts, per road piece (shares are of the piece's points):

    + water     how much water lies within about 500 m: a road along a big
                lake or the sea counts in full, one crossing a small river
                or passing a pond counts for a little. The sea has no area
                in the map data, only its shore line, so the shore is
                widened into a band about 500 m across and that counts as
                the water.
    + forest    inside woodland
    + open      farmland, meadow, heath
    + view      a viewpoint within about 1 km
    - built     industry, retail, quarries (strongly), housing (mildly)

    score = 6.0*water + 2.5*forest + 2.0*open + 1.5*view - 5.0*built - 2.0*housing

clamped to 0..10, in steps of 0.5. The weights are first guesses, to be tuned
against roads the rider knows, on the app's scenery map layer.

Like the road-number code (tag_road_numbers.py), the score travels in a tag
the engine already reads and that means nothing for motorcycles: `maxheight`
(engine value `max_height`), as  1 + score * 0.4  metres, so 1.0 = score 0
and 5.0 = score 10.

The land is laid on a grid of about 100 m cells. Also writes the scored roads
for the app's map layer, as one small file per map tile, and one point on
every small road scoring 7 or more (`scenic-roads-<country>.json` beside the
layer folder's parent): loops turn at those when the rider asks for scenery.

Usage: score_scenery.py in.osm.pbf out.osm.pbf layer_dir [original.osm.pbf]

The original download is only read for its bounding box, which the files
written by tag_road_numbers.py no longer carry.
"""
import json
import math
import os
import sys
import tempfile
import time

import numpy as np
import osmium
import shapely
from rasterio import features
from rasterio.transform import Affine

DLAT = 0.001  # about 111 m
DLON = 0.002  # about 111 m at 60 degrees north
WATER, FOREST, OPEN, BUILT, HOUSING, VIEW, SHORE = 1, 2, 4, 8, 16, 32, 64
SHORE_BAND = 2  # cells either side of the sea shore that count as water
SCENIC_MIN = 7.0  # score from which a small road is a loop turning point
SCENIC_CLASS = {'secondary', 'tertiary', 'unclassified'}
UNPAVED = {'gravel', 'fine_gravel', 'compacted', 'unpaved', 'dirt', 'ground', 'grass', 'sand', 'earth', 'mud', 'pebblestone'}
WATER_RADIUS = 5  # cells: water is counted within about 500 m
WATER_FULL = 0.25  # a quarter of that neighbourhood under water counts as full marks

W_WATER, W_FOREST, W_OPEN, W_VIEW, W_BUILT, W_HOUSING = 6.0, 2.5, 2.0, 1.5, 5.0, 2.0

# Roads shown on the scenery layer, and how early they appear when zooming in.
LAYER_CLASS = {
    'motorway': 0, 'trunk': 0, 'primary': 0, 'secondary': 0,
    'tertiary': 1, 'unclassified': 2,
}
TILE_LON, TILE_LAT = 0.5, 0.25


def land_bit(tags):
    natural = tags.get('natural')
    landuse = tags.get('landuse')
    if natural == 'water' or landuse == 'reservoir' or tags.get('waterway') == 'riverbank':
        return WATER
    if natural == 'wood' or landuse == 'forest':
        return FOREST
    if landuse in ('farmland', 'meadow', 'grass', 'orchard', 'vineyard') or natural in ('heath', 'grassland', 'scrub'):
        return OPEN
    if landuse in ('industrial', 'commercial', 'retail', 'quarry', 'landfill', 'railway', 'construction'):
        return BUILT
    if landuse == 'residential':
        return HOUSING
    return 0


class Grid:
    def __init__(self, box):
        self.lon0 = math.floor(box[0] / DLON) * DLON - DLON
        self.lat0 = math.floor(box[1] / DLAT) * DLAT - DLAT
        self.w = int((box[2] - self.lon0) / DLON) + 3
        self.h = int((box[3] - self.lat0) / DLAT) + 3
        self.a = np.zeros((self.h, self.w), dtype=np.uint8)

    def cell(self, lon, lat):
        c = int((lon - self.lon0) / DLON)
        r = int((lat - self.lat0) / DLAT)
        return (r, c) if 0 <= r < self.h and 0 <= c < self.w else None

    def mark(self, lon, lat, bit):
        rc = self.cell(lon, lat)
        if rc:
            self.a[rc] |= bit

    def mark_line(self, pts, bit):
        """Marks the cells a line passes through."""
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            n = max(1, int(max(abs(x1 - x0) / DLON, abs(y1 - y0) / DLAT) * 2))
            for i in range(n + 1):
                self.mark(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, bit)

    def fill(self, geom, bit):
        """Marks every cell an area touches."""
        minx, miny, maxx, maxy = geom.bounds
        c0 = max(0, int((minx - self.lon0) / DLON))
        r0 = max(0, int((miny - self.lat0) / DLAT))
        c1 = min(self.w, int((maxx - self.lon0) / DLON) + 1)
        r1 = min(self.h, int((maxy - self.lat0) / DLAT) + 1)
        if c1 <= c0 or r1 <= r0:
            return
        if c1 - c0 == 1 and r1 - r0 == 1:
            self.a[r0, c0] |= bit
            return
        # Row 0 of the window is its northern edge.
        top = self.lat0 + r1 * DLAT
        tr = Affine(DLON, 0, self.lon0 + c0 * DLON, 0, -DLAT, top)
        m = features.rasterize([geom], out_shape=(r1 - r0, c1 - c0), transform=tr, all_touched=True, dtype='uint8')
        self.a[r0:r1, c0:c1] |= (m[::-1] * bit).astype(np.uint8)

    def water_amount(self):
        """Per cell, the share of the cells around it that are water, as 0..100
        where 100 means WATER_FULL or more."""
        r = WATER_RADIUS
        water = ((self.a & WATER) > 0).astype(np.int32)
        total = np.zeros((self.h + 1, self.w + 1), dtype=np.int32)
        np.cumsum(water, axis=0, out=water)
        np.cumsum(water, axis=1, out=total[1:, 1:])
        del water
        rows = np.arange(self.h)
        cols = np.arange(self.w)
        r0, r1 = np.clip(rows - r, 0, self.h), np.clip(rows + r + 1, 0, self.h)
        c0, c1 = np.clip(cols - r, 0, self.w), np.clip(cols + r + 1, 0, self.w)
        out = np.zeros((self.h, self.w), dtype=np.uint8)
        full = WATER_FULL * (2 * r + 1) ** 2
        for i in range(0, self.h, 512):  # in bands, to keep memory flat
            a, b = r0[i:i + 512, None], r1[i:i + 512, None]
            count = total[b, c1] - total[a, c1] - total[b, c0] + total[a, c0]
            out[i:i + 512] = np.minimum(100, count * (100 / full)).astype(np.uint8)
        self.water = out

    def spread(self, bit, into, cells):
        """Marks `into` on every cell within `cells` of a cell carrying `bit`."""
        src = (self.a & bit) > 0
        out = src.copy()
        for d in range(1, cells + 1):  # rows, then columns: a square neighbourhood
            out[d:, :] |= src[:-d, :]
            out[:-d, :] |= src[d:, :]
        src = out.copy()
        for d in range(1, cells + 1):
            out[:, d:] |= src[:, :-d]
            out[:, :-d] |= src[:, d:]
        self.a[out] |= into


class Extent(osmium.SimpleHandler):
    """The box around all points of the map file."""

    def __init__(self):
        super().__init__()
        self.x0 = self.y0 = 999.0
        self.x1 = self.y1 = -999.0

    def node(self, n):
        lon, lat = n.location.lon, n.location.lat
        if lon < self.x0:
            self.x0 = lon
        if lon > self.x1:
            self.x1 = lon
        if lat < self.y0:
            self.y0 = lat
        if lat > self.y1:
            self.y1 = lat


class Land(osmium.SimpleHandler):
    """First pass: lays water, forest, open land and built-up land on the grid."""

    def __init__(self, grid):
        super().__init__()
        self.grid = grid
        self.wkb = osmium.geom.WKBFactory()
        self.areas = 0
        self.bad = 0

    def node(self, n):
        if n.tags.get('tourism') == 'viewpoint':
            self.grid.mark(n.location.lon, n.location.lat, VIEW)

    def way(self, w):
        # Sea shore and rivers drawn as lines.
        shore = w.tags.get('natural') == 'coastline'
        if shore or w.tags.get('waterway') == 'river':
            pts = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
            if len(pts) > 1:
                self.grid.mark_line(pts, SHORE if shore else WATER)

    def area(self, a):
        bit = land_bit(a.tags)
        if not bit:
            return
        try:
            geom = shapely.from_wkb(self.wkb.create_multipolygon(a), on_invalid='ignore')
        except Exception:
            self.bad += 1
            return
        if geom is None or geom.is_empty:
            self.bad += 1
            return
        self.grid.fill(geom, bit)
        self.areas += 1


class Scorer(osmium.SimpleHandler):
    """Second pass: scores each road from the grid and writes the new map file."""

    def __init__(self, grid, writer):
        super().__init__()
        self.grid = grid
        self.writer = writer
        self.hist = [0] * 21
        self.tiles = {}
        self.scenic = []

    def node(self, n):
        self.writer.add_node(n)

    def relation(self, r):
        self.writer.add_relation(r)

    def way(self, w):
        kind = w.tags.get('highway')
        if not kind:
            self.writer.add_way(w)
            return
        g = self.grid
        pts = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
        n = water = forest = open_ = built = housing = view = 0
        for lon, lat in pts:
            rc = g.cell(lon, lat)
            if not rc:
                continue
            v = int(g.a[rc])
            n += 1
            water += g.water[rc] / 100
            forest += (v & FOREST) > 0
            open_ += (v & OPEN) > 0
            built += (v & BUILT) > 0
            housing += (v & HOUSING) > 0
            view |= v & VIEW
        if n:
            raw = (W_WATER * water + W_FOREST * forest + W_OPEN * open_ - W_BUILT * built - W_HOUSING * housing) / n
            raw += W_VIEW if view else 0
        else:
            raw = 0
        score = round(min(10.0, max(0.0, raw)) * 2) / 2
        self.hist[int(score * 2)] += 1
        tags = {t.k: t.v for t in w.tags}
        tags['maxheight'] = f'{1 + score * 0.4:.1f}'
        self.writer.add_way(w.replace(tags=tags))

        cls = LAYER_CLASS.get(kind)
        if cls is not None and len(pts) > 1:
            key = (math.floor(pts[0][0] / TILE_LON), math.floor(pts[0][1] / TILE_LAT))
            flat = [round(v, 5) for p in pts for v in p]
            self.tiles.setdefault(key, []).append([score, cls, flat])
        if score >= SCENIC_MIN and kind in SCENIC_CLASS and len(pts) > 2 and tags.get('access') not in ('private', 'no') and tags.get('motor_vehicle') not in ('private', 'no'):
            lon, lat = pts[len(pts) // 2]
            self.scenic.append([round(lon, 5), round(lat, 5), 1 if tags.get('surface') in UNPAVED else 0, score])


def main(src, dst, layer_dir, box_from=None):
    t0 = time.time()
    box = osmium.io.Reader(box_from or src).header().box()
    if box.valid():
        bounds = (box.bottom_left.lon, box.bottom_left.lat, box.top_right.lon, box.top_right.lat)
    else:
        # A file written by tag_road_numbers.py has no box in its header: measure it.
        ext = Extent()
        ext.apply_file(src)
        bounds = (ext.x0, ext.y0, ext.x1, ext.y1)
    grid = Grid(bounds)
    print(f'grid {grid.w} x {grid.h} cells', flush=True)

    with tempfile.TemporaryDirectory() as tmp:
        # Node positions go to a file on disk, not memory: Finland has 70 million.
        idx = f'sparse_file_array,{os.path.join(tmp, "nodes.idx")}'
        land = Land(grid)
        land.apply_file(src, locations=True, idx=idx)
        print(f'land: {land.areas} areas laid on the grid, {land.bad} skipped as broken, {time.time() - t0:.0f} s', flush=True)

        grid.spread(SHORE, WATER, SHORE_BAND)
        grid.water_amount()
        grid.spread(VIEW, VIEW, 10)
        print(f'  some water near: {100 * np.count_nonzero(grid.water) / grid.a.size:5.1f} % of the grid, full marks {100 * np.count_nonzero(grid.water == 100) / grid.a.size:5.1f} %')
        for name, bit in (('water', WATER), ('forest', FOREST), ('open', OPEN), ('built', BUILT), ('housing', HOUSING)):
            print(f'  {name:>10}: {100 * np.count_nonzero(grid.a & bit) / grid.a.size:5.1f} % of the grid')

        writer = osmium.SimpleWriter(dst, overwrite=True)
        scorer = Scorer(grid, writer)
        scorer.apply_file(src, locations=True, idx=f'sparse_file_array,{os.path.join(tmp, "nodes2.idx")}')
        writer.close()

    total = sum(scorer.hist)
    print(f'{total} road pieces scored, {time.time() - t0:.0f} s')
    for lo in range(0, 10, 2):
        n = sum(scorer.hist[lo * 2:lo * 2 + 4]) + (scorer.hist[20] if lo == 8 else 0)
        print(f'  score {lo}-{lo + 2}: {100 * n / total:5.1f} %')

    os.makedirs(layer_dir, exist_ok=True)
    for old in os.listdir(layer_dir):
        os.remove(os.path.join(layer_dir, old))
    for (x, y), rows in scorer.tiles.items():
        with open(os.path.join(layer_dir, f'{x}_{y}.json'), 'w') as f:
            json.dump(rows, f, separators=(',', ':'))
    print(f'{len(scorer.tiles)} layer tiles -> {layer_dir}')
    layer_dir = os.path.normpath(layer_dir)
    scenic = os.path.join(os.path.dirname(os.path.dirname(layer_dir)), f'scenic-roads-{os.path.basename(layer_dir)}.json')
    with open(scenic, 'w') as f:
        json.dump(scorer.scenic, f, separators=(',', ':'))
    print(f'{len(scorer.scenic)} scenic turning points -> {scenic}')


if __name__ == '__main__':
    main(*sys.argv[1:5])

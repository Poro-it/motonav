#!/usr/bin/env python3
"""Where people take photos: the positions of every geotagged file on
Wikimedia Commons in and around Europe, for the scenery score's "iconic"
part (score_scenery.py): a road many people stop to photograph is one worth
riding.

Reads the Commons geo_tags dump straight from dumps.wikimedia.org (about
800 MB compressed, streamed, nothing kept but the positions) and writes
an array of [lon, lat] float32 pairs as .npy. Each photo counts once: only
its primary position (the camera, or the object when no camera position
is given).

Usage: fetch_photos.py out.npy [dump url or file]

The photos are CC-licensed or public domain; only their positions are used.
"""
import gzip
import re
import sys
import time
import urllib.request

import numpy as np

DUMP = 'https://dumps.wikimedia.org/commonswiki/latest/commonswiki-latest-geo_tags.sql.gz'
# Europe with a margin: Iceland to the Urals, the Mediterranean to the North Cape.
WEST, EAST, SOUTH, NORTH = -25.0, 45.0, 34.0, 72.0
# (gt_id, gt_page_id, 'earth', gt_primary, lat, lon, ...
ROW = re.compile(rb"\(\d+,\d+,'earth',1,(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),")


def main(dst, src=DUMP):
    t0 = time.time()
    raw = urllib.request.urlopen(urllib.request.Request(src, headers={'User-Agent': 'motonav-scenery/1.0'})) if src.startswith('http') else open(src, 'rb')
    out = []
    seen = kept = 0
    with gzip.GzipFile(fileobj=raw) as f:
        for line in f:
            # rows follow "INSERT INTO ... VALUES" on the same line or the next ones
            if not (line.startswith(b'(') or line.startswith(b'INSERT INTO')):
                continue
            for m in ROW.finditer(line):
                seen += 1
                lat = float(m.group(1))
                lon = float(m.group(2))
                if WEST <= lon <= EAST and SOUTH <= lat <= NORTH and not (lat == 0 and lon == 0):
                    out.append((lon, lat))
                    kept += 1
            if seen // 2_000_000 != getattr(main, 'shown', 0):
                main.shown = seen // 2_000_000
                print(f'  {seen:,} positions read, {kept:,} in Europe, {time.time() - t0:.0f} s', flush=True)
    if not kept:
        sys.exit('no photo positions found: has the dump format changed?')
    arr = np.array(out, dtype=np.float32)
    np.save(dst, arr)
    print(f'{seen:,} photo positions, {kept:,} in Europe -> {dst} ({arr.nbytes / 1e6:.0f} MB), {time.time() - t0:.0f} s')


if __name__ == '__main__':
    main(*sys.argv[1:3])

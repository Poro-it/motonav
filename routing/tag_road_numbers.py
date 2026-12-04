#!/usr/bin/env python3
"""Writes the size of each road's number into the map file, so the routing
engine can rank by it.

Riders' rule: the best roads have long numbers. In Finland the four- and
five-digit connecting roads (yhdystiet) are the ones to ride, three-digit
regional roads are good, one- and two-digit highways are transit, and a road
with no number at all is often a private lane.

GraphHopper has no value for a road's number, and adding one means building a
custom jar. Until we do that, the digit count travels in the `maxlength` tag,
which the engine already reads (as `max_length`) and which means nothing for
motorcycles:

    1 = no number     2 = one or two digits     3 = three digits
    4 = four digits   5 = five or more digits

Usage: tag_road_numbers.py in.osm.pbf out.osm.pbf
"""
import re
import sys

import osmium

NUMBER = re.compile(r'\d+')


def digit_code(ref):
    """Code for a ref tag such as '1812', 'E 18;7' or '110;1835'."""
    if not ref:
        return 1
    sizes = []
    for part in ref.split(';'):
        part = part.strip()
        if part[:1].upper() == 'E':  # European route numbers say nothing about the road
            continue
        m = NUMBER.search(part)
        if m:
            sizes.append(len(m.group().lstrip('0')) or 1)
    if not sizes:
        return 1
    # A road carrying several numbers is as major as its shortest one.
    return {1: 2, 2: 2, 3: 3, 4: 4}.get(min(sizes), 5)


class Tagger(osmium.SimpleHandler):
    def __init__(self, writer):
        super().__init__()
        self.writer = writer
        self.counts = {}

    def node(self, n):
        self.writer.add_node(n)

    def relation(self, r):
        self.writer.add_relation(r)

    def way(self, w):
        if 'highway' not in w.tags:
            self.writer.add_way(w)
            return
        code = digit_code(w.tags.get('ref'))
        self.counts[code] = self.counts.get(code, 0) + 1
        tags = {t.k: t.v for t in w.tags}
        tags['maxlength'] = str(code)
        self.writer.add_way(w.replace(tags=tags))


def main(src, dst):
    writer = osmium.SimpleWriter(dst, overwrite=True)
    tagger = Tagger(writer)
    tagger.apply_file(src)
    writer.close()
    names = {1: 'no number', 2: '1-2 digits', 3: '3 digits', 4: '4 digits', 5: '5+ digits'}
    for code in sorted(tagger.counts):
        print(f'{names[code]:>11}: {tagger.counts[code]:>9} road pieces')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

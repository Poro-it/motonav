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

Countries write road numbers differently, so the same five codes are a rank
(1 no number, 2 highway, 3 regional, 4 and 5 the small roads worth riding) and
each country has its own rule for reaching it: see `rank`.

Usage: tag_road_numbers.py in.osm.pbf out.osm.pbf [country]

The country defaults to the first word of the input file's name
(latvia.osm.pbf -> latvia).
"""
import os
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


PART = re.compile(r'^\s*([^\W\d_]*)\s*0*(\d+)')
# Countries where a connecting road without a number is still a public road
# worth using. (In Finland and Estonia it ranks last: the rider's own rule.)
UNNUMBERED_REGIONAL = {'latvia', 'lithuania', 'sweden', 'norway', 'denmark'}
CONNECTING = {'secondary', 'tertiary'}


def _parts(ref):
    """'E 18;AB 814' -> [('E', 18), ('AB', 814)]; parts without a number are dropped."""
    out = []
    for part in (ref or '').split(';'):
        m = PART.match(part)
        if m:
            out.append((m.group(1).upper(), int(m.group(2))))
    return out


def _latvia(letters, n):
    # A1-A15 main roads, P1-P136 regional, V1-V1489 local; C is a municipal road
    return {'A': 2, 'P': 3, 'V': 4, 'C': 4}.get(letters, 4 if n >= 1000 else 3)


def _sweden(letters, n):
    # European roads have one or two digits. A letter (or two) before a longer
    # number is the county: 'E 990' is road 990 of Östergötland, a small road.
    if letters == 'E' and n < 100:
        return 2
    if letters:
        return 4
    return 2 if n < 100 else 3 if n < 500 else 4


def _denmark(letters, n):
    # European roads, the O ring roads and one- and two-digit primary routes
    # are the highways; three-digit secondary routes are regional. The small
    # roads carry no number at all: see GOOD_UNNUMBERED.
    if letters in ('E', 'O'):
        return 2
    return 2 if n < 100 else 3


def _norway(letters, n):
    # European roads (E 6, E 134) and the one-digit national roads are the
    # highways. Two-digit roads are regional, not highway: 13, 55 and 63 are
    # among the best riding roads there. Three and four digits are county
    # roads, the ones to ride.
    if letters:
        return 2  # E roads, and the 'Ring 2' city rings
    return 2 if n < 10 else 3 if n < 100 else 4


BY_COUNTRY = {'latvia': _latvia, 'sweden': _sweden, 'denmark': _denmark, 'norway': _norway}
# Where the small connecting roads have no numbers, the map's own road class
# stands in: an unnumbered road of that class ranks good.
GOOD_UNNUMBERED = {'denmark': {'tertiary'}}


def rank(ref, highway, country):
    """The rank code of a road piece: 1 no number, 2 highway, 3 regional, 4-5 the roads to ride."""
    rule = BY_COUNTRY.get(country)
    if rule:
        codes = [rule(letters, n) for letters, n in _parts(ref)]
        code = min(codes) if codes else 1  # as major as its most major number
    else:
        code = digit_code(ref)
        # A road whose only number is a European one is a highway, not a lane.
        if code == 1 and any(letters == 'E' for letters, _ in _parts(ref)):
            code = 2
    if code == 1 and highway in GOOD_UNNUMBERED.get(country, ()):
        code = 4
    elif code == 1 and highway in CONNECTING and country in UNNUMBERED_REGIONAL:
        code = 3
    return code


def country_of(path):
    return re.split(r'[-.]', os.path.basename(path))[0].lower()


class Tagger(osmium.SimpleHandler):
    def __init__(self, writer, country=''):
        super().__init__()
        self.writer = writer
        self.country = country
        self.counts = {}

    def node(self, n):
        self.writer.add_node(n)

    def relation(self, r):
        self.writer.add_relation(r)

    def way(self, w):
        if 'highway' not in w.tags:
            self.writer.add_way(w)
            return
        code = rank(w.tags.get('ref'), w.tags['highway'], self.country)
        self.counts[code] = self.counts.get(code, 0) + 1
        tags = {t.k: t.v for t in w.tags}
        tags['maxlength'] = str(code)
        self.writer.add_way(w.replace(tags=tags))


def main(src, dst, country=None):
    writer = osmium.SimpleWriter(dst, overwrite=True)
    tagger = Tagger(writer, country or country_of(src))
    tagger.apply_file(src)
    writer.close()
    names = {1: 'no number', 2: 'highway', 3: 'regional', 4: 'good', 5: 'good (5+)'}
    print(f'rule: {tagger.country}')
    for code in sorted(tagger.counts):
        print(f'{names[code]:>11}: {tagger.counts[code]:>9} road pieces')


if __name__ == '__main__':
    main(*sys.argv[1:4])

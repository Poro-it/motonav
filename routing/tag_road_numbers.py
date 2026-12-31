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
UNNUMBERED_REGIONAL = {'latvia', 'lithuania', 'sweden', 'norway', 'denmark', 'poland', 'germany', 'austria', 'switzerland', 'liechtenstein', 'belgium', 'netherlands', 'luxembourg', 'france', 'spain', 'portugal', 'italy', 'slovakia', 'hungary', 'slovenia', 'croatia', 'romania', 'bulgaria'}
CONNECTING = {'secondary', 'tertiary'}


# Spain writes its numbers with a hyphen ('N-340', 'CA-185'); only there is the hyphen read as a gap,
# so the countries scored before keep exactly the ranks they had.
PART_HYPHEN = re.compile(r'^\s*([^\W\d_]*)[\s\-]*0*(\d+)')
HYPHEN = {'spain'}


def _parts(ref, hyphen=False):
    """'E 18;AB 814' -> [('E', 18), ('AB', 814)]; parts without a number are dropped."""
    out = []
    for part in (ref or '').split(';'):
        m = (PART_HYPHEN if hyphen else PART).match(part)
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


def _germany(letters, n):
    # A is the Autobahn and B the federal roads: transit. L, S and St are the
    # state roads, regional. Everything else with a number is a district road
    # (K, or the district's own letters): the small roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E'):
        return 2
    if letters == 'B':
        return 2 if n < 100 else 3
    if letters in ('L', 'S', 'ST'):
        return 3 if n < 1000 else 4
    return 4


def _netherlands(letters, n):
    # A is the motorway, N 1-99 the national roads: transit. N 200-399 are the
    # provincial roads, regional. N 400 and up are the small provincial and
    # local roads; S is a city route.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E'):
        return 2
    if letters == 'S':
        return 3
    return 2 if n < 100 else 3 if n < 400 else 4


def _belgium(letters, n):
    # A and E are motorways, R the ring roads, N 1-99 the national roads:
    # transit. N 100-399 connect towns, regional. N 400 and up are the small
    # numbered roads (the Ardennes roads are N 8xx).
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E', 'R', 'B'):
        return 2
    return 2 if n < 100 else 3 if n < 400 else 4


def _luxembourg(letters, n):
    # A and B are the motorways and their feeders, N the national roads:
    # transit and regional. CR (chemins repris) are the small roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'B', 'E'):
        return 2
    if letters == 'N':
        return 2 if n < 10 else 3
    return 4


def _france(letters, n):
    # A is the autoroute and N the national roads: transit. D and M are the
    # departmental roads: the ones numbered 900 and up are mostly former
    # national roads handed to the departments (N 85 became D 1085), regional;
    # the rest are the small roads to ride. C and the others are local roads.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E', 'N', 'RN'):
        return 2
    if letters in ('D', 'M', 'RD'):
        return 3 if n >= 900 else 4
    return 4


def _spain(letters, n):
    # A and AP with one or two digits are the motorways, N the national roads: transit.
    # A with three digits is Andalusia's regional net, C a Catalan main road. Everything
    # else carries the letters of its region or province (CL, CM, EX, CA, LE ...): up to
    # 199 the region's main roads, regional; from 200 the small roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('AP', 'E', 'N', 'R') or (letters == 'A' and n < 100):
        return 2
    return 3 if n < 200 else 4


def _portugal(letters, n):
    # A is the motorway, IP and IC the main and complementary routes: transit.
    # N (EN) 1-199 are the old national roads, regional; N 200 and up, R (ER) and
    # M (EM, CM) are the small roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E', 'IP', 'IC', 'VCI', 'CRIL', 'CREL'):
        return 2
    if letters in ('N', 'EN'):
        return 3 if n < 200 else 4
    return 4


def _italy(letters, n):
    # A, RA and T are the motorways, their links and tunnels: transit. SS (state) and
    # SR (regional) connect towns, regional; SP (provincial) and the rest are the
    # roads to ride. (Many SS over the passes are fine riding: the scenery score
    # brings those back up.)
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E', 'RA', 'T'):
        return 2
    if letters in ('SS', 'SR', 'NSA'):
        return 3
    return 4


def _slovenia(letters, n):
    # A and H are the motorways and expressways. The numbered roads have three
    # digits: 1xx-3xx main and first regional roads, 4xx and up the smaller ones.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'H', 'E') or n < 100:
        return 2
    return 3 if n < 400 else 4


def _croatia(letters, n):
    # A is the motorway. D are the state roads: one and two digits transit (D8 down
    # the coast is one of them, and the scenery score lifts it), three digits
    # regional. Z (county) and L (local) are the roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E'):
        return 2
    if letters in ('D', 'DC'):
        return 2 if n < 100 else 3
    return 4


def _romania(letters, n):
    # A is the motorway: transit. DN are the national roads, all ranked regional: the
    # letter after the number is not read here, so DN 7 (a trunk road) and DN 7C (the
    # Transfagarasan) look the same, and the mountain road must not rank as transit.
    # DJ (county) and DC (village) are the roads to ride, where they are paved.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E'):
        return 2
    if letters in ('DN', 'DNCB', 'DX'):
        return 3
    return 4


def _bulgaria(letters, n):
    # A is the motorway. Class I roads are numbered 1-9: transit. Class II have two
    # digits, regional. Class III and the municipal roads (three digits and more)
    # are the roads to ride.
    # First guess, to be tuned by someone who rides there.
    if letters in ('A', 'E', 'I') or n < 10:
        return 2
    return 3 if n < 100 else 4


# Poland, Slovakia and Hungary need no rule of their own: A and S roads and the national roads have
# one or two digits, voivodeship roads three, county roads four and more.
BY_COUNTRY = {'latvia': _latvia, 'sweden': _sweden, 'denmark': _denmark, 'norway': _norway, 'germany': _germany, 'netherlands': _netherlands, 'belgium': _belgium, 'luxembourg': _luxembourg, 'france': _france, 'spain': _spain, 'portugal': _portugal, 'italy': _italy, 'slovenia': _slovenia, 'croatia': _croatia, 'romania': _romania, 'bulgaria': _bulgaria}
# Where the small connecting roads have no numbers, the map's own road class
# stands in: an unnumbered road of that class ranks good.
GOOD_UNNUMBERED = {'denmark': {'tertiary'}}


def rank(ref, highway, country):
    """The rank code of a road piece: 1 no number, 2 highway, 3 regional, 4-5 the roads to ride."""
    rule = BY_COUNTRY.get(country)
    if rule:
        codes = [rule(letters, n) for letters, n in _parts(ref, country in HYPHEN)]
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

#!/usr/bin/env python3
"""Adds the sights' own names in the app's languages (English, Finnish,
Estonian) to the place files made by export_pois.py, from Wikidata.

Only sights with a Wikidata id get names (export_pois.py keeps the id's number
in the flag field). Cafes, restaurants and fuel stations keep the name on
their sign: a business name is not translated.

A row gets an eighth field, {"en": ..., "fi": ..., "et": ...}, holding only
the languages whose name differs from the name on the spot; the app shows the
rider's language and keeps the local name beside it.

Usage: sight_names.py app/data/pois-*.json   (safe to run again)
Asks Wikidata 50 items at a time; nothing about any rider is sent.
"""
import json
import sys
import time
import urllib.parse
import urllib.request

LANGS = ('en', 'fi', 'et')
SIGHTS = {'castle', 'ruin', 'museum', 'mill', 'nature', 'monument', 'sight', 'view', 'tower', 'waterfall'}
API = 'https://www.wikidata.org/w/api.php'
UA = 'MotoNav/1.0 (https://motonav.app) sight names'


def labels(ids):
    """Wikidata labels in LANGS for up to 50 Q numbers: {number: {lang: label}}."""
    q = urllib.parse.urlencode({'action': 'wbgetentities', 'ids': '|'.join(f'Q{i}' for i in ids), 'props': 'labels',
                                'languages': '|'.join(LANGS), 'format': 'json', 'maxlag': '5'})
    for attempt in range(5):
        try:
            req = urllib.request.Request(f'{API}?{q}', headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.load(r)
            if 'error' in data:  # maxlag: Wikidata is busy, wait as asked
                time.sleep(5 * (attempt + 1))
                continue
            out = {}
            for qid, e in (data.get('entities') or {}).items():
                got = {l: v['value'] for l, v in (e.get('labels') or {}).items() if l in LANGS}
                if got and qid[1:].isdigit():
                    out[int(qid[1:])] = got
            return out
        except Exception:
            time.sleep(3 * (attempt + 1))
    return {}


def main(files):
    rows = []
    for f in files:
        with open(f, encoding='utf8') as h:
            rows.append((f, json.load(h)))
    wanted = sorted({r[4] for _, data in rows for r in data if r[2] in SIGHTS and isinstance(r[4], int) and r[4] > 0})
    print(f'{len(wanted)} sights with a Wikidata id in {len(files)} files')
    found = {}
    for i in range(0, len(wanted), 50):
        found.update(labels(wanted[i:i + 50]))
        time.sleep(0.3)
        if i % 2500 == 0:
            print(f'  {i}/{len(wanted)}', flush=True)
    for f, data in rows:
        named = 0
        for r in data:
            got = found.get(r[4]) if r[2] in SIGHTS and isinstance(r[4], int) and r[4] > 0 else None
            other = {l: v[:60] for l, v in (got or {}).items() if v and v != r[3]}
            while len(r) < 7:
                r.append(0)
            del r[7:]
            if other:
                r.append(other)
                named += 1
        with open(f, 'w', encoding='utf8') as h:
            json.dump(data, h, ensure_ascii=False, separators=(',', ':'))
        print(f'{f}: {named} sights named in other languages')


if __name__ == '__main__':
    main(sys.argv[1:])

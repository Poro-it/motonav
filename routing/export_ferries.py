#!/usr/bin/env python3
"""Car ferry timetables for the app, from a public transport feed (GTFS).

  python export_ferries.py estonia [gtfs.zip]

Without a zip the national feed is downloaded. Estonia's (peatus.ee, the
Ministry of Regional Affairs and Agriculture) carries the two big island
lines, Virtsu - Kuivastu and Rohukula - Heltermaa; the small-island boats in
it take no vehicles and are left out. Writes app/data/ferries-<country>.json:

  { updated, source, lines: [ { name, operator, minutes, ports: [a, b],
      patterns: [[minutes after midnight, ...], ...],
      days: [ {yyyymmdd: pattern, ...} a to b,  {...} b to a ] } ] }

Lines the feed lacks are written by hand in ferries-manual.json, from the
operator's published timetable, as a weekly pattern (days 0 Monday .. 6
Sunday; "a" leaves the first port, "b" the second). Check them when the
operator changes season.

The feed reaches only some weeks ahead, so run this again now and then.
"""
import csv, io, json, sys, urllib.request, zipfile
from datetime import date, datetime, timedelta
from pathlib import Path

FEEDS = {'estonia': 'https://eu-gtfs.remix.com/estonia_unified_gtfs.zip'}
SOURCE = {'estonia': 'peatus.ee'}
# route_short_name of the lines that carry vehicles
CAR_LINES = {'estonia': {'VK': 'TS Laevad', 'RH': 'TS Laevad'}}


def rows(z, name):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig'))


def minutes(hms):
    h, m, _ = hms.split(':')
    return int(h) * 60 + int(m)


def main():
    country = sys.argv[1]
    if len(sys.argv) > 2:
        z = zipfile.ZipFile(sys.argv[2])
    else:
        print('downloading', FEEDS[country])
        z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(FEEDS[country], timeout=600).read()))
    lines = {r['route_id']: r for r in rows(z, 'routes.txt') if r['route_type'] == '4' and r['route_short_name'] in CAR_LINES[country]}
    trips = {t['trip_id']: t for t in rows(z, 'trips.txt') if t['route_id'] in lines}
    calls = {}
    for st in rows(z, 'stop_times.txt'):
        if st['trip_id'] in trips:
            calls.setdefault(st['trip_id'], []).append((int(st['stop_sequence']), st['stop_id'], st['departure_time'], st['arrival_time']))
    stops = {s['stop_id']: s for s in rows(z, 'stops.txt')}
    services = {t['service_id'] for t in trips.values()}
    # the dates each service runs on
    runs = {}
    first = date.today() - timedelta(days=1)
    for c in rows(z, 'calendar.txt'):
        if c['service_id'] not in services:
            continue
        d = max(first, datetime.strptime(c['start_date'], '%Y%m%d').date())
        end = datetime.strptime(c['end_date'], '%Y%m%d').date()
        week = [c[k] == '1' for k in ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')]
        while d <= end:
            if week[d.weekday()]:
                runs.setdefault(c['service_id'], set()).add(d.strftime('%Y%m%d'))
            d += timedelta(days=1)
    for c in rows(z, 'calendar_dates.txt'):
        if c['service_id'] in services and c['date'] >= first.strftime('%Y%m%d'):
            s = runs.setdefault(c['service_id'], set())
            (s.add if c['exception_type'] == '1' else s.discard)(c['date'])

    out = []
    for rid, r in lines.items():
        sail = {}  # (from name, to name) -> date -> departures
        took = []
        port = {}
        for tid, t in trips.items():
            if t['route_id'] != rid or tid not in calls:
                continue
            c = sorted(calls[tid])
            a, b = stops[c[0][1]], stops[c[-1][1]]
            for s in (a, b):
                port.setdefault(s['stop_name'], []).append((float(s['stop_lon']), float(s['stop_lat'])))
            took.append(minutes(c[-1][3]) - minutes(c[0][2]))
            for d in runs.get(t['service_id'], ()):
                sail.setdefault((a['stop_name'], b['stop_name']), {}).setdefault(d, set()).add(minutes(c[0][2]))
        names = sorted(port)
        if len(names) != 2:
            print('skipped', r['route_long_name'], 'ports:', names)
            continue
        patterns, days = [], []
        for pair in ((names[0], names[1]), (names[1], names[0])):
            by_day = {}
            for d, deps in sorted(sail.get(pair, {}).items()):
                p = sorted(deps)
                if p not in patterns:
                    patterns.append(p)
                by_day[d] = patterns.index(p)
            days.append(by_day)
        took.sort()
        clean = lambda n: n.replace(' sadam', '')
        out.append({
            'name': f'{clean(names[0])} – {clean(names[1])}',
            'operator': CAR_LINES[country][r['route_short_name']],
            'minutes': took[len(took) // 2],
            'ports': [{'name': clean(n), 'lon': round(sum(p[0] for p in port[n]) / len(port[n]), 5), 'lat': round(sum(p[1] for p in port[n]) / len(port[n]), 5)} for n in names],
            'patterns': patterns,
            'days': days,
        })
        last = max(max(d) for d in days if d)
        print(f"{out[-1]['name']}: {out[-1]['minutes']} min, {len(patterns)} day patterns, to {last}")
    manual = json.loads((Path(__file__).parent / 'ferries-manual.json').read_text(encoding='utf-8')).get(country, [])
    for m in manual:
        patterns, days = [], [{}, {}]
        d = max(first, date.fromisoformat(m['valid_from']))
        for _ in range(m['days_ahead']):
            for w in m['week']:
                if d.weekday() in w['days']:
                    for side, key in enumerate(('a', 'b')):
                        p = sorted(minutes(t + ':00') for t in w[key])
                        if p not in patterns:
                            patterns.append(p)
                        days[side][d.strftime('%Y%m%d')] = patterns.index(p)
            d += timedelta(days=1)
        out.append({'name': m['name'], 'operator': m['operator'], 'minutes': m['minutes'], 'ports': m['ports'], 'patterns': patterns, 'days': days})
        print(f"{m['name']}: {m['minutes']} min, by hand, to {max(days[0])}")
    dest = Path(__file__).parent / '..' / 'app' / 'data' / f'ferries-{country}.json'
    dest.write_text(json.dumps({'updated': date.today().isoformat(), 'source': SOURCE[country], 'lines': out}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print('->', dest, dest.stat().st_size, 'bytes')


main()

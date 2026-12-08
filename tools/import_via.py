#!/usr/bin/env python3
"""Import VIA Rail's timetable feed (GTFS) into rules/via_stations.csv and rules/via_trains.csv.

    python3 tools/import_via.py viarail.zip [--provinces ne_50m_admin_1_states_provinces.geojson]

viarail.zip is VIA's public GTFS feed (https://www.viarail.ca/sites/all/files/gtfs/viarail.zip). The optional
Natural Earth admin-1 GeoJSON gives each station its province or state; without it the column is left blank.
Then run tools/build_network.py. Train numbers become "VIA 1", "VIA 14"... so they never clash with Amtrak's.
Standard library only.
"""
import argparse
import csv
import io
import json
import os
import zipfile
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)

# names the trains are known by; anything else is named after its route ("Montréal – Toronto")
NAMES = {
    '1': 'The Canadian', '2': 'The Canadian',
    '5': 'Jasper – Prince Rupert', '6': 'Jasper – Prince Rupert',
    '14': 'The Ocean', '15': 'The Ocean',
    '97': 'Maple Leaf', '98': 'Maple Leaf',
    '185': 'Sudbury – White River', '186': 'Sudbury – White River',
    '600': 'Montréal – Jonquière', '601': 'Montréal – Jonquière', '602': 'Montréal – Jonquière',
    '603': 'Montréal – Senneterre', '604': 'Montréal – Senneterre', '606': 'Montréal – Senneterre',
    '690': 'Winnipeg – Churchill', '691': 'Winnipeg – Churchill',
    '692': 'Winnipeg – Churchill', '693': 'Winnipeg – Churchill',
}


def read(z, name):
    with z.open(name) as f:
        return list(csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig')))


def inside(pt, ring):
    x, y = pt
    n, c = len(ring), False
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('gtfs', help="VIA's GTFS zip")
    ap.add_argument('--provinces', help='Natural Earth admin-1 GeoJSON (provinces and states)')
    ap.add_argument('--out', default=REPO)
    a = ap.parse_args()
    z = zipfile.ZipFile(a.gtfs)
    routes = {r['route_id']: r for r in read(z, 'routes.txt')}
    stops = {s['stop_id']: s for s in read(z, 'stops.txt')}
    trips = read(z, 'trips.txt')
    times = defaultdict(list)
    for r in read(z, 'stop_times.txt'):
        times[r['trip_id']].append((int(r['stop_sequence']), r['stop_id']))

    regions = []
    if a.provinces:
        for f in json.load(open(a.provinces, encoding='utf-8'))['features']:
            p = f['properties']
            if p.get('iso_a2') not in ('CA', 'US'):
                continue
            g = f['geometry']
            polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
            regions.append((p.get('postal') or p.get('name'), [poly[0] for poly in polys]))

    def region(lon, lat):
        for code, rings in regions:
            if any(inside((lon, lat), r) for r in rings):
                return code
        best = None                 # on the coast, just outside the 1:50m shapes: the nearest one
        for code, rings in regions:
            for r in rings:
                for x, y in r[::3]:
                    d = (x - lon) ** 2 * 0.5 + (y - lat) ** 2
                    if best is None or d < best[0]:
                        best = (d, code)
        return best[1] if best and best[0] < 0.25 else ''

    pats = defaultdict(list)
    names = {}
    used = set()
    for t in trips:
        rt = routes.get(t['route_id'], {})
        if rt.get('route_type') != '2':            # trains only (no Air Connect buses)
            continue
        num = t['trip_short_name'].split('-')[0].strip()
        seq = [stops[s]['stop_code'] for _, s in sorted(times[t['trip_id']])]
        if len(seq) < 2:
            continue
        if seq not in pats[num]:
            pats[num].append(seq)
        names[num] = NAMES.get(num) or rt.get('route_long_name', '').replace(' - ', ' – ')
        used.update(seq)

    os.makedirs(os.path.join(a.out, 'rules'), exist_ok=True)
    with open(os.path.join(a.out, 'rules', 'via_stations.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['code', 'station', 'city', 'state', 'lat', 'lon', 'note'])
        for s in sorted(stops.values(), key=lambda s: s['stop_code']):
            if s['stop_code'] not in used:
                continue
            lon, lat = float(s['stop_lon']), float(s['stop_lat'])
            w.writerow([s['stop_code'], s['stop_name'], s['stop_name'], region(lon, lat), round(lat, 6), round(lon, 6), 'VIA GTFS'])
    with open(os.path.join(a.out, 'rules', 'via_trains.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['train', 'name', 'stops', 'note'])
        for num in sorted(pats, key=int):
            for seq in pats[num]:
                w.writerow(['VIA ' + num, names[num], ' '.join(seq), 'VIA GTFS'])
    print('VIA: %d trains, %d stations' % (len(pats), len(used)))


if __name__ == '__main__':
    main()

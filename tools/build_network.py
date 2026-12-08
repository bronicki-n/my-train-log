#!/usr/bin/env python3
"""Build My Train Log's Amtrak and VIA Rail network from Log Studio's track data.

    python3 tools/build_network.py --studio "/path/to/The Log"

Reads Log Studio's logmap.py / logkit.py, stations.csv and map_data/ (the NARN rail network, Amtrak's stopping
patterns and the fallen-flag rules) and writes, in this repository:

    network/stations.json   every Amtrak station a train calls at (code, name, city, state, lat, lon)
    network/trains.json     train number -> name and stopping patterns
    network/segments.json   every piece of track Amtrak uses, split at stations: geometry, miles, today's owner,
                            subdivision and the LOCKED fallen flag (about 1950) with where it came from
    network/hops.json       station-to-station hop "A-B" -> the segments it runs over, in order
    network/railroads.json  names and colours for owners and fallen flags
    network/basemap.json    land, lakes, state lines and borders for the plain background
    network/coverage.md     fallen-flag coverage report (what is sure, likely, inferred, still unknown)

Flags: Log Studio's map_data/fallen_flags.csv first, then this repository's rules/flag_rules.csv (big-box rules),
then a neighbour inference for short unnamed links. Re-run after changing the rules; the app reads only the output.
Needs only the Python standard library (3.9+).
"""
import argparse
import csv
import gzip
import json
import math
import os
import pickle
import re
import shutil
import sys
import tempfile
import time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
NET_FORMAT = 1


# ------------------------------------------------------------------ small helpers
def hav(x1, y1, x2, y2):
    r = 3958.8
    p1, p2 = math.radians(y1), math.radians(y2)
    dp, dl = p2 - p1, math.radians(x2 - x1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def line_miles(pts):
    return sum(hav(*pts[i], *pts[i + 1]) for i in range(len(pts) - 1))


def simplify(pts, tol):
    """Douglas-Peucker in degrees (longitude scaled by cos(latitude))."""
    if len(pts) < 3:
        return list(pts)
    c = math.cos(math.radians(pts[0][1]))
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a][0] * c, pts[a][1]
        bx, by = pts[b][0] * c, pts[b][1]
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i][0] * c, pts[i][1]
            if L == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L))
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best:
                best, bi = d, i
        if bi > 0 and best > tol * tol:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]


def encode(pts):
    """Google encoded polyline, precision 5 (lat, lon order as the format expects)."""
    out, plat, plon = [], 0, 0
    for lon, lat in pts:
        ilat, ilon = int(round(lat * 1e5)), int(round(lon * 1e5))
        for v in (ilat - plat, ilon - plon):
            v = ~(v << 1) if v < 0 else (v << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1f)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = ilat, ilon
    return ''.join(out)


def read_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, newline='', encoding='utf-8') as f:
        lines = [ln for ln in f if ln.strip() and not ln.lstrip().startswith('#')]
    return list(csv.DictReader(lines))


def title_line(n):
    n = (n or '').strip()
    if not n:
        return ''
    t = n.title()
    return re.sub(r'\(([^)]*)\)', lambda m: '(' + m.group(1).upper() + ')', t)


def line_matches(name, line):
    if not line:
        return True
    if line == '(UNNAMED)':
        return not name
    return bool(name) and (name == line or name.startswith(line + ' '))


def in_box(box, pt):
    if not box:
        return True
    w, s, e, n = box
    return w <= pt[0] <= e and s <= pt[1] <= n


def parse_box(text):
    text = (text or '').strip()
    if not text:
        return None
    v = [float(x) for x in re.split(r'[\s,]+', text)]
    if len(v) != 4:
        raise ValueError('box needs four numbers (west south east north): %r' % text)
    return v


# ------------------------------------------------------------------ the build
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--studio', required=True, help="Log Studio's folder (has logmap.py and map_data/)")
    ap.add_argument('--out', default=REPO, help='this repository (default: the folder above tools/)')
    ap.add_argument('--tol', type=float, default=0.00025, help='track simplification in degrees (default 0.00025)')
    args = ap.parse_args()
    studio = os.path.abspath(args.studio)
    out = os.path.abspath(args.out)
    sys.path.insert(0, studio)
    import logkit as lk          # noqa: E402  (Log Studio's own code)
    import logmap as lm          # noqa: E402

    t0 = time.time()
    tmp = tempfile.mkdtemp()
    for f in ('stations.csv', 'log_config.json'):
        if os.path.exists(os.path.join(studio, f)):
            shutil.copy(os.path.join(studio, f), tmp)
    M = lm.LogMap(lk.Log(tmp), os.path.join(studio, 'map_data'))
    net = M.load_net()
    fl = M.edge_flags()
    codes = M._flag_codes
    rule_rows = M._flag_rule_rows
    print('network: %d edges, %d Log Studio flag codes (%.1fs)' % (len(net.eu), len(codes), time.time() - t0))

    # ---- stations
    stations = {}
    for r in lk._STATIONS:
        if r.get('lat') and r.get('lon'):
            stations[r['code']] = {'code': r['code'], 'name': r['station'], 'city': r['city'], 'state': r['state'],
                                   'lat': round(float(r['lat']), 6), 'lon': round(float(r['lon']), 6)}
    for r in read_rows(os.path.join(out, 'rules', 'extra_stations.csv')):
        stations[r['code']] = {'code': r['code'], 'name': r['station'], 'city': r['city'], 'state': r['state'],
                               'lat': float(r['lat']), 'lon': float(r['lon'])}

    # VIA stations: one station per place, so a VIA stop within a mile of an Amtrak station takes the Amtrak code
    # and its VIA code becomes an alias (Toronto: TWO, also TRTO)
    alias = {}
    for r in read_rows(os.path.join(out, 'rules', 'via_stations.csv')):
        lat, lon = float(r['lat']), float(r['lon'])
        near = min(((hav(lon, lat, st['lon'], st['lat']), c) for c, st in stations.items()
                    if not st.get('via_only')), default=(99, None))
        if near[0] <= 1.0:
            alias[r['code']] = near[1]
            stations[near[1]].setdefault('aliases', []).append(r['code'])
        else:
            stations[r['code']] = {'code': r['code'], 'name': r['station'], 'city': r['city'], 'state': r['state'],
                                   'lat': lat, 'lon': lon, 'via_only': True}
    print('VIA stations: %d shared with Amtrak, %d VIA only' % (len(alias), sum(1 for s in stations.values() if s.get('via_only'))))

    # ---- trains (no Thruway buses: Nos. 3000 and up)
    stops = json.load(open(os.path.join(studio, 'map_data', 'train_stops.json')))
    trains = {}
    dropped = Counter()
    for t, seqs in stops.items():
        if not (t.isdigit() and int(t) < 3000):
            continue
        pats = []
        for s in seqs:
            s2 = [c for c in s if c in stations]
            dropped.update(c for c in s if c not in stations)
            if len(s2) >= 2 and s2 not in pats:
                pats.append(s2)
        if pats:
            trains[t] = {'name': M.train_name(t) or '', 'p': pats}
    for r in read_rows(os.path.join(out, 'rules', 'extra_trains.csv')):
        t = (r.get('train') or '').strip()
        seq = [c for c in (r.get('stops') or '').upper().split() if c]
        bad = [c for c in seq if c not in stations]
        if bad:
            print('  extra train %s: no coordinates for %s (add them to rules/extra_stations.csv)' % (t, bad))
        seq = [c for c in seq if c in stations]
        if not t or len(seq) < 2:
            continue
        tr = trains.setdefault(t, {'name': '', 'p': []})
        if r.get('name'):
            tr['name'] = r['name'].strip()
        if seq not in tr['p']:
            tr['p'].append(seq)
    for r in read_rows(os.path.join(out, 'rules', 'via_trains.csv')):
        seq = [alias.get(c, c) for c in (r.get('stops') or '').split()]
        seq = [c for c in seq if c in stations]
        if len(seq) < 2:
            continue
        tr = trains.setdefault(r['train'].strip(), {'name': r['name'].strip(), 'p': [], 'op': 'VIA'})
        if seq not in tr['p']:
            tr['p'].append(seq)
    print('trains: %d (stops dropped, no coordinates: %s)' % (len(trains), dict(dropped)))

    # ---- route every hop between consecutive stops
    w = net.weights(True, {'AMTK'})
    # VIA: track marked for VIA (NARN PASSNGR V) or Amtrak counts as passenger track
    w_via = []
    for at in net.attrs:
        f = 1.0
        if at[0] in ('X', 'F'):
            f *= 6
        elif at[0] in ('Y', 'I', 'S'):
            f *= 1.3 if at[1] in ('V', 'A', 'B') else 4
        if at[1] not in ('V', 'A', 'B'):
            f *= 2.5
        w_via.append(f)

    def via_snap(lon, lat):
        best = None
        cx, cy = int(lon // net.cell), int(lat // net.cell)
        for rr in range(0, 6):
            for i in range(cx - rr, cx + rr + 1):
                for j in range(cy - rr, cy + rr + 1):
                    if max(abs(i - cx), abs(j - cy)) != rr:
                        continue
                    for e, k in net.grid.get((i, j), ()):
                        x, y = net.gxy[2 * k] / net.q, net.gxy[2 * k + 1] / net.q
                        d = hav(lon, lat, x, y) + (0 if net.attrs[net.eat[e]][1] in ('V', 'A', 'B') else 1.5)
                        if best is None or d < best[0]:
                            best = (d, e, k)
            if best is not None and best[0] < (rr - 1) * net.cell * 50:
                break
        if best is None:
            return None
        _, e, k = best
        g = net.geom(e)
        seg = [hav(*g[i], *g[i + 1]) for i in range(len(g) - 1)]
        tot = sum(seg) or 1.0
        kl = k - net.goff[e]
        return e, sum(seg[:kl]) / tot, kl, hav(lon, lat, *g[kl])

    snaps = {}
    pairs = set()
    pair_ops = defaultdict(set)
    code_ops = defaultdict(set)
    for t in trains.values():
        op = t.get('op', 'Amtrak')
        for s in t['p']:
            pairs.update(zip(s, s[1:]))
            for pr in zip(s, s[1:]):
                pair_ops[pr].add(op)
            for c in s:
                code_ops[c].add(op)
    used_codes = sorted({c for p in pairs for c in p})
    for c in used_codes:
        if code_ops[c] == {'VIA'}:
            snaps[c] = via_snap(stations[c]['lon'], stations[c]['lat'])
        else:
            snaps[c] = net.snap(stations[c]['lon'], stations[c]['lat'], True)
    trav = {}            # (a, b) -> [(edge, i0, i1)]
    problems = []

    def locate(e, piece):
        g = net.geom(e)
        n = len(piece)
        starts = [i for i, p in enumerate(g) if p == piece[0]]
        for i0 in starts:
            if i0 + n - 1 < len(g) and g[i0:i0 + n] == piece:
                return i0, i0 + n - 1
            if i0 - n + 1 >= 0 and list(reversed(g[i0 - n + 1:i0 + 1])) == piece:
                return i0, i0 - n + 1
        return None

    steer = defaultdict(list)       # hop -> [(owner key to avoid, box)]
    for r in read_rows(os.path.join(out, 'rules', 'hop_steer.csv')):
        if r.get('hop') and r.get('avoid'):
            steer[r['hop'].strip().upper()].append(('/'.join(sorted(x for x in r['avoid'].split('/') if x)), parse_box(r.get('box'))))

    def emul_for(rules):
        if not rules:
            return None
        out_ = {}
        for e in range(len(net.eu)):
            at = net.attrs[net.eat[e]]
            k = '/'.join(sorted(at[3] if len(at) > 3 and at[3] else at[2]))
            for ok, box in rules:
                if k == ok:
                    if box:
                        g = net.geom(e)
                        if not in_box(box, g[len(g) // 2]):
                            continue
                    out_[e] = 8.0
        return out_

    for a, b in sorted(pairs):
        sa, sb = snaps.get(a), snaps.get(b)
        if sa is None or sb is None:
            problems.append('%s-%s: a station is not near any track' % (a, b))
            continue
        res = net.path(sa, sb, w if 'Amtrak' in pair_ops[(a, b)] else w_via, emul_for(steer.get('%s-%s' % (a, b))), with_edges=True)
        if res is None:
            problems.append('%s-%s: no path' % (a, b))
            continue
        steps = []
        for e, mi, piece in res[2]:
            if len(piece) < 2:
                continue
            loc = locate(e, piece)
            if loc is None:
                problems.append('%s-%s: could not place a piece of edge %d' % (a, b, e))
                continue
            if loc[0] != loc[1]:
                steps.append((e, loc[0], loc[1]))
        trav[(a, b)] = steps
    print('hops: %d routed, %d problems (%.1fs)' % (len(trav), len(problems), time.time() - t0))

    # ---- extra track (detours, old routes)
    extra = []
    for r in read_rows(os.path.join(out, 'rules', 'extra_track.csv')):
        extra.append(('/'.join(sorted(x for x in r['owner'].split('/') if x)), (r['line'] or '').strip().upper(),
                      parse_box(r.get('box'))))
    owner_key = lambda e: '/'.join(sorted(net.attrs[net.eat[e]][3] if len(net.attrs[net.eat[e]]) > 3 and net.attrs[net.eat[e]][3] else net.attrs[net.eat[e]][2]))
    line_of = lambda e: (net.attrs[net.eat[e]][4] if len(net.attrs[net.eat[e]]) > 4 and net.attrs[net.eat[e]][4] else '').upper()
    extra_edges = set()
    if extra:
        for e in range(len(net.eu)):
            if net.attrs[net.eat[e]][0] in ('F',):
                continue
            k, ln = owner_key(e), line_of(e)
            for ok, rl, box in extra:
                if (not ok or ok == k) and line_matches(ln, rl):
                    g = net.geom(e)
                    if in_box(box, g[len(g) // 2]):
                        extra_edges.add(e)
                        break
    print('extra track edges: %d' % len(extra_edges))

    # ---- split edges at stations -> segments
    splits = defaultdict(set)
    used_edges = set(extra_edges)
    for steps in trav.values():
        for e, i0, i1 in steps:
            used_edges.add(e)
            splits[e].update((i0, i1))
    # every other station with coordinates: the nearest point of the kept track (within 2 miles), split there
    cell = 0.05
    grid = defaultdict(list)
    for e in used_edges:
        for k, (x, y) in enumerate(net.geom(e)):
            grid[(int(x // cell), int(y // cell))].append((e, k, x, y))
    placed = {}            # code -> (edge, vertex)
    unplaced = []
    for c, st in stations.items():
        if c in snaps and snaps[c] is not None and snaps[c][0] in used_edges:
            placed[c] = (snaps[c][0], snaps[c][2])
            continue
        lon, lat = st['lon'], st['lat']
        cx, cy = int(lon // cell), int(lat // cell)
        best = None
        for i in range(cx - 2, cx + 3):
            for j in range(cy - 2, cy + 3):
                for e, k, x, y in grid.get((i, j), ()):
                    d = hav(lon, lat, x, y)
                    if best is None or d < best[0]:
                        best = (d, e, k)
        if best and best[0] <= 2.0:
            placed[c] = (best[1], best[2])
            splits[best[1]].add(best[2])
        else:
            unplaced.append((c, st['name'], st['state'], round(best[0], 1) if best else None))
    print('stations placed on Amtrak track: %d; not placed: %s' % (len(placed), unplaced))
    node_ids = {}

    def nid(key):
        if key not in node_ids:
            node_ids[key] = len(node_ids)
        return node_ids[key]

    seg_of = {}          # (edge, i, j) -> segment index, i < j consecutive split points
    segs = []
    for e in sorted(used_edges):
        g = net.geom(e)
        last = len(g) - 1
        cuts = sorted({0, last} | {k for k in splits.get(e, ()) if 0 < k < last})
        for i, j in zip(cuts, cuts[1:]):
            na = nid(('n', net.eu[e])) if i == 0 else nid(('s', e, i))
            nb = nid(('n', net.ev[e])) if j == last else nid(('s', e, j))
            seg_of[(e, i, j)] = len(segs)
            segs.append({'e': e, 'i': i, 'j': j, 'a': na, 'b': nb, 'pts': g[i:j + 1]})

    def seg_run(e, i0, i1):
        g_last = net.goff[e + 1] - net.goff[e] - 1
        cuts = sorted({0, g_last} | {k for k in splits.get(e, ()) if 0 < k < g_last})
        lo, hi = min(i0, i1), max(i0, i1)
        ids = [seg_of[(e, i, j)] for i, j in zip(cuts, cuts[1:]) if i >= lo and j <= hi]
        if i0 <= i1:
            return ids
        return [~s for s in reversed(ids)]

    hops = {}
    seg_ops = defaultdict(int)
    for (a, b), steps in trav.items():
        run = []
        for e, i0, i1 in steps:
            run.extend(seg_run(e, i0, i1))
        hops['%s-%s' % (a, b)] = run
        bits = (1 if 'Amtrak' in pair_ops[(a, b)] else 0) | (2 if 'VIA' in pair_ops[(a, b)] else 0)
        for sv in run:
            seg_ops[sv if sv >= 0 else ~sv] |= bits

    # ---- flags: Log Studio rules, then big-box rules, then inference
    rules = []
    for r in read_rows(os.path.join(out, 'rules', 'flag_rules.csv')):
        if not r.get('flag'):
            continue
        rules.append({'flag': r['flag'].strip(), 'owner': '/'.join(sorted(x for x in (r.get('owner') or '').split('/') if x)),
                      'line': (r.get('line') or '').strip().upper(), 'box': parse_box(r.get('box')),
                      'certainty': (r.get('certainty') or 'likely').strip(), 'override': (r.get('override') or '').strip() == '1',
                      'note': r.get('note') or '', 'hits': 0.0})
    cert_rank = {'sure': 0, 'likely': 1, 'inferred': 2, 'guess': 3, 'unknown': 4}
    for s in segs:
        e = s['e']
        s['owner'] = owner_key(e) or '?'
        s['line'] = title_line(line_of(e))
        s['miles'] = line_miles(s['pts'])
        mid = s['pts'][len(s['pts']) // 2]
        code = codes[fl[e]]
        src, cert = '', 'unknown'
        if code:
            ri = M._flag_rule[e]
            row = rule_rows[ri - 1] if ri else {}
            c = (row.get('certainty') or '').strip().lower() if row else ''
            src = 'studio' if M._flag_src[e] in (1, 4) else 'studio-inferred'
            cert = 'sure' if c == 'sure' else ('guess' if c == 'guess' else 'likely')
            if M._flag_src[e] in (2, 3):
                cert = 'inferred'
        for r in rules:
            if code and not r['override']:
                break
            if r['owner'] and r['owner'] != s['owner']:
                continue
            if not line_matches(line_of(e), r['line']):
                continue
            if not in_box(r['box'], mid):
                continue
            code, src, cert = r['flag'], 'box', r['certainty'] if r['certainty'] in cert_rank else 'likely'
            r['hits'] += s['miles']
            break
        s['flag'], s['src'], s['cert'] = code, src, cert
    # inference: a run of unknown segments whose every outside neighbour carries one flag takes it
    adj = defaultdict(list)
    for k, s in enumerate(segs):
        adj[s['a']].append(k)
        adj[s['b']].append(k)
    seen = set()
    inferred = 0.0
    for k0, s0 in enumerate(segs):
        if s0['flag'] or k0 in seen:
            continue
        comp, stack = [], [k0]
        seen.add(k0)
        while stack:
            k = stack.pop()
            comp.append(k)
            for n in (segs[k]['a'], segs[k]['b']):
                for m in adj[n]:
                    if m not in seen and not segs[m]['flag']:
                        seen.add(m)
                        stack.append(m)
        touch = defaultdict(float)
        for k in comp:
            for n in (segs[k]['a'], segs[k]['b']):
                for m in adj[n]:
                    if segs[m]['flag']:
                        touch[segs[m]['flag']] += segs[m]['miles']
        miles = sum(segs[k]['miles'] for k in comp)
        if len(touch) == 1 and miles < 25:
            f = next(iter(touch))
            for k in comp:
                segs[k].update(flag=f, src='inferred', cert='inferred')
            inferred += miles

    # ---- write
    os.makedirs(os.path.join(out, 'network'), exist_ok=True)
    owners = sorted({s['owner'] for s in segs})
    lines = sorted({s['line'] for s in segs})
    flags = sorted({s['flag'] for s in segs})
    srcs = ['', 'studio', 'studio-inferred', 'box', 'inferred']
    certs = ['sure', 'likely', 'inferred', 'guess', 'unknown']
    oi = {o: i for i, o in enumerate(owners)}
    li = {o: i for i, o in enumerate(lines)}
    fi = {o: i for i, o in enumerate(flags)}
    rows = []
    for k, s in enumerate(segs):
        pts = simplify(s['pts'], args.tol)
        rows.append([encode(pts), round(s['miles'], 3), oi[s['owner']], li[s['line']], fi[s['flag']],
                     certs.index(s['cert']), srcs.index(s['src']), s['a'], s['b'], seg_ops.get(k, 0)])
    station_node = {}
    for c, (e, k) in placed.items():
        g_last = net.goff[e + 1] - net.goff[e] - 1
        if k == 0:
            nd = node_ids.get(('n', net.eu[e]))
        elif k == g_last:
            nd = node_ids.get(('n', net.ev[e]))
        else:
            nd = node_ids.get(('s', e, k))
        if nd is not None:
            station_node[c] = nd
    meta = {'format': NET_FORMAT, 'built': time.strftime('%Y-%m-%d %H:%M'),
            'source': 'NARN rail network (USDOT/FRA, public domain) via Log Studio; Amtrak GTFS stopping patterns',
            'flag_basis': 'fallen flags as of about 1950'}
    seg_doc = {'meta': meta, 'owners': owners, 'lines': lines, 'flags': flags, 'certainty': certs, 'sources': srcs,
               'columns': ['polyline', 'miles', 'owner', 'line', 'flag', 'certainty', 'source', 'node_a', 'node_b', 'operators (1 Amtrak, 2 VIA)'],
               'segments': rows, 'station_nodes': station_node}
    dump = lambda name, obj: json.dump(obj, open(os.path.join(out, 'network', name), 'w'), separators=(',', ':'))
    dump('segments.json', seg_doc)
    dump('hops.json', {'meta': meta, 'hops': hops})
    st_out = []
    for c in sorted(stations):
        if c not in station_node:
            continue
        st = {k: v for k, v in stations[c].items() if k != 'via_only'}
        ops = code_ops.get(c) or ({'VIA'} if stations[c].get('via_only') else {'Amtrak'})
        st['ops'] = (1 if 'Amtrak' in ops else 0) | (2 if 'VIA' in ops else 0)
        st_out.append(st)
    dump('stations.json', {'meta': meta, 'stations': st_out})
    dump('trains.json', {'meta': meta, 'trains': trains})

    # railroads: names + colours
    def mark_name(k):
        return ' & '.join(lm.MARK_NAMES.get(m, m) for m in k.split('/'))
    own_miles = Counter()
    flag_miles = Counter()
    for s in segs:
        own_miles[s['owner']] += s['miles']
        flag_miles[s['flag']] += s['miles']
    ocol = lm.rail_colours([k for k, _ in own_miles.most_common()])
    extra_names = {'T&P': 'Texas & Pacific', 'SP&S': 'Spokane, Portland & Seattle', 'FW&D': 'Fort Worth & Denver City',
                   'JT': 'Jacksonville Terminal', 'TRRA': 'Terminal Railroad Association of St. Louis',
                   'NOPB': 'New Orleans Public Belt', 'KCT': 'Kansas City Terminal', 'GM&O': 'Gulf, Mobile & Ohio',
                   'WP': 'Western Pacific', 'ACR': 'Algoma Central', 'TTR': 'Toronto Terminals Railway'}
    extra_legend = {'T&P': 'Texas & Pacific', 'SP&S': 'SP&S', 'FW&D': 'Fort Worth & Denver', 'GM&O': 'GM&O',
                    'JT': 'Jacksonville Terminal', 'TRRA': 'TRRA', 'NOPB': 'Public Belt',
                    'WP': 'Western Pacific', 'ACR': 'Algoma Central', 'TTR': 'Toronto Terminals Railway'}
    fcodes = [k for k, _ in flag_miles.most_common() if k]
    fcol = lm.flag_colours(fcodes)
    fixed_more = {'SP': '#B5651D', 'ATSF': '#C8102E', 'MP': '#1F4E9C', 'IC': '#2E8B57', 'SAL': '#3F8F3F',
                  'T&P': '#5B7FC0', 'SP&S': '#7A9A3A', 'WP': '#8E8E8E', 'GM&O': '#B03A2E', 'L&N': '#2B4C7E',
                  'GTW': '#3A5DAE', 'CN': '#D41C24', 'CP': '#7D1B3A', 'MKT': '#2F8F8F', 'KCS': '#C9A227'}
    for k in fcodes:
        if k in fixed_more and k not in lm.FLAG_FIXED:
            fcol[k] = fixed_more[k]
    rr = {'owners': {k: {'name': mark_name(k), 'colour': ocol[k], 'miles': round(own_miles[k], 1)} for k in owners},
          'flags': {k: {'name': lm.FLAG_NAMES.get(k) or extra_names.get(k, k),
                        'legend': lm.FLAG_LEGEND.get(k) or extra_legend.get(k, k),
                        'colour': fcol.get(k, lm.FLAG_UNKNOWN), 'miles': round(flag_miles[k], 1)} for k in fcodes},
          'unknown_colour': lm.FLAG_UNKNOWN}
    dump('railroads.json', rr)

    # basemap
    with gzip.open(os.path.join(studio, 'map_data', 'basemap.pkl.gz'), 'rb') as f:
        bm = pickle.load(f)
    q = bm['q']
    base = {}
    tolb = {'land': 0.004, 'lakes': 0.004, 'states': 0.01, 'borders': 0.01}
    for key in ('land', 'lakes', 'states', 'borders'):
        items = []
        for arr in bm.get(key, []):
            pts = [(arr[i] / q, arr[i + 1] / q) for i in range(0, len(arr) - 1, 2)]
            if not pts:
                continue
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            if max(xs) < -170 or min(xs) > -50 or max(ys) < 14 or min(ys) > 62:
                continue
            sp = simplify(pts, tolb[key])
            if len(sp) >= 2:
                items.append(encode(sp))
        base[key] = items
    base['source'] = bm.get('source', 'Natural Earth')
    dump('basemap.json', base)

    # coverage report
    tot = sum(s['miles'] for s in segs)
    by_cert = Counter()
    by_src = Counter()
    for s in segs:
        by_cert[s['cert'] if s['flag'] else 'unknown'] += s['miles']
        by_src[s['src'] or 'none'] += s['miles']
    unk = defaultdict(lambda: [0.0, None])
    for s in segs:
        if not s['flag']:
            u = unk[(s['owner'], s['line'])]
            u[0] += s['miles']
            u[1] = s['pts'][len(s['pts']) // 2]
    rep = ['# Fallen-flag coverage of the Amtrak network', '',
           'Built %s from Log Studio\'s track data. %d segments, %.0f miles of track (%.0f miles of it extra track from rules/extra_track.csv).' % (
               meta['built'], len(segs), tot, sum(s['miles'] for s in segs if s['e'] in extra_edges and s['e'] not in splits)), '',
           '| Certainty | Miles | Share |', '|---|---:|---:|']
    for c in certs:
        if by_cert[c]:
            rep.append('| %s | %.0f | %.1f%% |' % (c, by_cert[c], 100 * by_cert[c] / tot))
    am = sum(s['miles'] for k, s in enumerate(segs) if seg_ops.get(k, 0) & 1)
    vm = sum(s['miles'] for k, s in enumerate(segs) if seg_ops.get(k, 0) & 2)
    rep += ['', 'Amtrak uses %.0f miles of it, VIA Rail %.0f.' % (am, vm)]
    rep += ['', '| Where the flag came from | Miles |', '|---|---:|']
    for k, v in by_src.most_common():
        rep.append('| %s | %.0f |' % ({'studio': "Log Studio's rules", 'studio-inferred': "Log Studio's inference (links, yards)",
                                         'box': 'rules/flag_rules.csv', 'inferred': 'neighbour inference here',
                                         'none': 'not identified'}.get(k, k), v))
    rep += ['', '## Miles by fallen flag', '', '| Flag | Railroad | Miles |', '|---|---|---:|']
    for k, v in flag_miles.most_common():
        if k:
            rep.append('| %s | %s | %.0f |' % (k, rr['flags'][k]['name'], v))
    rep += ['', '## Box rules and the miles each one set', '', '| Flag | Owner | Line | Box | Miles |', '|---|---|---|---|---:|']
    for r in rules:
        rep.append('| %s | %s | %s | %s | %.1f |' % (r['flag'], r['owner'] or 'any', r['line'] or 'any',
                                                    ' '.join('%g' % v for v in r['box']) if r['box'] else '', r['hits']))
    rep += ['', '## Still unknown (owner, line, a point on it)', '']
    if unk:
        rep += ['| Miles | Owner | Line | Lon, lat |', '|---:|---|---|---|']
        for (o, ln), (mi, pt) in sorted(unk.items(), key=lambda kv: -kv[1][0]):
            rep.append('| %.1f | %s | %s | %.4f, %.4f |' % (mi, o, ln or '(unnamed)', pt[0], pt[1]))
    else:
        rep.append('Nothing: every Amtrak segment has a flag.')
    rep += ['', '## Stations', '', '%d stations are on the network. Not placed (no Amtrak track within 2 miles, or no coordinates):' % len(station_node), '']
    rep += ['- %s %s, %s (%s)' % (c, n, stt, ('%s mi from track' % d) if d is not None else 'nothing near') for c, n, stt, d in unplaced] or ['- none']
    nocoord = sorted(r['code'] for r in lk._STATIONS if not (r.get('lat') and r.get('lon')) and r['code'] not in stations)
    if nocoord:
        rep += ['- No coordinates in stations.csv or rules/extra_stations.csv: ' + ', '.join(nocoord)]
    if problems:
        rep += ['', '## Routing problems', ''] + ['- ' + p for p in problems]
    open(os.path.join(out, 'network', 'coverage.md'), 'w').write('\n'.join(rep) + '\n')
    print('segments: %d, %.0f mi; certainty %s; unknown %.1f mi; inferred here %.1f mi (%.1fs)' % (
        len(segs), tot, {k: round(v) for k, v in by_cert.items()}, by_cert['unknown'], inferred, time.time() - t0))
    for fn in ('segments.json', 'hops.json', 'stations.json', 'trains.json', 'railroads.json', 'basemap.json'):
        print('  network/%s %.0f KB' % (fn, os.path.getsize(os.path.join(out, 'network', fn)) / 1024))


if __name__ == '__main__':
    main()

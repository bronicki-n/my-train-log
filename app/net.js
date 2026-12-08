// The Amtrak network: segments (locked owner + fallen flag), hops between stations, trains, and routing.

export function decodePolyline(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += d; else lon += d;
    }
    out.push([lat / 1e5, lon / 1e5]);
  }
  return out;
}

class Heap {
  constructor() { this.a = []; }
  push(k, v) {
    const a = this.a; a.push([k, v]);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

export class Network {
  constructor({ segments, hops, stations, trains, railroads }) {
    const S = segments;
    this.meta = S.meta;
    this.owners = S.owners; this.lines = S.lines; this.flags = S.flags;
    this.certainty = S.certainty; this.sources = S.sources;
    this.segs = S.segments.map(r => ({
      enc: r[0], mi: r[1], owner: S.owners[r[2]], line: S.lines[r[3]], flag: S.flags[r[4]],
      cert: S.certainty[r[5]], src: S.sources[r[6]], a: r[7], b: r[8], ops: r[9] || 1, _pts: null,
    }));
    this.stationNode = S.station_nodes;
    this.hops = hops.hops;
    this.stations = {};
    this.alias = {};
    for (const s of stations.stations) {
      this.stations[s.code] = s;
      for (const a of s.aliases || []) this.alias[a] = s.code;
    }
    this.trains = trains.trains;
    this.rr = railroads;
    this.adj = new Map();
    this.segs.forEach((s, i) => {
      if (!this.adj.has(s.a)) this.adj.set(s.a, []);
      if (!this.adj.has(s.b)) this.adj.set(s.b, []);
      this.adj.get(s.a).push([i, s.b]);
      this.adj.get(s.b).push([~i, s.a]);
    });
    this._cache = new Map();
    // train names -> numbers, for typing a name
    this.trainNames = {};
    for (const [n, t] of Object.entries(this.trains)) {
      if (!t.name) continue;
      (this.trainNames[t.name] = this.trainNames[t.name] || []).push(n);
    }
  }

  pts(i) {
    const s = this.segs[i];
    if (!s._pts) s._pts = decodePolyline(s.enc);
    return s._pts;
  }

  /** Station code for a typed code (Amtrak's, or VIA's 4-letter one: TRTO -> TWO). */
  code(c) {
    c = String(c || '').trim().toUpperCase();
    return this.stations[c] ? c : (this.alias[c] || '');
  }

  /** Miles of track each railway uses: {1: Amtrak, 2: VIA}. */
  networkMiles(bit) {
    return this.segs.reduce((t, s) => t + (s.ops & bit ? s.mi : 0), 0);
  }

  trainName(num) {
    const t = this.trains[String(num || '').trim()];
    return t ? t.name : '';
  }

  /** A stopping pattern as one run of track: {segs, nodes} (nodes[k] is where segs[k] starts). */
  patternRun(p) {
    this._runs = this._runs || new Map();
    const key = p.join(' ');
    if (this._runs.has(key)) return this._runs.get(key);
    const segs = [], nodes = [this.stationNode[p[0]]];
    for (let k = 0; k < p.length - 1; k++) {
      for (const sv of this.hops[`${p[k]}-${p[k + 1]}`] || []) {
        const s = this.segs[sv < 0 ? ~sv : sv];
        segs.push(sv);
        nodes.push(sv < 0 ? s.a : s.b);
      }
    }
    const run = { segs, nodes };
    this._runs.set(key, run);
    return run;
  }

  /** Stations at each node, for stations a train passes without a timetabled stop. */
  nodeStations() {
    if (!this._nodeSt) {
      this._nodeSt = new Map();
      for (const [c, n] of Object.entries(this.stationNode)) {
        if (!this._nodeSt.has(n)) this._nodeSt.set(n, []);
        this._nodeSt.get(n).push(c);
      }
    }
    return this._nodeSt;
  }

  /** Stations along a train's route, its timetabled stops first in order, then any it passes. */
  trainStops(num) {
    const t = this.trains[String(num || '').trim()];
    if (!t) return [];
    const seen = new Set(), out = [];
    const ns = this.nodeStations();
    for (const p of [...t.p].sort((a, b) => b.length - a.length)) {
      for (const n of this.patternRun(p).nodes) for (const c of ns.get(n) || []) if (!seen.has(c)) { seen.add(c); out.push(c); }
    }
    return out;
  }

  stationLabel(code) {
    const s = this.stations[code];
    return s ? `${s.city || s.name}, ${s.state}` : code;
  }

  stationName(code) {
    const s = this.stations[code];
    if (!s) return code;
    return s.name && s.name !== s.city ? `${s.name} (${s.city}, ${s.state})` : `${s.city}, ${s.state}`;
  }

  shortest(fromNode, toNode) {
    if (fromNode === toNode) return [];
    const dist = new Map([[fromNode, 0]]), prev = new Map();
    const h = new Heap(); h.push(0, fromNode);
    const done = new Set();
    while (h.size) {
      const [d, n] = h.pop();
      if (done.has(n)) continue;
      done.add(n);
      if (n === toNode) break;
      for (const [sv, m] of this.adj.get(n) || []) {
        if (done.has(m)) continue;
        const nd = d + this.segs[sv < 0 ? ~sv : sv].mi;
        if (nd < (dist.has(m) ? dist.get(m) : Infinity)) { dist.set(m, nd); prev.set(m, [n, sv]); h.push(nd, m); }
      }
    }
    if (!done.has(toNode)) return null;
    const run = [];
    for (let n = toNode; n !== fromNode;) { const [p, sv] = prev.get(n); run.push(sv); n = p; }
    return run.reverse();
  }

  /** A leg's route: {segs: signed segment ids, miles, ok, method, problems}. */
  route(leg) {
    const via = parseVia(leg.via);
    const key = [leg.train, leg.from, leg.to, via.join(',')].join('|');
    if (this._cache.has(key)) return this._cache.get(key);
    const r = this._route(String(leg.train || '').trim(), leg.from, leg.to, via);
    r.miles = r.segs.reduce((t, sv) => t + this.segs[sv < 0 ? ~sv : sv].mi, 0);
    this._cache.set(key, r);
    return r;
  }

  _route(train, from, to, via) {
    const problems = [];
    if (!this.stations[from] || !this.stations[to]) {
      return { segs: [], ok: false, method: 'none', problems: ['Pick both stations from the list.'] };
    }
    if (!via.length) {
      const t = this.trains[train];
      if (t) {
        const fn = this.stationNode[from], tn = this.stationNode[to];
        for (const p of t.p) {
          const run = this.patternRun(p);
          const i = run.nodes.indexOf(fn), j = i >= 0 ? run.nodes.indexOf(tn, i + 1) : -1;
          if (i >= 0 && j > i) return { segs: run.segs.slice(i, j), ok: true, method: 'timetable', problems };
        }
        const sister = this._sisterRoute(train, from, to);
        if (sister) return sister;
        problems.push(`No. ${train} doesn't run from ${from} to ${to} in today's timetable, so this is the shortest way over Amtrak track.`);
      }
    }
    const pts = [from, ...via, to];
    const segs = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const a = this.stationNode[pts[k]], b = this.stationNode[pts[k + 1]];
      if (a === undefined || !this.stations[pts[k]]) { problems.push(`${pts[k]} isn't a station on the network.`); return { segs: [], ok: false, method: 'none', problems }; }
      if (b === undefined || !this.stations[pts[k + 1]]) { problems.push(`${pts[k + 1]} isn't a station on the network.`); return { segs: [], ok: false, method: 'none', problems }; }
      const run = this.shortest(a, b);
      if (run === null) { problems.push(`No Amtrak track joins ${pts[k]} and ${pts[k + 1]}.`); return { segs: [], ok: false, method: 'none', problems }; }
      segs.push(...run);
    }
    return { segs, ok: true, method: via.length ? 'via' : 'shortest', problems };
  }

  /** True when the train's own timetable runs from one station to the other (no sister train needed). */
  direct(train, from, to) {
    const t = this.trains[String(train || '').trim()];
    if (!t) return false;
    const fn = this.stationNode[from], tn = this.stationNode[to];
    return t.p.some(p => { const n = this.patternRun(p).nodes, i = n.indexOf(fn); return i >= 0 && n.indexOf(tn, i + 1) > i; });
  }

  /** Trains with the same name (No. 4 for No. 3, No. 27 after No. 7): the cheapest chain of their stops. */
  _sisterRoute(train, from, to) {
    const name = this.trainName(train);
    const nums = name ? (this.trainNames[name] || []) : [];
    if (nums.length < 2) return null;
    const next = new Map();
    for (const n of nums) for (const p of this.trains[n].p) for (let k = 0; k < p.length - 1; k++) {
      const hop = this.hops[`${p[k]}-${p[k + 1]}`];
      if (!hop) continue;
      if (!next.has(p[k])) next.set(p[k], []);
      next.get(p[k]).push([p[k + 1], hop.reduce((t, sv) => t + this.segs[sv < 0 ? ~sv : sv].mi, 0), n]);
    }
    const dist = new Map([[from, 0]]), prev = new Map(), h = new Heap(), done = new Set();
    h.push(0, from);
    while (h.size) {
      const [d, c] = h.pop();
      if (done.has(c)) continue;
      done.add(c);
      if (c === to) break;
      for (const [m, mi, n] of next.get(c) || []) {
        if (d + mi < (dist.has(m) ? dist.get(m) : Infinity)) { dist.set(m, d + mi); prev.set(m, [c, n]); h.push(d + mi, m); }
      }
    }
    if (!done.has(to)) return null;
    const chain = [], used = new Set();
    for (let c = to; c !== from;) { const [p, n] = prev.get(c); chain.push([p, c]); used.add(n); c = p; }
    const segs = [];
    for (const [a, b] of chain.reverse()) segs.push(...this.hops[`${a}-${b}`]);
    const others = [...used].filter(n => n !== String(train)).sort((a, b) => a - b);
    return { segs, ok: true, method: 'timetable', problems: [], note: others.length ? `Using the timetable of No. ${others.join(' and No. ')} too.` : '' };
  }

  /** Miles by owner and by flag over a list of signed segment ids. */
  breakdown(segIds) {
    const own = {}, flag = {};
    for (const sv of segIds) {
      const s = this.segs[sv < 0 ? ~sv : sv];
      own[s.owner] = (own[s.owner] || 0) + s.mi;
      flag[s.flag] = (flag[s.flag] || 0) + s.mi;
    }
    return { owners: sortMiles(own), flags: sortMiles(flag) };
  }

  ownerName(k) { return (this.rr.owners[k] || {}).name || k; }
  ownerColour(k) { return (this.rr.owners[k] || {}).colour || '#888'; }
  flagName(k) { return k ? ((this.rr.flags[k] || {}).name || k) : 'Not identified'; }
  flagLegend(k) { return k ? ((this.rr.flags[k] || {}).legend || k) : 'Not identified'; }
  flagColour(k) { return k ? ((this.rr.flags[k] || {}).colour || '#888') : this.rr.unknown_colour; }
}

export function parseVia(text) {
  return String(text || '').toUpperCase().split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
}

function sortMiles(o) {
  return Object.entries(o).sort((a, b) => b[1] - a[1]);
}

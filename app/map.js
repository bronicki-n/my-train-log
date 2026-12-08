// The map: plain basemap (or OpenStreetMap), the whole Amtrak network faintly, and the legs ridden coloured by
// month, track owner, fallen flag or train name.

import { decodePolyline } from './net.js';

const L = window.L;
export const MODES = [
  ['month', 'Month'], ['owner', 'Track owner'], ['flag', 'Fallen flag'], ['train', 'Train'],
];
// categorical palette for months and trains (validated on the light land colour)
const PALETTE = ['#2457a6', '#d9711c', '#2f8f4e', '#c23b4b', '#7b55a8', '#1b9aa0', '#b8932a', '#8a5a3b',
  '#d4609c', '#4f7f2f', '#5a6fd1', '#9a3f8f', '#3d8fd1', '#a3632c'];

export class TrainMap {
  constructor(el, net, opts = {}) {
    this.net = net;
    this.onPick = opts.onPick || (() => {});
    this.map = L.map(el, { preferCanvas: true, zoomControl: true, attributionControl: true, worldCopyJump: false, minZoom: 3 })
      .setView([39.5, -97], 4);
    this.renderer = L.canvas({ padding: 0.3, tolerance: 6 });
    this.map.createPane('base'); this.map.getPane('base').style.zIndex = 200;
    this.map.createPane('network'); this.map.getPane('network').style.zIndex = 350;
    this.map.createPane('ridden'); this.map.getPane('ridden').style.zIndex = 420;
    this.map.createPane('focus'); this.map.getPane('focus').style.zIndex = 450;
    this.baseRenderer = L.canvas({ pane: 'base', padding: 0.5 });
    this.netRenderer = L.canvas({ pane: 'network', padding: 0.5 });
    this.rideRenderer = L.canvas({ pane: 'ridden', padding: 0.5, tolerance: 8 });
    this.focusRenderer = L.svg({ pane: 'focus' });
    this.map.attributionControl.setPrefix(false);
    this.map.attributionControl.addAttribution('Track: NARN (USDOT/FRA) · Natural Earth');
    this.tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '© OpenStreetMap contributors',
    });
    this.layers = { base: null, network: null, ridden: L.layerGroup().addTo(this.map), focus: L.layerGroup().addTo(this.map) };
    this.hidden = new Set();
    this.map.on('click', e => this._click(e));
  }

  setBasemap(base) {
    if (this.layers.base) return;
    const g = L.layerGroup();
    const land = base.land.map(r => [decodePolyline(r)]), lakes = base.lakes.map(r => [decodePolyline(r)]);
    g.addLayer(L.polygon(land, { renderer: this.baseRenderer, stroke: false, fillColor: '#eef1f2', fillOpacity: 1, interactive: false }));
    g.addLayer(L.polygon(lakes, { renderer: this.baseRenderer, stroke: false, fillColor: '#cfdbe3', fillOpacity: 1, interactive: false }));
    g.addLayer(L.polyline(base.states.map(decodePolyline), { renderer: this.baseRenderer, color: '#c5ced4', weight: 0.8, interactive: false }));
    g.addLayer(L.polyline(base.borders.map(decodePolyline), { renderer: this.baseRenderer, color: '#97a3ad', weight: 1.2, interactive: false }));
    this.layers.base = g.addTo(this.map);
  }

  useTiles(on) {
    if (on) { this.tiles.addTo(this.map); if (this.layers.base) this.map.removeLayer(this.layers.base); }
    else { this.map.removeLayer(this.tiles); if (this.layers.base) this.layers.base.addTo(this.map); }
  }

  showNetwork(on) {
    if (on && !this.layers.network) {
      const lines = this.net.segs.map((_, i) => this.net.pts(i));
      this.layers.network = L.polyline(lines, { renderer: this.netRenderer, color: '#9aa7b1', weight: 1.1, opacity: 0.8, interactive: false });
    }
    if (this.layers.network) on ? this.layers.network.addTo(this.map) : this.map.removeLayer(this.layers.network);
  }

  /** legs: [{leg, route, trainName}] in date order. Returns legend rows [{key, label, colour, miles}]. */
  draw(legs, mode) {
    this.mode = mode;
    this.legs = legs;
    const net = this.net;
    const segCat = new Map();       // segment -> category (latest leg wins for month/train)
    const segLegs = new Map();      // segment -> [leg ids]
    const monthKeys = [], trainMiles = {};
    for (const it of legs) {
      const m = (it.leg.date || '').slice(0, 7);
      if (m && !monthKeys.includes(m)) monthKeys.push(m);
      trainMiles[it.trainName] = (trainMiles[it.trainName] || 0) + it.route.miles;
    }
    monthKeys.sort();
    const trainOrder = Object.entries(trainMiles).sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const catOf = (it, s) => mode === 'owner' ? s.owner : mode === 'flag' ? s.flag : mode === 'month' ? (it.leg.date || '').slice(0, 7) : it.trainName;
    for (const it of legs) {
      for (const sv of it.route.segs) {
        const i = sv < 0 ? ~sv : sv;
        segCat.set(i, catOf(it, net.segs[i]));
        if (!segLegs.has(i)) segLegs.set(i, []);
        const arr = segLegs.get(i);
        if (arr[arr.length - 1] !== it.leg.leg_id) arr.push(it.leg.leg_id);
      }
    }
    this.segLegs = segLegs;
    // legend: miles ridden by category counts every leg (riding a segment twice counts twice)
    const miles = {};
    for (const it of legs) for (const sv of it.route.segs) {
      const s = net.segs[sv < 0 ? ~sv : sv];
      const k = catOf(it, s);
      miles[k] = (miles[k] || 0) + s.mi;
    }
    const colour = k => {
      if (mode === 'owner') return net.ownerColour(k);
      if (mode === 'flag') return net.flagColour(k);
      if (mode === 'month') return PALETTE[monthKeys.indexOf(k) % PALETTE.length];
      return PALETTE[trainOrder.indexOf(k) % PALETTE.length];
    };
    const label = k => {
      if (mode === 'owner') return net.ownerName(k);
      if (mode === 'flag') return net.flagLegend(k);
      if (mode === 'month') return monthLabel(k);
      return k || 'Other trains';
    };
    let keys = Object.keys(miles);
    keys = mode === 'month' ? keys.sort() : keys.sort((a, b) => miles[b] - miles[a]);
    this.legend = keys.map(k => ({ key: k, label: label(k), colour: colour(k), miles: miles[k] }));
    this._colour = colour;
    this.segCat = segCat;
    this._paint();
    return this.legend;
  }

  _paint() {
    this.layers.ridden.clearLayers();
    const by = new Map();
    for (const [i, k] of this.segCat) {
      if (this.hidden.has(k)) continue;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(this.net.pts(i));
    }
    // casing first so crossings read clearly
    const all = [].concat(...by.values());
    if (all.length) this.layers.ridden.addLayer(L.polyline(all, { renderer: this.rideRenderer, color: '#ffffff', weight: 6, opacity: 0.9, interactive: false }));
    for (const row of [...this.legend].reverse()) {
      if (!by.has(row.key)) continue;
      this.layers.ridden.addLayer(L.polyline(by.get(row.key), { renderer: this.rideRenderer, color: row.colour, weight: 3.4, opacity: 1, interactive: false }));
    }
  }

  toggle(key) {
    this.hidden.has(key) ? this.hidden.delete(key) : this.hidden.add(key);
    this._paint();
  }

  resetHidden() { this.hidden.clear(); }

  fitAll() {
    const pts = [];
    for (const i of (this.segCat || new Map()).keys()) { const p = this.net.pts(i); pts.push(p[0], p[p.length - 1]); }
    if (pts.length) this.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 9 });
    else this.map.setView([39.5, -97], 4);
  }

  /** Draw one route on top (a leg being viewed or edited); fit the map to it. */
  focus(segIds, opts = {}) {
    this.layers.focus.clearLayers();
    if (!segIds || !segIds.length) return;
    const lines = segIds.map(sv => this.net.pts(sv < 0 ? ~sv : sv));
    this.layers.focus.addLayer(L.polyline(lines, { renderer: this.focusRenderer, color: '#1f2d3d', weight: 9, opacity: 0.85, interactive: false }));
    if (opts.byFlag) {
      for (const sv of segIds) {
        const s = this.net.segs[sv < 0 ? ~sv : sv];
        this.layers.focus.addLayer(L.polyline(this.net.pts(sv < 0 ? ~sv : sv), { renderer: this.focusRenderer, color: opts.byFlag === 'owner' ? this.net.ownerColour(s.owner) : this.net.flagColour(s.flag), weight: 5, opacity: 1, interactive: false }));
      }
    } else {
      this.layers.focus.addLayer(L.polyline(lines, { renderer: this.focusRenderer, color: '#ffd23f', weight: 4.5, opacity: 1, interactive: false }));
    }
    for (const code of opts.stations || []) {
      const st = this.net.stations[code];
      if (st) this.layers.focus.addLayer(L.circleMarker([st.lat, st.lon], { renderer: this.focusRenderer, radius: 5, color: '#1f2d3d', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(this.net.stationLabel(code)));
    }
    if (opts.fit !== false) {
      const b = L.latLngBounds([].concat(...lines.map(l => [l[0], l[l.length - 1]])));
      this.map.fitBounds(b.pad(0.15), { maxZoom: 10, animate: false });
    }
  }

  clearFocus() { this.layers.focus.clearLayers(); }

  invalidate() { setTimeout(() => this.map.invalidateSize(), 60); }

  _click(e) {
    if (!this.segCat || !this.segCat.size) return;
    const p = this.map.latLngToLayerPoint(e.latlng);
    let best = null;
    for (const i of this.segCat.keys()) {
      const pts = this.net.pts(i);
      for (let k = 0; k < pts.length - 1; k++) {
        const a = this.map.latLngToLayerPoint(pts[k]), b = this.map.latLngToLayerPoint(pts[k + 1]);
        const d = L.LineUtil.pointToSegmentDistance(p, a, b);
        if (!best || d < best.d) best = { d, i };
      }
    }
    if (!best || best.d > 10) return;
    const s = this.net.segs[best.i];
    this.onPick({ seg: s, index: best.i, legs: this.segLegs.get(best.i) || [], latlng: e.latlng });
  }

  popup(latlng, html) {
    L.popup({ maxWidth: 300 }).setLatLng(latlng).setContent(html).openOn(this.map);
  }
}

export function monthLabel(k) {
  if (!k) return 'No date';
  const [y, m] = k.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

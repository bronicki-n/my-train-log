// My Train Log: the page. Views in the left panel, the map on the right.

import { Network, parseVia } from './net.js';
import { TrainMap, MODES, monthLabel } from './map.js';
import * as store from './store.js';
import * as gh from './github.js';

const $ = (sel, el = document) => el.querySelector(sel);
const h = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMi = m => Math.round(m).toLocaleString('en-US');
const isVia = t => /^VIA\b/i.test(String(t || ''));
const opOf = t => (isVia(t) ? 'VIA' : 'Amtrak');
const numOf = t => String(t || '').replace(/^VIA\s*/i, '');
const trainLabel = t => (isVia(t) ? String(t) : `No. ${t}`);
const OP_NAME = { Amtrak: 'Amtrak', VIA: 'VIA Rail' };
const numHtml = (t, cls = 'num') => `<span class="${cls}">${isVia(t) ? '<span class="op">VIA</span>' : ''}${h(numOf(t) || '—')}</span>`;
const pref = (k, d) => { try { const v = localStorage.getItem('mtl.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const setPref = (k, v) => { try { localStorage.setItem('mtl.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } };

const S = {
  view: 'log', sel: null, edit: null, travEdit: null,
  mode: pref('mode', 'month'), tiles: pref('tiles', false), network: pref('network', true),
  filter: { traveler: '', year: '', op: '' }, status: '', statusKind: '', confirmDelete: null,
};

// ------------------------------------------------------------------ loading
async function boot() {
  try {
    S.cfg = await store.fetchJSON('data/config.json');
    const [segments, hops, stations, trains, railroads, basemap, types, series] = await Promise.all([
      store.fetchJSON('network/segments.json'), store.fetchJSON('network/hops.json'), store.fetchJSON('network/stations.json'),
      store.fetchJSON('network/trains.json'), store.fetchJSON('network/railroads.json'), store.fetchJSON('network/basemap.json'),
      store.fetchText('data/equipment_types.csv'), store.fetchText('data/car_series.csv'),
    ]);
    S.net = new Network({ segments, hops, stations, trains, railroads });
    S.types = store.parseCSV(types);
    S.series = store.parseCSV(series).map(r => ({ ...r, first: +r.first, last: +r.last }));
    S.networkMiles = S.net.segs.reduce((t, s) => t + s.mi, 0);
    S.netMiles = { 1: S.net.networkMiles(1), 2: S.net.networkMiles(2) };
    document.title = S.cfg.title || 'My Train Log';
    $('#title').textContent = S.cfg.title || 'My Train Log';
    S.map = new TrainMap($('#map'), S.net, { onPick: pickSegment });
    S.map.setBasemap(basemap);
    S.map.useTiles(S.tiles);
    S.map.showNetwork(S.network);
    const log = await store.loadLog(S.cfg);
    S.base = { legs: log.legs, riders: log.riders, travelers: log.travelers };
    S.source = log.source;
    recompute();
    renderMapControls();
    render();
    S.map.fitAll();
    const ld = $('#loading'); if (ld) ld.remove();
    if (store.pending().length && gh.token()) sync();
  } catch (e) {
    console.error(e);
    $('#panel').innerHTML = `<p class="warn">The log couldn't load: ${h(e.message)}. Reload the page to try again.</p>`;
  }
}

function recompute() {
  const { log } = store.applyOps(S.base, store.pending());
  S.log = log;
  S.travelers = Object.fromEntries(log.travelers.map(t => [t.id, t]));
  const ridersBy = {};
  for (const r of log.riders) (ridersBy[r.leg_id] = ridersBy[r.leg_id] || []).push(r);
  S.items = log.legs.map(leg => ({
    leg, riders: ridersBy[leg.leg_id] || [], route: S.net.route(leg), op: opOf(leg.train),
    trainName: S.net.trainName(leg.train) || (isVia(leg.train) || /^\d+$/.test(leg.train) ? trainLabel(leg.train) : (leg.train || 'Unknown train')),
  }));
  S.years = [...new Set(S.items.map(it => (it.leg.date || '').slice(0, 4)).filter(Boolean))].sort().reverse();
}

function shown() {
  return S.items.filter(it => (!S.filter.year || (it.leg.date || '').startsWith(S.filter.year))
    && (!S.filter.op || it.op === S.filter.op)
    && (!S.filter.traveler || it.riders.some(r => r.traveler === S.filter.traveler)));
}

// ------------------------------------------------------------------ rendering
function render() {
  document.querySelectorAll('#nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === S.view ? 'page' : 'false'));
  renderStatus();
  const p = $('#panel');
  let html;
  if (S.edit) html = viewEditor();
  else if (S.view === 'log' && S.sel) html = viewLeg();
  else html = { log: viewLog, stats: viewStats, travelers: viewTravelers, equipment: viewEquipment, settings: viewSettings }[S.view]();
  p.innerHTML = html;
  p.scrollTop = S._keepScroll && !S.sel && !S.edit ? S._keepScroll : 0;
  if (S.edit) afterEditorRender();
  drawMap();
}

function drawMap() {
  const items = shown();
  const legend = S.map.draw(items, S.mode);
  renderLegend(legend);
  if (S.edit) editorPreview(false);
  else if (S.sel) {
    const it = S.items.find(x => x.leg.leg_id === S.sel);
    if (it) S.map.focus(it.route.segs, { byFlag: S.mode === 'owner' ? 'owner' : 'flag', stations: [it.leg.from, it.leg.to], fit: S._fitSel !== false });
  } else S.map.clearFocus();
}

function renderStatus() {
  const n = store.pending().length;
  const el = $('#sync');
  let text, kind;
  if (S.status) { text = S.status; kind = S.statusKind; }
  else if (n) { text = gh.token() ? `${n} change${n > 1 ? 's' : ''} not sent` : `${n} change${n > 1 ? 's' : ''} kept on this device`; kind = 'warn'; }
  else if (!gh.token()) { text = 'Viewing'; kind = 'quiet'; }
  else { text = 'Saved'; kind = 'ok'; }
  el.textContent = text;
  el.className = 'sync ' + kind;
  el.title = n ? 'Open Settings to send or discard' : '';
}

function filtersHtml() {
  const tv = S.log.travelers.map(t => `<option value="${h(t.id)}" ${S.filter.traveler === t.id ? 'selected' : ''}>${h(t.name)}</option>`).join('');
  const yr = S.years.map(y => `<option ${S.filter.year === y ? 'selected' : ''}>${y}</option>`).join('');
  return `<div class="filters">
    <label>Who <select data-filter="traveler"><option value="">Everyone</option>${tv}</select></label>
    <label>Year <select data-filter="year"><option value="">All years</option>${yr}</select></label>
    <label>Railway <select data-filter="op"><option value="">Both</option>${['Amtrak', 'VIA'].map(o => `<option value="${o}" ${S.filter.op === o ? 'selected' : ''}>${OP_NAME[o]}</option>`).join('')}</select></label>
  </div>`;
}

function uniqueMiles(items, bit = 0) {
  const seen = new Set();
  let mi = 0;
  for (const it of items) for (const sv of it.route.segs) {
    const i = sv < 0 ? ~sv : sv;
    if (!seen.has(i) && (!bit || S.net.segs[i].ops & bit)) { seen.add(i); mi += S.net.segs[i].mi; }
  }
  return mi;
}

/** "12.3% of Amtrak's network, 4.5% of VIA Rail's" for the railways these legs rode. */
function shareText(items) {
  const parts = [];
  for (const [op, bit] of [['Amtrak', 1], ['VIA', 2]]) {
    if (!items.some(it => it.op === op)) continue;
    parts.push(`${(100 * uniqueMiles(items, bit) / S.netMiles[bit]).toFixed(1)}% of ${OP_NAME[op]}'s network`);
  }
  return parts.join(', ');
}

function viewLog() {
  const items = shown();
  const total = items.reduce((t, it) => t + it.route.miles, 0);
  const uniq = uniqueMiles(items);
  let body = '';
  if (!S.items.length) {
    body = `<div class="empty"><p>No legs yet. Log your first ride: the train, where you got on and off, and who came along.</p></div>`;
  } else if (!items.length) {
    body = `<div class="empty"><p>No legs match these filters.</p></div>`;
  } else {
    let month = '';
    const rows = [];
    for (const it of [...items].reverse()) {
      const m = (it.leg.date || '').slice(0, 7);
      if (m !== month) { month = m; rows.push(`<h3 class="month">${h(monthLabel(m))}</h3>`); }
      rows.push(legCard(it));
    }
    body = `<div class="legs">${rows.join('')}</div>`;
  }
  return `<div class="view-head">
      <div class="tally"><span class="big">${fmtMi(total)}</span> miles on ${items.length} leg${items.length === 1 ? '' : 's'}
        <span class="sub">${fmtMi(uniq)} miles of different track${items.length ? `: ${shareText(items)}` : ''}</span></div>
      <button class="primary" data-act="new">Log a leg</button>
    </div>
    ${filtersHtml()}${body}`;
}

function legCard(it) {
  const l = it.leg;
  const who = it.riders.map(r => S.travelers[r.traveler]).filter(Boolean);
  const cars = [...new Set(it.riders.map(r => r.car_type).filter(Boolean))].map(c => typeOf(c)).filter(Boolean);
  return `<button class="leg" data-act="open" data-id="${h(l.leg_id)}">
    ${numHtml(l.train)}
    <span class="body">
      <span class="line1"><span class="tname">${h(it.trainName)}</span><span class="date">${h(fmtDate(l.date))}</span></span>
      <span class="line2">${h(S.net.stationLabel(l.from))} to ${h(S.net.stationLabel(l.to))}<span class="mi">${fmtMi(it.route.miles)} mi</span></span>
      <span class="line3">${who.map(t => `<span class="chip" style="--c:${h(t.colour || '#667')}">${h(t.short || t.name)}</span>`).join('')}
        ${cars.map(t => `<span class="car">${h(t.label)}</span>`).join('')}
        ${l.via ? '<span class="flagged">Detour</span>' : ''}${it.route.ok ? '' : '<span class="flagged">Check route</span>'}</span>
    </span>
  </button>`;
}

function fmtDate(d) {
  if (!d) return '';
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function typeOf(code) { return S.types.find(t => t.code === code); }

function barRows(rows, total, colourOf, labelOf, titleOf) {
  rows = rows.filter(r => r[1] >= 0.5);
  const max = Math.max(1, ...rows.map(r => r[1]));
  return `<div class="bars">${rows.map(([k, v]) => `<div class="bar"><span class="bl" title="${h(titleOf ? titleOf(k) : labelOf(k))}"><i style="background:${h(colourOf(k))}"></i>${h(labelOf(k))}</span>
    <span class="bt"><span style="width:${(100 * v / max).toFixed(1)}%;background:${h(colourOf(k))}"></span></span>
    <span class="bv">${fmtMi(v)} mi${total ? ` <em>${(100 * v / total).toFixed(0)}%</em>` : ''}</span></div>`).join('')}</div>`;
}

function viewLeg() {
  const it = S.items.find(x => x.leg.leg_id === S.sel);
  if (!it) { S.sel = null; return viewLog(); }
  const l = it.leg, r = it.route;
  const bd = S.net.breakdown(r.segs);
  const riders = it.riders.map(rd => {
    const t = S.travelers[rd.traveler];
    const ty = typeOf(rd.car_type);
    return `<tr><td>${t ? `<span class="chip" style="--c:${h(t.colour || '#667')}">${h(t.name)}</span>` : h(rd.traveler)}</td>
      <td>${ty ? `<img class="art" src="${h(ty.art)}" alt="">${h(ty.label)}${rd.generation ? ` ${h(rd.generation)}` : ''}` : '<span class="muted">Not noted</span>'}</td>
      <td>${h(rd.car_number || '')}</td><td>${h([rd.accommodation, rd.room].filter(Boolean).join(' '))}</td></tr>`;
  }).join('');
  const del = S.confirmDelete === l.leg_id
    ? `<button class="danger" data-act="delete-yes" data-id="${h(l.leg_id)}">Delete this leg for good</button><button data-act="delete-no">Keep it</button>`
    : `<button class="ghost" data-act="delete" data-id="${h(l.leg_id)}">Delete</button>`;
  return `<button class="back" data-act="back">All legs</button>
    <div class="leg-head">${numHtml(l.train, 'num big')}<div><h2>${h(it.trainName)}</h2><p>${h(fmtDate(l.date))}</p></div></div>
    <p class="route-line">${h(S.net.stationName(l.from))} to ${h(S.net.stationName(l.to))}</p>
    <div class="facts"><div><span class="big">${fmtMi(r.miles)}</span> miles</div><div><span class="big">${bd.owners.filter(f => f[1] >= 0.5).length}</span> track owner${bd.owners.filter(f => f[1] >= 0.5).length === 1 ? '' : 's'}</div><div><span class="big">${bd.flags.filter(f => f[0] && f[1] >= 0.5).length}</span> fallen flag${bd.flags.filter(f => f[0] && f[1] >= 0.5).length === 1 ? '' : 's'}</div></div>
    ${l.via ? `<p class="note detour">Detour via ${h(parseVia(l.via).map(c => S.net.stationLabel(c)).join(', '))}${l.detour_note ? `: ${h(l.detour_note)}` : ''}</p>` : ''}
    ${r.problems.length ? `<p class="note warn">${h(r.problems.join(' '))}</p>` : ''}
    ${riders ? `<h3>Aboard</h3><table class="riders"><thead><tr><th>Traveler</th><th>Car</th><th>Number</th><th>Room or seat</th></tr></thead><tbody>${riders}</tbody></table>` : ''}
    <h3>Fallen flags</h3>${barRows(bd.flags, r.miles, k => S.net.flagColour(k), k => S.net.flagLegend(k), k => S.net.flagName(k))}
    <h3>Track owners today</h3>${barRows(bd.owners, r.miles, k => S.net.ownerColour(k), k => S.net.ownerName(k))}
    ${l.notes ? `<h3>Notes</h3><p class="notes">${h(l.notes)}</p>` : ''}
    <div class="actions"><button class="primary" data-act="edit" data-id="${h(l.leg_id)}">Edit</button>${del}</div>`;
}

// ------------------------------------------------------------------ the leg editor
function newLeg() {
  const last = S.items[S.items.length - 1];
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const me = S.log.travelers[0];
  return {
    id: 'new-' + Date.now(), isNew: true,
    leg: { date: iso, train: '', from: last ? last.leg.to : '', to: '', via: '', detour_note: '', notes: '' },
    riders: me ? [blankRider(me.id)] : [], detour: false,
  };
}
function blankRider(id) { return { traveler: id, car_type: '', generation: '', car_number: '', accommodation: '', room: '' }; }

function stationOpt(code) { const s = S.net.stations[code]; return s ? `${code} (${s.city}, ${s.state})` : code; }

function resolveStation(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const code = S.net.code(t.split(/[\s(]/)[0]);
  if (code) return code;
  const low = t.toLowerCase();
  const all = Object.values(S.net.stations);
  const hit = all.find(s => `${s.city}, ${s.state}`.toLowerCase() === low) || all.find(s => s.city.toLowerCase() === low)
    || all.find(s => s.name.toLowerCase().startsWith(low)) || all.find(s => s.city.toLowerCase().startsWith(low));
  return hit ? hit.code : '';
}

function resolveTrain(text, from, to) {
  const t = String(text || '').trim();
  const v = /^via\s*(\d+)/i.exec(t);
  if (v) return 'VIA ' + v[1];
  const m = /^(\d+)/.exec(t);
  if (m) return m[1];
  const name = Object.keys(S.net.trainNames).find(n => n.toLowerCase() === t.toLowerCase());
  if (name) {
    const nums = S.net.trainNames[name];
    const ok = from && to ? nums.find(n => S.net.route({ train: n, from, to, via: '' }).method === 'timetable') : null;
    return ok || nums.sort((a, b) => a - b)[0];
  }
  return t;
}

function viewEditor() {
  const e = S.edit, l = e.leg;
  const trains = Object.entries(S.net.trains).sort((a, b) => (isVia(a[0]) - isVia(b[0])) || (numOf(a[0]) - numOf(b[0]))).map(([n, t]) => `<option value="${h(n)} (${h(t.name || 'train')})">`).join('');
  const stops = S.net.trainStops(l.train);
  const stList = (stops.length ? stops : Object.keys(S.net.stations).sort()).map(c => `<option value="${h(stationOpt(c))}">`).join('');
  const allSt = Object.keys(S.net.stations).sort().map(c => `<option value="${h(stationOpt(c))}">`).join('');
  const chips = S.log.travelers.map(t => `<label class="pick"><input type="checkbox" data-trav="${h(t.id)}" ${e.riders.some(r => r.traveler === t.id) ? 'checked' : ''}>
      <span class="chip" style="--c:${h(t.colour || '#667')}">${h(t.name)}</span></label>`).join('');
  return `<button class="back" data-act="cancel">Cancel</button>
    <h2>${e.isNew ? 'Log a leg' : e.id.startsWith('new-') ? 'Edit leg' : `Edit leg ${h(e.id)}`}</h2>
    <form id="legform" autocomplete="off">
      <div class="grid2">
        <label>Date<input type="date" name="date" value="${h(l.date)}" required></label>
        <label>Train<input name="train" list="dl-trains" value="${h(l.train ? `${l.train}${S.net.trainName(l.train) ? ` (${S.net.trainName(l.train)})` : ''}` : '')}" placeholder="Number or name, e.g. 5 or VIA 1"></label>
      </div>
      <div class="grid2">
        <label>Got on at<input name="from" list="dl-stops" value="${h(l.from ? stationOpt(l.from) : '')}" placeholder="Code or city, e.g. CHI"></label>
        <label>Got off at<input name="to" list="dl-stops" value="${h(l.to ? stationOpt(l.to) : '')}" placeholder="Code or city, e.g. DEN"></label>
      </div>
      <datalist id="dl-trains">${trains}</datalist><datalist id="dl-stops">${stList}</datalist><datalist id="dl-all">${allSt}</datalist>
      <p id="preview" class="preview" aria-live="polite"></p>
      <fieldset><legend>Who rode</legend><div class="picks">${chips || '<span class="muted">Add travelers first, under Travelers.</span>'}</div></fieldset>
      <div id="riders">${ridersHtml()}</div>
      <fieldset><legend>Route</legend>
        <label class="check"><input type="checkbox" name="detour" ${e.detour ? 'checked' : ''}> It ran off its normal route (a detour or reroute)</label>
        <div class="detour-fields" ${e.detour ? '' : 'hidden'}>
          <label>Via stations, in order<input name="via" value="${h(l.via)}" placeholder="Codes, e.g. OMA, LNK" list="dl-all"></label>
          <label>What happened<input name="detour_note" value="${h(l.detour_note)}" placeholder="e.g. Flooding west of Omaha"></label>
        </div>
      </fieldset>
      <label>Notes<textarea name="notes" rows="3">${h(l.notes)}</textarea></label>
      <div class="actions"><button class="primary" type="submit">${e.isNew ? 'Add to the log' : 'Save changes'}</button><button type="button" data-act="cancel">Cancel</button></div>
    </form>`;
}

function ridersHtml() {
  const e = S.edit;
  if (!e.riders.length) return '';
  const op = opOf(e.leg.train);
  const fit = t => !t.operator || t.operator === op;
  const fams = [...new Set(S.types.map(t => t.family))];
  const typeOpts = sel => `<option value="">Car type</option>` + fams.map(f => {
    const ts = S.types.filter(t => t.family === f && (fit(t) || t.code === sel));
    return ts.length ? `<optgroup label="${h(f)}">${ts.map(t => `<option value="${h(t.code)}" ${sel === t.code ? 'selected' : ''}>${h(t.label)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const rows = e.riders.map((r, i) => {
    const t = S.travelers[r.traveler];
    const ty = typeOf(r.car_type);
    const acc = ty && ty.accommodations ? ty.accommodations.split('|') : [];
    const accOpts = `<option value="">${acc.length ? 'Room or seat' : 'None'}</option>` + acc.map(a => `<option ${r.accommodation === a ? 'selected' : ''}>${h(a)}</option>`).join('')
      + (r.accommodation && !acc.includes(r.accommodation) ? `<option selected>${h(r.accommodation)}</option>` : '');
    return `<div class="rider" data-i="${i}">
      <div class="rname">${ty ? `<img class="art" src="${h(ty.art)}" alt="">` : ''}<span class="chip" style="--c:${h((t || {}).colour || '#667')}">${h((t || {}).name || r.traveler)}</span></div>
      <label>Car<select data-r="car_type">${typeOpts(r.car_type)}</select></label>
      ${!ty || ty.series_choices ? `<label>Series<select data-r="generation"><option value="">${h(ty && ty.series_choices ? ty.series_choices.split('|').join(' or ') + '?' : 'I or II?')}</option>${(ty && ty.series_choices ? ty.series_choices.split('|') : ['I', 'II']).map(g => `<option ${r.generation === g ? 'selected' : ''}>${h(g)}</option>`).join('')}</select></label>` : '<span></span>'}
      <label>Car number<input data-r="car_number" value="${h(r.car_number)}" inputmode="numeric" placeholder="Optional"></label>
      <label>Accommodation<select data-r="accommodation">${accOpts}</select></label>
      <label>Room or seat no.<input data-r="room" value="${h(r.room)}" placeholder="e.g. 7"></label>
    </div>`;
  }).join('');
  return `<fieldset><legend>Where each traveler rode</legend>${rows}
    ${e.riders.length > 1 ? '<button type="button" class="ghost" data-act="copy-rider">Same car for everyone as the first</button>' : ''}</fieldset>`;
}

function readForm() {
  const f = $('#legform');
  if (!f) return;
  const l = S.edit.leg;
  l.date = f.date.value;
  l.from = resolveStation(f.from.value);
  l.to = resolveStation(f.to.value);
  l.train = resolveTrain(f.train.value, l.from, l.to);
  // a named train typed before the stations: switch to the number that runs this way (No. 702, not 701)
  const nm = S.net.trainName(l.train);
  if (nm && l.from && l.to && !S.net.direct(l.train, l.from, l.to)) {
    const alt = (S.net.trainNames[nm] || []).find(n => S.net.direct(n, l.from, l.to));
    if (alt) { l.train = alt; f.train.value = `${alt} (${nm})`; }
  }
  S.edit.detour = f.detour.checked;
  l.via = S.edit.detour ? parseVia(f.via.value).map(c => resolveStation(c) || c).join(', ') : '';
  l.detour_note = S.edit.detour ? f.detour_note.value.trim() : '';
  l.notes = f.notes.value.trim();
}

function afterEditorRender() {
  const f = $('#legform');
  f.addEventListener('submit', ev => { ev.preventDefault(); saveLeg(); });
  f.addEventListener('change', ev => {
    const t = ev.target;
    if (t.dataset.trav !== undefined) {
      if (t.checked) S.edit.riders.push(blankRider(t.dataset.trav));
      else S.edit.riders = S.edit.riders.filter(r => r.traveler !== t.dataset.trav);
      $('#riders').innerHTML = ridersHtml();
      return;
    }
    if (t.dataset.r) {
      const i = +t.closest('.rider').dataset.i;
      const r = S.edit.riders[i];
      r[t.dataset.r] = t.value.trim();
      if (t.dataset.r === 'car_number' && /^\d+$/.test(r.car_number)) {
        const n = +r.car_number;
        const s = S.series.find(x => n >= x.first && n <= x.last);
        if (s) { r.car_type = s.type; r.generation = s.generation; }
      }
      if (t.dataset.r === 'car_type') {
        const ty = typeOf(r.car_type);
        if (ty && ty.generation) r.generation = ty.generation;
        const acc = ty && ty.accommodations ? ty.accommodations.split('|') : [];
        if (r.accommodation && !acc.includes(r.accommodation)) r.accommodation = '';
        if (acc.length === 1) r.accommodation = acc[0];
      }
      $('#riders').innerHTML = ridersHtml();
      return;
    }
    if (t.name === 'detour') { $('.detour-fields').hidden = !t.checked; }
    if (t.name === 'train') {
      readForm();
      const stops = S.net.trainStops(S.edit.leg.train);
      $('#dl-stops').innerHTML = (stops.length ? stops : Object.keys(S.net.stations).sort()).map(c => `<option value="${h(stationOpt(c))}">`).join('');
      if (S.net.trainName(S.edit.leg.train)) t.value = `${S.edit.leg.train} (${S.net.trainName(S.edit.leg.train)})`;
      $('#riders').innerHTML = ridersHtml();
    }
    if (t.name === 'from' || t.name === 'to') { const c = resolveStation(t.value); if (c) t.value = stationOpt(c); }
    editorPreview(true);
  });
  f.addEventListener('input', ev => { if (['from', 'to', 'train', 'via'].includes(ev.target.name)) editorPreview(false, true); });
  editorPreview(true);
}

function editorPreview(fit, quiet) {
  readForm();
  const l = S.edit.leg, el = $('#preview');
  if (!el) return;
  if (!l.from || !l.to) { el.innerHTML = '<span class="muted">Pick where you got on and off to see the route.</span>'; S.map.clearFocus(); return; }
  const r = S.net.route(l);
  if (!r.ok && !r.segs.length) { el.innerHTML = `<span class="warn">${h(r.problems.join(' '))}</span>`; S.map.clearFocus(); return; }
  const how = { timetable: 'following the train\'s timetable route', via: 'by way of the detour stations', shortest: 'by the shortest Amtrak route' }[r.method] || '';
  el.innerHTML = `<strong>${fmtMi(r.miles)} miles</strong> ${h(how)}.${r.note ? ` <span class="muted">${h(r.note)}</span>` : ''}${r.problems.length ? ` <span class="warn">${h(r.problems.join(' '))}</span>` : ''}`;
  S.map.focus(r.segs, { stations: [l.from, ...parseVia(l.via), l.to], fit: fit && !quiet });
}

async function saveLeg() {
  readForm();
  const e = S.edit, l = e.leg;
  const problems = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date)) problems.push('a date');
  if (!l.train) problems.push('a train');
  if (!l.from) problems.push('where you got on');
  if (!l.to) problems.push('where you got off');
  if (problems.length) { $('#preview').innerHTML = `<span class="warn">Add ${h(problems.join(', '))}.</span>`; return; }
  const riders = e.riders.map(r => ({ traveler: r.traveler, car_type: r.car_type, generation: r.generation, car_number: r.car_number, accommodation: r.accommodation, room: r.room }));
  store.queue({ kind: 'leg', id: e.id, leg: { ...l }, riders });
  S.sel = e.id;
  S.edit = null;
  S._fitSel = true;
  recompute();
  render();
  await sync();
}

async function sync() {
  if (!store.pending().length) return;
  if (!gh.token()) { render(); return; }
  S.status = 'Saving…'; S.statusKind = 'busy'; renderStatus();
  try {
    const res = await store.flush(S.cfg);
    if (res.log) {
      S.base = res.log;
      if (S.sel && res.ids[S.sel]) S.sel = res.ids[S.sel];
      if (S.edit && res.ids[S.edit.id]) S.edit.id = res.ids[S.edit.id];
    }
    S.status = ''; recompute();
    flash('Saved to GitHub');
  } catch (err) {
    S.status = err.message; S.statusKind = 'error';
    setTimeout(() => { S.status = ''; renderStatus(); }, 8000);
  }
  if (!S.edit) render(); else renderStatus();
}

function flash(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(flash._t); flash._t = setTimeout(() => { el.hidden = true; }, 2500);
}

// ------------------------------------------------------------------ stats
function viewStats() {
  const items = shown();
  const total = items.reduce((t, it) => t + it.route.miles, 0);
  const uniq = uniqueMiles(items);
  if (!items.length) return `<h2>Stats</h2>${filtersHtml()}<div class="empty"><p>Stats appear once there are legs in the log.</p></div>`;
  const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
  const byOp = {}, byYear = {}, byTrain = {}, byFlag = {}, byOwner = {}, byTrav = {}, byType = {}, acc = {}, stations = new Set();
  for (const it of items) {
    add(byYear, (it.leg.date || '').slice(0, 4) || 'No date', it.route.miles);
    add(byOp, it.op, it.route.miles);
    add(byTrain, it.trainName, it.route.miles);
    const bd = S.net.breakdown(it.route.segs);
    bd.flags.forEach(([k, v]) => add(byFlag, k, v));
    bd.owners.forEach(([k, v]) => add(byOwner, k, v));
    for (const r of it.riders) add(byTrav, r.traveler, it.route.miles);
    for (const c of new Set(it.riders.map(r => r.car_type).filter(Boolean))) add(byType, c, it.route.miles);
    for (const r of it.riders) if (r.accommodation) acc[r.accommodation] = (acc[r.accommodation] || 0) + 1;
    stations.add(it.leg.from); stations.add(it.leg.to);
  }
  const sort = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const flagsRidden = Object.entries(byFlag).filter(([k, v]) => k && v >= 0.5).length;
  const pal = ['#2457a6', '#d9711c', '#2f8f4e', '#c23b4b', '#7b55a8', '#1b9aa0', '#b8932a', '#8a5a3b'];
  const trainCol = {}; sort(byTrain).forEach(([k], i) => { trainCol[k] = pal[i % pal.length]; });
  return `<h2>Stats</h2>${filtersHtml()}
    <div class="facts four">
      <div><span class="big">${fmtMi(total)}</span> miles</div>
      <div><span class="big">${items.length}</span> legs</div>
      <div><span class="big">${stations.size}</span> stations</div>
      <div><span class="big">${flagsRidden}</span> fallen flags</div>
    </div>
    <p class="sub">${fmtMi(uniq)} miles of different track: ${shareText(items)}.</p>
    ${Object.keys(byOp).length > 1 ? `<h3>By railway</h3>${barRows(sort(byOp), total, k => (k === 'VIA' ? '#c9a227' : '#2457a6'), k => OP_NAME[k])}` : ''}
    <h3>By year</h3>${barRows(sort(byYear).sort((a, b) => b[0].localeCompare(a[0])), total, () => '#2457a6', k => k)}
    ${Object.keys(byTrav).length ? `<h3>By traveler</h3>${barRows(sort(byTrav), 0, k => (S.travelers[k] || {}).colour || '#667', k => (S.travelers[k] || {}).name || k)}` : ''}
    <h3>By train</h3>${barRows(sort(byTrain), total, k => trainCol[k], k => k)}
    <h3>By fallen flag</h3>${barRows(sort(byFlag), total, k => S.net.flagColour(k), k => S.net.flagLegend(k), k => S.net.flagName(k))}
    <h3>By track owner today</h3>${barRows(sort(byOwner), total, k => S.net.ownerColour(k), k => S.net.ownerName(k))}
    ${Object.keys(byType).length ? `<h3>By car type</h3>${barRows(sort(byType), 0, () => '#5d6b78', k => (typeOf(k) || {}).label || k)}` : ''}
    ${Object.keys(acc).length ? `<h3>Rooms and seats</h3><table class="simple">${sort(acc).map(([k, v]) => `<tr><td>${h(k)}</td><td class="r">${v} time${v === 1 ? '' : 's'}</td></tr>`).join('')}</table>` : ''}`;
}

// ------------------------------------------------------------------ travelers
function viewTravelers() {
  const miles = {}, legs = {};
  for (const it of S.items) for (const r of it.riders) { miles[r.traveler] = (miles[r.traveler] || 0) + it.route.miles; legs[r.traveler] = (legs[r.traveler] || 0) + 1; }
  const te = S.travEdit;
  const form = te ? `<form id="travform" class="card-form" autocomplete="off">
      <h3>${te.isNew ? 'Add a traveler' : `Edit ${h(te.row.name)}`}</h3>
      <div class="grid2"><label>Name<input name="name" value="${h(te.row.name)}" required></label>
      <label>Short name<input name="short" value="${h(te.row.short)}" placeholder="Shown on leg cards"></label></div>
      <div class="grid2"><label>Who they are<input name="relation" value="${h(te.row.relation)}" placeholder="e.g. Girlfriend, college friend"></label>
      <label>Colour<input type="color" name="colour" value="${h(te.row.colour || '#2f8f4e')}"></label></div>
      <div class="actions"><button class="primary" type="submit">${te.isNew ? 'Add traveler' : 'Save traveler'}</button><button type="button" data-act="trav-cancel">Cancel</button>
      ${!te.isNew ? (legs[te.row.id] ? `<span class="muted">On ${legs[te.row.id]} leg${legs[te.row.id] === 1 ? '' : 's'}, so they can't be removed.</span>` : `<button type="button" class="ghost" data-act="trav-delete">Remove</button>`) : ''}</div>
    </form>` : '';
  const rows = S.log.travelers.map(t => `<tr><td><span class="chip" style="--c:${h(t.colour || '#667')}">${h(t.name)}</span></td><td>${h(t.relation || '')}</td>
      <td class="r">${legs[t.id] || 0}</td><td class="r">${fmtMi(miles[t.id] || 0)}</td><td class="r"><button class="ghost small" data-act="trav-edit" data-id="${h(t.id)}">Edit</button></td></tr>`).join('');
  return `<div class="view-head"><h2>Travelers</h2><button class="primary" data-act="trav-new">Add a traveler</button></div>
    ${form}
    <table class="simple"><thead><tr><th>Name</th><th>Who</th><th class="r">Legs</th><th class="r">Miles</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

function slug(name) {
  let base = name.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'traveler';
  let id = base, n = 2;
  while (S.log.travelers.some(t => t.id === id)) id = `${base}-${n++}`;
  return id;
}

// ------------------------------------------------------------------ equipment
function viewEquipment() {
  const items = shown();
  const typeMi = {}, typeLegs = {}, cars = {};
  for (const it of items) {
    for (const c of new Set(it.riders.map(r => r.car_type).filter(Boolean))) { typeMi[c] = (typeMi[c] || 0) + it.route.miles; typeLegs[c] = (typeLegs[c] || 0) + 1; }
    for (const r of it.riders) {
      if (!r.car_number) continue;
      const c = cars[r.car_number] = cars[r.car_number] || { type: r.car_type, gen: r.generation, legs: new Set(), who: new Set(), last: '' };
      c.legs.add(it.leg.leg_id); c.who.add(r.traveler);
      if ((it.leg.date || '') > c.last) c.last = it.leg.date;
    }
  }
  const fams = [...new Set(S.types.map(t => t.family))];
  const famHtml = fams.map(f => {
    const ts = S.types.filter(t => t.family === f);
    const mi = ts.reduce((s, t) => s + (typeMi[t.code] || 0), 0);
    const arts = [...new Set(ts.map(t => t.art).filter(Boolean))];
    return `<div class="family"><div class="fam-art">${arts.map(a => `<img src="${h(a)}" alt="${h(f)} car">`).join('')}</div><div><h3>${h(f)}</h3><p class="sub">${fmtMi(mi)} miles ridden</p>
      <ul>${ts.map(t => `<li><span>${h(t.label)}${t.generation ? ` (${h(t.generation)})` : ''}</span><span class="muted">${typeLegs[t.code] ? `${typeLegs[t.code]} leg${typeLegs[t.code] === 1 ? '' : 's'}, ${fmtMi(typeMi[t.code])} mi` : 'not yet'}</span></li>`).join('')}</ul></div></div>`;
  }).join('');
  const carRows = Object.entries(cars).sort((a, b) => b[1].legs.size - a[1].legs.size || a[0].localeCompare(b[0]))
    .map(([n, c]) => `<tr><td>${h(n)}</td><td>${h((typeOf(c.type) || {}).label || '')} ${h(c.gen || '')}</td><td class="r">${c.legs.size}</td><td>${h(fmtDate(c.last))}</td></tr>`).join('');
  const series = S.series.map(s => `<tr><td>${s.first}–${s.last}</td><td>${h((typeOf(s.type) || {}).label || s.type)} ${h(s.generation)}</td></tr>`).join('');
  return `<h2>Equipment</h2>${filtersHtml()}${famHtml}
    <h3>Cars ridden by number</h3>${carRows ? `<table class="simple"><thead><tr><th>Car</th><th>Type</th><th class="r">Legs</th><th>Last ridden</th></tr></thead><tbody>${carRows}</tbody></table>` : '<p class="muted">Car numbers you note on legs show up here.</p>'}
    <details><summary>Car number series</summary><p class="sub">Typing a car number on a leg fills in its type and series from this list (data/car_series.csv).</p><table class="simple">${series}</table></details>`;
}

// ------------------------------------------------------------------ settings
function viewSettings() {
  const ops = store.pending();
  const tok = gh.token();
  const m = S.net.meta;
  return `<h2>Settings</h2>
    <h3>Saving to GitHub</h3>
    <p>Changes are saved as commits to <a href="https://github.com/${h(S.cfg.repo)}" target="_blank" rel="noopener">${h(S.cfg.repo)}</a>. This browser needs a token to do that; it stays on this device.</p>
    <details ${tok ? '' : 'open'}><summary>How to make a token</summary><ol class="steps">
      <li>On GitHub open Settings, Developer settings, Personal access tokens, Fine-grained tokens, and choose Generate new token.</li>
      <li>Repository access: Only select repositories, then ${h(S.cfg.repo)}.</li>
      <li>Permissions: Contents, Read and write. Nothing else is needed.</li>
      <li>Generate it, copy it and paste it below.</li></ol></details>
    <form id="tokform" class="row" autocomplete="off"><input type="password" name="token" placeholder="${tok ? 'A token is saved on this device' : 'github_pat_…'}" aria-label="GitHub token">
      <button class="primary" type="submit">Save token</button>${tok ? '<button type="button" data-act="tok-test">Test</button><button type="button" class="ghost" data-act="tok-clear">Forget</button>' : ''}</form>
    <p id="tokmsg" class="sub" aria-live="polite"></p>
    <h3>Changes not sent yet</h3>
    ${ops.length ? `<ul class="ops">${ops.map(o => `<li>${h(opText(o))}</li>`).join('')}</ul><div class="actions"><button class="primary" data-act="sync" ${tok ? '' : 'disabled'}>Send now</button><button class="ghost" data-act="discard">Discard them</button></div>` : '<p class="muted">Everything is saved.</p>'}
    <h3>Map</h3>
    <label class="check"><input type="checkbox" data-setting="network" ${S.network ? 'checked' : ''}> Show all Amtrak track faintly</label>
    <label class="check"><input type="checkbox" data-setting="tiles" ${S.tiles ? 'checked' : ''}> Street map background (OpenStreetMap)</label>
    <h3>The network</h3>
    <p class="sub">${fmtMi(S.networkMiles)} miles of track (Amtrak uses ${fmtMi(S.netMiles[1])}, VIA Rail ${fmtMi(S.netMiles[2])}) in ${S.net.segs.length.toLocaleString()} segments, each with a locked owner and fallen flag (${h(m.flag_basis)}). Built ${h(m.built)} from Log Studio's track data. <a href="https://github.com/${h(S.cfg.repo)}/blob/${h(S.cfg.branch)}/network/coverage.md" target="_blank" rel="noopener">Coverage report</a></p>
    <p class="sub">Reading the log from ${S.source === 'github' ? 'GitHub directly' : 'the published site'}.</p>`;
}

function opText(o) {
  if (o.kind === 'leg') return `${o.id.startsWith('new-') ? 'New leg' : `Edit ${o.id}`}: ${o.leg.date}, ${trainLabel(o.leg.train)}, ${o.leg.from} to ${o.leg.to}`;
  if (o.kind === 'delleg') return `Delete ${o.id}`;
  if (o.kind === 'traveler') return `Traveler: ${o.row.name}`;
  if (o.kind === 'deltraveler') return `Remove traveler ${o.id}`;
  return o.kind;
}

// ------------------------------------------------------------------ map controls, legend, segment popups
function renderMapControls() {
  $('#modes').innerHTML = MODES.map(([k, label]) => `<button data-mode="${k}" aria-pressed="${S.mode === k}">${h(label)}</button>`).join('');
}

function renderLegend(rows) {
  const el = $('#legend');
  if (!rows.length) { el.hidden = true; return; }
  el.hidden = false;
  const title = { month: 'Month', owner: 'Track owner', flag: 'Fallen flag', train: 'Train' }[S.mode];
  el.innerHTML = `<div class="lg-head"><strong>${title}</strong><span class="muted">tap to hide</span></div><ul>${rows.map(r =>
    `<li><button data-legend="${h(r.key)}" class="${S.map.hidden.has(r.key) ? 'off' : ''}"><i style="background:${h(r.colour)}"></i><span>${h(r.label)}</span><em>${fmtMi(r.miles)}</em></button></li>`).join('')}</ul>`;
}

function pickSegment({ seg, legs, latlng }) {
  const its = legs.map(id => S.items.find(x => x.leg.leg_id === id)).filter(Boolean);
  const html = `<div class="pop"><strong>${h(seg.line || 'Unnamed track')}</strong>
    <div>Today: ${h(S.net.ownerName(seg.owner))}</div>
    <div>Fallen flag: ${h(S.net.flagName(seg.flag))} <span class="muted">(${h(seg.cert)})</span></div>
    <div class="muted">Ridden on ${its.length} leg${its.length === 1 ? '' : 's'}</div>
    <ul>${its.slice(-6).reverse().map(it => `<li><a href="#" data-open-leg="${h(it.leg.leg_id)}">${h(it.leg.date)}, ${h(trainLabel(it.leg.train))} ${h(it.trainName)}</a></li>`).join('')}</ul></div>`;
  S.map.popup(latlng, html);
}

// ------------------------------------------------------------------ events
function go(view) {
  S.view = view; S.sel = null; S.edit = null; S.travEdit = null; S.confirmDelete = null;
  document.body.classList.remove('show-map');
  render();
}

document.addEventListener('click', async ev => {
  const t = ev.target.closest('button, a[data-open-leg]');
  if (!t) return;
  if (t.dataset.view) return go(t.dataset.view);
  if (t.dataset.openLeg) { ev.preventDefault(); S.view = 'log'; S.edit = null; S.sel = t.dataset.openLeg; S._fitSel = false; render(); S._fitSel = true; return; }
  if (t.dataset.mode) { S.mode = t.dataset.mode; setPref('mode', S.mode); S.map.resetHidden(); renderMapControls(); drawMap(); return; }
  if (t.dataset.legend !== undefined) { S.map.toggle(t.dataset.legend); t.classList.toggle('off'); return; }
  if (t.id === 'fit') { S.map.fitAll(); return; }
  if (t.id === 'mobile-toggle') { document.body.classList.toggle('show-map'); t.textContent = document.body.classList.contains('show-map') ? 'List' : 'Map'; S.map.map.invalidateSize(); if (!S._mobileFitted && !S.sel) { S.map.fitAll(); S._mobileFitted = true; } else drawMap(); return; }
  if (t.id === 'sync') { go('settings'); return; }
  const act = t.dataset.act;
  if (!act) return;
  if (act === 'new') { S.edit = newLeg(); S.sel = null; render(); return; }
  if (act === 'open') { S._keepScroll = $('#panel').scrollTop; S.sel = t.dataset.id; S.confirmDelete = null; S._fitSel = true; render(); if (window.innerWidth < 820) { document.body.classList.add('show-map'); $('#mobile-toggle').textContent = 'List'; S.map.map.invalidateSize(); S._mobileFitted = true; drawMap(); } return; }
  if (act === 'back') { S.sel = null; S.confirmDelete = null; render(); return; }
  if (act === 'edit') {
    const it = S.items.find(x => x.leg.leg_id === t.dataset.id);
    S.edit = { id: it.leg.leg_id, isNew: false, leg: { ...it.leg }, riders: it.riders.map(r => ({ ...r })), detour: !!it.leg.via };
    render(); return;
  }
  if (act === 'cancel') { S.edit = null; render(); return; }
  if (act === 'copy-rider') {
    const f = S.edit.riders[0];
    S.edit.riders = S.edit.riders.map((r, i) => i === 0 ? r : { ...r, car_type: f.car_type, generation: f.generation, car_number: f.car_number, accommodation: f.accommodation, room: f.room });
    $('#riders').innerHTML = ridersHtml(); return;
  }
  if (act === 'delete') { S.confirmDelete = t.dataset.id; render(); return; }
  if (act === 'delete-no') { S.confirmDelete = null; render(); return; }
  if (act === 'delete-yes') { store.queue({ kind: 'delleg', id: t.dataset.id }); S.sel = null; S.confirmDelete = null; recompute(); render(); await sync(); return; }
  if (act === 'trav-new') { S.travEdit = { isNew: true, row: { id: '', name: '', short: '', relation: '', colour: '#2f8f4e' } }; render(); return; }
  if (act === 'trav-edit') { S.travEdit = { isNew: false, row: { ...S.travelers[t.dataset.id] } }; render(); return; }
  if (act === 'trav-cancel') { S.travEdit = null; render(); return; }
  if (act === 'trav-delete') { store.queue({ kind: 'deltraveler', id: S.travEdit.row.id }); S.travEdit = null; recompute(); render(); await sync(); return; }
  if (act === 'tok-clear') { gh.setToken(''); render(); return; }
  if (act === 'tok-test') {
    const msg = $('#tokmsg'); msg.textContent = 'Checking…';
    try { const r = await gh.repoInfo(S.cfg.repo); msg.textContent = r.permissions && r.permissions.push ? 'The token works and can save to the repository.' : 'The token can read the repository but not save to it. Give it Contents: Read and write.'; }
    catch (e) { msg.textContent = e.message; }
    return;
  }
  if (act === 'sync') { await sync(); render(); return; }
  if (act === 'discard') { store.discardPending(); recompute(); render(); return; }
});

document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.dataset.filter) { S.filter[t.dataset.filter] = t.value; render(); S.map.fitAll(); return; }
  if (t.dataset.setting === 'network') { S.network = t.checked; setPref('network', S.network); S.map.showNetwork(S.network); }
  if (t.dataset.setting === 'tiles') { S.tiles = t.checked; setPref('tiles', S.tiles); S.map.useTiles(S.tiles); }
});

document.addEventListener('submit', async ev => {
  const f = ev.target;
  if (f.id === 'tokform') {
    ev.preventDefault();
    const v = f.token.value.trim();
    if (!v) return;
    gh.setToken(v);
    render();
    const msg = $('#tokmsg'); msg.textContent = 'Checking…';
    try {
      const r = await gh.repoInfo(S.cfg.repo);
      msg.textContent = r.permissions && r.permissions.push ? 'Saved. The token can save to the repository.' : 'Saved, but it can only read. Give it Contents: Read and write.';
      const log = await store.loadLog(S.cfg);
      S.base = { legs: log.legs, riders: log.riders, travelers: log.travelers }; S.source = log.source;
      recompute(); await sync(); render();
    } catch (e) { msg.textContent = e.message; }
  }
  if (f.id === 'travform') {
    ev.preventDefault();
    const te = S.travEdit;
    const name = f.name.value.trim();
    if (!name) return;
    const row = { id: te.isNew ? slug(name) : te.row.id, name, short: f.short.value.trim(), relation: f.relation.value.trim(), colour: f.colour.value };
    store.queue({ kind: 'traveler', row });
    S.travEdit = null; recompute(); render(); await sync();
  }
});

document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && (S.edit || S.sel)) { S.edit = null; S.sel = null; render(); }
});

boot();

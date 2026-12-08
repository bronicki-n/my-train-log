// The log's data: CSV files in data/, read from GitHub Pages (or fresh from the GitHub API when a token is set),
// changed through a queue of operations that are committed to the repository in one commit each time.

import * as gh from './github.js';

export const FILES = {
  legs: { path: 'data/legs.csv', cols: ['leg_id', 'date', 'train', 'from', 'to', 'via', 'detour_note', 'notes'] },
  riders: { path: 'data/riders.csv', cols: ['leg_id', 'traveler', 'car_type', 'generation', 'car_number', 'accommodation', 'room'] },
  travelers: { path: 'data/travelers.csv', cols: ['id', 'name', 'short', 'relation', 'colour'] },
};
const PENDING_KEY = 'mtl.pending';
const IDMAP_KEY = 'mtl.idmap';

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  text = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).filter(r => !(r[0] || '').startsWith('#')).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

export function toCSV(rows, cols) {
  const esc = v => {
    v = v == null ? '' : String(v);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') + '\n';
}

export async function fetchText(path) {
  const r = await fetch(path + (path.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.text();
}

export async function fetchJSON(path) {
  const r = await fetch(path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

/** Read the three log files: fresh from the API when we can, else from the site. */
export async function loadLog(cfg) {
  const out = {};
  let source = 'site';
  if (gh.token()) {
    try {
      for (const [k, f] of Object.entries(FILES)) out[k] = parseCSV(await gh.readFile(cfg.repo, cfg.branch, f.path) || '');
      source = 'github';
    } catch (e) {
      console.warn('Reading from GitHub failed, using the site copy', e);
    }
  }
  if (source === 'site') {
    for (const [k, f] of Object.entries(FILES)) {
      try { out[k] = parseCSV(await fetchText(f.path)); } catch (e) { out[k] = []; }
    }
  }
  return { ...out, source };
}

// ---------------------------------------------------------------- pending operations
export function pending() {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch (e) { return []; }
}
function setPending(ops) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(ops)); } catch (e) { /* storage off: keep in memory only */ }
}
export function idMap() {
  try { return JSON.parse(localStorage.getItem(IDMAP_KEY) || '{}'); } catch (e) { return {}; }
}
export function queue(op) {
  const ops = pending();
  ops.push({ ...op, at: new Date().toISOString() });
  setPending(ops);
}
export function discardPending() { setPending([]); }

function nextLegNumber(legs) {
  let max = 0;
  for (const l of legs) { const m = /^L(\d+)$/.exec(l.leg_id); if (m) max = Math.max(max, +m[1]); }
  return max + 1;
}

/** Apply operations to a copy of the log. New legs (ids starting "new-") get the next L-number. */
export function applyOps(log, ops, renumber = false) {
  const d = { legs: log.legs.map(r => ({ ...r })), riders: log.riders.map(r => ({ ...r })), travelers: log.travelers.map(r => ({ ...r })) };
  const ids = {};
  const real = id => ids[id] || id;
  for (const op of ops) {
    if (op.kind === 'leg') {
      let id = real(op.id);
      if (renumber && id.startsWith('new-')) {
        const n = nextLegNumber(d.legs);
        ids[op.id] = id = 'L' + String(n).padStart(4, '0');
      }
      const row = { ...op.leg, leg_id: id };
      const i = d.legs.findIndex(l => l.leg_id === id);
      if (i >= 0) d.legs[i] = row; else d.legs.push(row);
      d.riders = d.riders.filter(r => r.leg_id !== id).concat((op.riders || []).map(r => ({ ...r, leg_id: id })));
    } else if (op.kind === 'delleg') {
      const id = real(op.id);
      d.legs = d.legs.filter(l => l.leg_id !== id);
      d.riders = d.riders.filter(r => r.leg_id !== id);
    } else if (op.kind === 'traveler') {
      const i = d.travelers.findIndex(t => t.id === op.row.id);
      if (i >= 0) d.travelers[i] = { ...op.row }; else d.travelers.push({ ...op.row });
    } else if (op.kind === 'deltraveler') {
      d.travelers = d.travelers.filter(t => t.id !== op.id);
    }
  }
  d.legs.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.leg_id.localeCompare(b.leg_id));
  return { log: d, ids };
}

function describe(ops) {
  if (ops.length === 1) {
    const o = ops[0];
    if (o.kind === 'leg') return `${o.id.startsWith('new-') ? 'Add' : 'Edit'} leg: ${o.leg.date} ${/^VIA/.test(o.leg.train) ? o.leg.train : 'No. ' + o.leg.train} ${o.leg.from}-${o.leg.to}`;
    if (o.kind === 'delleg') return `Delete leg ${o.id}`;
    if (o.kind === 'traveler') return `Save traveler ${o.row.name}`;
    if (o.kind === 'deltraveler') return `Remove traveler ${o.id}`;
  }
  return `Update the log (${ops.length} changes)`;
}

/** Send every pending operation as one commit, re-reading the repository first so nothing there is lost. */
export async function flush(cfg) {
  const ops = pending();
  if (!ops.length) return { sent: 0 };
  if (!gh.token()) throw new gh.GitHubError('Add a GitHub token in Settings to save to the repository.', 0);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = {};
    for (const [k, f] of Object.entries(FILES)) remote[k] = parseCSV(await gh.readFile(cfg.repo, cfg.branch, f.path) || '');
    const { log, ids } = applyOps(remote, ops, true);
    const files = {};
    for (const [k, f] of Object.entries(FILES)) files[f.path] = toCSV(log[k], f.cols);
    try {
      await gh.commitFiles(cfg.repo, cfg.branch, files, describe(ops));
      // drop exactly the ops we sent (new ones may have been queued meanwhile)
      const now = pending();
      setPending(now.slice(ops.length));
      const map = { ...idMap(), ...ids };
      try { localStorage.setItem(IDMAP_KEY, JSON.stringify(map)); } catch (e) { /* ignore */ }
      return { sent: ops.length, log, ids };
    } catch (e) {
      lastErr = e;
      if (!(e instanceof gh.GitHubError) || !e.moved) throw e;   // the branch moved: read again and retry
    }
  }
  throw lastErr;
}

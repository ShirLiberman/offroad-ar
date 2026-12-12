// Road network around the vehicle from OpenStreetMap (Overpass), cached in IndexedDB for offline use.
// Used for: current street name (map matching with COG) and road junctions (node degree >= 3).
import { S } from './state.js';
import { haversine, bearing, angDiff, now, isNum, D2R } from './util.js';
import { put, getAll, del } from './store.js';

const ENDPOINT = 'https://overpass-api.de/api/interpreter';
const RADIUS = 2000, REFETCH = 1200, MIN_INTERVAL = 90000;
const CLASSES = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|track|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const CLASS_HE = { motorway: 'כביש מהיר', trunk: 'כביש ראשי', primary: 'כביש ראשי', secondary: 'כביש אזורי', tertiary: 'כביש מקומי', unclassified: 'דרך ללא שם', residential: 'רחוב', living_street: 'רחוב', track: 'דרך עפר' };
export function loadRoadsJson(json, lat, lon, status = 'ok') { Object.assign(R, build(json), { center: [lat, lon], status }); }
export const roadClassHe = c => CLASS_HE[(c || '').replace('_link', '')] || 'דרך';

export const R = { ways: [], junctions: [], center: null, status: 'idle', err: '', street: null, streetDist: null, wayIdx: -1, nextJunc: null, juncCands: [] };
let last = { lat: null, lon: null, t: 0 }, inflight = false, backoff = 0;

const wayName = w => w.name || (w.ref ? `כביש ${w.ref}` : roadClassHe(w.cls));

function build(json) {
  const nodes = new Map(), ways = [];
  for (const el of json.elements || []) if (el.type === 'node') nodes.set(el.id, [el.lat, el.lon]);
  const deg = new Map(), names = new Map(), cls = new Map();
  for (const el of json.elements || []) {
    if (el.type !== 'way' || !el.nodes || el.nodes.length < 2) continue;
    const t = el.tags || {}, pts = [];
    for (const id of el.nodes) { const p = nodes.get(id); if (p) pts.push(p[0], p[1]); }
    if (pts.length < 4) continue;
    const w = { id: el.id, name: t['name:he'] || t.name || '', ref: t.ref || '', cls: t.highway, pts: Float64Array.from(pts) };
    let a = 90, b = -90, c = 180, d = -180;
    for (let i = 0; i < pts.length; i += 2) { a = Math.min(a, pts[i]); b = Math.max(b, pts[i]); c = Math.min(c, pts[i + 1]); d = Math.max(d, pts[i + 1]); }
    w.bb = [a, b, c, d];
    ways.push(w);
    el.nodes.forEach((id, i) => {
      deg.set(id, (deg.get(id) || 0) + (i === 0 || i === el.nodes.length - 1 ? 1 : 2));
      if (!names.has(id)) { names.set(id, new Set()); cls.set(id, new Set()); }
      names.get(id).add(wayName(w)); cls.get(id).add(w.cls);
      (w.nodeIds || (w.nodeIds = [])).push(id);
    });
  }
  const junctions = [];
  for (const [id, n] of deg) {
    if (n < 3) continue;                      // degree 2 = road continuing through a split, not a junction
    const p = nodes.get(id); if (!p) continue;
    const nm = [...names.get(id)].slice(0, 4);
    junctions.push({ id: 'j' + id, nid: id, cat: 'junction', name: nm.join(' / '), lat: p[0], lon: p[1], names: nm, classes: [...cls.get(id)], degree: n, tags: {} });
  }
  for (const w of ways) w.nodeIds = new Set(w.nodeIds);
  return { ways, junctions };
}

async function saveCache(lat, lon, json) {
  try {
    await put('roads', { key: `${lat.toFixed(3)},${lon.toFixed(3)}`, lat, lon, t: Date.now(), json });
    const all = await getAll('roads');
    if (all.length > 25) { all.sort((a, b) => a.t - b.t); for (const r of all.slice(0, all.length - 25)) await del('roads', r.key); }
  } catch {}
}
async function useCache(lat, lon) {
  try {
    let best = null, bd = Infinity;
    for (const r of await getAll('roads')) { const d = haversine(lat, lon, r.lat, r.lon); if (d < RADIUS * 0.8 && d < bd) { bd = d; best = r; } }
    if (best) { Object.assign(R, build(best.json), { center: [best.lat, best.lon], status: 'cache' }); return true; }
  } catch {}
  R.status = navigator.onLine ? 'error' : 'offline';
  return false;
}

/** ~every 5 s: refresh road data when the vehicle leaves the covered area */
export async function roadsTick() {
  const N = S.nav;
  if (!N.valid || inflight) return;
  if (S.demo) { if (!R.ways.length) { const { demoRoadsJson } = await import('./demo.js'); loadRoadsJson(demoRoadsJson(), N.lat, N.lon, 'demo'); } return; }
  const L = S.settings.layers;
  if (!L.street && !L.junc) return;
  const moved = last.lat === null ? Infinity : haversine(last.lat, last.lon, N.lat, N.lon), t = now();
  if (moved < REFETCH || (last.t && t - last.t < MIN_INTERVAL) || t < backoff) return;
  last = { lat: N.lat, lon: N.lon, t };
  if (!navigator.onLine) { await useCache(N.lat, N.lon); return; }
  inflight = true; R.status = 'loading';
  const q = `[out:json][timeout:25];way["highway"~"^(${CLASSES})$"](around:${RADIUS},${N.lat.toFixed(5)},${N.lon.toFixed(5)});out body qt;>;out skel qt;`;
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 35000);
  try {
    const r = await fetch(ENDPOINT, { method: 'POST', body: 'data=' + encodeURIComponent(q), signal: ac.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (r.status === 429 || r.status === 504) { backoff = now() + 180000; throw new Error('השרת עמוס'); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const json = await r.json();
    Object.assign(R, build(json), { center: [N.lat, N.lon], status: 'ok', err: '' });
    saveCache(N.lat, N.lon, json);
  } catch (e) { R.err = e.message; await useCache(N.lat, N.lon); }
  finally { clearTimeout(to); inflight = false; }
}

// ---- map matching: nearest road segment, penalising segments not aligned with COG ----
function segDist(lat, lon, a0, o0, a1, o1, k) {
  // local metric frame (m), k = cos(lat)
  const x1 = (o0 - lon) * 111320 * k, y1 = (a0 - lat) * 110540, x2 = (o1 - lon) * 111320 * k, y2 = (a1 - lat) * 110540;
  const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
  let t = L2 ? -(x1 * dx + y1 * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(x1 + t * dx, y1 + t * dy);
}
/** 1 Hz */
export function matchStreet() {
  const N = S.nav;
  if (!N.valid || !R.ways.length) { R.street = null; R.wayIdx = -1; R.nextJunc = null; return; }
  const k = Math.cos(N.lat * D2R), pad = 0.0006, useCog = N.cogState === 'ok' && isNum(N.cog);
  let best = -1, bs = Infinity, bd = Infinity;
  for (let i = 0; i < R.ways.length; i++) {
    const w = R.ways[i], bb = w.bb;
    if (N.lat < bb[0] - pad || N.lat > bb[1] + pad || N.lon < bb[2] - pad || N.lon > bb[3] + pad) continue;
    const p = w.pts;
    for (let j = 0; j + 3 < p.length; j += 2) {
      const d = segDist(N.lat, N.lon, p[j], p[j + 1], p[j + 2], p[j + 3], k);
      if (d > 60) continue;
      let s = d;
      if (useCog) { const sb = bearing(p[j], p[j + 1], p[j + 2], p[j + 3]), a = Math.abs(angDiff(sb, N.cog)), al = Math.min(a, 180 - a); if (al > 40) s += 25; }
      if (i === R.wayIdx) s -= 4;               // hysteresis
      if (s < bs) { bs = s; best = i; bd = d; }
    }
  }
  const lim = Math.max(20, 1.5 * N.acc);
  if (best >= 0 && bd <= lim) {
    const w = R.ways[best]; R.wayIdx = best; R.street = wayName(w); R.streetCls = w.cls; R.streetDist = bd;
    // next junction on this road, ahead of the vehicle
    let nj = null, nd = Infinity;
    for (const j of R.junctions) {
      if (!w.nodeIds.has(j.nid)) continue;
      const d = haversine(N.lat, N.lon, j.lat, j.lon);
      if (d < 8 || d > 3000) continue;
      if (useCog && Math.abs(angDiff(bearing(N.lat, N.lon, j.lat, j.lon), N.cog)) > 70) continue;
      if (d < nd) { nd = d; nj = j; }
    }
    R.nextJunc = nj ? { j: nj, d: nd } : null;
  } else { R.street = null; R.wayIdx = -1; R.nextJunc = null; }
}
/** 2 Hz: junction candidates for AR (ahead, nearest first) */
export function junctionCandidates() {
  const N = S.nav, out = [];
  if (!N.valid || !S.settings.layers.junc) { R.juncCands = out; return; }
  const ref = N.cogState === 'ok' && isNum(N.cog) ? N.cog : S.ori.status === 'ok' ? S.ori.heading : null;
  for (const j of R.junctions) {
    const d = haversine(N.lat, N.lon, j.lat, j.lon);
    if (d < 10 || d > 700) continue;
    j.dist = d; j.brg = bearing(N.lat, N.lon, j.lat, j.lon);
    if (ref !== null && Math.abs(angDiff(j.brg, ref)) > 75) continue;
    out.push(j);
  }
  out.sort((a, b) => a.dist - b.dist);
  R.juncCands = out.slice(0, 5);
}

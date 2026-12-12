// Points of interest from OpenStreetMap via Overpass API, with throttling and an IndexedDB cache for offline use.
import { S } from './state.js';
import { haversine, bearing, now, isNum } from './util.js';
import { put, getAll, del } from './store.js';

export const CATS = {
  peak: { he: 'הר / פסגה', icon: '⛰️', q: ['node["natural"~"^(peak|volcano)$"]', 'node["natural"="hill"]["name"]'] },
  viewpoint: { he: 'נקודת תצפית', icon: '🔭', q: ['nwr["tourism"="viewpoint"]'] },
  spring: { he: 'מעיין', icon: '💧', q: ['node["natural"="spring"]'] },
  stream: { he: 'נחל', icon: '🌊', q: ['way["waterway"~"^(river|stream|wadi)$"]["name"]', 'node["waterway"="waterfall"]'] },
  nature: { he: 'אתר טבע', icon: '🌿', q: ['nwr["leisure"="nature_reserve"]["name"]', 'node["natural"="cave_entrance"]'] },
  camp: { he: 'חניון לילה', icon: '⛺', q: ['nwr["tourism"="camp_site"]'] },
  historic: { he: 'אתר היסטורי', icon: '🏛️', q: ['nwr["historic"~"^(archaeological_site|ruins|castle|fort|monument|tomb|city_gate)$"]'] },
  place: { he: 'יישוב', icon: '🏘️', q: ['node["place"~"^(city|town|village|hamlet)$"]["name"]'] },
  food: { he: 'מסעדה', icon: '🍴', q: ['nwr["amenity"~"^(restaurant|cafe|fast_food)$"]["name"]'] },
  fuel: { he: 'תחנת דלק', icon: '⛽', q: ['nwr["amenity"="fuel"]'] },
  tourism: { he: 'אתר תיירות', icon: '⭐', q: ['nwr["tourism"~"^(attraction|museum|picnic_site)$"]'] },
  trailhead: { he: 'כניסה לשביל', icon: '🥾', q: ['nwr["highway"="trailhead"]'] },
};
const ENDPOINT = 'https://overpass-api.de/api/interpreter';
const KEEP_TAGS = ['description', 'description:he', 'wikipedia', 'wikipedia:he', 'wikidata', 'website', 'image', 'wikimedia_commons', 'ele', 'name:en', 'operator', 'opening_hours'];
let lastQuery = { lat: null, lon: null, t: 0, sig: '' }, inflight = false, backoffUntil = 0;

function classify(t) {
  if (t.natural === 'peak' || t.natural === 'volcano' || t.natural === 'hill') return 'peak';
  if (t.tourism === 'viewpoint') return 'viewpoint';
  if (t.natural === 'spring') return 'spring';
  if (t.waterway) return 'stream';
  if (t.leisure === 'nature_reserve' || t.natural === 'cave_entrance') return 'nature';
  if (t.tourism === 'camp_site') return 'camp';
  if (t.historic) return 'historic';
  if (t.place) return 'place';
  if (t.amenity === 'fuel') return 'fuel';
  if (t.amenity) return 'food';
  if (t.highway === 'trailhead') return 'trailhead';
  if (t.tourism) return 'tourism';
  return null;
}
const enabledCats = () => Object.keys(CATS).filter(k => S.settings.poiCats[k]);
const sigOf = () => enabledCats().join(',') + '|' + S.settings.poiRadius;

function parse(json, lat, lon) {
  const out = [], streams = new Map();
  for (const el of json.elements || []) {
    const t = el.tags || {}, la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    if (!isNum(la) || !isNum(lo)) continue;
    const cat = classify(t); if (!cat) continue;
    const tags = {}; for (const k of KEEP_TAGS) if (t[k]) tags[k] = String(t[k]).slice(0, 400);
    const p = { id: el.type[0] + el.id, cat, lat: la, lon: lo, name: t['name:he'] || t.name || '', nameOrig: t.name || '', ele: isNum(parseFloat(t.ele)) ? parseFloat(t.ele) : null, tags, approx: el.type !== 'node' };
    if (cat === 'stream' && p.name) { // one marker per named stream, nearest segment centre
      const d = haversine(lat, lon, la, lo), prev = streams.get(p.name);
      if (!prev || d < prev.d) streams.set(p.name, { d, p });
      continue;
    }
    out.push(p);
  }
  for (const { p } of streams.values()) out.push(p);
  return out;
}

async function saveCache(lat, lon, list) {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}|${sigOf()}`;
  try {
    await put('poi', { key, lat, lon, sig: sigOf(), R: S.settings.poiRadius, t: Date.now(), list });
    const all = await getAll('poi');
    if (all.length > 60) { all.sort((a, b) => a.t - b.t); for (const r of all.slice(0, all.length - 60)) await del('poi', r.key); }
  } catch {}
}
async function loadCache(lat, lon) {
  try {
    const all = await getAll('poi');
    let best = null, bd = Infinity;
    for (const r of all) { const d = haversine(lat, lon, r.lat, r.lon); if (d < r.R && d < bd) { bd = d; best = r; } }
    return best;
  } catch { return null; }
}

/** called ~every 5 s; decides on its own whether a network query is due */
export async function poiTick(force) {
  const N = S.nav, P = S.poi;
  if (!N.valid || inflight) return;
  const R = S.settings.poiRadius, sig = sigOf(), t = now();
  if (!enabledCats().length) { P.list = []; P.status = 'off'; return; }
  const moved = lastQuery.lat === null ? Infinity : haversine(lastQuery.lat, lastQuery.lon, N.lat, N.lon);
  const due = force || sig !== lastQuery.sig || moved > R * 0.35 || (t - lastQuery.t > 20 * 60000 && moved > 200);
  if (!due || (!force && lastQuery.t && t - lastQuery.t < 60000) || t < backoffUntil) return;
  lastQuery = { lat: N.lat, lon: N.lon, t, sig };
  if (!navigator.onLine || S.demo) return useCache(N.lat, N.lon);
  inflight = true; P.status = 'loading';
  const parts = enabledCats().flatMap(k => CATS[k].q).map(q => `${q}(around:${Math.round(R * 1.15)},${N.lat.toFixed(5)},${N.lon.toFixed(5)});`).join('');
  const body = 'data=' + encodeURIComponent(`[out:json][timeout:25];(${parts});out center tags 500;`);
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 35000);
  try {
    const r = await fetch(ENDPOINT, { method: 'POST', body, signal: ac.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (r.status === 429 || r.status === 504) { backoffUntil = now() + 180000; throw new Error('השרת עמוס (' + r.status + ')'); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = parse(await r.json(), N.lat, N.lon);
    P.list = list; P.status = 'ok'; P.err = ''; P.fetchedAt = Date.now(); P.fromCache = false; P.center = [N.lat, N.lon];
    saveCache(N.lat, N.lon, list);
  } catch (e) {
    P.err = e.name === 'AbortError' ? 'תם הזמן לחיפוש נקודות' : (e.message || 'שגיאת רשת');
    await useCache(N.lat, N.lon);
  } finally { clearTimeout(to); inflight = false; }
}
async function useCache(lat, lon) {
  const P = S.poi;
  if (S.demo) { const { demoPois } = await import('./demo.js'); P.list = demoPois(); P.status = 'demo'; P.fromCache = false; return; }
  const c = await loadCache(lat, lon);
  if (c) { P.list = c.list; P.status = 'cache'; P.fromCache = true; P.fetchedAt = c.t; }
  else if (!P.list.length) P.status = navigator.onLine ? 'error' : 'offline';
}

/** 2 Hz: distance/bearing for every POI, category filter */
export function poiGeometry() {
  const N = S.nav; if (!N.valid) return;
  const cats = S.settings.poiCats, R = S.settings.poiRadius;
  for (const p of S.poi.list) {
    p.dist = haversine(N.lat, N.lon, p.lat, p.lon);
    p.brg = bearing(N.lat, N.lon, p.lat, p.lon);
    p.on = !!cats[p.cat] && p.dist <= R;
  }
}
export function poiById(id) { return S.poi.list.find(p => p.id === id); }

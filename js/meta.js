// Synchronised metadata for interactive review. Time base: performance.now() (monotonic), t=0 at MediaRecorder start,
// which maps 1:1 to the recorded video timeline. Written to IndexedDB every 2 s so a crash loses at most ~2 s.
import { S } from './state.js';
import { put, getAllFor } from './store.js';
import { trip } from './trip.js';
import { LAYERS } from './settings.js';
import { isNum } from './util.js';
import { R as ROADS } from './roads.js';

const r1 = v => isNum(v) ? Math.round(v * 10) / 10 : null;
const r4 = v => Math.round(v * 10000) / 10000;

export class MetaWriter {
  constructor(rec) {
    this.rec = rec; this.buf = []; this.seq = 0; this.t0 = performance.now(); this.timer = null;
    this.pois = new Set(); this.lastSig = ''; this.lastMarkT = -1; this.openCard = null;
    this.st = { dist0: trip.dist, maxSpeed: 0, moving: 0, maxPitch: 0, maxRoll: 0, lastT: 0 };
  }
  start(t0) { this.t0 = t0; if (!this.timer) this.timer = setInterval(() => this.flush(), 2000); this.event('start', { demo: S.demo, w: this.rec.width, h: this.rec.height }); }
  t() { return Math.round((performance.now() - this.t0)) / 1000; }
  push(o) { this.buf.push(o); }
  /** dynamic state, ~5 Hz */
  sample() {
    const N = S.nav, T = S.tilt, o = S.ori, t = this.t(), st = this.st;
    const ly = LAYERS.reduce((a, [k], i) => a | (S.settings.layers[k] ? 1 << i : 0), 0);
    this.push({
      t, k: 's', la: N.valid ? +N.lat.toFixed(7) : null, lo: N.valid ? +N.lon.toFixed(7) : null,
      sp: N.valid ? r1(N.speed) : null, d: Math.round(trip.dist - st.dist0), cog: r1(N.cog), cs: N.cogState,
      hd: o.status === 'ok' ? r1(o.heading) : null, ce: o.status === 'ok' ? r1(o.camElev) : null,
      pi: r1(T.pitch), ro: r1(T.roll), to: T.ok ? 1 : 0, ac: N.valid ? r1(N.acc) : null, al: N.valid ? r1(N.alt) : null,
      g: !N.valid ? 'none' : N.stale ? 'stale' : 'ok', mm: S.settings.mapMode, z: r1(S.settings.mapZoom), ly, st: ROADS.street || null,
    });
    if (N.valid && !N.stale && isNum(N.speed)) {
      if (N.speedSrc === 'gnss' && N.acc <= 25) st.maxSpeed = Math.max(st.maxSpeed, N.speed);
      if (N.moving && st.lastT) st.moving += t - st.lastT;
    }
    if (T.ok && isNum(T.pitch)) { st.maxPitch = Math.max(st.maxPitch, Math.abs(T.pitch)); st.maxRoll = Math.max(st.maxRoll, Math.abs(T.roll)); }
    st.lastT = t;
  }
  /** on-screen interactive objects, normalised 0-1 to the recorded frame; logged when they change (<=10 Hz) */
  markers(list, W, H) {
    const t = this.t();
    const m = list.map(([p, x, y, w, h, kind, extra]) => extra ? [p.id, r4(x / W), r4(y / H), r4(w / W), r4(h / H), kind, extra] : [p.id, r4(x / W), r4(y / H), r4(w / W), r4(h / H), kind]);
    const sig = m.map(a => a[0] + (a[1] * 200 | 0) + ':' + (a[2] * 200 | 0) + ':' + (a[3] * 200 | 0)).join('|');
    if (sig === this.lastSig && t - this.lastMarkT < 5) return;
    this.lastSig = sig; this.lastMarkT = t;
    this.push({ t, k: 'm', m });
    for (const [p, , , , , kind] of list) if (kind !== 3 && !this.pois.has(p.id)) {
      this.pois.add(p.id);
      this.push({ t, k: 'p', id: p.id, d: kind === 4 ? { type: 'junc', names: p.names, classes: p.classes, lat: p.lat, lon: p.lon } : { name: p.name, nameOrig: p.nameOrig, cat: p.cat, lat: p.lat, lon: p.lon, ele: p.ele, tags: p.tags, approx: p.approx } });
    }
  }
  card(open, poi, box, W, H, type) {
    const t = this.t();
    if (open && box) { this.push({ t, k: 'c', a: 'open', id: poi.id, type, b: [r4(box.x / W), r4(box.y / H), r4(box.w / W), r4(box.h / H)] }); this.openCard = poi.id; }
    else if (this.openCard) { this.push({ t, k: 'c', a: 'close', id: this.openCard }); this.openCard = null; }
  }
  event(e, v) { this.push({ t: this.t(), k: 'u', e, v }); }
  async flush() {
    if (!this.buf.length) return;
    const items = this.buf; this.buf = [];
    try { await put('meta', { recId: this.rec.id, seq: this.seq++, items }); } catch (e) { this.buf = items.concat(this.buf); throw e; }
  }
  async finish() { clearInterval(this.timer); this.timer = null; await this.flush().catch(() => {}); }
  summary(duration) {
    const st = this.st, dist = Math.max(0, trip.dist - st.dist0);
    return { duration, distance: dist, maxSpeed: st.maxSpeed, avgSpeed: st.moving > 5 ? dist / st.moving : null, maxPitch: st.maxPitch, maxRoll: st.maxRoll };
  }
}

/** load and split all metadata of a recording */
export async function loadMeta(recId) {
  const batches = await getAllFor('meta', recId);
  batches.sort((a, b) => a.seq - b.seq);
  const out = { s: [], m: [], c: [], p: {}, u: [] };
  for (const b of batches) for (const it of b.items) {
    if (it.k === 's') out.s.push(it); else if (it.k === 'm') out.m.push(it); else if (it.k === 'c') out.c.push(it);
    else if (it.k === 'p') out.p[it.id] = it.d; else out.u.push(it);
  }
  return out;
}
/** stats from samples only (used for crash recovery and imported trips) */
export function statsFromSamples(s) {
  let dist = 0, maxSpeed = 0, maxPitch = 0, maxRoll = 0, moving = 0, prevT = null;
  for (const x of s) {
    if (isNum(x.d)) dist = Math.max(dist, x.d);
    if (isNum(x.sp) && x.g === 'ok' && isNum(x.ac) && x.ac <= 25) maxSpeed = Math.max(maxSpeed, x.sp);
    if (x.to && isNum(x.pi)) { maxPitch = Math.max(maxPitch, Math.abs(x.pi)); maxRoll = Math.max(maxRoll, Math.abs(x.ro)); }
    if (prevT !== null && isNum(x.sp) && x.sp >= 0.8) moving += x.t - prevT;
    prevT = x.t;
  }
  return { duration: s.length ? s[s.length - 1].t : 0, distance: dist, maxSpeed, avgSpeed: moving > 5 ? dist / moving : null, maxPitch, maxRoll };
}
export const atTime = (arr, t) => { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (arr[mid].t <= t) { r = mid; lo = mid + 1; } else hi = mid - 1; } return r; };

// DEMO MODE ONLY: simulated GNSS / orientation / tilt / POIs for UI testing.
// Everything produced here is flagged (S.demo, on-screen banner, recording metadata 'demo:true').
import { S } from './state.js';
import { ingestFix, injectOri, injectTilt, injectMotion } from './sensors.js';
import { D2R, R2D, now } from './util.js';

const C0 = { lat: 30.6100, lon: 34.8000 };   // arbitrary demo centre
const RAD = 1200;                             // loop radius (m)
let timer = null, oriTimer = null, ang = 0, t0 = 0;

function pos(a) {
  const dN = Math.cos(a) * RAD, dE = Math.sin(a) * RAD;
  return { lat: C0.lat + dN / 111320, lon: C0.lon + dE / (111320 * Math.cos(C0.lat * D2R)) };
}
export function startDemo() {
  stopDemo(); S.demo = true; t0 = now(); ang = 0;
  timer = setInterval(() => {
    const t = (now() - t0) / 1000;
    const v = 9 + 4 * Math.sin(t / 20);                    // 18-47 km/h
    ang += v / RAD;                                        // 1 Hz step
    const p = pos(ang), cog = (ang * R2D + 90) % 360;      // tangent of a clockwise circle
    ingestFix({ t: now(), ts: Date.now(), lat: p.lat, lon: p.lon, acc: 4 + 2 * Math.abs(Math.sin(t / 7)), alt: 520 + 30 * Math.sin(ang * 2), altAcc: 6, speed: v, heading: cog });
  }, 1000);
  oriTimer = setInterval(() => {
    const t = (now() - t0) / 1000, cog = ((ang * R2D + 90) % 360 + 360) % 360;
    const pitch = 8 * Math.sin(t / 6), roll = 6 * Math.sin(t / 4.3);
    const h = cog + 3 * Math.sin(t / 2);                   // camera roughly along COG
    injectOri(h, pitch * 0.3);
    injectTilt(pitch + (Math.random() - 0.5), roll + (Math.random() - 0.5));
    injectMotion(0.4 + Math.random() * 0.3, 5 + Math.random() * 5);
  }, 50);
}
export function stopDemo() { clearInterval(timer); clearInterval(oriTimer); timer = oriTimer = null; S.demo = false; }
export function demoPois() {
  const cats = ['peak', 'viewpoint', 'spring', 'stream', 'nature', 'camp', 'historic', 'place', 'fuel', 'tourism', 'trailhead', 'peak'];
  return cats.map((cat, i) => {
    const a = i * 31 * D2R, d = 800 + (i * 937) % 3600;
    const lat = C0.lat + Math.cos(a) * d / 111320, lon = C0.lon + Math.sin(a) * d / (111320 * Math.cos(C0.lat * D2R));
    return { id: 'demo' + i, cat, lat, lon, name: `נקודת הדגמה ${i + 1}`, nameOrig: '', ele: cat === 'peak' ? 600 + i * 10 : null, tags: { description: 'נקודה מדומה – מצב הדגמה' }, approx: false };
  });
}

/** demo road network (clearly fake names): ring road along the demo loop + 4 radial dirt roads */
export function demoRoadsJson() {
  const els = [], nid = (a, r) => 1e6 + a * 10000 + r;
  const node = (id, a, r) => { const p = { lat: C0.lat + Math.cos(a * D2R) * r / 111320, lon: C0.lon + Math.sin(a * D2R) * r / (111320 * Math.cos(C0.lat * D2R)) }; els.push({ type: 'node', id, ...p }); return id; };
  const ring = [];
  for (let a = 0; a < 360; a += 10) ring.push(node(nid(a, RAD), a, RAD));
  ring.push(ring[0]);
  els.push({ type: 'way', id: 1, nodes: ring, tags: { highway: 'secondary', name: 'כביש ההדגמה (מדומה)' } });
  [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].forEach((a, i) => {
    const ids = [node(nid(a, 300), a, 300), node(nid(a, 800), a, 800), nid(a, RAD), node(nid(a, 1700), a, 1700), node(nid(a, 2300), a, 2300)];
    els.push({ type: 'way', id: 10 + i, nodes: ids, tags: { highway: 'track', name: `דרך עפר מדומה ${i + 1}` } });
  });
  return { elements: els };
}

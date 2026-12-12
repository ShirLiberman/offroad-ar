// Location-based AR: pinhole projection of POIs using the camera's orientation (NOT the vehicle's COG),
// with COG used only to rank relevance. Produces reusable marker objects (no per-frame allocation).
import { S } from './state.js';
import { D2R, angDiff, isNum, clamp } from './util.js';

const MAXM = 30, MAXE = 6;
export const markers = Array.from({ length: MAXM }, () => ({ poi: null, ax: 0, ay: 0, x: 0, y: 0, w: 0, h: 0, dir: false }));
export const edges = Array.from({ length: MAXE }, () => ({ poi: null, side: 1, x: 0, y: 0, w: 0, h: 0 }));
export const arOut = { n: 0, ne: 0, reason: '' };
let cands = [];

/** 2 Hz: rank candidate POIs. COG (when trustworthy) de-prioritises POIs far off the driving direction. */
export function arCandidates() {
  const N = S.nav, useCog = N.moving && N.cogState === 'ok' && isNum(N.cog);
  const list = [];
  for (const p of S.poi.list) {
    if (!p.on || !isNum(p.dist)) continue;
    const off = useCog ? Math.abs(angDiff(p.brg, N.cog)) : 0;
    p.score = p.dist * (1 + Math.max(0, off - 70) / 30);
    list.push(p);
  }
  list.sort((a, b) => a.score - b.score);
  cands = list.slice(0, 80);
}

function overlaps(x, y, w, h, boxes, n) {
  for (let i = 0; i < n; i++) { const b = boxes[i]; if (x < b.x + b.w && x + w > b.x && y < b.y + b.h && y + h > b.y) return true; }
  return false;
}
function hitsHud(x, y, w, h, hud) {
  for (const b of hud) if (x < b.x + b.w && x + w > b.x && y < b.y + b.h && y + h > b.y) return true;
  return false;
}

/**
 * @param cam {W,H,F,cx,cy} canvas-space pinhole params
 * @param measure fn(poi)->label width (cached by caller)
 * @param u layout unit, hud: array of rects to avoid
 */
export function arLayout(cam, measure, u, hud) {
  arOut.n = 0; arOut.ne = 0;
  const o = S.ori, N = S.nav;
  if (!S.settings.layers.ar) { arOut.reason = ''; return; }
  if (o.status !== 'ok') { arOut.reason = 'AR לא זמין – אין חיישן כיוון'; return; }
  if (!N.valid) { arOut.reason = 'AR ממתין למיקום'; return; }
  arOut.reason = '';
  const off = S.settings.headingOffset || 0, f = o.fwd, r = o.right, up = o.up;
  const altOk = isNum(N.alt) && (isNum(N.altAcc) ? N.altAcc <= 25 : N.acc <= 15);
  const maxN = Math.max(3, Math.min(MAXM, S.settings.arMax - (S.perf.level >= 2 ? 4 : 0)));
  const h = 9.5 * u, stem = 3 * u, iconW = 7 * u;
  let leftN = 0, rightN = 0;
  for (const p of cands) {
    if (arOut.n >= maxN && arOut.ne >= MAXE) break;
    const b = (p.brg - off) * D2R;
    let el = 0, hasEl = false;
    if (altOk && isNum(p.ele) && p.dist > 80) { el = Math.atan2(p.ele - N.alt, p.dist) - p.dist / (2 * 6371000) * 0.87; hasEl = true; }
    const ce = Math.cos(el), dx = Math.sin(b) * ce, dy = Math.cos(b) * ce, dz = Math.sin(el);
    const z = dx * f[0] + dy * f[1] + dz * f[2];
    const x = dx * r[0] + dy * r[1] + dz * r[2];
    const y = dx * up[0] + dy * up[1] + dz * up[2];
    let placed = false;
    if (z > 0.2 && arOut.n < maxN) {
      const px = cam.cx + cam.F * x / z, py = cam.cy - cam.F * y / z;
      if (px > -2 * u && px < cam.W + 2 * u && py > -cam.H * 0.2 && py < cam.H * 1.2) {
        const w = iconW + measure(p) + 3 * u;
        const ax = clamp(px, 0, cam.W), ay = clamp(py, cam.H * 0.18, cam.H * 0.8);
        const bx = clamp(ax - w / 2, u, cam.W - w - u);
        for (let lvl = 0; lvl < 4; lvl++) {
          const by = ay - stem - h - lvl * (h + u);
          if (by < cam.H * 0.12) break;
          if (!overlaps(bx, by, w, h, markers, arOut.n) && !overlaps(bx, by, w, h, edges, arOut.ne) && !hitsHud(bx, by, w, h, hud)) {
            const m = markers[arOut.n++];
            m.poi = p; m.ax = ax; m.ay = ay; m.x = bx; m.y = by; m.w = w; m.h = h; m.dir = !hasEl;
            placed = true; break;
          }
        }
        if (!placed) continue; // in view but no room: drop (declutter), no edge arrow
      }
    }
    if (!placed && arOut.ne < MAXE && p.dist < S.settings.poiRadius) {
      const side = x >= 0 ? 1 : -1;
      if ((side > 0 ? rightN : leftN) >= 3) continue;
      const w = iconW + measure(p) + 5 * u;
      for (let lvl = 0; lvl < 6; lvl++) {
        const ey = cam.H * 0.31 + lvl * (h + 1.2 * u);
        if (ey + h > cam.H * 0.92) break;
        let ex = side > 0 ? cam.W - w - (cam.padR || 8 * u) : 2 * u;
        if (hitsHud(ex, ey, w, h, hud)) ex = side > 0 ? ex - 36 * u : (cam.mapRight || 54 * u) + 2 * u;
        if (hitsHud(ex, ey, w, h, hud) || overlaps(ex, ey, w, h, markers, arOut.n) || overlaps(ex, ey, w, h, edges, arOut.ne)) continue;
        const e = edges[arOut.ne++];
        e.poi = p; e.side = side; e.w = w; e.h = h; e.x = ex; e.y = ey;
        side > 0 ? rightN++ : leftN++;
        break;
      }
    }
  }
}

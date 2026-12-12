// Compositor: draws camera video + every HUD layer into ONE canvas. That canvas is both the screen and the
// recording source, so whatever the user sees (including open info cards) is exactly what gets recorded.
import { S } from './state.js';
import { D2R, wrap360, angDiff, isNum, fmtDist, fmtDur, fmtBytes, cardinalHe, metersPerPixel, mercX, mercY, clamp, now } from './util.js';
import { trip, tripElapsed, tripAvg } from './trip.js';
import { mapCache, view, ATTRIBUTION, mapOnlineState } from './map.js';
import { markers, edges, juncs, arOut, arLayout, project } from './ar.js';
import { R as ROADS, roadClassHe } from './roads.js';
import { D as DET, predicted, CLASS_HE, relText } from './detect.js';
import { CATS } from './poi.js';
import { video } from './camera.js';

export const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: false });
export const L = {};            // layout (canvas px)
export const cam = { W: 0, H: 0, F: 1, cx: 0, cy: 0, padR: 0, sx: 0, sy: 0, sw: 0, sh: 0, approx: true };
export const hits = { rec: null, mapPois: [], nMap: 0, card: [], cardBox: null, veh: [], nVeh: 0 };
const FONT = 'system-ui,"Noto Sans Hebrew","Segoe UI",sans-serif';
let C = null;                    // palette
const THEMES = {
  day: { panel: 'rgba(8,12,16,0.52)', ink: '#ffffff', dim: 'rgba(255,255,255,0.70)', acc: '#39c6f4', ok: '#3ddc84', warn: '#ffb020', bad: '#ff5252', red: '#ff3b30', stroke: 'rgba(255,255,255,0.18)', marker: 'rgba(8,12,16,0.72)' },
  night: { panel: 'rgba(0,0,0,0.55)', ink: '#cfd6dc', dim: 'rgba(200,208,216,0.55)', acc: '#d9a441', ok: '#6fbf73', warn: '#d9a441', bad: '#e0604a', red: '#e0453a', stroke: 'rgba(255,255,255,0.12)', marker: 'rgba(0,0,0,0.7)' },
};

// ---------------- layout ----------------
// The composite is ALWAYS 16:9 landscape (1920×1080 or 1280×720), on every device. The backing store never follows
// the screen; only its CSS box does (letterbox / pillarbox, centred), so nothing is ever stretched and recordings
// have the same geometry everywhere. Black bars take the notch / extra width on tall phones (e.g. 19.5:9).
export const ASPECT = 16 / 9;
export function setCanvasSize(short) {
  canvas.width = Math.round(short * ASPECT / 2) * 2; canvas.height = short;
  fitCanvas();
  layout();
}
/** fit the fixed 16:9 canvas inside the viewport without distortion. Safe to call any time (also while recording). */
export function fitCanvas() {
  const vw = innerWidth, vh = innerHeight;
  const w = Math.min(vw, vh * ASPECT), h = w / ASPECT;
  const st = canvas.style;
  st.width = w + 'px'; st.height = h + 'px'; st.left = (vw - w) / 2 + 'px'; st.top = (vh - h) / 2 + 'px';
  // canvas px covered by the HTML menu button on the right edge (0 when it sits in the side bar)
  const scale = canvas.width / Math.max(1, w), bar = (vw - w) / 2;
  cam.padR = Math.max(0, 64 - bar) * scale;
}
export function layout() {
  const W = canvas.width, H = canvas.height, u = Math.min(W, H) / 100, m = 2 * u;
  Object.assign(L, { W, H, u, m });
  L.speed = { x: m, y: m, w: 31 * u, h: 27 * u };
  const tw = Math.min(W * 0.34, 62 * u);
  L.tape = { x: (W - tw) / 2, y: m, w: tw, h: 10 * u };
  const gw = 19 * u, gh = 25 * u;
  L.pitch = { x: W - m - 2 * gw - u, y: m, w: gw, h: gh };
  L.roll = { x: W - m - gw, y: m, w: gw, h: gh };
  const ring = 5.2 * u, rm = 20 * u, Ro = rm + ring;
  L.map = { cx: m + Ro, cy: H - m - Ro, r: rm, R: Ro, ring };
  L.coords = { x: (W - 46 * u) / 2, y: H - m - 3 * u - 8.5 * u, w: 46 * u, h: 8.5 * u };
  L.alt = { x: W - m - 33 * u, y: H - m - 26 * u, w: 33 * u, h: 26 * u };
  L.chips = { y: L.tape.y + L.tape.h + 4.5 * u };
  cam.mapRight = L.map.cx + Ro;
  L.hud = [L.speed, L.tape, L.pitch, L.roll, { x: L.map.cx - Ro, y: L.map.cy - Ro, w: 2 * Ro, h: 2 * Ro }, L.coords, L.alt];
  buildSprites();
  for (const k in panelCache) panelCache[k].dirty = true;
}

// ---------------- sprites (built once per layout) ----------------
const spr = { side: document.createElement('canvas'), front: document.createElement('canvas'), ring: document.createElement('canvas'), icons: {} };
function buildSprites() {
  const u = L.u;
  // side-view 4x4 facing right
  let c = spr.side; c.width = 16 * u; c.height = 9 * u; let g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#e8eef3'; g.strokeStyle = '#0b0f13'; g.lineWidth = 0.35 * u;
  g.beginPath(); g.roundRect(1 * u, 2.6 * u, 14 * u, 3.6 * u, 0.8 * u); g.fill(); g.stroke();          // body
  g.beginPath(); g.moveTo(3 * u, 2.7 * u); g.lineTo(4.2 * u, 0.6 * u); g.lineTo(10.6 * u, 0.6 * u); g.lineTo(12 * u, 2.7 * u); g.closePath(); g.fill(); g.stroke(); // cabin
  g.fillStyle = '#5c7a8c'; g.fillRect(5 * u, 1.1 * u, 2.6 * u, 1.4 * u); g.fillRect(8.1 * u, 1.1 * u, 2.6 * u, 1.4 * u);
  g.fillStyle = '#1a1f24';
  for (const wx of [4 * u, 12 * u]) { g.beginPath(); g.arc(wx, 6.4 * u, 2.1 * u, 0, 7); g.fill(); g.fillStyle = '#9aa7b2'; g.beginPath(); g.arc(wx, 6.4 * u, 0.8 * u, 0, 7); g.fill(); g.fillStyle = '#1a1f24'; }
  g.fillStyle = '#ffd54a'; g.fillRect(14.4 * u, 3.1 * u, 0.6 * u, 0.9 * u);                               // headlight = front
  // front view (driver's perspective: screen right = vehicle right)
  c = spr.front; c.width = 13 * u; c.height = 10 * u; g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#e8eef3'; g.strokeStyle = '#0b0f13'; g.lineWidth = 0.35 * u;
  g.beginPath(); g.moveTo(3 * u, 3.3 * u); g.lineTo(3.8 * u, 0.6 * u); g.lineTo(9.2 * u, 0.6 * u); g.lineTo(10 * u, 3.3 * u); g.closePath(); g.fill(); g.stroke();
  g.beginPath(); g.roundRect(1.4 * u, 3.2 * u, 10.2 * u, 3.4 * u, 0.7 * u); g.fill(); g.stroke();
  g.fillStyle = '#5c7a8c'; g.fillRect(4.2 * u, 1.1 * u, 4.6 * u, 1.8 * u);
  g.fillStyle = '#1a1f24'; g.fillRect(0.6 * u, 5.4 * u, 2.6 * u, 4.2 * u); g.fillRect(9.8 * u, 5.4 * u, 2.6 * u, 4.2 * u);
  g.fillStyle = '#ffd54a'; g.fillRect(2.2 * u, 3.9 * u, 1.4 * u, 0.9 * u); g.fillRect(9.4 * u, 3.9 * u, 1.4 * u, 0.9 * u);
  // compass ring (rotated at draw time)
  const M = L.map, R = M.R, r = M.r;
  c = spr.ring; c.width = c.height = Math.ceil(2 * R); g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
  g.translate(R, R);
  g.fillStyle = 'rgba(8,12,16,0.62)'; g.beginPath(); g.arc(0, 0, R, 0, 2 * Math.PI); g.moveTo(r, 0); g.arc(0, 0, r, 2 * Math.PI, 0, true); g.fill();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let d = 0; d < 360; d += 5) {
    const big = d % 10 === 0, a = d * D2R, s = Math.sin(a), co = -Math.cos(a);
    const r1 = R - 0.4 * u, r2 = R - (big ? 1.7 : 1.0) * u;
    g.strokeStyle = d === 0 ? '#ff3b30' : 'rgba(255,255,255,0.85)'; g.lineWidth = (big ? 0.32 : 0.18) * u;
    g.beginPath(); g.moveTo(s * r1, co * r1); g.lineTo(s * r2, co * r2); g.stroke();
    if (d % 30 === 0) {
      const card = { 0: 'צ', 90: 'מז', 180: 'ד', 270: 'מע' }[d];
      const rt = R - 3.3 * u;
      g.save(); g.translate(s * rt, co * rt); g.rotate(a);
      g.fillStyle = d === 0 ? '#ff3b30' : card ? '#ffffff' : 'rgba(255,255,255,0.8)';
      g.font = `${card ? 700 : 500} ${(card ? 2.5 : 1.85) * u}px ${FONT}`;
      g.direction = card ? 'rtl' : 'ltr';
      g.fillText(card || String(d), 0, 0); g.restore();
    }
  }
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 0.2 * u; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke();
  // POI icons
  for (const k in CATS) {
    const ic = document.createElement('canvas'), sz = Math.ceil(6 * u); ic.width = ic.height = sz;
    const ig = ic.getContext('2d'); ig.font = `${4.4 * u}px ${FONT}`; ig.textAlign = 'center'; ig.textBaseline = 'middle'; ig.fillText(CATS[k].icon, sz / 2, sz / 2 + 0.2 * u);
    spr.icons[k] = ic;
  }
  const jc = document.createElement('canvas'), js = Math.ceil(6 * u); jc.width = jc.height = js;
  const jg = jc.getContext('2d'); jg.strokeStyle = '#ff9f1a'; jg.lineWidth = 1.1 * u; jg.lineCap = 'round';
  jg.beginPath(); jg.moveTo(js / 2, 0.8 * u); jg.lineTo(js / 2, js - 0.8 * u); jg.moveTo(0.8 * u, js / 2); jg.lineTo(js - 0.8 * u, js / 2); jg.stroke();
  jg.fillStyle = '#fff'; jg.beginPath(); jg.arc(js / 2, js / 2, 0.8 * u, 0, 2 * Math.PI); jg.fill();
  spr.icons.junction = jc;
}

// ---------------- primitives ----------------
function panel(r, alpha) { ctx.fillStyle = alpha || C.panel; ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 1.6 * L.u); ctx.fill(); }
function txt(g, s, x, y, size, color, align = 'left', weight = 500, dir = 'ltr') {
  g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.direction = dir; g.fillText(s, x, y);
}
const valColor = (ok, stale) => !ok ? C.dim : stale ? C.warn : C.ink;

// cached text panels, re-rendered at <=5 Hz
const panelCache = {};
function cached(name, r, period, draw) {
  let p = panelCache[name];
  if (!p) p = panelCache[name] = { c: document.createElement('canvas'), t: 0, dirty: true };
  const t = now();
  if (p.dirty || t - p.t > period) {
    if (p.c.width !== Math.ceil(r.w) || p.c.height !== Math.ceil(r.h)) { p.c.width = Math.ceil(r.w); p.c.height = Math.ceil(r.h); }
    const g = p.c.getContext('2d'); g.clearRect(0, 0, p.c.width, p.c.height);
    g.fillStyle = C.panel; g.beginPath(); g.roundRect(0, 0, r.w, r.h, 1.6 * L.u); g.fill();
    g.textBaseline = 'alphabetic';
    draw(g, r.w, r.h); p.t = t; p.dirty = false;
  }
  ctx.drawImage(p.c, r.x, r.y);
}
export function invalidatePanels() { for (const k in panelCache) panelCache[k].dirty = true; }

// ---------------- frame ----------------
export function drawFrame() {
  C = THEMES[S.settings.theme] || THEMES.day;
  const { W, H, u } = L, ly = S.settings.layers;
  ctx.textBaseline = 'alphabetic';
  drawVideo(W, H);
  if (ly.det) drawVehicles(u); else hits.nVeh = 0;
  if (ly.ar || ly.junc) drawAR(u); else { arOut.n = arOut.ne = arOut.nj = 0; }
  if (ly.street) drawStreet(u);
  if (ly.speed) drawSpeed();
  if (ly.compass) drawTape();
  if (ly.incl) { drawIncl(L.pitch, true); drawIncl(L.roll, false); }
  if (ly.map) drawMap();
  if (ly.coords) drawCoords();
  if (ly.alt) drawAlt(); else hits.rec = null;
  drawChips();
  if (ly.map || ly.ar) { ctx.textBaseline = 'alphabetic'; txt(ctx, ATTRIBUTION + ' · POI: Overpass/OSM', W / 2, H - 0.9 * u, 1.75 * u, 'rgba(255,255,255,0.8)', 'center', 400); }
  drawCard();
}

function drawVideo(W, H) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const hf = clamp(S.settings.hfov, 20, 140) * D2R;
  if (S.cam.status === 'ok' && vw && video.readyState >= 2) {
    const s = Math.max(W / vw, H / vh), sw = W / s, sh = H / s, sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, W, H);
    cam.F = (Math.max(vw, vh) / 2) / Math.tan(hf / 2) * s;
    Object.assign(cam, { sx, sy, sw, sh, s });
  } else {
    const gr = ctx.createLinearGradient(0, 0, 0, H); // only when camera is missing
    gr.addColorStop(0, '#1b2733'); gr.addColorStop(0.5, '#2c3a44'); gr.addColorStop(1, '#3a3226');
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
    cam.F = (W / 2) / Math.tan(hf / 2);
    txt(ctx, S.cam.err || 'ממתין למצלמה…', W / 2, H * 0.5, 3.2 * L.u, 'rgba(255,255,255,0.75)', 'center', 600, 'rtl');
  }
  cam.W = W; cam.H = H; cam.cx = W / 2; cam.cy = H / 2;
  cam.approx = !S.settings.fovCalibrated;
}

// ---------------- AR ----------------
function labelW(p) {
  if (p._lwu !== L.u) {
    ctx.font = `600 ${2.9 * L.u}px ${FONT}`; const a = ctx.measureText(short(nm(p))).width;
    ctx.font = `500 ${2.4 * L.u}px ${FONT}`; const b = ctx.measureText('00.0 ק״מ').width;
    p._lw = Math.max(a, b); p._lwu = L.u;
  }
  return p._lw;
}
const short = s => s.length > 22 ? s.slice(0, 21) + '…' : s;
const nm = p => p.name || CATS[p.cat]?.he || 'צומת';
function drawAR(u) {
  arLayout(cam, labelW, u, L.hud);
  ctx.textBaseline = 'alphabetic';
  for (let i = 0; i < arOut.nj; i++) {
    const m = juncs[i], p = m.poi, col = '#ff9f1a';
    ctx.strokeStyle = col; ctx.lineWidth = 0.35 * u;
    ctx.beginPath(); ctx.moveTo(m.ax, m.y + m.h); ctx.lineTo(m.ax, m.ay); ctx.stroke();
    ctx.fillStyle = 'rgba(255,159,26,0.45)'; ctx.beginPath(); ctx.ellipse(m.ax, m.ay, 3 * u, 1 * u, 0, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
    ctx.fillStyle = C.marker; ctx.beginPath(); ctx.roundRect(m.x, m.y, m.w, m.h, 1.2 * u); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 0.25 * u; ctx.stroke();
    ctx.drawImage(spr.icons.junction, m.x + m.w - 6.6 * u, m.y + (m.h - 6 * u) / 2);
    const tx = m.x + m.w - 7.4 * u;
    txt(ctx, short(nm(p)), tx, m.y + 4.2 * u, 2.9 * u, C.ink, 'right', 600, 'rtl');
    txt(ctx, 'צומת · ' + fmtDist(p.dist), tx, m.y + 7.9 * u, 2.4 * u, C.dim, 'right', 500, 'rtl');
  }
  for (let i = 0; i < arOut.n; i++) {
    const m = markers[i], p = m.poi, col = m.dir ? C.warn : C.acc;
    ctx.strokeStyle = col; ctx.lineWidth = 0.35 * u;
    ctx.beginPath(); ctx.moveTo(m.ax, m.y + m.h); ctx.lineTo(m.ax, m.ay); ctx.stroke();
    if (m.dir) { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(m.ax - 1.2 * u, m.ay - 1.6 * u); ctx.lineTo(m.ax + 1.2 * u, m.ay - 1.6 * u); ctx.lineTo(m.ax, m.ay); ctx.fill(); }
    else { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(m.ax, m.ay, 0.9 * u, 0, 7); ctx.fill(); }
    ctx.fillStyle = C.marker; ctx.beginPath(); ctx.roundRect(m.x, m.y, m.w, m.h, 1.2 * u); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 0.25 * u; if (m.dir) ctx.setLineDash([0.8 * u, 0.6 * u]); ctx.stroke(); ctx.setLineDash([]);
    ctx.drawImage(spr.icons[p.cat], m.x + m.w - 6.6 * u, m.y + (m.h - 6 * u) / 2);
    const tx = m.x + m.w - 7.4 * u;
    txt(ctx, short(nm(p)), tx, m.y + 4.2 * u, 2.9 * u, C.ink, 'right', 600, 'rtl');
    txt(ctx, fmtDist(p.dist), tx, m.y + 7.9 * u, 2.4 * u, C.dim, 'right', 500, 'rtl');
  }
  for (let i = 0; i < arOut.ne; i++) {
    const e = edges[i], p = e.poi, x = e.x, y = e.y;
    ctx.fillStyle = C.marker; ctx.beginPath(); ctx.roundRect(x, y, e.w, e.h, 1.2 * u); ctx.fill();
    ctx.fillStyle = C.acc; ctx.beginPath();
    const ax = e.side > 0 ? x + e.w - 1 * u : x + 1 * u, d = e.side > 0 ? 1 : -1;
    ctx.moveTo(ax, y + e.h / 2); ctx.lineTo(ax - d * 2.2 * u, y + e.h / 2 - 2 * u); ctx.lineTo(ax - d * 2.2 * u, y + e.h / 2 + 2 * u); ctx.fill();
    const ix = e.side > 0 ? x + e.w - 9.4 * u : x + 3 * u;
    ctx.drawImage(spr.icons[p.cat], ix, y + (e.h - 6 * u) / 2);
    const tx = e.side > 0 ? ix - 0.8 * u : ix + 6.8 * u + labelW(p);
    txt(ctx, short(nm(p)), tx, y + 4.2 * u, 2.9 * u, C.ink, 'right', 600, 'rtl');
    txt(ctx, fmtDist(p.dist), tx, y + 7.9 * u, 2.4 * u, C.dim, 'right', 500, 'rtl');
  }
}

// ---------------- speed / distance ----------------
function drawSpeed() {
  cached('speed', L.speed, 200, (g, w, h) => {
    const u = L.u, N = S.nav, ok = N.valid && isNum(N.speed);
    txt(g, ok ? String(Math.round(N.speed * 3.6)) : '—', 2 * u, 13.5 * u, 12.5 * u, valColor(ok, N.stale), 'left', 700);
    txt(g, 'קמ״ש', w - 2 * u, 5 * u, 2.6 * u, C.dim, 'right', 500, 'rtl');
    if (!ok) txt(g, N.valid ? 'מהירות לא זמינה' : (S.geo.err || 'אין GNSS'), w - 2 * u, 13 * u, 2.3 * u, C.warn, 'right', 500, 'rtl');
    else if (N.stale) txt(g, 'לא עדכני', w - 2 * u, 13 * u, 2.3 * u, C.warn, 'right', 500, 'rtl');
    txt(g, (trip.dist / 1000).toFixed(2), 2 * u, 19.3 * u, 4.4 * u, C.ink, 'left', 650);
    txt(g, 'ק״מ', w - 2 * u, 19.3 * u, 2.4 * u, C.dim, 'right', 500, 'rtl');
    const avg = tripAvg();
    txt(g, `זמן ${fmtDur(tripElapsed())}`, w - 2 * u, 23 * u, 2.4 * u, C.dim, 'right', 500, 'rtl');
    txt(g, `ממוצע ${avg === null ? '—' : Math.round(avg * 3.6)} · מרבית ${trip.maxSpeed ? Math.round(trip.maxSpeed * 3.6) : '—'} קמ״ש`, w - 2 * u, 26 * u, 2.3 * u, C.dim, 'right', 500, 'rtl');
  });
}

// ---------------- compass tape ----------------
function drawTape() {
  const r = L.tape, u = L.u, o = S.ori, N = S.nav;
  let hd = null, src = '';
  if (o.status === 'ok' && isNum(o.heading)) { hd = o.heading; src = 'cam'; }
  else if (isNum(N.cog)) { hd = N.cog; src = 'cog'; }
  panel(r);
  ctx.save(); ctx.beginPath(); ctx.rect(r.x + u, r.y, r.w - 2 * u, r.h); ctx.clip();
  const cx = r.x + r.w / 2, ppd = r.w / 100, base = r.y + r.h;
  if (hd !== null) {
    const d0 = Math.floor((hd - 52) / 5) * 5;
    ctx.lineWidth = 0.22 * u; ctx.textBaseline = 'alphabetic';
    for (let d = d0; d <= hd + 52; d += 5) {
      const x = cx + (d - hd) * ppd, dd = wrap360(d), big = dd % 10 === 0;
      ctx.strokeStyle = dd === 0 ? C.red : 'rgba(255,255,255,0.8)';
      ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, base - (big ? 2.6 : 1.4) * u); ctx.stroke();
      if (dd % 30 === 0 || dd % 45 === 0) {
        const card = dd % 45 === 0 ? cardinalHe(dd) : null;
        if (card || dd % 30 === 0) txt(ctx, card && dd % 90 === 0 ? card : String(dd), x, base - 3.3 * u, (card && dd % 90 === 0 ? 2.8 : 2.1) * u, dd === 0 ? C.red : C.ink, 'center', card ? 700 : 500, card ? 'rtl' : 'ltr');
      }
    }
  }
  ctx.restore();
  ctx.fillStyle = C.red; ctx.beginPath(); ctx.moveTo(cx - 1.2 * u, r.y); ctx.lineTo(cx + 1.2 * u, r.y); ctx.lineTo(cx, r.y + 1.8 * u); ctx.fill();
  // numeric box
  const bw = 15 * u, bx = cx - bw / 2, by = r.y + r.h + 0.6 * u;
  ctx.fillStyle = C.panel; ctx.beginPath(); ctx.roundRect(bx, by, bw, 3.6 * u, u); ctx.fill();
  txt(ctx, hd === null ? '—' : `${Math.round(hd).toString().padStart(3, '0')}° ${cardinalHe(hd)}`, cx, by + 2.8 * u, 2.6 * u, hd === null ? C.dim : src === 'cog' ? C.warn : C.ink, 'center', 650, 'rtl');
  const cogTxt = N.cogState === 'ok' ? `COG ${Math.round(N.cog)}°` : N.cogState === 'held' ? `COG ${Math.round(N.cog)}° (שמור)` : 'COG —';
  txt(ctx, cogTxt, bx + bw + u, by + 2.6 * u, 2.1 * u, N.cogState === 'ok' ? C.dim : C.warn, 'left', 500, 'rtl');
  const vLock = o.src === 'cog' && src === 'cam';
  txt(ctx, src === 'cog' ? 'מצפן לפי COG' : vLock ? 'לפי כיוון נסיעה' : (S.settings.headingCalibrated ? 'אמיתי' : 'לא מכויל'), bx - u, by + 2.6 * u, 2.1 * u, src === 'cog' || vLock || !S.settings.headingCalibrated ? C.warn : C.dim, 'right', 500, 'rtl');
}

// ---------------- inclinometers ----------------
function drawIncl(r, isPitch) {
  const u = L.u, T = S.tilt;
  panel(r);
  const v = isPitch ? T.pitch : T.roll, have = isNum(v), ok = have && T.ok;
  const a = have ? v : 0, lim = isPitch ? [20, 30] : [15, 25], mag = Math.abs(a);
  const col = !ok ? C.dim : mag >= lim[1] ? C.bad : mag >= lim[0] ? C.warn : C.ok;
  const cx = r.x + r.w / 2, cy = r.y + 10.5 * u;
  // scale arc +-45
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 0.2 * u;
  for (let d = -40; d <= 40; d += 10) {
    const t = (isPitch ? 0 : -90) * D2R + d * D2R, rr = 8.2 * u;
    const ang = isPitch ? Math.PI + t : t; // pitch scale on the left side, roll scale on top
    const x1 = cx + Math.cos(ang) * rr, y1 = cy + Math.sin(ang) * rr, x2 = cx + Math.cos(ang) * (rr - (d % 20 ? 0.7 : 1.3) * u), y2 = cy + Math.sin(ang) * (rr - (d % 20 ? 0.7 : 1.3) * u);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  // vehicle sprite rotated
  const sp = isPitch ? spr.side : spr.front;
  ctx.save(); ctx.translate(cx, cy); ctx.rotate((isPitch ? -a : a) * D2R);
  ctx.globalAlpha = ok ? 1 : 0.5; ctx.drawImage(sp, -sp.width / 2, -sp.height / 2); ctx.restore(); ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.setLineDash([0.6 * u, 0.6 * u]); ctx.beginPath(); ctx.moveTo(r.x + 1.5 * u, cy); ctx.lineTo(r.x + r.w - 1.5 * u, cy); ctx.stroke(); ctx.setLineDash([]);
  txt(ctx, have ? `${Math.round(mag)}°` : '—', cx, r.y + 21 * u, 4 * u, col, 'center', 700);
  let lab;
  if (!have) lab = 'לא זמין';
  else if (!T.ok) lab = 'לא אמין · ' + T.reason;
  else if (isPitch) lab = mag < 2 ? 'מישור' : a > 0 ? 'עלייה' : 'ירידה';
  else lab = mag < 2 ? 'מאוזן' : a > 0 ? 'נטייה לימין' : 'נטייה לשמאל';
  txt(ctx, lab, cx, r.y + 24 * u, 2.2 * u, ok ? C.dim : C.warn, 'center', 500, 'rtl');
  txt(ctx, isPitch ? 'אורכי' : 'צידי', r.x + r.w - 1.2 * u, r.y + 2.8 * u, 2 * u, C.dim, 'right', 500, 'rtl');
}

// ---------------- round map + compass ring ----------------
let trackPath = null, trackFor = -1;
function proj(lat, lon, out) {
  const ws = 512 * 2 ** view.zoom, b = -view.bearing * D2R;
  const dx = mercX(lon, ws) - mercX(view.lon, ws), dy = mercY(lat, ws) - mercY(view.lat, ws);
  out[0] = dx * Math.cos(b) - dy * Math.sin(b); out[1] = dx * Math.sin(b) + dy * Math.cos(b);
  return out;
}
const pt = [0, 0];
function drawMap() {
  const M = L.map, u = L.u, N = S.nav, { cx, cy, r } = M;
  // ring (rotates with map in COG-up mode)
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(-view.bearing * D2R); ctx.drawImage(spr.ring, -M.R, -M.R); ctx.restore();
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.clip();
  const st = mapOnlineState();
  if (view.ready && mapCache.width) ctx.drawImage(mapCache, cx - mapCache.width / 2, cy - mapCache.height / 2);
  else { ctx.fillStyle = '#1a2128'; ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r); }
  // track (rebuilt only when the map image changes)
  if (trackFor !== view.t) {
    trackFor = view.t; trackPath = new Path2D();
    const tr = trip.track; let first = true;
    for (let i = Math.max(0, tr.length - 1500); i < tr.length; i++) {
      proj(tr[i][1], tr[i][0], pt);
      if (first) { trackPath.moveTo(cx + pt[0], cy + pt[1]); first = false; } else trackPath.lineTo(cx + pt[0], cy + pt[1]);
    }
  }
  ctx.strokeStyle = '#e0409b'; ctx.lineWidth = 0.7 * u; ctx.lineJoin = 'round'; ctx.stroke(trackPath);
  // POIs
  hits.nMap = 0;
  for (const p of S.poi.list) {
    if (!p.on) continue;
    proj(p.lat, p.lon, pt);
    if (pt[0] * pt[0] + pt[1] * pt[1] > (r - 2 * u) ** 2) continue;
    const x = cx + pt[0], y = cy + pt[1];
    ctx.fillStyle = 'rgba(8,12,16,0.75)'; ctx.beginPath(); ctx.arc(x, y, 2.1 * u, 0, 7); ctx.fill();
    ctx.drawImage(spr.icons[p.cat], x - 2 * u, y - 2 * u, 4 * u, 4 * u);
    if (hits.nMap < 60) { const h = hits.mapPois[hits.nMap] || (hits.mapPois[hits.nMap] = {}); h.poi = p; h.x = x - 3 * u; h.y = y - 3 * u; h.w = 6 * u; h.h = 6 * u; hits.nMap++; }
  }
  // vehicle
  if (N.valid) {
    proj(N.lat, N.lon, pt);
    const x = cx + pt[0], y = cy + pt[1], held = N.cogState !== 'ok';
    const dir = isNum(N.cog) ? N.cog - view.bearing : null;
    ctx.save(); ctx.translate(x, y);
    if (dir !== null) {
      ctx.rotate(dir * D2R);
      ctx.beginPath(); ctx.moveTo(0, -3.2 * u); ctx.lineTo(2.2 * u, 2.4 * u); ctx.lineTo(0, 1.2 * u); ctx.lineTo(-2.2 * u, 2.4 * u); ctx.closePath();
      ctx.fillStyle = held ? 'rgba(255,176,32,0.55)' : '#ff8a00'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 0.3 * u; ctx.stroke();
    } else { ctx.fillStyle = '#ff8a00'; ctx.beginPath(); ctx.arc(0, 0, 1.4 * u, 0, 7); ctx.fill(); ctx.strokeStyle = '#000'; ctx.stroke(); }
    ctx.restore();
    // accuracy circle
    const mpp = metersPerPixel(N.lat, view.zoom), ar = N.acc / mpp;
    if (ar > 2 * u) { ctx.strokeStyle = 'rgba(57,198,244,0.6)'; ctx.lineWidth = 0.2 * u; ctx.beginPath(); ctx.arc(x, y, ar, 0, 7); ctx.stroke(); }
  }
  ctx.restore();
  // scale bar
  const lat = N.valid ? N.lat : view.lat, mpp = metersPerPixel(lat, view.zoom), maxM = mpp * r * 0.7;
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  let sm = nice[0]; for (const n of nice) if (n <= maxM) sm = n;
  const sw = sm / mpp, sx = cx - sw / 2, sy = cy + r * 0.72;
  ctx.fillStyle = 'rgba(8,12,16,0.6)'; ctx.fillRect(sx - u, sy - 3.2 * u, sw + 2 * u, 4.2 * u);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 0.3 * u; ctx.beginPath(); ctx.moveTo(sx, sy - 0.8 * u); ctx.lineTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy - 0.8 * u); ctx.stroke();
  txt(ctx, sm >= 1000 ? `${sm / 1000} ק״מ` : `${sm} מ׳`, cx, sy - 1 * u, 2 * u, '#fff', 'center', 600, 'rtl');
  // mode + map state
  const mode = S.settings.mapMode === 'cog' ? 'כיוון נסיעה למעלה' : 'צפון למעלה';
  const lx = cx + M.R + u;
  txt(ctx, mode, lx, cy + M.R - 0.5 * u, 2.1 * u, C.dim, 'left', 500, 'rtl');
  if (S.settings.mapMode === 'cog' && N.cogState !== 'ok') txt(ctx, 'COG לא אמין – ערך אחרון', lx, cy + M.R - 3.2 * u, 2.1 * u, C.warn, 'left', 500, 'rtl');
  const msg = st === 'offline' ? 'אין אינטרנט – מפה לא מעודכנת' : st === 'degraded' ? 'שגיאת אריחי מפה' : st === 'nomap' ? (S.map.err || 'מפה לא זמינה') : null;
  if (msg) txt(ctx, msg, lx, cy + M.R - (S.settings.mapMode === 'cog' && N.cogState !== 'ok' ? 5.9 : 3.2) * u, 2.1 * u, C.warn, 'left', 500, 'rtl');
}

// ---------------- coordinates ----------------
function drawCoords() {
  cached('coords', L.coords, 250, (g, w, h) => {
    const u = L.u, N = S.nav;
    const s = N.valid ? `${N.lat.toFixed(6)}, ${N.lon.toFixed(6)}` : '—';
    txt(g, s, w / 2, 5.2 * u, 3.6 * u, valColor(N.valid, N.stale), 'center', 650);
    txt(g, N.valid ? (N.stale ? 'WGS84 DD · לא עדכני' : 'WGS84 DD') : (S.geo.err || 'ממתין ל-GNSS'), w / 2, 7.7 * u, 2 * u, N.stale ? C.warn : C.dim, 'center', 500, 'rtl');
  });
}

// ---------------- altitude / accuracy / record ----------------
function drawAlt() {
  const r = L.alt, u = L.u;
  cached('alt', r, 250, (g, w, h) => {
    const N = S.nav, R = S.rec;
    const altOk = N.valid && isNum(N.alt);
    txt(g, 'גובה', w - 2 * u, 4.4 * u, 2.3 * u, C.dim, 'right', 500, 'rtl');
    txt(g, altOk ? `${Math.round(N.alt)} מ׳` : '—', w - 9 * u, 4.6 * u, 3.6 * u, valColor(altOk, N.stale), 'right', 650, 'rtl');
    txt(g, altOk ? `GNSS · מעל אליפסואיד WGS84${isNum(N.altAcc) ? ` · ±${Math.round(N.altAcc)}` : ''}` : 'גובה לא זמין', w - 2 * u, 7.6 * u, 1.9 * u, C.dim, 'right', 400, 'rtl');
    const acc = N.valid ? N.acc : null, ac = acc === null ? C.dim : acc <= 10 ? C.ok : acc <= 25 ? C.warn : C.bad;
    txt(g, 'דיוק', w - 2 * u, 11.6 * u, 2.3 * u, C.dim, 'right', 500, 'rtl');
    txt(g, acc === null ? '—' : `±${Math.round(acc)} מ׳`, w - 9 * u, 11.8 * u, 3.2 * u, ac, 'right', 650, 'rtl');
    if (R.active) {
      const el = (now() - R.t0) / 1000;
      txt(g, fmtDur(el), w - 14 * u, 19.4 * u, 3.4 * u, C.ink, 'right', 650);
      txt(g, `~${fmtBytes(Math.max(R.bytes, el * (R.bps || 0) / 8))} · ${R.label || ''}`, w - 14 * u, 23 * u, 1.9 * u, C.dim, 'right', 500);
    } else {
      txt(g, S.app === 'stopping' ? 'שומר…' : 'הקלטה', w - 14 * u, 19.6 * u, 2.6 * u, C.dim, 'right', 500, 'rtl');
      if (R.warn) txt(g, R.warn, w - 14 * u, 23 * u, 1.9 * u, C.warn, 'right', 500, 'rtl');
    }
  });
  // record button drawn live (blink)
  const bx = r.x + 6.5 * u, by = r.y + 19 * u, br = 4.6 * u;
  ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.beginPath(); ctx.arc(bx, by, br + 0.8 * u, 0, 7); ctx.fill();
  if (S.rec.active) {
    ctx.fillStyle = C.red; ctx.beginPath(); ctx.roundRect(bx - 2 * u, by - 2 * u, 4 * u, 4 * u, 0.6 * u); ctx.fill();
    if ((now() / 500 | 0) % 2) { ctx.fillStyle = C.red; ctx.beginPath(); ctx.arc(r.x + r.w - 2.5 * u, r.y + 17.5 * u, 1 * u, 0, 7); ctx.fill(); }
  } else { ctx.fillStyle = S.app === 'stopping' ? C.dim : C.red; ctx.beginPath(); ctx.arc(bx, by, br * 0.62, 0, 7); ctx.fill(); }
  hits.rec = { x: bx - br - 2 * u, y: by - br - 2 * u, w: 2 * br + 4 * u, h: 2 * br + 4 * u };
}

// ---------------- status chips ----------------
export const chips = [];
function drawChips() {
  if (!chips.length) return;
  const u = L.u, y = L.chips.y, size = 2.2 * u;
  ctx.font = `600 ${size}px ${FONT}`;
  let total = 0; const ws = chips.map(c => { const w = ctx.measureText(c.text).width + 3 * u; total += w + u; return w; });
  let x = (L.W + total) / 2 - u; // RTL flow: first chip on the right
  chips.forEach((c, i) => {
    const w = ws[i]; x -= w;
    ctx.fillStyle = c.level === 'demo' ? 'rgba(124,58,237,0.85)' : c.level === 'bad' ? 'rgba(180,30,30,0.8)' : c.level === 'warn' ? 'rgba(120,80,0,0.8)' : 'rgba(8,12,16,0.6)';
    ctx.beginPath(); ctx.roundRect(x, y, w, 3.6 * u, 1.8 * u); ctx.fill();
    txt(ctx, c.text, x + w / 2, y + 2.6 * u, size, '#fff', 'center', 600, 'rtl');
    x -= u;
  });
}

// ---------------- detected vehicles ----------------
const VCOL = { car: '#4fc3f7', motorcycle: '#ffca28', bus: '#ce93d8', truck: '#ce93d8' };
const BX = { x: 0, y: 0, w: 0, h: 0 };
function drawVehicles(u) {
  hits.nVeh = 0;
  const t = now();
  for (const tr of DET.tracks) {
    if (tr.hits < 2) continue;                         // suppress one-frame false positives
    const b = predicted(tr, t, BX), col = VCOL[tr.cls] || C.acc, sel = S.ui.card?.obj === tr;
    const c = Math.min(b.w, b.h) * 0.25;
    ctx.strokeStyle = col; ctx.lineWidth = (sel ? 0.6 : 0.38) * u;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y + c); ctx.lineTo(b.x, b.y); ctx.lineTo(b.x + c, b.y);
    ctx.moveTo(b.x + b.w - c, b.y); ctx.lineTo(b.x + b.w, b.y); ctx.lineTo(b.x + b.w, b.y + c);
    ctx.moveTo(b.x + b.w, b.y + b.h - c); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.lineTo(b.x + b.w - c, b.y + b.h);
    ctx.moveTo(b.x + c, b.y + b.h); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x, b.y + b.h - c);
    ctx.stroke();
    if (sel) { ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(b.x, b.y, b.w, b.h); }
    const lab = `${CLASS_HE[tr.cls] || ''} · ${fmtDist(tr.dist)}`;
    ctx.font = `600 ${2.3 * u}px ${FONT}`; const lw = ctx.measureText(lab).width + 2 * u;
    const ly = b.y > 4 * u ? b.y - 3.4 * u : b.y + 0.4 * u;
    ctx.fillStyle = 'rgba(8,12,16,0.7)'; ctx.fillRect(b.x, ly, lw, 3 * u);
    txt(ctx, lab, b.x + lw - u, ly + 2.3 * u, 2.3 * u, col, 'right', 600, 'rtl');
    const h = hits.veh[hits.nVeh] || (hits.veh[hits.nVeh] = {}); h.poi = tr; h.x = b.x; h.y = Math.min(b.y, ly); h.w = Math.max(b.w, lw); h.h = b.h + (b.y - h.y); hits.nVeh++;
  }
}

// ---------------- street name painted on the road ahead ----------------
const SP = { x: 0, y: 0, z: 0 };
function drawStreet(u) {
  const name = ROADS.street;
  let sub = '';
  if (name && ROADS.nextJunc) sub = `צומת בעוד ${fmtDist(ROADS.nextJunc.d)}`;
  const text = name || (ROADS.ways.length ? 'מחוץ לדרכים ממופות' : null);
  if (!text) return;
  ctx.font = `700 ${3.4 * u}px ${FONT}`; const tw = ctx.measureText(text).width;
  ctx.font = `500 ${2.2 * u}px ${FONT}`; const sw = sub ? ctx.measureText(sub).width : 0;
  const w = Math.max(tw, sw) + 5 * u, h = sub ? 8 * u : 5.4 * u;
  let x = (L.W - w) / 2, y = L.coords.y - h - 1.5 * u, onRoad = false;
  // anchor on the road plane ~16 m ahead of the camera when orientation is known
  if (S.ori.status === 'ok' && S.cam.status === 'ok' && isNum(S.ori.heading)) {
    const D = 16, el = -Math.atan2(S.settings.camHeight || 1.3, D) * 180 / Math.PI;
    if (project(S.ori.heading, el, SP) && SP.y > L.H * 0.45) { x = clamp(SP.x - w / 2, L.u, L.W - w - L.u); y = Math.min(SP.y - h / 2, L.coords.y - h - 1.5 * u); onRoad = true; }
  }
  ctx.save();
  if (onRoad) { ctx.translate(x + w / 2, y + h); ctx.transform(1, 0, 0, 0.82, 0, 0); ctx.translate(-(x + w / 2), -(y + h)); }
  ctx.fillStyle = name ? 'rgba(12,60,30,0.78)' : 'rgba(8,12,16,0.6)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 1.2 * u); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 0.25 * u; ctx.stroke();
  txt(ctx, text, x + w / 2, y + 4 * u, 3.4 * u, name ? '#fff' : C.dim, 'center', 700, 'rtl');
  if (sub) txt(ctx, sub, x + w / 2, y + 7 * u, 2.2 * u, '#cfe8d4', 'center', 500, 'rtl');
  ctx.restore();
}

// ---------------- info card (drawn into the recording) ----------------
function drawCard() {
  hits.card.length = 0; hits.cardBox = null;
  const cd = S.ui.card; if (!cd) return;
  const p = cd.obj, u = L.u, N = S.nav, moving = N.valid && isNum(N.speed) && N.speed > 10 / 3.6;
  const w = 62 * u, rows = [];
  let title, icon, buttons = [], note = '';
  if (cd.type === 'veh') {
    const gone = !DET.tracks.includes(p);
    title = CLASS_HE[p.cls] || 'רכב'; icon = null;
    rows.push(['ודאות זיהוי', `${Math.round(p.score * 100)}%`]);
    rows.push(['מרחק משוער', fmtDist(p.dist)]);
    rows.push(['כיוון', isNum(p.brg) ? `${Math.round(p.brg)}° ${cardinalHe(p.brg)}` : '—']);
    rows.push(['תנועה יחסית', relText(p.rel)]);
    rows.push(['במעקב', `${((p.t - p.born) / 1000).toFixed(1)} ש׳${gone ? ' · יצא מהתמונה' : ''}`]);
    note = 'הערכה מתוך התמונה בלבד · ללא זיהוי לוחית או נהג';
  } else if (cd.type === 'junc') {
    title = 'צומת'; icon = spr.icons.junction;
    rows.push(['דרכים', p.names.join(' / ')]);
    rows.push(['סוג', [...new Set(p.classes.map(roadClassHe))].join(', ')]);
    rows.push(['מרחק', fmtDist(p.dist)]);
    rows.push(['אזימוט', isNum(p.brg) ? `${Math.round(p.brg)}° ${cardinalHe(p.brg)}` : '—']);
    rows.push(['קואורדינטות', `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`]);
    if (!moving) buttons.push(['Google Maps', 'gmaps']);
    note = 'מקור: OpenStreetMap';
  } else {
    title = p.name || CATS[p.cat].he; icon = spr.icons[p.cat];
    rows.push(['סוג', CATS[p.cat].he]);
    rows.push(['מרחק', fmtDist(p.dist)]);
    rows.push(['אזימוט', isNum(p.brg) ? `${Math.round(p.brg)}° ${cardinalHe(p.brg)} (צפון אמיתי)` : '—']);
    if (!moving) {
      rows.push(['קואורדינטות', `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}${p.approx ? ' (מרכז)' : ''}`]);
      if (isNum(p.ele)) rows.push(['גובה', `${Math.round(p.ele)} מ׳ (OSM)`]);
      const d = p.tags['description:he'] || p.tags.description; if (d) rows.push(['תיאור', d.length > 70 ? d.slice(0, 69) + '…' : d]);
      buttons.push(['Google Maps', 'gmaps']);
      const link = cardLink(p); if (link) buttons.push([link.label, 'link']);
    }
  }
  if (moving && cd.type !== 'veh') note = 'פרטים נוספים ופעולות – בעצירה';
  const h = 9 * u + rows.length * 4.2 * u + (buttons.length ? 8 * u : 4 * u);
  const x = (L.W - w) / 2, y = Math.max(L.u * 14, (L.H - h) / 2 - 6 * u);
  hits.cardBox = { x, y, w, h };
  ctx.fillStyle = 'rgba(10,14,18,0.9)'; ctx.beginPath(); ctx.roundRect(x, y, w, h, 2 * u); ctx.fill();
  ctx.strokeStyle = cd.type === 'veh' ? (VCOL[p.cls] || C.acc) : cd.type === 'junc' ? '#ff9f1a' : C.acc; ctx.lineWidth = 0.25 * u; ctx.stroke();
  if (icon) ctx.drawImage(icon, x + w - 7.5 * u, y + 1.2 * u);
  txt(ctx, short(title), x + w - (icon ? 8.5 : 2.5) * u, y + 5.6 * u, 3.4 * u, C.ink, 'right', 700, 'rtl');
  let yy = y + 10.5 * u;
  for (const [k, v] of rows) { txt(ctx, k, x + w - 2.5 * u, yy, 2.3 * u, C.dim, 'right', 500, 'rtl'); const vs = String(v); txt(ctx, vs.length > 40 ? vs.slice(0, 39) + '…' : vs, x + w - 16 * u, yy, 2.4 * u, C.ink, 'right', 500, 'rtl'); yy += 4.2 * u; }
  txt(ctx, '✕', x + 2.5 * u, y + 5 * u, 3 * u, C.dim, 'left', 600); hits.card.push({ act: 'close', x, y, w: 8 * u, h: 8 * u });
  buttons.forEach(([label, act], i) => {
    const bw = 17 * u, bh = 5 * u, bx = x + w - 19 * u * (i + 1), by = y + h - bh - 1.6 * u;
    ctx.fillStyle = '#1d2731'; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, u); ctx.fill();
    txt(ctx, label, bx + bw / 2, by + 3.4 * u, 2.3 * u, C.ink, 'center', 600, 'rtl'); hits.card.push({ act, x: bx, y: by, w: bw, h: bh });
  });
  if (note && !buttons.length) txt(ctx, note, x + w / 2, y + h - 1.8 * u, 2.1 * u, moving && cd.type !== 'veh' ? C.warn : C.dim, 'center', 500, 'rtl');
}
export function cardLink(p) {
  const t = p.tags || {};
  const wp = t['wikipedia:he'] ? 'he:' + t['wikipedia:he'] : t.wikipedia;
  if (wp && wp.includes(':')) { const [lang, ...rest] = wp.split(':'); return { label: 'ויקיפדיה', url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(rest.join(':'))}` }; }
  if (t.website && /^https?:\/\//.test(t.website)) return { label: 'אתר', url: t.website };
  if (t.image && /^https?:\/\//.test(t.image)) return { label: 'תמונה', url: t.image };
  if (t.wikidata) return { label: 'Wikidata', url: `https://www.wikidata.org/wiki/${encodeURIComponent(t.wikidata)}` };
  if (/^[nwr]\d+$/.test(p.id)) return { label: 'OSM', url: `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[p.id[0]]}/${p.id.slice(1)}` };
  return null;
}
export { arOut, markers, edges, juncs };

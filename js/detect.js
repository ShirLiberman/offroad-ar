// On-device vehicle / motorcycle detection (MediaPipe ObjectDetector, EfficientDet-Lite0, COCO classes)
// + a light IoU tracker. Runs on the live camera frame a few times per second; nothing leaves the phone.
// Distances are ESTIMATES (pinhole size prior, refined by road-plane geometry when orientation is available).
import { S } from './state.js';
import { video } from './camera.js';
import { now, isNum, wrap360, R2D, clamp } from './util.js';

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';
const CLASSES = ['car', 'motorcycle', 'bus', 'truck'];
export const CLASS_HE = { car: 'רכב', motorcycle: 'אופנוע', bus: 'אוטובוס', truck: 'משאית' };
const H_REAL = { car: 1.5, motorcycle: 1.5, bus: 3.1, truck: 3.2 };   // typical heights (m), incl. rider for motorcycles

export const D = { status: 'off', err: '', delegate: '', ms: 0, hz: 0, tracks: [] };
let detector = null, loading = false, failAt = 0, lastRun = 0, nextId = 1, runs = 0, rateT = now();

async function load() {
  loading = true; D.status = 'loading';
  try {
    const { FilesetResolver, ObjectDetector } = await import('../vendor/mediapipe/vision_bundle.mjs');
    const fs = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
    const opts = delegate => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO', scoreThreshold: 0.3, maxResults: 15, categoryAllowlist: CLASSES });
    try { detector = await ObjectDetector.createFromOptions(fs, opts('GPU')); D.delegate = 'GPU'; }
    catch { detector = await ObjectDetector.createFromOptions(fs, opts('CPU')); D.delegate = 'CPU'; }
    D.status = 'ok'; D.err = '';
  } catch (e) {
    D.status = 'error'; failAt = now();
    D.err = navigator.onLine ? 'מודל הזיהוי לא נטען' : 'מודל הזיהוי דורש אינטרנט בטעינה הראשונה';
    console.warn('[oar] detector', e);
  }
  loading = false;
}

/** called every ~40 ms; decides itself whether a detection pass is due */
export function detectTick(cam) {
  const on = S.settings.layers.det;
  if (!on) { D.tracks.length = 0; if (D.status === 'ok') D.status = 'idle'; return; }
  if (!detector) { if (!loading && (D.status !== 'error' || now() - failAt > 60000)) load(); return; }
  D.status = 'ok';
  if (S.cam.status !== 'ok' || video.readyState < 2 || document.hidden || S.app === 'playback') return;
  const period = S.perf.level >= 2 ? 500 : (S.perf.level >= 1 || D.ms > 60) ? 250 : 125;
  const t = now(); if (t - lastRun < period) return;
  lastRun = t;
  let res;
  try { res = detector.detectForVideo(video, t); } catch (e) { D.err = 'שגיאת זיהוי'; return; }
  D.ms = D.ms ? D.ms * 0.8 + (now() - t) * 0.2 : now() - t;
  runs++; if (t - rateT > 2000) { D.hz = runs * 1000 / (t - rateT); runs = 0; rateT = t; }
  const k = cam.W / cam.sw, list = [];
  for (const d of res.detections || []) {
    const c = d.categories?.[0]; if (!c || !CLASSES.includes(c.categoryName)) continue;
    const b = d.boundingBox;
    list.push({ cls: c.categoryName, score: c.score, x: (b.originX - cam.sx) * k, y: (b.originY - cam.sy) * k, w: b.width * k, h: b.height * k });
  }
  ingestDetections(list, t, cam);
}

const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a.w * a.h + b.w * b.h - i || 1);
};

/** detections in canvas px -> tracks (also used by automated tests with synthetic boxes) */
export function ingestDetections(list, t, cam) {
  const min = S.settings.detMinScore || 0.5;
  list = list.filter(d => d.score >= min && d.w > 8 && d.h > 8 && d.x + d.w > 0 && d.x < cam.W && d.y + d.h > 0 && d.y < cam.H).sort((a, b) => b.score - a.score);
  const used = new Set();
  for (const d of list) {
    let best = null, bi = 0.25;
    for (const tr of D.tracks) { if (used.has(tr)) continue; const v = iou(tr, d); if (v > bi) { bi = v; best = tr; } }
    if (best) {
      const dt = Math.max(0.03, (t - best.t) / 1000), a = 0.6;
      const cx0 = best.x + best.w / 2, cy0 = best.y + best.h / 2, cx1 = d.x + d.w / 2, cy1 = d.y + d.h / 2;
      best.vx = best.vx * 0.5 + (cx1 - cx0) / dt * 0.5; best.vy = best.vy * 0.5 + (cy1 - cy0) / dt * 0.5;
      best.x += (d.x - best.x) * a; best.y += (d.y - best.y) * a; best.w += (d.w - best.w) * a; best.h += (d.h - best.h) * a;
      if (d.cls !== best.cls && d.score > best.score) best.cls = d.cls;
      best.score = best.score * 0.6 + d.score * 0.4; best.hits++; best.t = t;
      used.add(best);
    } else {
      const tr = { id: 'v' + nextId++, cls: d.cls, score: d.score, x: d.x, y: d.y, w: d.w, h: d.h, vx: 0, vy: 0, hits: 1, born: t, t, hist: [], dist: null, brg: null, rel: null };
      D.tracks.push(tr); used.add(tr);
    }
  }
  D.tracks = D.tracks.filter(tr => t - tr.t < 700);
  for (const tr of used) estimate(tr, t, cam);
}

function estimate(tr, t, cam) {
  const dSize = cam.F * (H_REAL[tr.cls] || 1.5) / Math.max(1, tr.h);
  let d = dSize, brg = null;
  const o = S.ori;
  if (o.status === 'ok') {
    const px = tr.x + tr.w / 2, py = tr.y + tr.h, nx = (px - cam.cx) / cam.F, ny = (cam.cy - py) / cam.F;
    const f = o.fwd, r = o.right, u = o.up;
    const dx = f[0] + r[0] * nx + u[0] * ny, dy = f[1] + r[1] * nx + u[1] * ny, dz = f[2] + r[2] * nx + u[2] * ny;
    brg = wrap360(Math.atan2(dx, dy) * R2D + (S.settings.headingOffset || 0));
    if (dz < -0.01) {
      const dG = (S.settings.camHeight || 1.3) * Math.hypot(dx, dy) / -dz;
      if (dG > dSize * 0.5 && dG < dSize * 2) d = Math.sqrt(dG * dSize);   // geometric mean of two independent estimates
    }
  }
  tr.dist = clamp(d, 1, 500); tr.brg = brg;
  tr.hist.push([t, tr.dist]); while (tr.hist.length && t - tr.hist[0][0] > 1600) tr.hist.shift();
  if (tr.hist.length >= 4) {                                         // least-squares slope = range rate (m/s)
    let n = tr.hist.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [ti, di] of tr.hist) { const x = (ti - t) / 1000; sx += x; sy += di; sxx += x * x; sxy += x * di; }
    const den = n * sxx - sx * sx; if (den > 1e-6) { const v = (n * sxy - sx * sy) / den; tr.rel = isNum(tr.rel) ? tr.rel * 0.6 + v * 0.4 : v; }
  }
}
/** box position extrapolated to render time (bounded) */
export function predicted(tr, t, out) {
  const dt = Math.min(0.25, Math.max(0, (t - tr.t) / 1000));
  out.x = tr.x + tr.vx * dt; out.y = tr.y + tr.vy * dt; out.w = tr.w; out.h = tr.h; return out;
}
export const relText = v => !isNum(v) ? 'לא ידוע' : Math.abs(v) < 1 ? 'יציב' : `${v < 0 ? 'מתקרב' : 'מתרחק'} ~${Math.round(Math.abs(v) * 3.6)} קמ״ש`;

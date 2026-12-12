// Orchestration: startup, state machine, timers, input, adaptive quality, lifecycle.
import { S } from './state.js';
import { saveSettings, resetSettings } from './settings.js';
import { startGeo, startOrientation, sensorTick, requestSensorPermission, currentUpDevice, vehicleOriUpdate, detectBrowser } from './sensors.js';
import { navTick, resetTrip, saveTripNow } from './trip.js';
import { startCamera } from './camera.js';
import { initMap, updateMap, setMapTheme, mapOnlineState } from './map.js';
import { poiTick, poiGeometry } from './poi.js';
import { arCandidates } from './ar.js';
import { roadsTick, matchStreet, junctionCandidates, R as ROADS, loadRoadsJson } from './roads.js';
import { detectTick, D as DET } from './detect.js';
import { canvas, L, cam, setCanvasSize, fitCanvas, drawFrame, hits, chips, invalidatePanels, markers, edges, juncs, arOut, cardLink } from './hud.js';
import { startRecording, stopRecording, recoverInterrupted, recMeta } from './recorder.js';
import { toast, sheetOpen } from './ui.js';
import { bindActions, showMenu, showLayers, showTrips, showDiag, showWizard } from './screens.js';
import { openPlayer, importTrip } from './player.js';
import * as store from './store.js';
import { startDemo, stopDemo } from './demo.js';
import { isNum, now, circMean, clamp, sleep, fmtBytes, fmtDur } from './util.js';

const shortSide = () => S.settings.recQuality === '720' ? 720 : 1080;
let wakeLock = null, started = false;

// ---------------- startup ----------------
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});
  detectBrowser();
  setCanvasSize(shortSide());
  initMap(2 * L.map.r);
  document.getElementById('toolbar').classList.remove('hidden');
  await recoverInterrupted().catch(() => {});
  requestAnimationFrame(frame);
  startTimers();
  if (S.settings.demo) startDemo();
  if (S.settings.setupDone) startAll(); else showWizard(1);
  S.app = 'ready';
}
async function startAll() {
  if (started) return; started = true;
  startOrientation(); startGeo();
  await startCamera();
  requestWakeLock();
}

// ---------------- render loop ----------------
let lastFrame = 0, frames = 0, fpsT = now(), slowFor = 0, fastFor = 0, loggedCard = null;
function frame(ts) {
  requestAnimationFrame(frame);
  if (S.app === 'playback') return;                    // compositor idle while reviewing (recording is blocked then)
  if (ts - lastFrame < 1000 / 30 - 4) return;
  lastFrame = ts;
  vehicleOriUpdate();                                   // smooth COG-based camera heading at render rate
  drawFrame(); frames++;
  // card open/close events for metadata (box is known only after drawing)
  const m = recMeta(), cid = S.ui.card ? S.ui.card.obj.id : null;
  if (m && cid !== loggedCard) { m.card(!!cid, S.ui.card?.obj, hits.cardBox, L.W, L.H, S.ui.card?.type); loggedCard = cid; }
}

// ---------------- timers ----------------
function startTimers() {
  setInterval(() => {                                   // 4 Hz: health + map
    sensorTick(); navTick();
    const N = S.nav;
    if (N.valid) updateMap(N.lat, N.lon, S.settings.mapMode === 'cog' && isNum(N.cog) ? N.cog : 0, S.settings.mapZoom);
    buildChips();
  }, 250);
  setInterval(() => { poiGeometry(); arCandidates(); junctionCandidates(); }, 500);   // 2 Hz
  setInterval(matchStreet, 1000);
  setInterval(() => roadsTick().catch(() => {}), 5000);
  setTimeout(() => roadsTick().catch(() => {}), 2500);
  setInterval(() => detectTick(cam), 40);
  setInterval(() => poiTick(false), 5000);
  setTimeout(() => poiTick(false), 1500);
  setInterval(() => { const m = recMeta(); if (m && S.rec.active) m.sample(); }, 200);   // 5 Hz samples
  setInterval(logMarkers, 100);                                                         // <=10 Hz markers
  setInterval(adaptQuality, 1000);
}
function logMarkers() {
  const m = recMeta(); if (!m || !S.rec.active) return;
  const list = [];
  for (let i = 0; i < arOut.n; i++) { const k = markers[i]; list.push([k.poi, k.x, k.y, k.w, k.h, 0]); }
  for (let i = 0; i < arOut.ne; i++) { const k = edges[i]; list.push([k.poi, k.x, k.y, k.w, k.h, 1]); }
  for (let i = 0; i < arOut.nj; i++) { const k = juncs[i]; list.push([k.poi, k.x, k.y, k.w, k.h, 4]); }
  for (let i = 0; i < hits.nVeh; i++) { const k = hits.veh[i], v = k.poi; list.push([v, k.x, k.y, k.w, k.h, 3, { c: v.cls, s: Math.round(v.score * 100) / 100, d: isNum(v.dist) ? Math.round(v.dist) : null, b: isNum(v.brg) ? Math.round(v.brg) : null, v: isNum(v.rel) ? Math.round(v.rel * 10) / 10 : null }]); }
  if (S.settings.layers.map) for (let i = 0; i < hits.nMap; i++) { const k = hits.mapPois[i]; list.push([k.poi, k.x, k.y, k.w, k.h, 2]); }
  m.markers(list, L.W, L.H);
}
function adaptQuality() {
  const t = now(); S.perf.fps = frames * 1000 / (t - fpsT); frames = 0; fpsT = t;
  if (S.app === 'playback' || document.hidden) return;
  if (S.perf.fps < 24) { slowFor++; fastFor = 0; } else if (S.perf.fps > 28) { fastFor++; slowFor = 0; }
  if (slowFor >= 5 && S.perf.level < 2) {
    S.perf.level++; slowFor = 0; recMeta()?.event('quality', S.perf.level);
    toast(S.perf.level === 2 && S.settings.recQuality === '1080' ? 'עומס – הופחתה רמת הפירוט. מומלץ להקליט ב-720p' : 'עומס – הופחתה רמת הפירוט');
  }
  if (fastFor >= 30 && S.perf.level > 0) { S.perf.level--; fastFor = 0; }
}

// short failure reason + retry countdown for network-backed layers, e.g. " · 429 · שוב בעוד 40ש"
function errTag(o) {
  if (!navigator.onLine || !o.err) return '';
  const code = (o.err.match(/HTTP (\d+)/) || [])[1] || (/זמן/.test(o.err) ? 'זמן' : /CORS|רשת/.test(o.err) ? 'רשת' : 'שרת');
  const s = o.retryAt ? Math.max(0, Math.round((o.retryAt - Date.now()) / 1000)) : 0;
  return ` · ${code}${s ? ` · שוב בעוד ${s}ש` : ''}`;
}
function buildChips() {
  const c = [], N = S.nav, push = (text, level = 'info') => c.push({ text, level });
  if (S.demo) push('מצב הדגמה – נתונים מדומים', 'demo');
  if (S.cam.status === 'denied' || S.cam.status === 'error') push(S.cam.err || 'מצלמה לא זמינה', 'bad');
  if (S.geo.status === 'denied') push('אין הרשאת מיקום', 'bad');
  else if (!N.valid) push(S.geo.status === 'unavailable' ? 'מיקום לא זמין' : 'ממתין ל-GNSS', 'warn');
  else if (N.stale) push('מיקום לא עדכני', 'warn');
  else if (N.acc > 25) push('דיוק GNSS נמוך', 'warn');
  if (N.jumpRejected) push('קפיצת GNSS סוננה', 'warn');
  if (S.env.brave && S.settings.oriSource !== 'cog' && S.ori.src !== 'sensor') push('Brave חוסם חיישנים – עדיף Chrome', 'warn');
  if (S.settings.layers.ar || S.settings.layers.junc) {
    if (S.ori.src === 'cog') push(S.ori.status === 'ok' ? 'AR לפי כיוון נסיעה' : 'AR ימתין לתנועה (ללא חיישן כיוון)', S.ori.status === 'ok' ? 'info' : 'warn');
    else if (S.ori.status !== 'ok') push('אין חיישן כיוון – AR כבוי', 'warn');
    else if (!S.settings.fovCalibrated || !S.settings.headingCalibrated) push('AR – מיקום משוער');
  }
  if (!navigator.onLine) push('ללא אינטרנט', 'warn');
  if (S.poi.status === 'cache') push('נקודות עניין מהמטמון');
  else if (S.poi.status === 'error' || S.poi.status === 'offline') push('נקודות עניין לא זמינות' + errTag(S.poi), 'warn');
  if (innerHeight > innerWidth) push('סובב את המכשיר לרוחב', 'warn');
  if (S.settings.layers.det && DET.status === 'loading') push('טוען מודל זיהוי רכבים…');
  else if (S.settings.layers.det && DET.status === 'error') push(DET.err, 'warn');
  if ((S.settings.layers.street || S.settings.layers.junc) && (ROADS.status === 'error' || ROADS.status === 'offline') && !ROADS.ways.length) push('נתוני דרכים לא זמינים' + errTag(ROADS), 'warn');
  if (S.perf.level > 0) push('איכות מותאמת לביצועים');
  if (S.rec.warn) push(S.rec.warn, 'warn');
  chips.length = 0; chips.push(...c.slice(0, 5));
}

// ---------------- input on the composite canvas ----------------
const ptrs = new Map(); let pinch = null, down = null;
const toCanvas = e => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; };
const inR = (p, r) => r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
const inMap = p => S.settings.layers.map && Math.hypot(p.x - L.map.cx, p.y - L.map.cy) <= L.map.R;
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId); const p = toCanvas(e); ptrs.set(e.pointerId, p);
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; if (inMap(a) || inMap(b)) pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), z0: S.settings.mapZoom }; down = null; }
  else if (ptrs.size === 1) down = { p, t: now() };
});
canvas.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId, toCanvas(e));
  if (pinch && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    S.settings.mapZoom = clamp(pinch.z0 + Math.log2(Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, pinch.d0)), 9, 18);
    const N = S.nav; if (N.valid) updateMap(N.lat, N.lon, S.settings.mapMode === 'cog' && isNum(N.cog) ? N.cog : 0, S.settings.mapZoom, true);
  }
});
const endPtr = e => {
  const p = ptrs.get(e.pointerId); ptrs.delete(e.pointerId);
  if (pinch) { if (ptrs.size < 2) { pinch = null; saveSettings(S.settings); recMeta()?.event('zoom', S.settings.mapZoom); } return; }
  if (down && p && Math.hypot(p.x - down.p.x, p.y - down.p.y) < 3 * L.u && now() - down.t < 600) onTap(p);
  down = null;
};
canvas.addEventListener('pointerup', endPtr);
canvas.addEventListener('pointercancel', e => { ptrs.delete(e.pointerId); pinch = null; down = null; });

function onTap(p) {
  if (S.ui.card) {
    if (inR(p, hits.cardBox)) {
      const b = hits.card.find(h => inR(p, h)); if (!b) return;
      const o = S.ui.card.obj;
      if (b.act === 'close') S.ui.card = null;
      else { const u = b.act === 'gmaps' ? `https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lon}` : cardLink(o)?.url; if (u) openExternal(u); }
    } else S.ui.card = null;                                     // tap outside closes the card
    return;
  }
  if (S.settings.layers.alt && inR(p, hits.rec)) { toggleRecording(); return; }
  for (let i = arOut.n - 1; i >= 0; i--) if (inR(p, markers[i])) return openCard(markers[i].poi, 'poi');
  for (let i = arOut.nj - 1; i >= 0; i--) if (inR(p, juncs[i])) return openCard(juncs[i].poi, 'junc');
  for (let i = 0; i < arOut.ne; i++) if (inR(p, edges[i])) return openCard(edges[i].poi, 'poi');
  { let best = null, ba = Infinity; for (let i = 0; i < hits.nVeh; i++) { const h = hits.veh[i]; if (inR(p, h) && h.w * h.h < ba) { ba = h.w * h.h; best = h; } } if (best) return openCard(best.poi, 'veh'); }
  if (S.settings.layers.map) for (let i = 0; i < hits.nMap; i++) if (inR(p, hits.mapPois[i])) return openCard(hits.mapPois[i].poi, 'poi');
  if (inMap(p)) {
    S.settings.mapMode = S.settings.mapMode === 'cog' ? 'north' : 'cog'; saveSettings(S.settings);
    const N = S.nav; if (N.valid) updateMap(N.lat, N.lon, S.settings.mapMode === 'cog' && isNum(N.cog) ? N.cog : 0, S.settings.mapZoom, true);
    recMeta()?.event('mapMode', S.settings.mapMode);
    toast(S.settings.mapMode === 'cog' ? 'מפה: כיוון נסיעה למעלה' : 'מפה: צפון למעלה', false, 1200);
  }
}
function openCard(obj, type = 'poi') { S.ui.card = { type, obj }; }
function openExternal(url) {
  if (S.rec.active) toast('מעבר לאפליקציה אחרת עלול להקפיא או לעצור את ההקלטה', true);
  window.open(url, '_blank', 'noopener');
}

async function toggleRecording() {
  if (S.app === 'stopping') return;
  if (S.rec.active) {
    const r = await stopRecording('user');
    if (r) toast(`ההקלטה נשמרה · ${fmtDur(r.duration)} · ${fmtBytes(r.size)}`);
  } else {
    if (sheetOpen()) return;
    store.requestPersist();
    const r = await startRecording();
    if (r) { S.rec.warn = ''; requestWakeLock(); }
  }
  invalidatePanels();
}

// ---------------- actions for HTML screens ----------------
const A = {
  menu: () => { if (S.nav.valid && isNum(S.nav.speed) && S.nav.speed > 10 / 3.6) toast('מומלץ לשנות הגדרות בעצירה'); showMenu(); }, layers: showLayers, diag: showDiag, wizard: () => showWizard(1),
  resetTrip: () => { resetTrip(); invalidatePanels(); toast('נתוני הנסיעה אופסו'); },
  fullscreen: async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch {}
    try { await screen.orientation.lock('landscape'); } catch {}
  },
  importTrip: () => document.getElementById('importInput').click(),
  openPlayer: id => {
    if (S.rec.active) { toast('לא ניתן לצפות בהקלטה בזמן הקלטה', true); return; }
    S.ui.card = null; openPlayer(id, () => { invalidatePanels(); });
  },
  resetSettings: () => { if (confirm('לאפס את כל ההגדרות והכיולים?')) { S.settings = resetSettings(); saveSettings(S.settings); location.reload(); } },
  calibrateTilt: () => {
    const up = currentUpDevice();
    if (!up) return toast('אין נתוני חיישן שיפוע', true);
    if (S.nav.moving) return toast('יש לעצור את הרכב לפני כיול', true);
    if (S.motion.status === 'ok' && S.motion.lin > 1) return toast('המכשיר בתנועה – נסה שוב', true);
    S.settings.tiltRef = up; S.settings.tiltCalibrated = true; saveSettings(S.settings);
    toast('אפס השיפועים כויל');
  },
  calibrateHeading: async () => {
    if (S.ori.src === 'cog') return toast('במצב כיוון נסיעה אין מצפן לכייל – כוונן "זווית התקנה אופקית" במקום', true);
    const ok = () => S.ori.status === 'ok' && S.nav.valid && !S.nav.stale && S.nav.cogState === 'ok' && isNum(S.nav.speed) && S.nav.speed > 15 / 3.6 && S.nav.acc <= 15;
    if (!ok()) return toast('נדרשת נסיעה ישרה מעל 15 קמ״ש עם דיוק GNSS טוב (≤15 מ׳) וחיישן כיוון', true);
    toast('מכייל… המשך בקו ישר 5 שניות', false, 6000);
    const d = [];
    for (let i = 0; i < 25; i++) { await sleep(200); if (ok()) d.push(S.nav.cog - S.ori.headingSensor); }
    const { mean, R } = circMean(d);
    if (d.length < 15 || R < 0.985) return toast('הכיול נכשל – הכיוון לא היה יציב. נסה בקטע ישר יותר', true);
    S.settings.headingOffset = Math.round((mean > 180 ? mean - 360 : mean) * 10) / 10; S.settings.headingCalibrated = true; saveSettings(S.settings);
    toast(`כיוון כויל: תיקון ${S.settings.headingOffset}°`);
  },
  testRecording: async () => {
    const out = document.getElementById('recTestOut');
    if (S.rec.active) { out && (out.textContent = 'הקלטה פעילה – לא ניתן לבדוק כעת'); return; }
    out && (out.textContent = 'מקליט 3 שניות…');
    const r0 = await startRecording({ test: true });
    if (!r0) { out && (out.innerHTML = '<span class="bad">הפעלת ההקלטה נכשלה</span>'); return; }
    await sleep(3000);
    const r = await stopRecording('test');
    const blob = await store.getVideoBlob(r);
    const res = blob.size > 0;
    if (out) out.innerHTML = `${res ? '<span class="ok">הצליח</span>' : '<span class="bad">נכשל – לא נכתבו נתונים</span>'} · ${r.mime} · ${r.width}×${r.height} · ${fmtBytes(blob.size)} · ${r.chunks} מקטעים · אחסון: ${r.store === 'opfs' ? 'OPFS' : 'IndexedDB'}`;
    await store.deleteRecording(r);
  },
  requestAll: async () => {
    await requestSensorPermission();
    started = true; startOrientation(); startGeo();
    const camOk = await startCamera();
    requestWakeLock();
    await sleep(1500);
    return [`מצלמה: ${camOk ? '<span class="ok">אושרה</span>' : `<span class="bad">${S.cam.err}</span>`}`,
      `מיקום: ${S.geo.status === 'denied' ? '<span class="bad">נדחה</span>' : S.nav.valid ? '<span class="ok">התקבל</span>' : '<span class="warn">ממתין לקליטה</span>'}`].join('<br>');
  },
  wizardDone: () => { startAll(); A.fullscreen(); },
  applySettings: path => {
    if (path === 'theme' || path === 'mapType') { setMapTheme(); invalidatePanels(); }
    else if (path === 'recQuality') { if (!S.rec.active) { setCanvasSize(shortSide()); initMap(2 * L.map.r); } else toast('האיכות תחול בהקלטה הבאה'); }
    else if (path === 'cameraId') startCamera();
    else if (path === 'demo') { S.settings.demo ? startDemo() : stopDemo(); S.poi.list = []; ROADS.ways = []; ROADS.junctions = []; poiTick(true); }
    else if (path.startsWith('poiCats') || path === 'poiRadius') { poiGeometry(); arCandidates(); poiTick(true); }
    else if (path === 'headingOffset') { S.settings.headingCalibrated = true; saveSettings(S.settings); }
    if (path.startsWith('layers') || path === 'mapMode') recMeta()?.event(path, path === 'mapMode' ? S.settings.mapMode : S.settings.layers[path.split('.')[1]]);
  },
};
bindActions(A);
document.getElementById('toolbar').addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && A[b.dataset.act]) A[b.dataset.act](); });
document.getElementById('importInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  toast('מייבא…', false, 30000);
  if (await importTrip(f)) showTrips();
});

// ---------------- lifecycle ----------------
async function requestWakeLock() {
  try { if ('wakeLock' in navigator && !document.hidden && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  const m = recMeta();
  if (document.hidden) { m?.event('hidden'); m?.flush().catch(() => {}); saveTripNow(); }
  else {
    m?.event('visible'); requestWakeLock();
    if (S.rec.active) toast('האפליקציה חזרה מהרקע – ייתכן שקטע מההקלטה קפוא', true);
    if (started && S.cam.status !== 'ok') startCamera();
  }
});
window.addEventListener('pagehide', () => { recMeta()?.flush().catch(() => {}); saveTripNow(); });
let rsT = 0;
// canvas resolution is fixed (16:9); a resize / rotation / fullscreen change only re-fits its CSS box
const refit = () => { fitCanvas(); clearTimeout(rsT); rsT = setTimeout(fitCanvas, 300); };   // second pass: Android reports final size late
window.addEventListener('resize', refit);
screen.orientation?.addEventListener?.('change', refit);
document.addEventListener('fullscreenchange', refit);
window.addEventListener('online', () => { S.online = true; poiTick(true); });
window.addEventListener('offline', () => { S.online = false; });
window.addEventListener('error', e => console.error('[oar]', e.message));
window.addEventListener('unhandledrejection', e => console.error('[oar] rejection', e.reason));

window.__oar = { S, A, toggleRecording, openCard, onTap, cam };   // debug / automated tests
boot();

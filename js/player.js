// Interactive playback: recorded composite video + transparent hit-testing layer driven by metadata.
// Markers already burned into the video are NOT redrawn; only invisible tap targets are placed over them.
import { S } from './state.js';
import * as store from './store.js';
import { loadMeta, atTime, statsFromSamples } from './meta.js';
import { makeZip, readZip } from './zip.js';
import { CATS } from './poi.js';
import { cardLink } from './hud.js';
import { CLASS_HE, relText } from './detect.js';
import { roadClassHe } from './roads.js';
import { toast } from './ui.js';
import { esc, fmtDur, fmtDist, haversine, bearing, cardinalHe, isNum, fmtBytes } from './util.js';

const $ = id => document.getElementById(id);
const root = $('player'), v = $('plVideo'), hitsEl = $('plHits'), card = $('plCard'), seek = $('plSeek');
let rec = null, M = null, url = null, dur = 0, raf = 0, lastKey = '', onExit = null, curList = [];

export async function openPlayer(id, exitCb) {
  onExit = exitCb;
  rec = await store.get('recs', id);
  if (!rec) { toast('ההקלטה לא נמצאה', true); return; }
  M = await loadMeta(id);
  const blob = await store.getVideoBlob(rec);
  if (!blob.size) { toast('קובץ הווידאו חסר או ריק', true); return; }
  url = URL.createObjectURL(blob);
  S.app = 'playback'; root.classList.remove('hidden');
  $('plTitle').textContent = new Date(rec.created).toLocaleString('he-IL') + (rec.demo ? ' · הדגמה' : '');
  dur = rec.duration || (M.s.length ? M.s[M.s.length - 1].t : 0);
  v.src = url; v.playbackRate = +$('plRate').value;
  v.onloadedmetadata = () => {
    // MediaRecorder WebM has no duration header: force the browser to scan once so seeking works
    if (!isFinite(v.duration)) { const back = () => { v.removeEventListener('durationchange', back); v.currentTime = 0; }; v.addEventListener('durationchange', back); v.currentTime = 1e101; }
    sync();
  };
  v.onseeked = sync; v.ontimeupdate = () => { updateUi(); };
  v.onplay = () => { $('plPlay').textContent = '❚❚'; loop(); };
  v.onpause = () => { $('plPlay').textContent = '▶'; cancelAnimationFrame(raf); sync(); };
  drawRoute(); sync();
}
function closePlayer() {
  v.pause(); cancelAnimationFrame(raf); v.removeAttribute('src'); v.load();
  if (url) URL.revokeObjectURL(url); url = null;
  root.classList.add('hidden'); card.classList.add('hidden'); hitsEl.innerHTML = ''; lastKey = '';
  S.app = 'ready'; onExit && onExit();
}
const T = () => v.currentTime || 0;
function loop() { sync(); raf = requestAnimationFrame(() => setTimeout(loop, 80)); }
function sync() { updateHits(); updateUi(); }

/** rectangle of the actual picture inside the letterboxed <video> */
function videoRect() {
  const cw = v.clientWidth, ch = v.clientHeight, vw = v.videoWidth || rec.width, vh = v.videoHeight || rec.height;
  const s = Math.min(cw / vw, ch / vh), w = vw * s, h = vh * s;
  return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
}
function updateHits() {
  if (!M) return;
  const t = T(), i = atTime(M.m, t), list = i >= 0 ? M.m[i].m : [];
  const ci = atTime(M.c, t), cOpen = ci >= 0 && M.c[ci].a === 'open' ? M.c[ci] : null;
  const key = (i) + ':' + (ci) + ':' + v.clientWidth + 'x' + v.clientHeight;
  if (key === lastKey) return; lastKey = key;
  const r = videoRect(); curList = list;
  const mk = (x, y, w, h, id, title) => `<button class="hit" data-id="${esc(id)}" title="${esc(title)}" style="left:${r.x + x * r.w}px;top:${r.y + y * r.h}px;width:${w * r.w}px;height:${h * r.h}px"></button>`;
  // vehicle boxes first (bottom of the stack); labels drawn over them in the video stay on top here too; smaller wins
  const ord = [...list].sort((a, b) => (b[5] === 3) - (a[5] === 3) || b[3] * b[4] - a[3] * a[4]);
  let html = ord.map(([id, x, y, w, h, kind]) => mk(x, y, w, h, id, kind === 3 ? 'רכב' : M.p[id]?.name || M.p[id]?.names?.join(' / ') || '')).join('');
  if (cOpen) html += mk(cOpen.b[0], cOpen.b[1], cOpen.b[2], cOpen.b[3], cOpen.id, 'כרטיס מידע');
  hitsEl.innerHTML = html;
}
hitsEl.addEventListener('click', e => { const b = e.target.closest('.hit'); if (b) showCard(b.dataset.id); });
$('plStage').addEventListener('click', e => { if (!e.target.closest('.hit') && !e.target.closest('#plCard')) card.classList.add('hidden'); });

function sampleAt(t) { const i = atTime(M.s, t); return i >= 0 ? M.s[i] : null; }
function showCard(id) {
  if (id[0] === 'v') return showVehicle(id);
  const p = M.p[id]; if (!p) return;
  if (p.type === 'junc') return showJunction(id, p);
  const s = sampleAt(T()), here = s && isNum(s.la);
  const d = here ? haversine(s.la, s.lo, p.lat, p.lon) : null, b = here ? bearing(s.la, s.lo, p.lat, p.lon) : null;
  const link = cardLink({ ...p, id }), desc = p.tags?.['description:he'] || p.tags?.description;
  card.innerHTML = `<h3>${CATS[p.cat]?.icon || ''} ${esc(p.name || CATS[p.cat]?.he || '')}</h3>
    <div class="kv">סוג: ${esc(CATS[p.cat]?.he || p.cat)}</div>
    <div class="kv">מרחק ברגע זה בהקלטה: ${fmtDist(d)} · אזימוט: ${isNum(b) ? Math.round(b) + '° ' + cardinalHe(b) : '—'}</div>
    <div class="kv" dir="ltr" style="text-align:right">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}${p.approx ? ' (centre)' : ''}</div>
    ${isNum(p.ele) ? `<div class="kv">גובה: ${Math.round(p.ele)} מ׳ (OSM)</div>` : ''}
    ${desc ? `<div class="kv">${esc(desc)}</div>` : ''}
    <div class="acts"><a href="https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}" target="_blank" rel="noopener">Google Maps</a>
    ${link ? `<a href="${esc(link.url)}" target="_blank" rel="noopener">${esc(link.label)}</a>` : ''}</div>
    <div class="kv" style="margin-top:6px">נתוני מקום: © OpenStreetMap contributors</div>`;
  card.classList.remove('hidden');
}

function showVehicle(id) {
  const e = curList.find(a => a[0] === id), x = e && e[6];
  card.innerHTML = `<h3>${esc(CLASS_HE[x?.c] || 'רכב')}</h3>
    ${x ? `<div class="kv">ודאות זיהוי: ${Math.round(x.s * 100)}%</div>
    <div class="kv">מרחק משוער: ${fmtDist(x.d)} · כיוון: ${isNum(x.b) ? x.b + '° ' + cardinalHe(x.b) : '—'}</div>
    <div class="kv">תנועה יחסית: ${relText(x.v)}</div>` : '<div class="kv">אין נתוני זיהוי לרגע זה</div>'}
    <div class="kv" style="margin-top:6px">הערכה מתוך התמונה בזמן ההקלטה · ללא זיהוי לוחית או נהג</div>`;
  card.classList.remove('hidden');
}
function showJunction(id, p) {
  const s = sampleAt(T()), here = s && isNum(s.la);
  const d = here ? haversine(s.la, s.lo, p.lat, p.lon) : null, b = here ? bearing(s.la, s.lo, p.lat, p.lon) : null;
  card.innerHTML = `<h3>צומת</h3>
    <div class="kv">דרכים: ${esc(p.names.join(' / '))}</div>
    <div class="kv">סוג: ${esc([...new Set(p.classes.map(roadClassHe))].join(', '))}</div>
    <div class="kv">מרחק ברגע זה בהקלטה: ${fmtDist(d)} · אזימוט: ${isNum(b) ? Math.round(b) + '° ' + cardinalHe(b) : '—'}</div>
    <div class="kv" dir="ltr" style="text-align:right">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</div>
    <div class="acts"><a href="https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}" target="_blank" rel="noopener">Google Maps</a></div>
    <div class="kv" style="margin-top:6px">מקור: © OpenStreetMap contributors</div>`;
  card.classList.remove('hidden');
}
function updateUi() {
  if (!M) return;
  const t = T(), total = isFinite(v.duration) && v.duration > 0 ? v.duration : dur;
  if (document.activeElement !== seek) seek.value = total ? Math.round(t / total * 1000) : 0;
  $('plTime').textContent = `${fmtDur(t)} / ${fmtDur(total)}`;
  const s = sampleAt(t);
  const row = (k, val) => `<div><span>${k}</span><span>${val}</span></div>`;
  const f = (x, d = 0, u = '') => isNum(x) ? x.toFixed(d) + u : '—';
  $('plData').innerHTML = s ? [
    row('זמן', fmtDur(s.t)), row('רחוב', esc(s.st || '—')), row('מהירות', isNum(s.sp) ? Math.round(s.sp * 3.6) + ' קמ״ש' : '—'),
    row('מרחק מתחילת ההקלטה', (s.d / 1000).toFixed(2) + ' ק״מ'), row('COG', isNum(s.cog) ? Math.round(s.cog) + '°' + (s.cs !== 'ok' ? ' (שמור)' : '') : '—'),
    row('כיוון מצלמה', f(s.hd, 0, '°')), row('שיפוע אורכי', f(s.pi, 1, '°') + (s.to ? '' : ' (לא אמין)')), row('שיפוע צידי', f(s.ro, 1, '°') + (s.to ? '' : ' (לא אמין)')),
    row('גובה (אליפסואיד)', f(s.al, 0, ' מ׳')), row('דיוק מיקום', isNum(s.ac) ? '±' + Math.round(s.ac) + ' מ׳' : '—'),
    row('קואורדינטות', isNum(s.la) ? `<span dir="ltr">${s.la.toFixed(5)}, ${s.lo.toFixed(5)}</span>` : '—'),
    row('מצב GNSS', { ok: 'תקין', stale: 'לא עדכני', none: 'אין' }[s.g] || '—'), row('מצב מפה', s.mm === 'cog' ? 'כיוון נסיעה למעלה' : 'צפון למעלה'),
  ].join('') : '<div>אין נתונים לנקודת זמן זו</div>';
  drawRouteDot(s);
}

// ----- route mini-map (from metadata, works offline) -----
let RB = null;
function drawRoute() {
  const c = $('plRoute'), g = c.getContext('2d'), pts = M.s.filter(s => isNum(s.la));
  g.fillStyle = '#0f161c'; g.fillRect(0, 0, c.width, c.height);
  if (pts.length < 2) { g.fillStyle = '#9aa7b2'; g.font = '13px system-ui'; g.textAlign = 'center'; g.fillText('אין מסלול', c.width / 2, c.height / 2); RB = null; return; }
  let a = Infinity, b = -Infinity, cMin = Infinity, d = -Infinity;
  for (const p of pts) { a = Math.min(a, p.la); b = Math.max(b, p.la); cMin = Math.min(cMin, p.lo); d = Math.max(d, p.lo); }
  const kx = Math.cos((a + b) / 2 * Math.PI / 180), pad = 14;
  const sx = (c.width - 2 * pad) / Math.max(1e-9, (d - cMin) * kx), sy = (c.height - 2 * pad) / Math.max(1e-9, b - a), s = Math.min(sx, sy);
  RB = { a, b, cMin, kx, s, pad, ox: (c.width - (d - cMin) * kx * s) / 2, oy: (c.height - (b - a) * s) / 2, pts };
  g.strokeStyle = '#e0409b'; g.lineWidth = 2.5; g.beginPath();
  pts.forEach((p, i) => { const [x, y] = rp(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  RB.img = g.getImageData(0, 0, c.width, c.height);
}
const rp = p => [RB.ox + (p.lo - RB.cMin) * RB.kx * RB.s, RB.oy + (RB.b - p.la) * RB.s];
function drawRouteDot(s) {
  if (!RB || !RB.img) return;
  const g = $('plRoute').getContext('2d'); g.putImageData(RB.img, 0, 0);
  if (s && isNum(s.la)) { const [x, y] = rp(s); g.fillStyle = '#ff8a00'; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill(); g.strokeStyle = '#000'; g.stroke(); }
}
$('plRoute').addEventListener('click', e => {
  if (!RB) return;
  const c = e.currentTarget, r = c.getBoundingClientRect(), x = (e.clientX - r.left) * c.width / r.width, y = (e.clientY - r.top) * c.height / r.height;
  let best = null, bd = Infinity;
  for (const p of RB.pts) { const [px, py] = rp(p), dd = (px - x) ** 2 + (py - y) ** 2; if (dd < bd) { bd = dd; best = p; } }
  if (best) v.currentTime = best.t;
});

// ----- controls -----
$('plPlay').onclick = () => v.paused ? v.play() : v.pause();
seek.oninput = () => { const total = isFinite(v.duration) && v.duration > 0 ? v.duration : dur; v.currentTime = seek.value / 1000 * total; };
$('plRate').onchange = e => { v.playbackRate = +e.target.value; };
$('plClose').onclick = closePlayer;
const ext = () => (rec.mime || '').includes('mp4') ? 'mp4' : 'webm';
const baseName = () => 'offroad-' + new Date(rec.created).toISOString().slice(0, 19).replace(/[:T]/g, '-');
async function deliver(file) {
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: file.name }); return; } }
  catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('plShare').onclick = async () => { const b = await store.getVideoBlob(rec); await deliver(new File([b], `${baseName()}.${ext()}`, { type: b.type })); };
$('plExport').onclick = async () => {
  try {
    toast('מכין חבילת נסיעה…', false, 60000);
    const vid = await store.getVideoBlob(rec), batches = await store.getAllFor('meta', rec.id);
    const json = new Blob([JSON.stringify({ format: 'offroad-ar-trip', version: 1, rec, meta: batches.sort((a, b) => a.seq - b.seq).flatMap(b => b.items) })], { type: 'application/json' });
    const zip = await makeZip([{ name: 'trip.json', blob: json }, { name: `video.${ext()}`, blob: vid }], p => toast(`מכין חבילת נסיעה… ${Math.round(p * 100)}%`, false, 60000));
    toast('החבילה מוכנה', false, 1500);
    await deliver(new File([zip], `${baseName()}.trip.zip`, { type: 'application/zip' }));
  } catch (e) { toast('ייצוא נכשל: ' + e.message, true); }
};
$('plDelete').onclick = async () => { if (!confirm('למחוק את ההקלטה לצמיתות?')) return; const r = rec; closePlayer(); await store.deleteRecording(r); toast('ההקלטה נמחקה'); };

/** import a package exported by this app */
export async function importTrip(file) {
  try {
    const z = await readZip(file), js = z['trip.json'], vk = Object.keys(z).find(k => k.startsWith('video.'));
    if (!js || !vk) throw new Error('החבילה אינה חבילת נסיעה של האפליקציה');
    const data = JSON.parse(await js.text());
    if (data.format !== 'offroad-ar-trip') throw new Error('פורמט לא מוכר');
    const id = Date.now(), r = { ...data.rec, id, status: 'imported', store: (await store.opfsAvailable()) ? 'opfs' : 'idb', test: false };
    await store.writeChunk(r, 0, z[vk]); r.size = z[vk].size; r.chunks = 1;
    for (let i = 0, seq = 0; i < data.meta.length; i += 3000, seq++) await store.put('meta', { recId: id, seq, items: data.meta.slice(i, i + 3000) });
    if (!isNum(r.duration)) Object.assign(r, statsFromSamples(data.meta.filter(x => x.k === 's')));
    await store.put('recs', r);
    toast(`הנסיעה יובאה (${fmtBytes(r.size)})`);
    return id;
  } catch (e) { toast('ייבוא נכשל: ' + e.message, true); return null; }
}
window.addEventListener('resize', () => { lastKey = ''; if (!root.classList.contains('hidden')) updateHits(); });

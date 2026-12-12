// Menu, settings, layers, trips list, diagnostics and first-run wizard (HTML sheets, not recorded).
import { S } from './state.js';
import { saveSettings, resetSettings, LAYERS } from './settings.js';
import { openSheet, closeSheet, toast } from './ui.js';
import { CATS } from './poi.js';
import { listCameras, camTrackSettings } from './camera.js';
import { supportedMimes } from './recorder.js';
import * as store from './store.js';
import { rates } from './sensors.js';
import { esc, fmtBytes, fmtDur, sleep, isNum } from './util.js';
import { ATTRIBUTION } from './map.js';
import { D as DET } from './detect.js';
import { R as ROADS } from './roads.js';
import { OV } from './overpass.js';

let A = {};                                   // actions injected by main.js
export function bindActions(a) { A = a; }

const ck = (path, label, on) => `<label class="row"><span>${label}</span><input type="checkbox" data-set="${path}" ${on ? 'checked' : ''}></label>`;
const sel = (path, label, opts, v) => `<div class="row"><label>${label}</label><select data-set="${path}">${opts.map(([k, t]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`;
const rng = (path, label, min, max, step, v, unit) => `<div class="row"><label>${label}</label><input type="range" dir="ltr" data-set="${path}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="val" data-out="${path}">${v}${unit}</span></div>`;

function setPath(path, val) {
  const ks = path.split('.'); let o = S.settings;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
  o[ks[ks.length - 1]] = val;
}
function bindSettings(root) {
  root.querySelectorAll('[data-set]').forEach(el => {
    const ev = el.type === 'range' ? 'input' : 'change';
    el.addEventListener(ev, () => {
      const p = el.dataset.set;
      let v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
      if (['poiRadius', 'arMax', 'storageLimitGB', 'detMinScore', 'mountYaw', 'mountPitch'].includes(p)) v = +v;
      setPath(p, v); saveSettings(S.settings);
      const out = root.querySelector(`[data-out="${p}"]`); if (out) out.textContent = v + (out.textContent.replace(/^[-\d.]+/, ''));
      A.applySettings && A.applySettings(p);
    });
  });
  root.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => A[b.dataset.act] && A[b.dataset.act](b)));
}

export function showMenu() {
  openSheet('תפריט', `
    <div class="wiz-actions" style="flex-direction:column">
      <button data-go="settings">⚙ הגדרות</button>
      <button data-go="layers">◧ שכבות תצוגה</button>
      <button data-go="trips">▤ נסיעות מוקלטות</button>
      <button data-go="reset">⟲ איפוס נתוני נסיעה</button>
      <button data-go="fs">⛶ מסך מלא</button>
      <button data-go="diag">🩺 בדיקת מערכת</button>
    </div>`, root => root.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
    const g = b.dataset.go;
    if (g === 'settings') showSettings(); else if (g === 'layers') showLayers(); else if (g === 'trips') showTrips();
    else if (g === 'diag') showDiag(); else if (g === 'fs') { closeSheet(); A.fullscreen(); }
    else if (g === 'reset') { if (confirm('לאפס מרחק, זמן ומהירויות של הנסיעה הנוכחית?')) { A.resetTrip(); closeSheet(); } }
  }));
}

export function showLayers() {
  openSheet('שכבות תצוגה', LAYERS.map(([k, t]) => ck('layers.' + k, t, S.settings.layers[k])).join('') +
    `<p class="note">שכבות מוסתרות אינן מוצגות וגם אינן נכללות בהקלטה.</p>`, bindSettings);
}

export async function showSettings() {
  const s = S.settings, cams = await listCameras();
  const camOpts = [['', 'אחורית (ברירת מחדל)'], ...cams.map((c, i) => [c.deviceId, c.label || `מצלמה ${i + 1}`])];
  openSheet('הגדרות', `
    <div class="grp">כיול</div>
    <div class="row"><label>שיפועים: ${s.tiltCalibrated ? '<span class="ok">מכויל</span>' : '<span class="warn">לא מכויל</span>'}</label><button data-act="calibrateTilt">כייל אפס (רכב על משטח ישר)</button></div>
    <div class="row"><label>כיוון מצלמה: ${s.headingCalibrated ? '<span class="ok">מכויל</span>' : '<span class="warn">לא מכויל (מגנטי)</span>'}</label><button data-act="calibrateHeading">כייל לפי כיוון נסיעה</button></div>
    <p class="note">כיול כיוון: נהג בקו ישר מעל 15 קמ״ש עם קליטת GNSS טובה ולחץ. הכיול מתקן סטייה מגנטית וזווית התקנה, בהנחה שהמצלמה פונה קדימה בציר הרכב.</p>
    ${rng('headingOffset', 'תיקון כיוון ידני', -40, 40, 0.5, s.headingOffset, '°')}
    ${sel('oriSource', 'מקור כיוון המצלמה', [['auto', 'אוטומטי (חיישן, ואם אין – כיוון נסיעה)'], ['sensor', 'חיישן כיוון בלבד'], ['cog', 'כיוון נסיעה (GNSS) + זווית התקנה']], s.oriSource)}
    ${rng('mountYaw', 'זווית התקנה אופקית', -30, 30, 0.5, s.mountYaw, '°')}
    ${rng('mountPitch', 'הטיית מצלמה (כשאין חיישן שיפוע)', -20, 20, 0.5, s.mountPitch, '°')}
    <p class="note">כיוון נסיעה: מתאים לטלפון מקובע ברכב, ובדפדפנים שחוסמים חיישנים (Brave). זמין רק בתנועה, נשמר בעצירה, ומפגר כשנייה בפניות. זווית אופקית חיובית = המצלמה פונה ימינה מציר הרכב; הטיה חיובית = מעלה.</p>
    ${rng('hfov', 'FOV אופקי של המצלמה', 30, 120, 0.5, s.hfov, '°')}
    ${ck('fovCalibrated', 'FOV אומת מול נקודה מוכרת', s.fovCalibrated)}
    <p class="note">כיול FOV: כוון לנקודת עניין מוכרת בקצה התמונה והזז את המחוון עד שהסמן מתיישב עליה. עד לאימות, מיקום סמני AR מסומן כמשוער.</p>
    ${rng('camHeight', 'גובה המצלמה מעל הכביש', 0.6, 3, 0.05, s.camHeight, ' מ׳')}
    <p class="note">משמש להצבת שם הרחוב והצמתים על מישור הכביש ולהערכת מרחק לרכבים.</p>
    <div class="grp">זיהוי רכבים</div>
    ${sel('detMinScore', 'סף ודאות', [[0.4, '40%'], [0.5, '50%'], [0.6, '60%'], [0.7, '70%']], s.detMinScore)}
    <p class="note">זיהוי רכבים, אופנועים, משאיות ואוטובוסים מתבצע בטלפון בלבד (EfficientDet-Lite0). המודל נטען מהאינטרנט בפעם הראשונה ונשמר לשימוש ללא רשת. מרחקים ומהירות יחסית הם הערכה. מגדיל צריכת סוללה – ניתן לכבות בשכבות.</p>
    <div class="grp">מצלמה והקלטה</div>
    ${sel('cameraId', 'מצלמה', camOpts, s.cameraId)}
    ${sel('recQuality', 'איכות הקלטה', [['1080', '1080p · 4 Mbps'], ['720', '720p · 2.5 Mbps (חיסכון)']], s.recQuality)}
    ${sel('storageLimitGB', 'מגבלת נפח הקלטות', [[2, '2 GB'], [4, '4 GB'], [8, '8 GB'], [16, '16 GB'], [32, '32 GB'], [64, '64 GB']], s.storageLimitGB)}
    <div class="grp">נקודות עניין</div>
    ${sel('poiRadius', 'טווח חיפוש', [[1000, '1 ק״מ'], [2000, '2 ק״מ'], [5000, '5 ק״מ'], [10000, '10 ק״מ'], [20000, '20 ק״מ']], s.poiRadius)}
    ${rng('arMax', 'מספר סמני AR מרבי', 3, 25, 1, s.arMax, '')}
    <div class="chips">${Object.entries(CATS).map(([k, c]) => `<label><input type="checkbox" data-set="poiCats.${k}" ${s.poiCats[k] ? 'checked' : ''}> ${c.icon} ${c.he}</label>`).join('')}</div>
    <div class="grp">מפה ותצוגה</div>
    ${sel('mapMode', 'מצב מפה', [['north', 'צפון למעלה'], ['cog', 'כיוון נסיעה למעלה']], s.mapMode)}
    ${sel('mapType', 'סוג מפה', [['terrain', 'שטח (כיסוי קרקע + דרכים)'], ['simple', 'פשוט (דרכים ומים)']], s.mapType)}
    ${sel('theme', 'מצב תצוגה', [['day', 'יום'], ['night', 'לילה']], s.theme)}
    <div class="row"><label>שכבות</label><button data-act="layers">בחירת שכבות</button></div>
    <div class="grp">כללי</div>
    ${ck('demo', 'מצב הדגמה (נתונים מדומים)', s.demo)}
    <div class="row"><label>בדיקת מערכת</label><button data-act="diag">הפעל</button></div>
    <div class="row"><label>אשף הגדרה ראשונית</label><button data-act="wizard">הפעל שוב</button></div>
    <div class="row"><label>איפוס כל ההגדרות</label><button class="danger" data-act="resetSettings">איפוס</button></div>
    <div class="grp">מידע ורישוי</div>
    <p class="note">מפה: ${esc(ATTRIBUTION)}. נקודות עניין, רחובות וצמתים: נתוני OpenStreetMap (ODbL) דרך שרתי Overpass ציבוריים (private.coffee, VK Maps, FOSSGIS). זיהוי: MediaPipe Tasks Vision ו-EfficientDet-Lite0 (Apache 2.0). מנוע מפות: MapLibre GL JS (BSD-3).</p>
    <p class="note">מדי השיפוע מיועדים לתצוגה בלבד ואינם מערכת בטיחות להערכת סכנת התהפכות. סמני AR מייצגים מיקום גאוגרפי ואינם מבטיחים שהאובייקט נראה בפועל או שאינו מוסתר.</p>
  `, bindSettings);
}

export async function showTrips() {
  const recs = (await store.getAll('recs').catch(() => [])).filter(r => !r.test).sort((a, b) => b.created - a.created);
  const { usage, quota } = await store.storageEstimate();
  const total = recs.reduce((a, r) => a + (r.size || 0), 0);
  const kmh = v => isNum(v) ? Math.round(v * 3.6) + ' קמ״ש' : '—';
  const deg = v => isNum(v) ? Math.round(v) + '°' : '—';
  const st = { done: '', stopped: ' · נעצרה', interrupted: ' · נקטעה (שוחזרה)', recording: ' · בהקלטה', imported: ' · מיובאת' };
  openSheet('נסיעות מוקלטות', `
    <p class="note">הקלטות: ${fmtBytes(total)} מתוך מגבלה ${S.settings.storageLimitGB} GB · נפח דפדפן בשימוש ${fmtBytes(usage)} מתוך ${fmtBytes(quota)}</p>
    <div class="wiz-actions"><button data-act="importTrip">ייבוא חבילת נסיעה</button></div>
    ${recs.length ? recs.map(r => `
      <div class="trip"><h3>${new Date(r.created).toLocaleString('he-IL')}${r.demo ? ' · <span class="warn">הדגמה</span>' : ''}<span class="note">${st[r.status] || ''}</span></h3>
        <div class="stats">
          <span>משך: ${fmtDur(r.duration)}</span><span>מרחק: ${isNum(r.distance) ? (r.distance / 1000).toFixed(2) + ' ק״מ' : '—'}</span>
          <span>ממוצע: ${kmh(r.avgSpeed)}</span><span>מרבית: ${kmh(r.maxSpeed)}</span>
          <span>שיפוע אורכי מרבי: ${deg(r.maxPitch)}</span><span>שיפוע צידי מרבי: ${deg(r.maxRoll)}</span>
          <span>נפח: ${fmtBytes(r.size)}</span><span>${esc((r.mime || '').split(';')[0])} ${r.height || ''}p</span>
        </div>
        <div class="acts"><button class="primary" data-play="${r.id}">▶ צפייה</button><button class="danger" data-del="${r.id}">מחיקה</button></div>
      </div>`).join('') : '<p class="note">אין הקלטות עדיין.</p>'}
  `, root => {
    bindSettings(root);
    root.querySelectorAll('[data-play]').forEach(b => b.onclick = () => { closeSheet(); A.openPlayer(+b.dataset.play); });
    root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('למחוק את ההקלטה לצמיתות?')) return;
      const r = recs.find(x => x.id === +b.dataset.del); await store.deleteRecording(r); showTrips();
    });
  });
}

// ---------- diagnostics: real measurements only ----------
export async function showDiag() {
  openSheet('בדיקת מערכת', '<p class="note">מודד… (כ-4 שניות)</p>');
  const r0 = rates(); await sleep(3200); const r = rates();
  const ok = (b, t) => `<span class="${b ? 'ok' : 'bad'}">${t ?? (b ? 'תקין' : 'לא זמין')}</span>`;
  const ts = camTrackSettings(), mimes = supportedMimes(), est = await store.storageEstimate();
  let persisted = null; try { persisted = await navigator.storage?.persisted?.(); } catch {}
  const gl = (() => { try { return !!document.createElement('canvas').getContext('webgl'); } catch { return false; } })();
  const N = S.nav;
  const rows = [
    ['מצב', S.demo ? '<span class="warn">מצב הדגמה – נתוני חיישנים מדומים</span>' : 'נתונים אמיתיים'],
    ['מצלמה', S.cam.status === 'ok' ? ok(true, `${S.cam.w}×${S.cam.h}${ts.frameRate ? ' @ ' + Math.round(ts.frameRate) + ' FPS' : ''} · ${esc(S.cam.label)}`) : ok(false, esc(S.cam.err || S.cam.status))],
    ['GNSS', N.valid ? ok(true, `±${Math.round(N.acc)} מ׳ · ${r.geo.toFixed(1)} Hz · מהירות: ${N.speedSrc === 'gnss' ? 'מהחיישן' : N.speedSrc === 'calc' ? 'מחושבת' : '—'} · גובה: ${isNum(N.alt) ? 'זמין' : 'לא זמין'}`) : ok(false, esc(S.geo.err || S.geo.status))],
    ['דפדפן', S.env.brave ? '<span class="warn">Brave – חוסם חיישני תנועה. מומלץ Chrome</span>' : 'תקין'],
    ['אוריינטציה מוחלטת', r.abs > 0 ? ok(true, `${r.abs.toFixed(0)} Hz`) : ok(false, 'אין אירועי חיישן')],
    ['מקור כיוון ל-AR', S.ori.src === 'sensor' && S.ori.status === 'ok' ? ok(true, 'חיישן') : S.ori.src === 'cog' ? (S.ori.status === 'ok' ? '<span class="warn">כיוון נסיעה (GNSS)</span>' : '<span class="warn">כיוון נסיעה – ממתין לתנועה</span>') : ok(false, 'אין – AR לא זמין')],
    ['אוריינטציה יחסית (שיפוע)', r.rel > 0 ? ok(true, `${r.rel.toFixed(0)} Hz`) : S.tilt.status === 'ok' ? ok(true, 'מתוך האוריינטציה המוחלטת') : ok(false)],
    ['תאוצה (Device Motion)', r.motion > 0 ? ok(true, `${r.motion.toFixed(0)} Hz`) : ok(false)],
    ['WebGL (מפה)', ok(gl)],
    ['זיהוי רכבים', DET.status === 'ok' ? ok(true, `${DET.delegate} · ${DET.ms.toFixed(0)} ms לפריים · ${DET.hz.toFixed(1)} Hz`) : DET.status === 'loading' ? 'טוען מודל…' : ok(false, esc(DET.err || DET.status))],
    ['נתוני דרכים', ROADS.ways.length ? ok(true, `${ROADS.ways.length} דרכים · ${ROADS.junctions.length} צמתים · ${ROADS.status === 'cache' ? 'מהמטמון' : 'מהרשת'}`) : ok(false, esc(ROADS.err || ROADS.status))],
    ['נקודות עניין', S.poi.list.length ? ok(true, `${S.poi.list.length} · ${S.poi.status === 'cache' ? 'מהמטמון' : 'מהרשת'}`) : ok(false, esc(S.poi.err || S.poi.status))],
    ['Overpass (שאילתה אחרונה)', OV.last ? ok(OV.last.ok, `${esc(OV.last.host)} · ${OV.last.ok ? 'הצליחה' : esc(OV.last.err)} · ${(OV.last.ms / 1000).toFixed(1)} ש׳`) : 'עוד לא נשלחה'],
    ['מפה', esc(S.map.status)],
    ['OPFS', ok(await store.opfsAvailable(), (await store.opfsAvailable()) ? 'זמין' : 'לא זמין – גיבוי IndexedDB')],
    ['Wake Lock', ok('wakeLock' in navigator)],
    ['אחסון', `${fmtBytes(est.usage)} / ${fmtBytes(est.quota)} · ${persisted ? 'קבוע' : 'לא קבוע (עלול להימחק בלחץ אחסון)'}`],
    ['פורמטי הקלטה', mimes.map(([m, b]) => `<div class="${b ? 'ok' : 'bad'}" dir="ltr">${b ? '✓' : '✗'} ${m}</div>`).join('') || ok(false)],
    ['אינטרנט', ok(navigator.onLine, navigator.onLine ? 'מחובר' : 'מנותק')],
    ['ביצועים', `${S.perf.fps.toFixed(0)} FPS · רמת התאמה ${S.perf.level}`],
    ['קנבס', `${document.getElementById('screen').width}×${document.getElementById('screen').height}`],
  ];
  openSheet('בדיקת מערכת', `<table class="diag">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
    <p class="note">כל הערכים נמדדו במכשיר זה כעת. קצב אירועי החיישנים נקבע על ידי הדפדפן ואינו קבוע.</p>
    <div class="wiz-actions"><button data-act="testRecording">בדיקת הקלטה (3 שניות)</button></div><div id="recTestOut" class="note"></div>`, bindSettings);
}

// ---------- first run wizard ----------
export function showWizard(step = 1) {
  const s = S.settings;
  const steps = {
    1: ['אישור גישה למצלמה ולמיקום', `<p>האפליקציה משתמשת במצלמה האחורית, במיקום ובחיישני התנועה. כל הנתונים וההקלטות נשמרים בטלפון בלבד.</p>
        <div class="wiz-actions"><button class="primary" data-w="perm">אשר גישה</button></div><div id="wout" class="note"></div>`],
    2: ['בדיקת חיישנים', `<p>בודק זמינות חיישני אוריינטציה ותנועה…</p><div id="wout" class="note"></div>`],
    3: ['קיבוע הטלפון', `<p>קבע את הטלפון לרוחב (Landscape), במתקן יציב, כשהמצלמה האחורית פונה קדימה בציר הרכב והמסך פונה לנהג.</p>
        <p class="note">ההקלטה עשויה להיעצר בעת נעילת מסך, מעבר לאפליקציה אחרת או סגירת הדפדפן. האפליקציה מבקשת למנוע כיבוי מסך במהלך נסיעה.</p>`],
    4: ['כיול', `<p>כשהרכב עומד על משטח ישר, לחץ "כייל אפס שיפועים".</p>
        <div class="wiz-actions"><button data-act="calibrateTilt">כייל אפס שיפועים</button></div>
        <p class="note">כיול כיוון המצלמה מתבצע בנסיעה (הגדרות ← "כייל לפי כיוון נסיעה"). עד אז המצפן מבוסס על צפון מגנטי.</p>
        <p class="note">מדי השיפוע מיועדים לתצוגה בלבד ואינם מערכת בטיחות.</p>`],
    5: ['בדיקת הקלטה קצרה', `<p>הקלטה של 3 שניות לבדיקת המקודד והאחסון.</p>
        <div class="wiz-actions"><button data-act="testRecording">התחל בדיקה</button></div><div id="recTestOut" class="note"></div>
        ${ck('demo', 'הפעל מצב הדגמה (נתונים מדומים, לבדיקת ממשק בלבד)', s.demo)}`],
  };
  const [t, html] = steps[step];
  openSheet(`הגדרה ראשונית · ${step}/5`, `<div class="wiz-step">שלב ${step} מתוך 5</div><h3>${t}</h3>${html}
    <div class="wiz-actions">${step > 1 ? '<button data-w="back">הקודם</button>' : ''}
    ${step < 5 ? '<button class="primary" data-w="next">הבא</button>' : '<button class="primary" data-w="done">התחל נסיעה</button>'}
    <button data-w="skip">דלג</button></div>`, root => {
    bindSettings(root);
    const out = root.querySelector('#wout');
    root.querySelectorAll('[data-w]').forEach(b => b.onclick = async () => {
      const w = b.dataset.w;
      if (w === 'perm') { out.textContent = 'מבקש הרשאות…'; const res = await A.requestAll(); out.innerHTML = res; }
      else if (w === 'next') showWizard(step + 1);
      else if (w === 'back') showWizard(step - 1);
      else { s.setupDone = true; saveSettings(s); closeSheet(); A.wizardDone(); }
    });
    if (step === 2) (async () => {
      const a = rates(); await sleep(2500); const b = rates();
      out.innerHTML = [
        `אוריינטציה מוחלטת (מצפן): ${b.abs > 0 ? `<span class="ok">זמין · ${b.abs.toFixed(0)} Hz</span>` : `<span class="warn">לא זמין${S.env.brave ? ' – Brave חוסם חיישנים, מומלץ לפתוח ב-Chrome' : ''}. AR יעבוד לפי כיוון הנסיעה</span>`}`,
        `שיפוע: ${S.tilt.status === 'ok' ? `<span class="ok">זמין</span>` : '<span class="bad">לא זמין</span>'}`,
        `תאוצה: ${S.motion.status === 'ok' ? `<span class="ok">זמין · ${b.motion.toFixed(0)} Hz</span>` : '<span class="warn">לא זמין – אין חיווי רעידות</span>'}`,
        `מיקום: ${S.nav.valid ? `<span class="ok">±${Math.round(S.nav.acc)} מ׳</span>` : `<span class="warn">${esc(S.geo.err || 'ממתין לקליטה')}</span>`}`,
      ].join('<br>');
    })();
  });
}
export { resetSettings };

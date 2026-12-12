// Records the composite canvas only (canvas.captureStream + MediaRecorder). No second camera recording.
// Segments are persisted every 2 s (OPFS file per segment, IndexedDB fallback) so nothing accumulates in RAM.
import { S } from './state.js';
import { canvas } from './hud.js';
import * as store from './store.js';
import { MetaWriter, loadMeta, statsFromSamples } from './meta.js';
import { toast } from './ui.js';

const CANDIDATES = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.4d0028', 'video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=avc1', 'video/mp4',
  'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
export function supportedMimes() {
  if (typeof MediaRecorder === 'undefined') return [];
  return CANDIDATES.map(m => { let ok = false; try { ok = MediaRecorder.isTypeSupported(m); } catch {} return [m, ok]; });
}
export function pickMime() { const s = supportedMimes().find(([, ok]) => ok); return s ? s[0] : ''; }

let mr = null, rec = null, seq = 0, chain = Promise.resolve(), meta = null, stopWait = null, timer = null, writeFailed = false;
export const recMeta = () => meta;

async function totalStored() { try { return (await store.getAll('recs')).reduce((a, r) => a + (r.size || 0), 0); } catch { return 0; } }

export async function startRecording({ test = false } = {}) {
  if (S.rec.active || S.app === 'stopping') return null;
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) { toast('הקלטה אינה נתמכת בדפדפן זה', true); return null; }
  const { usage, quota } = await store.storageEstimate();
  if (quota && quota - usage < 600e6) { toast('אין מספיק מקום פנוי להקלטה', true); return null; }
  if (!test && await totalStored() > S.settings.storageLimitGB * 1e9) { toast('הגעת למגבלת נפח ההקלטות – מחק הקלטות ישנות', true); return null; }
  const mime = pickMime(), fps = 30, bps = S.settings.recQuality === '720' ? 2500000 : 4000000;
  let stream;
  try {
    stream = canvas.captureStream(fps);
    mr = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bps } : { videoBitsPerSecond: bps });
  } catch (e) { toast('לא ניתן להפעיל הקלטה: ' + e.message, true); return null; }
  const id = Date.now();
  rec = { id, created: id, status: 'recording', mime: mr.mimeType || mime || 'video/webm', store: (await store.opfsAvailable()) ? 'opfs' : 'idb',
    width: canvas.width, height: canvas.height, fps, bps, demo: S.demo, test, size: 0, chunks: 0, duration: 0 };
  await store.put('recs', rec);
  seq = 0; chain = Promise.resolve(); writeFailed = false;
  meta = new MetaWriter(rec);
  Object.assign(S.rec, { active: true, id, t0: performance.now(), bytes: 0, bps, mime: rec.mime, warn: '', label: `${rec.mime.includes('mp4') ? 'MP4' : 'WebM'} ${canvas.height}p` });
  mr.ondataavailable = e => {
    if (!e.data || !e.data.size) return;
    const s = seq++, b = e.data; S.rec.bytes += b.size;
    chain = chain.then(() => store.writeChunk(rec, s, b)).then(() => { rec.chunks = s + 1; rec.size += b.size; })
      .catch(err => { if (!writeFailed) { writeFailed = true; toast(err?.name === 'QuotaExceededError' ? 'מחסור באחסון – ההקלטה נעצרה ונשמרה' : 'שגיאת כתיבה – ההקלטה נעצרה', true); stopRecording('storage'); } });
  };
  mr.onstart = () => { S.rec.t0 = performance.now(); meta.start(S.rec.t0); };
  mr.onerror = e => { toast('ההקלטה נעצרה עקב שגיאה (' + (e.error?.name || 'MediaRecorder') + ')', true); stopRecording('error'); };
  mr.onstop = () => { stream.getTracks().forEach(t => t.stop()); stopWait && stopWait(); };
  mr.start(2000);
  S.app = 'recording';
  timer = setInterval(checkStorage, 10000);
  return rec;
}

async function checkStorage() {
  if (!S.rec.active) return;
  const { usage, quota } = await store.storageEstimate();
  if (quota && quota - usage < 300e6) { toast('האחסון כמעט מלא – ההקלטה נעצרה ונשמרה', true); stopRecording('storage'); return; }
  if (!rec.test && (await totalStored()) + S.rec.bytes - rec.size > S.settings.storageLimitGB * 1e9) { toast('הגעת למגבלת נפח – ההקלטה נעצרה ונשמרה', true); stopRecording('limit'); }
  if (mr && mr.state === 'inactive' && S.rec.active) stopRecording('error');
}

export async function stopRecording(reason = 'user') {
  if (!S.rec.active || !mr) return null;
  S.rec.active = false; S.app = 'stopping'; clearInterval(timer);
  const duration = (performance.now() - S.rec.t0) / 1000;
  if (mr.state !== 'inactive') await new Promise(res => { stopWait = res; try { mr.stop(); } catch { res(); } setTimeout(res, 5000); });
  await chain;
  meta.event('stop', reason);
  await meta.finish();
  Object.assign(rec, meta.summary(duration), { status: reason === 'user' || reason === 'test' ? 'done' : 'stopped', endReason: reason });
  rec.size = Math.max(rec.size, 0);
  await store.put('recs', rec).catch(() => {});
  const out = rec; mr = null; meta = null; rec = null;
  S.app = 'ready'; S.rec.warn = reason === 'user' || reason === 'test' ? '' : 'ההקלטה האחרונה נעצרה';
  return out;
}

/** at startup: recordings left in 'recording' state were cut off (crash, tab killed) - make them playable */
export async function recoverInterrupted() {
  let n = 0;
  for (const r of await store.getAll('recs').catch(() => [])) {
    if (r.status !== 'recording') continue;
    try {
      const m = await loadMeta(r.id), blob = await store.getVideoBlob(r);
      Object.assign(r, statsFromSamples(m.s), { status: 'interrupted', size: blob.size });
      if (!blob.size) { await store.deleteRecording(r); continue; }
      await store.put('recs', r); n++;
    } catch {}
  }
  if (n) toast(`${n} הקלטות שנקטעו שוחזרו (חלקית)`);
}

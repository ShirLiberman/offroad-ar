// Local storage: IndexedDB (records, metadata, POI cache, fallback video chunks) + OPFS (video segments).
const DB_NAME = 'offroad-ar', DB_VER = 2;
let dbp = null;
export function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('recs')) d.createObjectStore('recs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: ['recId', 'seq'] });
      if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks', { keyPath: ['recId', 'seq'] });
      if (!d.objectStoreNames.contains('poi')) d.createObjectStore('poi', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
      if (!d.objectStoreNames.contains('roads')) d.createObjectStore('roads', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
async function os(name, mode = 'readonly') { return (await db()).transaction(name, mode).objectStore(name); }
export async function put(store, v) { return wrap((await os(store, 'readwrite')).put(v)); }
export async function get(store, k) { return wrap((await os(store)).get(k)); }
export async function getAll(store) { return wrap((await os(store)).getAll()); }
export async function del(store, k) { return wrap((await os(store, 'readwrite')).delete(k)); }
const recRange = id => IDBKeyRange.bound([id, -Infinity], [id, Infinity]);
export async function getAllFor(store, recId) { return wrap((await os(store)).getAll(recRange(recId))); }
export async function delFor(store, recId) { return wrap((await os(store, 'readwrite')).delete(recRange(recId))); }

// ---------- OPFS ----------
let opfsOk = null;
export async function opfsAvailable() {
  if (opfsOk !== null) return opfsOk;
  try {
    if (!navigator.storage?.getDirectory || typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) return (opfsOk = false);
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle('.probe', { create: true });
    const w = await fh.createWritable(); await w.write(new Blob(['ok'])); await w.close();
    await root.removeEntry('.probe');
    return (opfsOk = true);
  } catch { return (opfsOk = false); }
}
async function recDir(id, create) {
  const root = await navigator.storage.getDirectory();
  const recs = await root.getDirectoryHandle('recs', { create: true });
  return recs.getDirectoryHandle(String(id), { create });
}
const segName = seq => 'c' + String(seq).padStart(6, '0') + '.bin';

/** write one MediaRecorder segment; each segment is a closed file => survives a crash */
export async function writeChunk(rec, seq, blob) {
  if (rec.store === 'opfs') {
    const dir = await recDir(rec.id, true);
    const fh = await dir.getFileHandle(segName(seq), { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
  } else {
    await put('chunks', { recId: rec.id, seq, blob });
  }
}
/** whole video as a disk-backed Blob (no copy into memory) */
export async function getVideoBlob(rec) {
  const parts = [];
  if (rec.store === 'opfs') {
    try {
      const dir = await recDir(rec.id, false);
      const names = [];
      for await (const [name, h] of dir.entries()) if (h.kind === 'file') names.push(name);
      names.sort();
      for (const n of names) parts.push(await (await dir.getFileHandle(n)).getFile());
    } catch { /* missing dir */ }
  } else {
    const ch = await getAllFor('chunks', rec.id);
    ch.sort((a, b) => a.seq - b.seq);
    for (const c of ch) parts.push(c.blob);
  }
  return new Blob(parts, { type: (rec.mime || 'video/webm').split(';')[0] });
}
export async function deleteRecording(rec) {
  try { if (rec.store === 'opfs') { const root = await navigator.storage.getDirectory(); const recs = await root.getDirectoryHandle('recs', { create: true }); await recs.removeEntry(String(rec.id), { recursive: true }); } } catch {}
  await delFor('chunks', rec.id).catch(() => {});
  await delFor('meta', rec.id).catch(() => {});
  await del('recs', rec.id);
}
export async function storageEstimate() {
  try { const e = await navigator.storage.estimate(); return { usage: e.usage || 0, quota: e.quota || 0 }; } catch { return { usage: 0, quota: 0 }; }
}
export async function requestPersist() { try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; } }
export async function kvGet(k) { try { return (await get('kv', k))?.v; } catch { return undefined; } }
export async function kvSet(k, v) { try { await put('kv', { k, v }); } catch {} }

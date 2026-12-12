// Shared Overpass API client: one request at a time (public servers allow ~2 slots per IP), endpoint
// rotation on failure, and errors that say what actually happened (HTTP code / timeout / server runtime error).
// The main instance (overpass-api.de) discourages app traffic and is often at capacity, so it is tried last.
import { now } from './util.js';

export const ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.vk.com/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
let idx = 0, chain = Promise.resolve();
export const OV = { last: null };   // last outcome, for diagnostics: { ok, host, code, err, ms, t }

const host = u => { try { return new URL(u).hostname; } catch { return u; } };

async function once(url, query, timeoutMs) {
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), timeoutMs), t0 = now();
  try {
    const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), signal: ac.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!r.ok) { const e = new Error(r.status === 429 ? 'HTTP 429 – מגבלת קצב' : r.status >= 500 ? `HTTP ${r.status} – שרת עמוס` : `HTTP ${r.status}`); e.code = r.status; throw e; }
    const json = await r.json();
    // Overpass reports query timeouts / memory limits with HTTP 200 and a "remark", possibly with partial data
    if (json.remark && /runtime error|timed out|out of memory/i.test(json.remark)) { const e = new Error('השרת לא הספיק להשלים את השאילתה'); e.code = 'remark'; throw e; }
    OV.last = { ok: true, host: host(url), code: 200, err: '', ms: now() - t0, t: Date.now() };
    return json;
  } catch (e) {
    const err = e.name === 'AbortError' ? 'תם הזמן' : e.code ? e.message : 'שגיאת רשת / CORS';
    OV.last = { ok: false, host: host(url), code: e.code || null, err, ms: now() - t0, t: Date.now() };
    const out = new Error(`${err} (${host(url)})`); out.code = e.code || (e.name === 'AbortError' ? 'timeout' : 'net');
    throw out;
  } finally { clearTimeout(to); }
}

/** Queued query. Tries up to `tries` endpoints, rotating on failure; the next call starts from the last good one. */
export function overpass(query, { timeoutMs = 35000, tries = 2 } = {}) {
  const run = async () => {
    let lastErr = null;
    for (let i = 0; i < Math.min(tries, ENDPOINTS.length); i++) {
      try { return await once(ENDPOINTS[idx], query, timeoutMs); }
      catch (e) { lastErr = e; idx = (idx + 1) % ENDPOINTS.length; }
    }
    throw lastErr;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

/** retry delay after `n` consecutive failures: 15 s, 30 s, 60 s … capped at 5 min (60 s floor after a 429) */
export function retryDelay(n, code) {
  const d = Math.min(300000, 15000 * 2 ** Math.max(0, n - 1));
  return code === 429 ? Math.max(60000, d) : d;
}

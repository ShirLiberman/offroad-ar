// Small math / format helpers. No allocations in hot paths where avoidable.
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const EARTH_R = 6371008.8;
export const now = () => performance.now();
export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const wrap360 = a => ((a % 360) + 360) % 360;
/** signed smallest difference a-b in degrees, range (-180,180] */
export const angDiff = (a, b) => { let d = wrap360(a - b); return d > 180 ? d - 360 : d; };
export const isNum = v => typeof v === 'number' && Number.isFinite(v);

export function haversine(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dp = p2 - p1, dl = (lon2 - lon1) * D2R;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}
/** initial bearing (true north, deg) */
export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return wrap360(Math.atan2(y, x) * R2D);
}
/** circular mean of angles in degrees */
export function circMean(arr) {
  let s = 0, c = 0;
  for (const a of arr) { s += Math.sin(a * D2R); c += Math.cos(a * D2R); }
  return { mean: wrap360(Math.atan2(s, c) * R2D), R: Math.hypot(s, c) / Math.max(1, arr.length) };
}
// Web Mercator (512px tiles, as MapLibre)
export function mercX(lon, ws) { return (lon + 180) / 360 * ws; }
export function mercY(lat, ws) {
  const s = Math.sin(clamp(lat, -85.05, 85.05) * D2R);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * ws;
}
export function metersPerPixel(lat, zoom) { return 40075016.686 * Math.cos(lat * D2R) / (512 * 2 ** zoom); }

export const fmtDist = m => !isNum(m) ? '—' : m < 1000 ? `${Math.round(m)} מ׳` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} ק״מ`;
export function fmtDur(sec) {
  if (!isNum(sec)) return '—';
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
export const fmtBytes = b => !isNum(b) ? '—' : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`;
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Exponential smoothing with time constant tau (s) */
export function emaAlpha(dt, tau) { return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau); }

/** event-rate meter */
export class RateMeter {
  constructor() { this.n = 0; this.t0 = now(); this.hz = 0; this.last = 0; }
  tick() { this.n++; const t = now(); this.last = t; if (t - this.t0 > 2000) { this.hz = this.n * 1000 / (t - this.t0); this.n = 0; this.t0 = t; } }
  age() { return this.last ? now() - this.last : Infinity; }
}

export const CARD_HE = ['צ', 'צ־מז', 'מז', 'ד־מז', 'ד', 'ד־מע', 'מע', 'צ־מע'];
export const cardinalHe = deg => CARD_HE[Math.round(wrap360(deg) / 45) % 8];

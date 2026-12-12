// Persistent settings (localStorage). Every value has a default.
const KEY = 'oar.settings.v1';
export const LAYERS = [
  ['speed', 'מהירות ומרחק'], ['compass', 'סרגל מצפן'], ['incl', 'מדי שיפוע'],
  ['map', 'מפה עגולה'], ['coords', 'קואורדינטות'], ['alt', 'גובה, דיוק והקלטה'], ['ar', 'נקודות עניין AR'],
  ['street', 'שם רחוב על הכביש'], ['junc', 'צמתים AR'], ['det', 'זיהוי רכבים ואופנועים'],
];
export const DEFAULTS = {
  setupDone: false,
  demo: false,
  mapMode: 'north',          // 'north' | 'cog'
  mapZoom: 14.5,
  theme: 'day',              // 'day' | 'night'
  mapType: 'terrain',        // 'terrain' | 'simple'
  layers: { speed: true, compass: true, incl: true, map: true, coords: true, alt: true, ar: true, street: true, junc: true, det: true },
  camHeight: 1.3,            // camera height above ground (m) - for road-plane projection
  detMinScore: 0.5,          // minimum detector confidence
  recQuality: '1080',        // '1080' | '720'
  cameraId: '',
  hfov: 66,                  // horizontal FOV (deg) of the camera's native frame - ESTIMATE until calibrated
  fovCalibrated: false,
  headingOffset: 0,          // deg added to sensor heading => true heading of camera
  headingCalibrated: false,
  tiltRef: null,             // [x,y,z] device-frame "up" at zero calibration
  tiltCalibrated: false,
  oriSource: 'auto',         // 'auto' (sensor, else GNSS course) | 'sensor' | 'cog' (GNSS course + mount angles)
  mountYaw: 0,               // deg: camera axis relative to vehicle axis (+ = camera points right) - COG mode
  mountPitch: 0,             // deg: camera elevation (+ = up) when no gravity sensor - COG mode
  poiRadius: 5000,
  poiCats: { peak: true, viewpoint: true, spring: true, stream: true, nature: true, camp: true, historic: true, place: true, food: false, fuel: true, tourism: true, trailhead: true },
  arMax: 12,
  storageLimitGB: 8,
};
function merge(d, s) {
  const o = Array.isArray(d) ? [...d] : { ...d };
  if (s && typeof s === 'object') for (const k in s) {
    if (d && d[k] && typeof d[k] === 'object' && !Array.isArray(d[k])) o[k] = merge(d[k], s[k]); else o[k] = s[k];
  }
  return o;
}
export function loadSettings() {
  try { return merge(DEFAULTS, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return merge(DEFAULTS, {}); }
}
export function saveSettings(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* quota/private mode */ } }
export function resetSettings() { try { localStorage.removeItem(KEY); } catch {} return merge(DEFAULTS, {}); }

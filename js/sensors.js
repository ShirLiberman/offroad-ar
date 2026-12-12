// GNSS, orientation and motion sources. Real listeners and the demo source share the same ingest functions.
import { S } from './state.js';
import { D2R, R2D, now, wrap360, clamp, emaAlpha, RateMeter, isNum } from './util.js';
import { onFix } from './trip.js';

const geoRate = new RateMeter(), absRate = new RateMeter(), relRate = new RateMeter(), motRate = new RateMeter();
let watchId = null;

// ---------- GNSS ----------
export function startGeo() {
  if (!('geolocation' in navigator)) { S.geo.status = 'unavailable'; S.geo.err = 'אין תמיכה במיקום'; return; }
  if (watchId !== null) return;
  S.geo.status = 'searching';
  watchId = navigator.geolocation.watchPosition(p => {
    if (S.demo) return;
    const c = p.coords;
    ingestFix({
      t: now(), ts: p.timestamp, lat: c.latitude, lon: c.longitude, acc: c.accuracy,
      alt: isNum(c.altitude) ? c.altitude : null, altAcc: isNum(c.altitudeAccuracy) ? c.altitudeAccuracy : null,
      speed: isNum(c.speed) ? c.speed : null, heading: isNum(c.heading) ? c.heading : null,
    });
  }, e => {
    if (S.demo) return;
    if (e.code === 1) { S.geo.status = 'denied'; S.geo.err = 'הרשאת מיקום נדחתה'; stopGeo(); }
    else if (e.code === 2) { S.geo.status = 'unavailable'; S.geo.err = 'מיקום לא זמין'; }
    else { S.geo.status = 'searching'; S.geo.err = 'ממתין לקליטת GNSS'; }
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
export function stopGeo() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }

export function ingestFix(f) {
  geoRate.tick(); S.geo.hz = geoRate.hz; S.geo.status = 'ok'; S.geo.err = '';
  S.fix = f;
  onFix(f);
}

// ---------- Orientation ----------
// W3C: R = Rz(alpha) Rx(beta) Ry(gamma), device frame -> earth frame (x=E, y=N, z=Up)
const col0 = [0, 0, 0], col1 = [0, 0, 0], col2 = [0, 0, 0];
function cols(a, b, g) {
  const ca = Math.cos(a * D2R), sa = Math.sin(a * D2R), cb = Math.cos(b * D2R), sb = Math.sin(b * D2R), cg = Math.cos(g * D2R), sg = Math.sin(g * D2R);
  col0[0] = ca * cg - sa * sb * sg; col0[1] = sa * cg + ca * sb * sg; col0[2] = -cb * sg;
  col1[0] = -sa * cb; col1[1] = ca * cb; col1[2] = sb;
  col2[0] = ca * sg + sa * sb * cg; col2[1] = sa * sg - ca * sb * cg; col2[2] = cb * cg;
  return [-cb * sg, sb, cb * cg]; // earth "up" expressed in device frame (row 2)
}
export const screenAngle = () => (screen.orientation && isNum(screen.orientation.angle)) ? screen.orientation.angle : (isNum(window.orientation) ? window.orientation : 0);

const fwd = [0, 1, 0], up = [0, 0, 1];
let lastAbsT = 0, lastTiltT = 0, haveFwd = false;
const gDev = [0, 1, 0]; let haveG = false;

function norm(v) { const n = Math.hypot(v[0], v[1], v[2]) || 1; v[0] /= n; v[1] /= n; v[2] /= n; return v; }
function cross(a, b, o) { o[0] = a[1] * b[2] - a[2] * b[1]; o[1] = a[2] * b[0] - a[0] * b[2]; o[2] = a[0] * b[1] - a[1] * b[0]; return o; }

/** absolute orientation sample -> camera basis in world frame (sensor north) */
export function ingestAbs(a, b, g) {
  if (!isNum(a) || !isNum(b) || !isNum(g)) return;
  absRate.tick();
  const t = now(), dt = lastAbsT ? (t - lastAbsT) / 1000 : 0.05; lastAbsT = t;
  if (S.settings.oriSource === 'cog') { if (relRate.age() > 1500) ingestTilt(b, g, dt); return; }   // vehicle-locked mode: tilt only
  cols(a, b, g);
  const th = screenAngle() * D2R, st = Math.sin(th), ct = Math.cos(th);
  const f0 = -col2[0], f1 = -col2[1], f2 = -col2[2];
  const u0 = st * col0[0] + ct * col1[0], u1 = st * col0[1] + ct * col1[1], u2 = st * col0[2] + ct * col1[2];
  const k = haveFwd ? emaAlpha(dt, 0.12) : 1; haveFwd = true;
  fwd[0] += (f0 - fwd[0]) * k; fwd[1] += (f1 - fwd[1]) * k; fwd[2] += (f2 - fwd[2]) * k; norm(fwd);
  up[0] += (u0 - up[0]) * k; up[1] += (u1 - up[1]) * k; up[2] += (u2 - up[2]) * k;
  const o = S.ori;
  cross(fwd, up, o.right); norm(o.right); cross(o.right, fwd, o.up); norm(o.up);
  o.fwd[0] = fwd[0]; o.fwd[1] = fwd[1]; o.fwd[2] = fwd[2];
  o.headingSensor = wrap360(Math.atan2(fwd[0], fwd[1]) * R2D);
  o.heading = wrap360(o.headingSensor + (S.settings.headingOffset || 0));
  o.camElev = Math.asin(clamp(fwd[2], -1, 1)) * R2D;
  o.status = 'ok'; o.src = 'sensor'; o.abs = true; o.hz = absRate.hz; o.lastT = t;
  if (relRate.age() > 1500) ingestTilt(b, g, dt);
}

/** tilt from (relative or absolute) beta/gamma -> gravity "up" vector in device frame */
export function ingestTilt(b, g, dtIn) {
  if (!isNum(b) || !isNum(g)) return;
  const t = now(), dt = dtIn ?? (lastTiltT ? (t - lastTiltT) / 1000 : 0.05); lastTiltT = t;
  const u = cols(0, b, g);
  const k = haveG ? emaAlpha(dt, 0.35) : 1; haveG = true;
  gDev[0] += (u[0] - gDev[0]) * k; gDev[1] += (u[1] - gDev[1]) * k; gDev[2] += (u[2] - gDev[2]) * k; norm(gDev);
  computeTilt();
}

const ref = [0, 1, 0], fw0 = [0, 0, -1], rt0 = [0, 0, 0];
function computeTilt() {
  const s = S.settings;
  if (s.tiltCalibrated && Array.isArray(s.tiltRef)) { ref[0] = s.tiltRef[0]; ref[1] = s.tiltRef[1]; ref[2] = s.tiltRef[2]; }
  else { const th = screenAngle() * D2R; ref[0] = Math.sin(th); ref[1] = Math.cos(th); ref[2] = 0; }
  norm(ref);
  // vehicle forward = camera axis (device -Z) made orthogonal to reference up
  fw0[0] = 0; fw0[1] = 0; fw0[2] = -1;
  const d = fw0[2] * ref[2] + fw0[1] * ref[1];
  fw0[0] -= d * ref[0]; fw0[1] -= d * ref[1]; fw0[2] -= d * ref[2]; norm(fw0);
  cross(fw0, ref, rt0); norm(rt0);
  const gx = gDev[0] * rt0[0] + gDev[1] * rt0[1] + gDev[2] * rt0[2];
  const gy = gDev[0] * fw0[0] + gDev[1] * fw0[1] + gDev[2] * fw0[2];
  const gz = gDev[0] * ref[0] + gDev[1] * ref[1] + gDev[2] * ref[2];
  const T = S.tilt;
  T.pitch = Math.atan2(gy, Math.hypot(gx, gz)) * R2D;   // + nose up
  T.roll = Math.atan2(-gx, gz) * R2D;                    // + right side down
  T.status = 'ok'; T.lastT = now();
}
/** current gravity-up vector in device frame (for zero calibration) */
export function currentUpDevice() { return haveG ? [gDev[0], gDev[1], gDev[2]] : null; }

export function ingestMotion(lin, rot) {
  motRate.tick();
  const M = S.motion, k = 0.15;
  M.lin += (lin - M.lin) * k; M.rot += (rot - M.rot) * k;
  M.status = 'ok'; M.hz = motRate.hz;
}

let listening = false;
export function startOrientation() {
  if (listening) return; listening = true;
  const absSupported = 'ondeviceorientationabsolute' in window;
  if (absSupported) window.addEventListener('deviceorientationabsolute', e => { if (!S.demo) ingestAbs(e.alpha, e.beta, e.gamma); });
  window.addEventListener('deviceorientation', e => {
    if (S.demo) return;
    if (!absSupported && e.absolute) ingestAbs(e.alpha, e.beta, e.gamma);
    if (isNum(e.beta)) { relRate.tick(); ingestTilt(e.beta, e.gamma); }
  });
  window.addEventListener('devicemotion', e => {
    if (S.demo) return;
    let lin = null;
    const a = e.acceleration, ag = e.accelerationIncludingGravity;
    if (a && isNum(a.x)) lin = Math.hypot(a.x, a.y, a.z);
    else if (ag && isNum(ag.x)) lin = Math.abs(Math.hypot(ag.x, ag.y, ag.z) - 9.81);
    const r = e.rotationRate;
    const rot = r && isNum(r.alpha) ? Math.hypot(r.alpha, r.beta, r.gamma) : 0;
    if (lin !== null) ingestMotion(lin, rot);
  });
}
/** iOS-style permission (no-op on Android Chrome) */
export async function requestSensorPermission() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') await DeviceOrientationEvent.requestPermission();
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') await DeviceMotionEvent.requestPermission();
  } catch { /* ignore */ }
}

/** 4 Hz health tick: staleness + tilt reliability */
export function sensorTick() {
  const o = S.ori, T = S.tilt, M = S.motion;
  o.age = absRate.age();
  if (o.status === 'ok' && o.src === 'sensor' && o.age > 1500) o.status = 'stale';
  o.hz = absRate.hz; M.hz = motRate.hz;
  if (M.status === 'ok' && motRate.age() > 1500) M.status = 'stale';
  const tAge = T.lastT ? now() - T.lastT : Infinity;
  if (tAge > 1500) { T.ok = false; T.reason = T.status === 'init' ? 'אין חיישן' : 'אין נתונים'; if (T.status === 'ok') T.status = 'stale'; }
  else if (M.status === 'ok' && M.lin > 2.5) { T.ok = false; T.reason = 'תאוצה'; }
  else if (M.status === 'ok' && M.rot > 45) { T.ok = false; T.reason = 'רעידות'; }
  else { T.ok = true; T.reason = ''; }
}
export const rates = () => ({ geo: geoRate.hz, abs: absRate.hz, rel: relRate.hz, motion: motRate.hz });

// ---------- vehicle-locked orientation from GNSS course ----------
// For a phone fixed in a car mount: camera heading = vehicle course (COG) + mount yaw. Used when the browser gives
// no orientation events (Brave blocks motion sensors) or when chosen explicitly (magnetometers are unreliable inside
// a car). Camera elevation comes from gravity when available, otherwise from the mountPitch setting. Roll is assumed 0.
// Limitations: COG exists only while moving (held when stopped) and lags ~1 s in turns.
let vHead = null, vLastT = 0;
const sensorLive = () => absRate.age() < 1500;
export function vehicleOriUpdate() {
  const mode = S.settings.oriSource, o = S.ori, N = S.nav;
  const want = !S.demo && (mode === 'cog' || (mode === 'auto' && !sensorLive()));
  if (!want) { if (o.src === 'cog') { o.status = 'stale'; o.src = ''; vHead = null; } return; }
  if (!N.valid || !isNum(N.cog) || N.cogState === 'none') { o.status = 'nocog'; o.src = 'cog'; vHead = null; return; }
  const t = now(), dt = vLastT ? Math.min(1, (t - vLastT) / 1000) : 1; vLastT = t;
  const target = wrap360(N.cog + (S.settings.mountYaw || 0));
  if (vHead === null || o.src !== 'cog') vHead = target;
  else { let d = ((target - vHead + 540) % 360) - 180; vHead = wrap360(vHead + d * emaAlpha(dt, 0.35)); }
  const tiltLive = S.tilt.status === 'ok' && haveG && lastTiltT && t - lastTiltT < 1500;
  // camera axis = device -Z; elevation = angle between it and the horizontal plane (gDev = "up" in device frame)
  const elev = tiltLive ? Math.asin(clamp(-gDev[2], -1, 1)) * R2D : (S.settings.mountPitch || 0);
  const h = (vHead - (S.settings.headingOffset || 0)) * D2R, e = elev * D2R;
  o.fwd[0] = Math.sin(h) * Math.cos(e); o.fwd[1] = Math.cos(h) * Math.cos(e); o.fwd[2] = Math.sin(e);
  o.right[0] = Math.cos(h); o.right[1] = -Math.sin(h); o.right[2] = 0;
  cross(o.right, o.fwd, o.up); norm(o.up);
  o.headingSensor = wrap360(h * R2D); o.heading = vHead; o.camElev = elev;
  o.status = 'ok'; o.src = 'cog'; o.abs = false; o.lastT = t;
}

export async function detectBrowser() {
  try { S.env.brave = !!(navigator.brave && await navigator.brave.isBrave()); } catch { S.env.brave = false; }
}

// ---------- demo injection (used only by demo.js) ----------
export function injectOri(trueHeading, elevDeg) {
  absRate.tick();
  const h = (trueHeading - (S.settings.headingOffset || 0)) * D2R, e = elevDeg * D2R, o = S.ori;
  o.fwd[0] = Math.sin(h) * Math.cos(e); o.fwd[1] = Math.cos(h) * Math.cos(e); o.fwd[2] = Math.sin(e);
  o.right[0] = Math.cos(h); o.right[1] = -Math.sin(h); o.right[2] = 0;
  cross(o.right, o.fwd, o.up); norm(o.up);
  o.headingSensor = wrap360(h * R2D); o.heading = wrap360(trueHeading); o.camElev = elevDeg;
  o.status = 'ok'; o.abs = true; o.lastT = now();
}
export function injectTilt(pitch, roll) { const T = S.tilt; T.pitch = pitch; T.roll = roll; T.status = 'ok'; T.lastT = now(); }
export const injectMotion = ingestMotion;

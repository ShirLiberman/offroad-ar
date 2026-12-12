// Navigation derivation (speed/COG/validity) and trip accumulation with GNSS jump & stationary-noise filtering.
import { S } from './state.js';
import { haversine, bearing, now, isNum } from './util.js';

const KEY = 'oar.trip.v1';
const MOVE_SPEED = 0.8;      // m/s: below this the vehicle is treated as stopped
const COG_SPEED = 1.5;       // m/s: minimum speed for a trustworthy GNSS course
const MAX_ACC_DIST = 25;     // m: worst accuracy accepted for distance accumulation
const MAX_ACC_SHOW = 100;    // m: worst accuracy accepted for display at all
const MAX_SPEED = 70;        // m/s: physically implausible above this (jump filter)

export const trip = load();
let anchor = null, prev = null, rejects = 0, cogAnchor = null;

function blank() { return { start: Date.now(), dist: 0, moving: 0, maxSpeed: 0, track: [] }; }
function load() { try { const t = JSON.parse(localStorage.getItem(KEY)); if (t && isNum(t.dist)) return t; } catch {} return blank(); }
let lastSave = 0;
function save(force) { const t = now(); if (!force && t - lastSave < 10000) return; lastSave = t; try { localStorage.setItem(KEY, JSON.stringify(trip)); } catch {} }
export function resetTrip() { Object.assign(trip, blank()); anchor = null; save(true); }

export function onFix(f) {
  const N = S.nav;
  if (!isNum(f.lat) || !isNum(f.lon) || !isNum(f.acc) || f.acc > MAX_ACC_SHOW) { N.valid = false; return; }
  const dt = prev ? (f.t - prev.t) / 1000 : 0;
  // --- speed: GNSS doppler if present, otherwise derived from consecutive fixes
  let speed = f.speed, src = 'gnss';
  if (!isNum(speed)) {
    if (prev && dt > 0.5 && dt < 10) { speed = haversine(prev.lat, prev.lon, f.lat, f.lon) / dt; src = 'calc'; if (speed < f.acc / dt * 0.2) speed = 0; }
    else { speed = null; src = ''; }
  }
  // --- jump filter versus last accepted anchor
  let jump = false;
  if (anchor) {
    const d = haversine(anchor.lat, anchor.lon, f.lat, f.lon), adt = (f.t - anchor.t) / 1000;
    if (adt > 0 && d / adt > MAX_SPEED && d > 3 * f.acc) jump = true;
  }
  if (jump) { if (++rejects < 5) { N.jumpRejected = true; return; } anchor = null; }
  rejects = 0; N.jumpRejected = false;

  Object.assign(N, { lat: f.lat, lon: f.lon, acc: f.acc, alt: f.alt, altAcc: f.altAcc, speed, speedSrc: src, valid: true, stale: false, lastT: f.t });
  const moving = isNum(speed) && speed >= MOVE_SPEED;
  N.moving = moving;

  // --- COG
  if (isNum(f.heading) && isNum(speed) && speed >= COG_SPEED && f.acc <= 30) { N.cog = f.heading; N.cogState = 'ok'; N.cogT = f.t; cogAnchor = f; }
  else if (moving && cogAnchor && haversine(cogAnchor.lat, cogAnchor.lon, f.lat, f.lon) > Math.max(12, 1.5 * f.acc)) {
    N.cog = bearing(cogAnchor.lat, cogAnchor.lon, f.lat, f.lon); N.cogState = 'ok'; N.cogT = f.t; cogAnchor = f;
  } else {
    if (!cogAnchor) cogAnchor = f;
    if (N.cog !== null) N.cogState = 'held';
  }

  // --- trip accumulation
  if (moving && dt > 0 && dt < 10) trip.moving += dt;
  if (src === 'gnss' && isNum(speed) && f.acc <= MAX_ACC_DIST && speed < MAX_SPEED) trip.maxSpeed = Math.max(trip.maxSpeed, speed);
  if (f.acc <= MAX_ACC_DIST) {
    if (!anchor) anchor = f;
    else {
      const d = haversine(anchor.lat, anchor.lon, f.lat, f.lon);
      if (moving && d >= Math.max(3, 0.4 * f.acc)) {
        trip.dist += d; anchor = f;
        const tr = trip.track, last = tr[tr.length - 1];
        if (!last || haversine(last[1], last[0], f.lat, f.lon) > 8) { tr.push([+f.lon.toFixed(6), +f.lat.toFixed(6)]); if (tr.length > 6000) tr.splice(0, tr.length - 6000); }
      } else if (!moving) anchor.t = f.t; // stationary: keep anchor, refresh time so jump test stays fair
    }
  }
  prev = f;
  save(false);
}

/** 2 Hz: mark data stale when fixes stop arriving */
export function navTick() {
  const N = S.nav;
  N.fixAge = N.lastT ? (now() - N.lastT) / 1000 : Infinity;
  if (N.fixAge > 5) N.stale = true;
  if (N.fixAge > 30) N.valid = false;
  if (N.cogState === 'ok' && (now() - (N.cogT || 0)) > 4000) N.cogState = 'held';
}
export const tripElapsed = () => (Date.now() - trip.start) / 1000;
export const tripAvg = () => trip.moving > 5 ? trip.dist / trip.moving : null;
export function saveTripNow() { save(true); }

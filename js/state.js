// Shared live state. Each source writes its own slice; consumers check status/age.
import { loadSettings } from './settings.js';

export const S = {
  app: 'init',                     // init | ready | recording | stopping | playback | error
  settings: loadSettings(),
  demo: false,
  online: navigator.onLine,
  // GNSS
  geo: { status: 'init', err: '', hz: 0 },        // init|ok|denied|unavailable|error
  fix: null,                                      // latest raw fix {t,lat,lon,acc,alt,altAcc,speed,heading}
  nav: { lat: null, lon: null, acc: null, alt: null, altAcc: null, speed: null, speedSrc: '', cog: null, cogState: 'none', fixAge: Infinity, valid: false, stale: true },
  // orientation
  env: { brave: false },
  ori: { status: 'init', src: '', abs: false, hz: 0, fwd: [0, 1, 0], up: [0, 0, 1], right: [1, 0, 0], headingSensor: null, heading: null, camElev: null, age: Infinity },
  tilt: { status: 'init', pitch: null, roll: null, ok: false, reason: '' },
  motion: { status: 'init', hz: 0, lin: 0, rot: 0 },
  cam: { status: 'init', err: '', w: 0, h: 0, label: '' },
  map: { status: 'init', err: '', tileErrAt: 0 },
  poi: { status: 'idle', list: [], err: '', fetchedAt: 0, fromCache: false },
  rec: { active: false, id: null, t0: 0, bytes: 0, mime: '', startedAt: 0, warn: '' },
  ui: { card: null },
  perf: { fps: 0, level: 0 },
};

// App shell: cache-first (works offline after first load).
// OpenFreeMap tiles/TileJSON: network-first with a bounded cache of tiles already viewed (normal browse caching,
// no bulk pre-download). Overpass is not cached here - POIs are cached by the app in IndexedDB.
const VERSION = 'oar-v1.2.0';
const SHELL = [
  './', './index.html', './manifest.json', './css/app.css',
  './vendor/maplibre-gl/maplibre-gl.js', './vendor/maplibre-gl/maplibre-gl.css',
  './js/main.js', './js/state.js', './js/settings.js', './js/util.js', './js/sensors.js', './js/trip.js', './js/camera.js',
  './js/map.js', './js/poi.js', './js/ar.js', './js/hud.js', './js/recorder.js', './js/meta.js', './js/store.js',
  './js/ui.js', './js/screens.js', './js/player.js', './js/zip.js', './js/demo.js', './js/roads.js', './js/detect.js', './js/overpass.js',
  './vendor/mediapipe/vision_bundle.mjs',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
];
const TILE_CACHE = 'oar-tiles', TILE_MAX = 4000, MODEL_CACHE = 'oar-models';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILE_CACHE && k !== MODEL_CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
let trimming = false;
async function trimTiles() {
  if (trimming) return; trimming = true;
  try { const c = await caches.open(TILE_CACHE), keys = await c.keys(); for (let i = 0; i < keys.length - TILE_MAX; i++) await c.delete(keys[i]); } finally { trimming = false; }
}
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.origin === location.origin) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  if (url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/mediapipe-models/')) {
    // detection model: cache-first (immutable, versioned path) so detection works offline after first load
    e.respondWith(caches.open(MODEL_CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.hostname === 'tiles.openfreemap.org') {
    e.respondWith(fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(TILE_CACHE).then(c => c.put(req, copy)).then(() => Math.random() < 0.02 && trimTiles()); }
      return res;
    }).catch(() => caches.open(TILE_CACHE).then(c => c.match(req)).then(hit => hit || Response.error())));
  }
});

// MapLibre GL base map (OpenFreeMap vector tiles, OpenMapTiles schema), rendered off to the side and
// copied into a 2D cache canvas that the compositor draws (circular clip) into the recorded frame.
// Tiles are served with CORS, so the WebGL canvas is not tainted and can be composited legally.
import { S } from './state.js';
import { now } from './util.js';

export const ATTRIBUTION = '© OpenMapTiles · © OpenStreetMap contributors · OpenFreeMap';
const host = document.getElementById('mapHost');
let map = null, size = 0, pending = null, lastJump = 0;
export const mapCache = document.createElement('canvas');
const mctx = mapCache.getContext('2d');
/** view parameters of the image currently held in mapCache (overlays must use these) */
export const view = { lat: 0, lon: 0, zoom: 14, bearing: 0, ready: false, t: 0 };

const PAL = {
  day: { bg: '#ebe6d8', wood: '#c4d9ad', grass: '#dbe6c0', farm: '#e8e3c4', sand: '#efe0b4', rock: '#d9d4cc', res: '#e2d9cc', water: '#9cc6e4', bld: '#d6cdc0', major: '#f2a93b', minor: '#ffffff', casing: '#8f8577', track: '#8a5520', path: '#6b4a2a' },
  night: { bg: '#141a1f', wood: '#1b281d', grass: '#1d2620', farm: '#1f231d', sand: '#2a271d', rock: '#23262a', res: '#22252a', water: '#0e2a3d', bld: '#2a2d33', major: '#b37724', minor: '#8f9aa6', casing: '#05080a', track: '#c08443', path: '#9a7148' },
};
function buildStyle(theme, type) {
  const C = PAL[theme] || PAL.day, simple = type === 'simple';
  const tr = (id, classes, color, w, dash) => ({
    id, type: 'line', source: 'omt', 'source-layer': 'transportation',
    filter: ['in', ['get', 'class'], ['literal', classes]],
    layout: { 'line-cap': dash ? 'butt' : 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 9, w[0], 16, w[1]], ...(dash ? { 'line-dasharray': dash } : {}) },
  });
  const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': C.bg } }];
  if (!simple) layers.push(
    { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', paint: { 'fill-color': ['match', ['get', 'class'], 'wood', C.wood, 'grass', C.grass, 'farmland', C.farm, 'sand', C.sand, 'rock', C.rock, 'wetland', C.grass, C.bg] } },
    { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'industrial', 'commercial', 'retail']]], paint: { 'fill-color': C.res } },
    { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': C.bld } });
  layers.push(
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': C.water } },
    { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': C.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 16, 3] } },
    tr('path', ['path'], C.path, [0.6, 1.8], [1, 1.2]),
    tr('track', ['track'], C.track, [0.8, 3], [2.5, 1]),
    tr('casing', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'], C.casing, [1.6, 9]),
    tr('minor', ['tertiary', 'minor', 'service'], C.minor, [0.8, 6]),
    tr('major', ['motorway', 'trunk', 'primary', 'secondary'], C.major, [1.2, 7.5]),
  );
  return { version: 8, sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: ATTRIBUTION } }, layers };
}

export function initMap(diam) {
  size = Math.max(64, Math.round(diam));
  mapCache.width = mapCache.height = size;
  host.style.width = host.style.height = size + 'px';
  if (map) { map.resize(); return; }
  if (typeof maplibregl === 'undefined') { S.map.status = 'nomap'; S.map.err = 'ספריית המפה לא נטענה'; return; }
  try {
    map = new maplibregl.Map({
      container: host, style: buildStyle(S.settings.theme, S.settings.mapType), center: [34.8, 31.5], zoom: S.settings.mapZoom,
      interactive: false, attributionControl: false, pixelRatio: 1, fadeDuration: 0,
      preserveDrawingBuffer: true, antialias: false, maxTileCacheSize: 120, trackResize: false,
    });
  } catch (e) { S.map.status = 'nomap'; S.map.err = 'WebGL לא זמין למפה'; map = null; return; }
  S.map.status = 'loading';
  map.on('render', snapshot);
  map.on('load', () => { S.map.status = 'ok'; });
  map.on('error', () => { S.map.tileErrAt = now(); });
}
function snapshot() {
  if (!map) return;
  const c = map.getCenter();
  mctx.globalCompositeOperation = 'copy';
  mctx.drawImage(map.getCanvas(), 0, 0, size, size);
  mctx.globalCompositeOperation = 'source-over';
  view.lat = c.lat; view.lon = c.lng; view.zoom = map.getZoom(); view.bearing = map.getBearing(); view.ready = true; view.t = now();
}
/** called at 1-5 Hz by the main loop */
export function updateMap(lat, lon, bearing, zoom, force) {
  if (!map) { Object.assign(view, { lat, lon, bearing, zoom, ready: false }); return; }
  const t = now();
  if (!force && t - lastJump < (S.perf.level >= 1 ? 900 : 400)) return;
  lastJump = t;
  map.jumpTo({ center: [lon, lat], bearing, zoom });
}
export function setMapTheme() { if (map) map.setStyle(buildStyle(S.settings.theme, S.settings.mapType)); }
export function mapOnlineState() {
  if (S.map.status === 'nomap') return 'nomap';
  if (!navigator.onLine) return 'offline';
  if (now() - S.map.tileErrAt < 20000) return 'degraded';
  return S.map.status;
}

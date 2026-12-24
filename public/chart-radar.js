// Dedicated dual-canvas Weather Radar Echo layer (#chart-radar) for AkiEFB's MAP view.
// Primary: RainViewer 512 px WebP/PNG tiles proxied through /api/radar/* (z clamped 1..7).
// Automatic fallback: existing Open-Meteo GFS precipitation grid (/api/wx-grid) when
// RainViewer metadata or >50% of visible tiles fail/timeout (e.g. Mainland China peak jitter).
// Strictly zero overhead (no timers, no requests, purged bitmap cache) when toggled OFF.

import { TILE, mapRotation, project, unproject, wrapNear } from './map-projection.js';
import { weatherFrame } from './wx-model.js';

export const MIN_RADAR_ZOOM = 1;
export const MAX_RADAR_ZOOM = 7;
export const CLIENT_TILE_LRU_MAX = 32;
export const SETTLE_DEBOUNCE_MS = 280;
export const META_REFRESH_MS = 10 * 60_000;
export const GFS_FALLBACK_FAILURE_RATIO = 0.5;

const finite = Number.isFinite;

/** Choose clamped integer tile zoom for 512 px RainViewer tiles (~6-9 tiles per 1280x800 viewport). */
export function radarTileZoom(viewZoom, maxZoom = MAX_RADAR_ZOOM) {
  const z = finite(viewZoom) ? Math.floor(viewZoom) - 1 : MIN_RADAR_ZOOM;
  return Math.max(MIN_RADAR_ZOOM, Math.min(maxZoom, z));
}

/**
 * Compute visible EPSG:3857 Slippy XYZ radar tiles aligned 1:1 with map-projection.js.
 * Handles antimeridian wrapping by projecting unwrapped tile columns and wrapping tile X.
 */
export function visibleRadarTiles(view, width, height, { maxZoom = MAX_RADAR_ZOOM } = {}) {
  if (!view || !finite(view.lat) || !finite(view.lon) || !finite(view.zoom) || width <= 0 || height <= 0) {
    return { tz: MIN_RADAR_ZOOM, tiles: [] };
  }
  const tz = radarTileZoom(view.zoom, maxZoom);
  const n = 1 << tz;
  const center = project(view.lat, view.lon, view.zoom);
  const scaleDiff = 2 ** (view.zoom - tz);
  const sw = TILE * scaleDiff;
  const minWorldX = center.x - width / 2;
  const maxWorldX = center.x + width / 2;
  const minWorldY = center.y - height / 2;
  const maxWorldY = center.y + height / 2;

  const minTx = Math.floor(minWorldX / sw);
  const maxTx = Math.floor((maxWorldX - 1e-6) / sw);
  const minTy = Math.max(0, Math.floor(minWorldY / sw));
  const maxTy = Math.min(n - 1, Math.floor((maxWorldY - 1e-6) / sw));

  const tiles = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    const sy = ty * sw - center.y + height / 2;
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedX = ((tx % n) + n) % n;
      const sx = tx * sw - center.x + width / 2;
      tiles.push({ z: tz, x: tx, wrappedX, y: ty, sx, sy, sw });
    }
  }
  return { tz, tiles };
}

/** Bounded LRU cache with explicit eviction callback so decoded ImageBitmaps are closed on iPad/Safari. */
export function createTileLru(maxEntries = CLIENT_TILE_LRU_MAX, onEvict = null) {
  const map = new Map();
  return {
    get size() { return map.size; },
    has(key) { return map.has(key); },
    get(key) {
      const val = map.get(key);
      if (val === undefined) return undefined;
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key, val) {
      if (map.has(key)) {
        const prev = map.get(key);
        map.delete(key);
        if (prev !== val) onEvict?.(prev, key);
      }
      map.set(key, val);
      while (map.size > maxEntries) {
        const oldestKey = map.keys().next().value;
        const oldestVal = map.get(oldestKey);
        map.delete(oldestKey);
        onEvict?.(oldestVal, oldestKey);
      }
    },
    clear() {
      for (const [key, val] of map.entries()) onEvict?.(val, key);
      map.clear();
    },
  };
}

/** Returns true when a settled tile fetch batch failed >50% of visible tiles. */
export function shouldFallbackToGfs(failedCount, totalCount) {
  return totalCount > 0 && (failedCount / totalCount) > GFS_FALLBACK_FAILURE_RATIO;
}

// Bilinear GFS precipitation shading (matching wx-map.js color ramp) for automatic fallback mode.
function blend(a, b, t) {
  return finite(a) && finite(b) ? a + (b - a) * t : null;
}

function gfsGridValue(grid, lon, lat, frame) {
  const b = grid.bounds;
  lon = wrapNear(lon, (b.west + b.east) / 2);
  const x = ((lon - b.west) / Math.max(1e-6, b.east - b.west)) * (grid.cols - 1);
  const y = ((lat - b.south) / Math.max(1e-6, b.north - b.south)) * (grid.rows - 1);
  if (x < 0 || y < 0 || x > grid.cols - 1 || y > grid.rows - 1) return null;
  const i = Math.min(grid.cols - 2, Math.floor(x));
  const j = Math.min(grid.rows - 2, Math.floor(y));
  const get = (dx, dy) => grid.points[(j + dy) * grid.cols + i + dx]?.rain?.[frame];
  return blend(blend(get(0, 0), get(1, 0), x - i), blend(get(0, 1), get(1, 1), x - i), y - j);
}

const gfsRainColor = value => value >= 8 ? [243, 134, 71, 210]
  : value >= 3 ? [224, 196, 72, 195]
    : value >= 1 ? [64, 199, 165, 180]
      : value >= 0.1 ? [73, 145, 234, 150] : null;

function releaseTileEntry(entry) {
  if (!entry) return;
  try {
    if (entry.bitmap && typeof entry.bitmap.close === 'function') entry.bitmap.close();
  } catch { /* Already closed. */ }
  if (entry.img) {
    entry.img.onload = null;
    entry.img.onerror = null;
    entry.img.src = '';
  }
}

async function decodeTileBlob(blob) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { source: bitmap, bitmap, width: bitmap.width, height: bitmap.height };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = url;
    });
    return { source: img, img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createChartRadar({ box, canvas, panel, onStatus } = {}) {
  const ctx = canvas?.getContext('2d');
  const tileCache = createTileLru(CLIENT_TILE_LRU_MAX, releaseTileEntry);
  const gfsCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;

  let enabled = false;
  let mode = 'off'; // 'off' | 'rainviewer' | 'gfs'
  let view = null;
  let meta = null; // { timestamp, maxZoom, attribution }
  let gfsGrid = null;
  let gfsGridKey = '';
  let gfsCheckedAt = 0;

  let debounceTimer = null;
  let refreshTimer = null;
  let metaController = null;
  let metaPromise = null;
  let tileController = null;
  let activeBatchKey = '';
  let gfsController = null;
  let batchSeq = 0;

  function emitStatus() {
    if (!enabled) {
      onStatus?.({ enabled: false, mode: 'off', label: '' });
      return;
    }
    const label = mode === 'gfs' ? 'Precip (GFS)' : (meta?.attribution || 'Radar © RainViewer');
    onStatus?.({ enabled: true, mode, label });
  }

  function clearCanvas() {
    if (!ctx || !canvas) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function cancelPending() {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    metaController?.abort();
    metaController = null;
    metaPromise = null;
    tileController?.abort();
    tileController = null;
    activeBatchKey = '';
    gfsController?.abort();
    gfsController = null;
  }

  // Both sources are north-up rasters. Request the same geographic footprint we
  // composite, with a small margin between settled layer queries during a turn.
  function footprint(prefetch = false) {
    const pad = prefetch && view.bearing ? 1.18 : 1;
    return mapRotation(view.bearing).extent(box.clientWidth * pad, box.clientHeight * pad);
  }

  function viewBounds(currentView, width, height) {
    const center = project(currentView.lat, currentView.lon, currentView.zoom);
    const nw = unproject(center.x - width / 2, center.y - height / 2, currentView.zoom);
    const se = unproject(center.x + width / 2, center.y + height / 2, currentView.zoom);
    const span = Math.min(360, Math.max(0.5, se.lon - nw.lon));
    const west = span >= 360 ? -180 : ((nw.lon + 180) % 360 + 360) % 360 - 180;
    const south = Math.max(-85, Math.min(84, se.lat));
    const north = Math.min(85, Math.max(south + 0.5, nw.lat));
    return { south, north, west, east: west + span };
  }

  function renderGfsFallback(width, height, alpha) {
    if (!gfsGrid || !gfsCanvas || !view) return;
    const frame = weatherFrame(gfsGrid.times, Date.now() / 1000);
    if (frame < 0) return;

    const gw = 160;
    const gh = Math.max(1, Math.min(140, Math.round((gw * height) / Math.max(1, width))));
    if (gfsCanvas.width !== gw || gfsCanvas.height !== gh) {
      gfsCanvas.width = gw;
      gfsCanvas.height = gh;
    }
    const gctx = gfsCanvas.getContext('2d');
    const pixels = gctx.createImageData(gw, gh);
    const center = project(view.lat, view.lon, view.zoom);
    const geoAt = (px, py) => unproject(center.x - width / 2 + px, center.y - height / 2 + py, view.zoom);
    const lons = Array.from({ length: gw }, (_, i) => geoAt(((i + 0.5) / gw) * width, 0).lon);

    for (let y = 0; y < gh; y++) {
      const lat = geoAt(0, ((y + 0.5) / gh) * height).lat;
      for (let x = 0; x < gw; x++) {
        const fill = gfsRainColor(gfsGridValue(gfsGrid, lons[x], lat, frame));
        if (fill) pixels.data.set(fill, (y * gw + x) * 4);
      }
    }
    gctx.putImageData(pixels, 0, 0);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(gfsCanvas, 0, 0, width, height);
    ctx.restore();
  }

  function renderRainViewerTiles(width, height, alpha) {
    if (!meta?.timestamp || !view) return;
    const maxZoom = meta.maxZoom ?? MAX_RADAR_ZOOM;
    const { tiles } = visibleRadarTiles(view, width, height, { maxZoom });
    if (!tiles.length) return;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    for (const tile of tiles) {
      const key = `${meta.timestamp}/${tile.z}/${tile.wrappedX}/${tile.y}`;
      const hit = tileCache.get(key);
      if (hit?.source) {
        ctx.drawImage(hit.source, tile.sx, tile.sy, tile.sw, tile.sw);
        continue;
      }
      // Smooth pan/pinch fallback: stretch cached parent tile (tz - 1) quadrant so pan/zoom never flashes.
      if (tile.z > MIN_RADAR_ZOOM) {
        const px = Math.floor(tile.wrappedX / 2);
        const py = Math.floor(tile.y / 2);
        const parentKey = `${meta.timestamp}/${tile.z - 1}/${px}/${py}`;
        const parent = tileCache.get(parentKey);
        if (parent?.source && parent.width && parent.height) {
          const halfW = parent.width / 2;
          const halfH = parent.height / 2;
          const srcX = (tile.wrappedX % 2) * halfW;
          const srcY = (tile.y % 2) * halfH;
          ctx.drawImage(parent.source, srcX, srcY, halfW, halfH, tile.sx, tile.sy, tile.sw, tile.sw);
        }
      }
    }
    ctx.restore();
  }

  function render() {
    if (!ctx || !canvas || !box) return;
    if (!enabled || !view) {
      clearCanvas();
      return;
    }
    const width = box.clientWidth;
    const height = box.clientHeight;
    if (!width || !height) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(width * pixelRatio);
    const h = Math.round(height * pixelRatio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const area = footprint();
    ctx.save();
    if (view.bearing) {
      ctx.translate(width / 2, height / 2);
      ctx.rotate(-view.bearing * Math.PI / 180);
      ctx.translate(-area.width / 2, -area.height / 2);
    }
    const night = panel?.dataset?.theme === 'night';
    const alpha = night ? 0.50 : 0.58;
    if (mode === 'gfs') {
      renderGfsFallback(area.width, area.height, alpha);
    } else if (mode === 'rainviewer') {
      renderRainViewerTiles(area.width, area.height, alpha);
    }
    ctx.restore();
  }

  async function loadGfsFallback(force = false) {
    if (!enabled || !view || !box || panel?.hidden) return;
    const { width, height } = footprint(true);
    if (!width || !height) return;
    const b = viewBounds(view, width, height);
    const key = [b.south, b.north, b.west, b.east].map(n => n.toFixed(1)).join(':');
    if (!force && key === gfsGridKey && gfsGrid && Date.now() - gfsCheckedAt < 120_000) {
      render();
      return;
    }
    gfsController?.abort();
    const ctrl = gfsController = new AbortController();
    try {
      const qs = new URLSearchParams({
        south: b.south.toFixed(2),
        north: b.north.toFixed(2),
        west: b.west.toFixed(2),
        east: b.east.toFixed(2),
      });
      const res = await fetch('/api/wx-grid?' + qs, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error('GFS fallback HTTP ' + res.status);
      const data = await res.json();
      if (ctrl !== gfsController || !enabled) return;
      gfsGrid = data;
      gfsGridKey = key;
      gfsCheckedAt = Date.now();
      render();
    } catch (error) {
      if (error?.name === 'AbortError') return;
      // Keep last cached GFS grid if available.
      if (gfsGrid && enabled) render();
    } finally {
      if (ctrl === gfsController) gfsController = null;
    }
  }

  function switchToGfsFallback() {
    if (!enabled) return;
    mode = 'gfs';
    emitStatus();
    void loadGfsFallback(false);
  }

  async function fetchVisibleTiles() {
    if (!enabled || !view || !box || panel?.hidden) return;
    if (mode === 'gfs') {
      await loadGfsFallback(false);
      return;
    }
    if (!meta?.timestamp) {
      await loadMeta();
      if (!enabled || mode !== 'rainviewer' || !meta?.timestamp) return;
    }
    const { width, height } = footprint(true);
    if (!width || !height) return;

    const maxZoom = meta.maxZoom ?? MAX_RADAR_ZOOM;
    const { tiles } = visibleRadarTiles(view, width, height, { maxZoom });
    if (!tiles.length) return;

    // Deduplicate wrapped tiles within the viewport.
    const unique = new Map();
    for (const tile of tiles) {
      const key = `${meta.timestamp}/${tile.z}/${tile.wrappedX}/${tile.y}`;
      if (!unique.has(key)) unique.set(key, tile);
    }

    const missing = [...unique.entries()].filter(([key]) => !tileCache.has(key));
    if (!missing.length) {
      render();
      return;
    }

    const batchKey = missing.map(([key]) => key).join(',');
    if (tileController && batchKey === activeBatchKey) return;

    tileController?.abort();
    const ctrl = tileController = new AbortController();
    activeBatchKey = batchKey;
    const seq = ++batchSeq;
    const totalVisible = unique.size;
    let failedCount = 0;

    await Promise.all(missing.map(async ([key, tile]) => {
      try {
        const res = await fetch(`/api/radar/tile/${meta.timestamp}/${tile.z}/${tile.wrappedX}/${tile.y}`, {
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error('Radar tile HTTP ' + res.status);
        const blob = await res.blob();
        if (ctrl.signal.aborted || !enabled) return;
        const decoded = await decodeTileBlob(blob);
        if (ctrl.signal.aborted || !enabled) {
          releaseTileEntry(decoded);
          return;
        }
        tileCache.set(key, decoded);
        if (seq === batchSeq && mode === 'rainviewer') render();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        failedCount++;
      }
    }));

    if (ctrl !== tileController || seq !== batchSeq || !enabled) return;
    tileController = null;
    activeBatchKey = '';
    if (shouldFallbackToGfs(failedCount, totalVisible)) {
      switchToGfsFallback();
    } else {
      render();
    }
  }

  async function loadMeta() {
    if (!enabled) return;
    if (metaPromise) return metaPromise;
    metaController?.abort();
    const ctrl = metaController = new AbortController();
    metaPromise = (async () => {
      try {
        const res = await fetch('/api/radar/meta', { signal: ctrl.signal, cache: 'no-store' });
        if (!res.ok) throw new Error('Radar meta HTTP ' + res.status);
        const data = await res.json();
        if (ctrl !== metaController || !enabled) return;
        if (!data?.available || !Number.isFinite(data.timestamp)) {
          throw new Error('Radar metadata unavailable');
        }
        const changed = meta?.timestamp && meta.timestamp !== data.timestamp;
        meta = data;
        if (changed) tileCache.clear();
        mode = 'rainviewer';
        emitStatus();
        void fetchVisibleTiles();
      } catch (error) {
        if (error?.name === 'AbortError' || !enabled) return;
        switchToGfsFallback();
      } finally {
        if (ctrl === metaController) {
          metaController = null;
          metaPromise = null;
        }
      }
    })();
    return metaPromise;
  }

  function scheduleFetch() {
    if (!enabled || panel?.hidden) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void fetchVisibleTiles();
    }, SETTLE_DEBOUNCE_MS);
  }

  function setEnabled(next) {
    const target = Boolean(next);
    if (target === enabled) return;
    enabled = target;
    cancelPending();
    clearInterval(refreshTimer);
    refreshTimer = null;

    if (!enabled) {
      mode = 'off';
      meta = null;
      gfsGrid = null;
      gfsGridKey = '';
      tileCache.clear();
      clearCanvas();
      emitStatus();
      return;
    }

    mode = 'rainviewer';
    emitStatus();
    if (!panel?.hidden) void loadMeta();
    refreshTimer = setInterval(() => {
      if (enabled && !panel?.hidden) void loadMeta();
    }, META_REFRESH_MS);
  }

  function syncView(nextView, { settled = false } = {}) {
    view = nextView ? { ...nextView } : null;
    if (!enabled || !view) return;
    // Active pan/zoom: synchronously composite cached tiles / parent fallback with zero network requests.
    render();
    if (settled && !panel?.hidden) {
      scheduleFetch();
    }
  }

  function onVisibilityChange(visible) {
    if (!enabled) return;
    if (!visible) {
      cancelPending();
      return;
    }
    if (!meta?.timestamp && mode !== 'gfs') {
      void loadMeta();
    } else {
      render();
      scheduleFetch();
    }
  }

  return {
    setEnabled,
    syncView,
    redraw: render,
    onVisibilityChange,
    getState: () => ({ enabled, mode, cachedTiles: tileCache.size, timestamp: meta?.timestamp ?? null }),
  };
}

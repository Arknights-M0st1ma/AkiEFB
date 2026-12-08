import https from 'node:https';

export const RAINVIEWER_META_URL = 'https://api.rainviewer.com/public/weather-maps.json';
export const MIN_RADAR_ZOOM = 1;
export const MAX_RADAR_ZOOM = 7;
export const RADAR_TILE_SIZE = 512;
export const MAX_TILE_BYTES = 512 * 1024;
export const META_TTL_MS = 10 * 60_000;
export const STALE_META_MAX_AGE_MS = 60 * 60_000;
export const TILE_TTL_MS = 10 * 60_000;
export const MAX_CACHED_TILES = 128;
export const MAX_CONCURRENT_FETCHES = 6;
export const REQUEST_TIMEOUT_MS = 5_000;

const ALLOWED_HOST = /^https:\/\/(?:[a-z0-9-]+\.)?rainviewer\.com$/iu;
const ALLOWED_FRAME_PATH = /^\/v2\/radar\/[a-zA-Z0-9_-]{4,64}$/u;
const INT_STR = /^\d+$/u;

// Keep-alive HTTPS agent for RainViewer metadata and binary PNG/WebP radar tiles.
const agent = new https.Agent({ keepAlive: true, maxSockets: MAX_CONCURRENT_FETCHES + 2 });

/**
 * Fetch binary or JSON payloads with strict byte-size and timeout guards.
 * Never buffers more than `maxBytes` so a misbehaving upstream cannot exhaust memory.
 */
export function radarFetch(url, { signal, maxBytes = MAX_TILE_BYTES, accept = '*/*' } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      agent,
      signal,
      headers: {
        Accept: accept,
        'User-Agent': 'AkiEFB-RadarProxy/1.0',
      },
    }, response => {
      const status = response.statusCode ?? 0;
      const contentType = String(response.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim();
      const chunks = [];
      let total = 0;
      response.on('data', chunk => {
        total += chunk.length;
        if (total > maxBytes) {
          request.destroy(new Error(`Radar payload exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({
          ok: status >= 200 && status < 300,
          status,
          contentType,
          body,
          json: async () => JSON.parse(body.toString('utf8')),
        });
      });
    });
    request.on('error', reject);
  });
}

/**
 * Strictly validate integer radar tile coordinates and zoom clamp (1 <= z <= 7).
 * Prevents SSRF, path traversal, and out-of-range tile requests.
 */
export function validateRadarTileParams({ ts, z, x, y }) {
  const tsStr = String(ts ?? '').trim();
  const zStr = String(z ?? '').trim();
  const xStr = String(x ?? '').trim();
  const yStr = String(y ?? '').trim();
  if (!INT_STR.test(tsStr) || tsStr.length < 9 || tsStr.length > 12) return null;
  if (!INT_STR.test(zStr) || !INT_STR.test(xStr) || !INT_STR.test(yStr)) return null;
  const timestamp = Number(tsStr);
  const zoom = Number(zStr);
  const tileX = Number(xStr);
  const tileY = Number(yStr);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
  if (!Number.isSafeInteger(zoom) || zoom < MIN_RADAR_ZOOM || zoom > MAX_RADAR_ZOOM) return null;
  const maxIndex = (1 << zoom) - 1;
  if (!Number.isSafeInteger(tileX) || tileX < 0 || tileX > maxIndex) return null;
  if (!Number.isSafeInteger(tileY) || tileY < 0 || tileY > maxIndex) return null;
  return { ts: timestamp, z: zoom, x: tileX, y: tileY };
}

function createSemaphore(limit) {
  let active = 0;
  const waiters = [];
  return async function run(fn) {
    if (active >= limit) {
      await new Promise(resolve => waiters.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiters.shift();
      if (next) next();
    }
  };
}

/**
 * Parse and sanitize RainViewer `/public/weather-maps.json` into latest frame metadata
 * plus an allowlist map of valid `timestamp -> path` pairs (past frames only per Jan 2026 policy).
 */
export function parseRainViewerMeta(raw) {
  const host = String(raw?.host ?? '').trim().replace(/\/+$/u, '');
  if (!ALLOWED_HOST.test(host)) throw new Error('Untrusted RainViewer host');
  const past = Array.isArray(raw?.radar?.past) ? raw.radar.past : [];
  const frames = new Map();
  let latest = null;
  for (const item of past) {
    const time = Number(item?.time);
    const path = String(item?.path ?? '').trim();
    if (!Number.isSafeInteger(time) || time <= 0 || !ALLOWED_FRAME_PATH.test(path)) continue;
    frames.set(time, path);
    if (!latest || time > latest.timestamp) latest = { timestamp: time, path };
  }
  if (!latest) throw new Error('No radar frames in RainViewer metadata');
  return { host, frames, latest };
}

export function createRadarData({
  fetcher = radarFetch,
  now = Date.now,
  timeoutMs = REQUEST_TIMEOUT_MS,
  metaTtlMs = META_TTL_MS,
  tileTtlMs = TILE_TTL_MS,
  maxCacheTiles = MAX_CACHED_TILES,
  maxConcurrent = MAX_CONCURRENT_FETCHES,
  maxTileBytes = MAX_TILE_BYTES,
} = {}) {
  const withLimit = createSemaphore(Math.max(1, maxConcurrent));
  const tileCache = new Map(); // key -> { body: Buffer, contentType, expiresAt, fetchedAt }
  const inflightTiles = new Map();
  let metaState = null; // { host, frames, latest, fetchedAt, expiresAt }
  let inflightMeta = null;

  function cacheGet(key) {
    const entry = tileCache.get(key);
    if (!entry) return null;
    // Promote in LRU order.
    tileCache.delete(key);
    tileCache.set(key, entry);
    return entry;
  }

  function cacheSet(key, entry) {
    if (tileCache.has(key)) tileCache.delete(key);
    tileCache.set(key, entry);
    while (tileCache.size > maxCacheTiles) {
      const oldest = tileCache.keys().next().value;
      tileCache.delete(oldest);
    }
  }

  async function loadMeta(force = false) {
    const t = now();
    if (!force && metaState && t < metaState.expiresAt) {
      return { ...metaState, stale: false };
    }
    if (inflightMeta) return inflightMeta;
    inflightMeta = (async () => {
      try {
        const res = await withLimit(() => fetcher(RAINVIEWER_META_URL, {
          signal: AbortSignal.timeout(timeoutMs),
          maxBytes: 256 * 1024,
          accept: 'application/json',
        }));
        if (!res.ok) throw new Error(`RainViewer metadata HTTP ${res.status}`);
        const parsed = parseRainViewerMeta(await res.json());
        const stamp = now();
        metaState = {
          ...parsed,
          fetchedAt: stamp,
          expiresAt: stamp + metaTtlMs,
        };
        return { ...metaState, stale: false };
      } catch (error) {
        const stamp = now();
        if (metaState && stamp - metaState.fetchedAt <= STALE_META_MAX_AGE_MS) {
          return { ...metaState, stale: true };
        }
        throw error;
      }
    })().finally(() => { inflightMeta = null; });
    return inflightMeta;
  }

  async function meta({ force = false } = {}) {
    const state = await loadMeta(force);
    return {
      available: true,
      provider: 'rainviewer',
      timestamp: state.latest.timestamp,
      updatedAt: new Date(state.fetchedAt).toISOString(),
      maxZoom: MAX_RADAR_ZOOM,
      tileSize: RADAR_TILE_SIZE,
      attribution: 'Radar © RainViewer',
      stale: Boolean(state.stale),
    };
  }

  async function tile(rawParams) {
    const params = validateRadarTileParams(rawParams);
    if (!params) {
      const err = new Error('Invalid radar tile parameters');
      err.status = 400;
      throw err;
    }

    // Ensure metadata is loaded so `ts` is strictly verified against RainViewer's allowlisted frames.
    let state = metaState;
    if (!state || !state.frames.has(params.ts)) {
      try { state = await loadMeta(false); } catch { /* Checked below against cached/missing state. */ }
    }
    const framePath = state?.frames?.get(params.ts);
    if (!state || !framePath) {
      const err = new Error('Unknown or expired radar timestamp');
      err.status = 400;
      throw err;
    }

    const key = `${params.ts}/${params.z}/${params.x}/${params.y}`;
    const cached = cacheGet(key);
    const t = now();
    if (cached && t < cached.expiresAt) {
      return { body: cached.body, contentType: cached.contentType, cached: true, stale: false };
    }

    if (inflightTiles.has(key)) return inflightTiles.get(key);

    // RainViewer Jan 2026 free tier: 512px tiles, Universal Blue (scheme 2), smooth=1, snow=1, z <= 7.
    const upstreamUrl = `${state.host}${framePath}/${RADAR_TILE_SIZE}/${params.z}/${params.x}/${params.y}/2/1_1.png`;
    const job = (async () => {
      try {
        const res = await withLimit(() => fetcher(upstreamUrl, {
          signal: AbortSignal.timeout(timeoutMs),
          maxBytes: maxTileBytes,
          accept: 'image/webp,image/png,*/*;q=0.8',
        }));
        if (!res.ok) throw new Error(`RainViewer tile HTTP ${res.status}`);
        const body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body ?? []);
        if (body.length > maxTileBytes) throw new Error('Radar tile exceeds size limit');
        const contentType = /^image\/(png|webp|jpeg)$/iu.test(res.contentType ?? '')
          ? res.contentType
          : 'image/png';
        const stamp = now();
        cacheSet(key, { body, contentType, fetchedAt: stamp, expiresAt: stamp + tileTtlMs });
        return { body, contentType, cached: false, stale: false };
      } catch (error) {
        if (cached) {
          return { body: cached.body, contentType: cached.contentType, cached: true, stale: true };
        }
        const err = new Error(error?.message || 'Radar tile unavailable');
        err.status = 503;
        throw err;
      }
    })().finally(() => { inflightTiles.delete(key); });

    inflightTiles.set(key, job);
    return job;
  }

  return {
    meta,
    tile,
    stats: () => ({ cachedTiles: tileCache.size, hasMeta: Boolean(metaState) }),
  };
}

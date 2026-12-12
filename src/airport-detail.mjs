import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { project, TILE } from '../public/map-projection.js';
import { metersPerPixel } from '../public/ground-model.js';
import { distanceNm } from './efficiency.mjs';
import { airportLayoutFromTiles } from './airport-vector.mjs';

const planet = 'https://tiles.openfreemap.org/planet';
const tileTemplate = /^https:\/\/tiles\.openfreemap\.org\/planet\/\d{8}_\d{6}_pt\/\{z\}\/\{x\}\/\{y\}\.pbf$/;
const validPoint = p => Number.isFinite(p?.lat) && Math.abs(p.lat) <= 85.0511
  && Number.isFinite(p?.lon) && Math.abs(p.lon) <= 180;

function coverage({ airport: { lat, lon }, runways }) {
  let radiusM = 0;
  for (const runway of runways ?? []) for (const end of runway?.ends ?? []) {
    if (validPoint(end)) radiusM = Math.max(radiusM, distanceNm(lat, lon, end.lat, end.lon) * 1852 + 650);
  }
  radiusM = Math.min(6000, Math.max(1200, radiusM || 2000));
  const z = 13, world = 2 ** z, center = project(lat, lon, z);
  const cx = center.x / TILE, cy = center.y / TILE, r = radiusM / (metersPerPixel(lat, z) * TILE);
  const tiles = [];
  for (let y = Math.max(0, Math.floor(cy - r)); y <= cy + r && y < world; y++) {
    for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      // Distance from the airport to the closest point in this tile, before dateline wrapping.
      if (Math.hypot(Math.max(0, x - cx, cx - x - 1), Math.max(0, y - cy, cy - y - 1)) > r) continue;
      tiles.push({ z, x: (x + world) % world, y });
      if (tiles.length > 30) return null;
    }
  }
  return { tiles, origin: { lat, lon, radiusM } };
}

// Only the decoded OpenFreeMap geometry is persisted. The local AIRAC, stands
// and runway records are used by the caller and never enter the cache.
async function store(directory, file, entry, cacheSize) {
  await mkdir(directory, { recursive: true });
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(entry), { flag: 'wx' });
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  const names = (await readdir(directory)).filter(name => /^ofm-[A-Z0-9]{4}\.json$/.test(name));
  if (names.length <= cacheSize) return;
  const others = names.map(name => join(directory, name)).filter(name => name !== file);
  const dated = await Promise.all(others.map(async path => ({ path, at: (await stat(path)).mtimeMs })));
  dated.sort((a, b) => a.at - b.at);
  for (const old of dated.slice(0, names.length - cacheSize)) await unlink(old.path);
}

export function createAirportDetail({
  directory, appVersion, fetchImpl = fetch, now = Date.now, decode = airportLayoutFromTiles,
  timeoutMs = 20000, ttlMs = 30 * 86400_000, cacheSize = 64, retryMs = 60000,
} = {}) {
  const pending = new Map(), retryAt = new Map();
  let template, expires = 0, queue = Promise.resolve();

  async function download({ tiles, origin }, signal) {
    async function read(url, budget, retry = true) {
      signal.throwIfAborted();
      let response;
      try {
        response = await fetchImpl(url, {
          signal, redirect: 'error', headers: { 'User-Agent': `AkiEFB${appVersion ? '/' + appVersion : ''} (airport map)` },
        });
      } catch (error) {
        if (retry && error instanceof TypeError && !signal.aborted) return read(url, budget, false);
        throw error;
      }
      if (response.status !== 200) {
        await response.body?.cancel?.();
        // A single transient CDN error shouldn't discard the other tiles. Respect backoff.
        if (retry && [502, 503, 504].includes(response.status) && !response.headers?.has('retry-after')) {
          return read(url, budget, false);
        }
        throw new Error('Airport map unavailable');
      }
      const chunks = [];
      // Fetch has already decompressed the stream, so Content-Length isn't a safe limit.
      for await (const chunk of response.body) {
        budget.left -= chunk.length;
        if (budget.left < 0) throw new Error('Airport map too large');
        if (chunk.length) chunks.push(chunk);
      }
      signal.throwIfAborted();
      if (!chunks.length) throw new Error('Empty airport map');
      return Buffer.concat(chunks);
    }
    if (!template || now() >= expires) {
      const meta = JSON.parse(await read(planet, { left: 128 * 1024 }));
      const url = meta.tiles?.find(t => typeof t === 'string' && tileTemplate.test(t));
      if (!url) return null;
      template = url;
      expires = now() + 3600_000;
    }
    const remaining = tiles.values(), budget = { left: 16 * 1024 * 1024 };
    async function worker() {
      for (const tile of remaining) {
        const url = template.replace('{z}', tile.z).replace('{x}', tile.x).replace('{y}', tile.y);
        tile.bytes = await read(url, budget);
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    signal.throwIfAborted();
    return decode(tiles, origin, signal);
  }

  async function load(base) {
    const { icao } = base;
    const file = directory && join(directory, 'ofm-' + icao + '.json');
    let stale = null;
    if (file) {
      try {
        const { at, layout } = JSON.parse(await readFile(file, 'utf8'));
        if (layout?.taxiwayguidanceline?.length || layout?.apronelement?.length) {
          if (now() - at < ttlMs) return layout;
          stale = layout;
        }
      } catch { /* Missing or damaged cache. */ }
    }
    if (now() < retryAt.get(icao)) return stale;
    const area = coverage(base);
    if (!area) return stale;
    // One airport at a time, three tiles in flight. The deadline includes time spent queued.
    const controller = new AbortController();
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const request = queue.then(() => download(area, controller.signal));
    const result = Promise.race([request, deadline]).catch(() => null).finally(() => {
      clearTimeout(timer);
      controller.abort();
    });
    // Finish any eviction before a second airport can write its cache entry.
    const saved = result.then(layout => {
      if (layout && file) return store(directory, file, { at: now(), layout }, cacheSize);
    }).catch(() => {});
    queue = saved;
    const layout = await result;
    if (!layout) {
      expires = 0;
      retryAt.set(icao, now() + retryMs);
      if (retryAt.size > 128) retryAt.delete(retryAt.keys().next().value);
      return stale;
    }
    retryAt.delete(icao);
    await saved;
    return layout;
  }

  return async function detail(base) {
    const icao = base?.icao;
    if (typeof icao !== 'string' || !/^[A-Z0-9]{4}$/.test(icao) || !validPoint(base.airport)) return null;
    if (!pending.has(icao)) pending.set(icao, load(base).catch(() => null).finally(() => pending.delete(icao)));
    return pending.get(icao);
  };
}

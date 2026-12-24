import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RADAR_ZOOM,
  MIN_RADAR_ZOOM,
  createRadarData,
  parseRainViewerMeta,
  validateRadarTileParams,
} from '../src/radar-data.mjs';
import {
  createChartRadar,
  createTileLru,
  radarTileZoom,
  shouldFallbackToGfs,
  visibleRadarTiles,
} from '../public/chart-radar.js';

const SAMPLE_META = {
  host: 'https://tilecache.rainviewer.com',
  radar: {
    past: [
      { time: 1796700000, path: '/v2/radar/1796700000' },
      { time: 1796700600, path: '/v2/radar/1796700600' },
    ],
  },
};

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

for (const mode of ['rainviewer', 'gfs']) {
  test(`ENROUTE ${mode} radar covers the rotated viewport and turns around the chart center`, async t => {
    const calls = [], tiles = [];
    let bounds;
    const ctx = {
      setTransform() {}, clearRect() { calls.length = 0; }, save() {}, restore() {},
      translate(x, y) { calls.push(['translate', Math.round(x), Math.round(y)]); },
      rotate(angle) { calls.push(['rotate', angle]); },
      drawImage(source, ...args) { calls.push(['draw', ...args.map(Math.round)]); },
      createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData() {},
    };
    globalThis.window = { devicePixelRatio: 2 };
    globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
    globalThis.createImageBitmap = async () => ({ width: 512, height: 512 });
    t.after(() => {
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.createImageBitmap;
    });
    t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/api/radar/meta') return Response.json({ available: mode === 'rainviewer', timestamp: 1796700600 });
      if (url.startsWith('/api/radar/tile/')) {
        tiles.push(url.split('/').slice(-2).map(Number));
        return new Response(FAKE_PNG);
      }
      bounds = Object.fromEntries([...new URL(url, 'http://localhost').searchParams].map(([k, v]) => [k, Number(v)]));
      return Response.json({ bounds, times: [0], cols: 2, rows: 2, points: Array(4).fill({ rain: [1] }) });
    });

    const box = { clientWidth: 1024, clientHeight: 512 };
    const radar = createChartRadar({ box, canvas: { getContext: () => ctx } });
    t.after(() => radar.setEnabled(false));
    const view = { lat: 0, lon: 0, zoom: 6 };
    radar.syncView({ ...view, bearing: 90 });
    radar.setEnabled(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(radar.getState().mode, mode);
    assert.deepEqual(calls.slice(0, 3), [['translate', 512, 256], ['rotate', -Math.PI / 2], ['translate', -256, -512]]);
    if (mode === 'rainviewer') {
      assert.equal(new Set(tiles.map(([x]) => x)).size, 2);
      assert.equal(new Set(tiles.map(([, y]) => y)).size, 4);
      assert.ok(calls.some(([type]) => type === 'draw'));
    } else {
      assert.ok(bounds.north - bounds.south > 1.9 * (bounds.east - bounds.west));
      assert.deepEqual(calls.at(-1), ['draw', 0, 0, 512, 1024]);
    }
    radar.syncView(view);
    assert.equal(calls[0][0], 'draw');
    assert.ok(!calls.some(([type]) => type === 'rotate'));
  });
}

test('validateRadarTileParams enforces integer bounds, zoom clamp 1..7, and blocks SSRF/traversal', () => {
  assert.deepEqual(validateRadarTileParams({ ts: '1796700600', z: '7', x: '127', y: '0' }), {
    ts: 1796700600, z: 7, x: 127, y: 0,
  });
  assert.deepEqual(validateRadarTileParams({ ts: 1796700600, z: 1, x: 1, y: 1 }), {
    ts: 1796700600, z: 1, x: 1, y: 1,
  });

  // Out-of-range zoom (z=0 or z=8) must be rejected.
  assert.equal(validateRadarTileParams({ ts: '1796700600', z: '0', x: '0', y: '0' }), null);
  assert.equal(validateRadarTileParams({ ts: '1796700600', z: '8', x: '0', y: '0' }), null);

  // Out-of-range x/y for zoom level (max index at z=2 is 3).
  assert.equal(validateRadarTileParams({ ts: '1796700600', z: '2', x: '4', y: '1' }), null);
  assert.equal(validateRadarTileParams({ ts: '1796700600', z: '2', x: '-1', y: '1' }), null);

  // Traversal, non-numeric, and SSRF attempts must be rejected.
  assert.equal(validateRadarTileParams({ ts: '../etc', z: '4', x: '1', y: '1' }), null);
  assert.equal(validateRadarTileParams({ ts: '1796700600', z: '4', x: '1.5', y: '1' }), null);
  assert.equal(validateRadarTileParams({ ts: '123', z: '4', x: '1', y: '1' }), null);
});

test('parseRainViewerMeta rejects untrusted hosts and malformed paths', () => {
  const parsed = parseRainViewerMeta(SAMPLE_META);
  assert.equal(parsed.host, 'https://tilecache.rainviewer.com');
  assert.equal(parsed.latest.timestamp, 1796700600);
  assert.equal(parsed.frames.size, 2);

  assert.throws(() => parseRainViewerMeta({
    host: 'https://evil.example.com',
    radar: { past: [{ time: 1796700600, path: '/v2/radar/1796700600' }] },
  }), /Untrusted RainViewer host/u);

  assert.throws(() => parseRainViewerMeta({
    host: 'https://tilecache.rainviewer.com',
    radar: { past: [{ time: 1796700600, path: '/../../secret' }] },
  }), /No radar frames/u);
});

test('createRadarData caches meta & tiles (LRU), deduplicates inflight requests, limits concurrency, and serves stale on timeout', async () => {
  let clock = 1_000_000;
  let metaCalls = 0;
  let tileCalls = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  let failUpstream = false;

  const fetcher = async url => {
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      await new Promise(r => setTimeout(r, 15));
      if (failUpstream) throw new Error('Simulated timeout');
      if (url.includes('weather-maps.json')) {
        metaCalls++;
        return { ok: true, status: 200, contentType: 'application/json', body: Buffer.from(JSON.stringify(SAMPLE_META)), json: async () => SAMPLE_META };
      }
      tileCalls++;
      return { ok: true, status: 200, contentType: 'image/png', body: Buffer.concat([FAKE_PNG, Buffer.from(url)]) };
    } finally {
      inFlight--;
    }
  };

  const radar = createRadarData({
    fetcher,
    now: () => clock,
    metaTtlMs: 600_000,
    tileTtlMs: 600_000,
    maxCacheTiles: 3,
    maxConcurrent: 2,
  });

  // 1. Metadata caching.
  const m1 = await radar.meta();
  const m2 = await radar.meta();
  assert.equal(m1.timestamp, 1796700600);
  assert.equal(m1.maxZoom, MAX_RADAR_ZOOM);
  assert.equal(m1.attribution, 'Radar © RainViewer');
  assert.equal(m2.timestamp, 1796700600);
  assert.equal(metaCalls, 1, 'meta should be served from 10-min cache');

  // 2. Reject unknown timestamp not present in cached RainViewer metadata (SSRF guard).
  await assert.rejects(() => radar.tile({ ts: '1796799999', z: '4', x: '2', y: '3' }), err => err.status === 400);

  // 3. Single-flight dedup + concurrency semaphore (maxConcurrent = 2 across 5 parallel requests).
  const results = await Promise.all([
    radar.tile({ ts: '1796700600', z: '4', x: '1', y: '1' }),
    radar.tile({ ts: '1796700600', z: '4', x: '1', y: '1' }), // duplicate inflight
    radar.tile({ ts: '1796700600', z: '4', x: '2', y: '1' }),
    radar.tile({ ts: '1796700600', z: '4', x: '3', y: '1' }),
    radar.tile({ ts: '1796700600', z: '4', x: '4', y: '1' }),
  ]);
  assert.equal(results.length, 5);
  assert.equal(tileCalls, 4, 'duplicate concurrent tile fetch deduplicated');
  assert.ok(peakInFlight <= 2, `peak concurrency ${peakInFlight} must respect semaphore limit 2`);
  assert.equal(radar.stats().cachedTiles, 3, 'LRU cache evicts beyond maxCacheTiles');

  // 4. Stale fallback after TTL expiry when upstream times out (e.g. Mainland China peak jitter).
  clock += 700_000;
  failUpstream = true;
  const staleMeta = await radar.meta();
  assert.equal(staleMeta.stale, true);
  assert.equal(staleMeta.timestamp, 1796700600);

  const staleTile = await radar.tile({ ts: '1796700600', z: '4', x: '4', y: '1' });
  assert.equal(staleTile.stale, true);
  assert.equal(staleTile.cached, true);

  // Uncached tile fails cleanly with HTTP 503 status when upstream is unreachable.
  await assert.rejects(() => radar.tile({ ts: '1796700600', z: '4', x: '9', y: '9' }), err => err.status === 503);
});

test('chart-radar tile zoom clamping, viewport tile count, antimeridian wrap, LRU eviction, and >50% GFS fallback threshold', () => {
  // Zoom clamping for 512px tiles.
  assert.equal(radarTileZoom(1.2), MIN_RADAR_ZOOM);
  assert.equal(radarTileZoom(5.5), 4);
  assert.equal(radarTileZoom(8.9), 7);
  assert.equal(radarTileZoom(12), MAX_RADAR_ZOOM);

  // 1280x800 viewport at zoom 6.2 -> tz=5 -> only ~6-9 tiles.
  const { tz, tiles } = visibleRadarTiles({ lat: 31.2, lon: 121.5, zoom: 6.2 }, 1280, 800);
  assert.equal(tz, 5);
  assert.ok(tiles.length >= 4 && tiles.length <= 12, `expected 4-12 visible 512px tiles, got ${tiles.length}`);

  // Antimeridian crossing wraps tile X cleanly into [0, 2^tz - 1].
  const pac = visibleRadarTiles({ lat: 35, lon: 179.5, zoom: 5.5 }, 1280, 800);
  const n = 1 << pac.tz;
  assert.ok(pac.tiles.length > 0);
  for (const t of pac.tiles) {
    assert.ok(t.wrappedX >= 0 && t.wrappedX < n, `wrappedX ${t.wrappedX} in [0, ${n})`);
  }

  // Client LRU cache triggers eviction callback (closing ImageBitmaps for iPad memory safety).
  const evicted = [];
  const lru = createTileLru(2, (val, key) => evicted.push([key, val]));
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1); // promotes 'a', so 'b' becomes oldest
  lru.set('c', 3);
  assert.deepEqual(evicted, [['b', 2]]);
  lru.clear();
  assert.equal(lru.size, 0);
  assert.equal(evicted.length, 3);

  // Automatic Open-Meteo GFS fallback triggers strictly when >50% of visible tiles fail.
  assert.equal(shouldFallbackToGfs(0, 6), false);
  assert.equal(shouldFallbackToGfs(3, 6), false);
  assert.equal(shouldFallbackToGfs(4, 6), true);
  assert.equal(shouldFallbackToGfs(1, 1), true);
  assert.equal(shouldFallbackToGfs(0, 0), false);
});

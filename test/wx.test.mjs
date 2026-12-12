import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWxData, normalizeSigwxFeatures, sigwxCategory } from '../src/wx-data.mjs';
import { tafPeriods, cloudLabel } from '../public/wx-model.js';

test('TAF preserves overlapping prevailing and conditional forecasts across midnight', () => {
  const base = Date.parse('2026-11-07T18:00:00Z') / 1000, hour = 3600;
  const taf = { data: { fcsts: [
    { timeFrom: base, timeTo: base + 12 * hour, fcstChange: null },
    { timeFrom: base + 4 * hour, timeTo: base + 7 * hour, fcstChange: 'PROB TEMPO', probability: 30 },
  ] } };
  const periods = tafPeriods(taf, base + 6 * hour);
  assert.deepEqual(periods.map(p => [p.label, p.applies]), [['Prevailing', true], ['PROB30 TEMPO', true]]);
  assert.deepEqual(tafPeriods(taf, base + 7 * hour).map(p => p.applies), [true, false]);
  assert.equal(cloudLabel({ clouds: [{ cover: 'FEW', base: 800 }, { cover: 'BKN', base: 2500 }] }), 'Ceiling 2,500 ft');
});

test('model grid crosses the date line and reloads its last good forecast offline', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aki-wx-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bounds = { south: 20, north: 30, west: 170, east: 190 };
  const data = createWxData({ directory, fetcher: async url => {
    const query = new URL(url).searchParams;
    const lons = query.get('longitude').split(',').map(Number);
    assert.equal(lons.length, 35);
    assert.equal(lons[0], 170);
    assert.equal(lons[6], -170);
    return Response.json(lons.map(() => ({
      hourly: { time: [1794020400], cloud_cover: [35], precipitation: [1], wind_speed_10m: [12], wind_direction_10m: [90] },
    })));
  } });
  const live = await data.grid(bounds);
  assert.equal(live.points[6].longitude, 190);
  assert.deepEqual(live.points[0].rain, [1]);
  const offline = createWxData({ directory, fetcher: async () => { throw new Error('offline'); } });
  const saved = await offline.grid(bounds);
  assert.equal(saved.cached, true);
  assert.equal(saved.fetchedAt, live.fetchedAt);
  assert.deepEqual(saved.points, live.points);
});

test('cold weather failures share one request and allow immediate retries without losing successful TTLs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aki-wx-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T08:00:00Z') });
  let online = false, calls = 0;
  const data = createWxData({ directory, fetcher: async url => {
    calls++;
    if (!online) return new Response(null, { status: 503 });
    if (url.includes('open-meteo')) return Response.json(Array.from({ length: 35 }, () => ({ hourly: { time: [1800000000] } })));
    return Response.json({ type: 'FeatureCollection', features: [] });
  } });
  const bounds = { west: 10, south: 20, east: 11, north: 21 };
  for (const [query, expected] of [[data.sigmets, 1], [data.sigwx, 3], [() => data.grid(bounds), 1]]) {
    online = false;
    calls = 0;
    const results = await Promise.allSettled([query(), query()]);
    assert.ok(results.every(r => r.status === 'rejected' && /503/.test(r.reason.message)));
    assert.equal(calls, expected);
    online = true;
    const fresh = await query();
    assert.equal(fresh.cached, false);
    assert.equal(await query(), fresh);
    assert.equal(calls, expected * 2);
  }
  online = false;
  t.mock.timers.tick(120_000);
  const fallback = await data.sigmets();
  assert.equal(fallback.cached, true);
  assert.equal(fallback.fetchedAt, '2026-12-07T08:00:00.000Z');
});

test('a delayed weather rejection cannot invalidate a newer successful request for the same key', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aki-wx-overlap-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  let calls = 0;
  const data = createWxData({ directory, fetcher: async () => {
    if (++calls === 1) { started.resolve(); return pending.promise; }
    return Response.json({ type: 'FeatureCollection', features: [] });
  } });
  const first = assert.rejects(data.sigmets(), /offline/);
  await started.promise;
  t.mock.timers.tick(120_001);
  const replacement = await data.sigmets();
  pending.reject(new Error('offline'));
  await first;
  assert.equal(await data.sigmets(), replacement);
  assert.equal(calls, 2);
});

test('SIGWX normalizes and aggregates AWC ISIGMET, AIRSIGMET, and nearest-forecast G-AIRMET feeds', async t => {
  assert.equal(sigwxCategory('TS'), 'convective');
  assert.equal(sigwxCategory('TURB-HI'), 'turbulence');
  assert.equal(sigwxCategory('FZLVL'), 'icing');
  assert.equal(sigwxCategory('VA'), 'volcanic');

  const directory = await mkdtemp(join(tmpdir(), 'aki-sigwx-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const data = createWxData({
    directory,
    fetcher: async url => {
      if (url.includes('isigmet')) {
        return Response.json({
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [[[113, 22], [115, 22], [115, 24], [113, 22]]] },
            properties: { firId: 'VHHK', hazard: 'TS', seriesId: '1', base: 0, top: 42000, validTimeFrom: '2026-12-07T04:00:00Z', validTimeTo: '2026-12-07T08:00:00Z' },
          }],
        });
      }
      if (url.includes('airsigmet')) {
        return new Response('', { status: 503 }); // Partial outage should still return other feeds
      }
      if (url.includes('gairmet')) {
        return Response.json({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: [[-90, 35], [-85, 36]] },
              properties: { product: 'ZULU', hazard: 'FZLVL', tag: '1C', forecast: 0, level: '080' },
            },
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: [[-90, 34], [-85, 35]] },
              properties: { product: 'ZULU', hazard: 'FZLVL', tag: '2C', forecast: 6, level: '100' },
            },
          ],
        });
      }
      return new Response('', { status: 404 });
    },
  });

  const result = await data.sigwx();
  assert.equal(result.source, 'NOAA AWC SIGWX');
  assert.equal(result.features.length, 2, 'keeps nearest forecast G-AIRMET and ISIGMET despite AIRSIGMET failure');
  assert.equal(result.features[0].category, 'convective');
  assert.equal(result.features[0].topFt, 42000);
  assert.equal(result.features[1].category, 'icing');
  assert.equal(result.features[1].baseFt, 8000);
  assert.equal(normalizeSigwxFeatures({}).length, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWxData } from '../src/wx-data.mjs';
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

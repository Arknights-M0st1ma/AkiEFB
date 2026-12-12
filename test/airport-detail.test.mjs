import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { createAirportDetail } from '../src/airport-detail.mjs';

const planet = 'https://tiles.openfreemap.org/planet';
const template = planet + '/20261122_124456_pt/{z}/{x}/{y}.pbf';
const metadata = () => Response.json({ tiles: [template] });
const base = { icao: 'ZZ01', airport: { lat: 0, lon: 0 }, runways: [] };
const layout = { taxiwayguidanceline: [{ g: { type: 'MultiLineString', coordinates: [[[0, 0], [0, 0.01]]] } }] };
const fakeTile = () => new Response(Uint8Array.of(42));

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-airport-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test('airport detail checks the ICAO, coordinates, footprint and exact provider template before fetching tiles', async () => {
  let calls = 0;
  const detail = createAirportDetail({ fetchImpl: async () => { calls++; return metadata(); } });
  for (const input of [null, { ...base, icao: '../X' }, { ...base, airport: null },
    ...[NaN, null, -89, '32'].map(lat => ({ ...base, airport: { lat, lon: 1 } })),
    { ...base, airport: { lat: 0, lon: 181 } },
    { ...base, airport: { lat: 84, lon: 0 }, runways: [{ ends: [{ lat: 84.08, lon: 0 }] }] }]) {
    assert.equal(await detail(input), null);
  }
  assert.equal(calls, 0);
  for (const bad of [template.replace('https:', 'http:'), template.replace('.org', '.org.example'),
    template.replace('20261122', '..'), template + '?next=1']) {
    const urls = [];
    const load = createAirportDetail({ fetchImpl: async url => { urls.push(url); return Response.json({ tiles: [bad] }); } });
    assert.equal(await load(base), null);
    assert.deepEqual(urls, [planet]);
  }
});

test('same-airport callers share requests, all airports share three download slots, and dateline tiles wrap', async () => {
  const requests = [], batches = [];
  let active = 0, peak = 0;
  const detail = createAirportDetail({
    appVersion: '1.2.3',
    async fetchImpl(url, options) {
      requests.push({ url, ...options });
      if (url === planet) return metadata();
      peak = Math.max(++active, peak);
      await setImmediate();
      active--;
      return fakeTile();
    },
    decode(tiles, origin) { batches.push({ tiles, origin }); return layout; },
  });
  const dateline = { ...base, airport: { lat: 0, lon: 179.999 } };
  const longer = { ...base, icao: 'ZZ02', runways: [{ ends: [{ lat: 0.02, lon: 0 }, { lat: NaN, lon: 0 }] }] };
  assert.deepEqual(await Promise.all([detail(dateline), detail(dateline), detail(longer)]), [layout, layout, layout]);
  assert.equal(peak, 3);
  assert.equal(requests.filter(r => r.url === planet).length, 1);
  assert.equal(requests.length, 9);
  assert.ok(requests.every(r => r.redirect === 'error' && r.headers['User-Agent'] === 'AkiEFB/1.2.3 (airport map)'));
  assert.ok(requests.slice(1).every(r => r.url.startsWith(planet + '/20261122_124456_pt/13/')));
  assert.deepEqual(batches[0].tiles.map(({ x, y }) => [x, y]), [[8191, 4095], [0, 4095], [8191, 4096], [0, 4096]]);
  assert.ok(batches[0].tiles.every(t => t.z === 13 && t.bytes[0] === 42));
  assert.equal(batches[0].origin.radiusM, 2000);
  assert.ok(Math.abs(batches[1].origin.radiusM - 2874) < 1);
});

test('one transient tile failure retries only that tile and honors provider backoff', async () => {
  for (const backoff of [false, true]) {
    let attempts = 0;
    const read = createAirportDetail({
      fetchImpl: async url => {
        if (url === planet) return metadata();
        if (url.endsWith('4096/4096.pbf') && !attempts++) {
          return new Response('', { status: 503, headers: backoff ? { 'Retry-After': '120' } : {} });
        }
        return fakeTile();
      },
      decode: () => layout,
    });
    assert.deepEqual(await read(base), backoff ? null : layout);
    assert.equal(attempts, backoff ? 1 : 2);
  }
});

test('airport detail clamps coverage and excludes tiles outside the circular footprint', async () => {
  const batches = [];
  const detail = createAirportDetail({
    fetchImpl: async url => url === planet ? metadata() : fakeTile(),
    decode(tiles, { radiusM }) { batches.push([tiles.length, radiusM]); return layout; },
  });
  for (const lat of [0.001, 0.1]) await detail({ ...base, runways: [{ ends: [{ lat, lon: 0 }] }] });
  assert.deepEqual(batches, [[4, 1200], [12, 6000]]);
});

test('failed tiles cannot persist partial maps, and cached geometry survives restart and offline expiry', async t => {
  const directory = await temp(t);
  const input = { ...base, airac: 'synthetic', stands: [{ name: 'private' }], runways: [{ ends: [{ lat: 0.01, lon: 0 }] }] };
  let clock = 0, blocked = true, calls = 0, decoded = 0;
  const options = {
    directory, now: () => clock, ttlMs: 100, retryMs: 10,
    async fetchImpl(url) {
      calls++;
      if (url === planet) return metadata();
      if (blocked && url.endsWith('4096/4096.pbf')) return new Response('', { status: 503 });
      return fakeTile();
    },
    decode() { decoded++; return layout; },
  };
  const detail = createAirportDetail(options);
  assert.equal(await detail(input), null);
  assert.equal(decoded, 0);
  assert.deepEqual(await readdir(directory), []);
  const afterFailure = calls;
  blocked = false;
  assert.equal(await detail(input), null);
  assert.equal(calls, afterFailure);
  clock = 11;
  assert.deepEqual(await detail(input), layout);
  const file = join(directory, 'ofm-ZZ01.json');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { at: clock, layout });
  const restarted = createAirportDetail(options);
  const afterSuccess = calls;
  assert.deepEqual(await restarted(input), layout);
  assert.equal(calls, afterSuccess);
  clock += 110;
  blocked = true;
  assert.deepEqual(await restarted(input), layout);
  assert.ok(calls > afterSuccess);
  assert.equal(decoded, 1);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).at, 11);
});

test('airport detail times out hung requests and enforces an aggregate decompressed byte limit', async t => {
  const directory = await temp(t);
  let signal, decoded = 0;
  const decode = () => { decoded++; return layout; };
  const hung = createAirportDetail({ directory, decode, timeoutMs: 20, fetchImpl: (url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  } });
  assert.equal(await hung(base), null);
  assert.equal(signal.aborted, true);
  const chunk = Buffer.alloc(4 * 1024 * 1024 + 1);
  const huge = createAirportDetail({ directory, decode, fetchImpl: async url => url === planet ? metadata()
    : { status: 200, body: [chunk], headers: { 'content-length': '200' } } });
  assert.equal(await huge(base), null);
  assert.equal(decoded, 0);
  assert.deepEqual(await readdir(directory), []);
});

test('airport detail evicts only owned entries and a read-only cache cannot block a good download', async t => {
  const directory = await temp(t);
  const other = join(directory, 'ZZ00.json');
  await writeFile(other, 'untouched');
  const options = { cacheSize: 1, fetchImpl: async url => url === planet ? metadata() : fakeTile(), decode: () => layout };
  const detail = createAirportDetail({ directory, ...options });
  await detail(base);
  await detail({ ...base, icao: 'ZZ02' });
  assert.deepEqual((await readdir(directory)).sort(), ['ZZ00.json', 'ofm-ZZ02.json']);
  assert.deepEqual(await createAirportDetail({ ...options, directory: other })(base), layout);
  assert.equal(await readFile(other, 'utf8'), 'untouched');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airportLayoutFromTiles } from '../src/airport-vector.mjs';
import { TILE, unproject } from '../public/map-projection.js';

// Synthetic MVT protobuf fixtures. No downloaded map data or navigation DB.
function uint(n) {
  const data = [];
  while (n >= 128) { data.push(128 | (n & 127)); n = Math.floor(n / 128); }
  return [...data, n];
}
function field(id, value) {
  if (typeof value === 'number') return [...uint(id * 8), ...uint(value)];
  const bytes = Buffer.from(value);
  return [...uint(id * 8 + 2), ...uint(bytes.length), ...bytes];
}
function geometry(parts, ring) {
  const zigzag = n => n < 0 ? -2 * n - 1 : n * 2;
  let x = 0, y = 0;
  const result = [];
  for (const part of parts) {
    for (const [index, [u, v]] of part.entries()) {
      if (!index) result.push(9);
      if (index === 1) result.push(...uint((part.length - 1) * 8 + 2));
      result.push(...uint(zigzag(u - x)), ...uint(zigzag(v - y)));
      x = u; y = v;
    }
    if (ring) result.push(15);
  }
  return result;
}
function layer(name, features, extent = 4096) {
  const values = features.flatMap(({ kind, ref }) => [kind, ref ?? '']);
  return field(3, [
    ...field(15, 2), ...field(1, name),
    ...features.flatMap(({ type, parts, raw }, i) => field(2, [
      ...field(1, 2 ** 33 + i), ...field(2, [0, ...uint(2 * i), 1, ...uint(2 * i + 1)]),
      ...field(3, type), ...field(4, raw ?? geometry(parts, type === 3)),
    ])),
    ...field(3, 'class'), ...field(3, 'ref'),
    ...values.flatMap(value => field(4, field(1, value))), ...field(5, extent),
  ]);
}
const tile = (bytes, x = 4096) => ({ z: 13, x, y: 4096, bytes: Uint8Array.from(bytes) });
const origin = { ...unproject(4096.5 * TILE, 4096.5 * TILE, 13), radiusM: 1500 };
const box = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
const taxiway = (...parts) => ({ type: 2, kind: 'taxiway', ref: 'A12', parts });

test('airport vectors preserve taxiway refs, apron holes and context without replacing AIRAC runways or stands', async () => {
  const data = tile([
    ...layer('aeroway', [
      taxiway([[1900, 2100], [2000, 2000], [2200, 1900]], [[2300, 1800], [2250, 2000]]),
      { type: 3, kind: 'apron', ref: 'P3', parts: [box(1900, 2000, 200), box(1920, 2020, 40).reverse(), box(2400, 2200, 70)] },
      { type: 3, kind: 'runway', parts: [box(1800, 2000, 100)] },
      { type: 1, kind: 'gate', ref: 'A1', raw: [9, 2, 2] },
    ]),
    ...layer('water', [{ type: 3, kind: 'lake', parts: [box(940, 1120, 40)] }], 2048),
    ...layer('building', [{ type: 3, kind: 'building', parts: [box(2200, 2000, 90)] }]),
    ...layer('not_a_layer', [taxiway([[2000, 2000], [2400, 2000]])]),
  ]);
  const layout = await airportLayoutFromTiles([data, data], origin);
  assert.deepEqual(Object.keys(layout).sort(), ['apronelement', 'taxiwayguidanceline', 'verticalpolygonalstructure', 'water']);
  const [taxi] = layout.taxiwayguidanceline;
  assert.equal(taxi.p.idlin, 'A12');
  assert.equal(taxi.g.type, 'MultiLineString');
  assert.equal(taxi.g.coordinates.length, 2);
  assert.ok(taxi.g.coordinates[0][0][0] < origin.lon && taxi.g.coordinates[0][0][1] < origin.lat);
  assert.ok(taxi.g.coordinates[1][0][0] > origin.lon && taxi.g.coordinates[1][0][1] > origin.lat);
  assert.equal(layout.apronelement[0].p.idapron, 'P3');
  assert.deepEqual(layout.apronelement.map(item => item.g.coordinates.length), [2, 1]);
  for (const ring of layout.apronelement[0].g.coordinates) assert.deepEqual(ring[0], ring.at(-1));
});

test('buffered neighbouring tiles join at the seam and preserve gaps when a taxiway exits and re-enters', async () => {
  const center = { ...unproject(4097 * TILE, 4096.5 * TILE, 13), radiusM: 1000 };
  const west = tile(layer('aeroway', [taxiway([[3800, 2100], [4196, 2100], [4196, 2200], [3800, 2200]])]));
  const east = tile(layer('aeroway', [taxiway([[-100, 2100], [100, 2100], [100, 2200], [-100, 2200]])]), 4097);
  const [taxi] = (await airportLayoutFromTiles([west, east], center)).taxiwayguidanceline;
  const [a, b, c] = taxi.g.coordinates;
  assert.deepEqual(taxi.g.coordinates.map(line => line.length), [2, 2, 4]);
  assert.deepEqual(a.at(-1), c[0]);
  assert.deepEqual(b[0], c.at(-1));
  assert.ok(Math.abs(a.at(-1)[0] - center.lon) < 1e-7);
});

test('the service can interrupt a multi-tile decode before the next tile', async () => {
  const bytes = layer('aeroway', [taxiway([[2048, 2048], [2150, 2100]])]);
  const controller = new AbortController();
  setImmediate(() => controller.abort());
  assert.equal(await airportLayoutFromTiles([tile(bytes), tile(bytes, 4097)], origin, controller.signal), null);
});

test('irrelevant city tiles or distant aprons cannot replace or enlarge the local airport map', async () => {
  const remote = tile([
    ...layer('aeroway', [{ type: 3, kind: 'apron', parts: [box(2960, 2960, 90)] }]),
    ...layer('building', [{ type: 3, kind: 'building', parts: [box(2000, 2000, 100)] }]),
  ]);
  assert.equal(await airportLayoutFromTiles([remote], origin), null);
  const crossing = tile(layer('aeroway', [taxiway([[0, 2048], [4096, 2048]])]));
  const [left, right] = (await airportLayoutFromTiles([crossing], origin)).taxiwayguidanceline[0].g.coordinates[0];
  assert.ok(left[0] < origin.lon && right[0] > origin.lon);
  assert.ok(Math.abs((right[0] - left[0]) * 111319 - 3000) < 1);
});

test('malformed MVTs and inputs exceeding the decode budget gracefully leave the base map available', async () => {
  const ok = tile(layer('aeroway', [taxiway([[2048, 2048], [2150, 2100]])]));
  for (const raw of [[9, 0], [9, 0, 0, ...uint(0xfffffffa)], [9, 0, 0, 10, 0, 0x80], [99, 0, 0]]) {
    const broken = tile(layer('aeroway', [{ type: 2, kind: 'taxiway', raw }]));
    assert.equal(await airportLayoutFromTiles([broken], origin), null);
  }
  for (const input of [[], [tile([26, 255])], [tile([0x80])], [tile([31])], [null], Array(31).fill(ok)]) {
    assert.equal(await airportLayoutFromTiles(input, origin), null);
  }
  assert.equal(await airportLayoutFromTiles([ok], { ...origin, lat: NaN }), null);
  assert.equal(await airportLayoutFromTiles([{ ...ok, y: 8192 }], origin), null);
});

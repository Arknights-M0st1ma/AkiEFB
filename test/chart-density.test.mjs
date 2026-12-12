import assert from 'node:assert/strict';
import test from 'node:test';
import { createChartPointIndex } from '../public/chart-density.js';
import { project, unproject } from '../public/map-projection.js';

const airport = (id, lon, extra = {}) => [id, [lon, 0], { ils: true, rwyLenFt: 10000, ...extra }];
const ids = rows => rows.map(row => row[0]);
const filter = { enabled: true, mode: 'auto', aircraft: 'A320' };
const view = { zoom: 6, preset: 'high', filter, enabled: new Set(['airports', 'vor', 'ndb']), flight: new Map() };

test('broad views retain isolated airports and favor civil hubs regardless of query order', () => {
  const airports = [
    airport('LONG', 0, { rwyLenFt: 12500 }),
    airport('ARMY', 0.1, { mil: true, ilsEnds: 6 }),
    airport('HUB2', 0.2, { ilsEnds: 4 }),
    airport('HUB1', 0.3, { ilsEnds: 4 }),
    airport('SOLO', 9),
  ];
  for (const rows of [airports, airports.slice().reverse()]) {
    const index = createChartPointIndex({ airports: rows });
    assert.deepEqual(ids(index.visible(view).airports), ['HUB1', 'SOLO']);
    assert.deepEqual(index.visible({ ...view, zoom: 8 }).airports, rows);
    assert.deepEqual(index.visible({ ...view, zoom: 3 }).airports, []);
  }
});

test('density uses projected pixels across cell boundaries and the date line', () => {
  const pair = [airport('EAST', 179.95), airport('WEST', -179.95), airport('FAR', -176)];
  const index = createChartPointIndex({ airports: pair });
  assert.deepEqual(ids(index.visible(view).airports), ['EAST', 'FAR']);
  const center = project(0, 0, 6);
  const rows = [];
  for (let x = -500; x < 500; x += 32) {
    for (let y = -320; y < 320; y += 32) {
      const p = unproject(center.x + x, center.y + y, 6);
      rows.push([String(rows.length), [p.lon, p.lat], { rwyLenFt: 9000 }]);
    }
  }
  const dense = createChartPointIndex({ airports: rows });
  const counts = [4, 5, 6, 7, 8].map(zoom => dense.visible({ ...view, zoom }).airports.length);
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2] && counts[2] < counts[3]);
  assert.equal(counts[4], rows.length);
  const visible = dense.visible(view).airports.map(([, [lon, lat]]) => project(lat, lon, 6));
  for (const [i, a] of visible.entries()) {
    for (const b of visible.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 50);
  }
});

test('runway compatibility is evaluated before spacing, including with the filter off', () => {
  const index = createChartPointIndex({ airports: [
    airport('SHORT', 0, { ilsEnds: 4, rwyLenFt: 6000 }),
    airport('LONG', 0.01),
    airport('TINY', 0.02, { rwyLenFt: 2100 }),
  ] });
  const heavy = { ...view, filter: { enabled: true, mode: 'heavy' } };
  assert.deepEqual(ids(index.visible(heavy).airports), ['LONG']);
  assert.deepEqual(ids(index.visible(view).airports), ['SHORT']);
  const off = { ...view, filter: { enabled: false } };
  assert.deepEqual(ids(index.visible(off).airports), ['SHORT']);
  assert.deepEqual(ids(index.visible({ ...off, zoom: 8 }).airports), ['SHORT', 'LONG', 'TINY']);
  assert.deepEqual(ids(index.visible({ ...heavy, zoom: 8 }).airports), ['LONG']);
});

test('procedure endpoints, overlay airports and inspected fields reserve space without duplicate symbols', () => {
  const index = createChartPointIndex({ airports: [
    airport('HUB', 0), airport('ALTN', 5), airport('NEXT', 5.1), airport('OTHER', 10),
  ] });
  const flight = new Map([
    ['DEP', { lon: 0.1, lat: 0 }],
    ['ARR', { lon: 0.2, lat: 0 }],
    ['ALTN', { overlay: true }], // fallback coordinates from the unfiltered index
    ['OTHER', { overlay: true, lon: 10, lat: 0 }],
  ]);
  const inspected = { kind: 'airport', ident: 'PICK', lon: 0.3, lat: 0 };
  const result = index.visible({ ...view, flight, inspected });
  assert.deepEqual(ids(result.airports), ['DEP', 'ARR', 'PICK']);
  assert.deepEqual(index.airportsByIdent.get('ALTN')[1], [5, 0]);
  assert.deepEqual(ids(index.visible({ ...view, flight, zoom: 2 }).airports), ['DEP', 'ARR']);
  assert.deepEqual(ids(index.visible({ ...view, flight, enabled: new Set() }).airports), []);
  assert.ok(ids(index.visible(view).airports).includes('HUB'));
});

test('VOR and NDB share free space, respect toggles and keep the selected station', () => {
  const data = {
    airports: [airport('MAJOR', 0)],
    vor: [['AAA', [0.05, 0]], ['BBB', [3, 0]], ['BBC', [3.1, 0]]],
    ndb: [['XX', [3.2, 0]], ['XX', [6, 0]], ['XY', [6.01, 0]]],
  };
  const index = createChartPointIndex(data);
  const wide = index.visible(view);
  assert.deepEqual(ids(wide.vor), ['BBB']);
  assert.deepEqual(wide.ndb, [data.ndb[1]]);
  const selected = index.visible({ ...view, inspected: { kind: 'ndb', ident: 'XX', lon: 3.2, lat: 0 } });
  assert.deepEqual(ids(selected.vor), []);
  assert.deepEqual(selected.ndb.map(row => row[1]), [[3.2, 0], [6, 0]]);
  assert.deepEqual(ids(index.visible({ ...view, enabled: new Set(['vor']) }).vor), ['AAA', 'BBB']);
  assert.deepEqual(ids(index.visible({ ...view, enabled: new Set(['ndb']) }).ndb), ['XX', 'XX']);
  assert.deepEqual(index.visible({ ...view, zoom: 8 }), data);
  assert.deepEqual(index.visible({ ...view, zoom: 3.9 }).vor, []);
  assert.deepEqual(index.visible({ ...view, zoom: 5.3 }).ndb, []);
});

test('telemetry and small zoom changes reuse the selection, but zoom and preset thresholds invalidate it', () => {
  const index = createChartPointIndex({ airports: [airport('REG', 0, { rwyLenFt: 7000 })] });
  const first = index.visible(view);
  assert.equal(index.visible({ ...view, zoom: 6.09 }), first);
  const high = index.visible({ ...view, zoom: 4.99 });
  assert.deepEqual(high.airports, []);
  assert.deepEqual(ids(index.visible({ ...view, zoom: 4.99, preset: 'terminal' }).airports), ['REG']);
  assert.deepEqual(ids(index.visible({ ...view, zoom: 5 }).airports), ['REG']);
});

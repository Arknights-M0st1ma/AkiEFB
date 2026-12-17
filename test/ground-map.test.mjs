import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readGroundNavdata } from '../src/navdata.mjs';
import { createGroundMap, layoutStands, readProjectLayout, simplifyLayout } from '../src/ground-map.mjs';
import { NavigraphError } from '../src/navigraph.mjs';
import { buildAirportRunwayGeometry } from '../public/runway-alert.js';
import {
  createFrame, findStand, fitView, metersPerPixel, placeLabels, runwayOutline, supplementStandAprons, taxiwayName, alongLine,
} from '../public/ground-model.js';

test('reads Little Navmap runway ends and stand positions for the airport map', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-ground-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (airport_id, ident, icao, name, altitude, transition_altitude, transition_level, mag_var, lonx, laty);
    INSERT INTO airport VALUES (1, 'VHHH', 'VHHH', 'Hong Kong Intl', 28, 9000, 110, -3, 113.915, 22.309);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
    INSERT INTO runway VALUES (1, 1, 2, 12467, 197, 113.898, 22.296, 113.933, 22.307);
    CREATE TABLE runway_end (runway_end_id, name, offset_threshold);
    INSERT INTO runway_end VALUES (1, '07R', 525), (2, '25L', NULL);
    CREATE TABLE parking (airport_id, name, number, suffix, heading, lonx, laty);
    INSERT INTO parking VALUES (1, '705', -1, NULL, NULL, 113.91695, 22.32064), (1, 'GATE', 12, 'A', 271.5, 113.91, 22.31),
      (1, NULL, -1, NULL, NULL, 113.9, 22.3), (1, 'X', -1, NULL, NULL, NULL, 22.3);
  `);
  db.close();
  const ground = readGroundNavdata('VHHH', path);
  assert.equal(ground.status, 'ready');
  assert.equal(ground.airac, '2611');
  assert.deepEqual(ground.airport, { icao: 'VHHH', name: 'Hong Kong Intl', lat: 22.309, lon: 113.915, elevationFt: 28 });
  assert.equal(ground.runways.length, 1);
  assert.equal(ground.runways[0].widthM, 60);
  assert.deepEqual(ground.runways[0].ends.map(end => [end.ident, end.displacedM]), [['07R', 160], ['25L', 0]]);
  assert.deepEqual(ground.stands.map(stand => stand.name), ['705', 'GATE 12 A']);
  assert.equal(ground.stands[1].headingTrue, 271.5);
  assert.equal(readGroundNavdata('ZZZZ', path).status, 'airport-missing');
});

const polygon = (x, y, size = 0.001) => ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
const point = (x, y) => ({ type: 'Point', coordinates: [x, y] });

test('Navigraph layouts keep only drawn layers and properties, with AMDB nulls removed', () => {
  const layout = simplifyLayout({
    taxiwayguidanceline: { features: [{
      geometry: { type: 'LineString', coordinates: [[113.912345678912, 22.3], [113.913, 22.301]] },
      properties: { idlin: ' L19 ', color: 0, style: -32768, wingspan: 65, midpoint: point(113.9126, 22.3005) },
    }] },
    parkingstandarea: { features: [{ geometry: polygon(113.91, 22.31), properties: { idstd: 'L21_L22', termref: 'T1', pcn: 'PCN72', centroid: point(113.9105, 22.3105) } }] },
    asrnedge: { features: [{ geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: {} }] },
    taxiwayelement: { features: [{ geometry: null, properties: {} }, { geometry: polygon(113.92, 22.32), properties: { idlin: 'A' } }] },
  });
  assert.deepEqual(Object.keys(layout).sort(), ['parkingstandarea', 'taxiwayelement', 'taxiwayguidanceline']);
  const line = layout.taxiwayguidanceline[0];
  assert.deepEqual(line.p, { idlin: 'L19', color: 0 });
  assert.deepEqual(line.g.coordinates[0], [113.9123457, 22.3]);
  assert.deepEqual(line.a, [113.9126, 22.3005]);
  assert.deepEqual(layout.parkingstandarea[0].p, { idstd: 'L21_L22', termref: 'T1' });
  assert.equal(layout.taxiwayelement.length, 1);
  assert.equal(layout.taxiwayelement[0].p, undefined);
  assert.equal(simplifyLayout({ asrnedge: { features: [] } }), null);
});

test('stands come from AMDB stop positions, falling back to the stand area centre', () => {
  const layout = simplifyLayout({
    parkingstandarea: { features: [
      { geometry: polygon(113.91, 22.31), properties: { idstd: 'L21_L22', termref: 'T1', centroid: point(113.9105, 22.3105) } },
      { geometry: polygon(113.95, 22.35), properties: { idstd: '501', termref: 'CARGO', centroid: point(113.9505, 22.3505) } },
    ] },
    parkingstandlocation: { features: [
      { geometry: point(113.9101, 22.3101), properties: { idstd: 'L21', termref: 'T1' } },
      { geometry: point(113.9103, 22.3103), properties: { idstd: 'L21', termref: 'T1' } },
      { geometry: point(113.97, 22.37), properties: { idstd: 'R5', termref: 'REMOTE' } },
      { geometry: point(113.98, 22.38), properties: { idstd: 'L22', termref: 'OTHER' } },
    ] },
  });
  const stands = layoutStands(layout);
  assert.deepEqual(stands.map(stand => stand.name), ['501', 'L21', 'L22', 'L22', 'R5']);
  const l21 = stands.find(stand => stand.name === 'L21');
  assert.deepEqual([l21.lon, l21.lat], [113.9102, 22.3102]);
  const l22 = stands.filter(stand => stand.name === 'L22');
  assert.deepEqual(l22.map(stand => stand.lon).sort(), [113.9105, 113.98], 'same ident at another terminal stays separate');
});

function base(icao) {
  if (icao === 'NONE') return { status: 'airport-missing', airac: '2611', airport: null, runways: [], stands: [] };
  return {
    status: 'ready', airac: '2611', airport: { icao, name: 'Test', lat: 22.3, lon: 113.9, elevationFt: 28 },
    runways: [{ widthM: 60, ends: [{ ident: '07R', lat: 22.296, lon: 113.898 }, { ident: '25L', lat: 22.307, lon: 113.933 }] }],
    stands: [{ name: 'LNM1', lat: 22.31, lon: 113.91 }],
  };
}

test('only an explicit detail request for a known airport without a bundled map fetches geometry', async () => {
  let requests = 0, reads = 0;
  const holding = [{ g: { type: 'LineString', coordinates: [[113.91, 22.30], [113.9102, 22.30]] } }];
  const bundled = { taxiwayholdingposition: holding, apronelement: [{ g: polygon(113.91, 22.3) }] };
  const detail = { taxiwayguidanceline: [{ g: { type: 'LineString', coordinates: [[113.91,22.3], [113.92,22.3]] } }] };
  const map = createGroundMap({
    readBase: base,
    readLayout: async icao => { reads++; return icao === 'TEST' ? { layout: bundled, source: 'osm' } : null; },
    readDetail: async info => { requests++; assert.equal(info.icao, 'EGAA'); return detail; },
  });
  const first = await map.get('TEST');
  assert.equal(first.detailAvailable, false);
  assert.equal((await map.get('TEST', { detail: true })).layout, null);
  const alert = await map.get('TEST', { runwaysOnly: true });
  assert.deepEqual(alert.layout, { taxiwayholdingposition: holding });
  assert.equal(buildAirportRunwayGeometry(alert).runways.length, 1);
  assert.equal(reads, 1);
  assert.equal((await map.get('NONE', { detail: true })).layout, null);
  const basic = await map.get('EGAA');
  assert.equal(basic.detailAvailable, true);
  assert.equal(basic.stands[0].name, 'LNM1');
  await map.get('EGAA', { runwaysOnly: true });
  assert.equal(requests, 0);
  assert.deepEqual(await map.get('EGAA', { detail: true }), { icao: 'EGAA', airac: '2611', layout: detail });
  assert.equal(requests, 1);
});

test('an OSM layout supplies stands only when Little Navmap has no named stand for that airport', async () => {
  const bundled = { source: 'osm', layout: {
    parkingstandlocation: [{ g: point(113.91, 22.3), p: { idstd: 'P22' } }],
  } };
  const ground = createGroundMap({ readLayout: async () => bundled,
    readBase: icao => icao === 'FULL' ? base(icao) : { ...base(icao), stands: [] } });
  const full = await ground.get('FULL');
  assert.equal(full.standSource, 'littlenavmap');
  assert.deepEqual(full.stands.map(s => s.name), ['LNM1']);
  const empty = await ground.get('EMPT');
  assert.equal(empty.standSource, 'osm');
  assert.deepEqual(empty.stands.map(s => s.name), ['P22']);
});

test('the map falls back to Little Navmap until Navigraph is signed in, then caches the layout', async () => {
  let signedIn = false, calls = 0;
  const navigraph = {
    async amdb(icao, layers) {
      if (!signedIn) throw new NavigraphError('signed-out', 'Sign in');
      calls++;
      assert.ok(layers.includes('taxiwayguidanceline'));
      if (icao === 'ZZZZ') return null;
      return {
        parkingstandarea: { features: [{ geometry: polygon(113.91, 22.31), properties: { idstd: 'L21', termref: 'T1', centroid: point(113.9105, 22.3105) } }] },
        taxiwayelement: { features: [{ geometry: polygon(113.92, 22.32), properties: {} }] },
      };
    },
  };
  const ground = createGroundMap({ navigraph, readBase: base });
  const fallback = await ground.get('VHHH');
  assert.equal(fallback.status, 'ready');
  assert.equal(fallback.layout, null);
  assert.equal(fallback.navigraph.state, 'signed-out');
  assert.deepEqual(fallback.stands.map(stand => stand.name), ['LNM1']);
  assert.equal(fallback.standSource, 'littlenavmap');

  signedIn = true;
  const upgraded = await ground.get('VHHH');
  assert.equal(upgraded.navigraph.state, 'ready');
  assert.ok(upgraded.layout.taxiwayelement);
  assert.deepEqual(upgraded.stands.map(stand => stand.name), ['L21']);
  assert.equal(upgraded.runways.length, 1, 'runway idents still come from Little Navmap');
  await ground.get('VHHH');
  assert.equal(calls, 1, 'layouts are cached in memory');

  const missing = await ground.get('ZZZZ');
  assert.equal(missing.navigraph.state, 'no-layout');
  assert.equal((await ground.get('NONE')).status, 'airport-missing');
});

test('an unconfigured or failing Navigraph never blocks the base map', async () => {
  const notConfigured = createGroundMap({ navigraph: { amdb: async () => { throw new NavigraphError('not-configured', 'x'); } }, readBase: base });
  assert.equal((await notConfigured.get('VHHH')).navigraph.state, 'not-configured');
  const failing = createGroundMap({ navigraph: { amdb: async () => { throw new Error('socket hang up'); } }, readBase: base });
  const result = await failing.get('VHHH');
  assert.equal(result.status, 'ready');
  assert.equal(result.navigraph.state, 'unavailable');
  assert.equal(result.navigraph.message, 'socket hang up');
});

test('runway outlines use the real width and point their bearing along the runway', () => {
  const frame = createFrame(22.3, 113.91);
  const outline = runwayOutline(frame, { widthM: 60, ends: [{ lat: 22.3, lon: 113.9 }, { lat: 22.3, lon: 113.92 }] });
  const [a, , , d] = outline.corners;
  assert.ok(Math.abs(Math.hypot(a[0] - d[0], a[1] - d[1]) / frame.unitsPerMeter - 60) < 0.01);
  assert.ok(Math.abs(outline.bearing - 90) < 0.01);
  assert.ok(Math.abs(metersPerPixel(0, 0) - 156543.03) < 0.1);
  const middle = alongLine([[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual([middle.x, middle.y, middle.length], [10, 0, 20]);
});

test('taxiway names and stand searches use chart identifiers', () => {
  assert.equal(taxiwayName('Main TWY A5'), 'A5');
  const stands = [{ name: 'L21' }, { name: 'GATE 12 A' }, { name: 'L210' }];
  assert.equal(findStand(stands, 'l21').name, 'L21');
  assert.equal(findStand(stands, '12a').name, 'GATE 12 A');
  assert.equal(findStand(stands, 'L2').name, 'L21');
  assert.equal(findStand(stands, 'Q9'), null);
  assert.equal(findStand(stands, 'Bay 12-A', { partial: false }).name, 'GATE 12 A');
  assert.equal(findStand(stands, ' stand L-21 ', { partial: false }).name, 'L21');
  assert.equal(findStand(stands, 'L2', { partial: false }), null);
  assert.equal(findStand([...stands, { name: 'STAND 12A' }], 'Bay 12A', { partial: false }), null);
});

test('labels skip overlaps and repeat the same taxiway only with spacing', () => {
  const measure = () => ({ width: 20, height: 10 });
  const placed = placeLabels([
    { text: 'A', kind: 'taxiway', x: 50, y: 50, priority: 1, spacing: 100 },
    { text: 'B', kind: 'taxiway', x: 55, y: 52, priority: 2 },
    { text: 'A', kind: 'taxiway', x: 120, y: 50, priority: 1.5, spacing: 100 },
    { text: 'A', kind: 'taxiway', x: 190, y: 50, priority: 1.5, spacing: 100 },
    { text: 'A', kind: 'taxiway', x: 230, y: 80, priority: 1.6, spacing: 100 },
    { text: '07R', kind: 'runway', x: 52, y: 50, priority: 0 },
    { text: 'off', kind: 'stand', x: -100, y: 50, priority: 4 },
  ], measure, { width: 300, height: 200 });
  // B overlaps 07R; A@50 overlaps 07R; A@190 is too close to A@120; A@230 is far enough.
  assert.deepEqual(placed.map(label => `${label.text}@${label.x}`), ['07R@52', 'A@120', 'A@230']);
  const frame = createFrame(22.3, 113.91);
  const view = fitView(frame, { minX: -1000, minY: -500, maxX: 1000, maxY: 500 }, 600, 400);
  assert.ok(view.zoom > 17 && view.zoom < 18.5);
});

test('bundled EDDM OpenStreetMap airport layout loads with terminals, aprons, taxiways and stands', async () => {
  const eddm = await readProjectLayout('EDDM');
  assert.equal(eddm?.source, 'osm');
  assert.ok(eddm.osmTimestamp);
  assert.ok(eddm.layout.apronelement?.length > 0);
  assert.ok(eddm.layout.taxiwayguidanceline?.length > 0);
  assert.ok(eddm.layout.verticalpolygonalstructure?.some(item => item.p?.plysttyp === 1));
  assert.ok(eddm.layout.parkingstandlocation?.length > 0);
  assert.equal(eddm.layout.aerodromereferencepoint?.[0]?.p?.idarpt, 'EDDM');
  // Terminal 1 Pier stands 99-108 must be present in fallback locations and covered by Ramp1 apron geometry.
  const standNames = new Set(eddm.layout.parkingstandlocation.map(item => item.p?.idstd));
  for (const ident of ['99', '100', '101A', '101B', '103', '104', '105', '106', '107', '108']) {
    assert.ok(standNames.has(ident), `EDDM.json missing fallback stand ${ident}`);
  }
  const frame = createFrame(48.35378, 11.78609);
  const pierStands = eddm.layout.parkingstandlocation
    .filter(item => ['99', '100', '101A', '101B', '103', '104', '105', '106', '107', '108'].includes(item.p?.idstd))
    .map(item => ({ name: item.p.idstd, lon: item.g.coordinates[0], lat: item.g.coordinates[1] }));
  assert.deepEqual(supplementStandAprons(frame, eddm.layout, pierStands), [], 'all EDDM Terminal 1 Pier stands must lie on mapped apron');
});

test('supplementStandAprons synthesizes buffered apron pads only for AIRAC stands outside mapped OSM aprons', () => {
  const frame = createFrame(48.355, 11.78);
  const layout = {
    apronelement: [{
      g: {
        type: 'Polygon',
        coordinates: [[[11.775, 48.354], [11.777, 48.354], [11.777, 48.357], [11.775, 48.357], [11.775, 48.354]]],
      },
    }],
  };
  const coveredStands = [{ name: '171', lat: 48.356, lon: 11.776 }];
  assert.deepEqual(supplementStandAprons(frame, layout, coveredStands), []);

  const mixedStands = [
    ...coveredStands,
    { name: '103', lat: 48.35580, lon: 11.78118 },
    { name: '104', lat: 48.35571, lon: 11.78001 },
    { name: '105', lat: 48.35562, lon: 11.77884 },
    { name: '106', lat: 48.35468, lon: 11.77908 },
    { name: '107', lat: 48.35476, lon: 11.78025 },
    { name: '108', lat: 48.35486, lon: 11.78143 },
  ];
  const pads = supplementStandAprons(frame, layout, mixedStands);
  assert.equal(pads.length, 1, 'nearby uncovered stands cluster into one coherent apron pad');
  assert.ok(pads[0].length >= 8, 'buffered hull ring should have smooth corners');
  const xs = pads[0].map(p => p[0]), ys = pads[0].map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  for (const stand of mixedStands.slice(1)) {
    const [sx, sy] = frame.toLocal(stand.lat, stand.lon);
    assert.ok(sx > minX && sx < maxX && sy > minY && sy < maxY, `stand ${stand.name} must be enclosed inside supplemental apron pad`);
  }
});

test('bundled UUEE Sheremetyevo OpenStreetMap airport layout loads with terminals, aprons, taxiways and stands', async () => {
  const uuee = await readProjectLayout('UUEE');
  assert.equal(uuee?.source, 'osm');
  assert.ok(uuee.osmTimestamp);
  assert.ok(uuee.layout.apronelement?.length > 0);
  assert.ok(uuee.layout.taxiwayguidanceline?.length > 0);
  const terminals = uuee.layout.verticalpolygonalstructure?.filter(item => item.p?.plysttyp === 1).map(item => item.p?.ident) ?? [];
  assert.ok(terminals.includes('Terminal B') && terminals.includes('Terminal C') && terminals.includes('Terminal D'));
  assert.ok(uuee.layout.parkingstandlocation?.length >= 100);
  assert.equal(uuee.layout.aerodromereferencepoint?.[0]?.p?.idarpt, 'UUEE');
});

test('bundled EFHK Helsinki-Vantaa OpenStreetMap airport layout loads with terminals, aprons, taxiways and stands', async () => {
  const efhk = await readProjectLayout('EFHK');
  assert.equal(efhk?.source, 'osm');
  assert.ok(efhk.osmTimestamp);
  assert.ok(efhk.layout.apronelement?.length > 0);
  assert.ok(efhk.layout.taxiwayguidanceline?.length >= 50);
  assert.ok(efhk.layout.verticalpolygonalstructure?.some(item => item.p?.plysttyp === 1));
  assert.ok(efhk.layout.parkingstandlocation?.length >= 100);
  assert.equal(efhk.layout.aerodromereferencepoint?.[0]?.p?.idarpt, 'EFHK');
});

test('bundled LFPG Paris Charles de Gaulle OpenStreetMap airport layout loads with terminals, aprons, taxiways and stands', async () => {
  const lfpg = await readProjectLayout('LFPG');
  assert.equal(lfpg?.source, 'osm');
  assert.ok(lfpg.osmTimestamp);
  assert.ok(lfpg.layout.apronelement?.length > 0);
  assert.ok(lfpg.layout.taxiwayguidanceline?.length >= 100);
  const terminals = lfpg.layout.verticalpolygonalstructure?.filter(item => item.p?.plysttyp === 1).map(item => item.p?.ident) ?? [];
  assert.ok(terminals.includes('Terminal 1') && terminals.includes('Terminal 2C'));
  assert.ok(lfpg.layout.parkingstandlocation?.length >= 400);
  assert.equal(lfpg.layout.aerodromereferencepoint?.[0]?.p?.idarpt, 'LFPG');
});

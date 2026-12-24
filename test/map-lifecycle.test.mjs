import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import * as traffic from '../public/vatsim-client.js';
import * as trafficDisplay from '../public/traffic-display.js';
import * as ctr from '../public/vatsim-ctr-client.js';
import * as preferences from '../public/chart-preferences.js';
import * as symbols from '../public/chart-symbology.js';
import * as projection from '../public/map-projection.js';
import { createChartPointIndex } from '../public/chart-density.js';
import { taxiwayName } from '../public/ground-model.js';

function runPageModule(name, context) {
  const source = readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
}

// Exercise the page controllers with an inert canvas and a deterministic network.
function page(name, fetch) {
  const elements = new Map();
  const element = () => ({
    dataset: {}, value: '', textContent: '', hidden: true, querySelectorAll: () => [], querySelector: () => null,
    setAttribute() {}, replaceChildren() {}, append() {},
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const updates = [];
  const controls = new Proxy({ setData: (...args) => updates.push(args) }, { get: (obj, key) => obj[key] ?? (() => {}) });
  let onView, onRadarStatus;
  const context = {
    ...traffic, ...ctr, ...preferences, ...symbols, fetch, AbortController, URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, TELEMETRY_EVENT: 'sample',
    document: { getElementById: get, createElement: element, addEventListener() {} },
    ResizeObserver: class { observe() {} }, window: { addEventListener() {} },
    currentLive: () => ({}), createGroundMap: () => controls, aircraftSymbols: {}, taxiwayName,
    createChartMap: options => { onView = options.onView; return controls; },
    createChartWeather: () => controls, createChartRadar: options => { onRadarStatus = options.onStatus; return controls; },
  };
  runPageModule(name + '-ui', context);
  get(name + '-view').hidden = false;
  return { get, onView, onRadarStatus, updates, ...context };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('provider links stay with their map while dynamic status and AIRAC stay out of the credit lines', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const chart = html.match(/<div class="chart-credit">([\s\S]*?)<\/div>/)[1];
  const ground = html.match(/<details class="gm-footer"[^>]*>([\s\S]*?)<\/details>/)[1];
  assert.match(chart, /Natural Earth/);
  assert.doesNotMatch(chart, /chart-data-state|chart-airac|role="status"/);
  assert.doesNotMatch(ground.split('</summary>')[0], /gm-detail-state|role="status"/);
  for (const url of ['https://www.rainviewer.com/', 'https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/']) {
    assert.ok(chart.includes('href="' + url + '"'), url);
  }
  for (const url of ['https://openfreemap.org/', 'https://openmaptiles.org/', 'https://www.openstreetmap.org/copyright']) {
    assert.ok(ground.includes('href="' + url + '"'), url);
  }
});

test('zoom, incomplete layers and returning to cached bounds never replace attribution with progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, pending;
  const { get, onView } = page('chart', async (url, { signal }) => {
    if (++calls === 1) return Response.json({ status: 'ready', airac: '2612', layers: {}, incomplete: ['vor'] });
    pending = signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const status = get('chart-data-state');
  let changes = 0;
  Object.defineProperty(status, 'textContent', { get: () => '', set: () => changes++ });
  onView({ west: 5 });
  t.mock.timers.tick(200);
  await flush();
  assert.equal(get('chart-airac').textContent, 'AIRAC 2612');
  onView({ west: 6 });
  t.mock.timers.tick(200);
  assert.equal(changes, 0);
  onView({ west: 5 });
  t.mock.timers.tick(500);
  await flush();
  assert.equal(pending.aborted, true);
  assert.equal(get('chart-airac').textContent, 'AIRAC 2612');
  assert.equal(calls, 2);
  assert.equal(changes, 0);
});

test('the layer warning survives retries and clears on a cache hit or valid response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { get, onView, getChartAirac } = page('chart', async url => {
    const west = new URL(url, 'http://localhost').searchParams.get('west');
    if (west === '2') throw new Error('Failed to fetch');
    if (west === '3') return Response.json({ status: 'missing' });
    return Response.json({ status: 'ready', layers: {}, airac: '2611', incomplete: [] });
  });
  const warning = get('chart-data-state');
  const load = async west => {
    onView({ west });
    t.mock.timers.tick(200);
    await flush();
  };
  await load(1);
  await load(2);
  assert.equal(warning.textContent, 'EFB service connection lost');
  assert.equal(getChartAirac(), '2611');
  onView({ west: 2 });
  assert.equal(warning.textContent, 'EFB service connection lost');
  await load(1);
  assert.equal(warning.textContent, '');
  await load(3);
  assert.match(warning.textContent, /Install Little Navmap/);
  assert.equal(get('chart-airac').textContent, '');
  await load(1);
  assert.equal(warning.textContent, '');
  assert.equal(get('chart-airac').textContent, 'AIRAC 2611');
});

test('only an actual radar source or label change writes credits, including fallback and recovery', () => {
  const { get, onRadarStatus } = page('chart', () => {});
  const radar = get('chart-radar-credit'), gfs = get('chart-gfs-credit');
  let writes = 0;
  for (const [element, key] of [[radar, 'textContent'], [radar, 'hidden'], [gfs, 'hidden']]) {
    let value = element[key];
    Object.defineProperty(element, key, { get: () => value, set: next => { writes++; value = next; } });
  }
  const rain = { enabled: true, mode: 'rainviewer', label: 'Radar © RainViewer' };
  onRadarStatus(rain);
  const initial = writes;
  for (let i = 0; i < 50; i++) onRadarStatus(rain);
  assert.equal(writes, initial);
  assert.equal(radar.textContent, rain.label);
  assert.ok(!radar.hidden && gfs.hidden);
  onRadarStatus({ enabled: true, mode: 'gfs' });
  assert.ok(radar.hidden && !gfs.hidden);
  onRadarStatus(rain);
  assert.ok(!radar.hidden && gfs.hidden);
  onRadarStatus({ enabled: false, mode: 'off' });
  assert.ok(radar.hidden && gfs.hidden);
});

test('an airport with no moving traffic polls once on entry, stops when hidden and resumes on return', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let polls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('/api/vatsim/traffic?')) {
      polls++;
      return Response.json({ pilots: [], updatedAt: Date.now() });
    }
    if (url === '/api/flight-track') return Response.json({ version: 1, segments: [] });
    return Response.json({ status: 'ready', airport: { lat: 50, lon: 9 }, runways: [], stands: [] });
  });
  const { get, refreshGround, suspendGround } = page('ground', fetch);
  refreshGround({ icao: 'TEST' });
  await flush();
  assert.equal(polls, 1);
  get('ground-view').hidden = true;
  suspendGround();
  t.mock.timers.tick(31_000);
  assert.equal(polls, 1);
  get('ground-view').hidden = false;
  refreshGround();
  await flush();
  assert.equal(polls, 2);
  suspendGround();
});

test('airport detail appears after the basic map and cannot overwrite a newer airport or a hidden page', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const pending = [];
  const { get, refreshGround, suspendGround, updates } = page('ground', async (url, { signal }) => {
    if (url === '/api/flight-track') return Response.json({ version: 1, segments: [] });
    const icao = new URL(url, 'http://localhost').searchParams.get('icao');
    if (url.includes('detail=1')) return new Promise(resolve => pending.push({
      signal, deliver: () => resolve(Response.json({ icao, airac: 'TEST', layout: {
        taxiwayguidanceline: [{ p: { idlin: 'A12' } }],
      } })),
    }));
    return Response.json({ icao, status: 'ready', airac: 'TEST', detailAvailable: true,
      airport: { icao, lat: 50, lon: 9 }, runways: [], stands: [{ name: 'A' }], standSource: 'littlenavmap' });
  });
  refreshGround({ icao: 'TEST' });
  await flush();
  assert.equal(updates.at(-1)[0].icao, 'TEST');
  assert.equal(updates.at(-1)[0].layout, undefined);
  t.mock.timers.tick(501);
  assert.equal(get('gm-detail-state').hidden, false);
  assert.equal(get('gm-attribution').textContent, 'Little Navmap');
  assert.equal(get('gm-source').textContent, 'Little Navmap AIRAC TEST');
  assert.equal(get('gm-taxi-source').textContent, '—');
  assert.equal(get('gm-stand-source').textContent, 'Little Navmap');
  get('gm-info').open = true;
  refreshGround({ icao: 'EGAA' });
  assert.equal(get('gm-info').open, false);
  assert.equal(get('gm-detail-state').hidden, true);
  await flush();
  assert.equal(pending[0].signal.aborted, true);
  pending[0].deliver();
  await flush();
  assert.equal(updates.at(-1)[0].icao, 'EGAA');
  get('ground-view').hidden = true;
  suspendGround();
  pending[1].deliver();
  await flush();
  assert.equal(updates.at(-1)[0].layout, undefined);
  get('ground-view').hidden = false;
  refreshGround();
  pending[2].deliver();
  await flush();
  assert.ok(updates.at(-1)[1].preserveView);
  assert.equal(updates.at(-1)[0].stands[0].name, 'A');
  assert.equal(get('gm-tile-credit').hidden, false);
  assert.equal(get('gm-attribution').textContent, '© OpenStreetMap · © OpenMapTiles');
  assert.equal(get('gm-taxi-source').textContent, 'OpenStreetMap');
  assert.equal(get('gm-stand-source').textContent, 'Little Navmap');
  suspendGround();
});

test('airport source details distinguish bundled stands from missing data and reset on airport change', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, refreshGround, suspendGround } = page('ground', async url => {
    if (url === '/api/flight-track') return Response.json({ version: 1, segments: [] });
    const icao = new URL(url, 'http://localhost').searchParams.get('icao');
    const bundled = icao === 'TEST';
    return Response.json({ icao, status: 'ready', airport: { icao, lat: 50, lon: 9, name: 'Test' },
      airac: '2611', layout: bundled ? { taxiwayguidanceline: [{ p: {} }] } : null,
      layoutSource: bundled ? 'osm' : null, stands: bundled ? [{ name: 'P1' }] : [],
      standSource: bundled ? 'osm' : 'littlenavmap' });
  });
  refreshGround({ icao: 'TEST' });
  await flush();
  assert.equal(get('gm-attribution').textContent, '© OpenStreetMap contributors');
  assert.equal(get('gm-taxi-source').textContent, '—');
  assert.equal(get('gm-stand-source').textContent, 'OpenStreetMap');
  assert.equal(get('gm-tile-credit').hidden, true);
  assert.equal(get('gm-osm-credit').hidden, false);
  refreshGround({ icao: 'NEXT' });
  await flush();
  assert.equal(get('gm-attribution').textContent, 'Little Navmap');
  assert.equal(get('gm-source').textContent, 'Little Navmap AIRAC 2611');
  assert.equal(get('gm-osm-credit').hidden, true);
  assert.equal(get('gm-stand-source').textContent, '—');
  suspendGround();
});

test('selecting a VATSIM arrow follows the same aircraft through updates and clears a lost target', () => {
  let gestures, inspected, targets, bearing;
  const context = {
    ...symbols, ...projection, ...traffic, ...trafficDisplay, createChartPointIndex, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => () => {},
    bindMapGestures: (_, callbacks) => { gestures = callbacks; return { finish() {} }; },
    paletteFor: () => ({}),
    paintTraffic: (_, items, options) => { targets = items; bearing = options.bearing; },
  };
  runPageModule('chart-map', context);
  const ctx = new Proxy({}, { get: (obj, key) => obj[key] ?? (() => {}) });
  const map = context.createChartMap({
    box: { clientWidth: 1024, clientHeight: 672 }, panel: { dataset: {} }, canvas: { getContext: () => ctx },
    scale: { style: { setProperty() {} } }, onView() {}, onInspect: value => { inspected = value; },
  });
  const pilot = { cid: 10, callsign: 'ANA218', lon: 0, lat: 0, groundspeed: 450, altitude: 35000, heading: 90 };
  gestures.drawView({ lon: 0, lat: 0, zoom: 4 });
  map.setTraffic([pilot]);
  assert.equal(targets[0].label, undefined);
  gestures.onTap(512, 336);
  assert.equal(inspected.ident, pilot.callsign);
  assert.equal(targets[0].selected, true);
  assert.equal(targets[0].label.primary, 'ANA218');
  assert.equal(targets[0].label.aircraft, undefined);
  map.setTraffic([{ ...pilot, aircraft: 'B77W' }]);
  assert.equal(inspected.meta.aircraft, 'B77W');
  map.setTraffic([{ ...pilot, lon: 1, altitude: 36000, aircraft: 'B77W' }]);
  assert.equal(targets[0].label.altitude, undefined);
  assert.equal(inspected.meta.altitude, 36000);
  assert.equal(inspected.lon, 1);
  assert.ok(targets[0].x > 512);
  map.setAircraft({ lat: 0, lon: -5, heading: 90 });
  map.setHeadingUp(true);
  assert.equal(bearing, 90);
  assert.equal(targets[0].x, 512);
  assert.ok(targets[0].y < 336);
  assert.equal(targets[0].selected, true);
  gestures.onTap(targets[0].x, targets[0].y);
  assert.equal(inspected.ident, pilot.callsign);
  map.setTraffic([{ ...pilot, altitude: 20, groundspeed: 20 }]);
  assert.equal(inspected, null);
  assert.equal(targets.length, 0);
  gestures.onTap(512, 336);
  assert.equal(inspected, null);
  map.setTraffic([pilot]);
  gestures.onTap(512, 336);
  assert.equal(inspected.ident, pilot.callsign);
  map.setTraffic([{ ...pilot, cid: 11 }]);
  assert.equal(inspected, null);
  assert.equal(targets[0].selected, false);
  map.setTraffic([]);
  gestures.onTap(512, 336);
  assert.equal(inspected, null);
});

test('airspace paths survive traffic redraws, retain hit testing and invalidate on view or data changes', () => {
  let gestures, inspected, outlines = 0;
  const context = {
    ...symbols, ...projection, createChartPointIndex, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() { outlines++; } },
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => () => {},
    bindMapGestures: (_, callbacks) => { gestures = callbacks; return { finish() {} }; },
  };
  runPageModule('chart-map', context);
  const ctx = new Proxy({ measureText: () => ({ width: 50 }) }, { get: (obj, key) => obj[key] ?? (() => {}) });
  const box = { clientWidth: 1024, clientHeight: 672 };
  const map = context.createChartMap({
    box, panel: { dataset: {} }, canvas: { getContext: () => ctx },
    scale: { style: { setProperty() {} } }, onView() {}, onInspect: value => { inspected = value; },
  });
  const ring = [[179, -1], [-179, -1], [-179, 1], [179, 1]];
  const layer = new Set(['fir']);
  gestures.drawView({ lat: 0, lon: 180, zoom: 6 });
  map.setLayers({ fir: [['TEST', 'FIR', ring]] }, layer);
  map.setTraffic([]);
  gestures.onTap(512, 336);
  assert.equal(inspected.name, 'TEST');
  assert.equal(outlines, 1);
  map.zoom(1);
  box.clientWidth = 800;
  map.draw();
  assert.equal(outlines, 3);
  gestures.onTap(400, 336);
  assert.equal(inspected.name, 'TEST');
  gestures.drawView({ lat: 0, lon: 170, zoom: 7 });
  gestures.onTap(400, 336);
  assert.equal(inspected, null);
  map.setLayers({ fir: [['NEW', 'FIR', ring.map(([x, y]) => [x - 10, y])]] }, layer);
  gestures.onTap(400, 336);
  assert.equal(inspected.name, 'NEW');
  assert.equal(outlines, 5);
});

test('SID, STAR and transition speed and altitude labels share the fix zoom gate without hiding inspection data', () => {
  let gestures, inspected;
  const context = {
    ...symbols, ...projection, createChartPointIndex, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => () => {},
    bindMapGestures: (_, callbacks) => { gestures = callbacks; return { finish() {} }; },
  };
  runPageModule('chart-map', context);
  const text = [];
  const ctx = new Proxy({
    measureText: value => ({ width: value.length * 6 }),
    fillText: value => text.push(value),
    clearRect: () => { text.length = 0; },
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  const map = context.createChartMap({
    box: { clientWidth: 1024, clientHeight: 672 }, panel: { dataset: {} }, canvas: { getContext: () => ctx },
    scale: { style: { setProperty() {} } }, onView() {}, onInspect: value => { inspected = value; },
  });
  map.setRoute([], {
    departure: { paths: [
      { kind: 'sid', legs: [{ ident: 'DEP', at: [0, 0], altitude: ['B', 8000, 6000], speed: ['-', 220] }] },
      { kind: 'transition', legs: [{ ident: 'EXIT', at: [-2, 0], speed: ['+', 200] }] },
    ] },
    arrival: { paths: [
      { kind: 'star', legs: [{ ident: 'ARR', at: [2, 0], altitude: ['-', 9000, 0] }] },
      { kind: 'approach-transition', legs: [{ ident: 'VIAA', at: [0, 2], altitude: ['+', 3000, 0], speed: ['-', 190] }] },
      { kind: 'approach', legs: [{ ident: 'ALLIE', at: [0, -2], altitude: ['@', 1500, 0], speed: [null, 160] }] },
    ] },
  });
  for (const [preset, threshold] of [['high', 7], ['vfr', 7], ['terminal', 6.4], ['low', 6.4]]) {
    map.setPreset(preset);
    for (const zoom of [threshold - .01, threshold, threshold - .01]) {
      gestures.drawView({ lat: 0, lon: 0, zoom });
      assert.deepEqual(text.filter(t => ['DEP', 'EXIT', 'ARR', 'VIAA', 'ALLIE'].includes(t)).sort(), ['ALLIE', 'ARR', 'DEP', 'EXIT', 'VIAA']);
      const limits = text.filter(t => /\d/.test(t)).sort();
      assert.deepEqual(limits, zoom >= threshold
        ? ['1500', '3000', '6000', '8000', '9000', 'AT 160 KT', 'MAX 190 KT', 'MAX 220 KT', 'MIN 200 KT']
        : []);
    }
    gestures.onTap(512, 336);
    assert.deepEqual(Array.from(inspected.meta.limits), ['6000A ft', '8000B ft', '220B kt']);
  }
});

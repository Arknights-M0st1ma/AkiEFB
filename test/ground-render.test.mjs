import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import * as ground from '../public/ground-model.js';
import * as projection from '../public/map-projection.js';
import { DARK, LIGHT, paletteFor } from '../public/map-palette.js';
import { classifyAirportTraffic, paintTraffic, trafficColorsFor, trafficKey, trafficTagAt, trafficTargets } from '../public/traffic-display.js';

function groundPage(callbacks = {}) {
  const size = { width: 1024, height: 672 };
  const dataset = {};
  const draws = { paths: 0, copies: 0, reuses: 0, text: [], rotations: [] };
  const ctx = new Proxy({
    rotate(angle) { draws.rotations.push(angle); },
    setTransform(a, b, c, d, e, f) { if (a !== 1 || b) draws.matrix = [a, b, c, d, e, f]; },
    fill(path) { if (path && this.fillStyle === paletteFor(dataset.themeTone).apron) draws.paths++; },
    drawImage() { draws.reuses++; },
    fillText(text) { draws.text.push([text, this.fillStyle]); },
    measureText: () => ({ width: 20 }),
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  let gestures, buffer, resize;
  let now = 0, turn;
  const tick = () => { const fn = turn; turn = null; now += 40; fn?.(now); };
  const context = {
    ...ground, ...projection, paletteFor, window: { devicePixelRatio: 1 },
    performance: { now: () => now },
    requestAnimationFrame(fn) { turn = fn; return 1; },
    cancelAnimationFrame() { turn = null; },
    trafficKey, trafficTagAt, trafficTargets,
    paintTraffic(_ctx, targets, options) { draws.obstacles = options.obstacles; draws.targets = targets; draws.bearing = options.bearing; },
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} },
    document: {
      documentElement: { dataset }, fonts: { ready: Promise.resolve() }, addEventListener() {},
      createElement() {
        return buffer = { addEventListener() {}, getContext: () => ({ drawImage() { draws.copies++; } }) };
      },
    },
    bindMapGestures: (_, handlers) => { gestures = handlers; return { finish() {} }; },
  };
  const source = readFileSync(new URL('../public/ground-map.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  const map = context.createGroundMap({ box: { getBoundingClientRect: () => size }, canvas: { getContext: () => ctx }, ...callbacks });
  return { map, size, dataset, draws, buffer: () => buffer, resize, tick, ...gestures };
}

const apron = { g: { type: 'Polygon', coordinates: [[[9, 50], [9.01, 50], [9.01, 50.01], [9, 50]]] } };
function airport(icao = 'TEST') {
  return { icao, airport: { lat: 50, lon: 9 }, stands: [{ name: 'A1', lat: 50, lon: 9 }], layout: { apronelement: [apron] } };
}

test('airport follow preserves a dragged offset and manual range through telemetry, layout and viewport changes', () => {
  const states = [];
  const { map, size, getView, onStart, drawView, settled, resize } = groundPage({ onFollow: (...args) => states.push(args) });
  let plane = { lat: 50, lon: 9 };
  map.setData(airport());
  map.setAircraft(plane);
  map.follow(true);
  function drag(dx, dy) {
    const { lat, lon, zoom } = getView();
    const p = projection.project(lat, lon, zoom);
    onStart();
    drawView({ ...projection.unproject(p.x - dx, p.y - dy, zoom), zoom });
    settled();
  }
  function checkOffset(x, y) {
    const { lat, lon, zoom } = getView();
    const p = projection.project(plane.lat, plane.lon, zoom);
    const c = projection.project(lat, lon, zoom);
    assert.ok(Math.abs(p.x - c.x - x) < .01 && Math.abs(p.y - c.y - y) < .01);
  }
  drag(size.width / 4, -size.height / 4);
  assert.deepEqual(states.at(-1), [true, true]);
  map.zoomBy(-4);
  const range = getView().zoom;
  map.setData(airport(), { preserveView: true });
  map.focusStand('A1', { focus: false });
  map.setAircraft(plane = { lat: 50.002, lon: 9.002 });
  size.width = 720;
  resize();
  checkOffset(180, -size.height / 4);
  assert.equal(getView().zoom, range);
  map.recenter();
  checkOffset(0, 0);
  assert.equal(getView().zoom, 16.5);
  assert.deepEqual(states.at(-1), [true, false]);
  drag(400, 0);
  assert.deepEqual(states.at(-1), [false, false]);
  map.recenter();
  map.focusStand('A1');
  assert.equal(map.following, false);
  map.recenter();
  map.fit();
  assert.equal(map.following, false);
});

test('heading up rotates the airport, keeps signs upright and hits projected stands and traffic in all themes', () => {
  for (const tone of [undefined, 'day', 'night']) {
    let stand, pilot;
    const { map, size, draws, dataset, getView, onTap } = groundPage({
      onStand: value => { stand = value; }, onInspect: value => { pilot = value; },
    });
    dataset.themeTone = tone;
    const data = airport();
    data.stands = [{ name: 'A1', lat: 50, lon: 9.002 }];
    data.runways = [{ ends: [{ ident: '09', lon: 8.997, lat: 50.001 }, { ident: '27', lon: 9.003, lat: 50.001 }] }];
    map.setData(data);
    map.setAircraft({ lat: 50, lon: 9, headingTrue: 90, track: 180 });
    map.recenter();
    map.redraw();
    map.redraw();
    const reuses = draws.reuses;
    draws.rotations.length = 0;
    map.setHeadingUp(true);
    assert.equal(draws.reuses, reuses, 'the cached north-up raster is invalid at 90°');
    const [a, b, c, d, e, f] = draws.matrix;
    assert.ok(Math.abs(a) < .001 && Math.abs(d) < .001 && b < 0 && c > 0);
    assert.ok(Math.abs(e - size.width / 2) < .001 && Math.abs(f - size.height / 2) < .001);
    const traffic = { cid: 1, callsign: 'TEST1', lat: 50, lon: 8.998, groundspeed: 10, heading: 180 };
    map.setTraffic([traffic]);
    assert.equal(draws.bearing, 90);
    const [target] = draws.targets;
    assert.ok(Math.abs(target.x - size.width / 2) < .01 && target.y > size.height / 2);
    const sign = draws.obstacles.find(o => o.kind === 'stand');
    assert.ok(sign.y1 < size.height / 2 && sign.x0 < size.width / 2 && sign.x1 > size.width / 2);
    const runways = draws.obstacles.filter(o => o.kind === 'runway');
    assert.equal(runways.length, 2);
    assert.ok(runways[0].y0 > runways[1].y1 && Math.abs(runways[0].x0 - runways[1].x0) < .01);
    assert.equal(draws.rotations.length, 0, 'heading-up labels and ownship are painted without rotation');
    onTap(target.x, target.y);
    assert.equal(pilot, traffic);
    onTap((sign.x0 + sign.x1) / 2, (sign.y0 + sign.y1) / 2);
    assert.equal(stand, data.stands[0]);
    assert.equal(map.following, false);
    assert.equal(getView().lon, stand.lon);
  }
});

test('heading follows the short arc, holds the screen offset and falls back only while heading is unavailable', () => {
  const changes = [];
  const { map, getBearing, getView, onStart, drawView, settled, tick } = groundPage({
    onHeading: (...args) => changes.push(args),
  });
  const position = { lat: 50, lon: 9 };
  const heading = headingTrue => map.setAircraft({ ...position, headingTrue });
  map.setData(airport());
  map.setHeadingUp(true);
  assert.deepEqual(changes.at(-1), [true, false]);
  heading(359);
  map.recenter();
  assert.equal(getBearing(), 359);
  const { zoom } = getView();
  const p = projection.project(position.lat, position.lon, zoom);
  const [dx, dy] = projection.mapRotation(359).fromScreen(120, -80);
  onStart();
  drawView({ ...projection.unproject(p.x - dx, p.y - dy, zoom), zoom });
  settled();
  heading(1);
  tick();
  assert.ok(getBearing() > 359 && getBearing() < 360);
  for (const bearing of [1, 90, 180, 0]) {
    heading(bearing);
    for (let i = 0; i < 30; i++) tick();
    assert.equal(getBearing(), bearing);
    const c = projection.project(getView().lat, getView().lon, zoom);
    const [x, y] = projection.mapRotation(bearing).toScreen(p.x - c.x, p.y - c.y);
    assert.ok(Math.abs(x - 120) < .01 && Math.abs(y + 80) < .01);
  }
  assert.deepEqual(changes, [[true, false], [true, true]]);
  heading(45);
  tick();
  map.setAircraft(null);
  for (const invalid of [null, -1, 380, NaN]) {
    heading(invalid);
    assert.equal(getBearing(), 0);
  }
  assert.deepEqual(changes.at(-1), [true, false]);
  heading(90);
  assert.equal(getBearing(), 90);
  map.setHeadingUp(false);
  assert.equal(getBearing(), 0);
  assert.deepEqual(changes.at(-1), [false, false]);
});

test('airport signs keep runway, taxiway and stand labels distinct, with their measured bounds reserved for traffic', () => {
  const { map, draws, dataset, size } = groundPage();
  const data = airport();
  data.layout.taxiwayguidanceline = [{ p: { idlin: 'TWY M1' },
    g: { type: 'LineString', coordinates: [[9, 50.003], [9.01, 50.003]] } }];
  data.runways = [{ widthM: 45, ends: [
    { ident: '09L', lon: 9, lat: 50.006 }, { ident: '27R', lon: 9.01, lat: 50.006 },
  ] }];
  map.setData(data);
  for (const tone of [undefined, 'day', 'night']) {
    dataset.themeTone = tone;
    draws.text = [];
    map.setTraffic([{ lat: 50, lon: 9 }]);
    const palette = paletteFor(tone);
    assert.deepEqual(Object.fromEntries(draws.text), {
      '09L': palette.labelRunway, '27R': palette.labelRunway, M1: palette.labelTaxiway, A1: palette.labelStand,
    });
    const signs = draws.obstacles.filter(box => box.kind);
    assert.deepEqual(Array.from(signs, box => box.kind), ['runway', 'runway', 'taxiway', 'stand']);
    for (const box of signs) {
      assert.ok(box.x0 > 0 && box.y0 > 0 && box.x1 < size.width && box.y1 < size.height);
      assert.ok(box.x1 - box.x0 > 20 && box.y1 - box.y0 > 11);
    }
  }
  map.focusStand('A1');
  assert.equal(draws.obstacles[0].kind, 'selected');
});

test('panning a taxiway sign across the viewport edge never displays a partial designator', () => {
  const { map, size, draws, getView, drawView } = groundPage();
  const data = airport();
  data.layout.taxiwayguidanceline = [{ p: { idlin: 'TWY A12' },
    g: { type: 'LineString', coordinates: [[9, 50.003], [9.01, 50.003]] } }];
  map.setData(data);
  assert.ok(draws.text.some(([text]) => text === 'A12'));
  const frame = ground.createFrame(50, 9);
  const [x, y] = frame.toLocal(50.003, 9.005);
  const { zoom } = getView();
  const scale = 2 ** (zoom - ground.REF_ZOOM);
  draws.text = [];
  drawView({ ...frame.toGeo(x + (size.width / 2 - 1) / scale, y), zoom });
  assert.ok(!draws.text.some(([text]) => text === 'A12'));
});

test('airport surfaces are reused only at the same view, size, theme and layout', () => {
  const { map, draws, size, dataset, buffer } = groundPage();
  map.setData(airport());
  map.focusStand('');
  assert.equal(draws.paths, 1, 'no redundant redraw when no stand is selected');
  map.setTraffic([]);
  map.setAircraft({ lat: 50, lon: 9, label: 'OWN' });
  assert.deepEqual([draws.paths, draws.copies, draws.reuses], [2, 1, 1]);
  assert.ok(draws.text.some(([text]) => text === 'OWN'), 'dynamic aircraft still drawn');
  map.zoomBy(1);
  map.setTraffic([]);
  map.redraw();
  assert.deepEqual([draws.paths, draws.copies, draws.reuses], [4, 2, 2]);
  dataset.themeTone = 'day';
  map.redraw();
  map.redraw();
  const old = buffer();
  size.width = 900;
  map.redraw();
  assert.equal(old.width, 0);
  assert.deepEqual([draws.paths, draws.copies, draws.reuses], [7, 3, 2]);
  map.redraw();
  map.setData(airport(), { preserveView: true });
  assert.equal(draws.paths, 9);
  map.follow(true);
  for (let i = 1; i <= 5; i++) map.setAircraft({ lat: 50 + i / 100000, lon: 9 });
  assert.equal(draws.copies, 4, 'continuous follow does not take snapshots');
  map.redraw();
  size.width = 0;
  map.redraw();
  assert.equal(buffer().width, 0, 'hidden map releases the buffer');
});

test('large canvases and plain runway maps do not allocate an airport raster cache', () => {
  const { map, size, buffer } = groundPage();
  map.setData({ ...airport(), layout: null });
  map.redraw();
  size.width = 3000; size.height = 2000;
  map.setData(airport());
  map.redraw();
  assert.equal(buffer(), undefined);
});

test('late airport detail keeps zoom, stand, touchdown and follow for the same airport only', () => {
  const { map, draws, getView } = groundPage();
  const refresh = () => map.setData(airport(), { preserveView: true });
  map.setData({ ...airport(), layout: null });
  map.focusStand('A1');
  map.zoomBy(.5);
  const focused = getView();
  draws.text = [];
  refresh();
  assert.deepEqual(getView(), focused);
  assert.ok(draws.text.some(([text, color]) => text === 'A1' && color === paletteFor().labelSelected));
  map.focusTouchdown({ lat: 50.001, lon: 9.001 });
  draws.text = [];
  refresh();
  assert.ok(draws.text.some(([text]) => text === 'TD'));
  map.setAircraft({ lat: 50, lon: 9 });
  map.follow(true);
  refresh();
  assert.equal(map.following, true);
  map.setAircraft({ lat: 50.002, lon: 9.002 });
  assert.equal(getView().lat, 50.002);
  draws.text = [];
  map.setData(airport('NEXT'), { preserveView: true });
  assert.equal(map.following, false);
  assert.notEqual(getView().lat, 50.002);
  assert.ok(!draws.text.some(([text]) => text === 'TD'));
});

test('OSM layouts draw supplemental apron geometry for uncovered AIRAC stands and prioritize stand numbers over apron labels', () => {
  const { map, draws, dataset } = groundPage();
  const data = {
    icao: 'EDDM',
    airport: { lat: 48.3555, lon: 11.7805 },
    layoutSource: 'osm',
    stands: [
      { name: '101A', lat: 48.35729, lon: 11.78282 },
      { name: '103', lat: 48.35580, lon: 11.78118 },
      { name: '104', lat: 48.35571, lon: 11.78001 },
      { name: '105', lat: 48.35562, lon: 11.77884 },
    ],
    layout: {
      // Only a small apron around 101A with label "Ramp1" directly on top of 101A; stands 103-105 are outside it.
      apronelement: [{
        p: { idapron: 'Ramp1' },
        a: [11.78282, 48.35729],
        g: { type: 'Polygon', coordinates: [[[11.782, 48.3568], [11.7834, 48.3568], [11.7834, 48.3578], [11.782, 48.3578], [11.782, 48.3568]]] },
      }],
    },
  };
  map.setData(data);
  for (const tone of [undefined, 'day', 'night']) {
    dataset.themeTone = tone;
    draws.text = [];
    draws.paths = 0;
    map.redraw();
    assert.equal(draws.paths, 1, 'supplemental apron pads merge cleanly into the single apron draw group');
    const labels = new Set(draws.text.map(([text]) => text));
    assert.ok(labels.has('101A'), 'stand 101A must not be hidden by overlapping apron label Ramp1');
    assert.ok(labels.has('103') && labels.has('104') && labels.has('105'), 'new pier stands 103-105 must render');
  }
});

test('AIRPORT MAP classifies departure, arrival and other traffic and resolves distinct palette colors across themes', () => {
  assert.equal(classifyAirportTraffic({ departure: 'eddm', arrival: 'kjfk', groundspeed: 12 }, 'EDDM'), 'departure');
  assert.equal(classifyAirportTraffic({ departure: 'vhhh', arrival: 'EDDM', groundspeed: 140, altitude: 2200 }, 'EDDM'), 'arrival');
  assert.equal(classifyAirportTraffic({ departure: 'EGLL', arrival: 'LOWW', groundspeed: 450, altitude: 36000 }, 'EDDM'), 'other');
  assert.equal(classifyAirportTraffic({ departure: '', arrival: '', groundspeed: 0 }, 'EDDM'), 'other');
  assert.equal(classifyAirportTraffic({ departure: 'EDDM', arrival: 'EDDM', groundspeed: 5, altitude: 1490 }, 'EDDM', { groundElevationFt: 1487 }), 'departure');
  assert.equal(classifyAirportTraffic({ departure: 'EDDM', arrival: 'EDDM', groundspeed: 130, altitude: 3200, verticalSpeedFpm: -700 }, 'EDDM', { groundElevationFt: 1487 }), 'arrival');
  assert.equal(classifyAirportTraffic({ departure: 'EDDM', arrival: 'KJFK' }, ''), 'other');

  for (const tone of [undefined, 'day', 'night']) {
    const palette = paletteFor(tone);
    const dep = trafficColorsFor('departure', palette);
    const arr = trafficColorsFor('arrival', palette);
    const other = trafficColorsFor('other', palette);
    const enroute = trafficColorsFor(null, palette);
    assert.equal(enroute.body, palette.trafficBody);
    assert.equal(new Set([dep.body, arr.body, other.body]).size, 3, `tone ${tone ?? 'original'} must have 3 distinct traffic colors`);
    assert.equal(new Set([dep.edge, arr.edge, other.edge]).size, 3, `tone ${tone ?? 'original'} must have 3 distinct label border colors`);
    assert.notEqual(dep.body, palette.aircraftBody, 'departure traffic must stay distinct from ownship');
  }

  // Verify paintTraffic applies per-role chevron fill and callsign text colors on AIRPORT MAP.
  const pilots = [
    { cid: 1, callsign: 'DLH410', aircraft: 'A359', departure: 'EDDM', arrival: 'KJFK', lat: 48.355, lon: 11.78, heading: 80, groundspeed: 15, altitude: 1490 },
    { cid: 2, callsign: 'CPA300', aircraft: 'B77W', departure: 'VHHH', arrival: 'EDDM', lat: 48.356, lon: 11.79, heading: 260, groundspeed: 120, altitude: 1800 },
    { cid: 3, callsign: 'N123AB', aircraft: 'C172', departure: '', arrival: '', lat: 48.354, lon: 11.77, heading: 180, groundspeed: 10, altitude: 1490 },
  ];
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = class { constructor(d) { this.d = d; } };
  try {
    for (const tone of [undefined, 'day', 'night']) {
      const palette = paletteFor(tone);
      const fills = [];
      const rotations = [];
      const texts = new Map();
      const ctx = new Proxy({
        rotate(angle) { rotations.push(angle); },
        fill(p) { if (p?.d) fills.push(this.fillStyle); },
        fillText(text) { if (!texts.has(text)) texts.set(text, this.fillStyle); },
        measureText: t => ({ width: t.length * 6 }),
      }, { get: (o, k) => o[k] ?? (() => {}) });
      const opts = {
        project: (lon, lat) => [200 + (lon - 11.77) * 20000, 200 + (48.36 - lat) * 20000],
        width: 900, height: 600, zoom: 16, surface: true, bearing: 90, airportIcao: 'EDDM', groundElevationFt: 1487,
      };
      const targets = trafficTargets(pilots, opts);
      assert.deepEqual(
        Object.fromEntries(targets.map(t => [t.pilot.callsign, t.role])),
        { DLH410: 'departure', CPA300: 'arrival', N123AB: 'other' },
      );
      paintTraffic(ctx, targets, opts, palette);
      assert.deepEqual(rotations, [...targets].reverse().map(({ pilot }) => (pilot.heading - 90) * Math.PI / 180));
      assert.ok(fills.includes(palette.trafficDepBody), 'departure chevron painted with DEP color');
      assert.ok(fills.includes(palette.trafficArrBody), 'arrival chevron painted with ARR color');
      assert.ok(fills.includes(palette.trafficOtherBody), 'other chevron painted with OTHER color');
      assert.equal(texts.get('DLH410'), palette.labelTrafficDep);
      assert.equal(texts.get('CPA300'), palette.labelTrafficArr);
      assert.equal(texts.get('N123AB'), palette.labelTrafficOther);
    }
  } finally {
    if (prevPath2D === undefined) delete globalThis.Path2D;
    else globalThis.Path2D = prevPath2D;
  }
});

test('AIRPORT MAP bottom-right traffic legend is scoped to #ground-view and matches theme tokens', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const styleCss = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const themeCss = readFileSync(new URL('../public/airline-theme.css', import.meta.url), 'utf8');
  const groundSection = html.match(/<section id="ground-view"[\s\S]*?<\/section>/u)?.[0] ?? '';
  assert.match(groundSection, /id="gm-traffic-legend"[^>]*hidden/u, 'legend must live inside #ground-view so ENROUTE hides it');
  assert.match(groundSection, /data-role="departure"[\s\S]*?DEP/u);
  assert.match(groundSection, /data-role="arrival"[\s\S]*?ARR/u);
  assert.match(groundSection, /data-role="other"[\s\S]*?OTHER/u);
  assert.match(styleCss, /\.gm-traffic-legend\{[^}]*--gm-traffic-dep:#38d9ff[^}]*--gm-traffic-arr:#ffb347[^}]*--gm-traffic-other:#9fb0c2/u);
  assert.equal(DARK.trafficDepBody, '#38d9ff');
  assert.equal(DARK.trafficArrBody, '#ffb347');
  assert.equal(DARK.trafficOtherBody, '#9fb0c2');
  assert.match(themeCss, /\[data-airline-theme\]\[data-theme-tone="day"\]\s+\.gm-traffic-legend\s*\{[^}]*--gm-traffic-dep:\s*#0284c7[^}]*--gm-traffic-arr:\s*#d97706[^}]*--gm-traffic-other:\s*#64748b/u);
  assert.equal(LIGHT.trafficDepBody, '#0284c7');
  assert.equal(LIGHT.trafficArrBody, '#d97706');
  assert.equal(LIGHT.trafficOtherBody, '#64748b');
});

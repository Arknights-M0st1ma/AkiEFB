import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import * as ground from '../public/ground-model.js';
import { paletteFor } from '../public/map-palette.js';

function groundPage() {
  const size = { width: 1024, height: 672 };
  const dataset = {};
  const draws = { paths: 0, copies: 0, reuses: 0, text: [] };
  const ctx = new Proxy({
    fill(path) { if (path && this.fillStyle === paletteFor(dataset.themeTone).apron) draws.paths++; },
    drawImage() { draws.reuses++; },
    fillText(text) { draws.text.push([text, this.fillStyle]); },
    measureText: () => ({ width: 20 }),
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  let gestures, buffer;
  const context = {
    ...ground, paletteFor, window: { devicePixelRatio: 1 },
    trafficTargets: () => [],
    paintTraffic(_ctx, _targets, options) { draws.obstacles = options.obstacles; },
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { observe() {} },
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
  const map = context.createGroundMap({ box: { getBoundingClientRect: () => size }, canvas: { getContext: () => ctx } });
  return { map, size, dataset, draws, buffer: () => buffer, getView: gestures.getView, drawView: gestures.drawView };
}

const apron = { g: { type: 'Polygon', coordinates: [[[9, 50], [9.01, 50], [9.01, 50.01], [9, 50]]] } };
function airport(icao = 'TEST') {
  return { icao, airport: { lat: 50, lon: 9 }, stands: [{ name: 'A1', lat: 50, lon: 9 }], layout: { apronelement: [apron] } };
}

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

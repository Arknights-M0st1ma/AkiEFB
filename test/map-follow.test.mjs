import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { chartProgress } from '../public/chart-waypoints.js';
import * as projection from '../public/map-projection.js';
import * as flight from '../public/chart-flight.js';
import * as symbols from '../public/chart-symbology.js';
import { createChartPointIndex } from '../public/chart-density.js';
import { routeProgress } from '../public/route-progress.js';

function chart(callbacks = {}) {
  const events = {}, frames = new Map(), states = [];
  const draws = { labels: new Map(), headings: [], layers: [] };
  let now = 0, serial = 0, settle, resize;
  const scene = { style: {}, classList: { add() {}, remove() {} } };
  const box = {
    clientWidth: 1000, clientHeight: 700, querySelector: () => scene,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: box.clientWidth, height: box.clientHeight }),
    addEventListener(type, fn) { events[type] = fn; }, hasPointerCapture: () => true,
  };
  const context = {
    ...projection, chartProgress, ...flight, ...symbols, createChartPointIndex, routeProgress, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} arc() {} },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => (...args) => { draws.basemap = args; },
    performance: { now: () => now },
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { settle = fn; }, clearTimeout() {},
  };
  for (const name of ['map-gestures', 'chart-map']) {
    const source = readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8');
    runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  }
  let angle = 0;
  const stack = [];
  const ctx = new Proxy({
    save() { stack.push(angle); },
    restore() { angle = stack.pop(); },
    clearRect() { draws.labels.clear(); draws.aircraft = null; },
    rotate(rad) { angle += rad; },
    measureText: text => ({ width: text.length * 6 }),
    fill(path, rule) { if (path && rule === 'evenodd') draws.aircraft = angle; },
    fillText(text, x, y) { draws.labels.set(text, { x, y, angle }); },
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  const map = context.createChartMap({
    ...callbacks, box, panel: { dataset: {} }, canvas: { getContext: () => ctx },
    scale: { style: { setProperty() {} } }, onFollow: (...args) => states.push(args),
    onHeading: (...args) => draws.headings.push(args), onView: bounds => draws.layers.push(bounds),
    onInspect: feature => { draws.inspected = feature; }, onTransform: view => { draws.radar = view; },
  });
  function fire(type, x, y, pointerId = 1) {
    events[type]({ type, pointerId, clientX: x, clientY: y, button: 0, target: { closest() {} },
      deltaY: -160, preventDefault() {} });
  }
  function advance() {
    for (let i = 0; i < 100 && frames.size; i++) {
      now += 32;
      const current = [...frames.values()];
      frames.clear();
      for (const fn of current) fn(now);
    }
    assert.equal(frames.size, 0);
  }
  return { map, box, resize, fire, states, draws, advance, settle: () => settle() };
}

test('waypoint taps preserve follow, are repositioned on zoom and never fire after drag', () => {
  const taps = [];
  let gestures = 0, position;
  const { map, fire, states, advance } = chart({
    onWaypointTap(x,y) { taps.push([x,y]); return true; },
    onGestureStart() { gestures++; },
    onWaypointMove(project) { position = project({ lat: 35, lon: 131 }); },
  });
  map.setAircraft({ lat: 35, lon: 130, heading: 90, speedKt: 450, altitudeFt: 35000 });
  map.follow(true);
  advance();
  fire('pointerdown', 545, 350);
  fire('pointerup', 545, 350);
  assert.deepEqual(taps, [[545,350]]);
  assert.equal(states.at(-1)[0], true);
  const before = position[0];
  map.zoom(1);
  advance();
  assert.ok(position[0] > before);
  fire('pointerdown', 545, 350);
  fire('pointermove', 615, 410);
  fire('pointerup', 615, 410);
  assert.equal(gestures, 1);
  assert.equal(taps.length, 1);
});

test('ENROUTE drag preserves relative position through dateline, auto zoom and resize, zoom locks until recenter', () => {
  const { map, box, resize, fire, states, advance, settle } = chart();
  let plane = { lat: 42, lon: 179.99, heading: 75, speedKt: 450, altitudeFt: 35000 };
  const checkPosition = (x, y) => {
    const { lat, lon, zoom } = map.getView();
    const p = projection.project(plane.lat, projection.wrapNear(plane.lon, lon), zoom);
    const c = projection.project(lat, lon, zoom);
    assert.ok(Math.abs(p.x - c.x - x) < .01 && Math.abs(p.y - c.y - y) < .01);
  };
  map.setAircraft(plane);
  map.follow(true);
  advance();
  assert.equal(map.getView().zoom, 6);
  fire('pointerdown', 500, 350);
  fire('pointermove', 750, 490);
  map.setAircraft(plane = { ...plane, lon: -179.95, altitudeFt: 0, speedKt: 40 });
  fire('pointerup', 750, 490);
  advance();
  assert.deepEqual(states.at(-1), [true, true]);
  assert.equal(map.getView().zoom, 10.5);
  checkPosition(250, 140);
  box.clientWidth = 800;
  resize();
  checkPosition(200, 140);
  fire('wheel', 600, 490);
  settle();
  map.setAircraft(plane = { ...plane, lat: 42.1, altitudeFt: 35000, speedKt: 450 });
  advance();
  assert.equal(map.getView().zoom, 11);
  checkPosition(200, 140);
  map.zoom(-1);
  checkPosition(200, 140);
  map.recenter();
  advance();
  assert.deepEqual(states.at(-1), [true, false]);
  assert.equal(map.getView().zoom, 6);
  checkPosition(0, 0);
  fire('pointerdown', 100, 350);
  fire('pointermove', 700, 350);
  fire('pointerup', 700, 350);
  assert.deepEqual(states.at(-1), [false, false]);
});

test('pinch sets manual zoom without disabling follow, blank taps keep it and focus releases it', () => {
  const { map, fire, states, advance } = chart();
  map.setAircraft({ lat: 0, lon: 0, heading: 0, speedKt: 450, altitudeFt: 35000 });
  map.follow(true);
  advance();
  fire('pointerdown', 400, 350);
  fire('pointerdown', 600, 350, 2);
  fire('pointermove', 300, 350);
  fire('pointermove', 700, 350, 2);
  fire('pointerup', 300, 350);
  fire('pointerup', 700, 350, 2);
  advance();
  assert.equal(map.getView().zoom, 7);
  fire('pointerdown', 100, 100);
  fire('pointerup', 100, 100);
  assert.deepEqual(states.at(-1), [true, true]);
  map.focus({ ident: 'FTEST', lat: 1, lon: 1 });
  assert.deepEqual(states.at(-1), [false, false]);
});

test('ENROUTE heading up rotates the chart, terrain, radar and tap locations but keeps labels upright', () => {
  const { map, draws, fire } = chart();
  const tap = (x, y) => { fire('pointerdown', x, y); fire('pointerup', x, y); };
  const plane = { lat: 0, lon: 0, heading: 90 };
  map.setAircraft(plane);
  map.follow(true);
  map.zoom(4);
  const distance = projection.project(0, 2, 7).x - projection.project(0, 0, 7).x;
  map.setRoute([{ ...plane, ident: 'START', index: 0 }, { lat: 0, lon: 2, ident: 'EAST', index: 1 }], {});
  map.setLayers({ fir: [['WEST', 'FIR', [[-3, -1], [-1, -1], [-1, 1], [-3, 1]]]] }, new Set(['fir']));
  assert.equal(draws.aircraft, Math.PI / 2);
  assert.ok(draws.labels.get('EAST').x > 650);
  const bounds = map.getBounds();
  map.setHeadingUp(true);
  assert.deepEqual(draws.headings.at(-1), [true, true]);
  assert.equal(draws.basemap.at(-1), 90);
  assert.equal(draws.radar.bearing, 90);
  assert.equal(draws.aircraft, 0);
  assert.ok(draws.labels.get('EAST').y < 200);
  assert.ok([...draws.labels.values()].every(label => label.angle === 0));
  assert.ok(map.getBounds().north > bounds.north && map.getBounds().east < bounds.east);
  const queries = draws.layers.length;
  map.setAircraft({ ...plane, heading: 90.01 });
  assert.equal(draws.layers.length, queries, 'small turns reuse the padded layer query');
  tap(500, 350 + distance);
  assert.equal(draws.inspected.name, 'WEST');
  tap(500, 350 - distance);
  assert.equal(draws.inspected.ident, 'EAST');
  // Inspection releases follow. Heading up remains active even without position follow.
  map.setAircraft({ ...plane, heading: 180 });
  assert.equal(draws.aircraft, 0);
  assert.ok(draws.labels.get('EAST').x < 350);
  assert.equal(draws.radar.bearing, 180);
  assert.ok(draws.layers.length > queries);
  tap(500 + distance, 350);
  assert.equal(draws.inspected.name, 'WEST');
  map.setHeadingUp(false);
  assert.equal(draws.aircraft, Math.PI);
  assert.equal(draws.basemap.at(-1), 0);
  assert.ok(draws.labels.get('EAST').x > 650);
  assert.deepEqual(draws.headings.at(-1), [false, false]);
});

test('ENROUTE waits for a valid true heading, recovers across north and cancels while waiting', () => {
  const { map, draws } = chart();
  const set = heading => map.setAircraft({ lat: 29, lon: 120, heading, track: 42 });
  map.setHeadingUp(true);
  for (const invalid of [undefined, null, NaN, -1, 361, Infinity, '90']) {
    set(invalid);
    assert.deepEqual(draws.headings.at(-1), [true, false]);
    assert.equal(map.getView().bearing, 0);
  }
  for (const valid of [0, 45, 359, 360, 1]) {
    set(valid);
    assert.deepEqual(draws.headings.at(-1), [true, true]);
    assert.equal(map.getView().bearing, valid % 360);
    assert.equal(draws.aircraft, 0);
  }
  map.setAircraft(null);
  assert.deepEqual(draws.headings.at(-1), [true, false]);
  assert.equal(map.getView().bearing, 0);
  set(270);
  assert.equal(map.getView().bearing, 270);
  set(null);
  assert.equal(map.getView().bearing, 0);
  map.setHeadingUp(false);
  set(90);
  assert.deepEqual(draws.headings.at(-1), [false, false]);
  assert.equal(map.getView().bearing, 0);
  assert.equal(draws.aircraft, Math.PI / 2);
});

test('ENROUTE preserves a dragged follow offset while heading changes during pan and manual zoom', () => {
  const { map, box, fire, states, settle, resize } = chart();
  const plane = { lat: 30, lon: 179.9, heading: 90 };
  map.setAircraft(plane);
  map.follow(true);
  map.setHeadingUp(true);
  map.zoom(5);
  fire('pointerdown', 500, 350);
  fire('pointermove', 700, 280);
  map.setAircraft({ ...plane, lon: -179.9, heading: 135 });
  assert.equal(map.getView().bearing, 90);
  fire('pointerup', 700, 280);
  assert.deepEqual(states.at(-1), [true, true]);
  const check = (dx, dy, heading) => {
    const { lat, lon, zoom, bearing } = map.getView();
    assert.equal(bearing, heading);
    const c = projection.project(lat, lon, zoom);
    const p = projection.project(30, projection.wrapNear(-179.9, lon), zoom);
    const [x, y] = projection.mapRotation(bearing).toScreen(p.x - c.x, p.y - c.y);
    assert.ok(Math.abs(x - dx) < .01 && Math.abs(y - dy) < .01);
  };
  check(200, -70, 135);
  fire('wheel', 700, 280);
  settle();
  assert.equal(map.getView().zoom, 8.5);
  box.clientWidth = 750;
  resize();
  check(150, -70, 135);
  map.setAircraft({ ...plane, lon: -179.9, heading: 359 });
  check(150, -70, 359);
  map.setHeadingUp(false);
  check(150, -70, 0);
  map.recenter();
  check(0, 0, 0);
});

test('route fit and layer queries cover a turned route spanning the date line', () => {
  const { map, draws, box } = chart();
  map.setRoute([
    { lat: 12, lon: 160, ident: 'START', index: 0 },
    { lat: 13, lon: -178, ident: 'TURN', index: 1 },
    { lat: 10, lon: -155, ident: 'END', index: 2 },
  ], {});
  map.fit();
  map.setHeadingUp(true);
  for (const heading of [90, 45, 275, 0]) {
    map.setAircraft({ lat: 12, lon: 170, heading });
    const { zoom, lat, lon } = map.getView();
    // At 90° the 45° leg spans 32 pixels at zoom zero and fits vertically.
    if (heading === 90) assert.ok(Math.abs(zoom - Math.log2(box.clientHeight * .72 / 32)) < 1e-6);
    assert.ok(Math.abs(lon - 180) < 20);
    assert.ok(draws.labels.has('START') && draws.labels.has('END'));
    const center = projection.project(lat, lon, zoom);
    const query = draws.layers.at(-1);
    const traffic = map.getBounds();
    assert.ok(traffic.west > 0 && traffic.east < 0, 'traffic bounds wrap across the date line');
    for (const x of [-box.clientWidth / 2, box.clientWidth / 2]) {
      for (const y of [-box.clientHeight / 2, box.clientHeight / 2]) {
        const [dx, dy] = projection.mapRotation(heading).fromScreen(x, y);
        const point = projection.unproject(center.x + dx, center.y + dy, zoom);
        const longitude = projection.wrapNear(point.lon, (query.east + query.west) / 2);
        assert.ok(longitude >= query.west && longitude <= query.east);
        assert.ok(point.lat >= query.south && point.lat <= query.north);
      }
    }
  }
});

test('heading-up gesture preview, final drag and pointer zoom use the same inverse projection', () => {
  const events = {}, scene = { style: {}, classList: { add() {}, remove() {} } };
  const box = {
    querySelector: () => scene, getBoundingClientRect: () => ({ left: 20, top: 30, width: 800, height: 600 }),
    addEventListener(type, fn) { events[type] = fn; }, hasPointerCapture: () => true,
  };
  let paint, view = { lat: 50, lon: 9, zoom: 16 };
  const context = {
    ...projection, performance: { now: () => 0 }, setTimeout() {}, clearTimeout() {},
    requestAnimationFrame(fn) { paint = fn; return 1; }, cancelAnimationFrame() {},
  };
  const source = readFileSync(new URL('../public/map-gestures.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  const gestures = context.bindMapGestures(box, {
    getBearing: () => 90, getView: () => view, drawView(next) { view = next; }, minZoom: 11, maxZoom: 21,
  });
  const event = { clientX: 420, clientY: 330, pointerId: 1, button: 0, target: { closest() {} } };
  const origin = projection.project(view.lat, view.lon, view.zoom);
  events.pointerdown(event);
  events.pointermove({ ...event, clientX: 520, clientY: 380 });
  paint(16);
  const [, x, y] = scene.style.transform.match(/translate3d\(([^p]+)px,([^p]+)px/u);
  assert.ok(Math.abs(Number(x) - 100) < .01 && Math.abs(Number(y) - 50) < .01);
  events.pointerup({ ...event, type: 'pointerup' });
  function checkAnchor() {
    const at = projection.project(view.lat, view.lon, view.zoom);
    const scale = 2 ** (view.zoom - 16);
    assert.ok(Math.abs(at.x - origin.x * scale - 50) < .01 && Math.abs(at.y - origin.y * scale + 100) < .01);
  }
  checkAnchor();
  events.wheel({ ...event, clientX: 520, clientY: 380, deltaY: -160, preventDefault() {} });
  gestures.finish();
  assert.equal(view.zoom, 16.5);
  checkAnchor();
});

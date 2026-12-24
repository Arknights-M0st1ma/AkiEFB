import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { chartProgress } from '../public/chart-waypoints.js';
import * as projection from '../public/map-projection.js';
import * as flight from '../public/chart-flight.js';
import * as symbols from '../public/chart-symbology.js';
import { createChartPointIndex } from '../public/chart-density.js';

function chart(callbacks = {}) {
  const events = {}, frames = new Map(), states = [];
  let now = 0, serial = 0, settle, resize;
  const scene = { style: {}, classList: { add() {}, remove() {} } };
  const box = {
    clientWidth: 1000, clientHeight: 700, querySelector: () => scene,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: box.clientWidth, height: box.clientHeight }),
    addEventListener(type, fn) { events[type] = fn; }, hasPointerCapture: () => true,
  };
  const context = {
    ...projection, chartProgress, ...flight, ...symbols, createChartPointIndex, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => () => {},
    performance: { now: () => now },
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { settle = fn; }, clearTimeout() {},
  };
  for (const name of ['map-gestures', 'chart-map']) {
    const source = readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8');
    runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  }
  const ctx = new Proxy({}, { get: (obj, key) => obj[key] ?? (() => {}) });
  const map = context.createChartMap({
    ...callbacks, box, panel: { dataset: {} }, canvas: { getContext: () => ctx },
    scale: { style: { setProperty() {} } }, onView() {}, onFollow: (...args) => states.push(args),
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
  return { map, box, resize, fire, states, advance, settle: () => settle() };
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

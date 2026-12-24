import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as projection from '../public/map-projection.js';
import * as symbols from '../public/chart-symbology.js';
import { createChartPointIndex } from '../public/chart-density.js';

test('a repeated STAR fix keeps the unskipped occurrence and only its own limits', () => {
  let labels, tap, inspected;
  const context = {
    ...projection, ...symbols, createChartPointIndex, devicePixelRatio: 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#fff' }),
    createChartBasemap: () => () => {},
    bindMapGestures(box, handlers) { tap = handlers.onTap; return {}; },
    placeChartLabels(candidates) { labels = candidates; return []; },
  };
  const source = readFileSync(new URL('../public/chart-map.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  const ctx = new Proxy({}, { get: (obj, key) => obj[key] ?? (() => {}) });
  const map = context.createChartMap({
    box: { clientWidth: 1000, clientHeight: 700 }, panel: { dataset: {} },
    canvas: { getContext: () => ctx }, scale: { style: { setProperty() {} } },
    onInspect(feature) { inspected = feature; },
  });
  const legs = [
    { ident: 'RECUR', at: [120, 29], logIndex: 0, altitude: ['+', 8000], flyover: true },
    { ident: 'TURN', at: [125, 29], logIndex: 1 },
    { ident: 'RECUR', at: [120, 29], logIndex: 2, speed: ['-', 180] },
  ];
  map.setRoute([], { arrival: { paths: [{ kind: 'star', legs }] } });
  const visible = () => labels.filter(label => label.text === 'RECUR');
  map.setExecution({ route: { skipped: { 0: {}, 1: {} }, direct: { targetIndex: 2 } } });
  assert.equal(visible().length, 1);
  tap(visible()[0].x, visible()[0].y);
  assert.equal(inspected.meta.flyover, false);
  assert.deepEqual([...inspected.meta.limits], ['180B kt']);

  map.setExecution({ route: { skipped: { 2: {} } } });
  tap(visible()[0].x, visible()[0].y);
  assert.deepEqual([...inspected.meta.limits], ['8000A ft']);
  map.setExecution({ route: { skipped: { 0: {}, 2: {} } } });
  assert.equal(visible().length, 0);
  map.setExecution({ route: { skipped: {} } });
  assert.equal(visible().length, 1);
  tap(visible()[0].x, visible()[0].y);
  assert.deepEqual([...inspected.meta.limits], ['8000A ft', '180B kt']);
});

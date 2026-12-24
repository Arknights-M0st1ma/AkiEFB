import test from 'node:test';
import assert from 'node:assert/strict';
import { joinMapRoute } from '../public/chart-route.js';
import { linkWaypoints, chartProgress, waypointHits, waypointPlacement } from '../public/chart-waypoints.js';

const point = (ident, lon, extra) => ({ ident, lat: 35, lon, located: true, ...extra });
const fix = ({ ident, lat, lon }) => ({ ident, latitude: lat, longitude: lon });
const frame = p => [p.lon * 20, p.lat * 10];

test('MAP matches repeated fixes in LOG order without consuming a synthetic origin or a missing coordinate', () => {
  const route = [
    point('SAME', 1, { synthetic: true, airport: true }), point('FIX', 2),
    point('BAD', null, { located: false }), point('SAME', 1), point('FIX', 2),
    point('FIX', 5), point('T/D', 6), point('DEST', 7, { airport: true }),
  ];
  const fixes = route.slice(1).map(fix);
  const original = structuredClone(fixes);
  const linked = joinMapRoute(route);
  const hits = linkWaypoints(linked, {}, fixes);
  assert.deepEqual(hits.map(p => p.logIndex), [0, 2, 3, 4]);
  assert.deepEqual(linked.located.map(p => p.logIndex), [undefined, 0, 2, 3, 4, 5, 6]);
  assert.deepEqual(fixes, original);
  assert.equal(chartProgress(linked.located, -.5), .5);
  assert.equal(chartProgress(linked.located, 3.5), 3.5);
  assert.equal(chartProgress(linked.located, null), null);
  assert.deepEqual(waypointHits(hits, frame, 40, 350, fixes, {}).map(p => p.logIndex), [0, 3]);
  assert.deepEqual(waypointHits(hits, frame, 40, 350, fixes, { progress: 1 }).map(p => p.logIndex), [3]);
  assert.deepEqual(waypointHits(hits, frame, 40, 350, fixes, { records: { 3: { sensed: {} } } }), []);
});

test('flight plan and procedures share LOG indexes across connectors, consecutive IFs and vector gaps', () => {
  const dep = [point('D1', 1), point('D2', 2)].map(p => ({ ...p, terminalSide: 'departure' }));
  const arr = [point('A1', 5), point('A2', 6)].map(p => ({ ...p, terminalSide: 'arrival' }));
  const base = [point('START', 0, { airport: true }), point('ENR', 3), point('END', 7, { airport: true })];
  const fixes = [...dep,base[1],...arr].map(fix);
  const path = (...points) => ({ legs: points.map(p => p ? { ident: p.ident, at: [p.lon, p.lat] } : { type: 'VM' }) });
  const geometry = { paths: [path(dep[0],dep[1]), path(dep[1])] };
  const shapes = { departure: geometry, arrival: { paths: [path(arr[0],null,arr[1])] } };
  const linked = joinMapRoute(base, dep, arr);
  assert.deepEqual(linkWaypoints(linked, shapes, fixes).map(p => p.logIndex), [0,1,2,3,4]);
  assert.deepEqual(linked.located.map(p => p.logIndex), [1,2,3]);
  assert.deepEqual(shapes.departure.paths.flatMap(path => path.legs.map(l => l.logIndex)), [0,1,1]);
  assert.deepEqual(shapes.arrival.paths[0].legs.map(l => l.logIndex), [3,undefined,4]);
  assert.equal(geometry.paths[0].legs[0].logIndex, undefined);
  assert.equal(chartProgress(linked.located, 2.5), 1.5);
});

test('overlap picker prefers the nearest eligible fix, excludes permanent skips and follows rotated projections', () => {
  const fixes = [point('A', 1), point('B', 1.2), point('C', 1.8)].map(fix);
  const points = fixes.map((f,i) => point(f.ident, f.longitude, { logIndex: i }));
  const log = { route: { direct: { id: 'now', fromProgress: -.1 }, skipped: { 0: { directId: 'old' }, 1: { directId: 'now' } } } };
  assert.deepEqual(waypointHits(points, frame, 20, 350, fixes, log), [points[1]]);
  const rotated = p => frame(p).reverse();
  assert.deepEqual(waypointHits(points, rotated, 350, 24, fixes, {}), [points[1], points[0]]);
  assert.deepEqual(waypointHits(points, rotated, 20, 350, fixes, {}), []);
  assert.deepEqual(waypointHits(points, frame, 54, 350, fixes, {}), []);
});

test('quick menu flips and stays inside each map corner, leaving the viewport dismisses it', () => {
  for (const x of [0, 160, 320]) for (const y of [0, 220, 440]) {
    const [left, top] = waypointPlacement([x,y],320,440,218,173);
    assert.ok(left >= 6 && left + 218 <= 314 && top >= 6 && top + 173 <= 434);
    if (x === 320) assert.ok(left + 218 < x);
    if (y === 440) assert.ok(top + 173 < y);
  }
  const [left, top] = waypointPlacement([370,480],768,900,218,173,[386,490]);
  assert.ok(left + 218 < 370 && top + 173 < 480);
  assert.equal(waypointPlacement([-1,55],320,440,218,173), null);
});
